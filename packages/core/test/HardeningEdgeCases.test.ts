import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { compareDocumentGeometries, comparePdfs, type DocumentGeometry } from "../src/index.js";

async function buildLinesPdf(
  pages: Array<{
    header?: string;
    footer?: string;
    lines: Array<{ x: number; y: number; text: string; bold?: boolean; size?: number }>;
    tables?: Array<{ x: number; topY: number; rowH: number; colWidths: number[]; rows: string[][] }>;
  }>,
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const reg = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  for (const spec of pages) {
    const page = doc.addPage([595, 842]);
    if (spec.header) {
      page.drawText(spec.header, { x: 54, y: 816, size: 7.5, font: reg, color: rgb(0.4, 0.4, 0.4) });
    }
    if (spec.footer) {
      page.drawText(spec.footer, { x: 54, y: 34, size: 7.5, font: reg, color: rgb(0.4, 0.4, 0.4) });
    }
    for (const l of spec.lines) {
      page.drawText(l.text, {
        x: l.x,
        y: l.y,
        size: l.size ?? 10,
        font: l.bold ? bold : reg,
        color: rgb(0.1, 0.1, 0.1),
      });
    }
    for (const t of spec.tables ?? []) {
      const totalW = t.colWidths.reduce((s, w) => s + w, 0);
      let y = t.topY;
      for (const row of t.rows) {
        const botY = y - t.rowH;
        page.drawLine({ start: { x: t.x, y }, end: { x: t.x + totalW, y }, thickness: 0.6, color: rgb(0.5, 0.5, 0.5) });
        page.drawLine({ start: { x: t.x, y: botY }, end: { x: t.x + totalW, y: botY }, thickness: 0.6, color: rgb(0.5, 0.5, 0.5) });
        let cx = t.x;
        for (let c = 0; c <= t.colWidths.length; c++) {
          page.drawLine({ start: { x: cx, y }, end: { x: cx, y: botY }, thickness: 0.6, color: rgb(0.5, 0.5, 0.5) });
          if (c < t.colWidths.length) {
            page.drawText(row[c] ?? "", { x: cx + 4, y: botY + 6, size: 8.5, font: reg, color: rgb(0.1, 0.1, 0.1) });
            cx += t.colWidths[c]!;
          }
        }
        y = botY;
      }
    }
  }
  return doc.save();
}

