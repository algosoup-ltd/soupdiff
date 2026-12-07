import {
  PDFArray,
  PDFDocument,
  PDFName,
  PDFString,
  StandardFonts,
  rgb,
  type PDFPage,
} from "pdf-lib";
import type { PdfRedlineReport, RedlineFinding } from "../types/index.js";

export interface RedlineExportOptions {
  /** Prepend a clean 1-page executive redline cover sheet summarizing all findings (default true). */
  includeCoverSheet?: boolean;
  fileNameA?: string;
  fileNameB?: string;
}

/** Sanitise text for WinAnsi StandardFonts used by pdf-lib cover/badges (never crashes on Unicode arrows). */
function toWinAnsiSafe(text: string): string {
  return text
    .replace(/→/g, "->")
    .replace(/↔/g, "<->")
    .replace(/…/g, "...")
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/[^\x20-\x7E£§±°·–—]/g, " ");
}

function findingRgb(f: RedlineFinding): [number, number, number] {
  if (f.severity === "HIGH") return [0.85, 0.47, 0.02]; // amber
  if (f.category === "CLAUSE_MOVED") return [0.31, 0.27, 0.9]; // indigo
  if (f.category === "CLAUSE_RENUMBERED") return [0.45, 0.45, 0.48]; // muted slate
  if (f.boxesA.length === 0) return [0.02, 0.59, 0.41]; // emerald
  if (f.boxesB.length === 0) return [0.86, 0.15, 0.15]; // crimson
  return [0.09, 0.52, 0.78];
}

function attachStickyNoteAnnotation(
  doc: PDFDocument,
  page: PDFPage,
  rectPdf: [number, number, number, number],
  title: string,
  contents: string,
  colorRgb: [number, number, number],
): void {
  const annotDict = doc.context.obj({
    Type: PDFName.of("Annot"),
    Subtype: PDFName.of("Text"),
    Rect: rectPdf,
    Contents: PDFString.of(toWinAnsiSafe(contents)),
    T: PDFString.of(toWinAnsiSafe(title)),
    Name: PDFName.of("Comment"),
    C: colorRgb,
    F: 4, // Print flag
  });
  const annotRef = doc.context.register(annotDict);
  const existing = page.node.lookup(PDFName.of("Annots"));
  if (existing instanceof PDFArray) {
    existing.push(annotRef);
  } else {
    page.node.set(PDFName.of("Annots"), doc.context.obj([annotRef]));
  }
}

/**
 * Generates a standalone annotated Redline PDF binary from `pdfB` + `PdfRedlineReport`.
 * Stamps translucent semantic highlight overlays, finding ID tags, deletion seam markers,
 * native PDF comment annotations (clickable in Preview / Acrobat), and an optional cover sheet.
 * Runs 100% locally in Browser and Node.js with zero external calls.
 */
