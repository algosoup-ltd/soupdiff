import { PDFDocument, PDFPage, StandardFonts, rgb, type PDFFont } from "pdf-lib";
import { deflateSync } from "node:zlib";

export interface WhitepaperGroundTruthEdit {
  id: string;
  label: string;
  highRisk: boolean;
  kind: "numeric" | "modal" | "text_edit" | "insert" | "delete" | "move" | "table_row" | "renumber" | "visual";
  /** Tokens/patterns expected in a valid finding or rival hunk (case-insensitive regex strings). */
  mustMatchSoupdiff: string[];
  soupdiffCategories: string[];
  /** Tool-agnostic regex strings (applied to rival left/right/context) so rivals get 100% fair Recall credit. */
  mustMatchRival: string[];
  /** Optional: only match rival right-side (for insertions/moved targets) or left-side (for deletions). */
  rivalSide?: "right" | "left" | "any";
}

export interface WhitepaperArchetypeSpec {
  id: string;
  name: string;
  category: "Legal & Reflow" | "Financial & Tables" | "Technical & Typography" | "Wild 3rd-Party PDFs" | "Scale & Safety";
  producer: "pdf-lib" | "chrome-headless" | "libreoffice" | "pymupdf-story";
  fileA: string;
  fileB: string;
  expectUnreadable?: boolean;
  isIdentity?: boolean;
  pagesA: number;
  pagesB: number;
  editedPagesV2: number[];
  expectedEdits: WhitepaperGroundTruthEdit[];
}

export interface PdfLayoutCtx {
  doc: PDFDocument;
  regular: PDFFont;
  bold: PDFFont;
  mono: PDFFont;
  pages: PDFPage[];
  page: PDFPage;
  y: number;
  width: number;
  height: number;
  marginX: number;
  headerText?: string;
  footerPrefix?: string;
}

export async function createLayoutCtx(opts: {
  headerText?: string;
  footerPrefix?: string;
  marginX?: number;
}): Promise<PdfLayoutCtx> {
  const doc = await PDFDocument.create();
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const mono = await doc.embedFont(StandardFonts.Courier);
  const page = doc.addPage([595, 842]);
  return {
    doc,
    regular,
    bold,
    mono,
    pages: [page],
    page,
    y: 782,
    width: 595,
    height: 842,
    marginX: opts.marginX ?? 54,
    headerText: opts.headerText,
    footerPrefix: opts.footerPrefix,
  };
}

export function addNewPage(ctx: PdfLayoutCtx): PDFPage {
  const page = ctx.doc.addPage([ctx.width, ctx.height]);
  ctx.pages.push(page);
  ctx.page = page;
  ctx.y = 782;
  return page;
}

export function ensureSpace(ctx: PdfLayoutCtx, neededPt: number): void {
  if (ctx.y - neededPt < 66) {
    addNewPage(ctx);
  }
}

export function wrapWords(text: string, font: PDFFont, size: number, maxWidth: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let cur = "";
  for (const w of words) {
    const cand = cur ? `${cur} ${w}` : w;
    if (font.widthOfTextAtSize(cand, size) > maxWidth && cur) {
      lines.push(cur);
      cur = w;
    } else {
      cur = cand;
    }
  }
  if (cur) lines.push(cur);
  return lines;
}

export function drawHeading(ctx: PdfLayoutCtx, text: string, size = 12, gapAfter = 10): void {
  ensureSpace(ctx, size + gapAfter + 12);
  ctx.page.drawText(text, {
    x: ctx.marginX,
    y: ctx.y,
    size,
    font: ctx.bold,
    color: rgb(0.06, 0.06, 0.06),
  });
  ctx.y -= size + gapAfter;
}

export function drawParagraph(ctx: PdfLayoutCtx, text: string, opts?: { size?: number; bold?: boolean; gapAfter?: number }): void {
  const size = opts?.size ?? 9.8;
  const font = opts?.bold ? ctx.bold : ctx.regular;
  const lineH = size * 1.42;
  const maxWidth = ctx.width - ctx.marginX * 2;
  const lines = wrapWords(text, font, size, maxWidth);
  for (const line of lines) {
    ensureSpace(ctx, lineH + 4);
    ctx.page.drawText(line, {
      x: ctx.marginX,
      y: ctx.y,
      size,
      font,
      color: rgb(0.11, 0.11, 0.11),
    });
    ctx.y -= lineH;
  }
  ctx.y -= opts?.gapAfter ?? 9;
}

