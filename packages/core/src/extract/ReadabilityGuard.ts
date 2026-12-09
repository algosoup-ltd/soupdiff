import type {
  DocumentGeometry,
  PageCoverageRecord,
  ReadabilityIssue,
} from "../types/index.js";

export const MIN_CHARS_PER_TEXT_PAGE = 15;
/** Full-page scan (>78% width & height) with only sparse stamp/Bates text (<180 chars) cannot certify FULL coverage. */
export const MAX_STAMP_OVERLAY_CHARS = 180;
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
 * Evaluates EVERY page of a document individually so:
 * - Minority scanned annexes (<50% of pages) escalate to PARTIAL.
 * - Full-page scans bearing sparse digital stamps ("CONFIDENTIAL EXHIBIT") cannot pass as FULL.
 * - OCR pages that dropped low-confidence words or yielded low mean confidence escalate to PARTIAL/UNREADABLE.
 * - Skipped embedded visuals escalate to PARTIAL.
 */
export function evaluateDocumentCoverage(
  doc: DocumentGeometry,
  side: "A" | "B",
  extraSkippedVisualPages?: ReadonlySet<number>,
): CoverageEvaluation {
  const records: PageCoverageRecord[] = [];
  const scannedLowTextPages: number[] = [];
  const stampedScanPages: number[] = [];
  const ocrUnreadablePages: number[] = [];
  const ocrDegradedPages: number[] = [];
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
      const droppedWords = page.ocrMetadata?.droppedWordCount ?? 0;

      if (
        charCount < MIN_CHARS_PER_TEXT_PAGE ||
        (meanConf !== undefined && meanConf < MIN_OCR_UNREADABLE_CONFIDENCE)
      ) {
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

      if (
        (meanConf !== undefined && meanConf < MIN_OCR_FULL_CONFIDENCE) ||
        droppedWords > 0 ||
        skippedVisualCount > 0
      ) {
        if ((meanConf !== undefined && meanConf < MIN_OCR_FULL_CONFIDENCE) || droppedWords > 0) {
          ocrDegradedPages.push(pageNum);
        }
        if (skippedVisualCount > 0) {
          skippedVisualPages.push(pageNum);
        }
        const reasons: string[] = [];
        if (droppedWords > 0) {
          reasons.push(`${droppedWords} low-confidence OCR word(s) discarded (< 30% confidence)`);
        }
        if (meanConf !== undefined && meanConf < MIN_OCR_FULL_CONFIDENCE) {
          reasons.push(`mean OCR confidence ${meanConf.toFixed(1)}% < ${MIN_OCR_FULL_CONFIDENCE}%`);
        }
        if (skippedVisualCount > 0) {
          reasons.push(`${skippedVisualCount} visual region(s) uncompared`);
        }
        records.push({
          side,
          page: pageNum,
          status: "PARTIAL",
          extractor,
          charCount,
          meanOcrConfidence: meanConf,
          lowConfidenceWordCount: lowConfWords + droppedWords,
          skippedVisualCount,
          reason: `${reasons.join("; ")}.`,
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
    const hasDominantFullPageImage = [...page.imageRects, ...page.images.map((i) => i.rect)].some(
      (r) =>
        r.x1 - r.x0 >= page.width * 0.78 &&
        r.y1 - r.y0 >= page.height * 0.78,
    );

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

    // Astra #3: A full-page scan carrying only a small digital Bates/confidential stamp
    // clears 15 chars while its scanned raster body is completely uncompared.
    if (hasDominantFullPageImage && charCount < MAX_STAMP_OVERLAY_CHARS) {
      stampedScanPages.push(pageNum);
      unreadablePageIndices.push(page.pageIndex);
      records.push({
        side,
        page: pageNum,
        status: "PARTIAL",
        extractor,
        charCount,
        skippedVisualCount: Math.max(1, skippedVisualCount),
        reason: `Dominant full-page raster image with only ${charCount} overlay characters (likely stamped scan requiring OCR).`,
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
  const allScanPages = [...new Set([...scannedLowTextPages, ...stampedScanPages])].sort((a, b) => a - b);
  if (allScanPages.length > 0) {
    issues.push({
      code: "SCANNED_LOW_TEXT_LAYER",
      side,
      pages: allScanPages,
      message: `Document ${side} has ${allScanPages.length}/${doc.pages.length} scanned or image-dominant page(s) (pages ${allScanPages.join(", ")}). Enable local OCR for complete text comparison.`,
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
  if (ocrDegradedPages.length > 0) {
    issues.push({
      code: "OCR_EMPTY_OR_LOW_CONFIDENCE",
      side,
      pages: ocrDegradedPages,
      message: `Document ${side} OCR had degraded confidence or discarded low-confidence words on page(s) ${ocrDegradedPages.join(", ")}. Review manually.`,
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
    doc.pages.length > 0 &&
    records.every((r) => r.status === "UNREADABLE");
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