describe("Hardening Edge Classes — Regression Guards", () => {
  it("never splits a wrapped prose line starting with a bare number or multiplier (e.g. '72 hours', '2.85x')", async () => {
    const pdfA = await buildLinesPdf([
      {
        lines: [
          { x: 54, y: 760, text: "1.1 Incident Notice. Supplier shall notify Buyer within" },
          { x: 54, y: 745, text: "24 hours of discovery and keep net leverage below" },
          { x: 54, y: 730, text: "2.85x on any quarterly test date." },
        ],
      },
    ]);
    const pdfB = await buildLinesPdf([
      {
        lines: [
          { x: 54, y: 760, text: "1.1 Incident Notice. Supplier shall notify Buyer within" },
          { x: 54, y: 745, text: "72 hours of discovery and keep net leverage below" },
          { x: 54, y: 730, text: "3.25x on any quarterly test date." },
        ],
      },
    ]);

    const rep = await comparePdfs(pdfA, pdfB);
    expect(rep.status).toBe("OK");
    expect(rep.findings).toHaveLength(2);
    expect(rep.findings.every((f) => f.category === "NUMERIC_EDIT" && f.severity === "HIGH")).toBe(true);
    expect(rep.findings.some((f) => f.category === "CLAUSE_RENUMBERED")).toBe(false);
  });

  it("expands month-only and day-only date edits to full <DD Mon YYYY> HIGH numeric findings", async () => {
    const pdfA = await buildLinesPdf([
      {
        lines: [
          { x: 54, y: 760, text: "Effective date is 01 Jun 2027 and dividend pays on 04 Dec 2026." },
        ],
      },
    ]);
    const pdfB = await buildLinesPdf([
      {
        lines: [
          { x: 54, y: 760, text: "Effective date is 01 Sep 2027 and dividend pays on 18 Dec 2026." },
        ],
      },
    ]);

    const rep = await comparePdfs(pdfA, pdfB);
    expect(rep.findings).toHaveLength(2);
    expect(rep.findings.every((f) => f.category === "NUMERIC_EDIT" && f.severity === "HIGH")).toBe(true);
    expect(rep.findings[0]!.beforeText).toContain("01 Jun 2027");
    expect(rep.findings[0]!.afterText).toContain("01 Sep 2027");
    expect(rep.findings[1]!.beforeText).toContain("04 Dec 2026");
    expect(rep.findings[1]!.afterText).toContain("18 Dec 2026");
  });

  it("keeps two tightly stacked bordered tables separate when no vertical border bridges them", async () => {
    const pdfA = await buildLinesPdf([
      {
        lines: [
          { x: 54, y: 775, text: "TABLE 1 — ROAD", bold: true },
          { x: 54, y: 695, text: "TABLE 2 — AIR", bold: true },
        ],
        tables: [
          {
            x: 54,
            topY: 765,
            rowH: 20,
            colWidths: [90, 200, 100],
            rows: [
              ["Lane", "Corridor", "Rate"],
              ["RD-1", "London - Paris", "£240.00"],
            ],
          },
          {
            x: 54,
            topY: 685,
            rowH: 20,
            colWidths: [90, 200, 100],
            rows: [
              ["Code", "Route", "Tariff"],
              ["AIR-1", "Heathrow - JFK", "$4.10/kg"],
            ],
          },
        ],
      },
    ]);
    const pdfB = await buildLinesPdf([
      {
        lines: [
          { x: 54, y: 775, text: "TABLE 1 — ROAD", bold: true },
          { x: 54, y: 695, text: "TABLE 2 — AIR", bold: true },
        ],
        tables: [
          {
            x: 54,
            topY: 765,
            rowH: 20,
            colWidths: [90, 200, 100],
            rows: [
              ["Lane", "Corridor", "Rate"],
              ["RD-1", "London - Paris", "£275.00"],
            ],
          },
          {
            x: 54,
            topY: 685,
            rowH: 20,
            colWidths: [90, 200, 100],
            rows: [
              ["Code", "Route", "Tariff"],
              ["AIR-1", "Heathrow - JFK", "$4.85/kg"],
            ],
          },
        ],
      },
    ]);

    const rep = await comparePdfs(pdfA, pdfB);
    expect(rep.findings).toHaveLength(2);
    expect(rep.findings.every((f) => f.category === "NUMERIC_EDIT")).toBe(true);
  });

  it("segments 3-column layouts cleanly without misclassifying prose as a borderless table", async () => {
    const make3Col = (v2: boolean) =>
      buildLinesPdf([
        {
          header: "MACRO DIGEST — 3-COLUMN",
          lines: [
            { x: 36, y: 790, text: "SEMICONDUCTOR SUPPLY DIGEST", bold: true, size: 12 },
            // Col 1
            { x: 36, y: 750, text: "1. Capacity. Foundry utilisation" },
            { x: 36, y: 736, text: `averaged ${v2 ? "84.5%" : "89.2%"} across Q3.` },
            { x: 36, y: 722, text: "Orders stayed strong across fabs." },
            // Col 2
            { x: 214, y: 750, text: "2. Margins. Automotive chip margin" },
            { x: 214, y: 736, text: `held near ${v2 ? "44.0%" : "47.5%"} in autumn.` },
            { x: 214, y: 722, text: "Packaging plants ran full shifts." },
            // Col 3
            { x: 392, y: 750, text: "3. Valuation. Sector multiple trades" },
            { x: 392, y: 736, text: `at ${v2 ? "12.4x" : "14.8x"} forward earnings.` },
            { x: 392, y: 722, text: "CapEx guidance stays disciplined." },
          ],
        },
      ]);

    const rep = await comparePdfs(await make3Col(false), await make3Col(true));
    expect(rep.findings).toHaveLength(3);
    expect(rep.findings.every((f) => f.category === "NUMERIC_EDIT" && f.severity === "HIGH")).toBe(true);
  });

  it("preserves repeating-pattern body clauses near top of multi-page docs while still suppressing real headers", async () => {
    const makeMulti = (v2: boolean) =>
      buildLinesPdf([
        {
          header: "SYNDICATED FACILITY AGREEMENT",
          footer: "CONFIDENTIAL · Page 1 of 3",
          lines: [
            { x: 54, y: 782, text: `Clause 1. Standard Provision 1. Margin is ${v2 ? "275 bps" : "225 bps"} per annum.` },
          ],
        },
        {
          header: "SYNDICATED FACILITY AGREEMENT",
          footer: "CONFIDENTIAL · Page 2 of 3",
          lines: [{ x: 54, y: 782, text: "Clause 2. Standard Provision 2. Obligor maintains books in good standing." }],
        },
        {
          header: "SYNDICATED FACILITY AGREEMENT",
          footer: "CONFIDENTIAL · Page 3 of 3",
          lines: [{ x: 54, y: 782, text: "Clause 3. Standard Provision 3. Obligor maintains books in good standing." }],
        },
      ]);

    const rep = await comparePdfs(await makeMulti(false), await makeMulti(true));
    expect(rep.summary.ignoredPaginationNoiseItems).toBeGreaterThanOrEqual(4);
    expect(rep.findings).toHaveLength(1);
    expect(rep.findings[0]!.category).toBe("NUMERIC_EDIT");
    expect(rep.findings[0]!.afterText).toContain("275");
  });

  it("handles duplicate table row keys and duplicate column headers with zero identity false positives", async () => {
    const makeTablePdf = (v2: boolean) =>
      buildLinesPdf([
        {
          lines: [{ x: 54, y: 785, text: "IANA FRAME REGISTRY", bold: true }],
          tables: [
            {
              x: 54,
              topY: 770,
              rowH: 20,
              colWidths: [90, 120, 120],
              rows: [
                ["Code", "Value", "Value"],
                ["Reserved", "0x0001", "RFC 9114"],
                ["Reserved", v2 ? "0x0250" : "0x0100", "RFC 9114"],
                ["Reserved", "0x0003", "RFC 9114"],
              ],
            },
          ],
        },
      ]);

    const pdfA = await makeTablePdf(false);
    const pdfB = await makeTablePdf(true);

    // Identity invariance: comparing identical duplicate-key/header table must emit 0 findings.
    const ident = await comparePdfs(pdfA, pdfA);
    expect(ident.findings).toHaveLength(0);

    // Single cell edit inside duplicate-key rows must emit exactly 1 finding.
    const rep = await comparePdfs(pdfA, pdfB);
    expect(rep.findings).toHaveLength(1);
    expect(rep.findings[0]!.beforeText).toContain("0x0100");
    expect(rep.findings[0]!.afterText).toContain("0x0250");
  });

  it("keeps inline smaller-font / superscript-adjacent tokens inside the same visual line and paragraph", async () => {
    const makeInlinePdf = (v2: boolean) =>
      buildLinesPdf([
        {
          lines: [
            { x: 54, y: 760, text: "The TIN provided", size: 8.5 },
            { x: 132, y: v2 ? 759 : 760, text: v2 ? "may" : "must", size: v2 ? 5.5 : 8.5 },
            { x: 158, y: 760, text: "match the name given on line 1 to avoid", size: 8.5 },
            { x: 54, y: 748, text: "backup withholding under federal regulations.", size: 8.5 },
          ],
        },
      ]);

    const rep = await comparePdfs(await makeInlinePdf(false), await makeInlinePdf(true));
    expect(rep.findings).toHaveLength(1);
    expect(rep.findings[0]!.category).toBe("MODAL_NEGATION");
    expect(rep.findings[0]!.severity).toBe("HIGH");
  });

  it("suppresses centered bottom standalone page numbers in the 88%-92.5% OpenOffice/LaTeX band", async () => {
    const makePagedPdf = (v2: boolean) =>
      buildLinesPdf([
        {
          lines: [
            { x: 54, y: 760, text: `1. Scope. Payment due within ${v2 ? "45 days" : "30 days"} of invoice.` },
            // y=82 from bottom on 842pt page -> top-down y0 = 760 -> ratio = 0.903 (inside 88%-92.5% band)
            { x: 295, y: 82, text: "1", size: 9 },
          ],
        },
        ...(v2
          ? [
              {
                lines: [
                  { x: 54, y: 760, text: "INSERTED ADDENDUM SCHEDULE", bold: true },
                  { x: 54, y: 742, text: "This addendum shifts downstream pages by one." },
                  { x: 295, y: 82, text: "2", size: 9 },
                ],
              },
            ]
          : []),
        {
          lines: [
            { x: 54, y: 760, text: "2. Governing Law. This agreement is governed by English law." },
            { x: 295, y: 82, text: v2 ? "3" : "2", size: 9 },
          ],
        },
      ]);

    const rep = await comparePdfs(await makePagedPdf(false), await makePagedPdf(true));
    expect(rep.findings).toHaveLength(2);
    expect(rep.findings.some((f) => f.category === "NUMERIC_EDIT" && f.afterText?.includes("45"))).toBe(true);
    expect(rep.findings.some((f) => f.afterText?.includes("ADDENDUM"))).toBe(true);
  });

  it("pairs short numbered headings edited by a single word instead of emitting delete plus insert", async () => {
    const pdfA = await buildLinesPdf([
      {
        lines: [
          { x: 54, y: 760, text: "3. Timestamp Server", bold: true, size: 12 },
          { x: 54, y: 740, text: "The solution begins with a server hashing blocks of items." },
        ],
      },
    ]);
    const pdfB = await buildLinesPdf([
      {
        lines: [
          { x: 54, y: 760, text: "3. hashclock Server", bold: true, size: 12 },
          { x: 54, y: 740, text: "The solution begins with a server hashing blocks of items." },
        ],
      },
    ]);

    const rep = await comparePdfs(pdfA, pdfB);
    expect(rep.findings).toHaveLength(1);
    expect(rep.findings[0]!.beforeText).toContain("Timestamp");
    expect(rep.findings[0]!.afterText).toContain("hashclock");
  });

  it("compareDocumentGeometries runs full semantic escalation on synthetic OCR word runs with extractorName='tesseract-ocr'", () => {
    const makeOcrGeom = (cap: string, modal: string): DocumentGeometry => {
      const words = `1. Liability. Supplier ${modal} pay ${cap} within 14 days.`.split(" ");
      let x = 54;
      const runs = words.map((w) => {
        const width = w.length * 5.8;
        const rect = { x0: x, y0: 120, x1: x + width, y1: 132 };
        const charOffsets = Array.from({ length: w.length + 1 }, (_, i) => x + (width * i) / w.length);
        x += width + 4.5;
        return {
          text: w,
          rect,
          fontName: "ocr",
          fontSize: 11,
          isBold: false,
          charOffsets,
        };
      });
      return {
        extractor: "tesseract-ocr",
        pages: [
          {
            pageIndex: 0,
            width: 595,
            height: 842,
            runs,
            segments: [],
            imageRects: [],
            images: [],
          },
        ],
      };
    };

    const rep = compareDocumentGeometries(
      makeOcrGeom("GBP 50,000", "shall"),
      makeOcrGeom("GBP 75,000", "shall not"),
      { extractorName: "tesseract-ocr", skipReadabilityGuard: true },
    );

    expect(rep.status).toBe("OK");
    expect(rep.engine.extractor).toBe("tesseract-ocr");
    expect(rep.findings).toHaveLength(2);
    expect(rep.findings.some((f) => f.category === "MODAL_NEGATION" && f.severity === "HIGH")).toBe(true);
    expect(rep.findings.some((f) => f.category === "NUMERIC_EDIT" && f.severity === "HIGH")).toBe(true);
  });

  it("detects swapped adjacent unnumbered clauses via LIS without misclassifying stationary clauses", async () => {
    const p1 = "Order of Precedence governs every schedule and statement of work attached hereto.";
    const p2 = "First priority shall be given to the Master Services Agreement executed by both parties.";
    const p3 = "Second priority shall be given to the applicable Order Form signed by authorised officers.";
    const p4 = "Third priority shall be given to the standard data processing addendum referenced online.";

    const pdfA = await buildLinesPdf([
      {
        lines: [
          { x: 54, y: 760, text: p1 },
          { x: 54, y: 700, text: p2 },
          { x: 54, y: 640, text: p3 },
          { x: 54, y: 580, text: p4 },
        ],
      },
    ]);
    // Swap adjacent unnumbered paragraphs p2 and p3 (each has only 1 inversion).
    const pdfB = await buildLinesPdf([
      {
        lines: [
          { x: 54, y: 760, text: p1 },
          { x: 54, y: 700, text: p3 },
          { x: 54, y: 640, text: p2 },
          { x: 54, y: 580, text: p4 },
        ],
      },
    ]);

    const rep = await comparePdfs(pdfA, pdfB);
    expect(rep.status).toBe("OK");
    expect(rep.summary.movedClauses).toBe(1);
    expect(rep.findings).toHaveLength(1);
    expect(rep.findings[0]!.operation).toBe("MOVE");
  });

  it("never allows policy ignorePatterns to erase an edit intersecting a protectedRegion", async () => {
    const pdfA = await buildLinesPdf([
      {
        lines: [
          { x: 54, y: 760, text: "Draft notice: payment terms are 30 days from receipt." },
          { x: 54, y: 200, text: "Draft notice: maximum liability cap equals GBP 100,000." },
        ],
      },
    ]);
    const pdfB = await buildLinesPdf([
      {
        lines: [
          { x: 54, y: 760, text: "Draft notice: payment terms are 45 days from receipt." },
          { x: 54, y: 200, text: "Draft notice: maximum liability cap equals GBP 50,000." },
        ],
      },
    ]);

    // y=200 from bottom on 842pt page -> top-down y ~= 642 -> normalized y ~= 0.76 (inside [0.65, 0.90]).
    // Broad ignorePattern matches both edits, but protectedRegion on the lower zone must preserve & escalate it.
    const rep = await comparePdfs(pdfA, pdfB, {
      policy: {
        schemaVersion: "1.0",
        ignorePatterns: ["30|45|100,000|50,000"],
        protectedRegions: [
          {
            label: "Liability Clause Zone",
            pages: [1],
            rectNorm: [0, 0.65, 1, 0.9],
            severity: "HIGH",
          },
        ],
      },
    });

    expect(rep.status).toBe("OK");
    expect(rep.findings).toHaveLength(1);
    expect(rep.findings[0]!.severity).toBe("HIGH");
    expect(rep.findings[0]!.afterText).toContain("50,000");
  });

  it("emits a single MOVE (not two) when one clause is relocated and renumbered above an unchanged neighbour", async () => {
    const c1 = "1.1 Confidentiality obligations bind both parties for five years following termination.";
    const c2a = "2.1 Payment shall be settled in pounds sterling within thirty calendar days of invoice.";
    const c2b = "1.0 Payment shall be settled in pounds sterling within thirty calendar days of invoice.";

    const pdfA = await buildLinesPdf([
      {
        lines: [
          { x: 54, y: 760, text: c1 },
          { x: 54, y: 700, text: c2a },
        ],
      },
    ]);
    const pdfB = await buildLinesPdf([
      {
        lines: [
          { x: 54, y: 760, text: c2b },
          { x: 54, y: 700, text: c1 },
        ],
      },
    ]);

    const rep = await comparePdfs(pdfA, pdfB);
    expect(rep.status).toBe("OK");
    const moves = rep.findings.filter((f) => f.operation === "MOVE");
    expect(moves).toHaveLength(1);
    expect(moves[0]!.title).toContain("2.1");
    expect(moves[0]!.title).toContain("1.0");
  });

  it("preserves DOCX w:moveFrom and w:moveTo tracked moves in accept/reject modes and uses real US Letter PDF dimensions in DOCX<->PDF policy checks", async () => {
    const { strToU8, zipSync } = await import("fflate");
    const { extractDocxLogicalDocument, compareDocuments } = await import("../src/index.js");

    const movedDocx = zipSync({
      "word/document.xml": strToU8(`<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:moveFrom w:id="1"><w:r><w:t>Old moved clause text in original slot.</w:t></w:r></w:moveFrom></w:p>
    <w:p><w:r><w:t>Stationary agreement terms remain unchanged here.</w:t></w:r></w:p>
    <w:p><w:moveTo w:id="2"><w:r><w:t>Relocated clause text in destination slot.</w:t></w:r></w:moveTo></w:p>
  </w:body>
</w:document>`),
    });

    const accepted = extractDocxLogicalDocument(movedDocx, { trackedChangesMode: "accept" });
    const rejected = extractDocxLogicalDocument(movedDocx, { trackedChangesMode: "reject" });
    expect(accepted.blocks.map((b) => (b.kind === "paragraph" ? b.text : "")).join(" ")).toContain(
      "Relocated clause text",
    );
    expect(accepted.blocks.map((b) => (b.kind === "paragraph" ? b.text : "")).join(" ")).not.toContain(
      "Old moved clause text",
    );
    expect(rejected.blocks.map((b) => (b.kind === "paragraph" ? b.text : "")).join(" ")).toContain(
      "Old moved clause text",
    );
    expect(rejected.blocks.map((b) => (b.kind === "paragraph" ? b.text : "")).join(" ")).not.toContain(
      "Relocated clause text",
    );

    // Build a US Letter (612 x 792) PDF with an inserted line near y = 720 from top (pdf y = 72 from bottom) -> 90.9% of 792pt (vs 85.5% of synthetic 842pt).
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const page = doc.addPage([612, 792]);
    page.drawText("Stationary agreement terms remain unchanged here.", { x: 54, y: 720, size: 11, font });
    page.drawText("Footer warranty cap GBP 25,000 applies immediately.", { x: 54, y: 72, size: 11, font });
    const usLetterPdf = await doc.save();

    const baseDocx = zipSync({
      "word/document.xml": strToU8(`<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:r><w:t>Stationary agreement terms remain unchanged here.</w:t></w:r></w:p>
  </w:body>
</w:document>`),
    });

    const crossRep = await compareDocuments(baseDocx, usLetterPdf, {
      policy: {
        schemaVersion: "1.0",
        ignorePatterns: ["25,000"],
        protectedRegions: [
          {
            label: "US Letter Footer Band",
            pages: [1],
            rectNorm: [0, 0.89, 1, 0.96],
            severity: "HIGH",
          },
        ],
      },
    });
    expect(crossRep.findings.some((f) => f.afterText?.includes("25,000") && f.severity === "HIGH")).toBe(true);
  });
});
