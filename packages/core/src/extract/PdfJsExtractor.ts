import * as pdfjsLib from "pdfjs-dist/legacy/build/pdf.mjs";
import type {
  DocumentGeometry,
  ExtractedImageRegion,
  PageGeometry,
  Rect,
  TextRun,
  VectorSegment,
} from "../types/index.js";
import {
  PdfExtractionError,
  type PdfExtractOptions,
  type PdfExtractor,
} from "./PdfExtractor.js";

const LUMA_GRID_SIZE = 16;

function downsampleToLumaGrid(
  data: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
): number[] | undefined {
  if (width <= 0 || height <= 0 || data.length === 0) return undefined;
  const totalPixels = width * height;
  const channels = Math.round(data.length / totalPixels);
  if (channels < 1 || channels > 4) return undefined;

  const grid = new Array<number>(LUMA_GRID_SIZE * LUMA_GRID_SIZE);
  for (let gy = 0; gy < LUMA_GRID_SIZE; gy++) {
    const y0 = Math.floor((gy * height) / LUMA_GRID_SIZE);
    const y1 = Math.max(y0 + 1, Math.floor(((gy + 1) * height) / LUMA_GRID_SIZE));
    for (let gx = 0; gx < LUMA_GRID_SIZE; gx++) {
      const x0 = Math.floor((gx * width) / LUMA_GRID_SIZE);
      const x1 = Math.max(x0 + 1, Math.floor(((gx + 1) * width) / LUMA_GRID_SIZE));

      let sum = 0;
      let count = 0;
      for (let py = y0; py < y1; py++) {
        for (let px = x0; px < x1; px++) {
          const idx = (py * width + px) * channels;
          if (channels === 1) {
            sum += data[idx] ?? 0;
          } else {
            const r = data[idx] ?? 0;
            const g = data[idx + 1] ?? r;
            const b = data[idx + 2] ?? r;
            sum += 0.299 * r + 0.587 * g + 0.114 * b;
          }
          count++;
        }
      }
      grid[gy * LUMA_GRID_SIZE + gx] = count > 0 ? Math.round(sum / count) : 255;
    }
  }
  return grid;
}

function bitmapToLumaGrid(bitmap: ImageBitmap): number[] | undefined {
  try {
    let ctx: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D | null = null;
    if (typeof OffscreenCanvas !== "undefined") {
      const c = new OffscreenCanvas(LUMA_GRID_SIZE, LUMA_GRID_SIZE);
      ctx = c.getContext("2d");
    } else if (typeof document !== "undefined") {
      const c = document.createElement("canvas");
      c.width = LUMA_GRID_SIZE;
      c.height = LUMA_GRID_SIZE;
      ctx = c.getContext("2d");
    }
    if (!ctx) return undefined;
    ctx.drawImage(bitmap, 0, 0, LUMA_GRID_SIZE, LUMA_GRID_SIZE);
    const img = ctx.getImageData(0, 0, LUMA_GRID_SIZE, LUMA_GRID_SIZE);
    const grid = new Array<number>(LUMA_GRID_SIZE * LUMA_GRID_SIZE);
    for (let i = 0; i < grid.length; i++) {
      const idx = i * 4;
      grid[i] = Math.round(
        0.299 * img.data[idx]! + 0.587 * img.data[idx + 1]! + 0.114 * img.data[idx + 2]!,
      );
    }
    return grid;
  } catch {
    return undefined;
  }
}

