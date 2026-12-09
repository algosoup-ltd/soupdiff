import type {
  PageGeometry,
  Rect,
  TableBlock,
  TableCell,
  TableRow,
  TextRun,
  TextSpanRef,
} from "../types/index.js";

export interface DetectedTablesResult {
  tables: TableBlock[];
  /** Runs consumed by detected tables so paragraph stitching never duplicates table text. */
  consumedRuns: Set<TextRun>;
}

function clusterValues(vals: number[], tolerance: number): number[] {
  if (vals.length === 0) return [];
  const sorted = [...vals].sort((a, b) => a - b);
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

function normalizeRowKey(cells: TableCell[]): string {
  const first = cells[0]?.text.trim() ?? "";
  if (first.length > 0) {
    return first.toLowerCase().replace(/\s+/g, " ");
  }
  return cells
    .slice(0, 2)
    .map((c) => c.text.trim())
    .join("|")
    .toLowerCase();
}

function mergeCellRuns(runs: TextRun[], pageIndex: number, fallbackRect: Rect): {
  text: string;
  spans: TextSpanRef[];
  rect: Rect;
} {
  if (runs.length === 0) {
    return { text: "", spans: [], rect: fallbackRect };
  }
  const ordered = [...runs].sort(
    (a, b) => Math.abs(a.rect.y0 - b.rect.y0) > 4 ? a.rect.y0 - b.rect.y0 : a.rect.x0 - b.rect.x0,
  );
  let text = "";
  const spans: TextSpanRef[] = [];
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;

  for (let i = 0; i < ordered.length; i++) {
    const r = ordered[i]!;
    const cleaned = r.text.trim();
    if (!cleaned) continue;
    if (text.length > 0) text += " ";
    const startChar = text.length;
    text += cleaned;
    const endChar = text.length;
    spans.push({
      pageIndex,
      rect: r.rect,
      startChar,
      endChar,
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
    rect: Number.isFinite(x0) ? { x0, y0, x1, y1 } : fallbackRect,
  };
}

interface RawGrid {
  pageIndex: number;
  xBounds: number[];
  yBounds: number[];
}

function findBorderedGridsOnPage(page: PageGeometry): RawGrid[] {
  const horiz = page.segments.filter(
    (s) => Math.abs(s.y1 - s.y0) <= 2 && s.x1 - s.x0 >= 120,
  );
  const vert = page.segments.filter(
    (s) => Math.abs(s.x1 - s.x0) <= 2 && s.y1 - s.y0 >= 14,
  );

  if (horiz.length < 3 || vert.length < 3) return [];

  // Group horizontal lines into contiguous bordered tables ONLY when vertical ruling lines
  // physically bridge the gap between consecutive horizontal rules (prevents merging two stacked tables).
  const hasVerticalBridge = (yTop: number, yBot: number, xMin: number, xMax: number): boolean => {
    if (yBot - yTop <= 3) return true;
    const midY = (yTop + yBot) / 2;
    let bridges = 0;
    for (const v of vert) {
      if (v.x0 >= xMin - 6 && v.x0 <= xMax + 6 && v.y0 <= midY + 2 && v.y1 >= midY - 2) {
        bridges++;
        if (bridges >= 2) return true;
      }
    }
    return false;
  };

  const hSorted = [...horiz].sort((a, b) => a.y0 - b.y0);
  const bands: typeof horiz[] = [];
  for (const seg of hSorted) {
    const lastBand = bands[bands.length - 1];
    const lastSeg = lastBand?.[lastBand.length - 1];
    if (
      lastBand &&
      lastSeg &&
      seg.y0 - lastSeg.y0 <= 55 &&
      Math.abs(seg.x0 - lastSeg.x0) <= 25 &&
      Math.abs(seg.x1 - lastSeg.x1) <= 25 &&
      hasVerticalBridge(lastSeg.y0, seg.y0, Math.min(lastSeg.x0, seg.x0), Math.max(lastSeg.x1, seg.x1))
    ) {
      lastBand.push(seg);
    } else {
      bands.push([seg]);
    }
  }

  const grids: RawGrid[] = [];

  for (const band of bands) {
    const yBounds = clusterValues(
      band.map((s) => s.y0),
      3,
    );
    if (yBounds.length < 3) continue;

    const minY = yBounds[0]! - 4;
    const maxY = yBounds[yBounds.length - 1]! + 4;
    const minX = Math.min(...band.map((s) => s.x0)) - 4;
    const maxX = Math.max(...band.map((s) => s.x1)) + 4;

    const matchingVerts = vert.filter(
      (v) => v.x0 >= minX && v.x0 <= maxX && v.y1 >= minY && v.y0 <= maxY,
    );
    const xBounds = clusterValues(
      [...matchingVerts.map((v) => v.x0), minX + 4, maxX - 4],
      4,
    );
    if (xBounds.length < 3) continue;

    grids.push({ pageIndex: page.pageIndex, xBounds, yBounds });
  }

  return grids;
}

/**
 * T1 Table Detector: locates vector-bordered grids on each page and reconstructs
 * logical TableBlocks with header names, row keys, and exact cell bounding rects.
 */
export function detectTables(pages: PageGeometry[]): DetectedTablesResult {
  const tables: TableBlock[] = [];
  const consumedRuns = new Set<TextRun>();
  let tableSeq = 0;

  for (const page of pages) {
    const grids = findBorderedGridsOnPage(page);

    for (const grid of grids) {
      const { xBounds, yBounds } = grid;
      const minX = xBounds[0]! - 2;
      const maxX = xBounds[xBounds.length - 1]! + 2;
      const minY = yBounds[0]! - 2;
      const maxY = yBounds[yBounds.length - 1]! + 2;

      const gridRuns = page.runs.filter((r) => {
        const cx = (r.rect.x0 + r.rect.x1) / 2;
        const cy = (r.rect.y0 + r.rect.y1) / 2;
        return cx >= minX && cx <= maxX && cy >= minY && cy <= maxY;
      });
      if (gridRuns.length === 0) continue;

      // Look for an optional table title immediately above minY (within 32pt).
      const titleRuns = page.runs
        .filter(
          (r) =>
            !consumedRuns.has(r) &&
            r.rect.y1 <= minY + 1 &&
            r.rect.y0 >= minY - 34 &&
            r.isBold,
        )
        .sort((a, b) => a.rect.y0 - b.rect.y0 || a.rect.x0 - b.rect.x0);
      const title =
        titleRuns.length > 0 ? titleRuns.map((r) => r.text.trim()).join(" ") : undefined;

      const rowCount = yBounds.length - 1;
      const colCount = xBounds.length - 1;
      const rawMatrix: TextRun[][][] = Array.from({ length: rowCount }, () =>
        Array.from({ length: colCount }, () => []),
      );

      for (const r of gridRuns) {
        const cx = (r.rect.x0 + r.rect.x1) / 2;
        const cy = (r.rect.y0 + r.rect.y1) / 2;
        let ri = -1;
        for (let y = 0; y < rowCount; y++) {
          if (cy >= yBounds[y]! - 2 && cy <= yBounds[y + 1]! + 2) {
            ri = y;
            break;
          }
        }
        let ci = -1;
        for (let x = 0; x < colCount; x++) {
          if (cx >= xBounds[x]! - 2 && cx <= xBounds[x + 1]! + 2) {
            ci = x;
            break;
          }
        }
        if (ri >= 0 && ci >= 0) {
          rawMatrix[ri]![ci]!.push(r);
          consumedRuns.add(r);
        }
      }

      // First non-empty row is headers.
      const headerRowIdx = rawMatrix.findIndex((row) =>
        row.some((cellRuns) => cellRuns.length > 0),
      );
      if (headerRowIdx === -1) continue;

      const headerCells: TableCell[] = [];
      const headers = rawMatrix[headerRowIdx]!.map((cellRuns, ci) => {
        const cellRect: Rect = {
          x0: xBounds[ci]!,
          y0: yBounds[headerRowIdx]!,
          x1: xBounds[ci + 1]!,
          y1: yBounds[headerRowIdx + 1]!,
        };
        const merged = mergeCellRuns(cellRuns, page.pageIndex, cellRect);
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

      const headerRow: TableRow = {
        rowKey: normalizeRowKey(headerCells),
        cells: headerCells,
        pageIndex: page.pageIndex,
        rect: {
          x0: xBounds[0]!,
          y0: yBounds[headerRowIdx]!,
          x1: xBounds[colCount]!,
          y1: yBounds[headerRowIdx + 1]!,
        },
      };

      const rows: TableRow[] = [];
      for (let ri = headerRowIdx + 1; ri < rowCount; ri++) {
        const rowCells: TableCell[] = [];
        let hasText = false;
        for (let ci = 0; ci < colCount; ci++) {
          const cellRect: Rect = {
            x0: xBounds[ci]!,
            y0: yBounds[ri]!,
            x1: xBounds[ci + 1]!,
            y1: yBounds[ri + 1]!,
          };
          const merged = mergeCellRuns(rawMatrix[ri]![ci]!, page.pageIndex, cellRect);
          if (merged.text.length > 0) hasText = true;
          rowCells.push({
            colIndex: ci,
            colHeader: headers[ci] ?? `Column ${ci + 1}`,
            text: merged.text,
            spans: merged.spans,
            rect: merged.rect,
            pageIndex: page.pageIndex,
          });
        }
        if (!hasText) continue;
        rows.push({
          rowKey: normalizeRowKey(rowCells),
          cells: rowCells,
          pageIndex: page.pageIndex,
          rect: {
            x0: xBounds[0]!,
            y0: yBounds[ri]!,
            x1: xBounds[colCount]!,
            y1: yBounds[ri + 1]!,
          },
        });
      }

      if (rows.length > 0) {
        tableSeq += 1;
        tables.push({
          kind: "table",
          id: `T-${tableSeq}`,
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
