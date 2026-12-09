import type {
  ComparisonPolicy,
  PageGeometry,
  Rect,
  RedlineFinding,
  SuppressedMarginRecord,
  TextRun,
} from "../types/index.js";
import { classifyEdit } from "../diff/SemanticEscalator.js";

export interface MarginFilterResult {
  pages: PageGeometry[];
  ignoredPaginationNoiseItems: number;
  suppressedRecords: SuppressedMarginRecord[];
}

const TOP_BAND_RATIO = 0.068;
const BOTTOM_BAND_RATIO = 0.075;
// Classic Word/OpenOffice/LaTeX documents often place centered standalone page numbers
// at 88%-92.5% page height; allow pure page-number signatures up to 12% from the bottom.
const BOTTOM_PAGE_NUM_BAND_RATIO = 0.12;
const PURE_PAGE_NUMBER_SIG_RE = /^[-–—\s]*(?:page\s+)?#(?:\s*(?:of|\/)\s*#)?[-–—\s]*$/;
const BENIGN_PAGINATION_OR_REV_RE =
  /^(?:[-–—\s]*(?:page\s+)?\d+(?:\s*(?:of|\/)\s*\d+)?[-–—\s]*|.*?(?:page\s+\d+(?:\s*(?:of|\/)\s*\d+)?|bates\s*[a-z0-9-]+).*)$/i;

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

