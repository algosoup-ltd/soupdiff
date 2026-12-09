/**
 * soupdiff-bench v1.0 — Multi-Scale Latency, Memory & Budget Gate Benchmark (100p / 500p / 1,000p)
 *
 * Proves linear scaling without O(N^2) blowups, measures cold/warm latency and RSS across
 * 100-page, 500-page, and 1,000-page contracts with repeating headers/footers and buried HIGH edits,
 * and verifies that `limits.maxPages` fails closed cleanly before decoding oversized inputs.
 */
import { PDFDocument, StandardFonts } from "pdf-lib";
import { comparePdfs } from "../../packages/core/src/index.js";

export interface ScalePointResult {
  pagesA: number;
  pagesB: number;
  bytesA: number;
  bytesB: number;
  coldMs: number;
  warmMedianMs: number;
  rssMb: number;
  status: string;
  findings: number;
  highRisk: number;
  marginsSuppressed: number;
  buriedEditsRecovered: number;
  buriedEditsTotal: number;
}

export interface ScaleBenchSummary {
  points: ScalePointResult[];
  budgetGateMs: number;
  budgetGateStatus: string;
}

async function generateLargeContractPair(pageCount: number): Promise<{
  pdfA: Uint8Array;
  pdfB: Uint8Array;
  expectedNeedles: string[];
}> {
  const build = async (isV2: boolean): Promise<Uint8Array> => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const bold = await doc.embedFont(StandardFonts.HelveticaBold);

    const pEarly = Math.max(2, Math.floor(pageCount * 0.1));
    const pMid = Math.max(3, Math.floor(pageCount * 0.5));
    const pLate = Math.max(4, Math.floor(pageCount * 0.92));

    for (let p = 1; p <= pageCount; p++) {
      const page = doc.addPage([595, 842]);
      // Repeating header & footer on every page
      page.drawText("MASTER SYNDICATED CREDIT FACILITY — CONFIDENTIAL", {
        x: 48,
        y: 816,
        size: 8,
        font,
      });
      page.drawText(`Page ${p} of ${pageCount}`, {
        x: 490,
        y: 24,
        size: 8,
        font,
      });

      let y = 760;
      page.drawText(`ARTICLE ${p}. COVENANTS AND OPERATIONAL PROVISIONS`, {
        x: 48,
        y,
        size: 11,
        font: bold,
      });
      y -= 26;

      const clauses = [
        `${p}.1 Borrower maintains corporate existence, insurance coverage, and quarterly reporting across all operating subsidiaries.`,
        `${p}.2 Notice delivery occurs electronically to the Facility Agent within five business days of any material corporate event.`,
        `${p}.3 Compliance certificates accompany unaudited consolidated financial statements prepared under applicable accounting rules.`,
        `${p}.4 All representations survive closing for the duration of commitments under this Facility Agreement.`,
      ];

      if (p === pEarly) {
        clauses[1] = isV2
          ? `${p}.2 Aggregate liquidity threshold shall remain above $250,000 at every quarter-end measurement date.`
          : `${p}.2 Aggregate liquidity threshold shall remain above $100,000 at every quarter-end measurement date.`;
      }
      if (p === pMid) {
        clauses[2] = isV2
          ? `${p}.3 Borrower shall not notify Lenders within 24 hours of a designated covenant waiver event.`
          : `${p}.3 Borrower shall notify Lenders within 24 hours of a designated covenant waiver event.`;
      }
      if (p === pLate) {
        clauses[1] = isV2
          ? `${p}.2 Settlement grace period extends to 90 days following receipt of written default notice.`
          : `${p}.2 Settlement grace period extends to 30 days following receipt of written default notice.`;
      }

      if (isV2 && p === 2) {
        clauses.splice(
          1,
          0,
          "2.1A Additional ESG reporting rider inserted in v2 requiring annual emissions disclosure.",
        );
      }

      for (const c of clauses) {
        page.drawText(c, { x: 48, y, size: 10, font });
        y -= 34;
      }
    }
    return doc.save();
  };

  const [pdfA, pdfB] = await Promise.all([build(false), build(true)]);
  return {
    pdfA,
    pdfB,
    expectedNeedles: ["250,000", "shall not", "90 days", "ESG reporting rider"],
  };
}

export async function runScaleBenchmark(): Promise<ScaleBenchSummary> {
  const sizes = [100, 500, 1000];
  const points: ScalePointResult[] = [];
  let lastPdfA: Uint8Array | null = null;
  let lastPdfB: Uint8Array | null = null;

  for (const pageCount of sizes) {
    const { pdfA, pdfB, expectedNeedles } = await generateLargeContractPair(pageCount);
    lastPdfA = pdfA;
    lastPdfB = pdfB;

    const tCold0 = performance.now();
    const report = await comparePdfs(pdfA, pdfB);
    const coldMs = Math.round(performance.now() - tCold0);

    const warmCount = pageCount >= 1000 ? 1 : 2;
    const warmTimes: number[] = [];
    for (let i = 0; i < warmCount; i++) {
      const t0 = performance.now();
      await comparePdfs(pdfA, pdfB);
      warmTimes.push(performance.now() - t0);
    }
    warmTimes.sort((a, b) => a - b);
    const warmMedianMs = Math.round(warmTimes[Math.floor(warmTimes.length / 2)] ?? coldMs);
    const rssMb = Math.round(process.memoryUsage().rss / (1024 * 1024));

    const corpusText = report.findings
      .map((f) => `${f.title} ${f.beforeText ?? ""} ${f.afterText ?? ""}`)
      .join("\n");
    const recovered = expectedNeedles.filter((n) =>
      corpusText.toLowerCase().includes(n.toLowerCase()),
    ).length;

    points.push({
      pagesA: report.summary.pagesA,
      pagesB: report.summary.pagesB,
      bytesA: pdfA.byteLength,
      bytesB: pdfB.byteLength,
      coldMs,
      warmMedianMs,
      rssMb,
      status: report.status,
      findings: report.findings.length,
      highRisk: report.summary.highRiskChanges,
      marginsSuppressed: report.summary.ignoredPaginationNoiseItems,
      buriedEditsRecovered: recovered,
      buriedEditsTotal: expectedNeedles.length,
    });
  }

  // Verify hard maxPages budget gate refuses 1,000p PDF fast without OOM
  const tBudget0 = performance.now();
  const budgetRep = await comparePdfs(lastPdfA!, lastPdfB!, { limits: { maxPages: 50 } });
  const budgetGateMs = Math.round(performance.now() - tBudget0);

  return {
    points,
    budgetGateMs,
    budgetGateStatus: budgetRep.status,
  };
}
