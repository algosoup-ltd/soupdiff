import type { PageBox, RedlineFinding, TableBlock, TableRow } from "../types/index.js";
import { classifyEdit } from "./SemanticEscalator.js";

function rowToPageBox(row: TableRow): PageBox[] {
  return [
    {
      page: row.pageIndex + 1,
      rect: [row.rect.x0, row.rect.y0, row.rect.x1, row.rect.y1],
    },
  ];
}

function formatRowSummary(row: TableRow): string {
  return row.cells
    .map((c) => c.text.trim())
    .filter(Boolean)
    .join(" · ");
}

function headerOverlap(a: string[], b: string[]): number {
  const setA = new Set(a.map((s) => s.toLowerCase().trim()).filter(Boolean));
  const setB = new Set(b.map((s) => s.toLowerCase().trim()).filter(Boolean));
  if (setA.size === 0 || setB.size === 0) return 0;
  let inter = 0;
  for (const x of setA) if (setB.has(x)) inter++;
  return inter / Math.max(setA.size, setB.size);
}

/**
 * T1 2D Table Differ: matches tables by header/title similarity, then aligns rows by
 * semantic rowKey (never raw row index) so inserting 1 row reports 1 insertion, not 40 shifted cells.
 */
export function diffTables(
  tablesA: TableBlock[],
  tablesB: TableBlock[],
): Omit<RedlineFinding, "id">[] {
  const findings: Omit<RedlineFinding, "id">[] = [];
  const matchedB = new Set<number>();

  for (const tA of tablesA) {
    let bestIdx = -1;
    let bestScore = 0;
    for (let j = 0; j < tablesB.length; j++) {
      if (matchedB.has(j)) continue;
      const tB = tablesB[j]!;
      const hScore = headerOverlap(tA.headers, tB.headers);
      const titleBonus =
        tA.title && tB.title && tA.title.toLowerCase() === tB.title.toLowerCase() ? 0.35 : 0;
      const score = hScore + titleBonus;
      if (score > bestScore && hScore >= 0.5) {
        bestScore = score;
        bestIdx = j;
      }
    }

    if (bestIdx === -1) {
      // Whole table removed.
      for (const row of tA.rows) {
        findings.push({
          category: "TABLE_ROW",
          severity: "MEDIUM",
          title: `Table row removed: ${row.cells[0]?.text || row.rowKey}`,
          beforeText: formatRowSummary(row),
          contextLabel: tA.title ?? "Table",
          boxesA: rowToPageBox(row),
          boxesB: [],
        });
      }
      continue;
    }

    matchedB.add(bestIdx);
    const tB = tablesB[bestIdx]!;
    const tableLabel = tB.title ?? tA.title ?? "Schedule Table";

    const mapA = new Map<string, TableRow>();
    for (const r of tA.rows) mapA.set(r.rowKey, r);
    const mapB = new Map<string, TableRow>();
    for (const r of tB.rows) mapB.set(r.rowKey, r);

    // 1. Inserted rows in B.
    for (const rB of tB.rows) {
      if (!mapA.has(rB.rowKey)) {
        findings.push({
          category: "TABLE_ROW",
          severity: "MEDIUM",
          title: `Row inserted: ${formatRowSummary(rB).slice(0, 72)}`,
          afterText: formatRowSummary(rB),
          contextLabel: `${tableLabel} · Row ${rB.cells[0]?.text || rB.rowKey}`,
          boxesA: [],
          boxesB: rowToPageBox(rB),
        });
      }
    }

    // 2. Deleted rows from A + cell-by-cell diffs on matched rows.
    for (const rA of tA.rows) {
      const rB = mapB.get(rA.rowKey);
      if (!rB) {
        findings.push({
          category: "TABLE_ROW",
          severity: "MEDIUM",
          title: `Row removed: ${formatRowSummary(rA).slice(0, 72)}`,
          beforeText: formatRowSummary(rA),
          contextLabel: `${tableLabel} · Row ${rA.cells[0]?.text || rA.rowKey}`,
          boxesA: rowToPageBox(rA),
          boxesB: [],
        });
        continue;
      }

      const cellsBByHeader = new Map(
        rB.cells.map((c) => [c.colHeader.toLowerCase().trim(), c]),
      );

      for (const cA of rA.cells) {
        const cB =
          cellsBByHeader.get(cA.colHeader.toLowerCase().trim()) ??
          rB.cells[cA.colIndex];
        if (!cB) continue;
        const normA = cA.text.replace(/\s+/g, " ").trim();
        const normB = cB.text.replace(/\s+/g, " ").trim();
        if (normA === normB) continue;

        const cls = classifyEdit(normA, normB, normA, normB, "TABLE_CELL");
        const rowId = rA.cells[0]?.text || rA.rowKey;
        findings.push({
          category: cls.category,
          severity: cls.severity,
          title: `${rowId} (${cA.colHeader}): ${normA} → ${normB}`,
          beforeText: normA,
          afterText: normB,
          contextLabel: `${tableLabel} · ${rowId} · ${cA.colHeader}`,
          boxesA: [
            {
              page: cA.pageIndex + 1,
              rect: [cA.rect.x0 - 1, cA.rect.y0 - 1, cA.rect.x1 + 1, cA.rect.y1 + 1],
            },
          ],
          boxesB: [
            {
              page: cB.pageIndex + 1,
              rect: [cB.rect.x0 - 1, cB.rect.y0 - 1, cB.rect.x1 + 1, cB.rect.y1 + 1],
            },
          ],
        });
      }
    }
  }

  // Unmatched brand-new tables in B.
  tablesB.forEach((tB, idx) => {
    if (matchedB.has(idx)) return;
    for (const row of tB.rows) {
      findings.push({
        category: "TABLE_ROW",
        severity: "MEDIUM",
        title: `Table row inserted: ${row.cells[0]?.text || row.rowKey}`,
        afterText: formatRowSummary(row),
        contextLabel: tB.title ?? "Table",
        boxesA: [],
        boxesB: rowToPageBox(row),
      });
    }
  });

  return findings;
}
