import type {
  CompareOptions,
  ComparisonPolicy,
  ConversionProvenance,
  DocumentFormat,
  DocumentGeometry,
  ExtractorKind,
  FindingSeverity,
  LogicalDocument,
  PageCoverageRecord,
  PdfRedlineReport,
  ReadabilityIssue,
  RedlineFinding,
  ReportStatus,
  SuppressedMarginRecord,
} from "./types/index.js";
import { sha256Hex } from "./crypto/sha256.js";
import { PdfExtractionError, type PdfExtractor } from "./extract/PdfExtractor.js";
import { PdfJsExtractor } from "./extract/PdfJsExtractor.js";
import { evaluateDocumentCoverage } from "./extract/ReadabilityGuard.js";
import { diffSuppressedMargins, filterRepeatingMargins } from "./layout/MarginBandFilter.js";
import { detectTables } from "./layout/TableDetector.js";
import { detectBorderlessTables } from "./layout/BorderlessTableDetector.js";
import { stitchSplitTables } from "./layout/TableStitcher.js";
import { detectJointTwoColumnGutter } from "./layout/ColumnSegmenter.js";
import { stitchParagraphs } from "./layout/ParagraphStitcher.js";
import { diffTables } from "./diff/TableDiffer.js";
import { diffParagraphBlocks } from "./diff/BlockAligner.js";
import { diffVisualRegions } from "./diff/VisualRegionDiffer.js";

export * from "./types/index.js";
export { sha256Hex } from "./crypto/sha256.js";
export {
  PdfExtractionError,
  type PdfExtractOptions,
  type PdfExtractor,
} from "./extract/PdfExtractor.js";
export { PdfJsExtractor } from "./extract/PdfJsExtractor.js";
export { evaluateDocumentCoverage, checkReadability } from "./extract/ReadabilityGuard.js";
export {
  exportRedlinePdf,
  RedlineExportMismatchError,
  type RedlineExportOptions,
} from "./export/RedlinePdfExporter.js";
export {
  formatDeparturesMarkdown,
  formatOfflineHtmlReport,
  type ReportFormatOptions,
} from "./export/ReportFormatters.js";
export { compareDocuments } from "./compareDocuments.js";
export { detectDocumentFormat } from "./ooxml/zipXml.js";
export {
  extractPptxDeck,
  type SlideDeckModel,
  type SlideModel,
  type SlideShapeModel,
  type SlideChartModel,
} from "./ooxml/pptx/PptxExtractor.js";
export { comparePptxDecks } from "./ooxml/pptx/PptxDiffer.js";
export {
  deduplicatePptx,
  detectDuplicateBuildUpSlides,
  type DuplicateBuildUpChain,
  type PptxDeduplicationResult,
} from "./ooxml/pptx/SlideDeduplicator.js";
export { extractDocxLogicalDocument } from "./ooxml/docx/DocxExtractor.js";

export const SOUPDIFF_VERSION = "1.0.0";

const SEVERITY_RANK: Record<FindingSeverity, number> = {
  HIGH: 0,
  MEDIUM: 1,
  LOW: 2,
};

function sortKeyPage(f: Omit<RedlineFinding, "id" | "displayIndex">): number {
  return f.boxesB[0]?.page ?? f.anchorB?.page ?? f.boxesA[0]?.page ?? f.anchorA?.page ?? 9999;
}

function sortKeyY(f: Omit<RedlineFinding, "id" | "displayIndex">): number {
  return f.boxesB[0]?.rect[1] ?? f.anchorB?.y ?? f.boxesA[0]?.rect[1] ?? f.anchorA?.y ?? 0;
}

function sortKeyX(f: Omit<RedlineFinding, "id" | "displayIndex">): number {
  return f.boxesB[0]?.rect[0] ?? f.anchorB?.x0 ?? f.boxesA[0]?.rect[0] ?? f.anchorA?.x0 ?? 0;
}

function normKey(s: string | undefined): string {
  return (s ?? "").replace(/\s+/g, " ").trim().toLowerCase();
}

/**
 * Generates deterministic, content-addressed finding IDs ("f_" + 12 hex SHA-256)
 * so adding an unrelated edit earlier in the document never shifts downstream IDs.
 */
