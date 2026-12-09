import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import * as pdfjsLib from "pdfjs-dist/legacy/build/pdf.mjs";
import { describe, expect, it } from "vitest";
import { comparePdfs, exportRedlinePdf } from "../src/index.js";
import { buildSamplePairById } from "./fixtures/buildSamplePdfs.js";

const PAGE_W = 595.28;
const PAGE_H = 841.89;

/** Builds a real PDF containing a pure borderless GAAP financial statement (zero vertical or horizontal borders). */
async function buildBorderlessFinancialPdf(v2: boolean): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const body = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([PAGE_W, PAGE_H]);

  page.drawText("ACME HOLDINGS PLC — CONDENSED INCOME STATEMENT (BORDERLESS)", {
    x: 50,
    y: PAGE_H - 60,
    size: 11.5,
    font: bold,
    color: rgb(0.08, 0.08, 0.08),
  });

  const colX = [50, 270, 385, 485];
  const headers = ["Line Item", "FY 2025", "FY 2026", "YoY Delta"];
  const rows = v2
    ? [
        ["Gross Revenue", "£84.2M", "£96.5M", "+14.6%"],
        ["Net R&D Spend", "£6.1M", "£7.8M", "+27.9%"],
        ["Cost of Goods Sold", "£42.0M", "£47.1M", "+12.1%"],
        ["Gross Profit", "£42.2M", "£49.4M", "+17.1%"],
        ["Adjusted EBITDA", "£18.4M", "£16.1M", "-12.5%"],
        ["Operating Cash Flow", "£14.9M", "£15.8M", "+6.0%"],
      ]
    : [
        ["Gross Revenue", "£84.2M", "£96.5M", "+14.6%"],
        ["Cost of Goods Sold", "£42.0M", "£47.1M", "+12.1%"],
        ["Gross Profit", "£42.2M", "£49.4M", "+17.1%"],
        ["Adjusted EBITDA", "£18.4M", "£19.6M", "+6.5%"],
        ["Operating Cash Flow", "£14.9M", "£15.8M", "+6.0%"],
      ];

  let y = PAGE_H - 96;
  headers.forEach((h, i) => {
    page.drawText(h, { x: colX[i]!, y, size: 9.5, font: bold, color: rgb(0.1, 0.1, 0.1) });
  });
  y -= 20;

  for (const r of rows) {
    r.forEach((cell, i) => {
      page.drawText(cell, { x: colX[i]!, y, size: 9.5, font: body, color: rgb(0.15, 0.15, 0.15) });
    });
    y -= 19;
  }

  return doc.save();
}

/** Builds a real 2-page PDF with a 24-row bordered pricing table splitting across Page 1 -> Page 2 with repeated headers. */
async function buildSplitTablePdf(v2: boolean): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const body = await doc.embedFont(StandardFonts.Helvetica);

  const headers = ["SKU", "Component", "Unit Price", "Lead Time"];
  const colW = [75, 220, 95, 95];
  const startX = 54;
  const tableW = colW.reduce((a, b) => a + b, 0);
  const rowH = 26;

  const baseRows: string[][] = Array.from({ length: 36 }, (_, idx) => {
    const n = String(idx + 1).padStart(2, "0");
    const price = idx === 29 && v2 ? "£62.50" : `£${(20 + idx * 1.25).toFixed(2)}`;
    return [`SKU-${n}`, `Precision Valve Module ${n}`, price, `${14 + (idx % 3) * 7} days`];
  });
  if (v2) {
    baseRows.splice(2, 0, ["SKU-02B", "Titanium Seal Kit", "£31.00", "21 days"]);
  }

  let page = doc.addPage([PAGE_W, PAGE_H]);
  let y = PAGE_H - 72;

  page.drawText("SCHEDULE B — MULTI-PAGE COMPONENT PRICING", {
    x: startX,
    y: y + 14,
    size: 11,
    font: bold,
  });

  const drawRow = (cells: string[], isHeader: boolean) => {
    if (y - rowH < 64) {
      page = doc.addPage([PAGE_W, PAGE_H]);
      y = PAGE_H - 72;
      // Repeat header row on continuation page (classic T2 trap!).
      drawRow(headers, true);
    }
    const topY = y;
    const botY = y - rowH;
    page.drawLine({ start: { x: startX, y: topY }, end: { x: startX + tableW, y: topY }, thickness: 0.6 });
    page.drawLine({ start: { x: startX, y: botY }, end: { x: startX + tableW, y: botY }, thickness: 0.6 });
    let cx = startX;
    for (let c = 0; c < cells.length; c++) {
      page.drawLine({ start: { x: cx, y: topY }, end: { x: cx, y: botY }, thickness: 0.5 });
      page.drawText(cells[c]!, {
        x: cx + 6,
        y: botY + 8,
        size: 9,
        font: isHeader ? bold : body,
      });
      cx += colW[c]!;
    }
    page.drawLine({ start: { x: startX + tableW, y: topY }, end: { x: startX + tableW, y: botY }, thickness: 0.5 });
    y -= rowH;
  };

  drawRow(headers, true);
  for (const r of baseRows) drawRow(r, false);

  return doc.save();
}

