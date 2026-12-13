#!/usr/bin/env node
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { basename, extname, join, relative, resolve } from "node:path";
import {
  compareDocuments,
  deduplicatePptx,
  exportRedlinePdf,
  formatDeparturesMarkdown,
  formatOfflineHtmlReport,
  SOUPDIFF_VERSION,
  type ComparisonPolicy,
  type PdfRedlineReport,
  type ReviewSidecarFile,
} from "@algosoup/soupdiff";
import { formatTerminalReport } from "./formatTerminal.js";
import {
  applyLocalGitConfig,
  GIT_CONFIG_SNIPPET,
  renderGitTextconv,
} from "./gitIntegration.js";
import { runMcpStdioServer } from "./mcpServer.js";
import { createNodeOcrAdapter } from "./nodeOcr.js";

const USAGE = `soupdiff — Zero-upload, reflow-aware document redline CLI + MCP (PDF · PPTX · DOCX)

Usage:
  soupdiff <v1.pdf> <v2.pdf> [options]
  soupdiff <dirA/> <dirB/> [options]
  soupdiff dedup <deck.pptx> [--out clean.pptx] [--json]
  soupdiff git-config [--apply]
  soupdiff textconv <file.pdf|pptx|docx>
  soupdiff --mcp [--allow-dir <dir>]...

Options:
  --json [path]         Emit machine-readable RedlineReport v1.0 JSON (stdout or file)
  --markdown [path.md]  Emit legal/PM Departures Table in Markdown (stdout or file)
  --html <path.html>    Export self-contained zero-network offline HTML redline report
  --csv <path.csv>      Export flat analyst-ready CSV rows of all findings
  --out <path.pdf>      Export annotated Unicode Redline PDF (single-pair mode)
  --out-dir <dir>       Export annotated Redline PDFs per changed file (batch dir mode)
  --changed-only        Include only modified pages (+ cover sheet & deletion appendix) in Redline PDF
  --no-cover            Omit executive summary cover sheet when exporting Redline PDF
  --ocr <off|auto|force> Local OCR mode for scanned PDFs via pdftoppm/gs + tesseract (default: off)
  --ocr-lang <lang>     Tesseract language code when --ocr is enabled (default: eng)
  --policy <file.json>  Load deterministic soupdiff.policy.json rules
  --review <file.json>  Load portable .soupdiff-review.json sidecar into exported reports
  --fail-on-high        Exit 1 only when HIGH-risk changes exist (default: exit 1 on any diff)
  --no-margins          Disable repeating header/footer suppression
  --password <pw>       Password for both encrypted PDFs
  --password-a <pw>     Password for baseline PDF (v1)
  --password-b <pw>     Password for revised PDF (v2)
  --max-pages <n>       Enforce maximum page budget per document
  --timeout-ms <ms>     Enforce maximum comparison wall-clock budget in milliseconds
  --mcp                 Start Model Context Protocol stdio server
  --allow-dir <dir>     Confine MCP file reads/writes to allowed root directory (repeatable)
  -V, --version         Print soupdiff version
  -h, --help            Show this help text

Exit codes:
  0   No substantive differences (or below --fail-on-high threshold)
  1   Substantive differences or policy violations detected
  2   Unreadable, PARTIAL coverage, encrypted, corrupt, or budget exceeded
  64  Invalid CLI usage or unknown flag
`;

const SUPPORTED_EXTS = new Set([".pdf", ".docx", ".pptx"]);

