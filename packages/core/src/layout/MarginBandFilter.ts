import type { PageGeometry, TextRun } from "../types/index.js";

export interface MarginFilterResult {
  pages: PageGeometry[];
  ignoredPaginationNoiseItems: number;
}

const TOP_BAND_RATIO = 0.068;
const BOTTOM_BAND_RATIO = 0.075;
// Classic Word/OpenOffice/LaTeX documents often place centered standalone page numbers
// at 88%-92.5% page height; allow pure page-number signatures up to 12% from the bottom.
const BOTTOM_PAGE_NUM_BAND_RATIO = 0.12;
const PURE_PAGE_NUMBER_SIG_RE = /^[-–—\s]*(?:page\s+)?#(?:\s*(?:of|\/)\s*#)?[-–—\s]*$/;

const BODY_CLAUSE_START_RE = /^\s*(?:clause\s+\d+|article\s+\d+|\d+\.\d+\s+[A-Z])/i;

/** Normalises digits and revision tokens so "Page 4 of 12" and "Page 5 of 13" share one signature. */
function marginSignature(text: string): string {
  return text
    .toLowerCase()
    .replace(/\b(rev(?:ision)?|v(?:er)?)\.?\s*\d+(?:\.\d+)*/gi, "$1 #")
    .replace(/\d+/g, "#")
    .replace(/\s+/g, " ")
    .trim();
}

function groupBandLines(runs: TextRun[]): Array<{ signature: string; text: string; runs: TextRun[] }> {
  const sorted = [...runs].sort((a, b) => a.rect.y0 - b.rect.y0 || a.rect.x0 - b.rect.x0);
  const groups: TextRun[][] = [];
  for (const run of sorted) {
    const last = groups[groups.length - 1];
    if (last && Math.abs(last[0]!.rect.y0 - run.rect.y0) <= Math.max(4, run.fontSize * 0.5)) {
      last.push(run);
    } else {
      groups.push([run]);
    }
  }
  return groups
    .map((g) => {
      const ordered = g.sort((a, b) => a.rect.x0 - b.rect.x0);
      const joined = ordered.map((r) => r.text).join(" ").trim();
      return { signature: marginSignature(joined), text: joined, runs: ordered };
    })
    // Guard: never mistake full body sentences or numbered clauses for repeating header/footer bands.
    .filter((l) => l.text.length <= 105 && !BODY_CLAUSE_START_RE.test(l.text));
}

/**
 * R2 Margin-Band Filter: suppresses repeating top/bottom headers, footers, page numbers,
 * revision bands, and Bates stamps across multi-page documents.
 *
 * Guard: NEVER suppresses anything on 1-page documents so short letters keep 100% of body lines.
 */
export function filterRepeatingMargins(pages: PageGeometry[]): MarginFilterResult {
  if (pages.length < 2) {
    return { pages, ignoredPaginationNoiseItems: 0 };
  }

  const topSigPages = new Map<string, Set<number>>();
  const bottomSigPages = new Map<string, Set<number>>();

  const pageTopLines = pages.map((page) => {
    const topRuns = page.runs.filter((r) => r.rect.y1 <= page.height * TOP_BAND_RATIO);
    const lines = groupBandLines(topRuns);
    for (const line of lines) {
      if (!line.signature) continue;
      let set = topSigPages.get(line.signature);
      if (!set) {
        set = new Set();
        topSigPages.set(line.signature, set);
      }
      set.add(page.pageIndex);
    }
    return lines;
  });

  const pageBottomLines = pages.map((page) => {
    const bottomRuns = page.runs.filter((r) => r.rect.y0 >= page.height * (1 - BOTTOM_PAGE_NUM_BAND_RATIO));
    const lines = groupBandLines(bottomRuns).filter((line) => {
      const minY0 = Math.min(...line.runs.map((r) => r.rect.y0));
      if (minY0 >= page.height * (1 - BOTTOM_BAND_RATIO)) {
        return true;
      }
      return PURE_PAGE_NUMBER_SIG_RE.test(line.signature);
    });
    for (const line of lines) {
      if (!line.signature) continue;
      let set = bottomSigPages.get(line.signature);
      if (!set) {
        set = new Set();
        bottomSigPages.set(line.signature, set);
      }
      set.add(page.pageIndex);
    }
    return lines;
  });

  const minPagesToSuppress = pages.length === 2 ? 2 : Math.max(2, Math.ceil(pages.length * 0.5));
  let ignored = 0;

  const filteredPages = pages.map((page, idx) => {
    const suppressed = new Set<TextRun>();

    for (const line of pageTopLines[idx]!) {
      if ((topSigPages.get(line.signature)?.size ?? 0) >= minPagesToSuppress) {
        for (const r of line.runs) suppressed.add(r);
        ignored += 1;
      }
    }
    for (const line of pageBottomLines[idx]!) {
      if ((bottomSigPages.get(line.signature)?.size ?? 0) >= minPagesToSuppress) {
        for (const r of line.runs) suppressed.add(r);
        ignored += 1;
      }
    }

    if (suppressed.size === 0) {
      return page;
    }

    return {
      ...page,
      runs: page.runs.filter((r) => !suppressed.has(r)),
    };
  });

  return { pages: filteredPages, ignoredPaginationNoiseItems: ignored };
}
