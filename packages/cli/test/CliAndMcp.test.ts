import { execFile } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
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

describe("I3 & Wave 2 — CLI Exit Codes, Policy/Batch/CSV, Paginated MCP & Path Confinement", () => {
  it("CLI exits 1 on changed PDF, 0 on identical, 2 on scanned, and 64 on unknown flags", async () => {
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

    const badFlagRun = await runCli([msaA, msaB, "--totally-unknown-flag"]);
    expect(badFlagRun.code).toBe(64);
    expect(badFlagRun.stderr).toContain("Unknown flag");
  });

  it("CLI supports batch folder comparison, deterministic policy files, and analyst CSV export", async () => {
    const work = await mkdtemp(join(tmpdir(), "soupdiff-batch-"));
    try {
      const dirA = join(work, "v1");
      const dirB = join(work, "v2");
      await Promise.all([mkdir(dirA), mkdir(dirB)]);

      await copyFile(resolve(samplesDir, "msa-contract-v1.pdf"), join(dirA, "msa.pdf"));
      await copyFile(resolve(samplesDir, "msa-contract-v2.pdf"), join(dirB, "msa.pdf"));
      await copyFile(resolve(samplesDir, "rate-card-v1.pdf"), join(dirA, "rates.pdf"));
      await copyFile(resolve(samplesDir, "rate-card-v1.pdf"), join(dirB, "rates.pdf"));
      await copyFile(resolve(samplesDir, "offer-letter-v2.pdf"), join(dirB, "new-offer.pdf"));

      const policyFile = join(work, "soupdiff.policy.json");
      await writeFile(
        policyFile,
        JSON.stringify({
          schemaVersion: "1.0",
          highRiskTerms: ["residency"],
          ignorePatterns: ["BASELINE DRAFT"],
        }),
        "utf8",
      );

      const csvPath = join(work, "findings.csv");
      const run = await runCli([dirA, dirB, "--policy", policyFile, "--csv", csvPath, "--json"]);
      expect(run.code).toBe(1);

      const batch = JSON.parse(run.stdout) as {
        mode: string;
        addedFiles: string[];
        removedFiles: string[];
        summary: { pairedCount: number; totalFindings: number };
      };
      expect(batch.mode).toBe("batch");
      expect(batch.summary.pairedCount).toBe(2);
      expect(batch.addedFiles).toEqual(["new-offer.pdf"]);
      expect(batch.removedFiles).toEqual([]);

      const csv = await readFile(csvPath, "utf8");
      expect(csv.split("\n")[0]).toContain("findingId,displayIndex,severity,operation,location");
      expect(csv).toContain("msa.pdf");
      // Ignored pattern must be excluded from exported rows
      expect(csv).not.toContain("BASELINE DRAFT");
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  });

  it("MCP server exposes compare_pdfs, get_findings pagination, export_redline_pdf, and enforces --allow-dir", async () => {
    const outDir = await mkdtemp(join(tmpdir(), "soupdiff-mcp-"));
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [binPath, "--mcp", "--allow-dir", samplesDir, "--allow-dir", outDir],
    });
    const client = new Client({ name: "soupdiff-test-client", version: "1.0.0" });
    await client.connect(transport);

    try {
      const listed = await client.listTools();
      const names = listed.tools.map((t) => t.name);
      expect(names).toContain("compare_pdfs");
      expect(names).toContain("get_findings");
      expect(names).toContain("export_redline_pdf");
      const compareTool = listed.tools.find((t) => t.name === "compare_pdfs");
      const compareProps = (compareTool?.inputSchema as { properties?: Record<string, unknown> })?.properties ?? {};
      expect(compareProps).toHaveProperty("passwordA");
      expect(compareProps).toHaveProperty("docxTrackedChangesMode");
      expect(compareProps).toHaveProperty("collapseDuplicateSlides");

      const rateA = resolve(samplesDir, "rate-card-v1.pdf");
      const rateB = resolve(samplesDir, "rate-card-v2.pdf");

      // Default call omits heavy geometry boxes and returns compact handle + pagination metadata + nonFullCoverage
      const compactCall = await client.callTool({
        name: "compare_pdfs",
        arguments: { pathA: rateA, pathB: rateB, limit: 2 },
      });
      const compactJson = JSON.parse(
        (compactCall.content as Array<{ text: string }>)[0]!.text,
      ) as {
        reportId: string;
        hasMore: boolean;
        nextCursor: number | null;
        nonFullCoverage: Array<{ side: string; page: number; status: string }>;
        findings: Array<Record<string, unknown>>;
        summary: PdfRedlineReport["summary"];
      };
      expect(compactJson.reportId).toMatch(/^rpt_[0-9a-f]{12}$/);
      expect(compactJson.nonFullCoverage).toEqual([]);
      expect(compactJson.findings).toHaveLength(2);
      expect(compactJson.findings[0]).not.toHaveProperty("boxesB");

      // Scanned PDF call reports nonFullCoverage records explicitly alongside UNREADABLE status
      const scanCall = await client.callTool({
        name: "compare_pdfs",
        arguments: {
          pathA: resolve(samplesDir, "scanned-exhibit-v1.pdf"),
          pathB: resolve(samplesDir, "scanned-exhibit-v2.pdf"),
        },
      });
      const scanJson = JSON.parse((scanCall.content as Array<{ text: string }>)[0]!.text) as {
        status: string;
        nonFullCoverage: Array<{ side: string; page: number; status: string }>;
      };
      expect(scanJson.status).toBe("UNREADABLE");
      expect(scanJson.nonFullCoverage.length).toBeGreaterThan(0);
      expect(scanJson.nonFullCoverage.every((c) => c.status === "UNREADABLE")).toBe(true);

      // Paginate via get_findings with includeGeometry: true and verify full parity with library
      const libReport = await comparePdfs(
        new Uint8Array(await readFile(rateA)),
        new Uint8Array(await readFile(rateB)),
      );
      const pageAll = await client.callTool({
        name: "get_findings",
        arguments: { reportId: compactJson.reportId, cursor: 0, limit: 50, includeGeometry: true },
      });
      const pageJson = JSON.parse((pageAll.content as Array<{ text: string }>)[0]!.text) as {
        findings: PdfRedlineReport["findings"];
      };
      expect(pageJson.findings).toEqual(libReport.findings);
      expect(compactJson.summary).toEqual(libReport.summary);

      // Export inside allowed outDir succeeds
      const allowedOut = join(outDir, "mcp-redline.pdf");
      const exportOk = await client.callTool({
        name: "export_redline_pdf",
        arguments: { reportId: compactJson.reportId, outputPdfPath: allowedOut },
      });
      expect(exportOk.isError).toBeFalsy();
      expect((await stat(allowedOut)).size).toBeGreaterThan(5_000);

      // Path traversal outside --allow-dir MUST fail loudly
      const traversal = await client.callTool({
        name: "export_redline_pdf",
        arguments: {
          reportId: compactJson.reportId,
          outputPdfPath: join(outDir, "..", "escaped-redline.pdf"),
        },
      });
      expect(traversal.isError).toBe(true);

      // Astra #1: Existing symlink inside --allow-dir pointing outside MUST be refused (no overwrite!)
      const externalTarget = join(tmpdir(), `soupdiff-symlink-sentinel-${Date.now()}.txt`);
      await writeFile(externalTarget, "DO_NOT_OVERWRITE", "utf8");
      const evilLink = join(outDir, "evil-link.pdf");
      await symlink(externalTarget, evilLink);
      try {
        const symWrite = await client.callTool({
          name: "export_redline_pdf",
          arguments: { reportId: compactJson.reportId, outputPdfPath: evilLink },
        });
        expect(symWrite.isError).toBe(true);
        expect(await readFile(externalTarget, "utf8")).toBe("DO_NOT_OVERWRITE");
      } finally {
        await rm(externalTarget, { force: true });
      }
    } finally {
      await client.close();
      await rm(outDir, { recursive: true, force: true });
    }
  });

  it("Astra #12: CLI --review refuses sidecar whose docAHash/docBHash does not match compared files", async () => {
    const dir = await mkdtemp(join(tmpdir(), "soupdiff-review-"));
    try {
      const msaA = resolve(samplesDir, "msa-contract-v1.pdf");
      const msaB = resolve(samplesDir, "msa-contract-v2.pdf");
      const badSidecar = join(dir, "stale.soupdiff-review.json");
      await writeFile(
        badSidecar,
        JSON.stringify({
          schemaVersion: "1.0",
          docAHash: "0".repeat(64),
          docBHash: "f".repeat(64),
          reviews: {},
        }),
        "utf8",
      );
      const run = await runCli([msaA, msaB, "--review", badSidecar, "--out", join(dir, "out.pdf")]);
      expect(run.code).toBe(64);
      expect(run.stderr).toContain("does not match");
    } finally {
      await rm(dir, { recursive: true, force: true });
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

  it("CLI supports --changed-only, --markdown, --html, git-config, textconv, and live --ocr auto", async () => {
    const dir = await mkdtemp(join(tmpdir(), "soupdiff-extras-"));
    try {
      const megaA = resolve(samplesDir, "mega-credit-v1.pdf");
      const megaB = resolve(samplesDir, "mega-credit-v2.pdf");
      const outPdf = join(dir, "changed-only.pdf");
      const outHtml = join(dir, "report.html");
      const outMd = join(dir, "departures.md");

      const run = await runCli([
        megaA,
        megaB,
        "--out",
        outPdf,
        "--changed-only",
        "--html",
        outHtml,
        "--markdown",
        outMd,
      ]);
      expect(run.code).toBe(1);

      const md = await readFile(outMd, "utf8");
      expect(md).toContain("# Departures Table");
      expect(md).toContain("HIGH");

      const html = await readFile(outHtml, "utf8");
      expect(html).toContain("<!doctype html>");
      expect(html).toContain("100% Offline HTML");

      const gitCfg = await runCli(["git-config"]);
      expect(gitCfg.code).toBe(0);
      expect(gitCfg.stdout).toContain("diff.soupdiff.textconv");

      const textconv = await runCli(["textconv", resolve(samplesDir, "offer-letter-v1.pdf")]);
      expect(textconv.code).toBe(0);
      expect(textconv.stdout).toContain("--- Page 1 ---");

      // Astra R3 #3: textconv on scanned PDFs emits distinct UNREPRESENTED_SCAN_PAGE digests!
      const scanA = resolve(samplesDir, "scanned-exhibit-v1.pdf");
      const scanB = resolve(samplesDir, "scanned-exhibit-v2.pdf");
      const tcScanA = await runCli(["textconv", scanA]);
      const tcScanB = await runCli(["textconv", scanB]);
      expect(tcScanA.code).toBe(0);
      expect(tcScanA.stdout).toContain("UNREPRESENTED_SCAN_PAGE");
      expect(tcScanA.stdout).not.toBe(tcScanB.stdout);

      // Astra R3 #15: batch folder mode refuses unsupported --html / --markdown with exit 64
      const dirA = join(dir, "dA");
      const dirB = join(dir, "dB");
      await Promise.all([mkdir(dirA), mkdir(dirB)]);
      const batchBadHtml = await runCli([dirA, dirB, "--html", join(dir, "bad.html")]);
      expect(batchBadHtml.code).toBe(64);
      expect(batchBadHtml.stderr).toContain("not yet supported in batch");

      // Live local Node OCR (--ocr auto) against image-only scanned PDFs
      const ocrRun = await runCli([scanA, scanB, "--ocr", "auto", "--json"]);
      // Scanned exhibit has real edits (GBP 50,000 -> GBP 75,000, shall -> shall not)
      expect([1, 2]).toContain(ocrRun.code);
      const ocrReport = JSON.parse(ocrRun.stdout) as PdfRedlineReport;
      expect(ocrReport.engine.extractor).toBe("tesseract-ocr");
      expect(ocrReport.findings.length).toBeGreaterThan(0);
      const joined = JSON.stringify(ocrReport.findings);
      expect(joined).toMatch(/75,000|shall not|30/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 30_000);

  it("CLI --version and -V print exact semver version from manifest and exit 0", async () => {
    const manifest = JSON.parse(
      await readFile(resolve(here, "../package.json"), "utf8"),
    ) as { version: string };
    const longFlag = await runCli(["--version"]);
    expect(longFlag.code).toBe(0);
    expect(longFlag.stdout.trim()).toBe(manifest.version);

    const shortFlag = await runCli(["-V"]);
    expect(shortFlag.code).toBe(0);
    expect(shortFlag.stdout.trim()).toBe(manifest.version);
  });
});
