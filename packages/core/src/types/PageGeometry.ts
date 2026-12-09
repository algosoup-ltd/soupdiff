export interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface TextRun {
  text: string;
  rect: Rect;
  fontSize: number;
  fontName: string;
  isBold: boolean;
  /** Per-character left x-coordinates in PDF points (length === text.length + 1). */
  charOffsets: number[];
}

export interface VectorSegment {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  lineWidth: number;
}

export interface ExtractedImageRegion {
  rect: Rect;
  pixelWidth: number;
  pixelHeight: number;
  /** 16x16 downsampled grayscale luminance grid (256 values in 0..255) for canvas-free local SSIM. */
  lumaGrid?: number[];
  /** True when the image XObject timed out or used an unsupported colour space during extraction. */
  extractionSkipped?: boolean;
}

export interface PageOcrMetadata {
  /** Mean confidence across retained OCR words (0..100). */
  meanConfidence: number;
  /** Retained words with confidence < 50 (flagged for reviewer awareness). */
  lowConfidenceWordCount: number;
  /** Words discarded due to sub-threshold OCR confidence. */
  droppedWordCount: number;
}

export type ExtractorKind =
  | "pdfjs"
  | "pdfium"
  | "tesseract-ocr"
  | "docx-ooxml"
  | "pptx-ooxml";

export interface PageGeometry {
  pageIndex: number; // 0-based
  width: number;     // PDF points (top-left origin)
  height: number;
  runs: TextRun[];
  segments: VectorSegment[];
  imageRects: Rect[];
  images: ExtractedImageRegion[];
  /** Present when this specific page was produced via selective OCR rather than digital extraction. */
  extractor?: ExtractorKind;
  /** OCR quality metrics when `extractor === "tesseract-ocr"`. */
  ocrMetadata?: PageOcrMetadata;
  /** Number of embedded images on this page whose pixel data could not be decoded for SSIM. */
  skippedVisualCount?: number;
}

export interface DocumentGeometry {
  pages: PageGeometry[];
  extractor: ExtractorKind;
}
