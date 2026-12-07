import * as pdfjsLib from "pdfjs-dist/legacy/build/pdf.mjs";
import {
  compareDocumentGeometries,
  type DocumentGeometry,
  type PageGeometry,
  type PdfRedlineReport,
  type TextRun,
} from "@algosoup/soupdiff";

export interface LocalBrowserOcrOptions {
  /**
   * Optional self-hosted base URL serving `worker.min.js`, `tesseract-core*.wasm*`,
   * and `eng.traineddata.gz` so OCR makes zero outbound network requests.
   */
  assetBaseUrl?: string;
  /** OCR language code (default `"eng"`). */
  language?: string;
  /** Rasterisation scale relative to 72pt PDF units (default `2.0` ≈ 144 DPI). */
  renderScale?: number;
  /** Live progress callback for UI feedback. */
  onProgress?: (stageLabel: string, progress: number) => void;
}

let workerConfigured = false;
function ensurePdfWorker(): void {
  if (workerConfigured) return;
  try {
    pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
      "pdfjs-dist/legacy/build/pdf.worker.min.mjs",
      import.meta.url,
    ).toString();
    workerConfigured = true;
  } catch {
    // Fallback to inline worker in non-bundler environments.
  }
}

interface TesseractWordLike {
  text: string;
  confidence: number;
  bbox: { x0: number; y0: number; x1: number; y1: number };
  symbols?: Array<{ bbox: { x0: number; x1: number } }>;
  font_name?: string;
}

interface TesseractBlockLike {
  paragraphs?: Array<{
    lines?: Array<{
      words?: TesseractWordLike[];
    }>;
  }>;
}

function buildCharOffsets(word: TesseractWordLike, scale: number): number[] {
  const len = word.text.length;
  const x0 = word.bbox.x0 / scale;
  const x1 = word.bbox.x1 / scale;
  if (word.symbols && word.symbols.length === len) {
    const offsets: number[] = [];
    for (let i = 0; i < len; i++) {
      offsets.push(word.symbols[i]!.bbox.x0 / scale);
    }
    offsets.push(word.symbols[len - 1]!.bbox.x1 / scale);
    return offsets;
  }
  const offsets: number[] = [];
  const step = len > 0 ? (x1 - x0) / len : 0;
  for (let i = 0; i <= len; i++) {
    offsets.push(x0 + step * i);
  }
  return offsets;
}

function mapTesseractBlocksToRuns(
  blocks: TesseractBlockLike[] | null | undefined,
  scale: number,
): TextRun[] {
  if (!blocks) return [];
  const runs: TextRun[] = [];
  for (const block of blocks) {
    for (const para of block.paragraphs ?? []) {
      for (const line of para.lines ?? []) {
        for (const word of line.words ?? []) {
          const text = word.text.trim();
          if (!text || word.confidence < 30) continue;
          const x0 = word.bbox.x0 / scale;
          const y0 = word.bbox.y0 / scale;
          const x1 = word.bbox.x1 / scale;
          const y1 = word.bbox.y1 / scale;
          const height = Math.max(4, y1 - y0);
          runs.push({
            text,
            rect: { x0, y0, x1, y1 },
            fontName: word.font_name || "ocr",
            fontSize: Math.round(height * 0.92 * 10) / 10,
            isBold: /bold/i.test(word.font_name ?? ""),
            charOffsets: buildCharOffsets({ ...word, text }, scale),
          });
        }
      }
    }
  }
  return runs;
}

async function renderPdfPageToCanvas(
  doc: pdfjsLib.PDFDocumentProxy,
  pageNum: number,
  scale: number,
): Promise<{ canvas: HTMLCanvasElement; pdfWidth: number; pdfHeight: number }> {
  const page = await doc.getPage(pageNum);
  const baseVp = page.getViewport({ scale: 1 });
  const renderVp = page.getViewport({ scale });
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.floor(renderVp.width));
  canvas.height = Math.max(1, Math.floor(renderVp.height));
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("Unable to acquire 2D canvas context for local browser OCR.");
  }
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, viewport: renderVp }).promise;
  page.cleanup();
  return { canvas, pdfWidth: baseVp.width, pdfHeight: baseVp.height };
}

