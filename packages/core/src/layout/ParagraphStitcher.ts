import type {
  PageGeometry,
  ParagraphBlock,
  Rect,
  TextRun,
  TextSpanRef,
} from "../types/index.js";
import { segmentPageColumns } from "./ColumnSegmenter.js";

interface VisualLine {
  pageIndex: number;
  regionIndex: number;
  runs: TextRun[];
  text: string;
  rect: Rect;
  fontSize: number;
  isBold: boolean;
}

// Match genuine numbered clause/section headings only:
//  - multi-level clauses ("1.2 ", "2.10 ", "1.4A " — uppercase suffix only so "2.85x" never matches)
//  - single integers with mandatory dot/paren + capitalised heading ("1. Scope", "3. REPRESENTATIONS")
//  - legal sub-clauses ("(a) ", "(i) ", "§ 6.2 ")
// NEVER match bare mid-sentence wrapped numbers like "72 hours" or multipliers like "2.85x".
const CLAUSE_PREFIX_RE =
  /^\s*(?:§\s*)?(\d+\.\d+[A-Z]?|\d+[.)](?=\s+[A-Z])|\([a-z]{1,3}\)|[A-Z]\d+\.)\s+/;
const SECTION_HEADING_RE =
  /^\s*(?:ITEM\s+\d+|SCHEDULE\s+[A-Z0-9]+|TABLE\s+\d+|SECTION\s+\d+|ARTICLE\s+\d+|ANNEX\s+[A-Z0-9]+|FIGURE\s+\d+|NOTE\s+\d+|CLAUSE\s+\d+|APPENDIX\s+[A-Z0-9]+)/i;

function belongsToVisualLine(group: TextRun[], run: TextRun): boolean {
  // Compare against the character-dominant run in the group rather than group[0] alone
  // so a leading superscript (e.g. "10^19" sitting 1-2pt higher) never ejects normal or
  // smaller-font tokens on the same visual line.
  let dom = group[0]!;
  let domLen = dom.text.trim().length;
  for (let i = 1; i < group.length; i++) {
    const r = group[i]!;
    const len = r.text.trim().length;
    if (len > domLen) {
      dom = r;
      domLen = len;
    }
  }
  const tol = Math.max(3.5, Math.min(dom.fontSize, run.fontSize) * 0.45);
  if (Math.abs(dom.rect.y0 - run.rect.y0) <= tol) {
    return true;
  }
  // Vertical-containment check for inline smaller-font runs (subscripts, footnotes, inline edits)
  // whose vertical interval sits squarely inside the dominant run's vertical box.
  const domH = Math.max(0.1, dom.rect.y1 - dom.rect.y0);
  const runH = Math.max(0.1, run.rect.y1 - run.rect.y0);
  const overlapY = Math.min(dom.rect.y1, run.rect.y1) - Math.max(dom.rect.y0, run.rect.y0);
  const runMidY = (run.rect.y0 + run.rect.y1) / 2;
  return (
    overlapY >= Math.min(domH, runH) * 0.55 &&
    runMidY >= dom.rect.y0 - 0.5 &&
    runMidY <= dom.rect.y1 + 0.5
  );
}

