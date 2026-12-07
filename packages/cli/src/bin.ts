#!/usr/bin/env node
import { readFile, writeFile } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { comparePdfs, exportRedlinePdf } from "@algosoup/soupdiff";
import { formatTerminalReport } from "./formatTerminal.js";
import { runMcpStdioServer } from "./mcpServer.js";

const USAGE = `soupdiff — Zero-upload, reflow-aware PDF & contract redline CLI + MCP

Usage:
  soupdiff <v1.pdf> <v2.pdf> [options]
  soupdiff --mcp

Options:
  --json             Emit machine-readable PdfRedlineReport JSON to stdout
  --out <path.pdf>   Export annotated Redline PDF with native highlight & comment annotations
  --no-cover         Omit the Page 1 executive summary cover sheet when using --out
  --fail-on-high     Exit 1 only when HIGH-risk numeric/modal changes exist (default: exit 1 on any diff)
  --no-margins       Disable repeating header/footer suppression
  --mcp              Start Model Context Protocol stdio server exposing compare_pdfs
  -h, --help         Show this help text

Exit codes:
  0  No substantive differences (or below --fail-on-high threshold)
  1  Substantive differences detected
  2  Unreadable, encrypted, scanned (no text layer), or invalid input
`;

async function main(): Promise<void> {
  const args = process.argv.slice(2);

  if (args.includes("--mcp")) {
    await runMcpStdioServer();
    return;
  }

  if (args.length === 0 || args.includes("-h") || args.includes("--help")) {
    process.stdout.write(USAGE);
    process.exit(0);
  }

  const jsonMode = args.includes("--json");
  const failOnHigh = args.includes("--fail-on-high");
  const suppressMargins = !args.includes("--no-margins");
  const includeCoverSheet = !args.includes("--no-cover");

  let outPdfPath: string | undefined;
  const positional: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--out") {
      outPdfPath = args[++i];
      if (!outPdfPath) {
        process.stderr.write("Error: --out requires a target PDF file path.\n");
        process.exit(2);
      }
    } else if (!a.startsWith("-")) {
      positional.push(a);
    }
  }

  if (positional.length !== 2) {
    process.stderr.write("Error: provide exactly two PDF paths (<v1.pdf> <v2.pdf>), or pass --mcp.\n");
    process.exit(2);
  }

  const [fileA, fileB] = positional as [string, string];

  let bufA: Buffer;
  let bufB: Buffer;
  try {
    [bufA, bufB] = await Promise.all([readFile(resolve(fileA)), readFile(resolve(fileB))]);
  } catch (err) {
    process.stderr.write(`Error reading PDF file: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(2);
  }

  const bytesB = new Uint8Array(bufB);
  const report = await comparePdfs(new Uint8Array(bufA), bytesB, {
    suppressMargins,
  });

  if (outPdfPath && report.status === "OK") {
    const redlineBytes = await exportRedlinePdf(bytesB, report, {
      includeCoverSheet,
      fileNameA: basename(fileA),
      fileNameB: basename(fileB),
    });
    await writeFile(resolve(outPdfPath), redlineBytes);
    if (!jsonMode) {
      process.stderr.write(`Wrote annotated redline PDF -> ${resolve(outPdfPath)}\n`);
    }
  }

  if (jsonMode) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    process.stdout.write(`${formatTerminalReport(report, fileA, fileB)}\n`);
  }

  if (report.status === "UNREADABLE") {
    process.exit(2);
  }
  if (failOnHigh) {
    process.exit(report.summary.highRiskChanges > 0 ? 1 : 0);
  }
  process.exit(report.findings.length > 0 ? 1 : 0);
}

main().catch((err) => {
  process.stderr.write(`Fatal error: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(2);
});
