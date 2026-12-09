import { describe, expect, it } from "vitest";
import { strToU8, zipSync } from "fflate";
import { PDFDocument, StandardFonts } from "pdf-lib";
import {
  compareDocuments,
  comparePptxDecks,
  deduplicatePptx,
  detectDocumentFormat,
  extractPptxDeck,
} from "../src/index.js";

function xmlEsc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

interface SyntheticSlideSpec {
  title: string;
  bullets: string[];
  table?: { headers: string[]; rows: string[][] };
  chart?: { title: string; categories: string[]; seriesName: string; values: number[] };
  notes?: string;
  mediaBytes?: Uint8Array;
}

/** Builds a standards-compliant minimal OOXML `.pptx` ZIP archive in memory. */
function buildSyntheticPptx(slides: SyntheticSlideSpec[]): Uint8Array {
  const files: Record<string, Uint8Array> = {};

  const sldIdsXml = slides
    .map((_, idx) => `<p:sldId id="${256 + idx}" r:id="rId${idx + 1}"/>`)
    .join("");
  files["ppt/presentation.xml"] = strToU8(
    `<?xml version="1.0" encoding="UTF-8"?>
<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <p:sldIdLst>${sldIdsXml}</p:sldIdLst>
  <p:sldSz cx="12192000" cy="6858000"/>
</p:presentation>`,
  );

  const presRelsXml = slides
    .map(
      (_, idx) =>
        `<Relationship Id="rId${idx + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${idx + 1}.xml"/>`,
    )
    .join("");
  files["ppt/_rels/presentation.xml.rels"] = strToU8(
    `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${presRelsXml}</Relationships>`,
  );

  slides.forEach((s, idx) => {
    const n = idx + 1;
    const rels: string[] = [];
    let relSeq = 1;

    const bulletXml = s.bullets
      .map(
        (b) =>
          `<a:p><a:pPr lvl="1"/><a:r><a:t>${xmlEsc(b)}</a:t></a:r></a:p>`,
      )
      .join("");

    let tableXml = "";
    if (s.table) {
      const allRows = [s.table.headers, ...s.table.rows];
      const trs = allRows
        .map(
          (row) =>
            `<a:tr h="370840">${row
              .map(
                (cell) =>
                  `<a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:t>${xmlEsc(cell)}</a:t></a:r></a:p></a:txBody></a:tc>`,
              )
              .join("")}</a:tr>`,
        )
        .join("");
      tableXml = `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="5" name="Pricing Table"/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="609600" y="3200000"/><a:ext cx="10000000" cy="2200000"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl>${trs}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;
    }

    let chartXml = "";
    if (s.chart) {
      const chartRId = `rId${relSeq++}`;
      rels.push(
        `<Relationship Id="${chartRId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="../charts/chart${n}.xml"/>`,
      );
      const catPts = s.chart.categories
        .map((c, ci) => `<c:pt idx="${ci}"><c:v>${xmlEsc(c)}</c:v></c:pt>`)
        .join("");
      const valPts = s.chart.values
        .map((v, vi) => `<c:pt idx="${vi}"><c:v>${v}</c:v></c:pt>`)
        .join("");
      files[`ppt/charts/chart${n}.xml`] = strToU8(
        `<?xml version="1.0" encoding="UTF-8"?>
<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <c:chart>
    <c:title><c:tx><c:rich><a:p><a:r><a:t>${xmlEsc(s.chart.title)}</a:t></a:r></a:p></c:rich></c:tx></c:title>
    <c:plotArea>
      <c:barChart>
        <c:ser>
          <c:tx><c:v>${xmlEsc(s.chart.seriesName)}</c:v></c:tx>
          <c:cat><c:strLit>${catPts}</c:strLit></c:cat>
          <c:val><c:numLit>${valPts}</c:numLit></c:val>
        </c:ser>
      </c:barChart>
    </c:plotArea>
  </c:chart>
</c:chartSpace>`,
      );
      chartXml = `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="6" name="Revenue Chart"/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="609600" y="3400000"/><a:ext cx="10000000" cy="2600000"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:id="${chartRId}"/></a:graphicData></a:graphic></p:graphicFrame>`;
    }

    if (s.notes) {
      const notesRId = `rId${relSeq++}`;
      rels.push(
        `<Relationship Id="${notesRId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide${n}.xml"/>`,
      );
      files[`ppt/notesSlides/notesSlide${n}.xml`] = strToU8(
        `<?xml version="1.0" encoding="UTF-8"?>
<p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="2" name="Notes"/><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr><p:txBody><a:bodyPr/><a:p><a:r><a:t>${xmlEsc(s.notes)}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld>
</p:notes>`,
      );
    }

    if (s.mediaBytes) {
      const mediaRId = `rId${relSeq++}`;
      rels.push(
        `<Relationship Id="${mediaRId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image${n}.png"/>`,
      );
      files[`ppt/media/image${n}.png`] = s.mediaBytes;
    }

    files[`ppt/slides/slide${n}.xml`] = strToU8(
      `<?xml version="1.0" encoding="UTF-8"?>
<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <p:cSld><p:spTree>
    <p:sp>
      <p:nvSpPr><p:cNvPr id="2" name="Title"/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
      <p:spPr><a:xfrm><a:off x="609600" y="381000"/><a:ext cx="10972800" cy="900000"/></a:xfrm></p:spPr>
      <p:txBody><a:bodyPr/><a:p><a:r><a:t>${xmlEsc(s.title)}</a:t></a:r></a:p></p:txBody>
    </p:sp>
    <p:sp>
      <p:nvSpPr><p:cNvPr id="3" name="Body"/><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr>
      <p:spPr><a:xfrm><a:off x="609600" y="1400000"/><a:ext cx="10972800" cy="1800000"/></a:xfrm></p:spPr>
      <p:txBody><a:bodyPr/>${bulletXml}</p:txBody>
    </p:sp>
    ${tableXml}
    ${chartXml}
  </p:spTree></p:cSld>
</p:sld>`,
    );

    if (rels.length > 0) {
      files[`ppt/slides/_rels/slide${n}.xml.rels`] = strToU8(
        `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels.join("")}</Relationships>`,
      );
    }
  });

  return zipSync(files);
}

