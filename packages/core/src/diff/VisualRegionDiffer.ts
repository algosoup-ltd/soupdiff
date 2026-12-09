import type {
  ExtractedImageRegion,
  PageBox,
  PageGeometry,
  RedlineFinding,
  SeamAnchor,
} from "../types/index.js";

interface IndexedVisual {
  pageIndex: number;
  image: ExtractedImageRegion;
  widthPt: number;
  heightPt: number;
  aspect: number;
  nearbyLabel: string;
  isSignatureOrSeal: boolean;
}

const SIG_SEAL_RE = /\b(sign(?:ature|ed)?|director|seal|stamp|witness|executed|authorised|authorized|partner)\b/i;

/**
 * Computes structural similarity (SSIM) over two 16x16 downsampled luminance grids
 * in 4x4 overlapping/non-overlapping 4x4 tiles, returning [0..1] (1.0 = identical).
 */
export function computeGridSsim(a: number[], b: number[]): number {
  if (a.length !== b.length || a.length === 0) return 0;
  const C1 = (0.01 * 255) ** 2;
  const C2 = (0.03 * 255) ** 2;

  const size = Math.round(Math.sqrt(a.length));
  const tile = 4;
  let tileSum = 0;
  let tileCount = 0;

  for (let ty = 0; ty < size; ty += tile) {
    for (let tx = 0; tx < size; tx += tile) {
      let meanA = 0;
      let meanB = 0;
      let n = 0;
      for (let dy = 0; dy < tile && ty + dy < size; dy++) {
        for (let dx = 0; dx < tile && tx + dx < size; dx++) {
          const idx = (ty + dy) * size + (tx + dx);
          meanA += a[idx]!;
          meanB += b[idx]!;
          n++;
        }
      }
      meanA /= n;
      meanB /= n;

      let varA = 0;
      let varB = 0;
      let cov = 0;
      for (let dy = 0; dy < tile && ty + dy < size; dy++) {
        for (let dx = 0; dx < tile && tx + dx < size; dx++) {
          const idx = (ty + dy) * size + (tx + dx);
          const da = a[idx]! - meanA;
          const db = b[idx]! - meanB;
          varA += da * da;
          varB += db * db;
          cov += da * db;
        }
      }
      varA /= n;
      varB /= n;
      cov /= n;

      const num = (2 * meanA * meanB + C1) * (2 * cov + C2);
      const den = (meanA * meanA + meanB * meanB + C1) * (varA + varB + C2);
      tileSum += den > 0 ? num / den : 1;
      tileCount++;
    }
  }

  return Math.max(0, Math.min(1, tileCount > 0 ? tileSum / tileCount : 1));
}

function collectVisuals(pages: PageGeometry[]): IndexedVisual[] {
  const out: IndexedVisual[] = [];
  for (const page of pages) {
    for (const img of page.images) {
      const widthPt = img.rect.x1 - img.rect.x0;
      const heightPt = img.rect.y1 - img.rect.y0;
      // Ignore tiny 1x1 spacers or full-page background washes (> 88% of page).
      if (widthPt < 24 || heightPt < 16) continue;
      if (widthPt > page.width * 0.88 && heightPt > page.height * 0.88) continue;

      // Gather nearby caption/label text within 52pt vertically and overlapping horizontally.
      const nearRuns = page.runs
        .filter(
          (r) =>
            r.rect.x1 >= img.rect.x0 - 40 &&
            r.rect.x0 <= img.rect.x1 + 40 &&
            r.rect.y0 >= img.rect.y0 - 48 &&
            r.rect.y1 <= img.rect.y1 + 52,
        )
        .sort((a, b) => a.rect.y0 - b.rect.y0 || a.rect.x0 - b.rect.x0);
      const nearbyLabel = nearRuns
        .map((r) => r.text.trim())
        .filter(Boolean)
        .join(" ")
        .slice(0, 72);

      out.push({
        pageIndex: page.pageIndex,
        image: img,
        widthPt,
        heightPt,
        aspect: widthPt / Math.max(1, heightPt),
        nearbyLabel,
        isSignatureOrSeal: SIG_SEAL_RE.test(nearbyLabel),
      });
    }
  }
  return out;
}

