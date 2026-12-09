import type {
  PageGeometry,
  Rect,
  TableBlock,
  TableCell,
  TableRow,
  TextRun,
  TextSpanRef,
} from "../types/index.js";

interface ColumnarLine {
  pageIndex: number;
  y0: number;
  y1: number;
  fontSize: number;
  segments: Array<{
    runs: TextRun[];
    text: string;
    rect: Rect;
  }>;
}

/**
 * Splits a visual line into horizontal cell segments wherever an inter-run gap
 * exceeds `max(12pt, 1.8 * fontSize)` — classic signature of borderless financial/pricing tables.
 */
function buildColumnarLines(page: PageGeometry, excluded: Set<TextRun>): ColumnarLine[] {
  const runs = page.runs.filter((r) => !excluded.has(r));
  if (runs.length < 6) return [];

  const sorted = [...runs].sort((a, b) => a.rect.y0 - b.rect.y0 || a.rect.x0 - b.rect.x0);
  const yGroups: TextRun[][] = [];
  for (const run of sorted) {
    const last = yGroups[yGroups.length - 1];
    let joined = false;
    if (last) {
      let dom = last[0]!;
      let domLen = dom.text.trim().length;
      for (let i = 1; i < last.length; i++) {
        const len = last[i]!.text.trim().length;
        if (len > domLen) {
          dom = last[i]!;
          domLen = len;
        }
      }
      const tol = Math.max(3.5, Math.min(dom.fontSize, run.fontSize) * 0.45);
      if (Math.abs(dom.rect.y0 - run.rect.y0) <= tol) {
        joined = true;
      } else {
        const domH = Math.max(0.1, dom.rect.y1 - dom.rect.y0);
        const runH = Math.max(0.1, run.rect.y1 - run.rect.y0);
        const overlapY = Math.min(dom.rect.y1, run.rect.y1) - Math.max(dom.rect.y0, run.rect.y0);
        const runMidY = (run.rect.y0 + run.rect.y1) / 2;
        if (
          overlapY >= Math.min(domH, runH) * 0.55 &&
          runMidY >= dom.rect.y0 - 0.5 &&
          runMidY <= dom.rect.y1 + 0.5
        ) {
          joined = true;
        }
      }
    }
    if (joined && last) {
      last.push(run);
    } else {
      yGroups.push([run]);
    }
  }

  return yGroups.map((group) => {
    const ordered = group.sort((a, b) => a.rect.x0 - b.rect.x0);
    const avgFont = ordered.reduce((s, r) => s + r.fontSize, 0) / ordered.length;
    const gapThreshold = Math.max(14, avgFont * 1.9);

    const segs: TextRun[][] = [[ordered[0]!]];
    for (let i = 1; i < ordered.length; i++) {
      const prev = ordered[i - 1]!;
      const cur = ordered[i]!;
      if (cur.rect.x0 - prev.rect.x1 >= gapThreshold) {
        segs.push([cur]);
      } else {
        segs[segs.length - 1]!.push(cur);
      }
    }

    return {
      pageIndex: page.pageIndex,
      y0: Math.min(...ordered.map((r) => r.rect.y0)),
      y1: Math.max(...ordered.map((r) => r.rect.y1)),
      fontSize: avgFont,
      segments: segs.map((runsInSeg) => {
        const text = runsInSeg
          .map((r) => r.text.trim())
          .filter(Boolean)
          .join(" ");
        return {
          runs: runsInSeg,
          text,
          rect: {
            x0: Math.min(...runsInSeg.map((r) => r.rect.x0)),
            y0: Math.min(...runsInSeg.map((r) => r.rect.y0)),
            x1: Math.max(...runsInSeg.map((r) => r.rect.x1)),
            y1: Math.max(...runsInSeg.map((r) => r.rect.y1)),
          },
        };
      }),
    };
  });
}

function clusterStops(xs: number[], tolerance = 14): number[] {
  if (xs.length === 0) return [];
  const sorted = [...xs].sort((a, b) => a - b);
  const clusters: number[][] = [[sorted[0]!]];
  for (let i = 1; i < sorted.length; i++) {
    const v = sorted[i]!;
    const cur = clusters[clusters.length - 1]!;
    if (v - cur[cur.length - 1]! <= tolerance) {
      cur.push(v);
    } else {
      clusters.push([v]);
    }
  }
  return clusters.map((c) => c.reduce((s, v) => s + v, 0) / c.length);
}

