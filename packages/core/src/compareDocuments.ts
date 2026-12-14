import { sha256Hex } from "./crypto/sha256.js";
import { diffParagraphBlocks } from "./diff/BlockAligner.js";
import { diffTables } from "./diff/TableDiffer.js";
import { PdfExtractionError, type PdfExtractor } from "./extract/PdfExtractor.js";
import { PdfJsExtractor } from "./extract/PdfJsExtractor.js";
import { evaluateDocumentCoverage } from "./extract/ReadabilityGuard.js";
import { detectJointTwoColumnGutter } from "./layout/ColumnSegmenter.js";
import { filterRepeatingMargins } from "./layout/MarginBandFilter.js";
import { stitchParagraphs } from "./layout/ParagraphStitcher.js";
import { detectBorderlessTables } from "./layout/BorderlessTableDetector.js";
import { detectTables } from "./layout/TableDetector.js";
import { stitchSplitTables } from "./layout/TableStitcher.js";
import { extractDocxWithMeta } from "./ooxml/docx/DocxExtractor.js";
import { comparePptxDecks } from "./ooxml/pptx/PptxDiffer.js";
import { detectDocumentFormat } from "./ooxml/zipXml.js";
import type {
  CompareOptions,
  DocumentFormat,
  DocumentRedlineReport,
  LogicalDocument,
  PageCoverageRecord,
  ParagraphBlock,
  RedlineFinding,
  TableBlock,
} from "./types/index.js";
import {
  applyPolicyFilters,
  assignDeterministicFindingIds,
  buildTerminalReport,
  comparePdfs,
  SOUPDIFF_VERSION,
} from "./index.js";

function splitLogicalBlocks(doc: LogicalDocument): {
  paragraphs: ParagraphBlock[];
  tables: TableBlock[];
} {
  const paragraphs: ParagraphBlock[] = [];
  const tables: TableBlock[] = [];
  for (const b of doc.blocks) {
    if (b.kind === "paragraph") paragraphs.push(b);
    else tables.push(b);
  }
  return { paragraphs, tables };
}

async function pdfToLogicalDocument(
  bytes: Uint8Array,
  side: "A" | "B",
  options: CompareOptions & { extractor?: PdfExtractor },
): Promise<{
  doc: LogicalDocument;
  pageDims: Array<{ pageIndex: number; width: number; height: number }>;
  coverage: PageCoverageRecord[];
  issues: DocumentRedlineReport["readabilityIssues"];
  allUnreadable: boolean;
}> {
  const extractor = options.extractor ?? new PdfJsExtractor();
  let geom = await extractor.extract(bytes, {
    password: side === "A" ? options.passwords?.a : options.passwords?.b,
    signal: options.signal,
    maxPages: options.limits?.maxPages,
  });
  let cov = evaluateDocumentCoverage(geom, side);

  // Astra #13: Wire selective PDF-side OCR into cross-format DOCX <-> scanned PDF comparisons!
  const ocrMode = options.ocrMode ?? "off";
  if (ocrMode !== "off" && options.ocrAdapter) {
    const targetIndices =
      ocrMode === "force"
        ? geom.pages.map((p) => p.pageIndex)
        : cov.unreadablePageIndices;
    if (targetIndices.length > 0 && !options.signal?.aborted) {
      const ocrMap = await options.ocrAdapter.ocrPages(bytes, targetIndices, {
        lang: options.ocrLang ?? "eng",
        dpi: options.ocrDpi ?? 144,
        signal: options.signal,
      });
      geom = {
        ...geom,
        pages: geom.pages.map((p) => {
          const ocrPage = ocrMap.get(p.pageIndex);
          if (!ocrPage) return p;
          return {
            ...p,
            runs: ocrPage.runs,
            extractor: "tesseract-ocr" as const,
            ocrMetadata: ocrPage.ocrMetadata,
          };
        }),
      };
      cov = evaluateDocumentCoverage(geom, side);
    }
  }

  const unreadableSet = new Set(cov.unreadablePageIndices);
  const readablePages = geom.pages.filter((p) => !unreadableSet.has(p.pageIndex));

  const suppressMargins = options.suppressMargins ?? true;
  const filtered = suppressMargins
    ? filterRepeatingMargins(readablePages, side)
    : { pages: readablePages, ignoredPaginationNoiseItems: 0, suppressedRecords: [] };
  const bordered = detectTables(filtered.pages);
  const borderless = detectBorderlessTables(filtered.pages, bordered.consumedRuns);
  const consumed = new Set([...bordered.consumedRuns, ...borderless.consumedRuns]);
  const stitchedTables = stitchSplitTables(
    [...bordered.tables, ...borderless.tables],
    filtered.pages,
  );
  const gutter = detectJointTwoColumnGutter(filtered.pages, filtered.pages, consumed);
  const paras = stitchParagraphs(filtered.pages, consumed, gutter);

  const pdfImagePages = geom.pages
    .filter((p) => p.images.some((img) => img.rect.x1 - img.rect.x0 >= 24 && img.rect.y1 - img.rect.y0 >= 16))
    .map((p) => p.pageIndex + 1);
  const extraIssues = [...cov.issues];
  if (pdfImagePages.length > 0) {
    extraIssues.push({
      code: "VISUAL_REGION_SKIPPED",
      side,
      pages: pdfImagePages,
      message: `Cross-format PDF side (${side}) contains embedded image(s) on page(s) ${pdfImagePages.join(", ")} that cannot be visually SSIM-compared against DOCX.`,
    });
  }
  const adjustedCoverage = cov.records.map((rec) =>
    pdfImagePages.includes(rec.page) && rec.status === "FULL"
      ? { ...rec, status: "PARTIAL" as const, skippedVisualCount: Math.max(1, rec.skippedVisualCount) }
      : rec,
  );

  return {
    doc: {
      pagesCount: geom.pages.length,
      blocks: [...paras, ...stitchedTables],
      ignoredPaginationNoiseItems: filtered.ignoredPaginationNoiseItems,
    },
    pageDims: geom.pages.map((p) => ({
      pageIndex: p.pageIndex,
      width: p.width,
      height: p.height,
    })),
    coverage: adjustedCoverage,
    issues: extraIssues,
    allUnreadable: cov.allUnreadable,
  };
}