function csvEscape(value: string | number | undefined): string {
  if (value === undefined) return "";
  const s = String(value);
  if (/[",\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function findingsToCsvRows(fileLabel: string, report: PdfRedlineReport): string[] {
  return report.findings.map((f) =>
    [
      fileLabel,
      f.id,
      f.displayIndex,
      f.severity,
      f.operation,
      f.location,
      f.classification,
      f.boxesA[0]?.page ?? f.anchorA?.page ?? "",
      f.boxesB[0]?.page ?? f.anchorB?.page ?? "",
      f.beforeText ?? "",
      f.afterText ?? "",
      f.numericDelta?.absDelta ?? "",
      f.numericDelta?.pctDelta ?? "",
      f.ruleId,
    ]
      .map(csvEscape)
      .join(","),
  );
}

const CSV_HEADER =
  "file,findingId,displayIndex,severity,operation,location,classification,pageA,pageB,before,after,absDelta,pctDelta,ruleId";

async function walkSupportedFiles(rootDir: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const walk = async (dir: string): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const ent of entries) {
      if (ent.name.startsWith(".")) continue;
      const full = join(dir, ent.name);
      if (ent.isDirectory()) {
        await walk(full);
      } else if (ent.isFile() && SUPPORTED_EXTS.has(extname(ent.name).toLowerCase())) {
        const rel = relative(rootDir, full).replace(/\\/g, "/");
        out.set(rel, full);
      }
    }
  };
  await walk(rootDir);
  return out;
}

interface ParsedCli {
  mcp: boolean;
  help: boolean;
  version: boolean;
  apply: boolean;
  allowDirs: string[];
  jsonMode: boolean;
  jsonOutPath?: string;
  markdownMode: boolean;
  markdownOutPath?: string;
  htmlOutPath?: string;
  csvOutPath?: string;
  outPdfPath?: string;
  outDirPath?: string;
  changedPagesOnly: boolean;
  ocrMode: "off" | "auto" | "force";
  ocrLang: string;
  policyPath?: string;
  reviewPath?: string;
  failOnHigh: boolean;
  suppressMargins: boolean;
  includeCoverSheet: boolean;
  passwordA?: string;
  passwordB?: string;
  maxPages?: number;
  timeoutMs?: number;
  positional: string[];
}