async function resolvePageImageObject(
  page: {
    objs: { has: (k: string) => boolean; get: (k: string, cb?: (v: unknown) => void) => unknown };
    commonObjs: { has: (k: string) => boolean; get: (k: string, cb?: (v: unknown) => void) => unknown };
  },
  objId: string,
): Promise<{ width: number; height: number; lumaGrid?: number[] } | null> {
  const store = page.commonObjs.has(objId) ? page.commonObjs : page.objs;
  const raw = await new Promise<unknown>((resolve) => {
    const timer = setTimeout(() => resolve(null), 400);
    try {
      store.get(objId, (val) => {
        clearTimeout(timer);
        resolve(val);
      });
    } catch {
      clearTimeout(timer);
      resolve(null);
    }
  });

  if (!raw || typeof raw !== "object") return null;
  const obj = raw as {
    width?: number;
    height?: number;
    data?: Uint8Array | Uint8ClampedArray;
    bitmap?: ImageBitmap;
  };
  const width = obj.width ?? obj.bitmap?.width ?? 0;
  const height = obj.height ?? obj.bitmap?.height ?? 0;
  if (width <= 0 || height <= 0) return null;

  let lumaGrid: number[] | undefined;
  if (obj.data instanceof Uint8Array || obj.data instanceof Uint8ClampedArray) {
    lumaGrid = downsampleToLumaGrid(obj.data, width, height);
  } else if (obj.bitmap) {
    lumaGrid = bitmapToLumaGrid(obj.bitmap);
  }
  return { width, height, lumaGrid };
}

type Matrix = [number, number, number, number, number, number];

