import type {
  CompareOptions,
  DocumentGeometry,
  FindingSeverity,
  LogicalDocument,
  PdfRedlineReport,
  ReadabilityIssue,
  RedlineFinding,
} from "./types/index.js";
import { PdfExtractionError, type PdfExtractor } from "./extract/PdfExtractor.js";
import { PdfJsExtractor } from "./extract/PdfJsExtractor.js";
import { checkReadability } from "./extract/ReadabilityGuard.js";
import { filterRepeatingMargins } from "./layout/MarginBandFilter.js";
import { detectTables } from "./layout/TableDetector.js";
import { detectBorderlessTables } from "./layout/BorderlessTableDetector.js";
import { stitchSplitTables } from "./layout/TableStitcher.js";
import { detectJointTwoColumnGutter } from "./layout/ColumnSegmenter.js";
import { stitchParagraphs } from "./layout/ParagraphStitcher.js";
import { diffTables } from "./diff/TableDiffer.js";
import { diffParagraphBlocks } from "./diff/BlockAligner.js";
import { diffVisualRegions } from "./diff/VisualRegionDiffer.js";

export * from "./types/index.js";
export { PdfExtractionError, type PdfExtractor } from "./extract/PdfExtractor.js";
export { PdfJsExtractor } from "./extract/PdfJsExtractor.js";
export { exportRedlinePdf, type RedlineExportOptions } from "./export/RedlinePdfExporter.js";

const SEVERITY_RANK: Record<FindingSeverity, number> = {
  HIGH: 0,
  MEDIUM: 1,
  LOW: 2,
};

function sortKeyPage(f: Omit<RedlineFinding, "id">): number {
  return f.boxesB[0]?.page ?? f.anchorB?.page ?? f.boxesA[0]?.page ?? f.anchorA?.page ?? 9999;
}

function sortKeyY(f: Omit<RedlineFinding, "id">): number {
  return f.boxesB[0]?.rect[1] ?? f.anchorB?.y ?? f.boxesA[0]?.rect[1] ?? f.anchorA?.y ?? 0;
}

function sortKeyX(f: Omit<RedlineFinding, "id">): number {
  return f.boxesB[0]?.rect[0] ?? f.anchorB?.x0 ?? f.boxesA[0]?.rect[0] ?? f.anchorA?.x0 ?? 0;
}

function buildUnreadableReport(
  extractorName: "pdfjs" | "pdfium" | "tesseract-ocr",
  durationMs: number,
  pagesA: number,
  pagesB: number,
  issues: ReadabilityIssue[],
): PdfRedlineReport {
  return {
    schemaVersion: "0.1",
    engine: { name: "soupdiff", extractor: extractorName, durationMs },
    status: "UNREADABLE",
    readabilityIssues: issues,
    summary: {
      pagesA,
      pagesB,
      highRiskChanges: 0,
      substantiveTextChanges: 0,
      tableChanges: 0,
      movedClauses: 0,
      renumberedClauses: 0,
      ignoredPaginationNoiseItems: 0,
    },
    syncAnchors: [],
    findings: [],
  };
}

/**
 * Pure geometry-to-redline pipeline shared by digital PDF extraction (`PdfJsExtractor`)
 * and optional local OCR extractors (e.g. lazy browser WASM `tesseract.js`).
 */