export function assignDeterministicFindingIds(
  findings: Omit<RedlineFinding, "id" | "displayIndex">[],
): RedlineFinding[] {
  const occCounts = new Map<string, number>();
  return findings.map((f, idx) => {
    const contextAnchor =
      f.tableContext?.rowKey ??
      f.tableContext?.columnHeader ??
      f.contextLabel?.replace(/p\.\d+(?:–\d+)?/g, "").trim() ??
      "";
    const baseTuple = [
      f.operation,
      f.location,
      f.classification,
      normKey(f.beforeText),
      normKey(f.afterText),
      normKey(contextAnchor),
    ].join("|");
    const occ = occCounts.get(baseTuple) ?? 0;
    occCounts.set(baseTuple, occ + 1);
    const id = `f_${sha256Hex(`${baseTuple}|${occ}`).slice(0, 12)}`;
    return {
      ...f,
      id,
      displayIndex: idx + 1,
    };
  });
}

function hashGeometry(geom: DocumentGeometry): string {
  const fingerprint = geom.pages
    .map(
      (p) =>
        `${p.pageIndex}:${Math.round(p.width)}x${Math.round(p.height)}:${p.runs
          .map((r) => r.text)
          .join(" ")}`,
    )
    .join("\n");
  return sha256Hex(fingerprint);
}

export function applyPolicyFilters(
  findings: Omit<RedlineFinding, "id" | "displayIndex">[],
  pagesA: Array<{ pageIndex: number; width: number; height: number }>,
  pagesB: Array<{ pageIndex: number; width: number; height: number }>,
  policy?: ComparisonPolicy,
): Omit<RedlineFinding, "id" | "displayIndex">[] {
  if (!policy) return findings;

  const ignoreRes = (policy.ignorePatterns ?? [])
    .map((pat) => {
      try {
        return new RegExp(pat, "i");
      } catch {
        return null;
      }
    })
    .filter((r): r is RegExp => r !== null);

  const dimsB = new Map(pagesB.map((p) => [p.pageIndex + 1, { w: p.width, h: p.height }]));
  const dimsA = new Map(pagesA.map((p) => [p.pageIndex + 1, { w: p.width, h: p.height }]));

  const out: Omit<RedlineFinding, "id" | "displayIndex">[] = [];
  for (const f of findings) {
    // INVARIANT: Protected regions take precedence over ignorePatterns so a broad ignore
    // regex can never silently erase an edit intersecting a protected signature/clause zone.
    let updated = f;
    let inProtectedRegion = false;
    if (policy.protectedRegions?.length) {
      for (const region of policy.protectedRegions) {
        const [rx0, ry0, rx1, ry1] = region.rectNorm;
        const boxes = [...f.boxesB.map((b) => ({ b, dims: dimsB.get(b.page) })), ...f.boxesA.map((b) => ({ b, dims: dimsA.get(b.page) }))];
        const hit = boxes.some(({ b, dims }) => {
          if (!dims) return false;
          if (region.pages !== "all" && !region.pages.includes(b.page)) return false;
          const bx0 = b.rect[0] / Math.max(1, dims.w);
          const by0 = b.rect[1] / Math.max(1, dims.h);
          const bx1 = b.rect[2] / Math.max(1, dims.w);
          const by1 = b.rect[3] / Math.max(1, dims.h);
          return bx1 >= rx0 && bx0 <= rx1 && by1 >= ry0 && by0 <= ry1;
        });
        if (hit) {
          inProtectedRegion = true;
          if (SEVERITY_RANK[region.severity] < SEVERITY_RANK[updated.severity]) {
            updated = {
              ...updated,
              severity: region.severity,
              ruleId: "POLICY_PROTECTED_REGION",
              ruleRationale: `Edit intersects protected region${region.label ? ` "${region.label}"` : ""}.`,
            };
          }
        }
      }
    }

    const hay = `${updated.title} ${updated.beforeText ?? ""} ${updated.afterText ?? ""}`;
    if (!inProtectedRegion && ignoreRes.some((re) => re.test(hay))) {
      continue;
    }

    out.push(updated);
  }
  return out;
}