function isMultiColumnProseBand(lines: ColumnarLine[], pageWidth: number): boolean {
  // 1. Reject 2-column prose where both segments are wide text paragraphs (> 28% page width each).
  const allTwoSegs = lines.every((l) => l.segments.length === 2);
  if (allTwoSegs) {
    const widePairs = lines.filter((l) => {
      const w0 = l.segments[0]!.rect.x1 - l.segments[0]!.rect.x0;
      const w1 = l.segments[1]!.rect.x1 - l.segments[1]!.rect.x0;
      return w0 > pageWidth * 0.28 && w1 > pageWidth * 0.28;
    });
    if (widePairs.length >= Math.ceil(lines.length * 0.4)) return true;
  }

  // 2. Reject 3-column (or N-column) prose where non-first columns contain flowing multi-word
  //    prose sentences rather than short tabular labels/numbers.
  const proseRightLines = lines.filter((l) => {
    const nonFirst = l.segments.slice(1);
    const proseCols = nonFirst.filter((s) => s.text.split(/\s+/).length >= 4 && !/^[£$€¥(]?-?\d/.test(s.text));
    return proseCols.length >= Math.max(1, Math.ceil(nonFirst.length * 0.5));
  });
  return proseRightLines.length >= Math.ceil(lines.length * 0.45);
}

function looksTabularBand(lines: ColumnarLine[], pageWidth: number): boolean {
  if (lines.length < 3) return false;
  if (isMultiColumnProseBand(lines, pageWidth)) return false;

  // Require >= 3 columns on majority of lines, OR 2 columns where the right column is predominantly numeric/short values.
  const threePlus = lines.filter((l) => l.segments.length >= 3).length;
  if (threePlus >= Math.ceil(lines.length * 0.65)) {
    return true;
  }

  const numericRight = lines.filter((l) => {
    const last = l.segments[l.segments.length - 1]?.text ?? "";
    return /[\d£$€%]/.test(last) && last.length <= 24;
  }).length;
  return numericRight >= Math.ceil(lines.length * 0.65);
}

function buildSpans(runs: TextRun[], pageIndex: number): { text: string; spans: TextSpanRef[]; rect: Rect } {
  const ordered = [...runs].sort((a, b) => a.rect.x0 - b.rect.x0);
  let text = "";
  const spans: TextSpanRef[] = [];
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;

  for (const r of ordered) {
    const cleaned = r.text.trim();
    if (!cleaned) continue;
    if (text.length > 0) text += " ";
    const startChar = text.length;
    text += cleaned;
    spans.push({
      pageIndex,
      rect: r.rect,
      startChar,
      endChar: text.length,
      charOffsets: r.charOffsets,
    });
    x0 = Math.min(x0, r.rect.x0);
    y0 = Math.min(y0, r.rect.y0);
    x1 = Math.max(x1, r.rect.x1);
    y1 = Math.max(y1, r.rect.y1);
  }
  return {
    text,
    spans,
    rect: Number.isFinite(x0) ? { x0, y0, x1, y1 } : { x0: 0, y0: 0, x1: 0, y1: 0 },
  };
}

/**
 * T1 Borderless Table Detector: detects whitespace-aligned tables (zero vertical rules —
 * common in GAAP financial highlights, broker packs, and pricing schedules) while strictly
 * refusing two-column body prose.
 */
export function detectBorderlessTables(
  pages: PageGeometry[],
  alreadyConsumed: Set<TextRun>,
  startSeq = 100,
): { tables: TableBlock[]; consumedRuns: Set<TextRun> } {
  const tables: TableBlock[] = [];
  const consumedRuns = new Set<TextRun>();
  let seq = startSeq;

  for (const page of pages) {
    const lines = buildColumnarLines(page, alreadyConsumed);
    if (lines.length < 3) continue;

    // Find contiguous vertical runs of multi-segment lines spaced <= 28pt apart.
    const bands: ColumnarLine[][] = [];
    let current: ColumnarLine[] = [];

    const flush = () => {
      if (current.length >= 3 && looksTabularBand(current, page.width)) {
        bands.push(current);
      }
      current = [];
    };

    for (const line of lines) {
      if (line.segments.length >= 2) {
        const prev = current[current.length - 1];
        if (prev && line.y0 - prev.y1 > 24) {
          flush();
        }
        current.push(line);
      } else {
        flush();
      }
    }
    flush();

    for (const band of bands) {
      // Cluster segment x0 positions into shared column anchors.
      const allStarts = band.flatMap((l) => l.segments.map((s) => s.rect.x0));
      const colStops = clusterStops(allStarts, 18);
      if (colStops.length < 2 || colStops.length > 10) continue;

      // Verify consistent alignment: at least 75% of segments snap within 22pt of a column stop.
      const totalSegs = band.reduce((sum, l) => sum + l.segments.length, 0);
      let snapped = 0;
      for (const l of band) {
        for (const seg of l.segments) {
          const minDist = Math.min(...colStops.map((c) => Math.abs(seg.rect.x0 - c)));
          if (minDist <= 22) snapped++;
        }
      }
      if (snapped / Math.max(1, totalSegs) < 0.75) continue;

      // Look for an optional bold title immediately above the borderless table.
      const topY = band[0]!.y0;
      const titleRuns = page.runs
        .filter(
          (r) =>
            !alreadyConsumed.has(r) &&
            !consumedRuns.has(r) &&
            r.isBold &&
            r.rect.y1 <= topY - 1 &&
            r.rect.y0 >= topY - 30,
        )
        .sort((a, b) => a.rect.y0 - b.rect.y0 || a.rect.x0 - b.rect.x0);
      const title =
        titleRuns.length > 0 ? titleRuns.map((r) => r.text.trim()).join(" ") : undefined;

      const assignCols = (line: ColumnarLine): TextRun[][] => {
        const cols: TextRun[][] = Array.from({ length: colStops.length }, () => []);
        for (const seg of line.segments) {
          let bestCol = 0;
          let bestDist = Infinity;
          for (let ci = 0; ci < colStops.length; ci++) {
            const d = Math.abs(seg.rect.x0 - colStops[ci]!);
            if (d < bestDist) {
              bestDist = d;
              bestCol = ci;
            }
          }
          cols[bestCol]!.push(...seg.runs);
        }
        return cols;
      };

      const headerLine = band[0]!;
      const headerCols = assignCols(headerLine);
      const headerCells: TableCell[] = [];
      const headers = headerCols.map((runs, ci) => {
        const merged = buildSpans(runs, page.pageIndex);
        const headerText = merged.text || `Column ${ci + 1}`;
        headerCells.push({
          colIndex: ci,
          colHeader: headerText,
          text: merged.text,
          spans: merged.spans,
          rect: merged.rect,
          pageIndex: page.pageIndex,
        });
        return headerText;
      });
      const headerFirstNonEmpty = headerCells.find((c) => c.text.length > 0)?.text ?? "";
      const headerRow: TableRow = {
        rowKey: headerFirstNonEmpty.toLowerCase().replace(/\s+/g, " "),
        cells: headerCells,
        pageIndex: page.pageIndex,
        rect: {
          x0: Math.min(...headerLine.segments.map((s) => s.rect.x0)),
          y0: headerLine.y0,
          x1: Math.max(...headerLine.segments.map((s) => s.rect.x1)),
          y1: headerLine.y1,
        },
      };

      const rows: TableRow[] = [];
      for (let ri = 1; ri < band.length; ri++) {
        const line = band[ri]!;
        const rowCols = assignCols(line);
        const cells: TableCell[] = rowCols.map((runs, ci) => {
          const merged = buildSpans(runs, page.pageIndex);
          return {
            colIndex: ci,
            colHeader: headers[ci] ?? `Column ${ci + 1}`,
            text: merged.text,
            spans: merged.spans,
            rect: merged.rect,
            pageIndex: page.pageIndex,
          };
        });

        const firstNonEmpty = cells.find((c) => c.text.length > 0)?.text ?? "";
        if (!firstNonEmpty) continue;

        rows.push({
          rowKey: firstNonEmpty.toLowerCase().replace(/\s+/g, " "),
          cells,
          pageIndex: page.pageIndex,
          rect: {
            x0: Math.min(...line.segments.map((s) => s.rect.x0)),
            y0: line.y0,
            x1: Math.max(...line.segments.map((s) => s.rect.x1)),
            y1: line.y1,
          },
        });
      }

      if (rows.length >= 2) {
        for (const line of band) {
          for (const seg of line.segments) {
            for (const r of seg.runs) consumedRuns.add(r);
          }
        }
        seq += 1;
        tables.push({
          kind: "table",
          id: `BT-${seq}`,
          title,
          headers,
          headerRow,
          rows,
          pageRange: [page.pageIndex, page.pageIndex],
        });
      }
    }
  }

  return { tables, consumedRuns };
}
