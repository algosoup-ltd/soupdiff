import type { DocumentGeometry, ReadabilityCode } from "../types/index.js";

export class PdfExtractionError extends Error {
  readonly code: ReadabilityCode;

  constructor(code: ReadabilityCode, message: string) {
    super(message);
    this.name = "PdfExtractionError";
    this.code = code;
  }
}

/**
 * Swappable PDF extraction seam (`pdfjs-dist` today; PDFium WASM drop-in ready).
 * All coordinates in returned DocumentGeometry MUST be top-left origin in PDF points.
 */
export interface PdfExtractor {
  readonly name: "pdfjs" | "pdfium";
  extract(bytes: Uint8Array): Promise<DocumentGeometry>;
}
