import type { PageBox, TextSpanRef } from "../types/index.js";

export interface WordToken {
  text: string;
  normalized: string;
  startChar: number;
  endChar: number;
}

export interface TokenHunk {
  kind: "replace" | "insert" | "delete";
  beforeText: string;
  afterText: string;
  /** Expanded phrase including immediate unit/modal context (e.g. "30 days" instead of "30"). */
  contextBefore: string;
  contextAfter: string;
  rangeA?: [number, number];
  rangeB?: [number, number];
}

const TOKEN_RE = /\S+/g;

export function tokenizeText(text: string): WordToken[] {
  const tokens: WordToken[] = [];
  for (const match of text.matchAll(TOKEN_RE)) {
    const raw = match[0];
    const startChar = match.index ?? 0;
    tokens.push({
      text: raw,
      normalized: raw.replace(/^[,.;:()]+|[,.;:()]+$/g, "").toLowerCase(),
      startChar,
      endChar: startChar + raw.length,
    });
  }
  return tokens;
}

type EditOp = { type: "equal"; a: number; b: number } | { type: "delete"; a: number } | { type: "insert"; b: number };

/**
 * O((N+M)D) Myers diff fallback for very long revised clauses where the O(N*M) DP table
 * would exceed 160,000 cells, preventing fallback to wholesale delete + wholesale insert.
 */
function myersDiffMid(
  a: WordToken[],
  b: WordToken[],
  prefix: number,
  midN: number,
  midM: number,
  maxD = 2000,
): EditOp[] | null {
  const max = Math.min(midN + midM, maxD);
  const offset = max;
  const v = new Int32Array(2 * max + 1);
  const trace: Int32Array[] = [];

  for (let d = 0; d <= max; d++) {
    trace.push(new Int32Array(v));
    for (let k = -d; k <= d; k += 2) {
      let x: number;
      if (k === -d || (k !== d && v[offset + k - 1]! < v[offset + k + 1]!)) {
        x = v[offset + k + 1]!;
      } else {
        x = v[offset + k - 1]! + 1;
      }
      let y = x - k;
      while (x < midN && y < midM && a[prefix + x]!.text === b[prefix + y]!.text) {
        x++;
        y++;
      }
      v[offset + k] = x;
      if (x >= midN && y >= midM) {
        const rev: EditOp[] = [];
        let bx = midN;
        let by = midM;
        for (let step = d; step > 0; step--) {
          const prev = trace[step]!;
          const bk = bx - by;
          const prevK =
            bk === -step || (bk !== step && prev[offset + bk - 1]! < prev[offset + bk + 1]!)
              ? bk + 1
              : bk - 1;
          const prevX = prev[offset + prevK]!;
          const prevY = prevX - prevK;
          while (bx > prevX && by > prevY) {
            rev.push({ type: "equal", a: prefix + bx - 1, b: prefix + by - 1 });
            bx--;
            by--;
          }
          if (bx === prevX) {
            rev.push({ type: "insert", b: prefix + by - 1 });
            by--;
          } else {
            rev.push({ type: "delete", a: prefix + bx - 1 });
            bx--;
          }
        }
        while (bx > 0 && by > 0) {
          rev.push({ type: "equal", a: prefix + bx - 1, b: prefix + by - 1 });
          bx--;
          by--;
        }
        rev.reverse();
        return rev;
      }
    }
  }
  return null;
}

/**
 * Deterministic LCS/Myers word diff on token arrays.
 * Uses exact DP for typical paragraphs (<400 words) and O((N+M)D) Myers diff for long clauses.
 */
