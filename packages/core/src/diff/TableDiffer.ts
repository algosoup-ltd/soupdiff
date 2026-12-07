import type { PageBox, RedlineFinding, SeamAnchor, TableBlock, TableRow } from "../types/index.js";
import { classifyEdit } from "./SemanticEscalator.js";

function rowToPageBox(row: TableRow): PageBox[] {
  return [
    {
      page: row.pageIndex + 1,
      rect: [row.rect.x0, row.rect.y0, row.rect.x1, row.rect.y1],
    },
  ];
}

function seamAfterRow(row: TableRow): SeamAnchor {
  return {
    page: row.pageIndex + 1,
    x0: row.rect.x0,
    x1: row.rect.x1,
    y: row.rect.y1,
  };
}

function seamBeforeRow(row: TableRow): SeamAnchor {
  return {
    page: row.pageIndex + 1,
    x0: row.rect.x0,
    x1: row.rect.x1,
    y: row.rect.y0,
  };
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

    const rowFullSig = (r: TableRow): string =>
      r.cells.map((c) => c.text.replace(/\s+/g, " ").trim().toLowerCase()).join("||");

    // Pass 0: Match exact identical rows 1-to-1 first so duplicate row keys (e.g. multiple "Reserved"
    // or "Total" rows in IANA registries & financial tables) cancel cleanly with 0 false positives.
    const matchedRowA = new Map<number, number>(); // ai -> bi
    const matchedRowB = new Map<number, number>(); // bi -> ai
    const exactBucketsB = new Map<string, number[]>();
    tB.rows.forEach((r, bi) => {
      const sig = rowFullSig(r);
      const list = exactBucketsB.get(sig) ?? [];
      list.push(bi);
      exactBucketsB.set(sig, list);
    });
    tA.rows.forEach((r, ai) => {
      const bucket = exactBucketsB.get(rowFullSig(r));
      if (!bucket || bucket.length === 0) return;
      const bi = bucket.shift()!;
      matchedRowA.set(ai, bi);
      matchedRowB.set(bi, ai);
    });

    // Pass 1: Match remaining rows by semantic rowKey using occurrence buckets (never overwrite duplicates).
    const keyBucketsB = new Map<string, number[]>();
    tB.rows.forEach((r, bi) => {
      if (matchedRowB.has(bi)) return;
      const list = keyBucketsB.get(r.rowKey) ?? [];
      list.push(bi);
      keyBucketsB.set(r.rowKey, list);
    });
    tA.rows.forEach((r, ai) => {
      if (matchedRowA.has(ai)) return;
      const bucket = keyBucketsB.get(r.rowKey);
      if (!bucket || bucket.length === 0) return;
      // Pick the bucket entry with highest cell overlap so duplicate keys align to their true counterpart.
      let bestPos = 0;
      let bestOverlap = -1;
      for (let k = 0; k < bucket.length; k++) {
        const candB = tB.rows[bucket[k]!]!;
        let ov = 0;
        for (let c = 0; c < Math.min(r.cells.length, candB.cells.length); c++) {
          if (r.cells[c]!.text.trim() === candB.cells[c]!.text.trim()) ov++;
        }
        if (ov > bestOverlap) {
          bestOverlap = ov;
          bestPos = k;
        }
      }
      const bi = bucket.splice(bestPos, 1)[0]!;
      matchedRowA.set(ai, bi);
      matchedRowB.set(bi, ai);
    });

    // 1. Inserted rows in B (with exact insertion seam anchor on Table A!).
    for (let bi = 0; bi < tB.rows.length; bi++) {
      if (matchedRowB.has(bi)) continue;
      const rB = tB.rows[bi]!;
      let anchorA: SeamAnchor | undefined;
      for (let prev = bi - 1; prev >= 0; prev--) {
        const prevAi = matchedRowB.get(prev);
        if (prevAi !== undefined) {
          anchorA = seamAfterRow(tA.rows[prevAi]!);
          break;
        }
      }
      if (!anchorA) {
        for (let next = bi + 1; next < tB.rows.length; next++) {
          const nextAi = matchedRowB.get(next);
          if (nextAi !== undefined) {
            anchorA = seamBeforeRow(tA.rows[nextAi]!);
            break;
          }
        }
      }
      if (!anchorA && tA.rows[0]) {
        anchorA = seamBeforeRow(tA.rows[0]);
      }

      findings.push({
        category: "TABLE_ROW",
        severity: "MEDIUM",
        title: `Row inserted: ${formatRowSummary(rB).slice(0, 72)}`,
        afterText: formatRowSummary(rB),
        contextLabel: `${tableLabel} · Row ${rB.cells[0]?.text || rB.rowKey}`,
        boxesA: [],
        boxesB: rowToPageBox(rB),
        anchorA,
      });
    }

    // 2. Deleted rows from A + cell-by-cell diffs on matched rows.
    for (let ai = 0; ai < tA.rows.length; ai++) {
      const rA = tA.rows[ai]!;
      const bi = matchedRowA.get(ai);
      if (bi === undefined) {
        let anchorB: SeamAnchor | undefined;
        for (let prev = ai - 1; prev >= 0; prev--) {
          const prevBi = matchedRowA.get(prev);
          if (prevBi !== undefined) {
            anchorB = seamAfterRow(tB.rows[prevBi]!);
            break;
          }
        }
        if (!anchorB) {
          for (let next = ai + 1; next < tA.rows.length; next++) {
            const nextBi = matchedRowA.get(next);
            if (nextBi !== undefined) {
              anchorB = seamBeforeRow(tB.rows[nextBi]!);
              break;
            }
          }
        }
        if (!anchorB && tB.rows[0]) {
          anchorB = seamBeforeRow(tB.rows[0]);
        }

        findings.push({
          category: "TABLE_ROW",
          severity: "MEDIUM",
          title: `Row removed: ${formatRowSummary(rA).slice(0, 72)}`,
          beforeText: formatRowSummary(rA),
          contextLabel: `${tableLabel} · Row ${rA.cells[0]?.text || rA.rowKey}`,
          boxesA: rowToPageBox(rA),
          boxesB: [],
          anchorB,
        });
        continue;
      }
      const rB = tB.rows[bi]!;

      const headersUniqueB =
        new Set(rB.cells.map((c) => c.colHeader.toLowerCase().trim())).size === rB.cells.length;
      const cellsBByHeader = headersUniqueB
        ? new Map(rB.cells.map((c) => [c.colHeader.toLowerCase().trim(), c]))
        : null;

      for (const cA of rA.cells) {
        const cB =
          (cellsBByHeader ? cellsBByHeader.get(cA.colHeader.toLowerCase().trim()) : undefined) ??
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
