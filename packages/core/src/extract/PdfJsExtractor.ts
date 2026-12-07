import * as pdfjsLib from "pdfjs-dist/legacy/build/pdf.mjs";
import type {
  DocumentGeometry,
  PageGeometry,
  Rect,
  TextRun,
  VectorSegment,
} from "../types/index.js";
import { PdfExtractionError, type PdfExtractor } from "./PdfExtractor.js";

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

/**
 * Extracts glyphs, vector table segments, and image bounding rectangles via `pdfjs-dist`.
 * Runs identically in Node.js (CLI/MCP/tests) and inside a browser Web Worker.
 */
export class PdfJsExtractor implements PdfExtractor {
  readonly name = "pdfjs" as const;

  async extract(bytes: Uint8Array): Promise<DocumentGeometry> {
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
        useWorkerFetch: false,
        isEvalSupported: false,
        useSystemFonts: true,
        verbosity: pdfjsLib.VerbosityLevel.ERRORS,
      });
      pdfDoc = await loadingTask.promise;
    } catch (err) {
      throw classifyPdfError(err);
    }

    const pages: PageGeometry[] = [];
    const OPS = pdfjsLib.OPS;

    try {
      for (let p = 1; p <= pdfDoc.numPages; p++) {
        const page = await pdfDoc.getPage(p);
        const viewport = page.getViewport({ scale: 1.0 });
        const pageWidth = viewport.width;
        const pageHeight = viewport.height;

        const textContent = await page.getTextContent();
        const runs: TextRun[] = [];
        const styles = textContent.styles as Record<string, { fontFamily?: string }>;

        for (const raw of textContent.items) {
          if (!("str" in raw)) continue;
          const str = raw.str;
          if (!str || !str.trim()) continue;
          const tr = raw.transform as number[];
          const fontSize = Math.max(
            4,
            Math.hypot(tr[2] ?? 0, tr[3] ?? 0) || Math.abs(tr[0] ?? 10) || 10,
          );
          const x0 = tr[4] ?? 0;
          const baselineY = tr[5] ?? 0;
          const width =
            typeof raw.width === "number" && raw.width > 0
              ? raw.width
              : str.length * fontSize * 0.45;
          const y0 = Math.max(0, toTopLeftY(baselineY + fontSize * 0.88, pageHeight));
          const y1 = Math.min(pageHeight, toTopLeftY(baselineY - fontSize * 0.22, pageHeight));
          const fontName = raw.fontName ?? "";
          const fontFamily = styles?.[fontName]?.fontFamily ?? "";
          const isBold = /bold|black|heavy|semibold|demi/i.test(`${fontName} ${fontFamily}`);

          runs.push({
            text: str,
            rect: { x0, y0, x1: x0 + width, y1 },
            fontSize,
            fontName,
            isBold,
            charOffsets: buildCharOffsets(x0, width, str),
          });
        }

        // Extract vector line segments and image rects from operator list.
        const segments: VectorSegment[] = [];
        const imageRects: Rect[] = [];
        const opList = await page.getOperatorList();
        let ctm: Matrix = [1, 0, 0, 1, 0, 0];
        const stack: Matrix[] = [];
        let lineWidth = 1;

        const pushSegment = (ax: number, ay: number, bx: number, by: number) => {
          const [px0, py0Pdf] = applyPoint(ctm, ax, ay);
          const [px1, py1Pdf] = applyPoint(ctm, bx, by);
          const py0 = toTopLeftY(py0Pdf, pageHeight);
          const py1 = toTopLeftY(py1Pdf, pageHeight);
          // Keep mostly horizontal or vertical ruling lines >= 10pt long.
          const dx = Math.abs(px1 - px0);
          const dy = Math.abs(py1 - py0);
          if ((dy <= 2 && dx >= 10) || (dx <= 2 && dy >= 10)) {
            segments.push({
              x0: Math.min(px0, px1),
              y0: Math.min(py0, py1),
              x1: Math.max(px0, px1),
              y1: Math.max(py0, py1),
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
            const [x0, y0Pdf] = applyPoint(ctm, 0, 0);
            const [x1, y1Pdf] = applyPoint(ctm, 1, 1);
            const ty0 = toTopLeftY(Math.max(y0Pdf, y1Pdf), pageHeight);
            const ty1 = toTopLeftY(Math.min(y0Pdf, y1Pdf), pageHeight);
            imageRects.push({
              x0: Math.min(x0, x1),
              y0: ty0,
              x1: Math.max(x0, x1),
              y1: ty1,
            });
          }
        }

        pages.push({
          pageIndex: p - 1,
          width: pageWidth,
          height: pageHeight,
          runs,
          segments,
          imageRects,
        });
      }
    } finally {
      await pdfDoc.destroy();
    }

    return { pages, extractor: this.name };
  }
}
