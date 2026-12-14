import { constants as fsConstants } from "node:fs";
import { lstat, open, readFile, realpath } from "node:fs/promises";
import { basename, dirname, resolve, sep } from "node:path";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import {
  compareDocuments,
  deduplicatePptx,
  exportRedlinePdf,
  formatDeparturesMarkdown,
  formatOfflineHtmlReport,
  sha256Hex,
  SOUPDIFF_VERSION,
  type PdfRedlineReport,
  type RedlineFinding,
} from "@algosoup/soupdiff";
import { z } from "zod";
import { createNodeOcrAdapter } from "./nodeOcr.js";

export interface McpServerOptions {
  /** Optional list of allowed root directories; when non-empty, all reads and writes are confined inside them. */
  allowDirs?: string[];
}

interface CachedReportEntry {
  reportId: string;
  report: PdfRedlineReport;
  pathA: string;
  pathB: string;
  bytesB: Uint8Array;
  createdAt: number;
}

const MAX_CACHED_REPORTS = 16;
const CACHE_TTL_MS = 15 * 60 * 1000;

const CompareArgsSchema = z.object({
  pathA: z.string().min(1, "pathA is required"),
  pathB: z.string().min(1, "pathB is required"),
  severityFilter: z.enum(["ALL", "HIGH", "MEDIUM"]).optional().default("ALL"),
  suppressMargins: z.boolean().optional().default(true),
  ocrMode: z.enum(["off", "auto", "force"]).optional().default("off"),
  ocrLang: z.string().min(1).optional().default("eng"),
  includeGeometry: z.boolean().optional().default(false),
  limit: z.number().int().min(1).max(200).optional().default(25),
  outputPdfPath: z.string().optional(),
  includeCoverSheet: z.boolean().optional().default(true),
  changedPagesOnly: z.boolean().optional().default(false),
  maxPages: z.number().int().positive().optional(),
  timeoutMs: z.number().positive().optional(),
  passwordA: z.string().optional(),
  passwordB: z.string().optional(),
  docxTrackedChangesMode: z.enum(["accept", "reject"]).optional(),
  collapseDuplicateSlides: z.boolean().optional(),
});

const GetFindingsArgsSchema = z.object({
  reportId: z.string().min(1),
  severity: z.enum(["ALL", "HIGH", "MEDIUM", "LOW"]).optional().default("ALL"),
  location: z.string().optional(),
  page: z.number().int().min(1).optional(),
  cursor: z.number().int().min(0).optional().default(0),
  limit: z.number().int().min(1).max(100).optional().default(25),
  includeGeometry: z.boolean().optional().default(false),
});

const ExportRedlineArgsSchema = z.object({
  reportId: z.string().min(1),
  outputPdfPath: z.string().min(1),
  includeCoverSheet: z.boolean().optional().default(true),
  changedPagesOnly: z.boolean().optional().default(false),
});

const ExportDeparturesArgsSchema = z.object({
  reportId: z.string().min(1),
  format: z.enum(["markdown", "html"]).optional().default("markdown"),
  outputPath: z.string().optional(),
});

const DedupPptxArgsSchema = z.object({
  inputPath: z.string().min(1),
  outputPath: z.string().optional(),
});

async function resolveConfinedPath(
  targetPath: string,
  allowDirs: string[],
  forWrite: boolean,
): Promise<string> {
  const abs = resolve(targetPath);
  if (allowDirs.length === 0) {
    return abs;
  }
  const canonicalAllowRoots = await Promise.all(
    allowDirs.map(async (d) => {
      try {
        return await realpath(resolve(d));
      } catch {
        return resolve(d);
      }
    }),
  );

  let canonicalTarget: string;
  if (forWrite) {
    // Target file may not exist yet; canonicalise its parent directory to prevent symlink escapes.
    const parentReal = await realpath(dirname(abs)).catch(() => dirname(abs));
    canonicalTarget = resolve(parentReal, basename(abs));
  } else {
    canonicalTarget = await realpath(abs);
  }

  const permitted = canonicalAllowRoots.some(
    (root) => canonicalTarget === root || canonicalTarget.startsWith(`${root}${sep}`),
  );
  if (!permitted) {
    throw new Error(
      `Path "${targetPath}" is outside configured --allow-dir roots. Refusing ${forWrite ? "write" : "read"}.`,
    );
  }
  return canonicalTarget;
}

