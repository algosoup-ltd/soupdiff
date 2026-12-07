export type FindingCategory =
  | "NUMERIC_EDIT"
  | "MODAL_NEGATION"
  | "TABLE_CELL"
  | "TABLE_ROW"
  | "CLAUSE_MOVED"
  | "CLAUSE_RENUMBERED"
  | "TEXT_EDIT"
  | "VISUAL_REGION";

export type FindingSeverity = "HIGH" | "MEDIUM" | "LOW";

export interface PageBox {
  /** 1-based page number for human/UI display. */
  page: number;
  /** [x0, y0, x1, y1] in PDF points from top-left origin. */
  rect: [number, number, number, number];
}

export interface SeamAnchor {
  /** 1-based page number on the counterpart document where the insertion/deletion belongs. */
  page: number;
  /** Horizontal seam [x0, x1] and vertical seam y in PDF points from top-left origin. */
  x0: number;
  x1: number;
  y: number;
}

export interface ScrollSyncAnchor {
  /** 1-based page & y-coordinate (PDF points) on Document A. */
  pageA: number;
  yA: number;
  /** Corresponding 1-based page & y-coordinate (PDF points) on Document B. */
  pageB: number;
  yB: number;
}

export interface RedlineFinding {
  id: string;
  category: FindingCategory;
  severity: FindingSeverity;
  title: string;
  beforeText?: string;
  afterText?: string;
  contextLabel?: string;
  boxesA: PageBox[];
  boxesB: PageBox[];
  /** For pure insertions (boxesA empty), exact seam on Document A where the new content was inserted. */
  anchorA?: SeamAnchor;
  /** For pure deletions (boxesB empty), exact seam on Document B where the removed content used to sit. */
  anchorB?: SeamAnchor;
  /** For grouped renumbering cascades (R4), individual shifted clause labels e.g. ["2.2 → 2.3", "2.3 → 2.4"]. */
  renumberedItems?: string[];
}

export type ReadabilityCode =
  | "SCANNED_LOW_TEXT_LAYER"
  | "ENCRYPTED_UNREADABLE"
  | "CORRUPT_PDF";

export interface ReadabilityIssue {
  code: ReadabilityCode;
  side: "A" | "B";
  pages: number[];
  message: string;
}

export interface PdfRedlineSummary {
  pagesA: number;
  pagesB: number;
  highRiskChanges: number;
  substantiveTextChanges: number;
  tableChanges: number;
  movedClauses: number;
  renumberedClauses: number;
  ignoredPaginationNoiseItems: number;
}

export interface PdfRedlineReport {
  schemaVersion: "0.1";
  engine: {
    name: "soupdiff";
    extractor: "pdfjs" | "pdfium" | "tesseract-ocr";
    durationMs: number;
  };
  status: "OK" | "UNREADABLE";
  readabilityIssues: ReadabilityIssue[];
  summary: PdfRedlineSummary;
  /** Piecewise anchor pairs linking matched reading positions across v1 and v2 for reflow-aware scroll sync. */
  syncAnchors: ScrollSyncAnchor[];
  findings: RedlineFinding[];
}

export type CompareStage =
  | "extracting"
  | "filtering_margins"
  | "segmenting_layout"
  | "aligning_blocks"
  | "diffing_tokens"
  | "done";

export interface CompareOptions {
  /** Optional stage progress callback (used by Web Worker & CLI). */
  onProgress?: (stage: CompareStage, progress: number) => void;
  /** Suppress repeating top/bottom margin bands (default true). */
  suppressMargins?: boolean;
  /** Bypass the V2 low-text readability guard (used after local OCR extraction). */
  skipReadabilityGuard?: boolean;
}
