import type {
  ParagraphBlock,
  RedlineFinding,
  ScrollSyncAnchor,
  SeamAnchor,
} from "../types/index.js";
import { groupRenumberingEvents, type RenumberingEvent } from "./RenumberingGrouper.js";
import { classifyEdit } from "./SemanticEscalator.js";
import { diffTokens, resolveSpansToPageBoxes } from "./TokenDiffer.js";

export interface ParagraphDiffResult {
  findings: Omit<RedlineFinding, "id">[];
  syncAnchors: ScrollSyncAnchor[];
  renumberedClauses: number;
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
  blocksA.forEach((a, idxA) => {
    const key = a.text.replace(/\s+/g, " ").trim();
    const candidates = exactIndexB.get(key);
    if (!candidates || candidates.length === 0) return;
    // Prefer closest relative position when duplicate headings/lines exist.
    let chosenPos = -1;
    let bestDist = Infinity;
    for (let k = 0; k < candidates.length; k++) {
      const idxB = candidates[k]!;
      if (matchedB.has(idxB)) continue;
      const dist = Math.abs(idxA - idxB);
      if (dist < bestDist) {
        bestDist = dist;
        chosenPos = idxB;
      }
    }
    if (chosenPos !== -1) {
      matchedA.add(idxA);
      matchedB.add(chosenPos);
      pairs.push({ idxA, idxB: chosenPos, similarity: 1, exactFull: true });
    }
  });

  // Pass 2: greedy maximum-similarity bipartite matching over remaining blocks.
  const normA = blocksA.map((b) => normalizeForMatch(b.text));
  const normB = blocksB.map((b) => normalizeForMatch(b.text));

  const scored: Array<{ idxA: number; idxB: number; sim: number }> = [];
  for (let i = 0; i < blocksA.length; i++) {
    if (matchedA.has(i)) continue;
    for (let j = 0; j < blocksB.length; j++) {
      if (matchedB.has(j)) continue;
      const sim = blockSimilarity(normA[i]!, normB[j]!);
      if (sim >= 0.52) {
        scored.push({ idxA: i, idxB: j, sim });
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

  // Detect true order inversions ("moved clauses") against monotonically ordered anchor pairs.
  const orderedByA = [...pairs].sort((x, y) => x.idxA - y.idxA);
  const movedSet = new Set<BlockPair>();
  for (let i = 0; i < orderedByA.length; i++) {
    const p = orderedByA[i]!;
    const a = blocksA[p.idxA]!;
    const b = blocksB[p.idxB]!;
    const prefixChanged =
      a.headingPrefix !== undefined &&
      b.headingPrefix !== undefined &&
      a.headingPrefix !== b.headingPrefix;

    // Count how many matched neighbours crossed order around this pair.
    let inversions = 0;
    for (const other of orderedByA) {
      if (other === p) continue;
      if ((other.idxA < p.idxA && other.idxB > p.idxB) || (other.idxA > p.idxA && other.idxB < p.idxB)) {
        inversions++;
      }
    }
    if (inversions >= 2 || (prefixChanged && inversions >= 1)) {
      movedSet.add(p);
    }
  }

  const findings: Omit<RedlineFinding, "id">[] = [];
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
      a.headingPrefix !== b.headingPrefix;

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
        severity: "MEDIUM",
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

    for (const h of hunks) {
      const rangeA: [number, number] | undefined = h.rangeA
        ? [h.rangeA[0] + offsetA, h.rangeA[1] + offsetA]
        : undefined;
      const rangeB: [number, number] | undefined = h.rangeB
        ? [h.rangeB[0] + offsetB, h.rangeB[1] + offsetB]
        : undefined;

      const cls = classifyEdit(h.beforeText, h.afterText, h.contextBefore, h.contextAfter);
      const boxesA = rangeA ? resolveSpansToPageBoxes(a.spans, rangeA) : resolveSpansToPageBoxes(a.spans);
      const boxesB = rangeB ? resolveSpansToPageBoxes(b.spans, rangeB) : resolveSpansToPageBoxes(b.spans);

      findings.push({
        category: cls.category,
        severity: cls.severity,
        title: cls.headline,
        beforeText: h.contextBefore || h.beforeText || undefined,
        afterText: h.contextAfter || h.afterText || undefined,
        contextLabel: isMoved ? `${clauseTag} (inside moved clause)` : clauseTag,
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

  // Pass 3: Unmatched insertions in B (anchored to exact seam on A!).
  blocksB.forEach((b, idxB) => {
    if (matchedB.has(idxB)) return;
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

    const preview = b.text.replace(/\s+/g, " ").trim();
    findings.push({
      category: "TEXT_EDIT",
      severity: "MEDIUM",
      title: `Inserted ${b.headingPrefix ? `clause ${b.headingPrefix}` : "paragraph"}: "${preview.slice(0, 60)}${preview.length > 60 ? "…" : ""}"`,
      afterText: preview,
      contextLabel: b.headingPrefix ? `Clause ${b.headingPrefix} · p.${b.pageRange[0] + 1}` : `Inserted on p.${b.pageRange[0] + 1}`,
      boxesA: [],
      boxesB: resolveSpansToPageBoxes(b.spans),
      anchorA,
    });
  });

  // Pass 4: Unmatched deletions from A (anchored to exact seam on B!).
  blocksA.forEach((a, idxA) => {
    if (matchedA.has(idxA)) return;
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

    const preview = a.text.replace(/\s+/g, " ").trim();
    findings.push({
      category: "TEXT_EDIT",
      severity: "MEDIUM",
      title: `Removed ${a.headingPrefix ? `clause ${a.headingPrefix}` : "paragraph"}: "${preview.slice(0, 60)}${preview.length > 60 ? "…" : ""}"`,
      beforeText: preview,
      contextLabel: a.headingPrefix ? `Clause ${a.headingPrefix} · p.${a.pageRange[0] + 1}` : `Removed from p.${a.pageRange[0] + 1}`,
      boxesA: resolveSpansToPageBoxes(a.spans),
      boxesB: [],
      anchorB,
    });
  });

  return {
    findings,
    syncAnchors,
    renumberedClauses: groupedRenumbering.totalRenumbered,
  };
}