/**
 * Writes bytes to a confined destination without following symlinks at the target path (Astra #1).
 * Uses `lstat` pre-check + kernel `O_NOFOLLOW` so an existing symlink inside `--allow-dir`
 * can never redirect a write outside the allowed directory.
 */
async function writeConfinedFile(targetPath: string, bytes: Uint8Array): Promise<void> {
  try {
    const st = await lstat(targetPath);
    if (st.isSymbolicLink()) {
      throw new Error(`Refusing to overwrite symlink destination "${targetPath}".`);
    }
  } catch (err) {
    const code = (err as { code?: string }).code;
    if (code !== "ENOENT") throw err;
  }
  const flags =
    fsConstants.O_WRONLY |
    fsConstants.O_CREAT |
    fsConstants.O_TRUNC |
    (fsConstants.O_NOFOLLOW ?? 0);
  const handle = await open(targetPath, flags, 0o644);
  try {
    await handle.writeFile(bytes);
  } finally {
    await handle.close();
  }
}

/** Unified severity filter shared by compare_pdfs and get_findings (Astra #19). */
function filterBySeverity(
  findings: RedlineFinding[],
  filter: "ALL" | "HIGH" | "MEDIUM" | "LOW",
): RedlineFinding[] {
  if (filter === "HIGH") return findings.filter((f) => f.severity === "HIGH");
  if (filter === "MEDIUM") return findings.filter((f) => f.severity !== "LOW");
  if (filter === "LOW") return findings.filter((f) => f.severity === "LOW");
  return findings;
}

function projectFinding(f: RedlineFinding, includeGeometry: boolean): Partial<RedlineFinding> {
  if (includeGeometry) return f;
  const { boxesA: _a, boxesB: _b, anchorA: _aa, anchorB: _ab, ...compact } = f;
  return {
    ...compact,
    pagesA: [...new Set(f.boxesA.map((b) => b.page))],
    pagesB: [...new Set(f.boxesB.map((b) => b.page))],
  } as Partial<RedlineFinding>;
}

