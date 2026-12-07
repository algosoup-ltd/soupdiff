import type { DocumentGeometry, ReadabilityIssue } from "../types/index.js";

const MIN_CHARS_PER_TEXT_PAGE = 15;

/**
 * V2 Readability Guard: detects image-only scanned PDFs with near-zero text layer
 * so soupdiff never falsely reports "0 changes" on unreadable documents.
 */
export function checkReadability(
  doc: DocumentGeometry,
  side: "A" | "B",
): ReadabilityIssue[] {
  const lowTextPages: number[] = [];

  for (const page of doc.pages) {
    const charCount = page.runs.reduce(
      (sum, r) => sum + r.text.replace(/\s+/g, "").length,
      0,
    );
    const hasVisualPaint = page.imageRects.length > 0 || page.segments.length >= 4;
    if (charCount < MIN_CHARS_PER_TEXT_PAGE && hasVisualPaint) {
      lowTextPages.push(page.pageIndex + 1);
    }
  }

  if (lowTextPages.length === 0) {
    return [];
  }

  // Flag as unreadable when >= 50% of pages lack an embedded text layer.
  if (lowTextPages.length >= Math.ceil(doc.pages.length * 0.5)) {
    return [
      {
        code: "SCANNED_LOW_TEXT_LAYER",
        side,
        pages: lowTextPages,
        message: `Document ${side} appears to be a scanned/image-only PDF (${lowTextPages.length}/${doc.pages.length} pages have no embedded text layer: pages ${lowTextPages.join(", ")}). OCR is required before reliable text comparison.`,
      },
    ];
  }

  return [];
}
