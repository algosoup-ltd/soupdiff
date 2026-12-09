import {
  PDFArray,
  PDFDocument,
  PDFHexString,
  PDFName,
  StandardFonts,
  rgb,
  type PDFFont,
  type PDFPage,
} from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import { sha256Hex } from "../crypto/sha256.js";
import type {
  PdfRedlineReport,
  RedlineFinding,
  ReviewDecision,
} from "../types/index.js";

export class RedlineExportMismatchError extends Error {
  readonly expectedHash: string;
  readonly actualHash: string;

  constructor(expectedHash: string, actualHash: string) {
    super(
      `Target PDF bytes do not match report.docBHash (expected ${expectedHash.slice(0, 12)}, got ${actualHash.slice(0, 12)}). Refusing to stamp annotations onto a mismatched document.`,
    );
    this.name = "RedlineExportMismatchError";
    this.expectedHash = expectedHash;
    this.actualHash = actualHash;
  }
}

export interface RedlineExportOptions {
  /** Prepend a paginated executive redline cover sheet summarizing all findings (default true). */
  includeCoverSheet?: boolean;
  /** Append a printable Deleted Content Appendix whenever pure deletions exist (default true). */
  includeDeletionAppendix?: boolean;
  /** Keep only Document B pages that carry at least one finding (preserving original page numbers). */
  changedPagesOnly?: boolean;
  fileNameA?: string;
  fileNameB?: string;
  /** Optional portable reviewer decisions keyed by deterministic finding ID. */
  reviewState?: Record<string, ReviewDecision>;
  /** Optional Unicode TTF/OTF font bytes for browser callers (Node auto-loads LiberationSans). */
  unicodeFontBytes?: Uint8Array;
  unicodeBoldFontBytes?: Uint8Array;
  /** Skip docBHash validation (default false — fail closed on mismatched PDF). */
  skipHashCheck?: boolean;
}

/** Fallback WinAnsi sanitiser used only when no Unicode TTF font is available (e.g. bare browser without font bytes). */
function toWinAnsiSafe(text: string): string {
  return text
    .replace(/→/g, "->")
    .replace(/↔/g, "<->")
    .replace(/…/g, "...")
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/€/g, "EUR ")
    .replace(/≥/g, ">=")
    .replace(/≤/g, "<=")
    .replace(/[^\x20-\x7E£§±°·–—À-ÿ]/g, " ");
}

function encodePdfText(text: string, hasUnicodeFont: boolean): string {
  return hasUnicodeFont ? text : toWinAnsiSafe(text);
}

/**
 * Loads bundled SIL-OFL LiberationSans TTF fonts from pdfjs-dist in Node.js without any
 * network access, enabling lossless Unicode rendering (€, £, §, ≥, Müller, Zürich, —, →).
 */
async function tryLoadNodeUnicodeFonts(): Promise<{
  regular?: Uint8Array;
  bold?: Uint8Array;
}> {
  const proc = (globalThis as { process?: { versions?: { node?: string } } }).process;
  if (!proc?.versions?.node) {
    return {};
  }
  try {
    // Dynamic string specifiers prevent browser bundlers (Vite/esbuild) from resolving node:* modules.
    const fsSpec = "node:" + "fs/promises";
    const modSpec = "node:" + "module";
    const pathSpec = "node:" + "path";
    const fsMod = (await import(/* @vite-ignore */ fsSpec)) as {
      readFile: (p: string) => Promise<Uint8Array>;
    };
    const moduleMod = (await import(/* @vite-ignore */ modSpec)) as {
      createRequire: (url: string) => { resolve: (id: string) => string };
    };
    const pathMod = (await import(/* @vite-ignore */ pathSpec)) as {
      dirname: (p: string) => string;
      join: (...parts: string[]) => string;
    };
    const req = moduleMod.createRequire(import.meta.url);
    const pdfjsPkg = pathMod.dirname(req.resolve("pdfjs-dist/package.json"));
    const fontDir = pathMod.join(pdfjsPkg, "standard_fonts");
    const [regular, bold] = await Promise.all([
      fsMod.readFile(pathMod.join(fontDir, "LiberationSans-Regular.ttf")).catch(() => undefined),
      fsMod.readFile(pathMod.join(fontDir, "LiberationSans-Bold.ttf")).catch(() => undefined),
    ]);
    return {
      regular: regular ? new Uint8Array(regular) : undefined,
      bold: bold ? new Uint8Array(bold) : undefined,
    };
  } catch {
    return {};
  }
}