export async function exportRedlinePdf(
  pdfB: Uint8Array,
  report: PdfRedlineReport,
  options: RedlineExportOptions = {},
): Promise<Uint8Array> {
  const includeCoverSheet = options.includeCoverSheet ?? true;
  const doc = await PDFDocument.load(pdfB);
  const boldFont = await doc.embedFont(StandardFonts.HelveticaBold);
  const bodyFont = await doc.embedFont(StandardFonts.Helvetica);
  const monoFont = await doc.embedFont(StandardFonts.Courier);

  const originalPages = doc.getPages();

  // 1. Stamp highlights, deletion seams, and native PDF comment annotations onto v2 pages.
  for (const f of report.findings) {
    const [r, g, b] = findingRgb(f);
    const noteBodyParts = [f.title];
    if (f.beforeText) noteBodyParts.push(`Before: ${f.beforeText}`);
    if (f.afterText) noteBodyParts.push(`After: ${f.afterText}`);
    if (f.contextLabel) noteBodyParts.push(`Context: ${f.contextLabel}`);
    if (f.renumberedItems?.length) {
      noteBodyParts.push(`Renumbered: ${f.renumberedItems.join(", ")}`);
    }
    const noteBody = noteBodyParts.join("\n");

    if (f.boxesB.length > 0) {
      f.boxesB.forEach((box, idx) => {
        const page = originalPages[box.page - 1];
        if (!page) return;
        const { height } = page.getSize();
        const [x0, y0, x1, y1] = box.rect;
        const pdfY = Math.max(0, height - y1);
        const w = Math.max(4, x1 - x0);
        const h = Math.max(8, y1 - y0);

        page.drawRectangle({
          x: x0,
          y: pdfY,
          width: w,
          height: h,
          color: rgb(r, g, b),
          opacity: 0.22,
          borderColor: rgb(r, g, b),
          borderWidth: 0.8,
          borderOpacity: 0.78,
        });

        if (idx === 0) {
          const tagY = Math.min(height - 14, pdfY + h + 2);
          page.drawRectangle({
            x: x0,
            y: tagY,
            width: 34,
            height: 11,
            color: rgb(0.06, 0.06, 0.06),
          });
          page.drawText(toWinAnsiSafe(f.id), {
            x: x0 + 3,
            y: tagY + 2.5,
            size: 7,
            font: monoFont,
            color: rgb(0.97, 0.96, 0.95),
          });

          attachStickyNoteAnnotation(
            doc,
            page,
            [x0, pdfY, x0 + 16, pdfY + 16],
            `soupdiff ${f.id} [${f.severity}]`,
            noteBody,
            [r, g, b],
          );
        }
      });
    } else if (f.anchorB) {
      // Pure deletion: stamp a crisp crimson seam marker where content was removed.
      const page = originalPages[f.anchorB.page - 1];
      if (page) {
        const { height } = page.getSize();
        const pdfY = Math.max(8, height - f.anchorB.y);
        page.drawLine({
          start: { x: f.anchorB.x0, y: pdfY },
          end: { x: f.anchorB.x1, y: pdfY },
          thickness: 1.4,
          color: rgb(0.86, 0.15, 0.15),
          dashArray: [4, 3],
        });
        page.drawRectangle({
          x: f.anchorB.x0,
          y: pdfY + 2,
          width: 70,
          height: 11,
          color: rgb(0.86, 0.15, 0.15),
        });
        page.drawText(toWinAnsiSafe(`- ${f.id} removed`), {
          x: f.anchorB.x0 + 4,
          y: pdfY + 4.5,
          size: 7,
          font: monoFont,
          color: rgb(1, 1, 1),
        });
        attachStickyNoteAnnotation(
          doc,
          page,
          [f.anchorB.x0, pdfY, f.anchorB.x0 + 16, pdfY + 16],
          `soupdiff ${f.id} [REMOVED]`,
          noteBody,
          [0.86, 0.15, 0.15],
        );
      }
    }
  }

  // 2. Prepend Executive Redline Cover Sheet summarizing every finding.
  if (includeCoverSheet) {
    const cover = doc.insertPage(0, [595.28, 841.89]);
    const marginX = 48;
    let y = 790;

    cover.drawRectangle({
      x: marginX,
      y: y - 54,
      width: 595.28 - marginX * 2,
      height: 54,
      color: rgb(0.06, 0.06, 0.06),
    });
    cover.drawText("soupdiff  |  REDLINE AUDIT SUMMARY", {
      x: marginX + 14,
      y: y - 24,
      size: 13,
      font: boldFont,
      color: rgb(0.97, 0.96, 0.95),
    });
    cover.drawText(
      toWinAnsiSafe(
        `Local zero-upload comparison  |  ${options.fileNameA ?? "v1.pdf"} (${report.summary.pagesA}p) -> ${options.fileNameB ?? "v2.pdf"} (${report.summary.pagesB}p)`,
      ),
      {
        x: marginX + 14,
        y: y - 41,
        size: 8.5,
        font: monoFont,
        color: rgb(0.76, 0.76, 0.74),
      },
    );
    y -= 74;

    const s = report.summary;
    cover.drawText(
      toWinAnsiSafe(
        `Findings: ${report.findings.length} total  |  ${s.highRiskChanges} HIGH risk  |  ${s.tableChanges} table  |  ${s.movedClauses} moved  |  ${s.renumberedClauses} renumbered  |  ${s.ignoredPaginationNoiseItems} margins suppressed`,
      ),
      {
        x: marginX,
        y,
        size: 9,
        font: monoFont,
        color: rgb(0.15, 0.15, 0.15),
      },
    );
    y -= 14;
    cover.drawLine({
      start: { x: marginX, y },
      end: { x: 595.28 - marginX, y },
      thickness: 0.7,
      color: rgb(0.75, 0.75, 0.72),
    });
    y -= 20;

    // Table header
    cover.drawText("ID", { x: marginX, y, size: 8.5, font: boldFont });
    cover.drawText("SEV", { x: marginX + 44, y, size: 8.5, font: boldFont });
    cover.drawText("CATEGORY", { x: marginX + 86, y, size: 8.5, font: boldFont });
    cover.drawText("PAGE", { x: marginX + 178, y, size: 8.5, font: boldFont });
    cover.drawText("SUMMARY", { x: marginX + 228, y, size: 8.5, font: boldFont });
    y -= 10;
    cover.drawLine({
      start: { x: marginX, y },
      end: { x: 595.28 - marginX, y },
      thickness: 0.5,
      color: rgb(0.82, 0.82, 0.8),
    });
    y -= 16;

    const maxRows = 32;
    for (const f of report.findings.slice(0, maxRows)) {
      if (y < 60) break;
      const [r, g, b] = findingRgb(f);
      const pA = f.boxesA[0]?.page;
      const pB = f.boxesB[0]?.page ?? f.anchorB?.page;
      const pageLabel = pA && pB && pA !== pB ? `${pA}->${pB}` : `p.${pB ?? pA ?? 1}`;

      cover.drawText(toWinAnsiSafe(f.id), { x: marginX, y, size: 8.2, font: monoFont });
      cover.drawText(toWinAnsiSafe(f.severity), {
        x: marginX + 44,
        y,
        size: 8.2,
        font: boldFont,
        color: rgb(r, g, b),
      });
      cover.drawText(toWinAnsiSafe(f.category), {
        x: marginX + 86,
        y,
        size: 7.8,
        font: monoFont,
        color: rgb(0.28, 0.28, 0.28),
      });
      cover.drawText(toWinAnsiSafe(pageLabel), {
        x: marginX + 178,
        y,
        size: 8.2,
        font: monoFont,
      });
      cover.drawText(toWinAnsiSafe(f.title.slice(0, 56)), {
        x: marginX + 228,
        y,
        size: 8.4,
        font: bodyFont,
        color: rgb(0.1, 0.1, 0.1),
      });
      y -= 17;
    }

    cover.drawText(
      "Generated 100% locally by soupdiff (Apache-2.0) — click any highlighted annotation on subsequent pages to view exact before/after diffs.",
      {
        x: marginX,
        y: 34,
        size: 7.5,
        font: monoFont,
        color: rgb(0.45, 0.45, 0.45),
      },
    );
  }

  return doc.save();
}
