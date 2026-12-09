import * as pdfjsLib from "pdfjs-dist/legacy/build/pdf.mjs";
import {
  compareDocuments,
  type OcrPageAdapter,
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
  /** Selective ("auto", default — only OCRs low-text pages) or full ("force"). */
  mode?: "auto" | "force";
  /** Optional passwords for encrypted PDFs. */
  passwords?: { a?: string; b?: string };
  /** Cooperative cancellation signal; terminates Tesseract worker immediately on abort. */
  signal?: AbortSignal;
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
): {
  runs: TextRun[];
  meanConfidence: number;
  lowConfidenceWordCount: number;
  droppedWordCount: number;
} {
  if (!blocks) {
    return { runs: [], meanConfidence: 0, lowConfidenceWordCount: 0, droppedWordCount: 0 };
  }
  const runs: TextRun[] = [];
  let confSum = 0;
  let lowConfidenceWordCount = 0;
  let droppedWordCount = 0;

  for (const block of blocks) {
    for (const para of block.paragraphs ?? []) {
      for (const line of para.lines ?? []) {
        for (const word of line.words ?? []) {
          const text = word.text.trim();
          if (!text) continue;
          if (word.confidence < 30) {
            droppedWordCount += 1;
            continue;
          }
          if (word.confidence < 50) {
            lowConfidenceWordCount += 1;
          }
          confSum += word.confidence;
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
  const meanConfidence = runs.length > 0 ? confSum / runs.length : 0;
  return { runs, meanConfidence, lowConfidenceWordCount, droppedWordCount };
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
 * Creates a selective per-page browser WASM OCR adapter (`OcrPageAdapter`) that lazily loads
 * `tesseract.js` ONLY when scanned pages require OCR and terminates cleanly on `AbortSignal`.
 */
export function createBrowserTesseractOcrAdapter(
  options: Pick<LocalBrowserOcrOptions, "assetBaseUrl" | "renderScale" | "onProgress"> = {},
): OcrPageAdapter {
  return {
    async ocrPages(pdfBytes, pageIndices, runOpts) {
      const result = new Map<number, PageGeometry>();
      if (pageIndices.length === 0 || runOpts.signal?.aborted) return result;

      ensurePdfWorker();
      const scale = options.renderScale ?? (runOpts.dpi ? runOpts.dpi / 72 : 2.0);
      const language = runOpts.lang ?? "eng";

      options.onProgress?.("Loading local Tesseract WASM engine…", 0.08);
      const tesseractMod = await import("tesseract.js");
      const createWorker =
        tesseractMod.createWorker ??
        (tesseractMod as unknown as { default?: typeof tesseractMod }).default?.createWorker;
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

      const [doc, worker] = await Promise.all([
        pdfjsLib.getDocument({ data: pdfBytes.slice() }).promise,
        createWorker(language, 1, workerOpts as Parameters<typeof createWorker>[2]),
      ]);

      const onAbort = () => {
        void worker.terminate();
      };
      runOpts.signal?.addEventListener("abort", onAbort, { once: true });

      try {
        for (let i = 0; i < pageIndices.length; i++) {
          if (runOpts.signal?.aborted) break;
          const pageIdx = pageIndices[i]!;
          const pageNum = pageIdx + 1;
          options.onProgress?.(
            `OCR page ${pageNum} (${i + 1}/${pageIndices.length}, 0 bytes uploaded)…`,
            0.15 + (i / Math.max(1, pageIndices.length)) * 0.75,
          );
          const { canvas, pdfWidth, pdfHeight } = await renderPdfPageToCanvas(doc, pageNum, scale);
          try {
            const recognized = await worker.recognize(canvas, {}, { blocks: true });
            const mapped = mapTesseractBlocksToRuns(
              recognized.data.blocks as unknown as TesseractBlockLike[] | null,
              scale,
            );
            result.set(pageIdx, {
              pageIndex: pageIdx,
              width: pdfWidth,
              height: pdfHeight,
              runs: mapped.runs,
              segments: [],
              imageRects: [],
              images: [],
              extractor: "tesseract-ocr",
              ocrMetadata: {
                meanConfidence: mapped.meanConfidence,
                lowConfidenceWordCount: mapped.lowConfidenceWordCount,
                droppedWordCount: mapped.droppedWordCount,
              },
            });
          } finally {
            canvas.width = 0;
            canvas.height = 0;
          }
          runOpts.onProgress?.(i + 1, pageIndices.length);
        }
      } finally {
        runOpts.signal?.removeEventListener("abort", onAbort);
        await Promise.allSettled([worker.terminate(), doc.destroy()]);
      }

      return result;
    },
  };
}

/**
 * Runs selective local browser WASM OCR (`mode: "auto"` by default — only OCRing low-text pages
 * while preserving native digital text, vector borders, and visual SSIM on digital pages).
 * Fail-closed: empty or sub-threshold OCR always surfaces PARTIAL/UNREADABLE instead of OK.
 */
export async function runLocalBrowserOcr(
  pdfA: Uint8Array,
  pdfB: Uint8Array,
  options: LocalBrowserOcrOptions = {},
): Promise<PdfRedlineReport> {
  const adapter = createBrowserTesseractOcrAdapter({
    assetBaseUrl: options.assetBaseUrl,
    renderScale: options.renderScale,
    onProgress: options.onProgress,
  });

  const report = await compareDocuments(pdfA, pdfB, {
    ocrMode: options.mode ?? "auto",
    ocrLang: options.language ?? "eng",
    ocrDpi: Math.round((options.renderScale ?? 2.0) * 72),
    ocrAdapter: adapter,
    passwords: options.passwords,
    signal: options.signal,
    onProgress: (stage, pct) => {
      if (stage === "aligning_blocks" || stage === "diffing_tokens") {
        options.onProgress?.("Aligning OCR clauses & escalating risk…", 0.92);
      } else if (stage === "done") {
        options.onProgress?.("Local OCR complete", 1);
      } else if (stage === "extracting") {
        options.onProgress?.("Inspecting digital text layers…", Math.min(0.15, pct));
      }
    },
  });

  return report;
}
