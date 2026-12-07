import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { comparePdfs, type PdfRedlineReport } from "@algosoup/soupdiff";
import { describe, expect, it } from "vitest";

const execFileAsync = promisify(execFile);
const here = dirname(fileURLToPath(import.meta.url));
const binPath = resolve(here, "../dist/bin.js");
const samplesDir = resolve(here, "../../../apps/labs-demo/public/samples");

async function runCli(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [binPath, ...args]);
    return { code: 0, stdout, stderr };
  } catch (err) {
    const e = err as { code?: number; stdout?: string; stderr?: string };
    return { code: Number(e.code ?? 1), stdout: e.stdout ?? "", stderr: e.stderr ?? "" };
  }
}

describe("I3 — CLI Exit Codes & Cross-Surface Parity (Library == CLI == MCP)", () => {
  it("CLI exits 1 on changed PDF, exits 0 on identical PDF, and exits 2 on scanned PDF", async () => {
    const msaA = resolve(samplesDir, "msa-contract-v1.pdf");
    const msaB = resolve(samplesDir, "msa-contract-v2.pdf");
    const scanA = resolve(samplesDir, "scanned-exhibit-v1.pdf");
    const scanB = resolve(samplesDir, "scanned-exhibit-v2.pdf");

    const diffRun = await runCli([msaA, msaB, "--json"]);
    expect(diffRun.code).toBe(1);
    const cliReport = JSON.parse(diffRun.stdout) as PdfRedlineReport;

    const libReport = await comparePdfs(
      new Uint8Array(await readFile(msaA)),
      new Uint8Array(await readFile(msaB)),
    );
    expect(cliReport.findings).toEqual(libReport.findings);
    expect(cliReport.summary).toEqual(libReport.summary);

    const sameRun = await runCli([msaA, msaA, "--json"]);
    expect(sameRun.code).toBe(0);
    expect((JSON.parse(sameRun.stdout) as PdfRedlineReport).findings).toHaveLength(0);

    const scanRun = await runCli([scanA, scanB, "--json"]);
    expect(scanRun.code).toBe(2);
    expect((JSON.parse(scanRun.stdout) as PdfRedlineReport).status).toBe("UNREADABLE");
  });

  it("MCP stdio server advertises compare_pdfs and returns identical findings to core library", async () => {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [binPath, "--mcp"],
    });
    const client = new Client({ name: "soupdiff-test-client", version: "0.1.0" });
    await client.connect(transport);

    try {
      const listed = await client.listTools();
      expect(listed.tools.some((t) => t.name === "compare_pdfs")).toBe(true);

      const rateA = resolve(samplesDir, "rate-card-v1.pdf");
      const rateB = resolve(samplesDir, "rate-card-v2.pdf");

      const called = await client.callTool({
        name: "compare_pdfs",
        arguments: { pathA: rateA, pathB: rateB },
      });

      const firstBlock = (called.content as Array<{ type: string; text?: string }>)[0];
      expect(firstBlock?.type).toBe("text");
      const mcpReport = JSON.parse(firstBlock!.text!) as PdfRedlineReport;

      const libReport = await comparePdfs(
        new Uint8Array(await readFile(rateA)),
        new Uint8Array(await readFile(rateB)),
      );
      expect(mcpReport.findings).toEqual(libReport.findings);
      expect(mcpReport.summary).toEqual(libReport.summary);
    } finally {
      await client.close();
    }
  });

  it("CLI --out writes a valid annotated Redline PDF binary locally", async () => {
    const dir = await mkdtemp(join(tmpdir(), "soupdiff-out-"));
    try {
      const msaA = resolve(samplesDir, "msa-contract-v1.pdf");
      const msaB = resolve(samplesDir, "msa-contract-v2.pdf");
      const outPdf = join(dir, "msa-redline.pdf");

      const run = await runCli([msaA, msaB, "--out", outPdf, "--json"]);
      expect(run.code).toBe(1);
      const info = await stat(outPdf);
      expect(info.size).toBeGreaterThan(10_000);
      const header = (await readFile(outPdf)).subarray(0, 5).toString("ascii");
      expect(header).toBe("%PDF-");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
