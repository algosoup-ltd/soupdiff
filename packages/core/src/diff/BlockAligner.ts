import type {
  ComparisonPolicy,
  ParagraphBlock,
  RedlineFinding,
  ScrollSyncAnchor,
  SeamAnchor,
} from "../types/index.js";
import { groupRenumberingEvents, type RenumberingEvent } from "./RenumberingGrouper.js";
import { classifyEdit, classifyWholeBlockPayload } from "./SemanticEscalator.js";
import { diffTokens, resolveSpansToPageBoxes } from "./TokenDiffer.js";

export interface ParagraphDiffResult {
  findings: Omit<RedlineFinding, "id" | "displayIndex">[];
  syncAnchors: ScrollSyncAnchor[];
  renumberedClauses: number;
}

/**
 * Computes exact inversion count per matched substantive pair in O(N log N) time
 * via a 2-pass Fenwick Tree (Binary Indexed Tree), replacing the prior O(N^2) loop.
 */
function countPairInversionsFenwick(pairs: BlockPair[]): Int32Array {
  const n = pairs.length;
  const counts = new Int32Array(n);
  if (n <= 1) return counts;

  const sortedB = pairs.map((p, i) => ({ b: p.idxB, i })).sort((x, y) => x.b - y.b);
  const rank = new Int32Array(n);
  for (let r = 0; r < n; r++) {
    rank[sortedB[r]!.i] = r + 1;
  }

  const bit = new Int32Array(n + 2);
  const add = (idx: number, delta: number) => {
    for (let x = idx; x <= n; x += x & -x) bit[x] = bit[x]! + delta;
  };
  const sum = (idx: number): number => {
    let s = 0;
    for (let x = idx; x > 0; x -= x & -x) s += bit[x]!;
    return s;
  };

  for (let i = 0; i < n; i++) {
    const r = rank[i]!;
    counts[i] = i - sum(r);
    add(r, 1);
  }

  bit.fill(0);
  for (let i = n - 1; i >= 0; i--) {
    const r = rank[i]!;
    counts[i] = counts[i]! + sum(r - 1);
    add(r, 1);
  }

  return counts;
}

/**
 * Marks indices belonging to a Longest Increasing Subsequence (LIS) of `pairs[i].idxB`
 * in O(N log N) time. Elements outside the LIS are the minimum set of relocated blocks
 * required to explain the reordering — catching adjacent unnumbered swaps (1 inversion)
 * without misclassifying stationary blocks crossed by moved clauses.
 */
function markLongestIncreasingSubsequence(pairs: BlockPair[]): Uint8Array {
  const n = pairs.length;
  const inLis = new Uint8Array(n);
  if (n === 0) return inLis;

  const tailIdx = new Int32Array(n);
  const prevIdx = new Int32Array(n).fill(-1);
  let len = 0;

  for (let i = 0; i < n; i++) {
    const val = pairs[i]!.idxB;
    let lo = 0;
    let hi = len;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (pairs[tailIdx[mid]!]!.idxB < val) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0) prevIdx[i] = tailIdx[lo - 1]!;
    tailIdx[lo] = i;
    if (lo === len) len++;
  }

  for (let k = tailIdx[len - 1]!; k !== -1; k = prevIdx[k]!) {
    inLis[k] = 1;
  }
  return inLis;
}

function seamAfterBlock(block: ParagraphBlock): SeamAnchor | undefined {
  const boxes = resolveSpansToPageBoxes(block.spans);
  const last = boxes[boxes.length - 1];
  if (!last) return undefined;
  // Span full block width for crisp visual insertion seam across the text column.
  const samePageBoxes = boxes.filter((b) => b.page === last.page);
  const x0 = Math.min(...samePageBoxes.map((b) => b.rect[0]));
  const x1 = Math.max(...samePageBoxes.map((b) => b.rect[2]));
  return { page: last.page, x0, x1, y: last.rect[3] + 4 };
}

function seamBeforeBlock(block: ParagraphBlock): SeamAnchor | undefined {
  const boxes = resolveSpansToPageBoxes(block.spans);
  const first = boxes[0];
  if (!first) return undefined;
  const samePageBoxes = boxes.filter((b) => b.page === first.page);
  const x0 = Math.min(...samePageBoxes.map((b) => b.rect[0]));
  const x1 = Math.max(...samePageBoxes.map((b) => b.rect[2]));
  return { page: first.page, x0, x1, y: Math.max(0, first.rect[1] - 4) };
}

