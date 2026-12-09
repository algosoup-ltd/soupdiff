import { describe, expect, it } from "vitest";
import { PDFDocument, StandardFonts, degrees } from "pdf-lib";
import * as pdfjsLib from "pdfjs-dist/legacy/build/pdf.mjs";
import {
  comparePdfs,
  exportRedlinePdf,
  formatDeparturesMarkdown,
  formatOfflineHtmlReport,
  RedlineExportMismatchError,
  type PdfRedlineReport,
} from "../src/index.js";

async function extractAllText(bytes: Uint8Array): Promise<string[]> {
  const doc = await pdfjsLib.getDocument({
    data: bytes.slice(),
    useWorkerFetch: false,
    isEvalSupported: false,
    verbosity: pdfjsLib.VerbosityLevel.ERRORS,
  }).promise;
  const pageTexts: string[] = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const tc = await page.getTextContent();
    pageTexts.push(tc.items.map((it) => ("str" in it ? it.str : "")).join(" "));
    page.cleanup();
  }
  await doc.destroy();
  return pageTexts;
}

describe("Wave 2 — Printable Unicode Redline PDF Exporter (#3)", () => {
  it("Preserves Unicode contract symbols (€, £, §, Müller, Zürich, —) and appends printable Deletion Appendix", async () => {
    const buildPdf = async (lines: string[]): Promise<Uint8Array> => {
      const doc = await PDFDocument.create();
      const font = await doc.embedFont(StandardFonts.Helvetica);
      const page = doc.addPage([595, 842]);
      lines.forEach((line, i) => {
        page.drawText(line, { x: 48, y: 760 - i * 28, size: 11, font });
      });
      return doc.save();
    };

    const pdfA = await buildPdf([
      "1.1 Governing entity: Mueller Zurich AG under Section 4.",
      "1.2 Fee cap shall be GBP 50,000 per annum.",
      "1.3 Legacy indemnity clause: Supplier shall indemnify Client for $1,000,000.",
    ]);
    const pdfB = await buildPdf([
      "1.1 Governing entity: Mueller Zurich AG under Section 4.",
      "1.2 Fee cap shall be GBP 75,000 per annum.",
    ]);

    const report = await comparePdfs(pdfA, pdfB);
    // Inject Unicode characters into finding title/review to verify fontkit Unicode embedding never crashes.
    const enrichedReport: PdfRedlineReport = {
      ...report,
      findings: report.findings.map((f, idx) =>
        idx === 0
          ? { ...f, title: "Fee cap (§4.2 · Müller Zürich): €50,000 → €75,000 — ≥ 50%" }
          : f,
      ),
    };

    const exported = await exportRedlinePdf(pdfB, enrichedReport, {
      fileNameA: "contract-v1.pdf",
      fileNameB: "contract-v2.pdf",
      reviewState: {
        [enrichedReport.findings[0]!.id]: {
          status: "disputed",
          note: "Reject €75k uplift",
          updatedAt: "2026-12-09T20:00:00Z",
        },
      },
    });

    const pages = await extractAllText(exported);
    // Page 1 = cover sheet, Page 2 = annotated v2, Page 3 = Deleted Content Appendix!
    expect(pages.length).toBe(3);
    expect(pages[0]).toContain("REDLINE AUDIT SUMMARY");
    expect(pages[0]).toContain("[DISPUTED]");
    expect(pages[0]).toContain("€50,000");
    expect(pages[0]).toContain("Müller");
    expect(pages[2]).toContain("DELETED CONTENT APPENDIX");
    expect(pages[2]).toContain("Legacy indemnity clause");
  });

  it("Auto-paginates Executive Summary cover sheet across multiple pages for 100+ findings with zero truncation", async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    doc.addPage([595, 842]).drawText("Baseline text on page 1.", { x: 48, y: 760, size: 11, font });
    const pdfBytes = await doc.save();

    const baseReport = await comparePdfs(pdfBytes, pdfBytes);
    const syntheticFindings = Array.from({ length: 105 }, (_, i) => ({
      id: `f_${String(i + 1).padStart(12, "0")}`,
      displayIndex: i + 1,
      category: "NUMERIC_EDIT" as const,
      operation: "REPLACE" as const,
      location: "PROSE" as const,
      classification: "NUMERIC" as const,
      severity: "HIGH" as const,
      ruleId: "CORE_NUMERIC_DELTA",
      ruleRationale: "Test pagination finding.",
      title: `Stress finding #${i + 1}: $${i + 10} -> $${i + 20}`,
      beforeText: `$${i + 10}`,
      afterText: `$${i + 20}`,
      boxesA: [{ page: 1, rect: [48, 80, 140, 96] as [number, number, number, number] }],
      boxesB: [{ page: 1, rect: [48, 80, 140, 96] as [number, number, number, number] }],
    }));

    const bigReport: PdfRedlineReport = {
      ...baseReport,
      findings: syntheticFindings,
    };

    const exported = await exportRedlinePdf(pdfBytes, bigReport, {
      includeCoverSheet: true,
      includeDeletionAppendix: false,
    });
    const pages = await extractAllText(exported);
    // 105 findings => 3 cover pages (34 + 40 + 31) + 1 original page = 4 pages!
    expect(pages.length).toBe(4);
    const allCoverText = pages.slice(0, 3).join("\n");
    expect(allCoverText).toContain("f_000000000001");
    expect(allCoverText).toContain("f_000000000105");
  });

  it("Rejects mismatched pdfB + report inputs loudly via RedlineExportMismatchError", async () => {
    const makeOne = async (txt: string) => {
      const d = await PDFDocument.create();
      const f = await d.embedFont(StandardFonts.Helvetica);
      d.addPage([595, 842]).drawText(txt, { x: 48, y: 760, size: 11, font: f });
      return d.save();
    };
    const pdfA = await makeOne("Clause A value is $100.");
    const pdfB = await makeOne("Clause A value is $200.");
    const pdfOther = await makeOne("Completely different document bytes.");

    const report = await comparePdfs(pdfA, pdfB);
    await expect(exportRedlinePdf(pdfOther, report)).rejects.toThrow(RedlineExportMismatchError);
  });

  it("Handles rotated (/Rotate 90) and cropped (/CropBox) pages cleanly during export", async () => {
    const makeRotated = async (val: string) => {
      const d = await PDFDocument.create();
      const f = await d.embedFont(StandardFonts.Helvetica);
      const p = d.addPage([595, 842]);
      p.setRotation(degrees(90));
      p.setCropBox(20, 20, 555, 802);
      p.drawText(`Payment due: ${val} within 30 days.`, { x: 80, y: 400, size: 12, font: f });
      return d.save();
    };

    const pdfA = await makeRotated("$10,000");
    const pdfB = await makeRotated("$25,000");
    const report = await comparePdfs(pdfA, pdfB);
    expect(report.status).toBe("OK");
    expect(report.findings.length).toBeGreaterThan(0);

    const exported = await exportRedlinePdf(pdfB, report);
    const reloaded = await PDFDocument.load(exported);
    expect(reloaded.getPageCount()).toBeGreaterThanOrEqual(2);
  });

  it("Exports Changed Pages Only PDF preserving original page stamps and omitting untouched pages", async () => {
    const buildMultiPage = async (page3Text: string): Promise<Uint8Array> => {
      const doc = await PDFDocument.create();
      const font = await doc.embedFont(StandardFonts.Helvetica);
      for (let p = 1; p <= 5; p++) {
        const page = doc.addPage([595, 842]);
        const text =
          p === 3 ? page3Text : `Section ${p}.1 Standard unchanged boiler clause for page ${p}.`;
        page.drawText(text, { x: 48, y: 760, size: 11, font });
      }
      return doc.save();
    };

    const pdfA = await buildMultiPage("Section 3.1 Liability cap shall be $100,000.");
    const pdfB = await buildMultiPage("Section 3.1 Liability cap shall be $250,000.");
    const report = await comparePdfs(pdfA, pdfB);
    expect(report.findings.length).toBeGreaterThan(0);

    const fullExport = await exportRedlinePdf(pdfB, report, {
      includeCoverSheet: true,
      includeDeletionAppendix: false,
      changedPagesOnly: false,
    });
    const changedOnly = await exportRedlinePdf(pdfB, report, {
      includeCoverSheet: true,
      includeDeletionAppendix: false,
      changedPagesOnly: true,
    });

    const fullPages = await extractAllText(fullExport);
    const changedPages = await extractAllText(changedOnly);
    // Full export: 1 cover + 5 body = 6 pages; Changed-only: 1 cover + 1 modified page = 2 pages!
    expect(fullPages.length).toBe(6);
    expect(changedPages.length).toBe(2);
    expect(changedPages[0]).toContain("Changed Pages Only (1/5p)");
    expect(changedPages[1]).toContain("Orig. Page 3 of 5");
    expect(changedPages[1]).toContain("$250,000");

    // Astra #1: Verify serialized PDF object table contains ZERO omitted page objects or secret strings!
    const secretA = await (async () => {
      const d = await PDFDocument.create();
      const f = await d.embedFont(StandardFonts.Helvetica);
      d.addPage([595, 842]).drawText("Page 1 unchanged value $100.", { x: 48, y: 760, size: 11, font: f });
      d.addPage([595, 842]).drawText("CONFIDENTIAL_OMITTED_PAGE2_SECRET_998877", { x: 48, y: 760, size: 11, font: f });
      d.addPage([595, 842]).drawText("Page 3 payment due $500.", { x: 48, y: 760, size: 11, font: f });
      return d.save({ useObjectStreams: false });
    })();
    const secretB = await (async () => {
      const d = await PDFDocument.create();
      const f = await d.embedFont(StandardFonts.Helvetica);
      d.addPage([595, 842]).drawText("Page 1 unchanged value $100.", { x: 48, y: 760, size: 11, font: f });
      d.addPage([595, 842]).drawText("CONFIDENTIAL_OMITTED_PAGE2_SECRET_998877", { x: 48, y: 760, size: 11, font: f });
      d.addPage([595, 842]).drawText("Page 3 payment due $900.", { x: 48, y: 760, size: 11, font: f });
      return d.save({ useObjectStreams: false });
    })();
    const secretRep = await comparePdfs(secretA, secretB);
    const purgedBytes = await exportRedlinePdf(secretB, secretRep, {
      includeCoverSheet: false,
      includeDeletionAppendix: false,
      changedPagesOnly: true,
    });
    const purgedDoc = await PDFDocument.load(purgedBytes);
    expect(purgedDoc.getPageCount()).toBe(1);
    const serializedLatin1 = Buffer.from(purgedBytes).toString("latin1");
    expect(serializedLatin1).not.toContain("CONFIDENTIAL_OMITTED_PAGE2_SECRET_998877");

    // Astra #20: PARTIAL changed-only export MUST retain & label uncompared pages requiring manual review!
    const partialRep: PdfRedlineReport = {
      ...secretRep,
      status: "PARTIAL",
      coverage: secretRep.coverage.map((c) =>
        c.side === "B" && c.page === 2 ? { ...c, status: "PARTIAL" as const } : c,
      ),
    };
    const partialChanged = await exportRedlinePdf(secretB, partialRep, {
      includeCoverSheet: false,
      includeDeletionAppendix: false,
      changedPagesOnly: true,
    });
    const partialTexts = await extractAllText(partialChanged);
    expect(partialTexts.length).toBe(2); // Retained uncompared Page 2 + changed Page 3!
    expect(partialTexts[0]).toContain("UNCOMPARED — REVIEW");
  });

  it("Formats Departures Markdown and XSS-safe zero-network Offline HTML reports", async () => {
    const makePdf = async (txt: string) => {
      const d = await PDFDocument.create();
      const f = await d.embedFont(StandardFonts.Helvetica);
      d.addPage([595, 842]).drawText(txt, { x: 48, y: 760, size: 11, font: f });
      return d.save();
    };
    const pdfA = await makePdf("Clause 1: Fee is $100 <script>alert(1)</script> | Pipe.");
    const pdfB = await makePdf("Clause 1: Fee is $250 <img src=x onerror=alert(2)> | Pipe.");
    const report = await comparePdfs(pdfA, pdfB);

    const md = formatDeparturesMarkdown(report, { fileNameA: "v1.pdf", fileNameB: "v2.pdf" });
    expect(md).toContain("# Departures Table — v1.pdf → v2.pdf");
    expect(md).toContain("| # | ID | Risk | Page |");
    expect(md).toContain("$100");
    expect(md).toContain("$250");
    expect(md).not.toContain("<script>");

    const html = formatOfflineHtmlReport(report, { fileNameA: "v1.pdf", fileNameB: "v2.pdf" });
    expect(html).toContain("<!doctype html>");
    expect(html).toContain("100% Offline HTML");
    expect(html).not.toContain("<script>alert(1)");
    expect(html).not.toContain("<img src=x");
    expect(html).not.toMatch(/https?:\/\//i);
  });
});