export function compareDocumentGeometries(
  geomA: DocumentGeometry,
  geomB: DocumentGeometry,
  options: CompareOptions & {
    extractorName?: "pdfjs" | "pdfium" | "tesseract-ocr";
    startedAt?: number;
  } = {},
): PdfRedlineReport {
  const startedAt = options.startedAt ?? Date.now();
  const extractorName = options.extractorName ?? "pdfjs";
  const reportProgress = options.onProgress;

  // V2: check low-text-layer / scanned pages before diffing so we never falsely report "0 changes".
  if (!options.skipReadabilityGuard) {
    const scanIssues = [
      ...checkReadability(geomA, "A"),
      ...checkReadability(geomB, "B"),
    ];
    if (scanIssues.length > 0) {
      return buildUnreadableReport(
        extractorName,
        Date.now() - startedAt,
        geomA.pages.length,
        geomB.pages.length,
        scanIssues,
      );
    }
  }

  reportProgress?.("filtering_margins", 0.34);
  const suppressMargins = options.suppressMargins ?? true;
  const filteredA = suppressMargins
    ? filterRepeatingMargins(geomA.pages)
    : { pages: geomA.pages, ignoredPaginationNoiseItems: 0 };
  const filteredB = suppressMargins
    ? filterRepeatingMargins(geomB.pages)
    : { pages: geomB.pages, ignoredPaginationNoiseItems: 0 };

  reportProgress?.("segmenting_layout", 0.56);
  const borderedA = detectTables(filteredA.pages);
  const borderedB = detectTables(filteredB.pages);

  // Detect borderless whitespace tables on non-bordered runs (only when page isn't pure 2-col prose).
  const borderlessA = detectBorderlessTables(filteredA.pages, borderedA.consumedRuns);
  const borderlessB = detectBorderlessTables(filteredB.pages, borderedB.consumedRuns);

  const consumedA = new Set([...borderedA.consumedRuns, ...borderlessA.consumedRuns]);
  const consumedB = new Set([...borderedB.consumedRuns, ...borderlessB.consumedRuns]);

  const stitchedTablesA = stitchSplitTables(
    [...borderedA.tables, ...borderlessA.tables],
    filteredA.pages,
  );
  const stitchedTablesB = stitchSplitTables(
    [...borderedB.tables, ...borderlessB.tables],
    filteredB.pages,
  );

  const excludedForGutter = new Set([...consumedA, ...consumedB]);
  const jointGutterX = detectJointTwoColumnGutter(
    filteredA.pages,
    filteredB.pages,
    excludedForGutter,
  );

  const parasA = stitchParagraphs(filteredA.pages, consumedA, jointGutterX);
  const parasB = stitchParagraphs(filteredB.pages, consumedB, jointGutterX);

  const docA: LogicalDocument = {
    pagesCount: geomA.pages.length,
    blocks: [...parasA, ...stitchedTablesA],
    ignoredPaginationNoiseItems: filteredA.ignoredPaginationNoiseItems,
  };
  const docB: LogicalDocument = {
    pagesCount: geomB.pages.length,
    blocks: [...parasB, ...stitchedTablesB],
    ignoredPaginationNoiseItems: filteredB.ignoredPaginationNoiseItems,
  };

  reportProgress?.("aligning_blocks", 0.78);
  const tableFindings = diffTables(stitchedTablesA, stitchedTablesB);
  const {
    findings: paraFindings,
    syncAnchors,
    renumberedClauses,
  } = diffParagraphBlocks(parasA, parasB);
  const visualFindings = diffVisualRegions(filteredA.pages, filteredB.pages);

  reportProgress?.("diffing_tokens", 0.92);
  // Canonical default order: strict Document Reading Order (page -> y -> x -> severity tie-break)
  // so Page 1 insertions sit right where they occur instead of jumping below Page 3 findings.
  const combined = [...tableFindings, ...paraFindings, ...visualFindings].sort(
    (x, y) =>
      sortKeyPage(x) - sortKeyPage(y) ||
      Math.round(sortKeyY(x) / 6) - Math.round(sortKeyY(y) / 6) ||
      sortKeyX(x) - sortKeyX(y) ||
      SEVERITY_RANK[x.severity] - SEVERITY_RANK[y.severity],
  );

  const findings: RedlineFinding[] = combined.map((f, idx) => ({
    ...f,
    id: `F-${String(idx + 1).padStart(3, "0")}`,
  }));

  const highRiskChanges = findings.filter((f) => f.severity === "HIGH").length;
  const tableChanges = findings.filter(
    (f) =>
      f.category === "TABLE_ROW" ||
      f.category === "TABLE_CELL" ||
      (f.contextLabel?.includes("·") && f.boxesA.length + f.boxesB.length > 0 && /SCHEDULE|TABLE|MATRIX/i.test(f.contextLabel)),
  ).length;
  const movedClauses = findings.filter((f) => f.category === "CLAUSE_MOVED").length;
  const substantiveTextChanges = findings.filter((f) => f.category === "TEXT_EDIT").length;

  reportProgress?.("done", 1);

  return {
    schemaVersion: "0.1",
    engine: {
      name: "soupdiff",
      extractor: extractorName,
      durationMs: Math.max(1, Date.now() - startedAt),
    },
    status: "OK",
    readabilityIssues: [],
    summary: {
      pagesA: docA.pagesCount,
      pagesB: docB.pagesCount,
      highRiskChanges,
      substantiveTextChanges,
      tableChanges,
      movedClauses,
      renumberedClauses,
      ignoredPaginationNoiseItems:
        docA.ignoredPaginationNoiseItems + docB.ignoredPaginationNoiseItems,
    },
    syncAnchors,
    findings,
  };
}

/**
 * Compares two PDF files (`v1` vs `v2`) in their original visual layout without breaking on
 * cross-page reflow, repeating margin noise, two-column splits, or shifted table rows.
 * Runs 100% locally in Node.js or browser Web Workers (0 outbound network requests).
 */
export async function comparePdfs(
  pdfA: Uint8Array,
  pdfB: Uint8Array,
  options: CompareOptions & { extractor?: PdfExtractor } = {},
): Promise<PdfRedlineReport> {
  const startedAt = Date.now();
  const extractor = options.extractor ?? new PdfJsExtractor();
  const reportProgress = options.onProgress;

  reportProgress?.("extracting", 0.12);

  const issues: ReadabilityIssue[] = [];
  let geomA = null;
  let geomB = null;

  try {
    geomA = await extractor.extract(pdfA);
  } catch (err) {
    const pdfErr =
      err instanceof PdfExtractionError
        ? err
        : new PdfExtractionError("CORRUPT_PDF", err instanceof Error ? err.message : String(err));
    issues.push({ code: pdfErr.code, side: "A", pages: [], message: pdfErr.message });
  }

  try {
    geomB = await extractor.extract(pdfB);
  } catch (err) {
    const pdfErr =
      err instanceof PdfExtractionError
        ? err
        : new PdfExtractionError("CORRUPT_PDF", err instanceof Error ? err.message : String(err));
    issues.push({ code: pdfErr.code, side: "B", pages: [], message: pdfErr.message });
  }

  if (!geomA || !geomB || issues.length > 0) {
    return buildUnreadableReport(
      extractor.name,
      Date.now() - startedAt,
      geomA?.pages.length ?? 0,
      geomB?.pages.length ?? 0,
      issues,
    );
  }

  return compareDocumentGeometries(geomA, geomB, {
    ...options,
    extractorName: extractor.name,
    startedAt,
  });
}
