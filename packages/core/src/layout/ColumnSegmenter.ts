import type { PageGeometry, TextRun } from "../types/index.js";

export interface ColumnSplitResult {
  /** Ordered stream of run groups: full-width top banner (if any), then col 0, then col 1. */
  orderedRegions: TextRun[][];
  isTwoColumn: boolean;
  gutterX?: number;
}

/**
 * Jointly estimates a consensus two-column vertical gutter across both documents (Candidate C).
 * Returns the shared gutter X-coordinate if a clean two-column layout exists, else undefined.
 */
export function detectJointTwoColumnGutter(
  pagesA: PageGeometry[],
  pagesB: PageGeometry[],
  excludedRuns: Set<TextRun>,
): number | undefined {
  const allPages = [...pagesA, ...pagesB];
  if (allPages.length === 0) return undefined;

  const votes: number[] = [];

  for (const page of allPages) {
    const bodyRuns = page.runs.filter((r) => !excludedRuns.has(r));
    const gutter = findPageGutter(page.width, page.height, bodyRuns);
    if (gutter !== undefined) {
      votes.push(gutter);
    }
  }

  // Require clear consensus (>= 50% of pages across both documents).
  if (votes.length < Math.max(2, Math.ceil(allPages.length * 0.5))) {
    return undefined;
  }

  votes.sort((a, b) => a - b);
  return votes[Math.floor(votes.length / 2)];
}

function findPageGutters(pageWidth: number, pageHeight: number, runs: TextRun[]): number[] {
  if (runs.length < 10) return [];
  const minX = pageWidth * 0.25;
  const maxX = pageWidth * 0.75;
  const step = 2;

  // Exclude top-8% page headers/titles, bottom-7% footers, and wide full-width banners
  // so headers on 1-page multi-column docs never mask clean vertical column gutters.
  const probeRuns = runs.filter((r) => {
    if (r.rect.y1 <= pageHeight * 0.085 || r.rect.y0 >= pageHeight * 0.93) return false;
    const w = r.rect.x1 - r.rect.x0;
    if (w > pageWidth * 0.48) return false;
    return true;
  });
  if (probeRuns.length < 8) return [];

  const maxAllowedCrossings = Math.max(1, Math.floor(probeRuns.length * 0.04));

  const gaps: Array<{ start: number; width: number; center: number }> = [];
  let curStart = -1;
  for (let x = minX; x <= maxX; x += step) {
    let crossing = 0;
    for (const r of probeRuns) {
      if (r.rect.x0 < x && r.rect.x1 > x) crossing++;
    }
    if (crossing <= maxAllowedCrossings) {
      if (curStart === -1) curStart = x;
    } else if (curStart !== -1) {
      const width = x - curStart;
      if (width >= 10) gaps.push({ start: curStart, width, center: curStart + width / 2 });
      curStart = -1;
    }
  }
  if (curStart !== -1) {
    const width = maxX - curStart + step;
    if (width >= 10) gaps.push({ start: curStart, width, center: curStart + width / 2 });
  }

  if (gaps.length === 0) return [];

  // Check for clean 3-column layout first (two gutters separated by >= 22% of page width, >= 3 runs per column).
  if (gaps.length >= 2) {
    const sortedGaps = [...gaps].sort((a, b) => a.center - b.center);
    for (let i = 0; i < sortedGaps.length; i++) {
      for (let j = i + 1; j < sortedGaps.length; j++) {
        const g1 = sortedGaps[i]!.center;
        const g2 = sortedGaps[j]!.center;
        if (g1 < pageWidth * 0.42 && g2 > pageWidth * 0.58 && g2 - g1 >= pageWidth * 0.22) {
          const c0 = probeRuns.filter((r) => r.rect.x1 <= g1 + 4).length;
          const c1 = probeRuns.filter((r) => r.rect.x0 >= g1 - 4 && r.rect.x1 <= g2 + 4).length;
          const c2 = probeRuns.filter((r) => r.rect.x0 >= g2 - 4).length;
          if (c0 >= 3 && c1 >= 3 && c2 >= 3) {
            return [g1, g2];
          }
        }
      }
    }
  }

  // Otherwise pick the widest centered 2-column gutter in [0.42, 0.58].
  const centerGaps = gaps
    .filter((g) => g.center >= pageWidth * 0.42 && g.center <= pageWidth * 0.58)
    .sort((a, b) => b.width - a.width);
  const best = centerGaps[0];
  if (!best) return [];
  const leftCount = probeRuns.filter((r) => r.rect.x1 <= best.center + 4).length;
  const rightCount = probeRuns.filter((r) => r.rect.x0 >= best.center - 4).length;
  if (leftCount < 4 || rightCount < 4) return [];
  return [best.center];
}

function findPageGutter(pageWidth: number, pageHeight: number, runs: TextRun[]): number | undefined {
  const gutters = findPageGutters(pageWidth, pageHeight, runs);
  return gutters.length === 1 ? gutters[0] : undefined;
}

/**
 * R3 Column Segmenter: supports 2-column and 3-column layouts, preserving full-width
 * top banners and bottom footers while ordering columns strictly left-to-right, top-to-bottom.
 */
export function segmentPageColumns(
  page: PageGeometry,
  runs: TextRun[],
  jointGutterX?: number,
): ColumnSplitResult {
  const detectedGutters = findPageGutters(page.width, page.height, runs);
  const gutters =
    detectedGutters.length >= 2
      ? detectedGutters
      : jointGutterX !== undefined
        ? [jointGutterX]
        : detectedGutters;

  if (gutters.length === 0) {
    return { orderedRegions: [runs], isTwoColumn: false };
  }

  const fullWidthTop: TextRun[] = [];
  const fullWidthBottom: TextRun[] = [];
  const columns: TextRun[][] = Array.from({ length: gutters.length + 1 }, () => []);
  const bottomMarginY = page.height * 0.93;

  let lowestCrossingY = -1;
  for (const r of runs) {
    if (r.rect.y0 < bottomMarginY && gutters.some((gx) => r.rect.x0 < gx && r.rect.x1 > gx)) {
      lowestCrossingY = Math.max(lowestCrossingY, r.rect.y1);
    }
  }

  for (const r of runs) {
    if (r.rect.y0 >= bottomMarginY) {
      fullWidthBottom.push(r);
    } else if (lowestCrossingY > 0 && r.rect.y0 <= lowestCrossingY + 2) {
      fullWidthTop.push(r);
    } else {
      const midX = (r.rect.x0 + r.rect.x1) / 2;
      let colIdx = 0;
      while (colIdx < gutters.length && midX >= gutters[colIdx]!) {
        colIdx++;
      }
      columns[colIdx]!.push(r);
    }
  }

  const orderedRegions: TextRun[][] = [];
  if (fullWidthTop.length > 0) orderedRegions.push(fullWidthTop);
  for (const col of columns) {
    if (col.length > 0) orderedRegions.push(col);
  }
  if (fullWidthBottom.length > 0) orderedRegions.push(fullWidthBottom);

  return { orderedRegions, isTwoColumn: true, gutterX: gutters[0] };
}
