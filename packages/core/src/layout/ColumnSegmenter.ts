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
    const gutter = findPageGutter(page.width, bodyRuns);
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

function findPageGutter(pageWidth: number, runs: TextRun[]): number | undefined {
  if (runs.length < 10) return undefined;
  const minX = pageWidth * 0.42;
  const maxX = pageWidth * 0.58;
  const step = 2;

  let bestGutterStart = -1;
  let bestGutterWidth = 0;
  let curStart = -1;

  // Ignore full-width header/banner lines in the top 14% of the page when probing for column gutter.
  const maxY = runs.reduce((m, r) => Math.max(m, r.rect.y1), 0);
  const probeRuns = runs.filter((r) => r.rect.y0 > maxY * 0.14);
  if (probeRuns.length < 8) return undefined;

  const maxAllowedCrossings = Math.max(1, Math.floor(probeRuns.length * 0.03));

  for (let x = minX; x <= maxX; x += step) {
    let crossing = 0;
    for (const r of probeRuns) {
      if (r.rect.x0 < x && r.rect.x1 > x) {
        crossing++;
      }
    }
    if (crossing <= maxAllowedCrossings) {
      if (curStart === -1) curStart = x;
      const w = x - curStart + step;
      if (w > bestGutterWidth) {
        bestGutterWidth = w;
        bestGutterStart = curStart;
      }
    } else {
      curStart = -1;
    }
  }

  if (bestGutterWidth < 10) return undefined;
  const gutterCenter = bestGutterStart + bestGutterWidth / 2;

  const leftCount = probeRuns.filter((r) => r.rect.x1 <= gutterCenter + 4).length;
  const rightCount = probeRuns.filter((r) => r.rect.x0 >= gutterCenter - 4).length;
  if (leftCount < 4 || rightCount < 4) return undefined;

  return gutterCenter;
}

/**
 * R3 Column Segmenter: preserves full-width banner lines above a two-column split,
 * then orders Left Column top-to-bottom followed by Right Column top-to-bottom.
 */
export function segmentPageColumns(
  page: PageGeometry,
  runs: TextRun[],
  jointGutterX?: number,
): ColumnSplitResult {
  const gutterX = jointGutterX ?? findPageGutter(page.width, runs);
  if (gutterX === undefined) {
    return { orderedRegions: [runs], isTwoColumn: false };
  }

  // Runs crossing the gutter near the top are full-width headers/titles;
  // runs sitting in the bottom 7% margin are footers and must never wedge between Col 1 and Col 2.
  const fullWidthTop: TextRun[] = [];
  const fullWidthBottom: TextRun[] = [];
  const leftCol: TextRun[] = [];
  const rightCol: TextRun[] = [];
  const bottomMarginY = page.height * 0.93;

  let lowestCrossingY = -1;
  for (const r of runs) {
    if (r.rect.y0 < bottomMarginY && r.rect.x0 < gutterX && r.rect.x1 > gutterX) {
      lowestCrossingY = Math.max(lowestCrossingY, r.rect.y1);
    }
  }

  for (const r of runs) {
    if (r.rect.y0 >= bottomMarginY) {
      fullWidthBottom.push(r);
    } else if (lowestCrossingY > 0 && r.rect.y0 <= lowestCrossingY + 2) {
      fullWidthTop.push(r);
    } else if ((r.rect.x0 + r.rect.x1) / 2 < gutterX) {
      leftCol.push(r);
    } else {
      rightCol.push(r);
    }
  }

  const orderedRegions: TextRun[][] = [];
  if (fullWidthTop.length > 0) orderedRegions.push(fullWidthTop);
  if (leftCol.length > 0) orderedRegions.push(leftCol);
  if (rightCol.length > 0) orderedRegions.push(rightCol);
  if (fullWidthBottom.length > 0) orderedRegions.push(fullWidthBottom);

  return { orderedRegions, isTwoColumn: true, gutterX };
}
