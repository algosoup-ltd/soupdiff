import type { PageGeometry, TableBlock } from "../types/index.js";

function normalizedHeaders(headers: string[]): string[] {
  return headers.map((h) => h.toLowerCase().replace(/\s+/g, " ").trim());
}

function headerSimilarity(a: string[], b: string[]): number {
  const na = normalizedHeaders(a).filter(Boolean);
  const nb = normalizedHeaders(b).filter(Boolean);
  if (na.length === 0 || nb.length === 0) return 0;
  const setA = new Set(na);
  let inter = 0;
  for (const h of nb) if (setA.has(h)) inter++;
  return inter / Math.max(setA.size, nb.length);
}

function tableBottomY(t: TableBlock): number {
  const lastRow = t.rows[t.rows.length - 1];
  return lastRow ? lastRow.rect.y1 : 0;
}

function tableTopY(t: TableBlock): number {
  const firstRow = t.rows[0];
  return firstRow ? firstRow.rect.y0 : 9999;
}

/**
 * T2 Split Multi-Page Table Stitcher:
 * Merges tables that break across consecutive pages (p -> p+1) with matching column
 * headers (or identical column count when the continuation repeats or omits the header row),
 * automatically suppressing repeated header rows on continuation pages.
 */
export function stitchSplitTables(
  tables: TableBlock[],
  pages: PageGeometry[],
): TableBlock[] {
  if (tables.length <= 1) return tables;

  const sorted = [...tables].sort(
    (a, b) => a.pageRange[0] - b.pageRange[0] || tableTopY(a) - tableTopY(b),
  );
  const pageHeights = new Map(pages.map((p) => [p.pageIndex, p.height]));

  const merged: TableBlock[] = [];

  for (const cur of sorted) {
    const prev = merged[merged.length - 1];
    if (!prev) {
      merged.push({ ...cur, rows: [...cur.rows], pageRange: [...cur.pageRange] });
      continue;
    }

    const prevEndPage = prev.pageRange[1];
    const curStartPage = cur.pageRange[0];
    const prevPageH = pageHeights.get(prevEndPage) ?? 842;
    const curPageH = pageHeights.get(curStartPage) ?? 842;

    const consecutivePages = curStartPage === prevEndPage + 1;
    const nearBottom = tableBottomY(prev) >= prevPageH * 0.65;
    const nearTop = tableTopY(cur) <= curPageH * 0.35;
    const headersMatchExact =
      prev.headers.length === cur.headers.length &&
      prev.headers.every(
        (h, idx) =>
          h.toLowerCase().replace(/\s+/g, " ").trim() ===
          (cur.headers[idx] ?? "").toLowerCase().replace(/\s+/g, " ").trim(),
      );

    // Only treat as a repeated continuation header when EVERY column header matches verbatim;
    // a partially modified header (e.g. "Cap USD" -> "Cap EUR" on page 2) must NEVER be dropped.
    const headersMatch =
      headersMatchExact && headerSimilarity(prev.headers, cur.headers) >= 0.99;

    // Also allow headerless continuation when the table continues directly at top of next page
    // with the exact same column count, no distinct bold title, and does NOT look like a modified header.
    const looksLikeModifiedHeader =
      !headersMatchExact &&
      prev.headers.length === cur.headers.length &&
      headerSimilarity(prev.headers, cur.headers) >= 0.5;

    const sameColCountHeaderless =
      prev.headers.length === cur.headers.length &&
      !cur.title &&
      !looksLikeModifiedHeader &&
      nearBottom &&
      nearTop;

    if (consecutivePages && (headersMatch || sameColCountHeaderless)) {
      if (headersMatch) {
        // Continuation repeated the header row (already stored in cur.headers/headerRow, not cur.rows):
        // simply append cur.rows cleanly so the repeated header is suppressed!
        prev.rows.push(...cur.rows);
      } else {
        // Headerless continuation: cur.headerRow was actually the first data row on page p+1!
        // Re-map its cells against prev.headers and prepend before cur.rows so Row 1 is never dropped.
        if (cur.headerRow) {
          const promotedCells = cur.headerRow.cells.map((cell, ci) => ({
            ...cell,
            colHeader: prev.headers[ci] ?? cell.colHeader,
          }));
          const firstNonEmpty = promotedCells.find((c) => c.text.trim().length > 0)?.text ?? "";
          prev.rows.push({
            ...cur.headerRow,
            rowKey:
              cur.headerRow.rowKey || firstNonEmpty.toLowerCase().replace(/\s+/g, " "),
            cells: promotedCells,
          });
        }
        for (const r of cur.rows) {
          prev.rows.push({
            ...r,
            cells: r.cells.map((cell, ci) => ({
              ...cell,
              colHeader: prev.headers[ci] ?? cell.colHeader,
            })),
          });
        }
      }
      prev.pageRange[1] = cur.pageRange[1];
      continue;
    }

    merged.push({ ...cur, rows: [...cur.rows], pageRange: [...cur.pageRange] });
  }

  return merged;
}
