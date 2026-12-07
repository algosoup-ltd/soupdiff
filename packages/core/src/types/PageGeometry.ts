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

export interface PageGeometry {
  pageIndex: number; // 0-based
  width: number;     // PDF points (top-left origin)
  height: number;
  runs: TextRun[];
  segments: VectorSegment[];
  imageRects: Rect[];
}

export interface DocumentGeometry {
  pages: PageGeometry[];
  extractor: "pdfjs" | "pdfium";
}