function visualToBox(v: IndexedVisual): PageBox {
  return {
    page: v.pageIndex + 1,
    rect: [v.image.rect.x0, v.image.rect.y0, v.image.rect.x1, v.image.rect.y1],
  };
}

function labelOverlap(a: string, b: string): number {
  const wA = new Set(a.toLowerCase().split(/\W+/).filter((w) => w.length > 2));
  const wB = new Set(b.toLowerCase().split(/\W+/).filter((w) => w.length > 2));
  if (wA.size === 0 || wB.size === 0) return 0;
  let inter = 0;
  for (const w of wA) if (wB.has(w)) inter++;
  return (2 * inter) / (wA.size + wB.size);
}

export interface VisualDiffResult {
  findings: Omit<RedlineFinding, "id" | "displayIndex">[];
  /** 0-based page indices where a matched image lacked luminance data and could not be SSIM-compared. */
  skippedPagesA: Set<number>;
  skippedPagesB: Set<number>;
}

/**
 * V1 Localised Visual Region Differ:
 * Pairs embedded raster figures, wet-ink signatures, corporate seals, and charts across v1 and v2
 * by caption/label context and aspect ratio (immune to cross-page reflow!), then computes local
 * SSIM over 16x16 luminance grids. Any matched visual missing luminance data is surfaced in
 * `skippedPagesA`/`skippedPagesB` so the report escalates to PARTIAL instead of silently passing.
 */