export function createSoupDiffMcpServer(options: McpServerOptions = {}): Server {
  const allowDirs = options.allowDirs ?? [];
  const reportCache = new Map<string, CachedReportEntry>();

  const pruneCache = () => {
    const now = Date.now();
    for (const [id, entry] of reportCache.entries()) {
      if (now - entry.createdAt > CACHE_TTL_MS) {
        reportCache.delete(id);
      }
    }
    while (reportCache.size > MAX_CACHED_REPORTS) {
      const oldest = reportCache.keys().next().value;
      if (oldest) reportCache.delete(oldest);
      else break;
    }
  };

  const server = new Server(
    { name: "soupdiff", version: SOUPDIFF_VERSION },
    { capabilities: { tools: {} } },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [
      {
        name: "compare_pdfs",
        description:
          "Compare two local documents (v1 vs v2), cache a reportId handle, and return compact summary, per-page coverage status, and top findings (geometry omitted by default to protect agent context windows). Use get_findings for pagination.",
        inputSchema: {
          type: "object",
          properties: {
            pathA: { type: "string", description: "Baseline document path (v1)." },
            pathB: { type: "string", description: "Revised document path (v2)." },
            severityFilter: { type: "string", enum: ["ALL", "HIGH", "MEDIUM"] },
            suppressMargins: { type: "boolean" },
            ocrMode: {
              type: "string",
              enum: ["off", "auto", "force"],
              description: "Selective local OCR for scanned PDFs (default off).",
            },
            ocrLang: { type: "string", description: "Tesseract language code (default eng)." },
            includeGeometry: {
              type: "boolean",
              description: "Include raw PDF bounding-box polygons (default false).",
            },
            limit: {
              type: "integer",
              description: "Max findings returned in initial response (default 25, max 200).",
            },
            outputPdfPath: { type: "string" },
            includeCoverSheet: { type: "boolean" },
            changedPagesOnly: { type: "boolean" },
            maxPages: { type: "integer" },
            timeoutMs: { type: "number" },
            passwordA: { type: "string", description: "Optional password for encrypted PDF A." },
            passwordB: { type: "string", description: "Optional password for encrypted PDF B." },
            docxTrackedChangesMode: {
              type: "string",
              enum: ["accept", "reject"],
              description: "How to resolve native Word Track Changes in .docx inputs (default accept).",
            },
            collapseDuplicateSlides: {
              type: "boolean",
              description: "Collapse incremental build-up duplicate slides in .pptx diffs (default false).",
            },
          },
          required: ["pathA", "pathB"],
        },
      },
      {
        name: "get_findings",
        description:
          "Paginated, filterable retrieval of findings from a cached comparison handle (reportId).",
        inputSchema: {
          type: "object",
          properties: {
            reportId: { type: "string", description: "Handle returned by compare_pdfs." },
            severity: { type: "string", enum: ["ALL", "HIGH", "MEDIUM", "LOW"] },
            location: { type: "string" },
            page: { type: "integer" },
            cursor: { type: "integer", description: "Zero-based offset (default 0)." },
            limit: { type: "integer", description: "Page size (default 25, max 100)." },
            includeGeometry: { type: "boolean" },
          },
          required: ["reportId"],
        },
      },
      {
        name: "export_redline_pdf",
        description:
          "Export an annotated Unicode Redline PDF from a cached reportId into an allowed local output path (supports changedPagesOnly).",
        inputSchema: {
          type: "object",
          properties: {
            reportId: { type: "string" },
            outputPdfPath: { type: "string" },
            includeCoverSheet: { type: "boolean" },
            changedPagesOnly: { type: "boolean" },
          },
          required: ["reportId", "outputPdfPath"],
        },
      },
      {
        name: "export_departures_report",
        description:
          "Format a cached comparison as a legal/PM Markdown Departures Table or self-contained offline HTML report (and optionally write to an allowed local path).",
        inputSchema: {
          type: "object",
          properties: {
            reportId: { type: "string" },
            format: { type: "string", enum: ["markdown", "html"] },
            outputPath: { type: "string" },
          },
          required: ["reportId"],
        },
      },
      {
        name: "dedup_pptx",
        description:
          "Detect consecutive incremental build-up duplicate slides in a local .pptx deck and optionally write a deduplicated .pptx file.",
        inputSchema: {
          type: "object",
          properties: {
            inputPath: { type: "string" },
            outputPath: { type: "string" },
          },
          required: ["inputPath"],
        },
      },
    ],
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const tool = request.params.name;

    if (tool === "compare_pdfs") {
      const parsed = CompareArgsSchema.safeParse(request.params.arguments);
      if (!parsed.success) {
        return {
          isError: true,
          content: [{ type: "text", text: `Invalid arguments: ${parsed.error.message}` }],
        };
      }
      const {
        pathA,
        pathB,
        severityFilter,
        suppressMargins,
        ocrMode,
        ocrLang,
        includeGeometry,
        limit,
        outputPdfPath,
        includeCoverSheet,
        changedPagesOnly,
        maxPages,
        timeoutMs,
        passwordA,
        passwordB,
        docxTrackedChangesMode,
        collapseDuplicateSlides,
      } = parsed.data;

      try {
        const safePathA = await resolveConfinedPath(pathA, allowDirs, false);
        const safePathB = await resolveConfinedPath(pathB, allowDirs, false);
        const [bufA, bufB] = await Promise.all([readFile(safePathA), readFile(safePathB)]);
        const bytesB = new Uint8Array(bufB);
        const report = await compareDocuments(new Uint8Array(bufA), bytesB, {
          suppressMargins,
          ocrMode,
          ocrLang,
          ocrAdapter: ocrMode !== "off" ? createNodeOcrAdapter() : undefined,
          passwords:
            passwordA !== undefined || passwordB !== undefined
              ? { a: passwordA, b: passwordB }
              : undefined,
          docxTrackedChangesMode,
          collapseDuplicateSlides,
          limits:
            maxPages !== undefined || timeoutMs !== undefined
              ? { maxPages, timeoutMs }
              : undefined,
        });

        pruneCache();
        const reportId = `rpt_${sha256Hex(`${report.docAHash}:${report.docBHash}:${Date.now()}`).slice(0, 12)}`;
        reportCache.set(reportId, {
          reportId,
          report,
          pathA: safePathA,
          pathB: safePathB,
          bytesB,
          createdAt: Date.now(),
        });

        let exportedRedlinePdfPath: string | undefined;
        let exportWarning: string | undefined;
        if (outputPdfPath && (report.status === "OK" || report.status === "PARTIAL") && report.formatB === "pdf") {
          const safeOut = await resolveConfinedPath(outputPdfPath, allowDirs, true);
          try {
            const redlineBytes = await exportRedlinePdf(bytesB, report, {
              includeCoverSheet,
              changedPagesOnly,
              fileNameA: basename(safePathA),
              fileNameB: basename(safePathB),
            });
            await writeConfinedFile(safeOut, redlineBytes);
            exportedRedlinePdfPath = safeOut;
          } catch (exportErr) {
            // Preserve the completed comparison handle/findings if inline PDF export fails (e.g. encrypted PDF B).
            exportWarning = `Inline Redline PDF export failed: ${exportErr instanceof Error ? exportErr.message : String(exportErr)}`;
          }
        }

        const filtered = filterBySeverity(report.findings, severityFilter);

        const slice = filtered.slice(0, limit).map((f) => projectFinding(f, includeGeometry));
        const nonFullCoverage = report.coverage.filter((c) => c.status !== "FULL");

        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  reportId,
                  schemaVersion: report.schemaVersion,
                  engine: report.engine,
                  docAHash: report.docAHash,
                  docBHash: report.docBHash,
                  formatA: report.formatA,
                  formatB: report.formatB,
                  status: report.status,
                  readabilityIssues: report.readabilityIssues,
                  nonFullCoverage,
                  summary: report.summary,
                  totalMatchingFindings: filtered.length,
                  hasMore: filtered.length > limit,
                  nextCursor: filtered.length > limit ? limit : null,
                  findings: slice,
                  ...(exportedRedlinePdfPath ? { exportedRedlinePdfPath } : {}),
                  ...(exportWarning ? { exportWarning } : {}),
                },
                null,
                2,
              ),
            },
          ],
        };
      } catch (err) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Failed to compare documents: ${err instanceof Error ? err.message : String(err)}`,
            },
          ],
        };
      }
    }

    if (tool === "get_findings") {
      const parsed = GetFindingsArgsSchema.safeParse(request.params.arguments);
      if (!parsed.success) {
        return {
          isError: true,
          content: [{ type: "text", text: `Invalid arguments: ${parsed.error.message}` }],
        };
      }
      pruneCache();
      const entry = reportCache.get(parsed.data.reportId);
      if (!entry) {
        return {
          isError: true,
          content: [{ type: "text", text: `Unknown or expired reportId: ${parsed.data.reportId}` }],
        };
      }

      let items = filterBySeverity(entry.report.findings, parsed.data.severity);
      if (parsed.data.location) {
        items = items.filter((f) => f.location === parsed.data.location);
      }
      if (parsed.data.page !== undefined) {
        const targetPage = parsed.data.page;
        items = items.filter(
          (f) =>
            f.boxesB.some((b) => b.page === targetPage) ||
            f.boxesA.some((b) => b.page === targetPage) ||
            f.anchorB?.page === targetPage ||
            f.anchorA?.page === targetPage,
        );
      }

      const slice = items
        .slice(parsed.data.cursor, parsed.data.cursor + parsed.data.limit)
        .map((f) => projectFinding(f, parsed.data.includeGeometry));
      const nextCursor =
        parsed.data.cursor + slice.length < items.length
          ? parsed.data.cursor + slice.length
          : null;

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                reportId: entry.reportId,
                status: entry.report.status,
                totalMatchingFindings: items.length,
                cursor: parsed.data.cursor,
                nextCursor,
                hasMore: nextCursor !== null,
                findings: slice,
              },
              null,
              2,
            ),
          },
        ],
      };
    }

    if (tool === "export_redline_pdf") {
      const parsed = ExportRedlineArgsSchema.safeParse(request.params.arguments);
      if (!parsed.success) {
        return {
          isError: true,
          content: [{ type: "text", text: `Invalid arguments: ${parsed.error.message}` }],
        };
      }
      pruneCache();
      const entry = reportCache.get(parsed.data.reportId);
      if (!entry) {
        return {
          isError: true,
          content: [{ type: "text", text: `Unknown or expired reportId: ${parsed.data.reportId}` }],
        };
      }
      if (entry.report.status !== "OK" && entry.report.status !== "PARTIAL") {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Cannot export Redline PDF when report status is ${entry.report.status}.`,
            },
          ],
        };
      }
      try {
        const safeOut = await resolveConfinedPath(parsed.data.outputPdfPath, allowDirs, true);
        const redlineBytes = await exportRedlinePdf(entry.bytesB, entry.report, {
          includeCoverSheet: parsed.data.includeCoverSheet,
          changedPagesOnly: parsed.data.changedPagesOnly,
          fileNameA: basename(entry.pathA),
          fileNameB: basename(entry.pathB),
        });
        await writeConfinedFile(safeOut, redlineBytes);
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  reportId: entry.reportId,
                  exportedRedlinePdfPath: safeOut,
                  bytesWritten: redlineBytes.byteLength,
                },
                null,
                2,
              ),
            },
          ],
        };
      } catch (err) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Failed to export Redline PDF: ${err instanceof Error ? err.message : String(err)}`,
            },
          ],
        };
      }
    }

    if (tool === "export_departures_report") {
      const parsed = ExportDeparturesArgsSchema.safeParse(request.params.arguments);
      if (!parsed.success) {
        return {
          isError: true,
          content: [{ type: "text", text: `Invalid arguments: ${parsed.error.message}` }],
        };
      }
      pruneCache();
      const entry = reportCache.get(parsed.data.reportId);
      if (!entry) {
        return {
          isError: true,
          content: [{ type: "text", text: `Unknown or expired reportId: ${parsed.data.reportId}` }],
        };
      }
      try {
        const formatOpts = {
          fileNameA: basename(entry.pathA),
          fileNameB: basename(entry.pathB),
        };
        const content =
          parsed.data.format === "html"
            ? formatOfflineHtmlReport(entry.report, formatOpts)
            : formatDeparturesMarkdown(entry.report, formatOpts);
        if (parsed.data.outputPath) {
          const safeOut = await resolveConfinedPath(parsed.data.outputPath, allowDirs, true);
          await writeConfinedFile(safeOut, new TextEncoder().encode(content));
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify(
                  {
                    reportId: entry.reportId,
                    format: parsed.data.format,
                    outputPath: safeOut,
                    bytesWritten: Buffer.byteLength(content, "utf8"),
                  },
                  null,
                  2,
                ),
              },
            ],
          };
        }
        return { content: [{ type: "text", text: content }] };
      } catch (err) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Failed to export departures report: ${err instanceof Error ? err.message : String(err)}`,
            },
          ],
        };
      }
    }

    if (tool === "dedup_pptx") {
      const parsed = DedupPptxArgsSchema.safeParse(request.params.arguments);
      if (!parsed.success) {
        return {
          isError: true,
          content: [{ type: "text", text: `Invalid arguments: ${parsed.error.message}` }],
        };
      }
      try {
        const safeIn = await resolveConfinedPath(parsed.data.inputPath, allowDirs, false);
        const bytes = new Uint8Array(await readFile(safeIn));
        const res = deduplicatePptx(bytes);
        let writtenPath: string | undefined;
        if (parsed.data.outputPath) {
          const safeOut = await resolveConfinedPath(parsed.data.outputPath, allowDirs, true);
          await writeConfinedFile(safeOut, res.deduplicatedBytes);
          writtenPath = safeOut;
        }
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  originalSlideCount: res.originalSlideCount,
                  finalSlideCount: res.finalSlideCount,
                  removedSlideNumbers: res.removedSlideNumbers,
                  chains: res.chains,
                  ...(writtenPath ? { outputPath: writtenPath } : {}),
                },
                null,
                2,
              ),
            },
          ],
        };
      } catch (err) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Failed to deduplicate PPTX: ${err instanceof Error ? err.message : String(err)}`,
            },
          ],
        };
      }
    }

    return {
      isError: true,
      content: [{ type: "text", text: `Unknown tool: ${tool}` }],
    };
  });

  return server;
}

export async function runMcpStdioServer(options: McpServerOptions = {}): Promise<void> {
  const server = createSoupDiffMcpServer(options);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