function diffTokenArrays(a: WordToken[], b: WordToken[]): EditOp[] {
  const n = a.length;
  const m = b.length;

  // Trim common prefix & suffix for speed on long clauses.
  let prefix = 0;
  while (prefix < n && prefix < m && a[prefix]!.text === b[prefix]!.text) {
    prefix++;
  }
  let suffix = 0;
  while (
    suffix < n - prefix &&
    suffix < m - prefix &&
    a[n - 1 - suffix]!.text === b[m - 1 - suffix]!.text
  ) {
    suffix++;
  }

  const ops: EditOp[] = [];
  for (let i = 0; i < prefix; i++) {
    ops.push({ type: "equal", a: i, b: i });
  }

  const midN = n - prefix - suffix;
  const midM = m - prefix - suffix;

  if (midN > 0 && midM > 0 && midN * midM <= 160_000) {
    const cols = midM + 1;
    const dp = new Int32Array((midN + 1) * cols);
    for (let i = midN - 1; i >= 0; i--) {
      for (let j = midM - 1; j >= 0; j--) {
        if (a[prefix + i]!.text === b[prefix + j]!.text) {
          dp[i * cols + j] = dp[(i + 1) * cols + (j + 1)]! + 1;
        } else {
          const down = dp[(i + 1) * cols + j]!;
          const right = dp[i * cols + (j + 1)]!;
          dp[i * cols + j] = down >= right ? down : right;
        }
      }
    }

    let i = 0;
    let j = 0;
    while (i < midN && j < midM) {
      if (a[prefix + i]!.text === b[prefix + j]!.text) {
        ops.push({ type: "equal", a: prefix + i, b: prefix + j });
        i++;
        j++;
      } else if (dp[(i + 1) * cols + j]! >= dp[i * cols + (j + 1)]!) {
        ops.push({ type: "delete", a: prefix + i });
        i++;
      } else {
        ops.push({ type: "insert", b: prefix + j });
        j++;
      }
    }
    while (i < midN) ops.push({ type: "delete", a: prefix + i++ });
    while (j < midM) ops.push({ type: "insert", b: prefix + j++ });
  } else if (midN > 0 && midM > 0) {
    const myersOps = myersDiffMid(a, b, prefix, midN, midM);
    if (myersOps) {
      ops.push(...myersOps);
    } else {
      for (let i = 0; i < midN; i++) ops.push({ type: "delete", a: prefix + i });
      for (let j = 0; j < midM; j++) ops.push({ type: "insert", b: prefix + j });
    }
  } else {
    for (let i = 0; i < midN; i++) ops.push({ type: "delete", a: prefix + i });
    for (let j = 0; j < midM; j++) ops.push({ type: "insert", b: prefix + j });
  }

  for (let s = 0; s < suffix; s++) {
    ops.push({ type: "equal", a: n - suffix + s, b: m - suffix + s });
  }

  return ops;
}

const UNIT_CONTEXT_RE =
  /^(?:days?|months?|years?|hrs?|hours?|ms|s|v|mv|c|°c|db|mb|gb|bps|pp|%|draft|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|20\d{2}|\+\/-|±)$/i;

const MODAL_CONTEXT_RE =
  /^(?:shall|must|may|should|not|be|required|to|elect|notify|disclose|verify|repayable|including|excluding|liable)$/i;

const BRIDGE_TOKEN_RE = /^(?:be|to|of|and|or|\+\/-|±|dec|nov|jan|feb|mar|apr|may|jun|jul|aug|sep|oct)$/i;

const ACCOUNTING_NEG_RE = /^\(\s*[£$€¥]?\s*\d[\d,.]*[kmbKMB%]?\s*\)$/;

function trimPunct(text: string): string {
  let s = text.replace(/^[,.;:]+|[,.;:]+$/g, "").trim();
  // Preserve accounting negative parentheses like "($100)" or "(12.5%)" so SemanticEscalator
  // computes the signed numeric delta (-100 -> +100 = +200) accurately.
  if (ACCOUNTING_NEG_RE.test(s)) {
    return s;
  }
  if (s.startsWith("(") && s.endsWith(")")) {
    return s.slice(1, -1).trim();
  }
  // Strip unmatched trailing/leading parens left behind by single-token diffs inside "(DRAFT 1)".
  if (s.endsWith(")") && !s.includes("(")) {
    s = s.slice(0, -1).trim();
  } else if (s.startsWith("(") && !s.includes(")")) {
    s = s.slice(1).trim();
  }
  return s;
}