/**
 * Lazily loads `tesseract.js` WASM strictly on demand (0 KB added to digital PDF diffs),
 * runs 100% client-side OCR across both scanned PDFs, converts word boxes directly into
 * `soupdiff` top-down PDF-point `DocumentGeometry`, and runs the full reflow & semantic pipeline.
 */
export async function runLocalBrowserOcr(
  pdfA: Uint8Array,
  pdfB: Uint8Array,
  options: LocalBrowserOcrOptions = {},
): Promise<PdfRedlineReport> {
  const startedAt = Date.now();
  const scale = options.renderScale ?? 2.0;
  const language = options.language ?? "eng";
  const reportProgress = options.onProgress;

  ensurePdfWorker();
  reportProgress?.("Loading local Tesseract WASM engine…", 0.06);

  // Dynamic import keeps digital PDF bundle 0 KB heavier until OCR is explicitly requested.
  const tesseractMod = await import("tesseract.js");
  const createWorker =
    tesseractMod.createWorker ?? (tesseractMod as unknown as { default?: typeof tesseractMod }).default?.createWorker;
  if (typeof createWorker !== "function") {
    throw new Error("tesseract.js createWorker export unavailable in browser bundle.");
  }

  const base = options.assetBaseUrl?.replace(/\/$/, "");
  const workerOpts: Record<string, unknown> = {};
  if (base) {
    workerOpts.workerPath = `${base}/worker.min.js`;
    workerOpts.corePath = base;
    workerOpts.langPath = base;
    workerOpts.gzip = true;
  }

  const [docA, docB, worker] = await Promise.all([
    pdfjsLib.getDocument({ data: pdfA.slice() }).promise,
    pdfjsLib.getDocument({ data: pdfB.slice() }).promise,
    createWorker(language, 1, workerOpts as Parameters<typeof createWorker>[2]),
  ]);

  try {
    const totalPages = docA.numPages + docB.numPages;
    let donePages = 0;

    const ocrDocument = async (
      doc: pdfjsLib.PDFDocumentProxy,
      sideLabel: "v1" | "v2",
    ): Promise<DocumentGeometry> => {
      const pages: PageGeometry[] = [];
      for (let p = 1; p <= doc.numPages; p++) {
        reportProgress?.(
          `OCR ${sideLabel} · page ${p} of ${doc.numPages} (0 bytes uploaded)…`,
          0.14 + (donePages / Math.max(1, totalPages)) * 0.76,
        );
        const { canvas, pdfWidth, pdfHeight } = await renderPdfPageToCanvas(doc, p, scale);
        const recognized = await worker.recognize(canvas, {}, { blocks: true });
        const runs = mapTesseractBlocksToRuns(
          recognized.data.blocks as unknown as TesseractBlockLike[] | null,
          scale,
        );
        pages.push({
          pageIndex: p - 1,
          width: pdfWidth,
          height: pdfHeight,
          runs,
          segments: [],
          imageRects: [],
          images: [],
        });
        donePages++;
      }
      return { pages, extractor: "tesseract-ocr" };
    };

    const geomA = await ocrDocument(docA, "v1");
    const geomB = await ocrDocument(docB, "v2");

    reportProgress?.("Aligning OCR clauses & escalating risk…", 0.94);
    const report = compareDocumentGeometries(geomA, geomB, {
      extractorName: "tesseract-ocr",
      skipReadabilityGuard: true,
      startedAt,
    });
    reportProgress?.("Local OCR complete", 1);
    return report;
  } finally {
    await Promise.allSettled([worker.terminate(), docA.destroy(), docB.destroy()]);
  }
}