export function buildTerminalReport(params: {
  status: Exclude<ReportStatus, "OK" | "PARTIAL">;
  extractorName: ExtractorKind;
  durationMs: number;
  pagesA: number;
  pagesB: number;
  docAHash: string;
  docBHash: string;
  formatA: DocumentFormat;
  formatB: DocumentFormat;
  issues: ReadabilityIssue[];
  coverage?: PageCoverageRecord[];
  effectiveOptions: PdfRedlineReport["effectiveOptions"];
  conversionProvenance?: ConversionProvenance;
}): PdfRedlineReport {
  const coverage = params.coverage ?? [];
  return {
    schemaVersion: "1.0",
    engine: {
      name: "soupdiff",
      version: SOUPDIFF_VERSION,
      extractor: params.extractorName,
      durationMs: Math.max(1, params.durationMs),
    },
    docAHash: params.docAHash,
    docBHash: params.docBHash,
    formatA: params.formatA,
    formatB: params.formatB,
    ...(params.conversionProvenance ? { conversionProvenance: params.conversionProvenance } : {}),
    status: params.status,
    readabilityIssues: params.issues,
    coverage,
    suppressedMargins: [],
    effectiveOptions: params.effectiveOptions,
    summary: {
      pagesA: params.pagesA,
      pagesB: params.pagesB,
      highRiskChanges: 0,
      substantiveTextChanges: 0,
      tableChanges: 0,
      movedClauses: 0,
      renumberedClauses: 0,
      marginChanges: 0,
      visualChanges: 0,
      slideChanges: 0,
      duplicateBuildUpSlides: 0,
      ignoredPaginationNoiseItems: 0,
      unreadablePagesA: coverage.filter((c) => c.side === "A" && c.status === "UNREADABLE").length,
      unreadablePagesB: coverage.filter((c) => c.side === "B" && c.status === "UNREADABLE").length,
    },
    syncAnchors: [],
    findings: [],
  };
}

/**
 * Pure geometry-to-redline pipeline shared by digital PDF extraction (`PdfJsExtractor`),
 * selective local OCR (`tesseract-ocr`), and native `.docx` OOXML IR extraction.
 *
 * Fail-closed invariant: NEVER returns `status: "OK"` with 0 findings when any page is
 * scanned/low-text, OCR yielded empty/sub-threshold text, or an embedded visual lacked pixels.
 */