/** Builds a standards-compliant minimal OOXML `.docx` ZIP archive in memory. */
function buildSyntheticDocx(paragraphsXml: string, tableXml = ""): Uint8Array {
  return zipSync({
    "word/document.xml": strToU8(
      `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>${paragraphsXml}${tableXml}</w:body>
</w:document>`,
    ),
  });
}

describe("Wave 3 — Native Zero-Upload PowerPoint (.pptx) & Word (.docx / .docx↔.pdf) Engines (#8, #9)", () => {
  it("PPTX diff handles inserted slide mid-deck without cascading false positives, plus chart, table, and speaker-notes edits", async () => {
    const deckA = buildSyntheticPptx([
      {
        title: "Q4 Board Overview",
        bullets: ["Annual recurring revenue reached $12.4M", "Net retention held at 118%"],
      },
      {
        title: "Regional Pricing & Targets",
        bullets: ["Enterprise floor rate remains locked"],
        table: {
          headers: ["Region", "FY26 Target (USD)"],
          rows: [
            ["EMEA", "$4,200,000"],
            ["NA", "$8,100,000"],
          ],
        },
        chart: {
          title: "Quarterly ARR",
          categories: ["Q1", "Q2", "Q3"],
          seriesName: "ARR ($M)",
          values: [9.5, 11.0, 12.4],
        },
        notes: "Remind investors margin guidance is 74%.",
      },
      {
        title: "Unchanged Appendix Slide",
        bullets: ["Audit committee charter approved unanimously"],
      },
    ]);

    const deckB = buildSyntheticPptx([
      {
        title: "Q4 Board Overview",
        bullets: ["Annual recurring revenue reached $12.4M", "Net retention held at 118%"],
      },
      // Newly inserted slide at position 2 (shifts old Slides 2 & 3 -> 3 & 4!)
      {
        title: "Inserted Executive Risk Update",
        bullets: ["Contingency reserve increased to $2,500,000"],
      },
      {
        title: "Regional Pricing & Targets",
        bullets: ["Enterprise floor rate remains locked"],
        table: {
          headers: ["Region", "FY26 Target (USD)"],
          rows: [
            ["EMEA", "$4,950,000"],
            ["NA", "$8,100,000"],
          ],
        },
        chart: {
          title: "Quarterly ARR",
          categories: ["Q1", "Q2", "Q3"],
          seriesName: "ARR ($M)",
          values: [9.5, 11.0, 14.2],
        },
        notes: "Remind investors margin guidance is 78%.",
      },
      {
        title: "Unchanged Appendix Slide",
        bullets: ["Audit committee charter approved unanimously"],
      },
    ]);

    expect(detectDocumentFormat(deckA)).toBe("pptx");
    const report = await compareDocuments(deckA, deckB);
    expect(report.status).toBe("OK");
    expect(report.formatA).toBe("pptx");
    expect(report.formatB).toBe("pptx");

    // Inserted slide caught cleanly (and escalated HIGH due to $2,500,000)
    expect(report.findings.some((f) => f.operation === "SLIDE_INSERT" && f.severity === "HIGH")).toBe(true);
    // Table cell $4,200,000 -> $4,950,000 caught cleanly
    expect(report.findings.some((f) => f.location === "TABLE_CELL" && f.afterText?.includes("4,950,000"))).toBe(true);
    // Embedded chart 12.4 -> 14.2 caught cleanly as HIGH SLIDE_CHART
    expect(report.findings.some((f) => f.location === "SLIDE_CHART" && f.severity === "HIGH" && f.afterText?.includes("14.2"))).toBe(true);
    // Speaker notes 74% -> 78% caught cleanly
    expect(report.findings.some((f) => f.location === "SLIDE_NOTES" && f.afterText?.includes("78%"))).toBe(true);
    // Unchanged Appendix Slide produced 0 false positives despite shifting from Slide 3 -> Slide 4!
    expect(report.findings.some((f) => f.title.includes("Appendix"))).toBe(false);
  });

  it("PPTX incremental build-up slide deduplicator collapses line-by-line reveal decks cleanly without losing content", () => {
    const lectureDeck = buildSyntheticPptx([
      { title: "Introduction", bullets: ["Course syllabus and grading rubric"] },
      // 3-slide incremental bullet reveal chain (Slides 2, 3, 4 -> keep only Slide 4!)
      { title: "Distributed Consensus", bullets: ["1. Raft elects one leader per term"] },
      {
        title: "Distributed Consensus",
        bullets: ["1. Raft elects one leader per term", "2. Log entries replicate to a quorum"],
      },
      {
        title: "Distributed Consensus",
        bullets: [
          "1. Raft elects one leader per term",
          "2. Log entries replicate to a quorum",
          "3. Safety holds across leader crashes",
        ],
      },
      { title: "Conclusion", bullets: ["Final exam is on 14 Dec 2026"] },
    ]);

    const dedup = deduplicatePptx(lectureDeck);
    expect(dedup.originalSlideCount).toBe(5);
    expect(dedup.finalSlideCount).toBe(3);
    expect(dedup.removedSlideNumbers).toEqual([2, 3]);
    expect(dedup.chains).toHaveLength(1);
    expect(dedup.chains[0]?.slideNumbers).toEqual([2, 3, 4]);

    // Verify the repacked .pptx opens cleanly and preserves all 3 bullets on the kept slide!
    const cleanDeck = extractPptxDeck(dedup.deduplicatedBytes);
    expect(cleanDeck.slides).toHaveLength(3);
    expect(cleanDeck.slides[1]?.fullText).toContain("Safety holds across leader crashes");

    // Diffing against itself flags the build-up chain cleanly as SLIDE_DUPLICATE_BUILDUP
    const selfReport = comparePptxDecks(lectureDeck, lectureDeck);
    expect(selfReport.summary.duplicateBuildUpSlides).toBe(1);
  });

  it("DOCX extractor respects Word Track Changes (w:ins/w:del) and verifies cross-format DOCX <-> PDF execution copies locally", async () => {
    const negotiatedDocx = buildSyntheticDocx(
      `<w:p><w:r><w:t>1.1 Supplier shall deliver the platform within </w:t></w:r><w:del><w:r><w:delText>14 days</w:delText></w:r></w:del><w:ins><w:r><w:t>30 days</w:t></w:r></w:ins><w:r><w:t> of signing.</w:t></w:r></w:p>
       <w:p><w:r><w:t>1.2 Total liability cap shall not exceed £500,000 in aggregate.</w:t></w:r></w:p>`,
    );

    expect(detectDocumentFormat(negotiatedDocx)).toBe("docx");

    // Counterparty returns an executed PDF where they quietly changed £500,000 -> £50,000!
    const pdfDoc = await PDFDocument.create();
    const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
    const p = pdfDoc.addPage([595, 842]);
    p.drawText("1.1 Supplier shall deliver the platform within 30 days of signing.", { x: 48, y: 760, size: 11, font });
    p.drawText("1.2 Total liability cap shall not exceed £50,000 in aggregate.", { x: 48, y: 720, size: 11, font });
    const executedPdf = await pdfDoc.save();

    const crossReport = await compareDocuments(negotiatedDocx, executedPdf);
    expect(crossReport.status).toBe("OK");
    expect(crossReport.formatA).toBe("docx");
    expect(crossReport.formatB).toBe("pdf");
    expect(crossReport.conversionProvenance?.mode).toBe("native-ir");
    // 30 days (accepted Track Change) matched the PDF -> ZERO false positive on clause 1.1!
    // Sneaky £500,000 -> £50,000 caught as HIGH NUMERIC!
    expect(crossReport.findings).toHaveLength(1);
    expect(crossReport.findings[0]?.severity).toBe("HIGH");
    expect(crossReport.findings[0]?.beforeText).toContain("500,000");
    expect(crossReport.findings[0]?.afterText).toContain("50,000");
  });
});
