import { encodeUtf8, openOoxmlArchive, repackOoxmlArchive } from "../zipXml.js";
import { extractPptxDeck, type SlideModel } from "./PptxExtractor.js";

export interface DuplicateBuildUpChain {
  /** 1-based slide numbers belonging to this incremental reveal sequence (e.g. [4, 5, 6]). */
  slideNumbers: number[];
  /** 1-based final complete slide number kept after deduplication (e.g. 6). */
  finalSlideNumber: number;
  /** 1-based superseded intermediate slide numbers (e.g. [4, 5]). */
  supersededSlideNumbers: number[];
  title: string;
}

export interface PptxDeduplicationResult {
  deduplicatedBytes: Uint8Array;
  chains: DuplicateBuildUpChain[];
  removedSlideNumbers: number[];
  originalSlideCount: number;
  finalSlideCount: number;
}

function normTokens(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, " ")
    .split(/\s+/)
    .filter(Boolean);
}

function titleSimilarity(a: string, b: string): number {
  const ta = normTokens(a);
  const tb = normTokens(b);
  if (ta.length === 0 && tb.length === 0) return 1;
  if (ta.length === 0 || tb.length === 0) return 0;
  const setA = new Set(ta);
  const setB = new Set(tb);
  let inter = 0;
  for (const w of setA) if (setB.has(w)) inter++;
  return (2 * inter) / (setA.size + setB.size);
}

/**
 * Checks whether `prev` is an incremental build-up predecessor of `next`
 * (e.g. Slide 4 shows Bullets 1-2 and Slide 5 shows Bullets 1-3 with identical
 * title, non-mutated tables/charts/media, and >=92% ordered token containment).
 */
export function isIncrementalBuildUpPair(prev: SlideModel, next: SlideModel): boolean {
  if (titleSimilarity(prev.title, next.title) < 0.9) return false;

  // Never collapse slides whose tables, charts, or media changed.
  const prevTablesSig = prev.tables
    .map((t) => `${t.headers.join("|")}::${t.rows.map((r) => r.cells.map((c) => c.text).join("|")).join(";")}`)
    .join("||");
  const nextTablesSig = next.tables
    .map((t) => `${t.headers.join("|")}::${t.rows.map((r) => r.cells.map((c) => c.text).join("|")).join(";")}`)
    .join("||");
  if (prevTablesSig !== nextTablesSig && prevTablesSig.length > 0) return false;

  const prevChartsSig = prev.charts
    .map((c) => `${c.table.headers.join("|")}::${c.table.rows.map((r) => r.cells.map((x) => x.text).join("|")).join(";")}`)
    .join("||");
  const nextChartsSig = next.charts
    .map((c) => `${c.table.headers.join("|")}::${c.table.rows.map((r) => r.cells.map((x) => x.text).join("|")).join(";")}`)
    .join("||");
  if (prevChartsSig !== nextChartsSig && prevChartsSig.length > 0) return false;

  // Astra #9: Never discard a slide that carries unique speaker notes absent from the next slide!
  const prevNotesNorm = prev.notes.replace(/\s+/g, " ").trim().toLowerCase();
  const nextNotesNorm = next.notes.replace(/\s+/g, " ").trim().toLowerCase();
  if (prevNotesNorm && !nextNotesNorm.includes(prevNotesNorm)) return false;

  const prevMedia = new Set(prev.media.map((m) => m.sha256));
  const nextMedia = new Set(next.media.map((m) => m.sha256));
  for (const hash of prevMedia) {
    if (!nextMedia.has(hash)) return false;
  }

  // Astra #4: Refuse automatic deduplication if the predecessor carries any non-text diagram,
  // arrow, connector, or picture geometry whose exact preservation cannot be verified in `next`.
  if (prev.nonTextDrawings.length > 0) {
    const nextDrawings = new Set(next.nonTextDrawings);
    for (const dHash of prev.nonTextDrawings) {
      if (!nextDrawings.has(dHash)) return false;
    }
  }

  const prevLines = prev.shapes
    .flatMap((s) => s.lines.map((l) => l.text.replace(/\s+/g, " ").trim().toLowerCase()))
    .filter(Boolean);
  const nextLines = next.shapes
    .flatMap((s) => s.lines.map((l) => l.text.replace(/\s+/g, " ").trim().toLowerCase()))
    .filter(Boolean);
  if (prevLines.length === 0 || nextLines.length < prevLines.length) return false;

  // Astra #9: Require 100% exact ordered preservation of every line/bullet (including amounts,
  // signs, and negations) so changing a single figure on a long slide can NEVER qualify as duplicate.
  let lineCursor = 0;
  for (const pl of prevLines) {
    while (lineCursor < nextLines.length && nextLines[lineCursor] !== pl) {
      lineCursor++;
    }
    if (lineCursor >= nextLines.length) return false;
    lineCursor++;
  }
  return true;
}

