import { describe, expect, it } from "vitest";
import { strToU8, zipSync } from "fflate";
import {
  compareDocumentGeometries,
  compareDocuments,
  deduplicatePptx,
  type DocumentGeometry,
  type PageGeometry,
  type TextRun,
} from "../src/index.js";
import { scoreDocumentStrict } from "../../../benchmarks/bench-v1/scorer.js";

function makeRun(text: string, x0: number, y0: number, width?: number, fontSize = 11): TextRun {
  const w = width ?? Math.max(12, text.length * fontSize * 0.55);
  const offsets: number[] = [];
  for (let i = 0; i <= text.length; i++) offsets.push(x0 + (w * i) / Math.max(1, text.length));
  return {
    text,
    rect: { x0, y0, x1: x0 + w, y1: y0 + fontSize },
    fontSize,
    fontName: "Helvetica",
    isBold: false,
    charOffsets: offsets,
  };
}

describe("Astra Round-2 Hardening Regressions (All High & Medium Audit Findings)", () => {
  it("Astra #3: Full-page scan with 'CONFIDENTIAL EXHIBIT' digital stamp escalates to PARTIAL (never FULL/OK)", () => {
    const stampedScan: PageGeometry = {
      pageIndex: 0,
      width: 612,
      height: 792,
      runs: [makeRun("CONFIDENTIAL EXHIBIT", 40, 24)],
      segments: [],
      imageRects: [{ x0: 0, y0: 0, x1: 612, y1: 792 }],
      images: [{ rect: { x0: 0, y0: 0, x1: 612, y1: 792 }, pixelWidth: 1600, pixelHeight: 2200 }],
      extractor: "pdfjs",
    };
    const report = compareDocumentGeometries(
      { pages: [stampedScan], extractor: "pdfjs" },
      { pages: [stampedScan], extractor: "pdfjs" },
    );
    expect(report.status).toBe("PARTIAL");
    expect(report.readabilityIssues.some((i) => i.code === "SCANNED_LOW_TEXT_LAYER")).toBe(true);
  });

  it("Astra #4: Asymmetric scanned page on B does not fabricate fake DELETE findings from A's counterpart page", () => {
    const digP1: PageGeometry = {
      pageIndex: 0,
      width: 612,
      height: 792,
      runs: [makeRun("1.1 Standard agreement clause on page one.", 50, 120)],
      segments: [],
      imageRects: [],
      images: [],
      extractor: "pdfjs",
    };
    const digP2: PageGeometry = {
      pageIndex: 1,
      width: 612,
      height: 792,
      runs: [makeRun("2.1 Liability cap on page two is £500,000.", 50, 120)],
      segments: [],
      imageRects: [],
      images: [],
      extractor: "pdfjs",
    };
    const scannedP2: PageGeometry = {
      pageIndex: 1,
      width: 612,
      height: 792,
      runs: [],
      segments: [],
      imageRects: [{ x0: 0, y0: 0, x1: 612, y1: 792 }],
      images: [{ rect: { x0: 0, y0: 0, x1: 612, y1: 792 }, pixelWidth: 1200, pixelHeight: 1600 }],
      extractor: "pdfjs",
    };

    const report = compareDocumentGeometries(
      { pages: [digP1, digP2], extractor: "pdfjs" },
      { pages: [digP1, scannedP2], extractor: "pdfjs" },
    );
    expect(report.status).toBe("PARTIAL");
    expect(report.findings.filter((f) => f.operation === "DELETE")).toHaveLength(0);
  });

  it("Astra #5: DOCX extractor reads headers, footnotes, and body-level w:sdt content controls", async () => {
    const makeDocx = (hdr: string, sdtClause: string, foot: string) =>
      zipSync({
        "word/header1.xml": strToU8(
          `<?xml version="1.0"?><w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:r><w:t>${hdr}</w:t></w:r></w:p></w:hdr>`,
        ),
        "word/document.xml": strToU8(
          `<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:sdt><w:sdtContent><w:p><w:r><w:t>${sdtClause}</w:t></w:r></w:p></w:sdtContent></w:sdt></w:body></w:document>`,
        ),
        "word/footnotes.xml": strToU8(
          `<?xml version="1.0"?><w:footnotes xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:footnote w:id="1"><w:p><w:r><w:t>${foot}</w:t></w:r></w:p></w:footnote></w:footnotes>`,
        ),
      });

    const a = makeDocx("CURRENCY: USD", "1.1 Cap is $100,000.", "Footnote cap 10%.");
    const b = makeDocx("CURRENCY: EUR", "1.1 Cap is $250,000.", "Footnote cap 25%.");
    const report = await compareDocuments(a, b);
    expect(report.status).toBe("OK");
    expect(report.findings.some((f) => f.beforeText?.includes("USD") && f.afterText?.includes("EUR"))).toBe(true);
    expect(report.findings.some((f) => f.beforeText?.includes("100,000") && f.afterText?.includes("250,000"))).toBe(true);
    expect(report.findings.some((f) => f.beforeText?.includes("10%") && f.afterText?.includes("25%"))).toBe(true);
  });

  it("Astra #6: Repeating top banner cross-signature swap (USD -> EUR) emits HIGH MARGIN finding", () => {
    const build = (cur: string): DocumentGeometry => ({
      pages: [0, 1, 2].map((idx) => ({
        pageIndex: idx,
        width: 612,
        height: 792,
        runs: [
          makeRun(`REPORTING CURRENCY: ${cur}`, 50, 24),
          makeRun(`Clause ${idx + 1}.1 Unchanged body text across pages.`, 50, 140),
        ],
        segments: [],
        imageRects: [],
        images: [],
        extractor: "pdfjs",
      })),
      extractor: "pdfjs",
    });

    const report = compareDocumentGeometries(build("USD"), build("EUR"));
    expect(report.findings.some((f) => f.location === "MARGIN" && f.severity === "HIGH")).toBe(true);
  });

  it("Astra #7: Added table column containing $5,000,000 escalates to HIGH", () => {
    const makeGrid = (cols: number, topY: number, rowCount: number) => {
      const xs = cols === 2 ? [50, 220, 380] : [50, 220, 380, 540];
      const segs = [];
      for (let r = 0; r <= rowCount; r++) {
        segs.push({ x0: 50, y0: topY + r * 24, x1: xs[xs.length - 1]!, y1: topY + r * 24, lineWidth: 1 });
      }
      for (const x of xs) segs.push({ x0: x, y0: topY, x1: x, y1: topY + rowCount * 24, lineWidth: 1 });
      return segs;
    };

    const pA: PageGeometry = {
      pageIndex: 0,
      width: 612,
      height: 792,
      runs: [
        makeRun("Item", 60, 106),
        makeRun("Base", 230, 106),
        makeRun("SLA-1", 60, 130),
        makeRun("$10,000", 230, 130),
      ],
      segments: makeGrid(2, 100, 2),
      imageRects: [],
      images: [],
      extractor: "pdfjs",
    };
    const pB: PageGeometry = {
      pageIndex: 0,
      width: 612,
      height: 792,
      runs: [
        makeRun("Item", 60, 106),
        makeRun("Base", 230, 106),
        makeRun("Penalty", 390, 106),
        makeRun("SLA-1", 60, 130),
        makeRun("$10,000", 230, 130),
        makeRun("$5,000,000", 390, 130),
      ],
      segments: makeGrid(3, 100, 2),
      imageRects: [],
      images: [],
      extractor: "pdfjs",
    };

    const report = compareDocumentGeometries({ pages: [pA], extractor: "pdfjs" }, { pages: [pB], extractor: "pdfjs" });
    expect(report.summary.highRiskChanges).toBeGreaterThanOrEqual(1);
    expect(report.findings.some((f) => f.location === "TABLE_CELL" && f.severity === "HIGH" && f.afterText?.includes("5,000,000"))).toBe(true);
  });

  it("Astra #9 & #10: PPTX dedup preserves unique speaker notes & changed amounts; chart category label edits are caught", async () => {
    const makeDeck = (catLabel: string, slide1Notes: string, slide2Notes: string) =>
      zipSync({
        "ppt/presentation.xml": strToU8(
          `<?xml version="1.0"?><p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="256" r:id="rId1"/><p:sldId id="257" r:id="rId2"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/></p:presentation>`,
        ),
        "ppt/_rels/presentation.xml.rels": strToU8(
          `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide2.xml"/></Relationships>`,
        ),
        "ppt/slides/slide1.xml": strToU8(
          `<?xml version="1.0"?><p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="5000000" cy="500000"/></a:xfrm></p:spPr><p:txBody><a:bodyPr/><a:p><a:r><a:t>Overview</a:t></a:r></a:p></p:txBody></p:sp><p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="6" name="Chart"/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="0" y="1000000"/><a:ext cx="5000000" cy="2000000"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="rId1"/></a:graphicData></a:graphic></p:graphicFrame></p:spTree></p:cSld></p:sld>`,
        ),
        "ppt/slides/slide2.xml": strToU8(
          `<?xml version="1.0"?><p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="5000000" cy="500000"/></a:xfrm></p:spPr><p:txBody><a:bodyPr/><a:p><a:r><a:t>Overview</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`,
        ),
        "ppt/slides/_rels/slide1.xml.rels": strToU8(
          `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="../charts/chart1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide1.xml"/></Relationships>`,
        ),
        "ppt/slides/_rels/slide2.xml.rels": strToU8(
          `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide2.xml"/></Relationships>`,
        ),
        "ppt/charts/chart1.xml": strToU8(
          `<?xml version="1.0"?><c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:plotArea><c:barChart><c:ser><c:tx><c:v>Rev</c:v></c:tx><c:cat><c:strLit><c:pt idx="0"><c:v>${catLabel}</c:v></c:pt></c:strLit></c:cat><c:val><c:numLit><c:pt idx="0"><c:v>100</c:v></c:pt></c:numLit></c:val></c:ser></c:barChart></c:plotArea></c:chart></c:chartSpace>`,
        ),
        "ppt/notesSlides/notesSlide1.xml": strToU8(
          `<?xml version="1.0"?><p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="2" name="Notes"/><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr><p:txBody><a:bodyPr/><a:p><a:r><a:t>${slide1Notes}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:notes>`,
        ),
        "ppt/notesSlides/notesSlide2.xml": strToU8(
          `<?xml version="1.0"?><p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="2" name="Notes"/><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr><p:txBody><a:bodyPr/><a:p><a:r><a:t>${slide2Notes}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:notes>`,
        ),
      });

    const d1 = makeDeck("FY2025", "Unique confidential note on slide 1", "Different note on slide 2");
    const d2 = makeDeck("FY2026", "Unique confidential note on slide 1", "Different note on slide 2");

    // Unique speaker notes MUST prevent dedup from collapsing Slide 1 into Slide 2!
    const dedup = deduplicatePptx(d1);
    expect(dedup.removedSlideNumbers).toHaveLength(0);

    // Chart category label FY2025 -> FY2026 MUST be detected even when values stay 100!
    const report = await compareDocuments(d1, d2);
    expect(report.findings.some((f) => f.location === "SLIDE_CHART" && f.beforeText?.includes("FY2025") && f.afterText?.includes("FY2026"))).toBe(true);
  });

  it("Astra #11 & #14: Dropped OCR words trigger PARTIAL; accounting sign ($100) -> $100 computes signed delta +200", () => {
    const ocrDropped: PageGeometry = {
      pageIndex: 0,
      width: 612,
      height: 792,
      runs: [makeRun("1.1 Payment terms remain 30 days net.", 50, 120)],
      segments: [],
      imageRects: [],
      images: [],
      extractor: "tesseract-ocr",
      ocrMetadata: { meanConfidence: 88, lowConfidenceWordCount: 0, droppedWordCount: 1 },
    };
    const ocrRep = compareDocumentGeometries(
      { pages: [ocrDropped], extractor: "tesseract-ocr" },
      { pages: [ocrDropped], extractor: "tesseract-ocr" },
    );
    expect(ocrRep.status).toBe("PARTIAL");

    const negPage: PageGeometry = {
      pageIndex: 0,
      width: 612,
      height: 792,
      runs: [makeRun("Net adjustment balance is ($100) for Q4.", 50, 120)],
      segments: [],
      imageRects: [],
      images: [],
      extractor: "pdfjs",
    };
    const posPage: PageGeometry = {
      ...negPage,
      runs: [makeRun("Net adjustment balance is $100 for Q4.", 50, 120)],
    };
    const signRep = compareDocumentGeometries(
      { pages: [negPage], extractor: "pdfjs" },
      { pages: [posPage], extractor: "pdfjs" },
    );
    const f = signRep.findings[0];
    expect(f?.numericDelta?.beforeValue).toBe(-100);
    expect(f?.numericDelta?.afterValue).toBe(100);
    expect(f?.numericDelta?.absDelta).toBe(200);
  });

  it("Astra #24: Strict scorer penalises spurious findings on abstention cases", () => {
    const pDig: PageGeometry = {
      pageIndex: 0,
      width: 612,
      height: 792,
      runs: [makeRun("1.1 Base text changed $100", 50, 120)],
      segments: [],
      imageRects: [],
      images: [],
      extractor: "pdfjs",
    };
    const pDigMod: PageGeometry = {
      ...pDig,
      runs: [makeRun("1.1 Base text changed $900", 50, 120)],
    };
    const pScan: PageGeometry = {
      pageIndex: 1,
      width: 612,
      height: 792,
      runs: [],
      segments: [],
      imageRects: [{ x0: 0, y0: 0, x1: 612, y1: 792 }],
      images: [{ rect: { x0: 0, y0: 0, x1: 612, y1: 792 }, pixelWidth: 1000, pixelHeight: 1400 }],
      extractor: "pdfjs",
    };
    const rep = compareDocumentGeometries(
      { pages: [pDig, pScan], extractor: "pdfjs" },
      { pages: [pDigMod, pScan], extractor: "pdfjs" },
    );
    const sc = scoreDocumentStrict("abstention-fp-probe", [], rep, "PARTIAL");
    expect(sc.fp).toBeGreaterThan(0);
    expect(sc.f1).toBe(0);
  });

  it("Astra R3 #2 & #4: OCR preserves original page visual regions; PPTX dedup refuses to drop distinct arrow/diagram slide", async () => {
    const makeScanGeom = (lumaVal: number) => ({
      pages: [
        {
          pageIndex: 0,
          width: 612,
          height: 792,
          runs: [],
          segments: [],
          imageRects: [{ x0: 40, y0: 40, x1: 560, y1: 740 }],
          images: [
            {
              rect: { x0: 80, y0: 500, x1: 260, y1: 600 },
              pixelWidth: 360,
              pixelHeight: 200,
              lumaGrid: Array.from({ length: 256 }, (_, i) => (i % 16 < 8 ? lumaVal : 250 - lumaVal)),
            },
          ],
          extractor: "pdfjs" as const,
        },
      ],
      extractor: "pdfjs" as const,
    });
    const fakeExtractor = {
      name: "pdfjs" as const,
      async extract(bytes: Uint8Array) {
        return makeScanGeom(bytes[0] === 1 ? 20 : 210);
      },
    };
    const fakeOcr = {
      async ocrPages(_bytes: Uint8Array, pageIndices: number[]) {
        const m = new Map<number, PageGeometry>();
        for (const idx of pageIndices) {
          m.set(idx, {
            pageIndex: idx,
            width: 612,
            height: 792,
            runs: [makeRun("1.1 Executed agreement text identical on both scans.", 50, 120)],
            segments: [],
            imageRects: [],
            images: [],
            extractor: "tesseract-ocr",
            ocrMetadata: { meanConfidence: 95, lowConfidenceWordCount: 0, droppedWordCount: 0 },
          });
        }
        return m;
      },
    };
    const { comparePdfs } = await import("../src/index.js");
    const ocrVisualRep = await comparePdfs(new Uint8Array([1, 2, 3]), new Uint8Array([2, 2, 3]), {
      extractor: fakeExtractor,
      ocrMode: "auto",
      ocrAdapter: fakeOcr,
    });
    expect(ocrVisualRep.findings.some((f) => f.location === "VISUAL_REGION")).toBe(true);

    const slideWithArrow = `<?xml version="1.0" encoding="UTF-8"?><p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Architecture</a:t></a:r></a:p></p:txBody></p:sp><p:sp><p:nvSpPr><p:cNvPr id="3" name="Body"/><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Step 1: Ingest</a:t></a:r></a:p></p:txBody></p:sp><p:cxnSp><p:spPr><a:xfrm><a:off x="100000" y="200000"/><a:ext cx="500000" cy="0"/></a:xfrm><a:prstGeom prst="straightConnector1"/></p:spPr></p:cxnSp></p:spTree></p:cSld></p:sld>`;
    const slideNoArrow = `<?xml version="1.0" encoding="UTF-8"?><p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Architecture</a:t></a:r></a:p></p:txBody></p:sp><p:sp><p:nvSpPr><p:cNvPr id="3" name="Body"/><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Step 1: Ingest</a:t></a:r></a:p><a:p><a:r><a:t>Step 2: Store</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`;
    const diagramDeck = zipSync({
      "ppt/presentation.xml": strToU8(
        `<?xml version="1.0" encoding="UTF-8"?><p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="256" r:id="rId1"/><p:sldId id="257" r:id="rId2"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/></p:presentation>`,
      ),
      "ppt/_rels/presentation.xml.rels": strToU8(
        `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide2.xml"/></Relationships>`,
      ),
      "ppt/slides/slide1.xml": strToU8(slideWithArrow),
      "ppt/slides/slide2.xml": strToU8(slideNoArrow),
    });
    const diagramDedup = deduplicatePptx(diagramDeck);
    expect(diagramDedup.finalSlideCount).toBe(2);
    expect(diagramDedup.removedSlideNumbers).toHaveLength(0);
  });
});
