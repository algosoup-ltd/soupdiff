export type FindingCategory =
  | "NUMERIC_EDIT"
  | "MODAL_NEGATION"
  | "TABLE_CELL"
  | "TABLE_ROW"
  | "CLAUSE_MOVED"
  | "TEXT_EDIT"
  | "VISUAL_REGION";

export type FindingSeverity = "HIGH" | "MEDIUM" | "LOW";

export interface PageBox {
  /** 1-based page number for human/UI display. */
  page: number;
  /** [x0, y0, x1, y1] in PDF points from top-left origin. */
  rect: [number, number, number, number];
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
  ignoredPaginationNoiseItems: number;
}

export interface PdfRedlineReport {
  schemaVersion: "0.1";
  engine: {
    name: "soupdiff";
    extractor: "pdfjs" | "pdfium";
    durationMs: number;
  };
  status: "OK" | "UNREADABLE";
  readabilityIssues: ReadabilityIssue[];
  summary: PdfRedlineSummary;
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
}