function multiplyMatrix(m1: Matrix, m2: Matrix): Matrix {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

function applyPoint(m: Matrix, x: number, y: number): [number, number] {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

function buildCharOffsets(x0: number, width: number, text: string): number[] {
  const len = text.length;
  const offsets = new Array<number>(len + 1);
  if (len === 0) {
    offsets[0] = x0;
    return offsets;
  }
  // Weight narrow/wide characters slightly better than flat average for tight highlight boxes.
  let totalWeight = 0;
  const weights = new Array<number>(len);
  for (let i = 0; i < len; i++) {
    const ch = text[i]!;
    let w = 1.0;
    if (ch === " " || ch === "i" || ch === "l" || ch === "I" || ch === "." || ch === "," || ch === ":") {
      w = 0.55;
    } else if (ch === "m" || ch === "w" || ch === "M" || ch === "W") {
      w = 1.4;
    }
    weights[i] = w;
    totalWeight += w;
  }
  let acc = 0;
  for (let i = 0; i < len; i++) {
    offsets[i] = x0 + (acc / totalWeight) * width;
    acc += weights[i]!;
  }
  offsets[len] = x0 + width;
  return offsets;
}

function toTopLeftY(pdfY: number, pageHeight: number): number {
  return pageHeight - pdfY;
}

function classifyPdfError(err: unknown): PdfExtractionError {
  const name = err instanceof Error ? err.name : "";
  const msg = err instanceof Error ? err.message : String(err);
  if (name === "PasswordException" || /password/i.test(msg)) {
    return new PdfExtractionError(
      "ENCRYPTED_UNREADABLE",
      "PDF is password-protected or encrypted and cannot be read without decryption.",
    );
  }
  return new PdfExtractionError(
    "CORRUPT_PDF",
    `Failed to parse PDF bytes (${msg || "invalid PDF structure"}).`,
  );
}

const PAGE_EXTRACT_CONCURRENCY = 6;

const LIGATURE_MAP: Record<string, string> = {
  "\uFB00": "ff",
  "\uFB01": "fi",
  "\uFB02": "fl",
  "\uFB03": "ffi",
  "\uFB04": "ffl",
  "\uFB05": "ft",
  "\uFB06": "st",
  "\u00A0": " ",
  "\u2009": " ",
  "\u202F": " ",
};

const LIGATURE_RE = /[\uFB00-\uFB06\u00A0\u2009\u202F]/g;

function normalizePdfRunText(raw: string): string {
  if (!LIGATURE_RE.test(raw)) return raw;
  LIGATURE_RE.lastIndex = 0;
  return raw.replace(LIGATURE_RE, (ch) => LIGATURE_MAP[ch] ?? ch);
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function clampRect(r: Rect, pageWidth: number, pageHeight: number): Rect {
  const x0 = clamp(Math.min(r.x0, r.x1), 0, pageWidth);
  const x1 = clamp(Math.max(r.x0, r.x1), x0, pageWidth);
  const y0 = clamp(Math.min(r.y0, r.y1), 0, pageHeight);
  const y1 = clamp(Math.max(r.y0, r.y1), y0, pageHeight);
  return { x0, y0, x1, y1 };
}

/**
 * Extracts glyphs, vector table segments, and image bounding rectangles via `pdfjs-dist`.
 * Runs identically in Node.js (CLI/MCP/tests) and inside a browser Web Worker.
 * Pages are extracted in bounded parallel batches, respecting /Rotate, /CropBox, AbortSignal,
 * and resource budgets while flagging skipped image luma extractions explicitly.
 */
export class PdfJsExtractor implements PdfExtractor {
  readonly name = "pdfjs" as const;

  async extract(bytes: Uint8Array, options: PdfExtractOptions = {}): Promise<DocumentGeometry> {
    if (options.signal?.aborted) {
      throw new PdfExtractionError("CANCELLED", "PDF extraction cancelled by caller.");
    }
    if (bytes.byteLength < 8) {
      throw new PdfExtractionError("CORRUPT_PDF", "Input is too short to be a valid PDF.");
    }

    // Clone buffer because pdfjs transfers/detaches ArrayBuffers in some worker paths.
    const data = new Uint8Array(bytes.byteLength);
    data.set(bytes);

    let pdfDoc: Awaited<ReturnType<typeof pdfjsLib.getDocument>["promise"]>;
    try {
      const loadingTask = pdfjsLib.getDocument({
        data,
        password: options.password,
        useWorkerFetch: false,
        isEvalSupported: false,
        useSystemFonts: true,
        verbosity: pdfjsLib.VerbosityLevel.ERRORS,
      });
      pdfDoc = await loadingTask.promise;
    } catch (err) {
      throw classifyPdfError(err);
    }

    const totalPages = pdfDoc.numPages;
    if (options.maxPages !== undefined && totalPages > options.maxPages) {
      await pdfDoc.destroy();
      throw new PdfExtractionError(
        "BUDGET_EXCEEDED",
        `PDF has ${totalPages} pages, exceeding maxPages budget of ${options.maxPages}.`,
      );
    }

    const pages = new Array<PageGeometry>(totalPages);
    const OPS = pdfjsLib.OPS;
    let completedPages = 0;

    const extractSinglePage = async (p: number): Promise<PageGeometry> => {
      if (options.signal?.aborted) {
        throw new PdfExtractionError("CANCELLED", "PDF extraction cancelled by caller.");
      }
      const page = await pdfDoc.getPage(p);
      try {
        const viewport = page.getViewport({ scale: 1.0 });
        const pageWidth = viewport.width;
        const pageHeight = viewport.height;
        const vpTransform = viewport.transform as Matrix;

        const [textContent, opList] = await Promise.all([
          page.getTextContent(),
          page.getOperatorList(),
        ]);

        const runs: TextRun[] = [];
        const styles = textContent.styles as Record<string, { fontFamily?: string }>;

        for (const raw of textContent.items) {
          if (!("str" in raw)) continue;
          const str = normalizePdfRunText(raw.str);
          if (!str || !str.trim()) continue;
          const tr = raw.transform as number[];
          // Map PDF text matrix through page viewport transform (handles /CropBox & /Rotate).
          const vt = multiplyMatrix(vpTransform, [
            tr[0] ?? 1,
            tr[1] ?? 0,
            tr[2] ?? 0,
            tr[3] ?? 1,
            tr[4] ?? 0,
            tr[5] ?? 0,
          ]);
          const fontSize = Math.max(
            4,
            Math.hypot(vt[2], vt[3]) || Math.hypot(vt[0], vt[1]) || 10,
          );
          const tx = vt[4];
          const ty = vt[5];
          const rawWidth =
            typeof raw.width === "number" && raw.width > 0
              ? raw.width
              : str.length * fontSize * 0.45;
          const rawHeight =
            typeof raw.height === "number" && raw.height > 0 ? raw.height : fontSize;

          // Detect whether rotated text runs mostly vertically vs horizontally in viewport space.
          const isVertical = Math.abs(vt[1]) > Math.abs(vt[0]) * 1.5;
          const rawRect: Rect = isVertical
            ? {
                x0: tx - rawHeight * 0.88,
                y0: Math.min(ty, ty + (vt[1] >= 0 ? rawWidth : -rawWidth)),
                x1: tx + rawHeight * 0.22,
                y1: Math.max(ty, ty + (vt[1] >= 0 ? rawWidth : -rawWidth)),
              }
            : {
                x0: tx,
                y0: ty - fontSize * 0.88,
                x1: tx + rawWidth,
                y1: ty + fontSize * 0.22,
              };
          const rect = clampRect(rawRect, pageWidth, pageHeight);
          const clampedW = Math.max(0.5, rect.x1 - rect.x0);
          const fontName = raw.fontName ?? "";
          const fontFamily = styles?.[fontName]?.fontFamily ?? "";
          const isBold = /bold|black|heavy|semibold|demi/i.test(`${fontName} ${fontFamily}`);

          runs.push({
            text: str,
            rect,
            fontSize,
            fontName,
            isBold,
            charOffsets: buildCharOffsets(rect.x0, clampedW, str),
          });
        }

        // Extract vector line segments and image rects + 16x16 luma grids from operator list.
        const segments: VectorSegment[] = [];
        const imageRects: Rect[] = [];
        const images: ExtractedImageRegion[] = [];
        let skippedVisualCount = 0;
        let ctm: Matrix = [1, 0, 0, 1, 0, 0];
        const stack: Matrix[] = [];
        let lineWidth = 1;

        const pdfPointToViewport = (px: number, py: number): [number, number] => {
          const [vx, vy] = viewport.convertToViewportPoint(px, py);
          return [vx ?? 0, vy ?? 0];
        };

        const pushSegment = (ax: number, ay: number, bx: number, by: number) => {
          const [px0Pdf, py0Pdf] = applyPoint(ctm, ax, ay);
          const [px1Pdf, py1Pdf] = applyPoint(ctm, bx, by);
          const [px0, py0] = pdfPointToViewport(px0Pdf, py0Pdf);
          const [px1, py1] = pdfPointToViewport(px1Pdf, py1Pdf);
          // Keep mostly horizontal or vertical ruling lines >= 10pt long.
          const dx = Math.abs(px1 - px0);
          const dy = Math.abs(py1 - py0);
          if ((dy <= 2 && dx >= 10) || (dx <= 2 && dy >= 10)) {
            segments.push({
              x0: clamp(Math.min(px0, px1), 0, pageWidth),
              y0: clamp(Math.min(py0, py1), 0, pageHeight),
              x1: clamp(Math.max(px0, px1), 0, pageWidth),
              y1: clamp(Math.max(py0, py1), 0, pageHeight),
              lineWidth,
            });
          }
        };

        for (let i = 0; i < opList.fnArray.length; i++) {
          const fn = opList.fnArray[i];
          const args = opList.argsArray[i];
          if (fn === OPS.save) {
            stack.push([...ctm]);
          } else if (fn === OPS.restore) {
            ctm = stack.pop() ?? [1, 0, 0, 1, 0, 0];
          } else if (fn === OPS.transform && Array.isArray(args) && args.length === 6) {
            ctm = multiplyMatrix(ctm, args as Matrix);
          } else if (fn === OPS.setLineWidth && Array.isArray(args)) {
            lineWidth = Number(args[0] ?? 1);
          } else if (fn === OPS.constructPath && Array.isArray(args)) {
            const subOps = args[0] as number[];
            const coords = args[1] as number[];
            let ci = 0;
            let curX = 0;
            let curY = 0;
            for (const sub of subOps) {
              if (sub === OPS.moveTo) {
                curX = coords[ci++] ?? 0;
                curY = coords[ci++] ?? 0;
              } else if (sub === OPS.lineTo) {
                const nx = coords[ci++] ?? 0;
                const ny = coords[ci++] ?? 0;
                pushSegment(curX, curY, nx, ny);
                curX = nx;
                curY = ny;
              } else if (sub === OPS.curveTo) {
                ci += 6;
              } else if (sub === OPS.curveTo2 || sub === OPS.curveTo3) {
                ci += 4;
              } else if (sub === OPS.rectangle) {
                const rx = coords[ci++] ?? 0;
                const ry = coords[ci++] ?? 0;
                const rw = coords[ci++] ?? 0;
                const rh = coords[ci++] ?? 0;
                if (Math.abs(rw) >= 12 && Math.abs(rh) >= 8) {
                  pushSegment(rx, ry, rx + rw, ry);
                  pushSegment(rx, ry + rh, rx + rw, ry + rh);
                  pushSegment(rx, ry, rx, ry + rh);
                  pushSegment(rx + rw, ry, rx + rw, ry + rh);
                }
              }
            }
          } else if (
            fn === OPS.paintImageXObject ||
            fn === OPS.paintInlineImageXObject ||
            fn === OPS.paintImageMaskXObject
          ) {
            const [p0x, p0y] = applyPoint(ctm, 0, 0);
            const [p1x, p1y] = applyPoint(ctm, 1, 1);
            const [vx0, vy0] = pdfPointToViewport(p0x, p0y);
            const [vx1, vy1] = pdfPointToViewport(p1x, p1y);
            const rect = clampRect(
              { x0: vx0, y0: vy0, x1: vx1, y1: vy1 },
              pageWidth,
              pageHeight,
            );
            imageRects.push(rect);

            let pixelWidth = Math.round(rect.x1 - rect.x0);
            let pixelHeight = Math.round(rect.y1 - rect.y0);
            let lumaGrid: number[] | undefined;
            let extractionSkipped = false;

            const rectW = rect.x1 - rect.x0;
            const rectH = rect.y1 - rect.y0;
            const isFullPageScanOrTiny =
              rectW < 24 ||
              rectH < 16 ||
              (rectW > pageWidth * 0.85 && rectH > pageHeight * 0.85);

            if (
              !isFullPageScanOrTiny &&
              fn === OPS.paintImageXObject &&
              Array.isArray(args) &&
              typeof args[0] === "string"
            ) {
              const imgObj = await resolvePageImageObject(
                page as unknown as Parameters<typeof resolvePageImageObject>[0],
                args[0],
              );
              if (imgObj) {
                pixelWidth = imgObj.width;
                pixelHeight = imgObj.height;
                lumaGrid = imgObj.lumaGrid;
              } else {
                extractionSkipped = true;
                skippedVisualCount += 1;
              }
            } else if (
              !isFullPageScanOrTiny &&
              fn === OPS.paintInlineImageXObject &&
              Array.isArray(args) &&
              args[0] &&
              typeof args[0] === "object"
            ) {
              const inline = args[0] as { width?: number; height?: number; data?: Uint8Array };
              if (inline.width && inline.height && inline.data) {
                pixelWidth = inline.width;
                pixelHeight = inline.height;
                lumaGrid = downsampleToLumaGrid(inline.data, inline.width, inline.height);
              } else {
                extractionSkipped = true;
                skippedVisualCount += 1;
              }
            }

            images.push({
              rect,
              pixelWidth,
              pixelHeight,
              lumaGrid,
              ...(extractionSkipped ? { extractionSkipped: true } : {}),
            });
          }
        }

        return {
          pageIndex: p - 1,
          width: pageWidth,
          height: pageHeight,
          runs,
          segments,
          imageRects,
          images,
          extractor: this.name,
          skippedVisualCount,
        };
      } finally {
        page.cleanup();
      }
    };

    try {
      for (let start = 1; start <= totalPages; start += PAGE_EXTRACT_CONCURRENCY) {
        if (options.signal?.aborted) {
          throw new PdfExtractionError("CANCELLED", "PDF extraction cancelled by caller.");
        }
        const batch: Promise<void>[] = [];
        const end = Math.min(totalPages, start + PAGE_EXTRACT_CONCURRENCY - 1);
        for (let p = start; p <= end; p++) {
          batch.push(
            extractSinglePage(p).then((geom) => {
              pages[p - 1] = geom;
              completedPages += 1;
              options.onPageProgress?.(completedPages, totalPages);
            }),
          );
        }
        await Promise.all(batch);
      }
    } finally {
      await pdfDoc.destroy();
    }

    return { pages, extractor: this.name };
  }
}