function buildVisualLines(
  runs: TextRun[],
  pageIndex: number,
  regionIndex: number,
): VisualLine[] {
  if (runs.length === 0) return [];
  const sorted = [...runs].sort((a, b) => a.rect.y0 - b.rect.y0 || a.rect.x0 - b.rect.x0);
  const groups: TextRun[][] = [];

  for (const run of sorted) {
    const last = groups[groups.length - 1];
    if (last && belongsToVisualLine(last, run)) {
      last.push(run);
    } else {
      groups.push([run]);
    }
  }

  return groups.map((g) => {
    const ordered = g.sort((a, b) => a.rect.x0 - b.rect.x0);
    let text = "";
    for (let i = 0; i < ordered.length; i++) {
      const cur = ordered[i]!;
      const prev = ordered[i - 1];
      if (prev) {
        const gap = cur.rect.x0 - prev.rect.x1;
        if (gap > cur.fontSize * 0.14 && !text.endsWith(" ") && !cur.text.startsWith(" ")) {
          text += " ";
        }
      }
      text += cur.text;
    }
    const x0 = Math.min(...ordered.map((r) => r.rect.x0));
    const y0 = Math.min(...ordered.map((r) => r.rect.y0));
    const x1 = Math.max(...ordered.map((r) => r.rect.x1));
    const y1 = Math.max(...ordered.map((r) => r.rect.y1));
    // Character-weighted average font size so a 3-char inline subscript/footnote/edited word
    // never drags a 70-char body line's fontSize down enough to fracture its paragraph.
    const totalChars = ordered.reduce((s, r) => s + r.text.trim().length, 0);
    const weightedFontSize =
      totalChars > 0
        ? ordered.reduce((s, r) => s + r.fontSize * r.text.trim().length, 0) / totalChars
        : ordered.reduce((s, r) => s + r.fontSize, 0) / ordered.length;
    const boldChars = ordered.filter((r) => r.isBold).reduce((s, r) => s + r.text.trim().length, 0);
    return {
      pageIndex,
      regionIndex,
      runs: ordered,
      text: text.trim(),
      rect: { x0, y0, x1, y1 },
      fontSize: weightedFontSize,
      isBold: totalChars > 0 && boldChars / totalChars >= 0.75,
    };
  });
}

function median(values: number[]): number {
  if (values.length === 0) return 14;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)]!;
}

