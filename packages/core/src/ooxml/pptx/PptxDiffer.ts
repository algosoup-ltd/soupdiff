import { sha256Hex } from "../../crypto/sha256.js";
import { diffTables } from "../../diff/TableDiffer.js";
import { classifyEdit, classifyWholeBlockPayload } from "../../diff/SemanticEscalator.js";
import { diffTokens } from "../../diff/TokenDiffer.js";
import type {
  CompareOptions,
  PageBox,
  PageCoverageRecord,
  PdfRedlineReport,
  RedlineFinding,
  ScrollSyncAnchor,
} from "../../types/index.js";
import {
  applyPolicyFilters,
  assignDeterministicFindingIds,
  buildTerminalReport,
  SOUPDIFF_VERSION,
} from "../../index.js";
import { extractPptxDeck, type SlideModel, type SlideShapeModel } from "./PptxExtractor.js";
import { detectDuplicateBuildUpSlides } from "./SlideDeduplicator.js";

function shingles2(text: string): Set<string> {
  const words = text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, " ")
    .split(/\s+/)
    .filter(Boolean);
  const s = new Set<string>();
  if (words.length <= 2) {
    if (words.length > 0) s.add(words.join(" "));
    return s;
  }
  for (let i = 0; i < words.length - 1; i++) {
    s.add(`${words[i]} ${words[i + 1]}`);
  }
  return s;
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 && b.size === 0) return 1;
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}

function slideSimilarity(a: SlideModel, b: SlideModel): number {
  const titleSim = jaccard(shingles2(a.title), shingles2(b.title));
  const bodySim = jaccard(
    shingles2(a.shapes.map((s) => s.text).join(" ")),
    shingles2(b.shapes.map((s) => s.text).join(" ")),
  );
  const tableChartTextA = [
    ...a.tables.map((t) => t.headers.join(" ")),
    ...a.charts.map((c) => c.title ?? ""),
  ].join(" ");
  const tableChartTextB = [
    ...b.tables.map((t) => t.headers.join(" ")),
    ...b.charts.map((c) => c.title ?? ""),
  ].join(" ");
  const tcSim =
    tableChartTextA || tableChartTextB
      ? jaccard(shingles2(tableChartTextA), shingles2(tableChartTextB))
      : bodySim;
  return titleSim * 0.35 + bodySim * 0.45 + tcSim * 0.2;
}

function slideBox(slide: SlideModel): PageBox {
  return { page: slide.slideNumber, rect: [0, 0, slide.widthPt, slide.heightPt] };
}

function shapeBox(slide: SlideModel, shape: SlideShapeModel): PageBox {
  return {
    page: slide.slideNumber,
    rect: [shape.rect.x0, shape.rect.y0, shape.rect.x1, shape.rect.y1],
  };
}

/**
 * Compares two `.pptx` slide decks 100% locally in Browser or Node.js:
 * - Aligns slides across insertions, deletions, and reorders (Fenwick-style order check).
 * - Diffs shapes/bullets, native PowerPoint tables, embedded chart series values, speaker notes, and media swaps.
 * - Detects incremental build-up duplicate slide chains (optionally collapsing them).
 */