function findingRgb(f: RedlineFinding): [number, number, number] {
  if (f.severity === "HIGH") return [0.85, 0.47, 0.02]; // amber
  if (f.operation === "MOVE" || f.category === "CLAUSE_MOVED") return [0.31, 0.27, 0.9]; // indigo
  if (f.operation === "RENUMBER" || f.category === "CLAUSE_RENUMBERED") return [0.45, 0.45, 0.48]; // slate
  if (f.operation === "INSERT" || f.boxesA.length === 0) return [0.02, 0.59, 0.41]; // emerald
  if (f.operation === "DELETE" || f.boxesB.length === 0) return [0.86, 0.15, 0.15]; // crimson
  return [0.09, 0.52, 0.78]; // cobalt
}

/**
 * Maps a top-left-origin viewport rect `[x0, y0, x1, y1]` (as produced by PdfJsExtractor)
 * into raw PDF user-space coordinates accounting for `/CropBox` offsets and `/Rotate` (0/90/180/270).
 */
function viewportRectToPdfRect(
  page: PDFPage,
  rect: [number, number, number, number],
): [number, number, number, number] {
  const crop = page.getCropBox();
  const rot = ((page.getRotation().angle % 360) + 360) % 360;
  const [vx0, vy0, vx1, vy1] = rect;

  const mapPoint = (vx: number, vy: number): [number, number] => {
    if (rot === 90) {
      return [crop.x + vy, crop.y + vx];
    }
    if (rot === 180) {
      return [crop.x + crop.width - vx, crop.y + vy];
    }
    if (rot === 270) {
      return [crop.x + crop.width - vy, crop.y + crop.height - vx];
    }
    // rot === 0
    return [crop.x + vx, crop.y + crop.height - vy];
  };

  const corners = [
    mapPoint(vx0, vy0),
    mapPoint(vx1, vy0),
    mapPoint(vx0, vy1),
    mapPoint(vx1, vy1),
  ];
  const xs = corners.map((c) => c[0]);
  const ys = corners.map((c) => c[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

function appendAnnotation(doc: PDFDocument, page: PDFPage, annotDict: unknown): void {
  const annotRef = doc.context.register(annotDict as Parameters<typeof doc.context.register>[0]);
  const existing = page.node.lookup(PDFName.of("Annots"));
  if (existing instanceof PDFArray) {
    existing.push(annotRef);
  } else {
    page.node.set(PDFName.of("Annots"), doc.context.obj([annotRef]));
  }
}

function attachStickyNoteAnnotation(
  doc: PDFDocument,
  page: PDFPage,
  rectPdf: [number, number, number, number],
  title: string,
  contents: string,
  colorRgb: [number, number, number],
): void {
  // PDFHexString.fromText encodes UTF-16BE with BOM per PDF spec so Unicode/Greek/CJK/€ notes never lose characters.
  const annotDict = doc.context.obj({
    Type: PDFName.of("Annot"),
    Subtype: PDFName.of("Text"),
    Rect: rectPdf,
    Contents: PDFHexString.fromText(contents),
    T: PDFHexString.fromText(title),
    Name: PDFName.of("Comment"),
    C: colorRgb,
    F: 4, // Print flag
  });
  appendAnnotation(doc, page, annotDict);
}

function attachMarkupAnnotation(
  doc: PDFDocument,
  page: PDFPage,
  subtype: "Highlight" | "StrikeOut",
  rectPdf: [number, number, number, number],
  title: string,
  contents: string,
  colorRgb: [number, number, number],
): void {
  const [llx, lly, urx, ury] = rectPdf;
  // PDF spec QuadPoints order: [ulx, uly, urx, ury, llx, lly, lrx, lry]
  const quadPoints = [llx, ury, urx, ury, llx, lly, urx, lly];
  const annotDict = doc.context.obj({
    Type: PDFName.of("Annot"),
    Subtype: PDFName.of(subtype),
    Rect: rectPdf,
    QuadPoints: quadPoints,
    Contents: PDFHexString.fromText(contents),
    T: PDFHexString.fromText(title),
    C: colorRgb,
    F: 4,
  });
  appendAnnotation(doc, page, annotDict);
}

function wrapText(text: string, maxChars: number): string[] {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return [];
  const words = clean.split(" ");
  const lines: string[] = [];
  let cur = "";
  for (const w of words) {
    if (cur.length + w.length + (cur ? 1 : 0) <= maxChars) {
      cur = cur ? `${cur} ${w}` : w;
    } else {
      if (cur) lines.push(cur);
      cur = w.length > maxChars ? `${w.slice(0, maxChars - 1)}…` : w;
    }
  }
  if (cur) lines.push(cur);
  return lines;
}

/**
 * Generates a complete, Unicode-safe, printable Redline PDF deliverable from `pdfB` + `PdfRedlineReport`.
 * - Verifies `sha256(pdfB) === report.docBHash` before stamping.
 * - Embeds subsetted Unicode fonts (no WinAnsi loss on €, £, §, ≥, Müller, Zürich, —).
 * - Paginates the Executive Summary cover sheet across as many pages as needed (zero truncation).
 * - Emits standard `/Highlight`, `/StrikeOut`, and `/Text` annotations transformed for `/Rotate` & `/CropBox`.
 * - Appends a printable Deleted Content Appendix so deleted clauses are legible on paper.
 */
export async function exportRedlinePdf(
  pdfB: Uint8Array,
  report: PdfRedlineReport,
  options: RedlineExportOptions = {},
): Promise<Uint8Array> {
  if (!options.skipHashCheck && report.docBHash && report.formatB === "pdf") {
    const actualHash = sha256Hex(pdfB);
    if (actualHash !== report.docBHash) {
      throw new RedlineExportMismatchError(report.docBHash, actualHash);
    }
  }

  const includeCoverSheet = options.includeCoverSheet ?? true;
  const includeDeletionAppendix = options.includeDeletionAppendix ?? true;
  const changedPagesOnly = options.changedPagesOnly ?? false;
  const srcDoc = await PDFDocument.load(pdfB);
  const totalOriginalPages = srcDoc.getPageCount();

  // Collect all modified Document B pages AND any PARTIAL/UNREADABLE B pages requiring manual review (Astra #20).
  const changedPagesB = new Set<number>();
  const uncomparedPagesB = new Set<number>();
  for (const f of report.findings) {
    for (const box of f.boxesB) changedPagesB.add(box.page);
    if (f.anchorB) changedPagesB.add(f.anchorB.page);
  }
  for (const cov of report.coverage) {
    if (cov.side === "B" && (cov.status === "PARTIAL" || cov.status === "UNREADABLE")) {
      uncomparedPagesB.add(cov.page);
    }
  }

  // Astra #1: For changedPagesOnly, assemble into a brand-new PDFDocument copying ONLY retained pages
  // so omitted pages' raw PDF objects & text streams are 100% absent from the serialized binary!
  let doc: PDFDocument;
  const pageByOriginalNum = new Map<number, PDFPage>();
  if (changedPagesOnly) {
    doc = await PDFDocument.create();
    const retainedNums = [...new Set([...changedPagesB, ...uncomparedPagesB])]
      .filter((p) => p >= 1 && p <= totalOriginalPages)
      .sort((a, b) => a - b);
    if (retainedNums.length > 0) {
      const copied = await doc.copyPages(
        srcDoc,
        retainedNums.map((p) => p - 1),
      );
      copied.forEach((pg, idx) => {
        doc.addPage(pg);
        pageByOriginalNum.set(retainedNums[idx]!, pg);
      });
    }
  } else {
    doc = srcDoc;
    doc.getPages().forEach((pg, idx) => {
      pageByOriginalNum.set(idx + 1, pg);
    });
  }

  let bodyFont: PDFFont;
  let boldFont: PDFFont;
  let monoFont: PDFFont;
  let hasUnicodeFont = false;

  const nodeFonts =
    options.unicodeFontBytes ? {} : await tryLoadNodeUnicodeFonts();
  const regBytes = options.unicodeFontBytes ?? nodeFonts.regular;
  const boldBytes = options.unicodeBoldFontBytes ?? nodeFonts.bold ?? regBytes;

  if (regBytes && boldBytes) {
    doc.registerFontkit(fontkit);
    bodyFont = await doc.embedFont(regBytes, { subset: true });
    boldFont = await doc.embedFont(boldBytes, { subset: true });
    monoFont = bodyFont;
    hasUnicodeFont = true;
  } else {
    boldFont = await doc.embedFont(StandardFonts.HelveticaBold);
    bodyFont = await doc.embedFont(StandardFonts.Helvetica);
    monoFont = await doc.embedFont(StandardFonts.Courier);
  }

  // 1. Stamp semantic highlights, standard PDF markup annotations, and deletion seam markers.
  for (const f of report.findings) {
    const [r, g, b] = findingRgb(f);
    const review = options.reviewState?.[f.id];
    const noteBodyParts = [f.title];
    if (f.beforeText) noteBodyParts.push(`Before: ${f.beforeText}`);
    if (f.afterText) noteBodyParts.push(`After: ${f.afterText}`);
    if (f.contextLabel) noteBodyParts.push(`Context: ${f.contextLabel}`);
    if (f.ruleId) noteBodyParts.push(`Rule: ${f.ruleId} — ${f.ruleRationale}`);
    if (f.renumberedItems?.length) {
      noteBodyParts.push(`Renumbered: ${f.renumberedItems.join(", ")}`);
    }
    if (review) {
      noteBodyParts.push(
        `Review: [${review.status.toUpperCase()}]${review.note ? ` ${review.note}` : ""}`,
      );
    }
    const noteBody = noteBodyParts.join("\n");

    if (f.boxesB.length > 0) {
      f.boxesB.forEach((box, idx) => {
        const page = pageByOriginalNum.get(box.page);
        if (!page) return;
        const pdfRect = viewportRectToPdfRect(page, box.rect);
        const [llx, lly, urx, ury] = pdfRect;
        const w = Math.max(4, urx - llx);
        const h = Math.max(8, ury - lly);

        page.drawRectangle({
          x: llx,
          y: lly,
          width: w,
          height: h,
          color: rgb(r, g, b),
          opacity: 0.2,
          borderColor: rgb(r, g, b),
          borderWidth: 0.8,
          borderOpacity: 0.78,
        });

        attachMarkupAnnotation(
          doc,
          page,
          "Highlight",
          [llx, lly, llx + w, lly + h],
          `soupdiff ${f.id} [${f.severity}]`,
          noteBody,
          [r, g, b],
        );

        if (idx === 0) {
          const { height } = page.getSize();
          const tagText = `#${f.displayIndex} ${f.id.slice(0, 8)}`;
          const tagW = Math.max(44, tagText.length * 4.3 + 6);
          const tagY = Math.min(height - 14, lly + h + 2);
          page.drawRectangle({
            x: llx,
            y: tagY,
            width: tagW,
            height: 11,
            color: rgb(0.06, 0.06, 0.06),
          });
          page.drawText(encodePdfText(tagText, hasUnicodeFont), {
            x: llx + 3,
            y: tagY + 2.5,
            size: 6.8,
            font: monoFont,
            color: rgb(0.97, 0.96, 0.95),
          });

          attachStickyNoteAnnotation(
            doc,
            page,
            [llx, lly, llx + 16, lly + 16],
            `soupdiff ${f.id} [${f.severity}]`,
            noteBody,
            [r, g, b],
          );
        }
      });
    } else if (f.anchorB) {
      const page = pageByOriginalNum.get(f.anchorB.page);
      if (page) {
        const seamRect = viewportRectToPdfRect(page, [
          f.anchorB.x0,
          Math.max(0, f.anchorB.y - 4),
          f.anchorB.x1,
          f.anchorB.y + 4,
        ]);
        const [llx, lly, urx, ury] = seamRect;
        const midY = (lly + ury) / 2;

        page.drawLine({
          start: { x: llx, y: midY },
          end: { x: urx, y: midY },
          thickness: 1.4,
          color: rgb(0.86, 0.15, 0.15),
          dashArray: [4, 3],
        });
        const badgeText = `- #${f.displayIndex} removed (see Deletion Appendix)`;
        const badgeW = Math.min(260, badgeText.length * 4.3 + 8);
        page.drawRectangle({
          x: llx,
          y: midY + 2,
          width: badgeW,
          height: 11,
          color: rgb(0.86, 0.15, 0.15),
        });
        page.drawText(encodePdfText(badgeText, hasUnicodeFont), {
          x: llx + 4,
          y: midY + 4.5,
          size: 6.8,
          font: monoFont,
          color: rgb(1, 1, 1),
        });

        attachMarkupAnnotation(
          doc,
          page,
          "StrikeOut",
          [llx, midY - 3, urx, midY + 3],
          `soupdiff ${f.id} [REMOVED]`,
          noteBody,
          [0.86, 0.15, 0.15],
        );
        attachStickyNoteAnnotation(
          doc,
          page,
          [llx, midY, llx + 16, midY + 16],
          `soupdiff ${f.id} [REMOVED]`,
          noteBody,
          [0.86, 0.15, 0.15],
        );
      }
    }
  }

  // 1b. Stamp original page numbers (and manual-review warning on PARTIAL/UNREADABLE pages)
  // onto retained pages when changedPagesOnly is active.
  const keptBodyPagesCount = pageByOriginalNum.size;
  if (changedPagesOnly) {
    for (const [origNum, keptPage] of pageByOriginalNum.entries()) {
      const needsReview = uncomparedPagesB.has(origNum);
      const crop = keptPage.getCropBox();
      const stamp = needsReview
        ? `Orig. Page ${origNum} of ${totalOriginalPages} · UNCOMPARED — REVIEW`
        : `Orig. Page ${origNum} of ${totalOriginalPages}`;
      const stampW = stamp.length * 4.4 + 10;
      const x = Math.max(crop.x + 8, crop.x + crop.width - stampW - 14);
      const y = Math.max(crop.y + 8, crop.y + crop.height - 20);
      keptPage.drawRectangle({
        x,
        y,
        width: stampW,
        height: 13,
        color: needsReview ? rgb(0.7, 0.36, 0.02) : rgb(0.06, 0.06, 0.06),
        opacity: 0.9,
      });
      keptPage.drawText(encodePdfText(stamp, hasUnicodeFont), {
        x: x + 5,
        y: y + 3.5,
        size: 7.2,
        font: monoFont,
        color: rgb(0.97, 0.96, 0.95),
      });
    }
  }

  // 2. Append printable Deleted Content Appendix (Astra #20: include ALL DELETE operations including
  // inline deletions, and paginate line-by-line so long deleted clauses never draw off-page!).
  const deletions = report.findings.filter(
    (f) => (f.operation === "DELETE" || f.boxesB.length === 0) && (f.beforeText || f.title),
  );
  if (includeDeletionAppendix && deletions.length > 0) {
    const marginX = 48;
    let appPage = doc.addPage([595.28, 841.89]);
    let y = 730;
    let appPageNum = 1;

    const drawAppendixHeader = (page: PDFPage, num: number) => {
      page.drawRectangle({
        x: marginX,
        y: 790 - 42,
        width: 595.28 - marginX * 2,
        height: 42,
        color: rgb(0.55, 0.1, 0.1),
      });
      page.drawText(
        encodePdfText(`DELETED CONTENT APPENDIX  (Page ${num})`, hasUnicodeFont),
        { x: marginX + 14, y: 790 - 20, size: 11.5, font: boldFont, color: rgb(1, 1, 1) },
      );
      page.drawText(
        encodePdfText(
          `${deletions.length} removed item(s) present in Document A (${options.fileNameA ?? "v1.pdf"}) but absent from Document B`,
          hasUnicodeFont,
        ),
        { x: marginX + 14, y: 790 - 34, size: 8, font: bodyFont, color: rgb(0.95, 0.88, 0.88) },
      );
    };

    const nextAppendixPage = () => {
      appPage = doc.addPage([595.28, 841.89]);
      appPageNum += 1;
      drawAppendixHeader(appPage, appPageNum);
      y = 730;
    };

    drawAppendixHeader(appPage, appPageNum);

    for (const del of deletions) {
      const textLines = wrapText(del.beforeText ?? del.title, 86);
      if (y - 32 < 54) nextAppendixPage();

      const pA = del.boxesA[0]?.page;
      const pB = del.anchorB?.page ?? del.boxesB[0]?.page;
      const locLine = `#${del.displayIndex}  ${del.id}  [${del.severity}]  ${del.location}  |  Removed from v1 p.${pA ?? "?"}${pB ? ` (v2 p.${pB})` : ""}`;
      appPage.drawText(encodePdfText(locLine, hasUnicodeFont), {
        x: marginX,
        y,
        size: 8.5,
        font: boldFont,
        color: rgb(0.7, 0.12, 0.12),
      });
      y -= 13;

      for (const line of textLines) {
        if (y < 54) nextAppendixPage();
        appPage.drawText(encodePdfText(line, hasUnicodeFont), {
          x: marginX + 8,
          y,
          size: 8.5,
          font: bodyFont,
          color: rgb(0.15, 0.15, 0.15),
        });
        y -= 12;
      }
      y -= 10;
    }
  }

  // 3. Prepend auto-paginated Executive Redline Cover Sheet(s) — ZERO truncation even at 100+ findings.
  if (includeCoverSheet) {
    const marginX = 48;
    const rowsPerFirstPage = report.status === "PARTIAL" ? 30 : 34;
    const rowsPerContinuationPage = 40;
    const chunks: RedlineFinding[][] = [];

    if (report.findings.length === 0) {
      chunks.push([]);
    } else {
      chunks.push(report.findings.slice(0, rowsPerFirstPage));
      let cursor = rowsPerFirstPage;
      while (cursor < report.findings.length) {
        chunks.push(report.findings.slice(cursor, cursor + rowsPerContinuationPage));
        cursor += rowsPerContinuationPage;
      }
    }

    const totalCoverPages = chunks.length;

    chunks.forEach((chunk, pageIdx) => {
      const cover = doc.insertPage(pageIdx, [595.28, 841.89]);
      let y = 790;

      cover.drawRectangle({
        x: marginX,
        y: y - 54,
        width: 595.28 - marginX * 2,
        height: 54,
        color: rgb(0.06, 0.06, 0.06),
      });
      cover.drawText(
        encodePdfText(
          totalCoverPages > 1
            ? `soupdiff  |  REDLINE AUDIT SUMMARY  (${pageIdx + 1}/${totalCoverPages})`
            : "soupdiff  |  REDLINE AUDIT SUMMARY",
          hasUnicodeFont,
        ),
        {
          x: marginX + 14,
          y: y - 24,
          size: 12.5,
          font: boldFont,
          color: rgb(0.97, 0.96, 0.95),
        },
      );
      cover.drawText(
        encodePdfText(
          `Local zero-upload comparison  |  ${options.fileNameA ?? "v1.pdf"} (${report.summary.pagesA}p) → ${options.fileNameB ?? "v2.pdf"} (${report.summary.pagesB}p)${changedPagesOnly ? `  |  Changed Pages Only (${keptBodyPagesCount}/${totalOriginalPages}p)` : ""}  |  v${report.engine.version}`,
          hasUnicodeFont,
        ),
        {
          x: marginX + 14,
          y: y - 41,
          size: 8.2,
          font: monoFont,
          color: rgb(0.76, 0.76, 0.74),
        },
      );
      y -= 72;

      if (pageIdx === 0) {
        if (report.status === "PARTIAL") {
          cover.drawRectangle({
            x: marginX,
            y: y - 26,
            width: 595.28 - marginX * 2,
            height: 26,
            color: rgb(0.96, 0.9, 0.75),
            borderColor: rgb(0.85, 0.47, 0.02),
            borderWidth: 1,
          });
          const issueNote = report.readabilityIssues.map((i) => i.message).join(" | ").slice(0, 105);
          cover.drawText(
            encodePdfText(`PARTIAL COVERAGE WARNING: ${issueNote}`, hasUnicodeFont),
            {
              x: marginX + 8,
              y: y - 16,
              size: 7.8,
              font: boldFont,
              color: rgb(0.55, 0.28, 0.0),
            },
          );
          y -= 38;
        }

        const s = report.summary;
        cover.drawText(
          encodePdfText(
            `Findings: ${report.findings.length} total  |  ${s.highRiskChanges} HIGH  |  ${s.tableChanges} table  |  ${s.movedClauses} moved  |  ${s.renumberedClauses} renumbered  |  ${s.ignoredPaginationNoiseItems} margins suppressed`,
            hasUnicodeFont,
          ),
          {
            x: marginX,
            y,
            size: 8.5,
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
        y -= 18;
      }

      // Column headers
      cover.drawText("ID", { x: marginX, y, size: 8, font: boldFont });
      cover.drawText("SEV", { x: marginX + 74, y, size: 8, font: boldFont });
      cover.drawText("LOCATION", { x: marginX + 114, y, size: 8, font: boldFont });
      cover.drawText("PAGE", { x: marginX + 188, y, size: 8, font: boldFont });
      cover.drawText("SUMMARY", { x: marginX + 232, y, size: 8, font: boldFont });
      y -= 9;
      cover.drawLine({
        start: { x: marginX, y },
        end: { x: 595.28 - marginX, y },
        thickness: 0.5,
        color: rgb(0.82, 0.82, 0.8),
      });
      y -= 15;

      for (const f of chunk) {
        const [r, g, b] = findingRgb(f);
        const pA = f.boxesA[0]?.page;
        const pB = f.boxesB[0]?.page ?? f.anchorB?.page;
        const pageLabel = pA && pB && pA !== pB ? `${pA}→${pB}` : `p.${pB ?? pA ?? 1}`;
        const reviewTag = options.reviewState?.[f.id]
          ? `[${options.reviewState[f.id]!.status.toUpperCase()}] `
          : "";

        cover.drawText(encodePdfText(f.id, hasUnicodeFont), {
          x: marginX,
          y,
          size: 7.4,
          font: monoFont,
        });
        cover.drawText(encodePdfText(f.severity, hasUnicodeFont), {
          x: marginX + 74,
          y,
          size: 7.6,
          font: boldFont,
          color: rgb(r, g, b),
        });
        cover.drawText(encodePdfText(f.location, hasUnicodeFont), {
          x: marginX + 114,
          y,
          size: 7.2,
          font: monoFont,
          color: rgb(0.28, 0.28, 0.28),
        });
        cover.drawText(encodePdfText(pageLabel, hasUnicodeFont), {
          x: marginX + 188,
          y,
          size: 7.6,
          font: monoFont,
        });
        cover.drawText(encodePdfText(`${reviewTag}${f.title}`.slice(0, 58), hasUnicodeFont), {
          x: marginX + 232,
          y,
          size: 8,
          font: bodyFont,
          color: rgb(0.1, 0.1, 0.1),
        });
        y -= 16;
      }

      cover.drawText(
        encodePdfText(
          "Generated 100% locally by soupdiff (Apache-2.0) — unsigned review copy. Highlighted annotations carry full before/after diffs.",
          hasUnicodeFont,
        ),
        {
          x: marginX,
          y: 30,
          size: 7.2,
          font: monoFont,
          color: rgb(0.45, 0.45, 0.45),
        },
      );
    });
  }

  return doc.save();
}
