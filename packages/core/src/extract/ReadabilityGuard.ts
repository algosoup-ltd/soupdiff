import type {
  DocumentGeometry,
  PageCoverageRecord,
  ReadabilityIssue,
} from "../types/index.js";

export const MIN_CHARS_PER_TEXT_PAGE = 15;
export const MIN_OCR_UNREADABLE_CONFIDENCE = 40;
export const MIN_OCR_FULL_CONFIDENCE = 60;

export interface CoverageEvaluation {
  records: PageCoverageRecord[];
  issues: ReadabilityIssue[];
  unreadablePageIndices: number[]; // 0-based
  allUnreadable: boolean;
  hasPartialCoverage: boolean;
}

/**
 * V2 Per-Page Coverage & Fail-Closed Readability Guard:
 * Evaluates EVERY page of a document individually so a minority scanned annex,
 * empty/low-confidence OCR output, or skipped image region can NEVER silently pass as "OK / 0 findings".
 */
export function evaluateDocumentCoverage(
  doc: DocumentGeometry,
  side: "A" | "B",
  extraSkippedVisualPages?: ReadonlySet<number>,
): CoverageEvaluation {
  const records: PageCoverageRecord[] = [];
  const scannedLowTextPages: number[] = [];
  const ocrUnreadablePages: number[] = [];
  const ocrLowConfPages: number[] = [];
  const skippedVisualPages: number[] = [];
  const unreadablePageIndices: number[] = [];

  for (const page of doc.pages) {
    const pageNum = page.pageIndex + 1;
    const extractor = page.extractor ?? doc.extractor;
    const charCount = page.runs.reduce(
      (sum, r) => sum + r.text.replace(/\s+/g, "").length,
      0,
    );
    const skippedVisualCount =
      (page.skippedVisualCount ?? 0) +
      page.images.filter((img) => img.extractionSkipped).length +
      (extraSkippedVisualPages?.has(page.pageIndex) ? 1 : 0);

    if (extractor === "tesseract-ocr") {
      const meanConf = page.ocrMetadata?.meanConfidence;
      const lowConfWords = page.ocrMetadata?.lowConfidenceWordCount ?? 0;

      if (charCount < MIN_CHARS_PER_TEXT_PAGE || (meanConf !== undefined && meanConf < MIN_OCR_UNREADABLE_CONFIDENCE)) {
        ocrUnreadablePages.push(pageNum);
        unreadablePageIndices.push(page.pageIndex);
        records.push({
          side,
          page: pageNum,
          status: "UNREADABLE",
          extractor,
          charCount,
          meanOcrConfidence: meanConf,
          lowConfidenceWordCount: lowConfWords,
          skippedVisualCount,
          reason:
            charCount < MIN_CHARS_PER_TEXT_PAGE
              ? `OCR yielded only ${charCount} readable characters (< ${MIN_CHARS_PER_TEXT_PAGE} minimum).`
              : `OCR mean confidence ${meanConf?.toFixed(1)}% is below readable threshold (${MIN_OCR_UNREADABLE_CONFIDENCE}%).`,
        });
        continue;
      }

      if ((meanConf !== undefined && meanConf < MIN_OCR_FULL_CONFIDENCE) || skippedVisualCount > 0) {
        if (meanConf !== undefined && meanConf < MIN_OCR_FULL_CONFIDENCE) {
          ocrLowConfPages.push(pageNum);
        }
        if (skippedVisualCount > 0) {
          skippedVisualPages.push(pageNum);
        }
        records.push({
          side,
          page: pageNum,
          status: "PARTIAL",
          extractor,
          charCount,
          meanOcrConfidence: meanConf,
          lowConfidenceWordCount: lowConfWords,
          skippedVisualCount,
          reason:
            skippedVisualCount > 0
              ? `${skippedVisualCount} visual region(s) could not be compared.`
              : `OCR mean confidence ${meanConf?.toFixed(1)}% is degraded (< ${MIN_OCR_FULL_CONFIDENCE}%).`,
        });
        continue;
      }

      records.push({
        side,
        page: pageNum,
        status: "OCR_ASSISTED",
        extractor,
        charCount,
        meanOcrConfidence: meanConf,
        lowConfidenceWordCount: lowConfWords,
        skippedVisualCount: 0,
      });
      continue;
    }

    // Digital / OOXML page evaluation.
    const hasVisualPaint =
      page.imageRects.length > 0 || page.images.length > 0 || page.segments.length >= 4;

    if (charCount < MIN_CHARS_PER_TEXT_PAGE && hasVisualPaint) {
      scannedLowTextPages.push(pageNum);
      unreadablePageIndices.push(page.pageIndex);
      records.push({
        side,
        page: pageNum,
        status: "UNREADABLE",
        extractor,
        charCount,
        skippedVisualCount,
        reason: `Low text layer (${charCount} chars) with embedded raster/vector artwork — likely scanned page requiring OCR.`,
      });
      continue;
    }

    if (skippedVisualCount > 0) {
      skippedVisualPages.push(pageNum);
      records.push({
        side,
        page: pageNum,
        status: "PARTIAL",
        extractor,
        charCount,
        skippedVisualCount,
        reason: `${skippedVisualCount} embedded image region(s) lacked decoded luminance data and could not be visually compared.`,
      });
      continue;
    }

    records.push({
      side,
      page: pageNum,
      status: "FULL",
      extractor,
      charCount,
      skippedVisualCount: 0,
    });
  }

  const issues: ReadabilityIssue[] = [];
  if (scannedLowTextPages.length > 0) {
    issues.push({
      code: "SCANNED_LOW_TEXT_LAYER",
      side,
      pages: scannedLowTextPages,
      message: `Document ${side} has ${scannedLowTextPages.length}/${doc.pages.length} scanned/low-text page(s) (pages ${scannedLowTextPages.join(", ")}). Enable local OCR for complete text comparison.`,
    });
  }
  if (ocrUnreadablePages.length > 0) {
    issues.push({
      code: "OCR_EMPTY_OR_LOW_CONFIDENCE",
      side,
      pages: ocrUnreadablePages,
      message: `Document ${side} OCR failed to extract reliable text on page(s) ${ocrUnreadablePages.join(", ")} (< ${MIN_CHARS_PER_TEXT_PAGE} chars or < ${MIN_OCR_UNREADABLE_CONFIDENCE}% confidence).`,
    });
  }
  if (ocrLowConfPages.length > 0) {
    issues.push({
      code: "OCR_EMPTY_OR_LOW_CONFIDENCE",
      side,
      pages: ocrLowConfPages,
      message: `Document ${side} OCR produced degraded confidence (< ${MIN_OCR_FULL_CONFIDENCE}%) on page(s) ${ocrLowConfPages.join(", ")}. Review manually.`,
    });
  }
  if (skippedVisualPages.length > 0) {
    issues.push({
      code: "VISUAL_REGION_SKIPPED",
      side,
      pages: skippedVisualPages,
      message: `Document ${side} had uncomparable visual region(s) (missing pixel/luminance data) on page(s) ${skippedVisualPages.join(", ")}.`,
    });
  }

  const allUnreadable =
    doc.pages.length > 0 && unreadablePageIndices.length === doc.pages.length;
  const hasPartialCoverage =
    !allUnreadable &&
    records.some((r) => r.status === "UNREADABLE" || r.status === "PARTIAL");

  return {
    records,
    issues,
    unreadablePageIndices,
    allUnreadable,
    hasPartialCoverage,
  };
}

/** Backwards-compatible wrapper returning all per-page readability issues. */
export function checkReadability(
  doc: DocumentGeometry,
  side: "A" | "B",
): ReadabilityIssue[] {
  return evaluateDocumentCoverage(doc, side).issues;
}