function compareLogicalDocuments(
  docA: LogicalDocument,
  docB: LogicalDocument,
  meta: {
    docAHash: string;
    docBHash: string;
    formatA: DocumentFormat;
    formatB: DocumentFormat;
    coverageA: PageCoverageRecord[];
    coverageB: PageCoverageRecord[];
    pageDimsA?: Array<{ pageIndex: number; width: number; height: number }>;
    pageDimsB?: Array<{ pageIndex: number; width: number; height: number }>;
    issues: DocumentRedlineReport["readabilityIssues"];
    startedAt: number;
    options: CompareOptions;
  },
): DocumentRedlineReport {
  const { paragraphs: parasA, tables: tablesA } = splitLogicalBlocks(docA);
  const { paragraphs: parasB, tables: tablesB } = splitLogicalBlocks(docB);

  const tableFindings = diffTables(tablesA, tablesB, meta.options.policy);
  const {
    findings: paraFindings,
    syncAnchors,
    renumberedClauses,
  } = diffParagraphBlocks(parasA, parasB, meta.options.policy);

  const pagesAForPolicy =
    meta.pageDimsA ??
    Array.from({ length: docA.pagesCount }, (_, i) => ({
      pageIndex: i,
      width: 595,
      height: 842,
    }));
  const pagesBForPolicy =
    meta.pageDimsB ??
    Array.from({ length: docB.pagesCount }, (_, i) => ({
      pageIndex: i,
      width: 595,
      height: 842,
    }));
  const filteredCombined = applyPolicyFilters(
    [...tableFindings, ...paraFindings],
    pagesAForPolicy,
    pagesBForPolicy,
    meta.options.policy,
  );

  const combined = filteredCombined.sort(
    (x, y) =>
      (x.boxesB[0]?.page ?? x.boxesA[0]?.page ?? 9999) -
        (y.boxesB[0]?.page ?? y.boxesA[0]?.page ?? 9999) ||
      (x.boxesB[0]?.rect[1] ?? x.boxesA[0]?.rect[1] ?? 0) -
        (y.boxesB[0]?.rect[1] ?? y.boxesA[0]?.rect[1] ?? 0),
  );

  const findings: RedlineFinding[] = assignDeterministicFindingIds(combined);
  const allCoverage = [...meta.coverageA, ...meta.coverageB];
  const hasPartial =
    meta.issues.length > 0 ||
    allCoverage.some((c) => c.status === "PARTIAL" || c.status === "UNREADABLE");

  const crossFormat = meta.formatA !== meta.formatB;

  return {
    schemaVersion: "1.0",
    engine: {
      name: "soupdiff",
      version: SOUPDIFF_VERSION,
      extractor: meta.formatA === "docx" && meta.formatB === "docx" ? "docx-ooxml" : "pdfjs",
      durationMs: Math.max(1, Date.now() - meta.startedAt),
    },
    docAHash: meta.docAHash,
    docBHash: meta.docBHash,
    formatA: meta.formatA,
    formatB: meta.formatB,
    conversionProvenance: {
      mode: crossFormat ? "native-ir" : "native",
      formatA: meta.formatA,
      formatB: meta.formatB,
      ...(crossFormat
        ? {
            notes: [
              "Compared negotiated DOCX directly against PDF via shared LogicalDocument IR (zero cloud conversion, zero LibreOffice required).",
            ],
          }
        : {}),
    },
    status: hasPartial ? "PARTIAL" : "OK",
    readabilityIssues: meta.issues,
    coverage: allCoverage,
    suppressedMargins: [],
    effectiveOptions: {
      suppressMargins: meta.options.suppressMargins ?? true,
      ocrMode: meta.options.ocrMode ?? "off",
      policyApplied: Boolean(meta.options.policy),
    },
    summary: {
      pagesA: docA.pagesCount,
      pagesB: docB.pagesCount,
      highRiskChanges: findings.filter((f) => f.severity === "HIGH").length,
      substantiveTextChanges: findings.filter(
        (f) => f.location === "PROSE" && f.operation !== "MOVE" && f.operation !== "RENUMBER",
      ).length,
      tableChanges: findings.filter(
        (f) =>
          f.location === "TABLE_HEADER" ||
          f.location === "TABLE_CELL" ||
          f.location === "TABLE_ROW" ||
          f.location === "TABLE_WHOLE",
      ).length,
      movedClauses: findings.filter((f) => f.operation === "MOVE").length,
      renumberedClauses,
      marginChanges: 0,
      visualChanges: 0,
      slideChanges: 0,
      duplicateBuildUpSlides: 0,
      ignoredPaginationNoiseItems:
        docA.ignoredPaginationNoiseItems + docB.ignoredPaginationNoiseItems,
      unreadablePagesA: meta.coverageA.filter((c) => c.status === "UNREADABLE").length,
      unreadablePagesB: meta.coverageB.filter((c) => c.status === "UNREADABLE").length,
    },
    syncAnchors,
    findings,
  };
}

