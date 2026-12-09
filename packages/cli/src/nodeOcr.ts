import { execFile } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { OcrPageAdapter, PageGeometry, TextRun } from "@algosoup/soupdiff";

function execFileAsync(
  file: string,
  args: string[],
  options: { signal?: AbortSignal; maxBuffer?: number } = {},
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      file,
      args,
      {
        encoding: "utf8",
        maxBuffer: options.maxBuffer ?? 32 * 1024 * 1024,
        signal: options.signal,
      },
      (err, stdout, stderr) => {
        if (err) {
          reject(err);
          return;
        }
        resolve({ stdout: stdout ?? "", stderr: stderr ?? "" });
      },
    );
    child.on("error", reject);
  });
}

function readPngDimensions(png: Uint8Array): { width: number; height: number } {
  // Standard PNG IHDR chunk starts at byte 16 (width: uint32be, height: uint32be).
  if (png.byteLength < 24 || png[0] !== 0x89 || png[1] !== 0x50 || png[2] !== 0x4e || png[3] !== 0x47) {
    throw new Error("Rasteriser did not produce a valid PNG image.");
  }
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  return {
    width: view.getUint32(16, false),
    height: view.getUint32(20, false),
  };
}

/**
 * Parses `tesseract <img.png> stdout -l <lang> --dpi <dpi> tsv` into word-level `TextRun[]`
 * with exact PDF-point coordinates and fail-closed confidence accounting matching browser OCR.
 */
export function parseTesseractTsv(
  tsv: string,
  dpi: number,
): {
  runs: TextRun[];
  meanConfidence: number;
  lowConfidenceWordCount: number;
  droppedWordCount: number;
} {
  const scale = dpi / 72;
  const lines = tsv.split(/\r?\n/);
  const runs: TextRun[] = [];
  let confSum = 0;
  let lowConfidenceWordCount = 0;
  let droppedWordCount = 0;

  for (let i = 1; i < lines.length; i++) {
    const row = lines[i];
    if (!row) continue;
    const cols = row.split("\t");
    if (cols.length < 12) continue;
    const level = Number(cols[0]);
    if (level !== 5) continue; // Level 5 = word token
    const left = Number(cols[6]);
    const top = Number(cols[7]);
    const width = Number(cols[8]);
    const height = Number(cols[9]);
    const conf = Number(cols[10]);
    const text = cols.slice(11).join("\t").trim();
    if (!text || !Number.isFinite(left) || !Number.isFinite(top)) continue;

    if (!Number.isFinite(conf) || conf < 30) {
      droppedWordCount += 1;
      continue;
    }
    if (conf < 50) {
      lowConfidenceWordCount += 1;
    }
    confSum += conf;

    const x0 = left / scale;
    const y0 = top / scale;
    const x1 = (left + Math.max(1, width)) / scale;
    const y1 = (top + Math.max(1, height)) / scale;
    const charOffsets: number[] = [];
    const step = text.length > 0 ? (x1 - x0) / text.length : 0;
    for (let c = 0; c <= text.length; c++) {
      charOffsets.push(x0 + step * c);
    }

    runs.push({
      text,
      rect: { x0, y0, x1, y1 },
      fontName: "ocr",
      fontSize: Math.round(Math.max(4, y1 - y0) * 0.92 * 10) / 10,
      isBold: false,
      charOffsets,
    });
  }

  return {
    runs,
    meanConfidence: runs.length > 0 ? confSum / runs.length : 0,
    lowConfidenceWordCount,
    droppedWordCount,
  };
}