export function drawBorderedTable(
  ctx: PdfLayoutCtx,
  headers: string[],
  rows: string[][],
  colWidths: number[],
  opts?: { repeatHeaderOnBreak?: boolean; rowHeight?: number },
): void {
  const rowH = opts?.rowHeight ?? 21;
  const totalW = colWidths.reduce((s, w) => s + w, 0);
  const x0 = ctx.marginX;

  const drawRow = (cells: string[], isHeader: boolean) => {
    const topY = ctx.y + 4;
    const botY = topY - rowH;
    if (isHeader) {
      ctx.page.drawRectangle({ x: x0, y: botY, width: totalW, height: rowH, color: rgb(0.94, 0.94, 0.92) });
    }
    ctx.page.drawLine({ start: { x: x0, y: topY }, end: { x: x0 + totalW, y: topY }, thickness: 0.6, color: rgb(0.55, 0.55, 0.55) });
    ctx.page.drawLine({ start: { x: x0, y: botY }, end: { x: x0 + totalW, y: botY }, thickness: 0.6, color: rgb(0.55, 0.55, 0.55) });
    let cx = x0;
    for (let c = 0; c <= colWidths.length; c++) {
      ctx.page.drawLine({ start: { x: cx, y: topY }, end: { x: cx, y: botY }, thickness: 0.6, color: rgb(0.55, 0.55, 0.55) });
      if (c < colWidths.length) {
        const val = cells[c] ?? "";
        ctx.page.drawText(val, {
          x: cx + 5,
          y: botY + 6.5,
          size: isHeader ? 8.6 : 8.5,
          font: isHeader ? ctx.bold : ctx.regular,
          color: rgb(0.08, 0.08, 0.08),
        });
        cx += colWidths[c]!;
      }
    }
    ctx.y -= rowH;
  };

  ensureSpace(ctx, rowH * 3);
  drawRow(headers, true);
  for (const row of rows) {
    if (ctx.y - rowH < 70) {
      addNewPage(ctx);
      if (opts?.repeatHeaderOnBreak) {
        drawRow(headers, true);
      }
    }
    drawRow(row, false);
  }
  ctx.y -= 10;
}

export function drawBorderlessTable(
  ctx: PdfLayoutCtx,
  headers: string[],
  rows: string[][],
  colPositions: number[],
): void {
  const rowH = 18;
  ensureSpace(ctx, rowH * (rows.length + 2));
  headers.forEach((h, i) => {
    ctx.page.drawText(h, {
      x: colPositions[i]!,
      y: ctx.y,
      size: 8.8,
      font: ctx.bold,
      color: rgb(0.08, 0.08, 0.08),
    });
  });
  ctx.y -= rowH;
  for (const row of rows) {
    ensureSpace(ctx, rowH);
    row.forEach((cell, i) => {
      ctx.page.drawText(cell, {
        x: colPositions[i]!,
        y: ctx.y,
        size: 8.7,
        font: i === 0 ? ctx.regular : ctx.mono,
        color: rgb(0.12, 0.12, 0.12),
      });
    });
    ctx.y -= rowH;
  }
  ctx.y -= 12;
}

export async function finalizeDoc(ctx: PdfLayoutCtx): Promise<{ bytes: Uint8Array; pages: number }> {
  const total = ctx.pages.length;
  ctx.pages.forEach((p, idx) => {
    if (ctx.headerText) {
      p.drawText(ctx.headerText, {
        x: ctx.marginX,
        y: 816,
        size: 7.5,
        font: ctx.mono,
        color: rgb(0.45, 0.45, 0.45),
      });
    }
    if (ctx.footerPrefix) {
      p.drawText(`${ctx.footerPrefix} · Page ${idx + 1} of ${total}`, {
        x: ctx.marginX,
        y: 34,
        size: 7.5,
        font: ctx.mono,
        color: rgb(0.45, 0.45, 0.45),
      });
    }
  });
  return { bytes: await ctx.doc.save(), pages: total };
}

/** Minimal zero-dependency deterministic RGB PNG encoder for visual SSIM & scanned-PDF fixtures. */
export function makePng(width: number, height: number, pixelFn: (x: number, y: number) => [number, number, number]): Uint8Array {
  const raw = Buffer.alloc(height * (1 + width * 3));
  for (let y = 0; y < height; y++) {
    const rowOff = y * (1 + width * 3);
    raw[rowOff] = 0;
    for (let x = 0; x < width; x++) {
      const [r, g, b] = pixelFn(x, y);
      const off = rowOff + 1 + x * 3;
      raw[off] = r;
      raw[off + 1] = g;
      raw[off + 2] = b;
    }
  }
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[n] = c >>> 0;
  }
  const crc32 = (buf: Uint8Array): number => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Uint8Array): Buffer => {
    const t = Buffer.from(type, "ascii");
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const body = Buffer.concat([t, data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body), 0);
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return new Uint8Array(
    Buffer.concat([sig, chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]),
  );
}