const LEADING_NUM_RE = /^\s*(?:§\s*)?\d+(?:\.\d+)*\.?\s+/;

function normalizeForMatch(text: string): string {
  return text
    .replace(LEADING_NUM_RE, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function shingles(normalized: string, k = 3): Set<string> {
  const words = normalized.split(" ").filter(Boolean);
  const set = new Set<string>();
  if (words.length <= k) {
    if (words.length > 0) set.add(words.join(" "));
    return set;
  }
  for (let i = 0; i <= words.length - k; i++) {
    set.add(words.slice(i, i + k).join(" "));
  }
  return set;
}

function blockSimilarity(normA: string, normB: string): number {
  if (!normA || !normB) return 0;
  if (normA === normB) return 1;
  const setA = shingles(normA, 2);
  const setB = shingles(normB, 2);
  let inter = 0;
  for (const s of setA) if (setB.has(s)) inter++;
  const union = setA.size + setB.size - inter;
  const jaccard = union > 0 ? inter / union : 0;

  // Also check unigram overlap for short headings/paragraphs (< 8 words).
  const wA = new Set(normA.split(" "));
  const wB = new Set(normB.split(" "));
  let wInter = 0;
  for (const w of wA) if (wB.has(w)) wInter++;
  const wSim = (2 * wInter) / (wA.size + wB.size);

  return Math.max(jaccard, wSim * 0.92);
}

interface BlockPair {
  idxA: number;
  idxB: number;
  similarity: number;
  exactFull: boolean;
}

/**
 * R1 & R4 Block Aligner:
 * 1. Exact anchors match across any page shift (0 false positives on reflowed pages).
 * 2. Bipartite similarity pairs edited & moved clauses even when clause numbers shift (6.2 -> 7.1).
 * 3. TokenDiffer + SemanticEscalator extract exact character-mapped findings inside matched blocks.
 */
export function diffParagraphBlocks(
  blocksA: ParagraphBlock[],
  blocksB: ParagraphBlock[],
  policy?: ComparisonPolicy,
): ParagraphDiffResult {
  const matchedA = new Set<number>();
  const matchedB = new Set<number>();
  const pairs: BlockPair[] = [];

  const exactIndexB = new Map<string, number[]>();
  blocksB.forEach((b, idx) => {
    const key = b.text.replace(/\s+/g, " ").trim();
    const list = exactIndexB.get(key) ?? [];
    list.push(idx);
    exactIndexB.set(key, list);
  });

  // Pass 1: exact text anchors (ignoring page/y coordinates completely -> R1 reflow immunity).
  // Match unique exact anchors first, then pair duplicate exact blocks monotonically using
  // relative document progress so page insertions never mis-pair tiny duplicate tokens (e.g. math symbols).
  const exactCountA = new Map<string, number>();
  blocksA.forEach((a) => {
    const key = a.text.replace(/\s+/g, " ").trim();
    exactCountA.set(key, (exactCountA.get(key) ?? 0) + 1);
  });

  // Pass 1a: Unique exact anchors (1-to-1 globally -> guaranteed true anchors).
  blocksA.forEach((a, idxA) => {
    const key = a.text.replace(/\s+/g, " ").trim();
    const candidates = exactIndexB.get(key);
    if (!candidates || candidates.length !== 1 || exactCountA.get(key) !== 1) return;
    const idxB = candidates[0]!;
    matchedA.add(idxA);
    matchedB.add(idxB);
    pairs.push({ idxA, idxB, similarity: 1, exactFull: true });
  });

  // Pass 1b: Duplicate exact blocks matched monotonically relative to nearest preceding anchor.
  let lastAnchorB = -1;
  const anchorByA = new Map<number, number>(pairs.map((p) => [p.idxA, p.idxB]));
  blocksA.forEach((a, idxA) => {
    if (matchedA.has(idxA)) {
      const b = anchorByA.get(idxA);
      if (b !== undefined && b > lastAnchorB) lastAnchorB = b;
      return;
    }
    const key = a.text.replace(/\s+/g, " ").trim();
    const candidates = exactIndexB.get(key);
    if (!candidates || candidates.length === 0) return;

    // Prefer first unused candidate at or after lastAnchorB to preserve reading order across reflows.
    let chosenPos = -1;
    let bestDist = Infinity;
    const relTarget = (idxA / Math.max(1, blocksA.length)) * blocksB.length;
    for (let k = 0; k < candidates.length; k++) {
      const idxB = candidates[k]!;
      if (matchedB.has(idxB)) continue;
      if (idxB >= lastAnchorB) {
        const dist = idxB - lastAnchorB;
        if (dist < bestDist) {
          bestDist = dist;
          chosenPos = idxB;
        }
      }
    }
    if (chosenPos === -1) {
      for (let k = 0; k < candidates.length; k++) {
        const idxB = candidates[k]!;
        if (matchedB.has(idxB)) continue;
        const dist = Math.abs(idxB - relTarget);
        if (dist < bestDist) {
          bestDist = dist;
          chosenPos = idxB;
        }
      }
    }
    if (chosenPos !== -1) {
      matchedA.add(idxA);
      matchedB.add(chosenPos);
      if (chosenPos > lastAnchorB) lastAnchorB = chosenPos;
      pairs.push({ idxA, idxB: chosenPos, similarity: 1, exactFull: true });
    }
  });

  // Pass 2: greedy maximum-similarity bipartite matching over remaining blocks
  // accelerated via an inverted 2-gram + unigram index so 100p+ docs avoid O(U_A * U_B).
  const normA = blocksA.map((b) => normalizeForMatch(b.text));
  const normB = blocksB.map((b) => normalizeForMatch(b.text));

  const indexB = new Map<string, number[]>();
  const addKey = (key: string, idx: number) => {
    let list = indexB.get(key);
    if (!list) {
      list = [];
      indexB.set(key, list);
    }
    list.push(idx);
  };

  for (let j = 0; j < blocksB.length; j++) {
    if (matchedB.has(j)) continue;
    const nb = normB[j]!;
    if (!nb) continue;
    const sh = shingles(nb, 2);
    for (const s of sh) addKey(`s:${s}`, j);
    const words = nb.split(" ");
    if (words.length <= 10) {
      for (const w of words) {
        if (w.length >= 3) addKey(`w:${w}`, j);
      }
    }
  }

  const scored: Array<{ idxA: number; idxB: number; sim: number }> = [];
  for (let i = 0; i < blocksA.length; i++) {
    if (matchedA.has(i)) continue;
    const na = normA[i]!;
    if (!na) continue;
    const candidates = new Set<number>();
    for (const s of shingles(na, 2)) {
      const hits = indexB.get(`s:${s}`);
      if (hits) for (const j of hits) candidates.add(j);
    }
    const wordsA = na.split(" ");
    if (wordsA.length <= 10) {
      for (const w of wordsA) {
        if (w.length < 3) continue;
        const hits = indexB.get(`w:${w}`);
        if (hits) for (const j of hits) candidates.add(j);
      }
    }
    for (const j of candidates) {
      if (matchedB.has(j)) continue;
      const sim = blockSimilarity(na, normB[j]!);
      const leadA = (blocksA[i]!.headingPrefix ?? blocksA[i]!.text.match(LEADING_NUM_RE)?.[0].trim())?.replace(/\.$/, "");
      const leadB = (blocksB[j]!.headingPrefix ?? blocksB[j]!.text.match(LEADING_NUM_RE)?.[0].trim())?.replace(/\.$/, "");
      const sameHeadingPrefix = leadA !== undefined && leadA === leadB;
      // Short numbered headings ("3. Timestamp Server" -> "3. hashclock Server") lose their
      // shared leading number during normalizeForMatch; boost threshold when prefix matches.
      const minSim = sameHeadingPrefix ? 0.44 : 0.52;
      if (sim >= minSim) {
        scored.push({ idxA: i, idxB: j, sim: sameHeadingPrefix ? Math.max(sim, 0.55) : sim });
      }
    }
  }
  scored.sort((x, y) => y.sim - x.sim || Math.abs(x.idxA - x.idxB) - Math.abs(y.idxA - y.idxB));

  for (const cand of scored) {
    if (matchedA.has(cand.idxA) || matchedB.has(cand.idxB)) continue;
    matchedA.add(cand.idxA);
    matchedB.add(cand.idxB);
    pairs.push({ idxA: cand.idxA, idxB: cand.idxB, similarity: cand.sim, exactFull: false });
  }

  // Detect true order inversions ("moved clauses") strictly among substantive prose/clause blocks
  // (ignoring tiny <=3-word math/diagram fragments that legitimately duplicate across LaTeX pages).
  const isSubstantiveBlock = (b: ParagraphBlock): boolean => {
    const words = b.text.trim().split(/\s+/).filter(Boolean);
    return words.length >= 5 || (b.headingPrefix !== undefined && words.length >= 3);
  };
  const orderedByA = [...pairs].sort((x, y) => x.idxA - y.idxA);
  const substantivePairs = orderedByA.filter(
    (p) => isSubstantiveBlock(blocksA[p.idxA]!) && isSubstantiveBlock(blocksB[p.idxB]!),
  );
  const movedSet = new Set<BlockPair>();
  const inversionCounts = countPairInversionsFenwick(substantivePairs);
  // Apply mandatory renumbered-inversion moves first, then run LIS over the remaining pairs
  // so relocating & renumbering one clause (e.g. 2.1 -> 1.0 above 1.1) never marks stationary
  // neighbour 1.1 as a second move.
  const remainingForLis: BlockPair[] = [];
  for (let i = 0; i < substantivePairs.length; i++) {
    const p = substantivePairs[i]!;
    const a = blocksA[p.idxA]!;
    const b = blocksB[p.idxB]!;
    const prefixChanged =
      a.headingPrefix !== undefined &&
      b.headingPrefix !== undefined &&
      a.headingPrefix.replace(/\.$/, "") !== b.headingPrefix.replace(/\.$/, "");
    if (prefixChanged && inversionCounts[i]! >= 1) {
      movedSet.add(p);
    } else {
      remainingForLis.push(p);
    }
  }
  const inLis = markLongestIncreasingSubsequence(remainingForLis);
  for (let i = 0; i < remainingForLis.length; i++) {
    if (!inLis[i]) {
      movedSet.add(remainingForLis[i]!);
    }
  }

  const findings: Omit<RedlineFinding, "id" | "displayIndex">[] = [];
  const renumberingEvents: RenumberingEvent[] = [];

  // Emit diffs for every matched pair that either moved, renumbered, or changed body tokens.
  for (const p of orderedByA) {
    const a = blocksA[p.idxA]!;
    const b = blocksB[p.idxB]!;
    const isMoved = movedSet.has(p);

    if (p.exactFull && !isMoved) continue;

    const prefixChanged =
      a.headingPrefix !== undefined &&
      b.headingPrefix !== undefined &&
      a.headingPrefix.replace(/\.$/, "") !== b.headingPrefix.replace(/\.$/, "");

    const clauseTag = prefixChanged
      ? `Clause ${a.headingPrefix} → ${b.headingPrefix}`
      : a.headingPrefix
        ? `Clause ${a.headingPrefix}`
        : b.headingPrefix
          ? `Clause ${b.headingPrefix}`
          : `Paragraph p.${a.pageRange[0] + 1}`;

    if (isMoved) {
      findings.push({
        category: "CLAUSE_MOVED",
        operation: "MOVE",
        location: "PROSE",
        classification: "STRUCTURE",
        severity: "MEDIUM",
        ruleId: "CORE_CLAUSE_MOVED",
        ruleRationale: `Clause relocated from p.${a.pageRange[0] + 1} to p.${b.pageRange[0] + 1}.`,
        title: `Clause moved: ${clauseTag}`,
        beforeText: a.text.slice(0, 140),
        afterText: b.text.slice(0, 140),
        contextLabel: `${clauseTag} · p.${a.pageRange[0] + 1} → p.${b.pageRange[0] + 1}`,
        boxesA: resolveSpansToPageBoxes(a.spans),
        boxesB: resolveSpansToPageBoxes(b.spans),
      });
    }

    // Always strip leading clause number when prefix changed (moved OR renumbered cascade),
    // so "2.2 -> 2.3" never masquerades as a HIGH financial numeric edit while inner body
    // edits inside a renumbered clause are still caught 100%.
    let offsetA = 0;
    let offsetB = 0;
    if (prefixChanged) {
      offsetA = a.text.match(LEADING_NUM_RE)?.[0].length ?? 0;
      offsetB = b.text.match(LEADING_NUM_RE)?.[0].length ?? 0;
    }

    const hunks = diffTokens(a.text.slice(offsetA), b.text.slice(offsetB));

    if (!isMoved && prefixChanged) {
      renumberingEvents.push({
        fromPrefix: a.headingPrefix!,
        toPrefix: b.headingPrefix!,
        boxesA: resolveSpansToPageBoxes(a.spans, [0, Math.max(1, offsetA)]),
        boxesB: resolveSpansToPageBoxes(b.spans, [0, Math.max(1, offsetB)]),
        bodyUnchanged: hunks.length === 0,
      });
    }

    // Coalesce multiple benign non-HIGH edits on a single short ALL-CAPS banner/title line
    // into one unified heading finding instead of fragmenting into micro-diffs.
    const rawA = a.text.slice(offsetA);
    const rawB = b.text.slice(offsetB);
    const isShortBannerLine =
      !isMoved &&
      hunks.length >= 2 &&
      rawA.length <= 110 &&
      rawB.length <= 110 &&
      !/[a-z]/.test(rawA) &&
      !/[a-z]/.test(rawB);

    const classifiedHunks = hunks.map((h) => ({
      h,
      cls: classifyEdit(h.beforeText, h.afterText, h.contextBefore, h.contextAfter, "TEXT_EDIT", policy),
    }));

    if (isShortBannerLine && classifiedHunks.every((c) => c.cls.severity !== "HIGH")) {
      const firstH = classifiedHunks[0]!.h;
      const lastH = classifiedHunks[classifiedHunks.length - 1]!.h;
      const spanA: [number, number] | undefined =
        firstH.rangeA && lastH.rangeA ? [firstH.rangeA[0] + offsetA, lastH.rangeA[1] + offsetA] : undefined;
      const spanB: [number, number] | undefined =
        firstH.rangeB && lastH.rangeB ? [firstH.rangeB[0] + offsetB, lastH.rangeB[1] + offsetB] : undefined;
      const mergedBefore = spanA ? a.text.slice(spanA[0], spanA[1]).trim() : rawA.trim();
      const mergedAfter = spanB ? b.text.slice(spanB[0], spanB[1]).trim() : rawB.trim();
      findings.push({
        category: "TEXT_EDIT",
        operation: "REPLACE",
        location: "PROSE",
        classification: "TEXT",
        severity: "MEDIUM",
        ruleId: "CORE_BANNER_EDIT",
        ruleRationale: "Coalesced short uppercase banner/title line edits.",
        title: `Banner edited: "${mergedBefore.slice(0, 42)}${mergedBefore.length > 42 ? "…" : ""}" → "${mergedAfter.slice(0, 42)}${mergedAfter.length > 42 ? "…" : ""}"`,
        beforeText: mergedBefore,
        afterText: mergedAfter,
        contextLabel: clauseTag,
        boxesA: spanA ? resolveSpansToPageBoxes(a.spans, spanA) : resolveSpansToPageBoxes(a.spans),
        boxesB: spanB ? resolveSpansToPageBoxes(b.spans, spanB) : resolveSpansToPageBoxes(b.spans),
      });
      continue;
    }

    for (const { h, cls } of classifiedHunks) {
      const rangeA: [number, number] | undefined = h.rangeA
        ? [h.rangeA[0] + offsetA, h.rangeA[1] + offsetA]
        : undefined;
      const rangeB: [number, number] | undefined = h.rangeB
        ? [h.rangeB[0] + offsetB, h.rangeB[1] + offsetB]
        : undefined;

      const boxesA = rangeA ? resolveSpansToPageBoxes(a.spans, rangeA) : resolveSpansToPageBoxes(a.spans);
      const boxesB = rangeB ? resolveSpansToPageBoxes(b.spans, rangeB) : resolveSpansToPageBoxes(b.spans);

      findings.push({
        category: cls.category,
        operation: h.kind === "insert" ? "INSERT" : h.kind === "delete" ? "DELETE" : "REPLACE",
        location: "PROSE",
        classification: cls.classification,
        severity: cls.severity,
        ruleId: cls.ruleId,
        ruleRationale: cls.ruleRationale,
        title: cls.headline,
        beforeText: h.contextBefore || h.beforeText || undefined,
        afterText: h.contextAfter || h.afterText || undefined,
        contextLabel: isMoved ? `${clauseTag} (inside moved clause)` : clauseTag,
        numericDelta: cls.numericDelta,
        boxesA,
        boxesB,
      });
    }
  }

  const groupedRenumbering = groupRenumberingEvents(renumberingEvents);
  findings.push(...groupedRenumbering.findings);

  // Build monotonic scroll-sync anchors from matched, non-moved blocks.
  const syncAnchors: ScrollSyncAnchor[] = [];
  const pairByA = new Map<number, BlockPair>();
  const pairByB = new Map<number, BlockPair>();
  for (const p of orderedByA) {
    pairByA.set(p.idxA, p);
    pairByB.set(p.idxB, p);
    if (movedSet.has(p)) continue;
    const boxA = resolveSpansToPageBoxes(blocksA[p.idxA]!.spans)[0];
    const boxB = resolveSpansToPageBoxes(blocksB[p.idxB]!.spans)[0];
    if (boxA && boxB) {
      syncAnchors.push({
        pageA: boxA.page,
        yA: boxA.rect[1],
        pageB: boxB.page,
        yB: boxB.rect[1],
      });
    }
  }

  // Helper: detects standalone section headings (e.g. "3. REPRESENTATIONS & COMPLETION MECHANICS"
  // or ALL-CAPS addendum/schedule banners) so contiguous newly inserted/deleted heading + child
  // sub-clauses or unnumbered section body paragraphs merge cleanly.
  const isStandaloneSectionHeading = (block: ParagraphBlock): boolean => {
    const clean = block.text.replace(/\s+/g, " ").trim();
    if (clean.length > 90) return false;
    const barePrefix = block.headingPrefix?.replace(/[.)]+$/, "");
    if (barePrefix && /^\d+$/.test(barePrefix) && !/[a-z]/.test(clean)) {
      return true;
    }
    if (/^(?:SECTION|ARTICLE|PART|SCHEDULE|EXHIBIT)\s+[A-Z0-9]+/i.test(clean) && clean.split(" ").length <= 12) {
      return true;
    }
    return !block.headingPrefix && clean.length >= 8 && !/[a-z]/.test(clean) && /[A-Z]{3,}/.test(clean);
  };

  const isChildOfSectionHeading = (head: ParagraphBlock, next: ParagraphBlock): boolean => {
    if (head.pageRange[1] !== next.pageRange[0]) return false;
    const headBase = head.headingPrefix?.replace(/[.)]+$/, "");
    if (headBase && next.headingPrefix) {
      return next.headingPrefix.startsWith(`${headBase}.`);
    }
    if (!head.headingPrefix && !next.headingPrefix && !isStandaloneSectionHeading(next)) {
      return true;
    }
    return false;
  };

  // Pass 3: Unmatched insertions in B (anchored to exact seam on A!).
  for (let idxB = 0; idxB < blocksB.length; idxB++) {
    if (matchedB.has(idxB)) continue;
    const b = blocksB[idxB]!;
    let anchorA: SeamAnchor | undefined;
    for (let prev = idxB - 1; prev >= 0; prev--) {
      const mp = pairByB.get(prev);
      if (mp && !movedSet.has(mp)) {
        anchorA = seamAfterBlock(blocksA[mp.idxA]!);
        break;
      }
    }
    if (!anchorA) {
      for (let next = idxB + 1; next < blocksB.length; next++) {
        const mp = pairByB.get(next);
        if (mp && !movedSet.has(mp)) {
          anchorA = seamBeforeBlock(blocksA[mp.idxA]!);
          break;
        }
      }
    }

    // Group standalone inserted section heading with its contiguous newly inserted child clause(s).
    const groupedBlocks: ParagraphBlock[] = [b];
    if (isStandaloneSectionHeading(b)) {
      while (
        idxB + 1 < blocksB.length &&
        !matchedB.has(idxB + 1) &&
        isChildOfSectionHeading(b, blocksB[idxB + 1]!)
      ) {
        idxB++;
        groupedBlocks.push(blocksB[idxB]!);
      }
    }

    const combinedText = groupedBlocks.map((gb) => gb.text.replace(/\s+/g, " ").trim()).join(" — ");
    const combinedBoxes = groupedBlocks.flatMap((gb) => resolveSpansToPageBoxes(gb.spans));
    const leadLabel =
      groupedBlocks.length > 1 && b.headingPrefix
        ? `section ${b.headingPrefix}`
        : b.headingPrefix
          ? `clause ${b.headingPrefix}`
          : "paragraph";

    const payloadCls = classifyWholeBlockPayload(combinedText, "INSERT", "PROSE", policy);
    findings.push({
      category: "TEXT_EDIT",
      operation: "INSERT",
      location: "PROSE",
      classification: payloadCls.classification,
      severity: payloadCls.severity,
      ruleId: payloadCls.ruleId,
      ruleRationale: payloadCls.ruleRationale,
      title: `Inserted ${leadLabel}: "${combinedText.slice(0, 68)}${combinedText.length > 68 ? "…" : ""}"`,
      afterText: combinedText,
      contextLabel: b.headingPrefix
        ? `${groupedBlocks.length > 1 ? "Section" : "Clause"} ${b.headingPrefix} · p.${b.pageRange[0] + 1}`
        : `Inserted on p.${b.pageRange[0] + 1}`,
      numericDelta: payloadCls.numericDelta,
      boxesA: [],
      boxesB: combinedBoxes,
      anchorA,
    });
  }

  // Pass 4: Unmatched deletions from A (anchored to exact seam on B!).
  for (let idxA = 0; idxA < blocksA.length; idxA++) {
    if (matchedA.has(idxA)) continue;
    const a = blocksA[idxA]!;
    let anchorB: SeamAnchor | undefined;
    for (let prev = idxA - 1; prev >= 0; prev--) {
      const mp = pairByA.get(prev);
      if (mp && !movedSet.has(mp)) {
        anchorB = seamAfterBlock(blocksB[mp.idxB]!);
        break;
      }
    }
    if (!anchorB) {
      for (let next = idxA + 1; next < blocksA.length; next++) {
        const mp = pairByA.get(next);
        if (mp && !movedSet.has(mp)) {
          anchorB = seamBeforeBlock(blocksB[mp.idxB]!);
          break;
        }
      }
    }

    const groupedBlocks: ParagraphBlock[] = [a];
    if (isStandaloneSectionHeading(a)) {
      while (
        idxA + 1 < blocksA.length &&
        !matchedA.has(idxA + 1) &&
        isChildOfSectionHeading(a, blocksA[idxA + 1]!)
      ) {
        idxA++;
        groupedBlocks.push(blocksA[idxA]!);
      }
    }

    const combinedText = groupedBlocks.map((ga) => ga.text.replace(/\s+/g, " ").trim()).join(" — ");
    const combinedBoxes = groupedBlocks.flatMap((ga) => resolveSpansToPageBoxes(ga.spans));
    const leadLabel =
      groupedBlocks.length > 1 && a.headingPrefix
        ? `section ${a.headingPrefix}`
        : a.headingPrefix
          ? `clause ${a.headingPrefix}`
          : "paragraph";

    const payloadCls = classifyWholeBlockPayload(combinedText, "DELETE", "PROSE", policy);
    findings.push({
      category: "TEXT_EDIT",
      operation: "DELETE",
      location: "PROSE",
      classification: payloadCls.classification,
      severity: payloadCls.severity,
      ruleId: payloadCls.ruleId,
      ruleRationale: payloadCls.ruleRationale,
      title: `Removed ${leadLabel}: "${combinedText.slice(0, 68)}${combinedText.length > 68 ? "…" : ""}"`,
      beforeText: combinedText,
      contextLabel: a.headingPrefix
        ? `${groupedBlocks.length > 1 ? "Section" : "Clause"} ${a.headingPrefix} · p.${a.pageRange[0] + 1}`
        : `Removed from p.${a.pageRange[0] + 1}`,
      numericDelta: payloadCls.numericDelta,
      boxesA: combinedBoxes,
      boxesB: [],
      anchorB,
    });
  }

  return {
    findings,
    syncAnchors,
    renumberedClauses: groupedRenumbering.totalRenumbered,
  };
}