export function diffVisualRegions(
  pagesA: PageGeometry[],
  pagesB: PageGeometry[],
): VisualDiffResult {
  const skippedPagesA = new Set<number>();
  const skippedPagesB = new Set<number>();
  const visA = collectVisuals(pagesA);
  const visB = collectVisuals(pagesB);
  if (visA.length === 0 && visB.length === 0) {
    return { findings: [], skippedPagesA, skippedPagesB };
  }

  const matchedA = new Set<number>();
  const matchedB = new Set<number>();
  const pairs: Array<{ a: IndexedVisual; b: IndexedVisual }> = [];

  // Score candidate pairs by nearby caption match + aspect-ratio compatibility + relative position.
  const cands: Array<{ i: number; j: number; score: number }> = [];
  for (let i = 0; i < visA.length; i++) {
    for (let j = 0; j < visB.length; j++) {
      const a = visA[i]!;
      const b = visB[j]!;
      const aspectRatio = Math.min(a.aspect, b.aspect) / Math.max(a.aspect, b.aspect);
      if (aspectRatio < 0.65) continue;
      const lbl = labelOverlap(a.nearbyLabel, b.nearbyLabel);
      const sizeRatio =
        Math.min(a.widthPt * a.heightPt, b.widthPt * b.heightPt) /
        Math.max(a.widthPt * a.heightPt, b.widthPt * b.heightPt);
      const orderProx = 1 / (1 + Math.abs(i - j));
      const score = lbl * 0.55 + aspectRatio * 0.2 + sizeRatio * 0.15 + orderProx * 0.1;
      if (score >= 0.35) {
        cands.push({ i, j, score });
      }
    }
  }
  cands.sort((x, y) => y.score - x.score);

  for (const c of cands) {
    if (matchedA.has(c.i) || matchedB.has(c.j)) continue;
    matchedA.add(c.i);
    matchedB.add(c.j);
    pairs.push({ a: visA[c.i]!, b: visB[c.j]! });
  }

  const findings: Omit<RedlineFinding, "id" | "displayIndex">[] = [];

  for (const { a, b } of pairs) {
    if (!a.image.lumaGrid || !b.image.lumaGrid) {
      if (!a.image.lumaGrid) skippedPagesA.add(a.pageIndex);
      if (!b.image.lumaGrid) skippedPagesB.add(b.pageIndex);
      continue;
    }
    const ssim = computeGridSsim(a.image.lumaGrid, b.image.lumaGrid);
    if (ssim >= 0.96) continue; // Identical or imperceptible compression jitter -> stay quiet!

    const isHigh = a.isSignatureOrSeal || b.isSignatureOrSeal;
    const pctChanged = Math.round((1 - ssim) * 100);
    const kindWord = isHigh ? "Signature / seal altered" : "Visual figure / chart altered";
    const labelSuffix =
      b.nearbyLabel || a.nearbyLabel
        ? ` — "${(b.nearbyLabel || a.nearbyLabel).slice(0, 40)}"`
        : "";

    findings.push({
      category: "VISUAL_REGION",
      operation: "REPLACE",
      location: "VISUAL_REGION",
      classification: "VISUAL",
      severity: isHigh ? "HIGH" : "MEDIUM",
      ruleId: isHigh ? "CORE_VISUAL_SIGNATURE_DELTA" : "CORE_VISUAL_FIGURE_DELTA",
      ruleRationale: `16x16 tile SSIM dropped to ${ssim.toFixed(2)} (< 0.96 threshold).`,
      title: `${kindWord} (SSIM ${ssim.toFixed(2)}, ~${pctChanged}% visual delta)${labelSuffix}`,
      beforeText: `SSIM baseline (${a.image.pixelWidth}×${a.image.pixelHeight}px)`,
      afterText: `SSIM ${ssim.toFixed(2)} (${b.image.pixelWidth}×${b.image.pixelHeight}px)`,
      contextLabel: `Visual Region · p.${a.pageIndex + 1} ↔ p.${b.pageIndex + 1}`,
      boxesA: [visualToBox(a)],
      boxesB: [visualToBox(b)],
    });
  }

  // Unmatched added visual regions in B.
  visB.forEach((b, j) => {
    if (matchedB.has(j)) return;
    const anchorA: SeamAnchor = {
      page: Math.min(pagesA.length, b.pageIndex + 1),
      x0: b.image.rect.x0,
      x1: b.image.rect.x1,
      y: b.image.rect.y0,
    };
    findings.push({
      category: "VISUAL_REGION",
      operation: "INSERT",
      location: "VISUAL_REGION",
      classification: "VISUAL",
      severity: b.isSignatureOrSeal ? "HIGH" : "MEDIUM",
      ruleId: b.isSignatureOrSeal ? "CORE_VISUAL_SIGNATURE_INSERTED" : "CORE_VISUAL_INSERTED",
      ruleRationale: "Embedded graphic present only in Document B.",
      title: `Visual region added: ${b.nearbyLabel || `${Math.round(b.widthPt)}×${Math.round(b.heightPt)}pt figure`}`,
      afterText: `Added graphic (${b.image.pixelWidth}×${b.image.pixelHeight}px)`,
      contextLabel: `Visual Region · inserted on p.${b.pageIndex + 1}`,
      boxesA: [],
      boxesB: [visualToBox(b)],
      anchorA,
    });
  });

  // Unmatched removed visual regions from A.
  visA.forEach((a, i) => {
    if (matchedA.has(i)) return;
    const anchorB: SeamAnchor = {
      page: Math.min(pagesB.length, a.pageIndex + 1),
      x0: a.image.rect.x0,
      x1: a.image.rect.x1,
      y: a.image.rect.y0,
    };
    findings.push({
      category: "VISUAL_REGION",
      operation: "DELETE",
      location: "VISUAL_REGION",
      classification: "VISUAL",
      severity: a.isSignatureOrSeal ? "HIGH" : "MEDIUM",
      ruleId: a.isSignatureOrSeal ? "CORE_VISUAL_SIGNATURE_DELETED" : "CORE_VISUAL_DELETED",
      ruleRationale: "Embedded graphic present only in Document A.",
      title: `Visual region removed: ${a.nearbyLabel || `${Math.round(a.widthPt)}×${Math.round(a.heightPt)}pt figure`}`,
      beforeText: `Removed graphic (${a.image.pixelWidth}×${a.image.pixelHeight}px)`,
      contextLabel: `Visual Region · removed from p.${a.pageIndex + 1}`,
      boxesA: [visualToBox(a)],
      boxesB: [],
      anchorB,
    });
  });

  return { findings, skippedPagesA, skippedPagesB };
}