export function compareDocumentGeometries(
  geomA: DocumentGeometry,
  geomB: DocumentGeometry,
  options: CompareOptions & {
    extractorName?: ExtractorKind;
    startedAt?: number;
    docAHash?: string;
    docBHash?: string;
    formatA?: DocumentFormat;
    formatB?: DocumentFormat;
    conversionProvenance?: ConversionProvenance;
  } = {},
): PdfRedlineReport {
  const startedAt = options.startedAt ?? Date.now();
  const extractorName = options.extractorName ?? geomA.extractor ?? "pdfjs";
  const formatA = options.formatA ?? "pdf";
  const formatB = options.formatB ?? "pdf";
  const docAHash = options.docAHash ?? hashGeometry(geomA);
  const docBHash = options.docBHash ?? hashGeometry(geomB);
  const reportProgress = options.onProgress;
  const suppressMargins = options.suppressMargins ?? true;
  const effectiveOptions: PdfRedlineReport["effectiveOptions"] = {
    suppressMargins,
    ocrMode: options.ocrMode ?? "off",
    policyApplied: Boolean(options.policy),
  };

  // V2: Per-page coverage evaluation BEFORE diffing.
  // Never bypassable via skipReadabilityGuard so empty OCR can never return OK / 0 findings.
  const preCovA = evaluateDocumentCoverage(geomA, "A");
  const preCovB = evaluateDocumentCoverage(geomB, "B");

  if (preCovA.allUnreadable || preCovB.allUnreadable) {
    return buildTerminalReport({
      status: "UNREADABLE",
      extractorName,
      durationMs: Date.now() - startedAt,
      pagesA: geomA.pages.length,
      pagesB: geomB.pages.length,
      docAHash,
      docBHash,
      formatA,
      formatB,
      issues: [...preCovA.issues, ...preCovB.issues],
      coverage: [...preCovA.records, ...preCovB.records],
      effectiveOptions,
      conversionProvenance: options.conversionProvenance,
    });
  }

  // Filter out completely unreadable pages from text diffing while keeping them flagged in coverage.
  const unreadableSetA = new Set(preCovA.unreadablePageIndices);
  const unreadableSetB = new Set(preCovB.unreadablePageIndices);
  const readablePagesA = geomA.pages.filter((p) => !unreadableSetA.has(p.pageIndex));
  const readablePagesB = geomB.pages.filter((p) => !unreadableSetB.has(p.pageIndex));

  reportProgress?.("filtering_margins", 0.34);
  const filteredA = suppressMargins
    ? filterRepeatingMargins(readablePagesA, "A")
    : { pages: readablePagesA, ignoredPaginationNoiseItems: 0, suppressedRecords: [] };
  const filteredB = suppressMargins
    ? filterRepeatingMargins(readablePagesB, "B")
    : { pages: readablePagesB, ignoredPaginationNoiseItems: 0, suppressedRecords: [] };

  const marginFindings = suppressMargins
    ? diffSuppressedMargins(filteredA.suppressedRecords, filteredB.suppressedRecords, options.policy)
    : [];

  reportProgress?.("segmenting_layout", 0.56);
  const borderedA = detectTables(filteredA.pages);
  const borderedB = detectTables(filteredB.pages);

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
  const tableFindings = diffTables(stitchedTablesA, stitchedTablesB, options.policy);
  const {
    findings: paraFindings,
    syncAnchors,
    renumberedClauses,
  } = diffParagraphBlocks(parasA, parasB, options.policy);
  const visualResult = diffVisualRegions(filteredA.pages, filteredB.pages);

  // Re-evaluate final coverage incorporating any visual regions skipped during SSIM comparison.
  const finalCovA = evaluateDocumentCoverage(geomA, "A", visualResult.skippedPagesA);
  const finalCovB = evaluateDocumentCoverage(geomB, "B", visualResult.skippedPagesB);
  const allIssues = [...finalCovA.issues, ...finalCovB.issues];
  const allCoverage = [...finalCovA.records, ...finalCovB.records];

  const finalStatus: ReportStatus =
    finalCovA.allUnreadable || finalCovB.allUnreadable
      ? "UNREADABLE"
      : finalCovA.hasPartialCoverage || finalCovB.hasPartialCoverage || allIssues.length > 0
        ? "PARTIAL"
        : "OK";

  reportProgress?.("diffing_tokens", 0.92);
  // Astra #4: When one side has unreadable/scanned pages, do NOT manufacture fake INSERT/DELETE
  // findings from the corresponding page numbers of the opposite readable side.
  const unreadablePagesOneBasedA = new Set(preCovA.unreadablePageIndices.map((i) => i + 1));
  const unreadablePagesOneBasedB = new Set(preCovB.unreadablePageIndices.map((i) => i + 1));
  const allUnfiltered = [...tableFindings, ...paraFindings, ...visualResult.findings, ...marginFindings].filter(
    (f) => {
      if (f.operation === "DELETE" && f.boxesB.length === 0 && unreadablePagesOneBasedB.size > 0) {
        const srcPages = f.boxesA.map((b) => b.page);
        if (srcPages.length > 0 && srcPages.every((p) => unreadablePagesOneBasedB.has(p))) {
          return false;
        }
      }
      if (f.operation === "INSERT" && f.boxesA.length === 0 && unreadablePagesOneBasedA.size > 0) {
        const dstPages = f.boxesB.map((b) => b.page);
        if (dstPages.length > 0 && dstPages.every((p) => unreadablePagesOneBasedA.has(p))) {
          return false;
        }
      }
      return true;
    },
  );

  const rawCombined = applyPolicyFilters(
    allUnfiltered,
    geomA.pages,
    geomB.pages,
    options.policy,
  );

  const sorted = rawCombined.sort(
    (x, y) =>
      sortKeyPage(x) - sortKeyPage(y) ||
      Math.round(sortKeyY(x) / 6) - Math.round(sortKeyY(y) / 6) ||
      sortKeyX(x) - sortKeyX(y) ||
      SEVERITY_RANK[x.severity] - SEVERITY_RANK[y.severity],
  );

  const findings = assignDeterministicFindingIds(sorted);

  const highRiskChanges = findings.filter((f) => f.severity === "HIGH").length;
  const tableChanges = findings.filter(
    (f) =>
      f.location === "TABLE_HEADER" ||
      f.location === "TABLE_CELL" ||
      f.location === "TABLE_ROW" ||
      f.location === "TABLE_WHOLE",
  ).length;
  const movedClauses = findings.filter((f) => f.operation === "MOVE").length;
  const substantiveTextChanges = findings.filter(
    (f) => f.location === "PROSE" && f.operation !== "MOVE" && f.operation !== "RENUMBER",
  ).length;
  const marginChanges = findings.filter((f) => f.location === "MARGIN").length;
  const visualChanges = findings.filter((f) => f.location === "VISUAL_REGION").length;
  const slideChanges = findings.filter(
    (f) =>
      f.location === "SLIDE_SHAPE" ||
      f.location === "SLIDE_NOTES" ||
      f.location === "SLIDE_CHART" ||
      f.operation === "SLIDE_INSERT" ||
      f.operation === "SLIDE_DELETE" ||
      f.operation === "SLIDE_REORDER",
  ).length;
  const duplicateBuildUpSlides = findings.filter(
    (f) => f.operation === "SLIDE_DUPLICATE_BUILDUP",
  ).length;

  const suppressedMargins: SuppressedMarginRecord[] = [
    ...filteredA.suppressedRecords,
    ...filteredB.suppressedRecords,
  ];

  reportProgress?.("done", 1);

  return {
    schemaVersion: "1.0",
    engine: {
      name: "soupdiff",
      version: SOUPDIFF_VERSION,
      extractor: extractorName,
      durationMs: Math.max(1, Date.now() - startedAt),
    },
    docAHash,
    docBHash,
    formatA,
    formatB,
    ...(options.conversionProvenance ? { conversionProvenance: options.conversionProvenance } : {}),
    status: finalStatus,
    readabilityIssues: allIssues,
    coverage: allCoverage,
    suppressedMargins,
    effectiveOptions,
    summary: {
      pagesA: docA.pagesCount,
      pagesB: docB.pagesCount,
      highRiskChanges,
      substantiveTextChanges,
      tableChanges,
      movedClauses,
      renumberedClauses,
      marginChanges,
      visualChanges,
      slideChanges,
      duplicateBuildUpSlides,
      ignoredPaginationNoiseItems:
        docA.ignoredPaginationNoiseItems + docB.ignoredPaginationNoiseItems,
      unreadablePagesA: finalCovA.unreadablePageIndices.length,
      unreadablePagesB: finalCovB.unreadablePageIndices.length,
    },
    syncAnchors,
    findings,
  };
}