export function diffTokens(textA: string, textB: string): TokenHunk[] {
  const tokensA = tokenizeText(textA);
  const tokensB = tokenizeText(textB);
  const ops = diffTokenArrays(tokensA, tokensB);

  const rawHunks: Array<{
    aIdx: number[];
    bIdx: number[];
    anchorA: number;
    anchorB: number;
  }> = [];
  let curA: number[] = [];
  let curB: number[] = [];
  let lastEqA = -1;
  let lastEqB = -1;
  let hunkAnchorA = 0;
  let hunkAnchorB = 0;

  const flush = () => {
    if (curA.length > 0 || curB.length > 0) {
      rawHunks.push({ aIdx: curA, bIdx: curB, anchorA: hunkAnchorA, anchorB: hunkAnchorB });
      curA = [];
      curB = [];
    }
  };

  for (let i = 0; i < ops.length; i++) {
    const op = ops[i]!;
    if (op.type === "equal") {
      const next = ops[i + 1];
      if (
        (curA.length > 0 || curB.length > 0) &&
        next &&
        next.type !== "equal" &&
        BRIDGE_TOKEN_RE.test(tokensA[op.a]!.normalized)
      ) {
        curA.push(op.a);
        curB.push(op.b);
      } else {
        flush();
        lastEqA = op.a;
        lastEqB = op.b;
      }
    } else if (op.type === "delete") {
      if (curA.length === 0 && curB.length === 0) {
        hunkAnchorA = op.a;
        hunkAnchorB = lastEqB + 1;
      }
      curA.push(op.a);
    } else {
      if (curA.length === 0 && curB.length === 0) {
        hunkAnchorA = lastEqA + 1;
        hunkAnchorB = op.b;
      }
      curB.push(op.b);
    }
  }
  flush();

  return rawHunks.map(({ aIdx, bIdx, anchorA, anchorB }) => {
    const sliceText = (tokens: WordToken[], indices: number[]): string => {
      if (indices.length === 0) return "";
      return tokens
        .slice(indices[0]!, indices[indices.length - 1]! + 1)
        .map((t) => t.text)
        .join(" ");
    };

    const beforeText = sliceText(tokensA, aIdx);
    const afterText = sliceText(tokensB, bIdx);

    const hasModal =
      aIdx.some((i) => MODAL_CONTEXT_RE.test(tokensA[i]!.normalized)) ||
      bIdx.some((i) => MODAL_CONTEXT_RE.test(tokensB[i]!.normalized));

    const expandSide = (
      tokens: WordToken[],
      indices: number[],
      anchor: number,
    ): [number, number] | undefined => {
      if (tokens.length === 0) return undefined;
      let lo: number;
      let hi: number;
      if (indices.length > 0) {
        lo = indices[0]!;
        hi = indices[indices.length - 1]!;
      } else if (hasModal) {
        // For pure modal/negation insertions/deletions (e.g. "shall notify" -> "shall not be required to notify"),
        // pull the immediate surrounding modal + verb on the unchanged side so both sides display clearly.
        lo = Math.max(0, anchor - 1);
        hi = Math.min(tokens.length - 1, anchor);
      } else {
        return undefined;
      }

      const MONTH_RE = /^(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*$/i;
      const DAY_RE = /^\d{1,2}$/;
      const YEAR_RE = /^20\d{2}$/;

      const ctxRe = hasModal ? MODAL_CONTEXT_RE : UNIT_CONTEXT_RE;
      if (lo > 0 && ctxRe.test(tokens[lo - 1]!.normalized)) lo--;
      if (hi + 1 < tokens.length && ctxRe.test(tokens[hi + 1]!.normalized)) hi++;
      if (hasModal && hi + 1 < tokens.length && MODAL_CONTEXT_RE.test(tokens[hi + 1]!.normalized)) hi++;

      // Expand full <DD> <Mon> <YYYY> date triples so month-only or day-only edits keep complete date context.
      if (!hasModal) {
        if (MONTH_RE.test(tokens[lo]!.normalized) && lo > 0 && DAY_RE.test(tokens[lo - 1]!.normalized)) {
          lo--;
        }
        if (MONTH_RE.test(tokens[hi]!.normalized) && hi + 1 < tokens.length && YEAR_RE.test(tokens[hi + 1]!.normalized)) {
          hi++;
        }
      }
      return [lo, hi];
    };

    const expA = expandSide(tokensA, aIdx, anchorA);
    const expB = expandSide(tokensB, bIdx, anchorB);

    const contextBefore = expA
      ? trimPunct(tokensA.slice(expA[0], expA[1] + 1).map((t) => t.text).join(" "))
      : trimPunct(beforeText);
    const contextAfter = expB
      ? trimPunct(tokensB.slice(expB[0], expB[1] + 1).map((t) => t.text).join(" "))
      : trimPunct(afterText);

    const rangeA: [number, number] | undefined =
      aIdx.length > 0
        ? [tokensA[aIdx[0]!]!.startChar, tokensA[aIdx[aIdx.length - 1]!]!.endChar]
        : expA
          ? [tokensA[expA[0]]!.startChar, tokensA[expA[1]]!.endChar]
          : undefined;
    const rangeB: [number, number] | undefined =
      bIdx.length > 0
        ? [tokensB[bIdx[0]!]!.startChar, tokensB[bIdx[bIdx.length - 1]!]!.endChar]
        : expB
          ? [tokensB[expB[0]]!.startChar, tokensB[expB[1]]!.endChar]
          : undefined;

    const kind: TokenHunk["kind"] =
      aIdx.length > 0 && bIdx.length > 0
        ? "replace"
        : bIdx.length > 0
          ? "insert"
          : "delete";

    return {
      kind,
      beforeText: trimPunct(beforeText),
      afterText: trimPunct(afterText),
      contextBefore,
      contextAfter,
      rangeA,
      rangeB,
    };
  });
}

/**
 * Maps a character interval [startChar, endChar] inside a stitched block back to
 * tight, merged 1-based PageBox rectangles on the original PDF page(s).
 */
export function resolveSpansToPageBoxes(
  spans: TextSpanRef[],
  range?: [number, number],
): PageBox[] {
  const boxes: PageBox[] = [];
  const start = range?.[0] ?? 0;
  const end = range?.[1] ?? Number.MAX_SAFE_INTEGER;

  for (const span of spans) {
    if (span.endChar <= start || span.startChar >= end) continue;
    const localStart = Math.max(0, start - span.startChar);
    const localEnd = Math.min(span.endChar - span.startChar, end - span.startChar);

    const x0 = span.charOffsets[localStart] ?? span.rect.x0;
    const x1 = span.charOffsets[localEnd] ?? span.rect.x1;
    const padX = 1.5;
    const padY = 1.2;

    const box: PageBox = {
      page: span.pageIndex + 1,
      rect: [
        Math.max(0, Math.min(x0, x1) - padX),
        Math.max(0, span.rect.y0 - padY),
        Math.max(x0, x1) + padX,
        span.rect.y1 + padY,
      ],
    };

    const prev = boxes[boxes.length - 1];
    if (
      prev &&
      prev.page === box.page &&
      Math.abs(prev.rect[1] - box.rect[1]) <= 4.5 &&
      box.rect[0] <= prev.rect[2] + 10
    ) {
      prev.rect[0] = Math.min(prev.rect[0], box.rect[0]);
      prev.rect[1] = Math.min(prev.rect[1], box.rect[1]);
      prev.rect[2] = Math.max(prev.rect[2], box.rect[2]);
      prev.rect[3] = Math.max(prev.rect[3], box.rect[3]);
    } else {
      boxes.push(box);
    }
  }

  return boxes;
}
