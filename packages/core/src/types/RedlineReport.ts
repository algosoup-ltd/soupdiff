import type { ExtractorKind, PageGeometry, Rect } from "./PageGeometry.js";

export type DocumentFormat = "pdf" | "docx" | "pptx";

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

export type FindingOperation =
  | "INSERT"
  | "DELETE"
  | "REPLACE"
  | "MOVE"
  | "RENUMBER"
  | "SLIDE_INSERT"
  | "SLIDE_DELETE"
  | "SLIDE_REORDER"
  | "SLIDE_DUPLICATE_BUILDUP";

export type FindingLocation =
  | "PROSE"
  | "TABLE_HEADER"
  | "TABLE_CELL"
  | "TABLE_ROW"
  | "TABLE_WHOLE"
  | "VISUAL_REGION"
  | "MARGIN"
  | "SLIDE_SHAPE"
  | "SLIDE_NOTES"
  | "SLIDE_CHART";

export type FindingClassification =
  | "NUMERIC"
  | "MODAL_NEGATION"
  | "DATE"
  | "TEXT"
  | "VISUAL"
  | "STRUCTURE";

export interface PageBox {
  /** 1-based page or slide number for human/UI display. */
  page: number;
  /** [x0, y0, x1, y1] in PDF points (or slide points) from top-left origin. */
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

export interface NumericDelta {
  beforeValue?: number;
  afterValue?: number;
  unit?: string;
  absDelta?: number;
  pctDelta?: number;
}

export interface TableFindingContext {
  tableId: string;
  tableTitle?: string;
  rowKey?: string;
  columnHeader?: string;
  rowIndex?: number;
  colIndex?: number;
}

export interface RedlineFinding {
  /** Content-addressed deterministic ID ("f_" + 12 hex chars of SHA-256) stable across unrelated upstream edits. */
  id: string;
  /** 1-based document-order ordinal for compact UI badges (#1, #2, ...). */
  displayIndex: number;
  /** Legacy/compact category union preserved alongside structured operation/location/classification. */
  category: FindingCategory;
  operation: FindingOperation;
  location: FindingLocation;
  classification: FindingClassification;
  severity: FindingSeverity;
  /** Deterministic escalation or policy rule identifier (e.g. CORE_MODAL_FLIP, CORE_NUMERIC_DELTA). */
  ruleId: string;
  /** Human-readable explanation of why this severity was assigned. */
  ruleRationale: string;
  title: string;
  beforeText?: string;
  afterText?: string;
  contextLabel?: string;
  tableContext?: TableFindingContext;
  numericDelta?: NumericDelta;
  boxesA: PageBox[];
  boxesB: PageBox[];
  /** For pure insertions (boxesA empty), exact seam on Document A where the new content was inserted. */
  anchorA?: SeamAnchor;
  /** For pure deletions (boxesB empty), exact seam on Document B where the removed content used to sit. */
  anchorB?: SeamAnchor;
  /** For grouped renumbering cascades (R4), individual shifted clause labels e.g. ["2.2 → 2.3", "2.3 → 2.4"]. */
  renumberedItems?: string[];
  /** For incremental build-up slide chains (.pptx), 1-based slide numbers collapsed into this group. */
  duplicateSlideGroup?: number[];
}

export type ReadabilityCode =
  | "SCANNED_LOW_TEXT_LAYER"
  | "OCR_EMPTY_OR_LOW_CONFIDENCE"
  | "VISUAL_REGION_SKIPPED"
  | "ENCRYPTED_UNREADABLE"
  | "CORRUPT_PDF"
  | "CORRUPT_OOXML"
  | "CANCELLED"
  | "BUDGET_EXCEEDED";

export interface ReadabilityIssue {
  code: ReadabilityCode;
  side: "A" | "B";
  pages: number[];
  message: string;
}

export type PageCoverageStatus = "FULL" | "OCR_ASSISTED" | "PARTIAL" | "UNREADABLE";

export interface PageCoverageRecord {
  side: "A" | "B";
  /** 1-based page or slide number. */
  page: number;
  status: PageCoverageStatus;
  extractor: ExtractorKind;
  charCount: number;
  meanOcrConfidence?: number;
  lowConfidenceWordCount?: number;
  skippedVisualCount: number;
  reason?: string;
}

export interface SuppressedMarginRecord {
  side: "A" | "B";
  band: "top" | "bottom";
  signature: string;
  /** Distinct raw strings observed under this margin signature. */
  rawTexts: string[];
  /** 1-based pages where this repeating margin band appeared. */
  pages: number[];
  sampleRect: Rect;
}

export type ReportStatus =
  | "OK"
  | "PARTIAL"
  | "UNREADABLE"
  | "CANCELLED"
  | "BUDGET_EXCEEDED";

export interface PdfRedlineSummary {
  pagesA: number;
  pagesB: number;
  highRiskChanges: number;
  substantiveTextChanges: number;
  tableChanges: number;
  movedClauses: number;
  renumberedClauses: number;
  marginChanges: number;
  visualChanges: number;
  slideChanges: number;
  duplicateBuildUpSlides: number;
  ignoredPaginationNoiseItems: number;
  unreadablePagesA: number;
  unreadablePagesB: number;
}

export interface ComparisonPolicy {
  schemaVersion: "1.0";
  /** Additional case-insensitive terms or phrases whose edit/insertion/deletion escalates to HIGH. */
  highRiskTerms?: string[];
  /** Numeric escalation thresholds. */
  numericThresholds?: {
    /** Minimum percentage delta required to escalate numeric changes to HIGH (default 0 = any change). */
    minPctDelta?: number;
    /** Minimum absolute delta required for bare numbers when pctDelta is unavailable. */
    minAbsDelta?: number;
  };
  /** Regex patterns whose matching diffs are ignored deterministically. */
  ignorePatterns?: string[];
  /** Protected normalized page regions ([x0,y0,x1,y1] in 0..1) whose edits escalate to configured severity. */
  protectedRegions?: Array<{
    pages: "all" | number[];
    rectNorm: [number, number, number, number];
    severity: FindingSeverity;
    label?: string;
  }>;
}

export interface CompareLimits {
  maxPages?: number;
  maxFileBytes?: number;
  timeoutMs?: number;
}

export interface OcrPageAdapter {
  ocrPages(
    pdfBytes: Uint8Array,
    pageIndices: number[],
    options: {
      lang?: string;
      dpi?: number;
      signal?: AbortSignal;
      onProgress?: (completed: number, total: number) => void;
    },
  ): Promise<Map<number, PageGeometry>>;
}

export interface ConversionProvenance {
  mode: "native" | "native-ir" | "libreoffice-adapter";
  formatA: DocumentFormat;
  formatB: DocumentFormat;
  converterVersion?: string;
  notes?: string[];
}

export interface PdfRedlineReport {
  schemaVersion: "1.0";
  engine: {
    name: "soupdiff";
    version: string;
    extractor: ExtractorKind;
    durationMs: number;
  };
  /** SHA-256 hex fingerprints of raw input bytes (or canonical geometry when called via compareDocumentGeometries). */
  docAHash: string;
  docBHash: string;
  formatA: DocumentFormat;
  formatB: DocumentFormat;
  conversionProvenance?: ConversionProvenance;
  status: ReportStatus;
  readabilityIssues: ReadabilityIssue[];
  /** Per-page/per-slide extraction & comparison coverage provenance (fail-closed audit trail). */
  coverage: PageCoverageRecord[];
  /** Inspectable list of suppressed repeating margin bands so reviewers can audit filtered headers/footers. */
  suppressedMargins: SuppressedMarginRecord[];
  effectiveOptions: {
    suppressMargins: boolean;
    ocrMode: "off" | "auto" | "force";
    policyApplied: boolean;
  };
  summary: PdfRedlineSummary;
  /** Piecewise anchor pairs linking matched reading positions across v1 and v2 for reflow-aware scroll sync. */
  syncAnchors: ScrollSyncAnchor[];
  findings: RedlineFinding[];
}

/** Format-neutral alias for v1.0 multi-format callers (PDF, DOCX, PPTX). */
export type DocumentRedlineReport = PdfRedlineReport;

export type CompareStage =
  | "extracting"
  | "ocr"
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
  /**
   * @deprecated No longer bypasses per-page coverage guards (kept only for source compatibility).
   * Empty or sub-threshold OCR always reports PARTIAL/UNREADABLE rather than OK.
   */
  skipReadabilityGuard?: boolean;
  /** Optional passwords for encrypted PDFs (never logged or serialized into reports). */
  passwords?: { a?: string; b?: string };
  /** Selective per-page OCR mode (default "off"). */
  ocrMode?: "off" | "auto" | "force";
  /** OCR language codes (default "eng"). */
  ocrLang?: string;
  /** OCR render DPI (default 144). */
  ocrDpi?: number;
  /** Runtime-specific selective OCR adapter (Browser or Node tesseract.js). */
  ocrAdapter?: OcrPageAdapter;
  /** Optional deterministic comparison policy (custom HIGH terms, numeric thresholds, ignore regexes). */
  policy?: ComparisonPolicy;
  /** Cooperative cancellation signal. */
  signal?: AbortSignal;
  /** Resource ceilings returning BUDGET_EXCEEDED cleanly instead of hanging/OOMing. */
  limits?: CompareLimits;
  /** For .docx files with native Track Changes: compare accepted text (default) or original text. */
  docxTrackedChangesMode?: "accept" | "reject";
  /** For .pptx files: collapse incremental build-up duplicate slides during comparison (default false = report them). */
  collapseDuplicateSlides?: boolean;
}

export interface ReviewDecision {
  status: "pending" | "accepted" | "disputed";
  note?: string;
  updatedAt: string;
}

/** Portable source-bound review sidecar (.soupdiff-review.json) keyed by deterministic v1 finding IDs. */
export interface ReviewSidecarFile {
  schemaVersion: "1.0";
  docAHash: string;
  docBHash: string;
  reviews: Record<string, ReviewDecision>;
}
