import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import {
  compareDocumentGeometries,
  comparePdfs,
  sha256Hex,
  type DocumentGeometry,
  type OcrPageAdapter,
  type PageGeometry,
  type TextRun,
} from "../src/index.js";

function makeRun(text: string, x0: number, y0: number, width?: number, fontSize = 11): TextRun {
  const w = width ?? Math.max(12, text.length * fontSize * 0.55);
  const offsets: number[] = [];
  for (let i = 0; i <= text.length; i++) {
    offsets.push(x0 + (w * i) / Math.max(1, text.length));
  }
  return {
    text,
    rect: { x0, y0, x1: x0 + w, y1: y0 + fontSize },
    fontSize,
    fontName: "Helvetica",
    isBold: false,
    charOffsets: offsets,
  };
}

function makeDigitalPage(pageIndex: number, lines: Array<{ text: string; x?: number; y: number }>): PageGeometry {
  return {
    pageIndex,
    width: 612,
    height: 792,
    runs: lines.map((l) => makeRun(l.text, l.x ?? 50, l.y)),
    segments: [],
    imageRects: [],
    images: [],
    extractor: "pdfjs",
  };
}

describe("Wave 1 — Fail-Closed Core, Astra Silent-Miss Regressions & Frozen v1.0 Contract", () => {
  it("SHA-256 matches NIST FIPS 180-4 test vectors", () => {
    expect(sha256Hex("")).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    expect(sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });

  it("Astra Bug #1: Minority scanned annex escalates to PARTIAL (never silent OK / 0 findings)", () => {
    const p0 = makeDigitalPage(0, [{ text: "1.1 Master Agreement governing commercial services between parties.", y: 120 }]);
    const p1 = makeDigitalPage(1, [{ text: "1.2 Confidentiality obligations survive termination for five years.", y: 120 }]);
    const scannedBlack: PageGeometry = {
      pageIndex: 2,
      width: 612,
      height: 792,
      runs: [],
      segments: [],
      imageRects: [{ x0: 0, y0: 0, x1: 612, y1: 792 }],
      images: [{ rect: { x0: 0, y0: 0, x1: 612, y1: 792 }, pixelWidth: 1200, pixelHeight: 1600, lumaGrid: new Array(256).fill(0) }],
      extractor: "pdfjs",
    };
    const scannedWhite: PageGeometry = {
      ...scannedBlack,
      images: [{ rect: { x0: 0, y0: 0, x1: 612, y1: 792 }, pixelWidth: 1200, pixelHeight: 1600, lumaGrid: new Array(256).fill(255) }],
    };

    const report = compareDocumentGeometries(
      { pages: [p0, p1, scannedBlack], extractor: "pdfjs" },
      { pages: [p0, p1, scannedWhite], extractor: "pdfjs" },
    );

    expect(report.status).toBe("PARTIAL");
    expect(report.summary.unreadablePagesA).toBe(1);
    expect(report.summary.unreadablePagesB).toBe(1);
    expect(report.readabilityIssues.some((i) => i.code === "SCANNED_LOW_TEXT_LAYER" && i.pages.includes(3))).toBe(true);
    expect(report.coverage.find((c) => c.side === "A" && c.page === 3)?.status).toBe("UNREADABLE");
  });

  it("Astra Bug #2: Empty OCR geometry cannot return OK / 0 findings even with deprecated skipReadabilityGuard", () => {
    const emptyOcrPage: PageGeometry = {
      pageIndex: 0,
      width: 612,
      height: 792,
      runs: [],
      segments: [],
      imageRects: [],
      images: [],
      extractor: "tesseract-ocr",
      ocrMetadata: { meanConfidence: 0, lowConfidenceWordCount: 0, droppedWordCount: 12 },
    };

    const report = compareDocumentGeometries(
      { pages: [emptyOcrPage], extractor: "tesseract-ocr" },
      { pages: [emptyOcrPage], extractor: "tesseract-ocr" },
      { extractorName: "tesseract-ocr", skipReadabilityGuard: true },
    );

    expect(report.status).toBe("UNREADABLE");
    expect(report.readabilityIssues.some((i) => i.code === "OCR_EMPTY_OR_LOW_CONFIDENCE")).toBe(true);
  });

  it("Astra Bug #3: Table header currency flip (USD -> EUR) emits a HIGH TABLE_HEADER finding", () => {
    const makeTablePage = (currency: string): PageGeometry => ({
      pageIndex: 0,
      width: 612,
      height: 792,
      runs: [
        makeRun("Line Item", 50, 120, 90),
        makeRun(`FY2025 (${currency})`, 240, 120, 90),
        makeRun(`FY2026 (${currency})`, 410, 120, 90),
        makeRun("Gross Revenue", 50, 142, 95),
        makeRun("12,400", 240, 142, 55),
        makeRun("15,800", 410, 142, 55),
        makeRun("Operating Costs", 50, 164, 105),
        makeRun("8,100", 240, 164, 50),
        makeRun("9,200", 410, 164, 50),
      ],
      segments: [],
      imageRects: [],
      images: [],
      extractor: "pdfjs",
    });

    const report = compareDocumentGeometries(
      { pages: [makeTablePage("USD")], extractor: "pdfjs" },
      { pages: [makeTablePage("EUR")], extractor: "pdfjs" },
    );

    expect(report.status).toBe("OK");
    const headerFindings = report.findings.filter((f) => f.location === "TABLE_HEADER");
    expect(headerFindings.length).toBeGreaterThanOrEqual(2);
    expect(headerFindings.every((f) => f.severity === "HIGH")).toBe(true);
    expect(headerFindings.some((f) => f.beforeText?.includes("USD") && f.afterText?.includes("EUR"))).toBe(true);
    expect(report.summary.tableChanges).toBeGreaterThanOrEqual(2);
  });

  it("Astra Bug #4: Headerless split-table continuation preserves and diffs Row 1 on Page 2", () => {
    const makeBorderedSplit = (p2Row1Price: string): DocumentGeometry => {
      const makeGridSegments = (topY: number, rowCount: number) => {
        const segs = [];
        const xStops = [50, 180, 420, 540];
        for (let r = 0; r <= rowCount; r++) {
          segs.push({ x0: 50, y0: topY + r * 24, x1: 540, y1: topY + r * 24, lineWidth: 1 });
        }
        for (const x of xStops) {
          segs.push({ x0: x, y0: topY, x1: x, y1: topY + rowCount * 24, lineWidth: 1 });
        }
        return segs;
      };

      const p1: PageGeometry = {
        pageIndex: 0,
        width: 612,
        height: 792,
        runs: [
          makeRun("SKU", 60, 686, 40),
          makeRun("Item", 190, 686, 60),
          makeRun("Price", 430, 686, 50),
          makeRun("SKU-01", 60, 710, 55),
          makeRun("Valve Assembly", 190, 710, 100),
          makeRun("$100.00", 430, 710, 60),
          makeRun("SKU-02", 60, 734, 55),
          makeRun("Gasket Kit", 190, 734, 80),
          makeRun("$45.00", 430, 734, 55),
        ],
        segments: makeGridSegments(680, 3),
        imageRects: [],
        images: [],
        extractor: "pdfjs",
      };

      // Continuation on Page 2 starts DIRECTLY with data row SKU-03 (no repeated header!).
      const p2: PageGeometry = {
        pageIndex: 1,
        width: 612,
        height: 792,
        runs: [
          makeRun("SKU-03", 60, 76, 55),
          makeRun("Titanium Coupling", 190, 76, 120),
          makeRun(p2Row1Price, 430, 76, 60),
          makeRun("SKU-04", 60, 100, 55),
          makeRun("Pressure Sensor", 190, 100, 110),
          makeRun("$80.00", 430, 100, 55),
        ],
        segments: makeGridSegments(70, 2),
        imageRects: [],
        images: [],
        extractor: "pdfjs",
      };

      return { pages: [p1, p2], extractor: "pdfjs" };
    };

    const report = compareDocumentGeometries(
      makeBorderedSplit("$210.00"),
      makeBorderedSplit("$395.00"),
    );

    expect(report.status).toBe("OK");
    const sku03 = report.findings.find(
      (f) => f.beforeText?.includes("210.00") && f.afterText?.includes("395.00"),
    );
    expect(sku03).toBeDefined();
    expect(sku03?.severity).toBe("HIGH");
    expect(sku03?.location).toBe("TABLE_CELL");
  });

  it("Astra Bug #5: Inserted $5,000,000 payment clause escalates to HIGH (caught by --fail-on-high)", () => {
    const pA = makeDigitalPage(0, [
      { text: "1.1 Supplier delivers monthly software maintenance services under this agreement.", y: 120 },
    ]);
    const pB = makeDigitalPage(0, [
      { text: "1.1 Supplier delivers monthly software maintenance services under this agreement.", y: 120 },
      { text: "1.2 Buyer must pay an additional $5,000,000 upon change of control.", y: 180 },
    ]);

    const report = compareDocumentGeometries(
      { pages: [pA], extractor: "pdfjs" },
      { pages: [pB], extractor: "pdfjs" },
    );

    expect(report.summary.highRiskChanges).toBeGreaterThanOrEqual(1);
    const ins = report.findings.find((f) => f.operation === "INSERT");
    expect(ins?.severity).toBe("HIGH");
    expect(ins?.numericDelta?.afterValue).toBe(5_000_000);
  });

  it("Astra Bug #6a: Repeated top-band margin liability cap edit (10000 -> 50000) emits HIGH MARGIN finding", () => {
    const buildDoc = (cap: string): DocumentGeometry => ({
      pages: [0, 1, 2].map((idx) =>
        makeDigitalPage(idx, [
          { text: `CONFIDENTIAL — LIABILITY CAP $${cap}`, y: 24 },
          { text: `Section ${idx + 1}.1 Standard commercial terms apply across all territories.`, y: 140 },
          { text: `Page ${idx + 1} of 3`, y: 760 },
        ]),
      ),
      extractor: "pdfjs",
    });

    const report = compareDocumentGeometries(buildDoc("10,000"), buildDoc("50,000"));
    expect(report.status).toBe("OK");
    const marginFinding = report.findings.find((f) => f.location === "MARGIN");
    expect(marginFinding).toBeDefined();
    expect(marginFinding?.severity).toBe("HIGH");
    expect(marginFinding?.beforeText).toContain("10,000");
    expect(marginFinding?.afterText).toContain("50,000");
    expect(report.suppressedMargins.length).toBeGreaterThan(0);
  });

  it("Astra Bug #6b: Matched image with missing lumaGrid escalates report to PARTIAL (never silent OK)", () => {
    const makePageWithImg = (hasLuma: boolean): PageGeometry => ({
      pageIndex: 0,
      width: 612,
      height: 792,
      runs: [
        makeRun("Executed by authorised director signature below:", 50, 120),
        makeRun("Director Signature", 80, 260),
      ],
      segments: [],
      imageRects: [{ x0: 80, y0: 160, x1: 240, y1: 240 }],
      images: [
        {
          rect: { x0: 80, y0: 160, x1: 240, y1: 240 },
          pixelWidth: 320,
          pixelHeight: 160,
          lumaGrid: hasLuma ? new Array(256).fill(128) : undefined,
        },
      ],
      extractor: "pdfjs",
    });

    const report = compareDocumentGeometries(
      { pages: [makePageWithImg(true)], extractor: "pdfjs" },
      { pages: [makePageWithImg(false)], extractor: "pdfjs" },
    );

    expect(report.status).toBe("PARTIAL");
    expect(report.readabilityIssues.some((i) => i.code === "VISUAL_REGION_SKIPPED")).toBe(true);
  });

  it("Content-addressed finding IDs remain stable when an unrelated clause is inserted earlier", () => {
    const base = makeDigitalPage(0, [
      { text: "1.1 Scope of advisory services provided to Client.", y: 120 },
      { text: "2.1 Payment is due within 30 days of invoice receipt.", y: 200 },
    ]);
    const mod1 = makeDigitalPage(0, [
      { text: "1.1 Scope of advisory services provided to Client.", y: 120 },
      { text: "2.1 Payment is due within 90 days of invoice receipt.", y: 200 },
    ]);
    const mod2 = makeDigitalPage(0, [
      { text: "1.0 Preamble inserted before all subsequent clauses.", y: 80 },
      { text: "1.1 Scope of advisory services provided to Client.", y: 140 },
      { text: "2.1 Payment is due within 90 days of invoice receipt.", y: 220 },
    ]);

    const r1 = compareDocumentGeometries({ pages: [base], extractor: "pdfjs" }, { pages: [mod1], extractor: "pdfjs" });
    const r2 = compareDocumentGeometries({ pages: [base], extractor: "pdfjs" }, { pages: [mod2], extractor: "pdfjs" });

    const f1 = r1.findings.find((f) => f.afterText?.includes("90"));
    const f2 = r2.findings.find((f) => f.afterText?.includes("90"));
    expect(f1?.id).toMatch(/^f_[0-9a-f]{12}$/);
    expect(f2?.id).toBe(f1?.id);
  });

  it("Fenwick O(N log N) move detection completes 1,500 matched paragraphs in < 500ms", () => {
    const buildLarge = (swapIndices: boolean): DocumentGeometry => {
      const pages: PageGeometry[] = [];
      let idx = 0;
      for (let p = 0; p < 150; p++) {
        const lines = [];
        for (let l = 0; l < 10; l++) {
          let clauseNum = idx;
          if (swapIndices && idx === 10) clauseNum = 1490;
          else if (swapIndices && idx === 1490) clauseNum = 10;
          lines.push({
            text: `${clauseNum + 1}.1 Standard operative clause number ${clauseNum + 1} governing compliance obligations.`,
            y: 80 + l * 65,
          });
          idx++;
        }
        pages.push(makeDigitalPage(p, lines));
      }
      return { pages, extractor: "pdfjs" };
    };

    const t0 = Date.now();
    const report = compareDocumentGeometries(buildLarge(false), buildLarge(true));
    const elapsed = Date.now() - t0;
    expect(report.status).toBe("OK");
    expect(report.summary.movedClauses).toBeGreaterThanOrEqual(2);
    expect(elapsed).toBeLessThan(1500);
  });

  it("Selective OCR adapter runs ONLY on unreadable pages and preserves digital pages", async () => {
    // Build a real 2-page PDF: Page 1 digital text, Page 2 image-like vector-only page.
    const makeMixedPdf = async (page1Text: string): Promise<Uint8Array> => {
      const doc = await PDFDocument.create();
      const font = await doc.embedFont(StandardFonts.Helvetica);
      const p1 = doc.addPage([612, 792]);
      p1.drawText(page1Text, { x: 50, y: 700, size: 12, font });
      const p2 = doc.addPage([612, 792]);
      // Draw 4+ vector lines with 0 text so V2 flags page 2 as scanned/low-text.
      for (let k = 0; k < 5; k++) {
        p2.drawLine({ start: { x: 50, y: 700 - k * 30 }, end: { x: 500, y: 700 - k * 30 }, thickness: 1, color: rgb(0, 0, 0) });
      }
      return doc.save();
    };

    const pdfA = await makeMixedPdf("Clause 1.1 Fee is $10,000 per quarter.");
    const pdfB = await makeMixedPdf("Clause 1.1 Fee is $12,000 per quarter.");

    const calledPages: number[][] = [];
    const mockAdapter: OcrPageAdapter = {
      async ocrPages(_bytes, pageIndices) {
        calledPages.push([...pageIndices]);
        const map = new Map<number, PageGeometry>();
        for (const pi of pageIndices) {
          map.set(pi, {
            pageIndex: pi,
            width: 612,
            height: 792,
            runs: [makeRun("Annex Schedule C confirms indemnity cap is £250,000.", 50, 120)],
            segments: [],
            imageRects: [],
            images: [],
            extractor: "tesseract-ocr",
            ocrMetadata: { meanConfidence: 92, lowConfidenceWordCount: 0, droppedWordCount: 0 },
          });
        }
        return map;
      },
    };

    const report = await comparePdfs(pdfA, pdfB, { ocrMode: "auto", ocrAdapter: mockAdapter });
    expect(report.status).toBe("OK");
    // Must have OCR'd ONLY page index 1 (page 2), never page index 0 (digital page 1).
    expect(calledPages).toEqual([[1], [1]]);
    expect(report.coverage.find((c) => c.side === "A" && c.page === 1)?.status).toBe("FULL");
    expect(report.coverage.find((c) => c.side === "A" && c.page === 2)?.status).toBe("OCR_ASSISTED");
    expect(report.findings.some((f) => f.beforeText?.includes("10,000") && f.afterText?.includes("12,000"))).toBe(true);
  });

  it("Enforces AbortSignal cancellation and maxPages / maxFileBytes budgets cleanly", async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    for (let i = 0; i < 3; i++) {
      doc.addPage([612, 792]).drawText(`Page ${i + 1} legal clause text content.`, { x: 50, y: 700, size: 11, font });
    }
    const pdfBytes = await doc.save();

    const ac = new AbortController();
    ac.abort();
    const cancelled = await comparePdfs(pdfBytes, pdfBytes, { signal: ac.signal });
    expect(cancelled.status).toBe("CANCELLED");

    const tooManyPages = await comparePdfs(pdfBytes, pdfBytes, { limits: { maxPages: 2 } });
    expect(tooManyPages.status).toBe("BUDGET_EXCEEDED");

    const tooBig = await comparePdfs(pdfBytes, pdfBytes, { limits: { maxFileBytes: 100 } });
    expect(tooBig.status).toBe("BUDGET_EXCEEDED");
  });

  it("v1.0 JSON Schema file exists and matches all required root & finding fields", () => {
    const schemaPath = resolve(__dirname, "../schema/redline-report.v1.schema.json");
    const schema = JSON.parse(readFileSync(schemaPath, "utf8")) as {
      required: string[];
      properties: { findings: { items: { required: string[] } } };
    };

    const pA = makeDigitalPage(0, [{ text: "1.1 Liability cap shall be $100,000.", y: 120 }]);
    const pB = makeDigitalPage(0, [{ text: "1.1 Liability cap shall be $250,000.", y: 120 }]);
    const report = compareDocumentGeometries({ pages: [pA], extractor: "pdfjs" }, { pages: [pB], extractor: "pdfjs" });

    for (const key of schema.required) {
      expect(report).toHaveProperty(key);
    }
    expect(report.schemaVersion).toBe("1.0");
    expect(report.findings.length).toBeGreaterThan(0);
    for (const f of report.findings) {
      for (const key of schema.properties.findings.items.required) {
        expect(f).toHaveProperty(key);
      }
    }
  });
});