/**
 * Compares two PDF files (`v1` vs `v2`) locally with reflow immunity, per-page fail-closed
 * coverage, optional selective per-page OCR (`ocrMode: "auto" | "force"`), cooperative
 * `AbortSignal` cancellation, and resource budgets.
 */
export async function comparePdfs(
  pdfA: Uint8Array,
  pdfB: Uint8Array,
  options: CompareOptions & { extractor?: PdfExtractor } = {},
): Promise<PdfRedlineReport> {
  const startedAt = Date.now();
  const extractor = options.extractor ?? new PdfJsExtractor();
  const reportProgress = options.onProgress;
  const docAHash = sha256Hex(pdfA);
  const docBHash = sha256Hex(pdfB);
  const effectiveOptions: PdfRedlineReport["effectiveOptions"] = {
    suppressMargins: options.suppressMargins ?? true,
    ocrMode: options.ocrMode ?? "off",
    policyApplied: Boolean(options.policy),
  };

  // Enforce byte-size budget before decoding.
  const maxFileBytes = options.limits?.maxFileBytes;
  if (maxFileBytes !== undefined) {
    const budgetIssues: ReadabilityIssue[] = [];
    if (pdfA.byteLength > maxFileBytes) {
      budgetIssues.push({
        code: "BUDGET_EXCEEDED",
        side: "A",
        pages: [],
        message: `Document A is ${pdfA.byteLength} bytes, exceeding maxFileBytes (${maxFileBytes}).`,
      });
    }
    if (pdfB.byteLength > maxFileBytes) {
      budgetIssues.push({
        code: "BUDGET_EXCEEDED",
        side: "B",
        pages: [],
        message: `Document B is ${pdfB.byteLength} bytes, exceeding maxFileBytes (${maxFileBytes}).`,
      });
    }
    if (budgetIssues.length > 0) {
      return buildTerminalReport({
        status: "BUDGET_EXCEEDED",
        extractorName: extractor.name,
        durationMs: Date.now() - startedAt,
        pagesA: 0,
        pagesB: 0,
        docAHash,
        docBHash,
        formatA: "pdf",
        formatB: "pdf",
        issues: budgetIssues,
        effectiveOptions,
      });
    }
  }

  // Wire optional timeoutMs onto an internal AbortController chained to caller's signal.
  const controller = new AbortController();
  let timedOut = false;
  const onCallerAbort = () => controller.abort();
  if (options.signal) {
    if (options.signal.aborted) {
      return buildTerminalReport({
        status: "CANCELLED",
        extractorName: extractor.name,
        durationMs: Date.now() - startedAt,
        pagesA: 0,
        pagesB: 0,
        docAHash,
        docBHash,
        formatA: "pdf",
        formatB: "pdf",
        issues: [{ code: "CANCELLED", side: "A", pages: [], message: "Comparison cancelled before start." }],
        effectiveOptions,
      });
    }
    options.signal.addEventListener("abort", onCallerAbort, { once: true });
  }
  const timer =
    options.limits?.timeoutMs !== undefined
      ? setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, options.limits.timeoutMs)
      : undefined;

  try {
    reportProgress?.("extracting", 0.05);

    const issues: ReadabilityIssue[] = [];
    let geomA: DocumentGeometry | null = null;
    let geomB: DocumentGeometry | null = null;
    let totalExpected = 0;
    let doneTotal = 0;

    const makeProgress = () => {
      let seenTotal = 0;
      let prevDone = 0;
      return (done: number, total: number) => {
        if (seenTotal === 0) {
          seenTotal = total;
          totalExpected += total;
        }
        doneTotal += done - prevDone;
        prevDone = done;
        if (totalExpected > 0) {
          reportProgress?.("extracting", 0.05 + (doneTotal / totalExpected) * 0.25);
        }
      };
    };

    try {
      geomA = await extractor.extract(pdfA, {
        password: options.passwords?.a,
        signal: controller.signal,
        maxPages: options.limits?.maxPages,
        onPageProgress: makeProgress(),
      });
    } catch (err) {
      const pdfErr =
        err instanceof PdfExtractionError
          ? err
          : new PdfExtractionError("CORRUPT_PDF", err instanceof Error ? err.message : String(err));
      issues.push({ code: pdfErr.code, side: "A", pages: [], message: pdfErr.message });
    }

    if (!controller.signal.aborted) {
      try {
        geomB = await extractor.extract(pdfB, {
          password: options.passwords?.b,
          signal: controller.signal,
          maxPages: options.limits?.maxPages,
          onPageProgress: makeProgress(),
        });
      } catch (err) {
        const pdfErr =
          err instanceof PdfExtractionError
            ? err
            : new PdfExtractionError("CORRUPT_PDF", err instanceof Error ? err.message : String(err));
        issues.push({ code: pdfErr.code, side: "B", pages: [], message: pdfErr.message });
      }
    }

    if (timedOut) {
      return buildTerminalReport({
        status: "BUDGET_EXCEEDED",
        extractorName: extractor.name,
        durationMs: Date.now() - startedAt,
        pagesA: geomA?.pages.length ?? 0,
        pagesB: geomB?.pages.length ?? 0,
        docAHash,
        docBHash,
        formatA: "pdf",
        formatB: "pdf",
        issues: [
          {
            code: "BUDGET_EXCEEDED",
            side: "A",
            pages: [],
            message: `Comparison exceeded timeoutMs budget (${options.limits?.timeoutMs}ms).`,
          },
        ],
        effectiveOptions,
      });
    }

    if (controller.signal.aborted || issues.some((i) => i.code === "CANCELLED")) {
      return buildTerminalReport({
        status: "CANCELLED",
        extractorName: extractor.name,
        durationMs: Date.now() - startedAt,
        pagesA: geomA?.pages.length ?? 0,
        pagesB: geomB?.pages.length ?? 0,
        docAHash,
        docBHash,
        formatA: "pdf",
        formatB: "pdf",
        issues: issues.length > 0 ? issues : [{ code: "CANCELLED", side: "A", pages: [], message: "Comparison cancelled." }],
        effectiveOptions,
      });
    }

    if (issues.some((i) => i.code === "BUDGET_EXCEEDED")) {
      return buildTerminalReport({
        status: "BUDGET_EXCEEDED",
        extractorName: extractor.name,
        durationMs: Date.now() - startedAt,
        pagesA: geomA?.pages.length ?? 0,
        pagesB: geomB?.pages.length ?? 0,
        docAHash,
        docBHash,
        formatA: "pdf",
        formatB: "pdf",
        issues,
        effectiveOptions,
      });
    }

    if (!geomA || !geomB || issues.length > 0) {
      return buildTerminalReport({
        status: "UNREADABLE",
        extractorName: extractor.name,
        durationMs: Date.now() - startedAt,
        pagesA: geomA?.pages.length ?? 0,
        pagesB: geomB?.pages.length ?? 0,
        docAHash,
        docBHash,
        formatA: "pdf",
        formatB: "pdf",
        issues,
        effectiveOptions,
      });
    }

    // Selective per-page OCR: only rasterise & OCR pages flagged UNREADABLE (or all pages if ocrMode === "force").
    const ocrMode = options.ocrMode ?? "off";
    let usedOcr = false;
    if (ocrMode !== "off" && options.ocrAdapter) {
      const covA = evaluateDocumentCoverage(geomA, "A");
      const covB = evaluateDocumentCoverage(geomB, "B");
      const targetA =
        ocrMode === "force"
          ? geomA.pages.map((p) => p.pageIndex)
          : covA.unreadablePageIndices;
      const targetB =
        ocrMode === "force"
          ? geomB.pages.map((p) => p.pageIndex)
          : covB.unreadablePageIndices;

      if (targetA.length > 0 || targetB.length > 0) {
        usedOcr = true;
        reportProgress?.("ocr", 0.3);
        const totalOcr = targetA.length + targetB.length;
        let ocrDone = 0;

        if (targetA.length > 0 && !controller.signal.aborted) {
          const ocrMapA = await options.ocrAdapter.ocrPages(pdfA, targetA, {
            lang: options.ocrLang ?? "eng",
            dpi: options.ocrDpi ?? 144,
            signal: controller.signal,
            onProgress: (c) => {
              reportProgress?.("ocr", 0.3 + ((ocrDone + c) / Math.max(1, totalOcr)) * 0.25);
            },
          });
          ocrDone += targetA.length;
          geomA = {
            ...geomA,
            pages: geomA.pages.map((p) => {
              const ocrPage = ocrMapA.get(p.pageIndex);
              if (!ocrPage) return p;
              // Astra #2: Preserve original page images, imageRects & segments so visual SSIM
              // still detects changed signatures/diagrams on OCR'd pages instead of returning OK / 0!
              return {
                ...p,
                runs: ocrPage.runs,
                extractor: "tesseract-ocr" as const,
                ocrMetadata: ocrPage.ocrMetadata,
              };
            }),
          };
        }

        if (targetB.length > 0 && !controller.signal.aborted) {
          const ocrMapB = await options.ocrAdapter.ocrPages(pdfB, targetB, {
            lang: options.ocrLang ?? "eng",
            dpi: options.ocrDpi ?? 144,
            signal: controller.signal,
            onProgress: (c) => {
              reportProgress?.("ocr", 0.3 + ((ocrDone + c) / Math.max(1, totalOcr)) * 0.25);
            },
          });
          geomB = {
            ...geomB,
            pages: geomB.pages.map((p) => {
              const ocrPage = ocrMapB.get(p.pageIndex);
              if (!ocrPage) return p;
              return {
                ...p,
                runs: ocrPage.runs,
                extractor: "tesseract-ocr" as const,
                ocrMetadata: ocrPage.ocrMetadata,
              };
            }),
          };
        }

        if (controller.signal.aborted) {
          return buildTerminalReport({
            status: timedOut ? "BUDGET_EXCEEDED" : "CANCELLED",
            extractorName: "tesseract-ocr",
            durationMs: Date.now() - startedAt,
            pagesA: geomA.pages.length,
            pagesB: geomB.pages.length,
            docAHash,
            docBHash,
            formatA: "pdf",
            formatB: "pdf",
            issues: [
              {
                code: timedOut ? "BUDGET_EXCEEDED" : "CANCELLED",
                side: "A",
                pages: [],
                message: timedOut
                  ? `OCR exceeded timeoutMs budget (${options.limits?.timeoutMs}ms).`
                  : "Comparison cancelled during OCR.",
              },
            ],
            effectiveOptions,
          });
        }
      }
    }

    return compareDocumentGeometries(geomA, geomB, {
      ...options,
      extractorName: usedOcr ? "tesseract-ocr" : extractor.name,
      startedAt,
      docAHash,
      docBHash,
      formatA: "pdf",
      formatB: "pdf",
    });
  } finally {
    if (timer) clearTimeout(timer);
    if (options.signal) options.signal.removeEventListener("abort", onCallerAbort);
  }
}
