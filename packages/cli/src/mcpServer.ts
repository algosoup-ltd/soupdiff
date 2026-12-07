import { readFile, writeFile } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { comparePdfs, exportRedlinePdf } from "@algosoup/soupdiff";
import { z } from "zod";

const CompareArgsSchema = z.object({
  pathA: z.string().min(1, "pathA is required"),
  pathB: z.string().min(1, "pathB is required"),
  severityFilter: z.enum(["ALL", "HIGH", "MEDIUM"]).optional().default("ALL"),
  suppressMargins: z.boolean().optional().default(true),
  outputPdfPath: z.string().optional(),
  includeCoverSheet: z.boolean().optional().default(true),
});

export function createSoupDiffMcpServer(): Server {
  const server = new Server(
    { name: "soupdiff", version: "0.1.0" },
    { capabilities: { tools: {} } },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [
      {
        name: "compare_pdfs",
        description:
          "Compare two local PDF files (v1 vs v2) with reflow-aware cross-page layout alignment, 2D table matching, moved-clause detection, and HIGH numeric/modal risk escalation. Runs 100% locally with zero bytes uploaded.",
        inputSchema: {
          type: "object",
          properties: {
            pathA: {
              type: "string",
              description: "Absolute or workspace-relative path to baseline PDF (v1).",
            },
            pathB: {
              type: "string",
              description: "Absolute or workspace-relative path to revised PDF (v2).",
            },
            severityFilter: {
              type: "string",
              enum: ["ALL", "HIGH", "MEDIUM"],
              description: "Optional filter to return only HIGH or MEDIUM+ findings.",
            },
            suppressMargins: {
              type: "boolean",
              description: "Suppress repeating headers/footers/page numbers (default true).",
            },
            outputPdfPath: {
              type: "string",
              description: "Optional local file path to write an annotated Redline PDF binary.",
            },
            includeCoverSheet: {
              type: "boolean",
              description: "Include Page 1 executive summary cover sheet when writing outputPdfPath (default true).",
            },
          },
          required: ["pathA", "pathB"],
        },
      },
    ],
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    if (request.params.name !== "compare_pdfs") {
      return {
        isError: true,
        content: [{ type: "text", text: `Unknown tool: ${request.params.name}` }],
      };
    }

    const parsed = CompareArgsSchema.safeParse(request.params.arguments);
    if (!parsed.success) {
      return {
        isError: true,
        content: [{ type: "text", text: `Invalid arguments: ${parsed.error.message}` }],
      };
    }

    const { pathA, pathB, severityFilter, suppressMargins, outputPdfPath, includeCoverSheet } =
      parsed.data;
    try {
      const [bufA, bufB] = await Promise.all([
        readFile(resolve(pathA)),
        readFile(resolve(pathB)),
      ]);
      const bytesB = new Uint8Array(bufB);
      const report = await comparePdfs(new Uint8Array(bufA), bytesB, {
        suppressMargins,
      });

      let exportedRedlinePdfPath: string | undefined;
      if (outputPdfPath && report.status === "OK") {
        const redlineBytes = await exportRedlinePdf(bytesB, report, {
          includeCoverSheet,
          fileNameA: basename(pathA),
          fileNameB: basename(pathB),
        });
        exportedRedlinePdfPath = resolve(outputPdfPath);
        await writeFile(exportedRedlinePdfPath, redlineBytes);
      }

      const filteredFindings =
        severityFilter === "HIGH"
          ? report.findings.filter((f) => f.severity === "HIGH")
          : severityFilter === "MEDIUM"
            ? report.findings.filter((f) => f.severity !== "LOW")
            : report.findings;

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                ...report,
                findings: filteredFindings,
                ...(exportedRedlinePdfPath ? { exportedRedlinePdfPath } : {}),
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
            text: `Failed to compare PDFs: ${err instanceof Error ? err.message : String(err)}`,
          },
        ],
      };
    }
  });

  return server;
}

export async function runMcpStdioServer(): Promise<void> {
  const server = createSoupDiffMcpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