/** Strips pure pagination / draft / revision counter suffixes when testing if a repeating margin carried a substantive edit. */
function stripPaginationTokens(text: string): string {
  return text
    .replace(/\bpage\s+\d+(?:\s*(?:of|\/)\s*\d+)?\b/gi, "")
    .replace(/\b(?:rev(?:ision)?|v(?:er)?|draft)\.?\s*\d+(?:\.\d+)*\b/gi, "")
    .replace(/\b(?:bates|doc(?:ument)?\s*id)\s*[:#-]?\s*[a-z0-9-]+\b/gi, "")
    .replace(/[|·•—–-]+\s*$/g, "")
    .replace(/^\s*[|·•—–-]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function unionRect(runs: TextRun[]): Rect {
  return {
    x0: Math.min(...runs.map((r) => r.rect.x0)),
    y0: Math.min(...runs.map((r) => r.rect.y0)),
    x1: Math.max(...runs.map((r) => r.rect.x1)),
    y1: Math.max(...runs.map((r) => r.rect.y1)),
  };
}

function groupBandLines(
  runs: TextRun[],
): Array<{ signature: string; text: string; runs: TextRun[]; rect: Rect }> {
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
      return {
        signature: marginSignature(joined),
        text: joined,
        runs: ordered,
        rect: unionRect(ordered),
      };
    })
    // Guard: never mistake full body sentences or numbered clauses for repeating header/footer bands.
    .filter((l) => l.text.length <= 105 && !BODY_CLAUSE_START_RE.test(l.text));
}

/**
 * R2 Margin-Band Filter: suppresses repeating top/bottom headers, footers, page numbers,
 * revision bands, and Bates stamps across multi-page documents while returning inspectable
 * `suppressedRecords` so substantive header/footer changes are still diffed.
 *
 * Guard: NEVER suppresses anything on 1-page documents so short letters keep 100% of body lines.
 */
export function filterRepeatingMargins(
  pages: PageGeometry[],
  side: "A" | "B" = "A",
): MarginFilterResult {
  if (pages.length < 2) {
    return { pages, ignoredPaginationNoiseItems: 0, suppressedRecords: [] };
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
    const bottomRuns = page.runs.filter(
      (r) => r.rect.y0 >= page.height * (1 - BOTTOM_PAGE_NUM_BAND_RATIO),
    );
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

  const minPagesToSuppress =
    pages.length === 2 ? 2 : Math.max(2, Math.ceil(pages.length * 0.5));
  let ignored = 0;

  const recordMap = new Map<
    string,
    {
      band: "top" | "bottom";
      signature: string;
      rawTexts: Set<string>;
      pages: Set<number>;
      sampleRect: Rect;
    }
  >();

  const recordSuppressed = (
    band: "top" | "bottom",
    signature: string,
    text: string,
    pageNum: number,
    rect: Rect,
  ) => {
    const key = `${band}:${signature}`;
    let entry = recordMap.get(key);
    if (!entry) {
      entry = {
        band,
        signature,
        rawTexts: new Set(),
        pages: new Set(),
        sampleRect: rect,
      };
      recordMap.set(key, entry);
    }
    entry.rawTexts.add(text);
    entry.pages.add(pageNum);
  };

  const filteredPages = pages.map((page, idx) => {
    const suppressed = new Set<TextRun>();
    const pageNum = page.pageIndex + 1;

    for (const line of pageTopLines[idx]!) {
      if ((topSigPages.get(line.signature)?.size ?? 0) >= minPagesToSuppress) {
        for (const r of line.runs) suppressed.add(r);
        ignored += 1;
        recordSuppressed("top", line.signature, line.text, pageNum, line.rect);
      }
    }
    for (const line of pageBottomLines[idx]!) {
      if ((bottomSigPages.get(line.signature)?.size ?? 0) >= minPagesToSuppress) {
        for (const r of line.runs) suppressed.add(r);
        ignored += 1;
        recordSuppressed("bottom", line.signature, line.text, pageNum, line.rect);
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

  const suppressedRecords: SuppressedMarginRecord[] = [...recordMap.values()].map((e) => ({
    side,
    band: e.band,
    signature: e.signature,
    rawTexts: [...e.rawTexts].sort(),
    pages: [...e.pages].sort((a, b) => a - b),
    sampleRect: e.sampleRect,
  }));

  return { pages: filteredPages, ignoredPaginationNoiseItems: ignored, suppressedRecords };
}

/**
 * Compares suppressed repeating margin bands between A and B so benign page-number/draft
 * counters remain quiet, while substantive repeated-banner edits (including cross-signature
 * currency swaps like USD -> EUR and single-page outlier cap edits) surface as `MARGIN` findings.
 */
export function diffSuppressedMargins(
  recordsA: SuppressedMarginRecord[],
  recordsB: SuppressedMarginRecord[],
  policy?: ComparisonPolicy,
): Omit<RedlineFinding, "id" | "displayIndex">[] {
  const findings: Omit<RedlineFinding, "id" | "displayIndex">[] = [];
  const matchedBIdx = new Set<number>();

  const cleanValues = (rec: SuppressedMarginRecord): string[] => [
    ...new Set(
      rec.rawTexts
        .map(stripPaginationTokens)
        .filter((s) => s.length > 0 && !PURE_PAGE_NUMBER_SIG_RE.test(marginSignature(s))),
    ),
  ];

  const isBenignPaginationOnly = (valA: string, valB: string): boolean =>
    BENIGN_PAGINATION_OR_REV_RE.test(valA) &&
    BENIGN_PAGINATION_OR_REV_RE.test(valB) &&
    valA.replace(/\d+/g, "#") === valB.replace(/\d+/g, "#");

  for (const rA of recordsA) {
    if (PURE_PAGE_NUMBER_SIG_RE.test(rA.signature)) continue;
    const valsA = cleanValues(rA);
    if (valsA.length === 0) continue;

    // Pair by exact signature first, else by band + vertical proximity (catches USD -> EUR banner swaps!).
    let bestBIdx = recordsB.findIndex(
      (rB, idx) => !matchedBIdx.has(idx) && rB.band === rA.band && rB.signature === rA.signature,
    );
    if (bestBIdx < 0) {
      bestBIdx = recordsB.findIndex(
        (rB, idx) =>
          !matchedBIdx.has(idx) &&
          rB.band === rA.band &&
          !PURE_PAGE_NUMBER_SIG_RE.test(rB.signature) &&
          Math.abs(rB.sampleRect.y0 - rA.sampleRect.y0) <= 24,
      );
    }

    if (bestBIdx < 0) {
      const valA = valsA[0]!;
      const cls = classifyEdit(valA, "", valA, "", "TEXT_EDIT", policy);
      findings.push({
        category: cls.category,
        operation: "DELETE",
        location: "MARGIN",
        classification: cls.classification,
        severity: cls.severity,
        ruleId: cls.ruleId,
        ruleRationale: `Repeating ${rA.band} margin band removed from Document B.`,
        title: `Repeating ${rA.band} banner removed: "${valA}"`,
        beforeText: valA,
        contextLabel: `Repeating ${rA.band} margin (${rA.pages.length} pages)`,
        boxesA: [{ page: rA.pages[0] ?? 1, rect: [rA.sampleRect.x0, rA.sampleRect.y0, rA.sampleRect.x1, rA.sampleRect.y1] }],
        boxesB: [],
      });
      continue;
    }

    matchedBIdx.add(bestBIdx);
    const rB = recordsB[bestBIdx]!;
    const valsB = cleanValues(rB);
    if (valsB.length === 0) continue;

    const setA = new Set(valsA);
    const setB = new Set(valsB);
    const onlyInA = valsA.filter((v) => !setB.has(v));
    const onlyInB = valsB.filter((v) => !setA.has(v));
    if (onlyInA.length === 0 && onlyInB.length === 0) continue;

    const valA = onlyInA[0] ?? valsA[0]!;
    const valB = onlyInB[0] ?? valsB[0]!;
    if (valA === valB || isBenignPaginationOnly(valA, valB)) continue;

    const cls = classifyEdit(valA, valB, valA, valB, "TEXT_EDIT", policy);
    findings.push({
      category: cls.category,
      operation: "REPLACE",
      location: "MARGIN",
      classification: cls.classification,
      severity: cls.severity,
      ruleId: cls.ruleId,
      ruleRationale: `Repeating ${rA.band} margin band changed: ${cls.ruleRationale}`,
      title: `Repeating ${rA.band} banner changed: "${valA}" → "${valB}"`,
      beforeText: valA,
      afterText: valB,
      contextLabel: `Repeating ${rA.band} margin (${rB.pages.length} pages)`,
      numericDelta: cls.numericDelta,
      boxesA: [{ page: rA.pages[0] ?? 1, rect: [rA.sampleRect.x0, rA.sampleRect.y0, rA.sampleRect.x1, rA.sampleRect.y1] }],
      boxesB: [{ page: rB.pages[0] ?? 1, rect: [rB.sampleRect.x0, rB.sampleRect.y0, rB.sampleRect.x1, rB.sampleRect.y1] }],
    });
  }

  // Also emit newly added repeating substantive banners present only in B.
  recordsB.forEach((rB, idx) => {
    if (matchedBIdx.has(idx) || PURE_PAGE_NUMBER_SIG_RE.test(rB.signature)) return;
    const valsB = cleanValues(rB);
    if (valsB.length === 0) return;
    const valB = valsB[0]!;
    const cls = classifyEdit("", valB, "", valB, "TEXT_EDIT", policy);
    findings.push({
      category: cls.category,
      operation: "INSERT",
      location: "MARGIN",
      classification: cls.classification,
      severity: cls.severity,
      ruleId: cls.ruleId,
      ruleRationale: `Repeating ${rB.band} margin band added in Document B.`,
      title: `Repeating ${rB.band} banner added: "${valB}"`,
      afterText: valB,
      contextLabel: `Repeating ${rB.band} margin (${rB.pages.length} pages)`,
      boxesA: [],
      boxesB: [{ page: rB.pages[0] ?? 1, rect: [rB.sampleRect.x0, rB.sampleRect.y0, rB.sampleRect.x1, rB.sampleRect.y1] }],
    });
  });

  return findings;
}