/** Builds a contract where inserting Clause 2.2 shifts 2.2..2.8 -> 2.3..2.9 AND secretly edits 48 hours -> 72 hours inside 2.5->2.6. */
async function buildRenumberCascadePdf(v2: boolean): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const bold = await doc.embedFont(StandardFonts.TimesRomanBold);
  const body = await doc.embedFont(StandardFonts.TimesRoman);
  const page = doc.addPage([PAGE_W, PAGE_H]);
  let y = PAGE_H - 64;

  page.drawText("2. OPERATIONAL OBLIGATIONS", { x: 54, y, size: 12, font: bold });
  y -= 26;

  const clauses = [
    "2.1 Baseline Delivery. Supplier delivers scheduled assemblies weekly to the northern hub.",
    ...(v2
      ? ["2.2 Carbon Reporting. Supplier provides quarterly Scope 3 transport intensity disclosures."]
      : []),
    `${v2 ? "2.3" : "2.2"} Packaging Compliance. All cartons use recyclable double-wall corrugated board.`,
    `${v2 ? "2.4" : "2.3"} Labelling Schema. Every pallet carries GS1-128 barcoded batch manifests.`,
    `${v2 ? "2.5" : "2.4"} Dock Scheduling. Carriers book unloading slots online prior to arrival.`,
    `${v2 ? "2.6" : "2.5"} Incident Escalation. Supplier reports transit delays exceeding ${v2 ? "72 hours" : "48 hours"} in writing.`,
    `${v2 ? "2.7" : "2.6"} Quarantine Handling. Rejected batches remain segregated pending root cause review.`,
    `${v2 ? "2.8" : "2.7"} Annual Calibration. Inspection gauges undergo UKAS-accredited yearly calibration.`,
    `${v2 ? "2.9" : "2.8"} Record Retention. Quality certificates remain archived for seven calendar years.`,
  ];

  for (const text of clauses) {
    page.drawText(text, { x: 54, y, size: 10, font: body });
    y -= 32;
  }

  return doc.save();
}