export function comparePptxDecks(
  bytesA: Uint8Array,
  bytesB: Uint8Array,
  options: CompareOptions = {},
): PdfRedlineReport {
  const startedAt = Date.now();
  const docAHash = sha256Hex(bytesA);
  const docBHash = sha256Hex(bytesB);

  const deckA = extractPptxDeck(bytesA);
  const deckB = extractPptxDeck(bytesB);

  // Astra #17: Enforce maxPages budget uniformly on PPTX slides too.
  if (
    options.limits?.maxPages !== undefined &&
    (deckA.slides.length > options.limits.maxPages || deckB.slides.length > options.limits.maxPages)
  ) {
    return buildTerminalReport({
      status: "BUDGET_EXCEEDED",
      extractorName: "pptx-ooxml",
      durationMs: Date.now() - startedAt,
      pagesA: deckA.slides.length,
      pagesB: deckB.slides.length,
      docAHash,
      docBHash,
      formatA: "pptx",
      formatB: "pptx",
      issues: [
        {
          code: "BUDGET_EXCEEDED",
          side: deckA.slides.length > options.limits.maxPages ? "A" : "B",
          pages: [],
          message: `PPTX deck slide count (${Math.max(deckA.slides.length, deckB.slides.length)}) exceeds maxPages budget (${options.limits.maxPages}).`,
        },
      ],
      effectiveOptions: {
        suppressMargins: options.suppressMargins ?? true,
        ocrMode: "off",
        policyApplied: Boolean(options.policy),
      },
    });
  }

  const chainsA = detectDuplicateBuildUpSlides(deckA.slides);
  const chainsB = detectDuplicateBuildUpSlides(deckB.slides);

  const supersededA = new Set(chainsA.flatMap((c) => c.supersededSlideNumbers));
  const supersededB = new Set(chainsB.flatMap((c) => c.supersededSlideNumbers));

  const slidesA = options.collapseDuplicateSlides
    ? deckA.slides.filter((s) => !supersededA.has(s.slideNumber))
    : deckA.slides;
  const slidesB = options.collapseDuplicateSlides
    ? deckB.slides.filter((s) => !supersededB.has(s.slideNumber))
    : deckB.slides;

  const matchedA = new Set<number>();
  const matchedB = new Set<number>();
  const pairs: Array<{ ai: number; bi: number; exact: boolean }> = [];

  // Pass 1: Exact slide fingerprint match
  const fpBucketsB = new Map<string, number[]>();
  slidesB.forEach((s, bi) => {
    const list = fpBucketsB.get(s.fingerprint) ?? [];
    list.push(bi);
    fpBucketsB.set(s.fingerprint, list);
  });
  slidesA.forEach((s, ai) => {
    const bucket = fpBucketsB.get(s.fingerprint);
    if (!bucket || bucket.length === 0) return;
    const bi = bucket.shift()!;
    matchedA.add(ai);
    matchedB.add(bi);
    pairs.push({ ai, bi, exact: true });
  });

  // Pass 2: Similarity bipartite slide alignment
  const cands: Array<{ ai: number; bi: number; sim: number }> = [];
  for (let ai = 0; ai < slidesA.length; ai++) {
    if (matchedA.has(ai)) continue;
    for (let bi = 0; bi < slidesB.length; bi++) {
      if (matchedB.has(bi)) continue;
      const sim = slideSimilarity(slidesA[ai]!, slidesB[bi]!);
      if (sim >= 0.38) {
        cands.push({ ai, bi, sim });
      }
    }
  }
  cands.sort((x, y) => y.sim - x.sim || Math.abs(x.ai - x.bi) - Math.abs(y.ai - y.bi));
  for (const c of cands) {
    if (matchedA.has(c.ai) || matchedB.has(c.bi)) continue;
    matchedA.add(c.ai);
    matchedB.add(c.bi);
    pairs.push({ ai: c.ai, bi: c.bi, exact: false });
  }

  pairs.sort((x, y) => x.ai - y.ai);

  // Detect reordered slides (inversions across matched pairs).
  const reorderedPairs = new Set<number>();
  for (let i = 0; i < pairs.length; i++) {
    let inv = 0;
    for (let j = 0; j < pairs.length; j++) {
      if (i === j) continue;
      if (
        (pairs[j]!.ai < pairs[i]!.ai && pairs[j]!.bi > pairs[i]!.bi) ||
        (pairs[j]!.ai > pairs[i]!.ai && pairs[j]!.bi < pairs[i]!.bi)
      ) {
        inv++;
      }
    }
    if (inv >= 1) reorderedPairs.add(i);
  }

  const findings: Omit<RedlineFinding, "id" | "displayIndex">[] = [];
  const syncAnchors: ScrollSyncAnchor[] = [];

  // Report incremental build-up duplicate chains on B (Rifat's dedup detector).
  for (const chain of chainsB) {
    const finalSlide = deckB.slides.find((s) => s.slideNumber === chain.finalSlideNumber);
    findings.push({
      category: "CLAUSE_RENUMBERED",
      operation: "SLIDE_DUPLICATE_BUILDUP",
      location: "SLIDE_SHAPE",
      classification: "STRUCTURE",
      severity: "LOW",
      ruleId: "CORE_PPTX_DUPLICATE_BUILDUP",
      ruleRationale: `${chain.supersededSlideNumbers.length} incremental build-up slide(s) are strict prefixes of Slide ${chain.finalSlideNumber}.`,
      title: `Incremental build-up slides ${chain.slideNumbers.join(", ")} ("${chain.title.slice(0, 42)}")`,
      contextLabel: `Slides ${chain.slideNumbers.join(", ")} → keep Slide ${chain.finalSlideNumber}`,
      boxesA: [],
      boxesB: finalSlide ? [slideBox(finalSlide)] : [],
      duplicateSlideGroup: chain.slideNumbers,
    });
  }

  // Diff matched slides
  pairs.forEach((pair, pi) => {
    const sA = slidesA[pair.ai]!;
    const sB = slidesB[pair.bi]!;
    syncAnchors.push({ pageA: sA.slideNumber, yA: 0, pageB: sB.slideNumber, yB: 0 });

    if (reorderedPairs.has(pi)) {
      findings.push({
        category: "CLAUSE_MOVED",
        operation: "SLIDE_REORDER",
        location: "SLIDE_SHAPE",
        classification: "STRUCTURE",
        severity: "MEDIUM",
        ruleId: "CORE_PPTX_SLIDE_REORDERED",
        ruleRationale: `Slide moved from position ${sA.slideNumber} to ${sB.slideNumber}.`,
        title: `Slide reordered: Slide ${sA.slideNumber} → Slide ${sB.slideNumber} ("${sB.title.slice(0, 42)}")`,
        beforeText: sA.title,
        afterText: sB.title,
        contextLabel: `Slide ${sA.slideNumber} → Slide ${sB.slideNumber}`,
        boxesA: [slideBox(sA)],
        boxesB: [slideBox(sB)],
      });
    }

    if (pair.exact) return;

    // 1. Diff shapes/bullets inside the matched slide
    const matchedShapeA = new Set<number>();
    const matchedShapeB = new Set<number>();
    const shapePairs: Array<{ sa: SlideShapeModel; sb: SlideShapeModel }> = [];

    sA.shapes.forEach((sa, si) => {
      const exactIdx = sB.shapes.findIndex(
        (sb, sj) => !matchedShapeB.has(sj) && sa.text === sb.text,
      );
      if (exactIdx >= 0) {
        matchedShapeA.add(si);
        matchedShapeB.add(exactIdx);
      }
    });

    const shapeCands: Array<{ si: number; sj: number; score: number }> = [];
    sA.shapes.forEach((sa, si) => {
      if (matchedShapeA.has(si)) return;
      sB.shapes.forEach((sb, sj) => {
        if (matchedShapeB.has(sj)) return;
        const textSim = jaccard(shingles2(sa.text), shingles2(sb.text));
        const samePh = sa.placeholderType && sa.placeholderType === sb.placeholderType ? 0.25 : 0;
        const score = textSim + samePh;
        if (score >= 0.25) shapeCands.push({ si, sj, score });
      });
    });
    shapeCands.sort((x, y) => y.score - x.score);
    for (const sc of shapeCands) {
      if (matchedShapeA.has(sc.si) || matchedShapeB.has(sc.sj)) continue;
      matchedShapeA.add(sc.si);
      matchedShapeB.add(sc.sj);
      shapePairs.push({ sa: sA.shapes[sc.si]!, sb: sB.shapes[sc.sj]! });
    }

    for (const { sa, sb } of shapePairs) {
      const hunks = diffTokens(sa.text, sb.text);
      for (const h of hunks) {
        const cls = classifyEdit(
          h.beforeText,
          h.afterText,
          h.contextBefore,
          h.contextAfter,
          "TEXT_EDIT",
          options.policy,
        );
        findings.push({
          category: cls.category,
          operation: h.kind === "insert" ? "INSERT" : h.kind === "delete" ? "DELETE" : "REPLACE",
          location: "SLIDE_SHAPE",
          classification: cls.classification,
          severity: cls.severity,
          ruleId: cls.ruleId,
          ruleRationale: cls.ruleRationale,
          title: `Slide ${sB.slideNumber} (${sb.name}): ${cls.headline}`,
          beforeText: h.contextBefore || h.beforeText || undefined,
          afterText: h.contextAfter || h.afterText || undefined,
          contextLabel: `Slide ${sB.slideNumber} · ${sB.title.slice(0, 36)} · ${sb.name}`,
          numericDelta: cls.numericDelta,
          boxesA: [shapeBox(sA, sa)],
          boxesB: [shapeBox(sB, sb)],
        });
      }
    }

    // Inserted / deleted shapes inside matched slide
    sB.shapes.forEach((sb, sj) => {
      if (matchedShapeB.has(sj)) return;
      const cls = classifyWholeBlockPayload(sb.text, "INSERT", "SLIDE_SHAPE", options.policy);
      findings.push({
        category: "TEXT_EDIT",
        operation: "INSERT",
        location: "SLIDE_SHAPE",
        classification: cls.classification,
        severity: cls.severity,
        ruleId: cls.ruleId,
        ruleRationale: cls.ruleRationale,
        title: `Slide ${sB.slideNumber}: Added text box "${sb.text.slice(0, 52)}"`,
        afterText: sb.text,
        contextLabel: `Slide ${sB.slideNumber} · ${sb.name}`,
        numericDelta: cls.numericDelta,
        boxesA: [],
        boxesB: [shapeBox(sB, sb)],
      });
    });

    sA.shapes.forEach((sa, si) => {
      if (matchedShapeA.has(si)) return;
      const cls = classifyWholeBlockPayload(sa.text, "DELETE", "SLIDE_SHAPE", options.policy);
      findings.push({
        category: "TEXT_EDIT",
        operation: "DELETE",
        location: "SLIDE_SHAPE",
        classification: cls.classification,
        severity: cls.severity,
        ruleId: cls.ruleId,
        ruleRationale: cls.ruleRationale,
        title: `Slide ${sA.slideNumber}: Removed text box "${sa.text.slice(0, 52)}"`,
        beforeText: sa.text,
        contextLabel: `Slide ${sA.slideNumber} · ${sa.name}`,
        numericDelta: cls.numericDelta,
        boxesA: [shapeBox(sA, sa)],
        boxesB: [],
      });
    });

    // 2. Native PowerPoint tables
    const slideTableFindings = diffTables(sA.tables, sB.tables, options.policy);
    findings.push(...slideTableFindings);

    // 3. Embedded charts (mapped to structured tables -> HIGH numeric deltas!)
    const chartFindings = diffTables(
      sA.charts.map((c) => c.table),
      sB.charts.map((c) => c.table),
      options.policy,
    ).map((f) => ({
      ...f,
      location: "SLIDE_CHART" as const,
      contextLabel: `Slide ${sB.slideNumber} · ${f.contextLabel ?? "Chart"}`,
    }));
    findings.push(...chartFindings);

    // 4. Speaker notes
    if (sA.notes !== sB.notes) {
      const noteHunks = diffTokens(sA.notes, sB.notes);
      for (const h of noteHunks) {
        const cls = classifyEdit(
          h.beforeText,
          h.afterText,
          h.contextBefore,
          h.contextAfter,
          "TEXT_EDIT",
          options.policy,
        );
        findings.push({
          category: cls.category,
          operation: h.kind === "insert" ? "INSERT" : h.kind === "delete" ? "DELETE" : "REPLACE",
          location: "SLIDE_NOTES",
          classification: cls.classification,
          severity: cls.severity,
          ruleId: cls.ruleId,
          ruleRationale: `Speaker notes changed on Slide ${sB.slideNumber}: ${cls.ruleRationale}`,
          title: `Slide ${sB.slideNumber} speaker notes: ${cls.headline}`,
          beforeText: h.contextBefore || h.beforeText || undefined,
          afterText: h.contextAfter || h.afterText || undefined,
          contextLabel: `Slide ${sB.slideNumber} · Speaker Notes`,
          numericDelta: cls.numericDelta,
          boxesA: [slideBox(sA)],
          boxesB: [slideBox(sB)],
        });
      }
    }

    // 5. Embedded media changes (hash comparison)
    const hashesA = new Set(sA.media.map((m) => m.sha256));
    const hashesB = new Set(sB.media.map((m) => m.sha256));
    const mediaDiffers =
      sA.media.some((m) => !hashesB.has(m.sha256)) || sB.media.some((m) => !hashesA.has(m.sha256));
    if (mediaDiffers) {
      findings.push({
        category: "VISUAL_REGION",
        operation: "REPLACE",
        location: "VISUAL_REGION",
        classification: "VISUAL",
        severity: "MEDIUM",
        ruleId: "CORE_PPTX_MEDIA_CHANGED",
        ruleRationale: "Embedded media asset hash changed on slide.",
        title: `Slide ${sB.slideNumber}: Embedded image/media changed`,
        beforeText: `${sA.media.length} media asset(s)`,
        afterText: `${sB.media.length} media asset(s)`,
        contextLabel: `Slide ${sB.slideNumber} · Embedded Media`,
        boxesA: [slideBox(sA)],
        boxesB: [slideBox(sB)],
      });
    }
  });

  // Unmatched inserted slides in B
  slidesB.forEach((sB, bi) => {
    if (matchedB.has(bi)) return;
    const cls = classifyWholeBlockPayload(sB.fullText, "INSERT", "SLIDE_SHAPE", options.policy);
    findings.push({
      category: "TEXT_EDIT",
      operation: "SLIDE_INSERT",
      location: "SLIDE_SHAPE",
      classification: cls.classification,
      severity: cls.severity,
      ruleId: cls.ruleId,
      ruleRationale: `New slide inserted at position ${sB.slideNumber}. ${cls.ruleRationale}`,
      title: `Slide ${sB.slideNumber} inserted: "${sB.title.slice(0, 52)}"`,
      afterText: sB.fullText.slice(0, 220),
      contextLabel: `Slide ${sB.slideNumber} (inserted)`,
      numericDelta: cls.numericDelta,
      boxesA: [],
      boxesB: [slideBox(sB)],
    });
  });

  // Unmatched deleted slides from A
  slidesA.forEach((sA, ai) => {
    if (matchedA.has(ai)) return;
    const cls = classifyWholeBlockPayload(sA.fullText, "DELETE", "SLIDE_SHAPE", options.policy);
    findings.push({
      category: "TEXT_EDIT",
      operation: "SLIDE_DELETE",
      location: "SLIDE_SHAPE",
      classification: cls.classification,
      severity: cls.severity,
      ruleId: cls.ruleId,
      ruleRationale: `Slide removed from position ${sA.slideNumber}. ${cls.ruleRationale}`,
      title: `Slide ${sA.slideNumber} removed: "${sA.title.slice(0, 52)}"`,
      beforeText: sA.fullText.slice(0, 220),
      contextLabel: `Slide ${sA.slideNumber} (removed)`,
      numericDelta: cls.numericDelta,
      boxesA: [slideBox(sA)],
      boxesB: [],
    });
  });

  // Astra #13: Apply policy ignorePatterns & protectedRegions on PPTX slides too!
  const filteredFindings = applyPolicyFilters(
    findings,
    deckA.slides.map((s) => ({ pageIndex: s.slideNumber - 1, width: s.widthPt, height: s.heightPt })),
    deckB.slides.map((s) => ({ pageIndex: s.slideNumber - 1, width: s.widthPt, height: s.heightPt })),
    options.policy,
  );

  // Order findings by slide number
  filteredFindings.sort(
    (x, y) =>
      (x.boxesB[0]?.page ?? x.boxesA[0]?.page ?? 9999) -
      (y.boxesB[0]?.page ?? y.boxesA[0]?.page ?? 9999),
  );

  const finalFindings = assignDeterministicFindingIds(filteredFindings);

  const coverage: PageCoverageRecord[] = [
    ...deckA.slides.map((s) => ({
      side: "A" as const,
      page: s.slideNumber,
      status: "FULL" as const,
      extractor: "pptx-ooxml" as const,
      charCount: s.fullText.length,
      skippedVisualCount: 0,
    })),
    ...deckB.slides.map((s) => ({
      side: "B" as const,
      page: s.slideNumber,
      status: "FULL" as const,
      extractor: "pptx-ooxml" as const,
      charCount: s.fullText.length,
      skippedVisualCount: 0,
    })),
  ];

  return {
    schemaVersion: "1.0",
    engine: {
      name: "soupdiff",
      version: SOUPDIFF_VERSION,
      extractor: "pptx-ooxml",
      durationMs: Math.max(1, Date.now() - startedAt),
    },
    docAHash,
    docBHash,
    formatA: "pptx",
    formatB: "pptx",
    status: "OK",
    readabilityIssues: [],
    coverage,
    suppressedMargins: [],
    effectiveOptions: {
      suppressMargins: options.suppressMargins ?? true,
      ocrMode: "off",
      policyApplied: Boolean(options.policy),
    },
    summary: {
      pagesA: deckA.slides.length,
      pagesB: deckB.slides.length,
      highRiskChanges: finalFindings.filter((f) => f.severity === "HIGH").length,
      substantiveTextChanges: finalFindings.filter((f) => f.location === "SLIDE_SHAPE" && f.operation === "REPLACE").length,
      tableChanges: finalFindings.filter((f) => f.location === "TABLE_HEADER" || f.location === "TABLE_CELL" || f.location === "TABLE_ROW" || f.location === "TABLE_WHOLE").length,
      movedClauses: finalFindings.filter((f) => f.operation === "SLIDE_REORDER").length,
      renumberedClauses: 0,
      marginChanges: 0,
      visualChanges: finalFindings.filter((f) => f.location === "VISUAL_REGION").length,
      slideChanges: finalFindings.filter((f) => f.operation !== "SLIDE_DUPLICATE_BUILDUP").length,
      duplicateBuildUpSlides: finalFindings.filter((f) => f.operation === "SLIDE_DUPLICATE_BUILDUP").length,
      ignoredPaginationNoiseItems: 0,
      unreadablePagesA: 0,
      unreadablePagesB: 0,
    },
    syncAnchors,
    findings: finalFindings,
  };
}