function parseCliArgs(args: string[]): ParsedCli {
  const parsed: ParsedCli = {
    mcp: false,
    help: false,
    version: false,
    apply: false,
    allowDirs: [],
    jsonMode: false,
    markdownMode: false,
    changedPagesOnly: false,
    ocrMode: "off",
    ocrLang: "eng",
    failOnHigh: false,
    suppressMargins: true,
    includeCoverSheet: true,
    positional: [],
  };

  const requireValue = (flag: string, idx: number): string => {
    const val = args[idx + 1];
    if (!val || val.startsWith("-")) {
      process.stderr.write(`Error: ${flag} requires a value.\n`);
      process.exit(64);
    }
    return val;
  };

  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "-h" || a === "--help") {
      parsed.help = true;
    } else if (a === "-V" || a === "--version") {
      parsed.version = true;
    } else if (a === "--mcp") {
      parsed.mcp = true;
    } else if (a === "--allow-dir") {
      parsed.allowDirs.push(resolve(requireValue(a, i)));
      i++;
    } else if (a === "--json") {
      parsed.jsonMode = true;
      const next = args[i + 1];
      if (next && !next.startsWith("-") && next.endsWith(".json")) {
        parsed.jsonOutPath = next;
        i++;
      }
    } else if (a === "--markdown") {
      parsed.markdownMode = true;
      const next = args[i + 1];
      if (next && !next.startsWith("-") && /\.(md|markdown)$/i.test(next)) {
        parsed.markdownOutPath = next;
        i++;
      }
    } else if (a === "--html") {
      parsed.htmlOutPath = requireValue(a, i);
      i++;
    } else if (a === "--csv") {
      parsed.csvOutPath = requireValue(a, i);
      i++;
    } else if (a === "--out") {
      parsed.outPdfPath = requireValue(a, i);
      i++;
    } else if (a === "--out-dir") {
      parsed.outDirPath = requireValue(a, i);
      i++;
    } else if (a === "--changed-only") {
      parsed.changedPagesOnly = true;
    } else if (a === "--apply") {
      parsed.apply = true;
    } else if (a === "--ocr") {
      const mode = requireValue(a, i);
      if (mode !== "off" && mode !== "auto" && mode !== "force") {
        process.stderr.write(`Error: --ocr must be one of off, auto, force (got "${mode}").\n`);
        process.exit(64);
      }
      parsed.ocrMode = mode;
      i++;
    } else if (a === "--ocr-lang") {
      parsed.ocrLang = requireValue(a, i);
      i++;
    } else if (a === "--policy") {
      parsed.policyPath = requireValue(a, i);
      i++;
    } else if (a === "--review") {
      parsed.reviewPath = requireValue(a, i);
      i++;
    } else if (a === "--fail-on-high") {
      parsed.failOnHigh = true;
    } else if (a === "--no-margins") {
      parsed.suppressMargins = false;
    } else if (a === "--no-cover") {
      parsed.includeCoverSheet = false;
    } else if (a === "--password") {
      const pw = requireValue(a, i);
      parsed.passwordA = pw;
      parsed.passwordB = pw;
      i++;
    } else if (a === "--password-a") {
      parsed.passwordA = requireValue(a, i);
      i++;
    } else if (a === "--password-b") {
      parsed.passwordB = requireValue(a, i);
      i++;
    } else if (a === "--max-pages") {
      const n = Number(requireValue(a, i));
      if (!Number.isInteger(n) || n <= 0) {
        process.stderr.write("Error: --max-pages must be a positive integer.\n");
        process.exit(64);
      }
      parsed.maxPages = n;
      i++;
    } else if (a === "--timeout-ms") {
      const n = Number(requireValue(a, i));
      if (!Number.isFinite(n) || n <= 0) {
        process.stderr.write("Error: --timeout-ms must be a positive number.\n");
        process.exit(64);
      }
      parsed.timeoutMs = n;
      i++;
    } else if (a.startsWith("-")) {
      process.stderr.write(`Error: Unknown flag "${a}". Run \`soupdiff --help\` for supported flags.\n`);
      process.exit(64);
    } else {
      parsed.positional.push(a);
    }
  }
  return parsed;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.length === 0) {
    process.stdout.write(USAGE);
    process.exit(0);
  }

  const cli = parseCliArgs(args);

  if (cli.help) {
    process.stdout.write(USAGE);
    process.exit(0);
  }

  if (cli.version) {
    process.stdout.write(`${SOUPDIFF_VERSION}\n`);
    process.exit(0);
  }

  if (cli.mcp) {
    await runMcpStdioServer({ allowDirs: cli.allowDirs });
    return;
  }

  // Git integration helpers: `soupdiff git-config [--apply]` and `soupdiff textconv <file>`
  if (cli.positional[0] === "git-config") {
    if (cli.apply) {
      applyLocalGitConfig();
      process.stdout.write(
        "Configured local repo Git diff.soupdiff.textconv and difftool.soupdiff.cmd.\nAdd `*.pdf diff=soupdiff`, `*.pptx diff=soupdiff`, `*.docx diff=soupdiff` to .gitattributes.\n",
      );
    } else {
      process.stdout.write(GIT_CONFIG_SNIPPET);
    }
    return;
  }

  if (cli.positional[0] === "textconv") {
    const filePath = cli.positional[1];
    if (!filePath) {
      process.stderr.write("Error: usage `soupdiff textconv <file.pdf|pptx|docx>`.\n");
      process.exitCode = 64;
      return;
    }
    const text = await renderGitTextconv(resolve(filePath));
    process.stdout.write(text);
    return;
  }

  // Standalone PowerPoint incremental build-up slide deduplication:
  // `soupdiff dedup <deck.pptx> [--out clean.pptx] [--json]`
  if (cli.positional[0] === "dedup") {
    const inputPath = cli.positional[1];
    if (!inputPath) {
      process.stderr.write("Error: usage `soupdiff dedup <deck.pptx> [--out clean.pptx] [--json]`.\n");
      process.exit(64);
    }
    const raw = new Uint8Array(await readFile(resolve(inputPath)));
    const dedup = deduplicatePptx(raw);
    if (cli.outPdfPath) {
      await writeFile(resolve(cli.outPdfPath), dedup.deduplicatedBytes);
    }
    const summary = {
      schemaVersion: "1.0",
      mode: "dedup_pptx",
      input: resolve(inputPath),
      output: cli.outPdfPath ? resolve(cli.outPdfPath) : null,
      originalSlideCount: dedup.originalSlideCount,
      finalSlideCount: dedup.finalSlideCount,
      removedSlideNumbers: dedup.removedSlideNumbers,
      chains: dedup.chains,
    };
    if (cli.jsonMode) {
      process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
    } else {
      process.stdout.write(
        `Deduplicated ${basename(inputPath)}: ${dedup.originalSlideCount} -> ${dedup.finalSlideCount} slides (removed ${dedup.removedSlideNumbers.length}: ${dedup.removedSlideNumbers.join(", ") || "none"})\n`,
      );
    }
    process.exit(0);
  }

  if (cli.positional.length !== 2) {
    process.stderr.write(
      "Error: provide exactly two paths (<v1> <v2> or <dirA/> <dirB/>), or pass --mcp.\n",
    );
    process.exit(64);
  }

  let policy: ComparisonPolicy | undefined;
  if (cli.policyPath) {
    try {
      policy = JSON.parse(await readFile(resolve(cli.policyPath), "utf8")) as ComparisonPolicy;
    } catch (err) {
      process.stderr.write(
        `Error loading policy file: ${err instanceof Error ? err.message : String(err)}\n`,
      );
      process.exit(64);
    }
  }

  let reviewSidecar: ReviewSidecarFile | undefined;
  if (cli.reviewPath) {
    try {
      reviewSidecar = JSON.parse(
        await readFile(resolve(cli.reviewPath), "utf8"),
      ) as ReviewSidecarFile;
    } catch (err) {
      process.stderr.write(
        `Error loading review sidecar: ${err instanceof Error ? err.message : String(err)}\n`,
      );
      process.exit(64);
    }
  }

  const [pathA, pathB] = cli.positional as [string, string];
  const resolvedA = resolve(pathA);
  const resolvedB = resolve(pathB);

  let statA;
  let statB;
  try {
    [statA, statB] = await Promise.all([stat(resolvedA), stat(resolvedB)]);
  } catch (err) {
    process.stderr.write(
      `Error accessing path: ${err instanceof Error ? err.message : String(err)}\n`,
    );
    process.exit(2);
  }

  const compareOpts = {
    suppressMargins: cli.suppressMargins,
    policy,
    ocrMode: cli.ocrMode,
    ocrLang: cli.ocrLang,
    ocrAdapter: cli.ocrMode !== "off" ? createNodeOcrAdapter() : undefined,
    passwords:
      cli.passwordA || cli.passwordB
        ? { a: cli.passwordA, b: cli.passwordB }
        : undefined,
    limits:
      cli.maxPages !== undefined || cli.timeoutMs !== undefined
        ? { maxPages: cli.maxPages, timeoutMs: cli.timeoutMs }
        : undefined,
  };

  // Batch directory comparison mode
  if (statA.isDirectory() && statB.isDirectory()) {
    // Astra #12 & #15: Refuse single-pair flags in batch directory mode rather than silently ignoring them.
    if (reviewSidecar) {
      process.stderr.write("Error: --review sidecar applies to a single document pair and cannot be used in batch directory mode.\n");
      process.exitCode = 64;
      return;
    }
    if (cli.htmlOutPath || cli.markdownMode || cli.markdownOutPath) {
      process.stderr.write("Error: --html and --markdown apply to single document pairs and are not yet supported in batch directory mode (use --json and/or --csv).\n");
      process.exitCode = 64;
      return;
    }
    const [filesA, filesB] = await Promise.all([
      walkSupportedFiles(resolvedA),
      walkSupportedFiles(resolvedB),
    ]);
    const allRels = [...new Set([...filesA.keys(), ...filesB.keys()])].sort();

    const addedFiles: string[] = [];
    const removedFiles: string[] = [];
    const pairedResults: Array<{ file: string; report: PdfRedlineReport }> = [];
    const erroredFiles: Array<{ file: string; error: string }> = [];
    const csvRows: string[] = [CSV_HEADER];

    if (cli.outDirPath) {
      await mkdir(resolve(cli.outDirPath), { recursive: true });
    }

    for (const rel of allRels) {
      const fA = filesA.get(rel);
      const fB = filesB.get(rel);
      if (!fA && fB) {
        addedFiles.push(rel);
        continue;
      }
      if (fA && !fB) {
        removedFiles.push(rel);
        continue;
      }
      if (!fA || !fB) continue;

      try {
        const [bufA, bufB] = await Promise.all([readFile(fA), readFile(fB)]);
        const bytesB = new Uint8Array(bufB);
        const report = await compareDocuments(new Uint8Array(bufA), bytesB, compareOpts);
        pairedResults.push({ file: rel, report });
        csvRows.push(...findingsToCsvRows(rel, report));

        if (cli.outDirPath && report.findings.length > 0 && (report.status === "OK" || report.status === "PARTIAL") && report.formatB === "pdf") {
          const redlineBytes = await exportRedlinePdf(bytesB, report, {
            includeCoverSheet: cli.includeCoverSheet,
            changedPagesOnly: cli.changedPagesOnly,
            fileNameA: basename(fA),
            fileNameB: basename(fB),
          });
          const outFile = join(resolve(cli.outDirPath), rel.replace(/\.pdf$/i, ".redline.pdf"));
          await mkdir(resolve(outFile, ".."), { recursive: true });
          await writeFile(outFile, redlineBytes);
        }
      } catch (err) {
        erroredFiles.push({
          file: rel,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    const batchPayload = {
      schemaVersion: "1.0",
      mode: "batch",
      dirA: resolvedA,
      dirB: resolvedB,
      summary: {
        pairedCount: pairedResults.length,
        addedCount: addedFiles.length,
        removedCount: removedFiles.length,
        erroredCount: erroredFiles.length,
        partialOrUnreadableCount: pairedResults.filter((r) => r.report.status !== "OK").length,
        totalFindings: pairedResults.reduce((s, r) => s + r.report.findings.length, 0),
        totalHighRisk: pairedResults.reduce((s, r) => s + r.report.summary.highRiskChanges, 0),
      },
      addedFiles,
      removedFiles,
      erroredFiles,
      results: pairedResults,
    };

    if (cli.csvOutPath) {
      await writeFile(resolve(cli.csvOutPath), `${csvRows.join("\n")}\n`, "utf8");
    }
    if (cli.jsonOutPath) {
      await writeFile(resolve(cli.jsonOutPath), `${JSON.stringify(batchPayload, null, 2)}\n`, "utf8");
    } else if (cli.jsonMode) {
      process.stdout.write(`${JSON.stringify(batchPayload, null, 2)}\n`);
    } else {
      process.stdout.write(
        `Batch comparison: ${batchPayload.summary.pairedCount} paired | ${addedFiles.length} added | ${removedFiles.length} removed | ${batchPayload.summary.totalFindings} findings (${batchPayload.summary.totalHighRisk} HIGH)\n`,
      );
      for (const r of pairedResults) {
        process.stdout.write(
          `  ${r.file}: ${r.report.status} (${r.report.findings.length} findings, ${r.report.summary.highRiskChanges} HIGH)\n`,
        );
      }
    }

    // Astra #16: Use process.exitCode instead of immediate process.exit() so large piped JSON flushes completely.
    if (batchPayload.summary.erroredCount > 0 || batchPayload.summary.partialOrUnreadableCount > 0) {
      process.exitCode = 2;
      return;
    }
    if (cli.failOnHigh) {
      process.exitCode = batchPayload.summary.totalHighRisk > 0 ? 1 : 0;
      return;
    }
    process.exitCode =
      batchPayload.summary.totalFindings > 0 || addedFiles.length > 0 || removedFiles.length > 0
        ? 1
        : 0;
    return;
  }

  if (statA.isDirectory() !== statB.isDirectory()) {
    process.stderr.write("Error: both inputs must be files or both must be directories.\n");
    process.exitCode = 64;
    return;
  }

  // Single-pair comparison mode
  const [bufA, bufB] = await Promise.all([readFile(resolvedA), readFile(resolvedB)]);
  const bytesB = new Uint8Array(bufB);
  const report = await compareDocuments(new Uint8Array(bufA), bytesB, compareOpts);

  // Astra #12: Strictly validate review sidecar schemaVersion + BOTH document hashes before use!
  if (reviewSidecar) {
    if (
      reviewSidecar.schemaVersion !== "1.0" ||
      reviewSidecar.docAHash !== report.docAHash ||
      reviewSidecar.docBHash !== report.docBHash
    ) {
      process.stderr.write(
        "Error: --review sidecar schemaVersion or docAHash/docBHash does not match the compared documents. Refusing to stamp mismatched review approvals.\n",
      );
      process.exitCode = 64;
      return;
    }
  }

  if (cli.outPdfPath && (report.status === "OK" || report.status === "PARTIAL") && report.formatB === "pdf") {
    const redlineBytes = await exportRedlinePdf(bytesB, report, {
      includeCoverSheet: cli.includeCoverSheet,
      changedPagesOnly: cli.changedPagesOnly,
      fileNameA: basename(pathA),
      fileNameB: basename(pathB),
      reviewState: reviewSidecar?.reviews,
    });
    await writeFile(resolve(cli.outPdfPath), redlineBytes);
    if (!cli.jsonMode) {
      process.stderr.write(`Wrote annotated redline PDF -> ${resolve(cli.outPdfPath)}\n`);
    }
  }

  if (cli.htmlOutPath) {
    const html = formatOfflineHtmlReport(report, {
      fileNameA: basename(pathA),
      fileNameB: basename(pathB),
      reviewState: reviewSidecar?.reviews,
    });
    await writeFile(resolve(cli.htmlOutPath), html, "utf8");
    if (!cli.jsonMode) {
      process.stderr.write(`Wrote offline HTML redline report -> ${resolve(cli.htmlOutPath)}\n`);
    }
  }

  if (cli.csvOutPath) {
    const rows = [CSV_HEADER, ...findingsToCsvRows(basename(pathB), report)];
    await writeFile(resolve(cli.csvOutPath), `${rows.join("\n")}\n`, "utf8");
  }

  if (cli.markdownOutPath) {
    const md = formatDeparturesMarkdown(report, {
      fileNameA: basename(pathA),
      fileNameB: basename(pathB),
      reviewState: reviewSidecar?.reviews,
    });
    await writeFile(resolve(cli.markdownOutPath), md, "utf8");
  }

  if (cli.jsonOutPath) {
    await writeFile(resolve(cli.jsonOutPath), `${JSON.stringify(report, null, 2)}\n`, "utf8");
  } else if (cli.jsonMode) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else if (cli.markdownMode && !cli.markdownOutPath) {
    process.stdout.write(
      formatDeparturesMarkdown(report, {
        fileNameA: basename(pathA),
        fileNameB: basename(pathB),
        reviewState: reviewSidecar?.reviews,
      }),
    );
  } else {
    process.stdout.write(`${formatTerminalReport(report, pathA, pathB)}\n`);
  }

  if (report.status !== "OK") {
    process.exitCode = 2;
    return;
  }
  if (cli.failOnHigh) {
    process.exitCode = report.summary.highRiskChanges > 0 ? 1 : 0;
    return;
  }
  process.exitCode = report.findings.length > 0 ? 1 : 0;
}

main().catch((err) => {
  process.stderr.write(`Fatal error: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(2);
});