describe("Batch 2A — Borderless Tables, Split Multi-Page Tables, Renumbering Cascades & Redline PDF Export", () => {
  it("T1 borderless: Detects whitespace-aligned GAAP table with 1 inserted row + 1 HIGH EBITDA edit and zero cascading cell noise", async () => {
    const pdfA = await buildBorderlessFinancialPdf(false);
    const pdfB = await buildBorderlessFinancialPdf(true);
    const report = await comparePdfs(pdfA, pdfB);

    expect(report.status).toBe("OK");
    expect(report.findings.some((f) => f.category === "TABLE_ROW" && /Net R&D Spend/.test(f.afterText ?? ""))).toBe(true);
    expect(
      report.findings.some(
        (f) => f.category === "NUMERIC_EDIT" && f.severity === "HIGH" && /19\.6M/.test(f.beforeText ?? "") && /16\.1M/.test(f.afterText ?? ""),
      ),
    ).toBe(true);
    // Only Net R&D insertion + Adjusted EBITDA FY26 + Adjusted EBITDA YoY Delta = 3 clean findings!
    expect(report.findings.length).toBeLessThanOrEqual(4);
  });

  it("T2 split table: Stitches 36-row table across Page 1 -> Page 2, ignores repeated header, isolates 1 inserted row + 1 cell edit", async () => {
    const pdfA = await buildSplitTablePdf(false);
    const pdfB = await buildSplitTablePdf(true);
    const report = await comparePdfs(pdfA, pdfB);

    expect(report.status).toBe("OK");
    expect(report.summary.pagesA).toBe(2);
    expect(report.summary.pagesB).toBe(2);

    // Must produce EXACTLY 2 findings: SKU-02B inserted row + SKU-30 price bump (£56.25 -> £62.50)!
    expect(report.findings).toHaveLength(2);
    expect(report.findings.some((f) => f.category === "TABLE_ROW" && /SKU-02B/.test(f.afterText ?? ""))).toBe(true);
    expect(
      report.findings.some(
        (f) => f.category === "NUMERIC_EDIT" && f.severity === "HIGH" && /56\.25/.test(f.beforeText ?? "") && /62\.50/.test(f.afterText ?? ""),
      ),
    ).toBe(true);
  });

  it("R4 renumbering cascade: Collapses 7 shifted clauses into 1 LOW group while still flagging 48 hours -> 72 hours HIGH", async () => {
    const pdfA = await buildRenumberCascadePdf(false);
    const pdfB = await buildRenumberCascadePdf(true);
    const report = await comparePdfs(pdfA, pdfB);

    expect(report.status).toBe("OK");
    expect(report.summary.renumberedClauses).toBe(7);

    const renumGroups = report.findings.filter((f) => f.category === "CLAUSE_RENUMBERED");
    expect(renumGroups).toHaveLength(1);
    expect(renumGroups[0]!.severity).toBe("LOW");
    expect(renumGroups[0]!.renumberedItems).toHaveLength(7);

    // Must NOT misclassify "2.2 -> 2.3" as HIGH, while MUST still catch "48 hours -> 72 hours" HIGH!
    const highFindings = report.findings.filter((f) => f.severity === "HIGH");
    expect(highFindings).toHaveLength(1);
    expect(highFindings[0]!.title).toContain("48 hours");
    expect(highFindings[0]!.title).toContain("72 hours");
  });

  it("Redline PDF Export: Stamps executive cover sheet, highlights, and native PDF comment annotations cleanly", async () => {
    const { pdfA, pdfB } = await buildSamplePairById("msa-contract");
    const report = await comparePdfs(pdfA, pdfB);
    const exported = await exportRedlinePdf(pdfB, report, {
      includeCoverSheet: true,
      fileNameA: "msa-v1.pdf",
      fileNameB: "msa-v2.pdf",
    });

    expect(exported.byteLength).toBeGreaterThan(pdfB.byteLength);

    // Re-parse the exported binary via pdfjs-dist to verify validity, cover page, and native annotations.
    const doc = await pdfjsLib.getDocument({
      data: new Uint8Array(exported),
      useWorkerFetch: false,
      isEvalSupported: false,
      verbosity: pdfjsLib.VerbosityLevel.ERRORS,
    }).promise;

    try {
      expect(doc.numPages).toBe(report.summary.pagesB + 1);
      const coverText = (await (await doc.getPage(1)).getTextContent()).items
        .map((i) => ("str" in i ? i.str : ""))
        .join(" ");
      expect(coverText).toContain("REDLINE AUDIT SUMMARY");
      expect(coverText).toMatch(/f_[0-9a-f]{12}/);
      expect(coverText).toContain(report.findings[0]!.id);

      let totalAnnotations = 0;
      for (let p = 2; p <= doc.numPages; p++) {
        const annots = await (await doc.getPage(p)).getAnnotations();
        totalAnnotations += annots.length;
      }
      expect(totalAnnotations).toBeGreaterThanOrEqual(report.findings.length);
    } finally {
      await doc.destroy();
    }
  });
});