function shouldStartNewParagraph(
  prev: VisualLine,
  cur: VisualLine,
  medianLineStep: number,
): boolean {
  // Always break on explicit clause/section numbers or heading style shifts.
  if (CLAUSE_PREFIX_RE.test(cur.text) || SECTION_HEADING_RE.test(cur.text)) {
    return true;
  }
  if (prev.isBold !== cur.isBold) {
    return true;
  }
  if (Math.abs(prev.fontSize - cur.fontSize) >= 1.5) {
    // Allow a smaller-font continuation on the very next normal-spaced line when the previous
    // body sentence is unfinished (e.g. inline math/numeric tail "has dimension\n4096").
    const prevTrim = prev.text.trim();
    const curTrim = cur.text.trim();
    const isSmallerSentenceTail =
      prev.pageIndex === cur.pageIndex &&
      prev.regionIndex === cur.regionIndex &&
      !prev.isBold &&
      !cur.isBold &&
      /[a-z]/.test(prevTrim) &&
      cur.fontSize < prev.fontSize &&
      curTrim.split(/\s+/).length <= 6 &&
      !/[.!?:"”)]$/.test(prevTrim) &&
      cur.rect.y0 - prev.rect.y0 <= Math.max(medianLineStep, prev.fontSize * 1.28) * 1.38 &&
      !(curTrim.length >= 4 && !/[a-z]/.test(curTrim) && /[A-Z]{3,}/.test(curTrim));
    if (!isSmallerSentenceTail) {
      return true;
    }
  }

  // Same page and same column region: check vertical line gap (respecting local larger-font pages).
  if (prev.pageIndex === cur.pageIndex && prev.regionIndex === cur.regionIndex) {
    const step = cur.rect.y0 - prev.rect.y0;
    const effectiveStep = Math.max(medianLineStep, Math.max(prev.fontSize, cur.fontSize) * 1.28);
    if (step > effectiveStep * 1.38) {
      return true;
    }
    return false;
  }

  // Crossing column or page break: never stitch a body line into a standalone footer/page-number line.
  if (/\bpage\s+\d+\s+of\s+\d+\b/i.test(cur.text) || /\bpage\s+\d+\s+of\s+\d+\b/i.test(prev.text)) {
    return true;
  }
  const prevTrim = prev.text.trim();
  if (/[a-z]{2,}-$/.test(prevTrim)) {
    return false;
  }
  if (/[.!?:]$/.test(prevTrim)) {
    return true;
  }
  return false;
}

function assembleParagraph(lines: VisualLine[], seq: number): ParagraphBlock {
  let text = "";
  const spans: TextSpanRef[] = [];

  for (let li = 0; li < lines.length; li++) {
    const line = lines[li]!;
    const nextLine = lines[li + 1];
    const lineRuns = line.runs;

    // Detect hyphenated word break across lines (R3): "indemni-" + "fication" -> "indemnification".
    const prevEndsHyphen =
      li > 0 &&
      /[a-zA-Z]{2,}-$/.test(lines[li - 1]!.text.trim()) &&
      /^[a-z]{2,}/.test(line.text.trim());

    if (li > 0 && !prevEndsHyphen && text.length > 0 && !text.endsWith(" ")) {
      text += " ";
    }

    const thisEndsHyphen =
      nextLine !== undefined &&
      /[a-zA-Z]{2,}-$/.test(line.text.trim()) &&
      /^[a-z]{2,}/.test(nextLine.text.trim());

    for (let ri = 0; ri < lineRuns.length; ri++) {
      const run = lineRuns[ri]!;
      const prevRun = lineRuns[ri - 1];
      let runText = run.text;
      let charOffsets = run.charOffsets;

      if (ri === 0) {
        const leadingSpaces = runText.length - runText.trimStart().length;
        if (leadingSpaces > 0) {
          runText = runText.trimStart();
          charOffsets = charOffsets.slice(leadingSpaces);
        }
      }
      if (ri === lineRuns.length - 1) {
        const trimmedEnd = runText.trimEnd();
        if (trimmedEnd.length < runText.length) {
          runText = trimmedEnd;
          charOffsets = charOffsets.slice(0, runText.length + 1);
        }
        if (thisEndsHyphen && runText.endsWith("-")) {
          runText = runText.slice(0, -1);
          charOffsets = charOffsets.slice(0, runText.length + 1);
        }
      }

      if (!runText) continue;

      if (prevRun) {
        const gap = run.rect.x0 - prevRun.rect.x1;
        if (gap > run.fontSize * 0.14 && !text.endsWith(" ") && !runText.startsWith(" ")) {
          text += " ";
        }
      }

      const startChar = text.length;
      text += runText;
      const endChar = text.length;
      spans.push({
        pageIndex: line.pageIndex,
        rect: run.rect,
        startChar,
        endChar,
        charOffsets,
      });
    }
  }

  const prefixMatch = text.match(CLAUSE_PREFIX_RE);
  const firstPage = lines[0]!.pageIndex;
  const lastPage = lines[lines.length - 1]!.pageIndex;

  return {
    kind: "paragraph",
    id: `P-${seq}`,
    headingPrefix: prefixMatch?.[1]?.replace(/\.$/, ""),
    text,
    spans,
    pageRange: [firstPage, lastPage],
  };
}

/**
 * R1 & R3 Paragraph Stitcher: reconstructs continuous logical paragraphs across
 * column breaks and page breaks while keeping exact character->PDF-rect source maps.
 */
export function stitchParagraphs(
  pages: PageGeometry[],
  consumedTableRuns: Set<TextRun>,
  jointGutterX?: number,
): ParagraphBlock[] {
  const allLines: VisualLine[] = [];

  for (const page of pages) {
    const bodyRuns = page.runs.filter((r) => !consumedTableRuns.has(r));
    const { orderedRegions } = segmentPageColumns(page, bodyRuns, jointGutterX);
    orderedRegions.forEach((regionRuns, regionIdx) => {
      allLines.push(...buildVisualLines(regionRuns, page.pageIndex, regionIdx));
    });
  }

  if (allLines.length === 0) return [];

  // Estimate natural line spacing from same-page, same-column consecutive lines.
  const steps: number[] = [];
  for (let i = 1; i < allLines.length; i++) {
    const prev = allLines[i - 1]!;
    const cur = allLines[i]!;
    if (prev.pageIndex === cur.pageIndex && prev.regionIndex === cur.regionIndex) {
      const dy = cur.rect.y0 - prev.rect.y0;
      if (dy > 6 && dy < 28) steps.push(dy);
    }
  }
  const medianStep = median(steps);

  const grouped: VisualLine[][] = [[allLines[0]!]];
  for (let i = 1; i < allLines.length; i++) {
    const prev = allLines[i - 1]!;
    const cur = allLines[i]!;
    if (shouldStartNewParagraph(prev, cur, medianStep)) {
      grouped.push([cur]);
    } else {
      grouped[grouped.length - 1]!.push(cur);
    }
  }

  return grouped
    .filter((g) => g.some((l) => l.text.trim().length > 0))
    .map((g, idx) => assembleParagraph(g, idx + 1));
}