async function rasterisePageToPng(
  pdfPath: string,
  pageNum: number,
  dpi: number,
  workDir: string,
  signal?: AbortSignal,
): Promise<string> {
  const prefix = join(workDir, `page-${pageNum}`);
  try {
    // Astra #14: Use -cropbox so rasterised pixels match PDF.js & RedlinePdfExporter's visible CropBox.
    await execFileAsync(
      "pdftoppm",
      ["-png", "-cropbox", "-r", String(dpi), "-f", String(pageNum), "-l", String(pageNum), pdfPath, prefix],
      { signal },
    );
    const files = await readdir(workDir);
    const match = files
      .filter((f) => f.startsWith(`page-${pageNum}-`) && f.endsWith(".png"))
      .sort()[0];
    if (match) {
      return join(workDir, match);
    }
  } catch (err) {
    const code = (err as { code?: string }).code;
    if (code !== "ENOENT") {
      // Fall through to Ghostscript only if pdftoppm binary is absent; rethrow abort or corrupt errors.
      if (signal?.aborted) throw err;
    }
  }

  // Fallback to Ghostscript (`gs`) when Poppler `pdftoppm` is not installed.
  const gsOut = join(workDir, `gs-page-${pageNum}.png`);
  try {
    await execFileAsync(
      "gs",
      [
        "-q",
        "-dNOPAUSE",
        "-dBATCH",
        "-dUseCropBox",
        "-sDEVICE=png16m",
        `-r${dpi}`,
        `-dFirstPage=${pageNum}`,
        `-dLastPage=${pageNum}`,
        `-sOutputFile=${gsOut}`,
        pdfPath,
      ],
      { signal },
    );
    return gsOut;
  } catch (err) {
    const code = (err as { code?: string }).code;
    if (code === "ENOENT") {
      throw new Error(
        "Local CLI OCR requires Poppler (`pdftoppm`) or Ghostscript (`gs`) alongside `tesseract`. Install via `brew install poppler tesseract` (macOS) or `apt install poppler-utils tesseract-ocr` (Linux).",
      );
    }
    throw err;
  }
}

/**
 * Creates a selective per-page Node.js OCR adapter backed by local `pdftoppm` (or `gs`)
 * and `tesseract` TSV output. Zero cloud calls, zero shell interpolation, respects `AbortSignal`.
 */
export function createNodeOcrAdapter(): OcrPageAdapter {
  return {
    async ocrPages(pdfBytes, pageIndices, runOpts) {
      const result = new Map<number, PageGeometry>();
      if (pageIndices.length === 0 || runOpts.signal?.aborted) return result;

      const dpi = runOpts.dpi ?? 144;
      const lang = runOpts.lang ?? "eng";
      const workDir = await mkdtemp(join(tmpdir(), "soupdiff-ocr-"));
      const pdfPath = join(workDir, "input.pdf");

      try {
        await writeFile(pdfPath, pdfBytes);

        for (let i = 0; i < pageIndices.length; i++) {
          if (runOpts.signal?.aborted) break;
          const pageIdx = pageIndices[i]!;
          const pageNum = pageIdx + 1;

          const pngPath = await rasterisePageToPng(pdfPath, pageNum, dpi, workDir, runOpts.signal);
          const pngBytes = new Uint8Array(await readFile(pngPath));
          const { width: pxW, height: pxH } = readPngDimensions(pngBytes);
          const pdfWidth = (pxW * 72) / dpi;
          const pdfHeight = (pxH * 72) / dpi;

          let tsvStdout: string;
          try {
            const out = await execFileAsync(
              "tesseract",
              [pngPath, "stdout", "-l", lang, "--dpi", String(dpi), "tsv"],
              { signal: runOpts.signal },
            );
            tsvStdout = out.stdout;
          } catch (err) {
            const code = (err as { code?: string }).code;
            if (code === "ENOENT") {
              throw new Error(
                "Local CLI OCR requires `tesseract` on PATH. Install via `brew install tesseract` (macOS) or `apt install tesseract-ocr` (Linux).",
              );
            }
            throw err;
          }

          const mapped = parseTesseractTsv(tsvStdout, dpi);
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

          runOpts.onProgress?.(i + 1, pageIndices.length);
        }
      } finally {
        await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
      }

      return result;
    },
  };
}