/**
 * Scans an ordered slide deck for consecutive incremental build-up chains
 * (e.g. lecture slides revealing 1 bullet per slide, or exact duplicate slides).
 */
export function detectDuplicateBuildUpSlides(slides: SlideModel[]): DuplicateBuildUpChain[] {
  const chains: DuplicateBuildUpChain[] = [];
  let i = 0;
  while (i < slides.length) {
    let end = i;
    while (end + 1 < slides.length && isIncrementalBuildUpPair(slides[end]!, slides[end + 1]!)) {
      end++;
    }
    if (end > i) {
      const group = slides.slice(i, end + 1).map((s) => s.slideNumber);
      chains.push({
        slideNumbers: group,
        finalSlideNumber: group[group.length - 1]!,
        supersededSlideNumbers: group.slice(0, -1),
        title: slides[end]!.title,
      });
    }
    i = end + 1;
  }
  return chains;
}

/**
 * Removes superseded intermediate build-up slides from a `.pptx` archive locally
 * by filtering their `<p:sldId .../>` entries from `ppt/presentation.xml` and repacking
 * the OOXML ZIP via `fflate` (0 uploads, works identically in Browser and Node).
 */
export function deduplicatePptx(bytes: Uint8Array): PptxDeduplicationResult {
  const deck = extractPptxDeck(bytes);
  const chains = detectDuplicateBuildUpSlides(deck.slides);
  const removedNums = new Set(chains.flatMap((c) => c.supersededSlideNumbers));

  if (removedNums.size === 0) {
    return {
      deduplicatedBytes: bytes,
      chains: [],
      removedSlideNumbers: [],
      originalSlideCount: deck.slides.length,
      finalSlideCount: deck.slides.length,
    };
  }

  const removedSlideIds = new Set(
    deck.slides.filter((s) => removedNums.has(s.slideNumber)).map((s) => s.slideId),
  );

  const archive = openOoxmlArchive(bytes);
  const presXmlText = archive.readText("ppt/presentation.xml");
  if (!presXmlText) {
    throw new Error("Missing ppt/presentation.xml");
  }

  // Strip strictly the matching `<p:sldId ... id="X" .../>` entries while preserving all XML namespaces/formatting.
  const updatedPresXml = presXmlText.replace(
    /<p:sldId\b[^>]*\bid="(\d+)"[^>]*\/>/g,
    (fullMatch, idStr: string) => (removedSlideIds.has(idStr) ? "" : fullMatch),
  );

  const nextFiles: Record<string, Uint8Array> = {
    ...archive.files,
    "ppt/presentation.xml": encodeUtf8(updatedPresXml),
  };

  const deduplicatedBytes = repackOoxmlArchive(nextFiles);
  const sortedRemoved = [...removedNums].sort((a, b) => a - b);

  return {
    deduplicatedBytes,
    chains,
    removedSlideNumbers: sortedRemoved,
    originalSlideCount: deck.slides.length,
    finalSlideCount: deck.slides.length - sortedRemoved.length,
  };
}