/**
 * Unified zero-upload multi-format document comparison entry point supporting:
 * - PDF ↔ PDF (digital + selective local OCR)
 * - PowerPoint `.pptx` ↔ `.pptx` (with incremental build-up slide detection)
 * - Word `.docx` ↔ `.docx` (with Track Changes accept/reject modes)
 * - Cross-format `.docx` ↔ `.pdf` execution-copy verification (zero LibreOffice required!)
 */
export async function compareDocuments(
  bytesA: Uint8Array,
  bytesB: Uint8Array,
  options: CompareOptions & { extractor?: PdfExtractor } = {},
): Promise<DocumentRedlineReport> {
  const startedAt = Date.now();
  const docAHash = sha256Hex(bytesA);
  const docBHash = sha256Hex(bytesB);
  const effectiveOptions: DocumentRedlineReport["effectiveOptions"] = {
    suppressMargins: options.suppressMargins ?? true,
    ocrMode: options.ocrMode ?? "off",
    policyApplied: Boolean(options.policy),
  };

  // Astra #17: Enforce AbortSignal and maxFileBytes BEFORE inflating any OOXML ZIP archive!
  if (options.signal?.aborted) {
    return buildTerminalReport({
      status: "CANCELLED",
      extractorName: "pdfjs",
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
  const maxFileBytes = options.limits?.maxFileBytes;
  if (
    maxFileBytes !== undefined &&
    (bytesA.byteLength > maxFileBytes || bytesB.byteLength > maxFileBytes)
  ) {
    return buildTerminalReport({
      status: "BUDGET_EXCEEDED",
      extractorName: "pdfjs",
      durationMs: Date.now() - startedAt,
      pagesA: 0,
      pagesB: 0,
      docAHash,
      docBHash,
      formatA: "pdf",
      formatB: "pdf",
      issues: [
        ...(bytesA.byteLength > maxFileBytes
          ? [{ code: "BUDGET_EXCEEDED" as const, side: "A" as const, pages: [], message: `Document A (${bytesA.byteLength} bytes) exceeds maxFileBytes (${maxFileBytes}).` }]
          : []),
        ...(bytesB.byteLength > maxFileBytes
          ? [{ code: "BUDGET_EXCEEDED" as const, side: "B" as const, pages: [], message: `Document B (${bytesB.byteLength} bytes) exceeds maxFileBytes (${maxFileBytes}).` }]
          : []),
      ],
      effectiveOptions,
    });
  }

  const formatA = detectDocumentFormat(bytesA);
  const formatB = detectDocumentFormat(bytesB);

  if (!formatA || !formatB) {
    return buildTerminalReport({
      status: "UNREADABLE",
      extractorName: "pdfjs",
      durationMs: Date.now() - startedAt,
      pagesA: 0,
      pagesB: 0,
      docAHash,
      docBHash,
      formatA: formatA ?? "pdf",
      formatB: formatB ?? "pdf",
      issues: [
        ...(!formatA
          ? [{ code: "CORRUPT_PDF" as const, side: "A" as const, pages: [], message: "Unrecognised or corrupt document format (expected PDF, DOCX, or PPTX)." }]
          : []),
        ...(!formatB
          ? [{ code: "CORRUPT_PDF" as const, side: "B" as const, pages: [], message: "Unrecognised or corrupt document format (expected PDF, DOCX, or PPTX)." }]
          : []),
      ],
      effectiveOptions,
    });
  }

  // 1. PDF ↔ PDF
  if (formatA === "pdf" && formatB === "pdf") {
    return comparePdfs(bytesA, bytesB, options);
  }

  // 2. PPTX ↔ PPTX
  if (formatA === "pptx" && formatB === "pptx") {
    try {
      return comparePptxDecks(bytesA, bytesB, options);
    } catch (err) {
      return buildTerminalReport({
        status: "UNREADABLE",
        extractorName: "pptx-ooxml",
        durationMs: Date.now() - startedAt,
        pagesA: 0,
        pagesB: 0,
        docAHash,
        docBHash,
        formatA: "pptx",
        formatB: "pptx",
        issues: [
          {
            code: "CORRUPT_OOXML",
            side: "A",
            pages: [],
            message: err instanceof Error ? err.message : String(err),
          },
        ],
        effectiveOptions,
      });
    }
  }

  // 3. DOCX ↔ DOCX or Cross-Format DOCX ↔ PDF
  if (
    (formatA === "docx" || formatA === "pdf") &&
    (formatB === "docx" || formatB === "pdf")
  ) {
    try {
      let docA: LogicalDocument;
      let covA: PageCoverageRecord[];
      let pageDimsA: Array<{ pageIndex: number; width: number; height: number }> | undefined;
      let docB: LogicalDocument;
      let covB: PageCoverageRecord[];
      let pageDimsB: Array<{ pageIndex: number; width: number; height: number }> | undefined;
      const issues: DocumentRedlineReport["readabilityIssues"] = [];

      if (formatA === "docx") {
        const extracted = extractDocxWithMeta(bytesA, {
          trackedChangesMode: options.docxTrackedChangesMode,
        });
        docA = extracted.document;
        if (options.limits?.maxPages !== undefined && docA.pagesCount > options.limits.maxPages) {
          return buildTerminalReport({
            status: "BUDGET_EXCEEDED",
            extractorName: "docx-ooxml",
            durationMs: Date.now() - startedAt,
            pagesA: docA.pagesCount,
            pagesB: 0,
            docAHash,
            docBHash,
            formatA,
            formatB,
            issues: [{ code: "BUDGET_EXCEEDED", side: "A", pages: [], message: `DOCX A (${docA.pagesCount} pages) exceeds maxPages (${options.limits.maxPages}).` }],
            effectiveOptions,
          });
        }
        const hasUncovered = extracted.uncoveredMediaCount > 0;
        if (hasUncovered) {
          issues.push({
            code: "VISUAL_REGION_SKIPPED",
            side: "A",
            pages: [1],
            message: `DOCX A contains ${extracted.uncoveredMediaCount} embedded media asset(s) not visually SSIM-compared.`,
          });
        }
        covA = Array.from({ length: docA.pagesCount }, (_, idx) => ({
          side: "A" as const,
          page: idx + 1,
          status: hasUncovered ? ("PARTIAL" as const) : ("FULL" as const),
          extractor: "docx-ooxml" as const,
          charCount: docA.blocks.length * 10,
          skippedVisualCount: idx === 0 ? extracted.uncoveredMediaCount : 0,
        }));
      } else {
        const res = await pdfToLogicalDocument(bytesA, "A", options);
        if (res.allUnreadable) {
          return buildTerminalReport({
            status: "UNREADABLE",
            extractorName: "pdfjs",
            durationMs: Date.now() - startedAt,
            pagesA: res.doc.pagesCount,
            pagesB: 0,
            docAHash,
            docBHash,
            formatA,
            formatB,
            issues: res.issues,
            coverage: res.coverage,
            effectiveOptions,
          });
        }
        docA = res.doc;
        pageDimsA = res.pageDims;
        covA = res.coverage;
        issues.push(...res.issues);
      }

      if (formatB === "docx") {
        const extracted = extractDocxWithMeta(bytesB, {
          trackedChangesMode: options.docxTrackedChangesMode,
        });
        docB = extracted.document;
        if (options.limits?.maxPages !== undefined && docB.pagesCount > options.limits.maxPages) {
          return buildTerminalReport({
            status: "BUDGET_EXCEEDED",
            extractorName: "docx-ooxml",
            durationMs: Date.now() - startedAt,
            pagesA: docA.pagesCount,
            pagesB: docB.pagesCount,
            docAHash,
            docBHash,
            formatA,
            formatB,
            issues: [{ code: "BUDGET_EXCEEDED", side: "B", pages: [], message: `DOCX B (${docB.pagesCount} pages) exceeds maxPages (${options.limits.maxPages}).` }],
            effectiveOptions,
          });
        }
        const hasUncovered = extracted.uncoveredMediaCount > 0;
        if (hasUncovered) {
          issues.push({
            code: "VISUAL_REGION_SKIPPED",
            side: "B",
            pages: [1],
            message: `DOCX B contains ${extracted.uncoveredMediaCount} embedded media asset(s) not visually SSIM-compared.`,
          });
        }
        covB = Array.from({ length: docB.pagesCount }, (_, idx) => ({
          side: "B" as const,
          page: idx + 1,
          status: hasUncovered ? ("PARTIAL" as const) : ("FULL" as const),
          extractor: "docx-ooxml" as const,
          charCount: docB.blocks.length * 10,
          skippedVisualCount: idx === 0 ? extracted.uncoveredMediaCount : 0,
        }));
      } else {
        const res = await pdfToLogicalDocument(bytesB, "B", options);
        if (res.allUnreadable) {
          return buildTerminalReport({
            status: "UNREADABLE",
            extractorName: "pdfjs",
            durationMs: Date.now() - startedAt,
            pagesA: docA.pagesCount,
            pagesB: res.doc.pagesCount,
            docAHash,
            docBHash,
            formatA,
            formatB,
            issues: [...issues, ...res.issues],
            coverage: [...covA, ...res.coverage],
            effectiveOptions,
          });
        }
        docB = res.doc;
        pageDimsB = res.pageDims;
        covB = res.coverage;
        issues.push(...res.issues);
      }

      return compareLogicalDocuments(docA, docB, {
        docAHash,
        docBHash,
        formatA,
        formatB,
        coverageA: covA,
        coverageB: covB,
        pageDimsA,
        pageDimsB,
        issues,
        startedAt,
        options,
      });
    } catch (err) {
      const code =
        err instanceof PdfExtractionError ? err.code : ("CORRUPT_OOXML" as const);
      return buildTerminalReport({
        status: "UNREADABLE",
        extractorName: formatA === "docx" ? "docx-ooxml" : "pdfjs",
        durationMs: Date.now() - startedAt,
        pagesA: 0,
        pagesB: 0,
        docAHash,
        docBHash,
        formatA,
        formatB,
        issues: [{ code, side: "A", pages: [], message: err instanceof Error ? err.message : String(err) }],
        effectiveOptions,
      });
    }
  }

  return buildTerminalReport({
    status: "UNREADABLE",
    extractorName: "pdfjs",
    durationMs: Date.now() - startedAt,
    pagesA: 0,
    pagesB: 0,
    docAHash,
    docBHash,
    formatA,
    formatB,
    issues: [
      {
        code: "CORRUPT_OOXML",
        side: "A",
        pages: [],
        message: `Unsupported cross-format pair (${formatA} vs ${formatB}). Supported: PDF↔PDF, PPTX↔PPTX, DOCX↔DOCX, and DOCX↔PDF.`,
      },
    ],
    effectiveOptions,
  });
}
