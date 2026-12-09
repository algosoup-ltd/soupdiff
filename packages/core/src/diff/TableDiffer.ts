import type {
  ComparisonPolicy,
  PageBox,
  RedlineFinding,
  SeamAnchor,
  TableBlock,
  TableRow,
} from "../types/index.js";
import { classifyEdit, classifyWholeBlockPayload } from "./SemanticEscalator.js";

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

function rowKeyOverlap(a: TableBlock, b: TableBlock): number {
  const setA = new Set(a.rows.map((r) => r.rowKey).filter(Boolean));
  const setB = new Set(b.rows.map((r) => r.rowKey).filter(Boolean));
  if (setA.size === 0 || setB.size === 0) return 0;
  let inter = 0;
  for (const x of setA) if (setB.has(x)) inter++;
  return inter / Math.max(setA.size, setB.size);
}

/**
 * T1 2D Table Differ: matches tables by header/title/row-key similarity, diffs table headers
 * (catching USD->EUR currency flips and column additions/removals), and aligns rows by
 * semantic rowKey so inserting 1 row reports 1 insertion, not 40 shifted cells.
 */
export function diffTables(
  tablesA: TableBlock[],
  tablesB: TableBlock[],
  policy?: ComparisonPolicy,
): Omit<RedlineFinding, "id" | "displayIndex">[] {
  const findings: Omit<RedlineFinding, "id" | "displayIndex">[] = [];
  const matchedB = new Set<number>();

  for (const tA of tablesA) {
    let bestIdx = -1;
    let bestScore = 0;
    for (let j = 0; j < tablesB.length; j++) {
      if (matchedB.has(j)) continue;
      const tB = tablesB[j]!;
      const hScore = headerOverlap(tA.headers, tB.headers);
      const rScore =
        tA.headers.length === tB.headers.length ? rowKeyOverlap(tA, tB) : 0;
      const titleBonus =
        tA.title && tB.title && tA.title.toLowerCase() === tB.title.toLowerCase() ? 0.35 : 0;
      const structuralScore = Math.max(hScore, rScore * 0.9);
      const score = structuralScore + titleBonus;
      if (score > bestScore && (hScore >= 0.5 || rScore >= 0.6)) {
        bestScore = score;
        bestIdx = j;
      }
    }

    if (bestIdx === -1) {
      // Whole table removed (preserve headerRow when a single-row table has 0 data rows).
      const rowsToEmit =
        tA.rows.length > 0 ? tA.rows : tA.headerRow ? [tA.headerRow] : [];
      for (let ai = 0; ai < rowsToEmit.length; ai++) {
        const row = rowsToEmit[ai]!;
        const summary = formatRowSummary(row);
        const payloadCls = classifyWholeBlockPayload(summary, "DELETE", "TABLE_WHOLE", policy);
        findings.push({
          category: "TABLE_ROW",
          operation: "DELETE",
          location: "TABLE_WHOLE",
          classification: payloadCls.classification,
          severity: payloadCls.severity,
          ruleId: payloadCls.ruleId,
          ruleRationale: payloadCls.ruleRationale,
          title: `Table row removed: ${row.cells[0]?.text || row.rowKey}`,
          beforeText: summary,
          contextLabel: tA.title ?? "Table",
          tableContext: {
            tableId: tA.id,
            tableTitle: tA.title,
            rowKey: row.rowKey,
            rowIndex: ai,
          },
          numericDelta: payloadCls.numericDelta,
          boxesA: rowToPageBox(row),
          boxesB: [],
        });
      }
      continue;
    }

    matchedB.add(bestIdx);
    const tB = tablesB[bestIdx]!;
    const tableLabel = tB.title ?? tA.title ?? "Schedule Table";

    // 0. Diff table headers (catches currency/unit header flips like "USD" -> "EUR" and added/removed columns).
    const maxCols = Math.max(tA.headers.length, tB.headers.length);
    for (let ci = 0; ci < maxCols; ci++) {
      const hA = (tA.headers[ci] ?? "").replace(/\s+/g, " ").trim();
      const hB = (tB.headers[ci] ?? "").replace(/\s+/g, " ").trim();
      if (hA === hB) continue;

      const cellA = tA.headerRow?.cells[ci];
      const cellB = tB.headerRow?.cells[ci];
      const boxesA: PageBox[] = cellA
        ? [{ page: cellA.pageIndex + 1, rect: [cellA.rect.x0 - 1, cellA.rect.y0 - 1, cellA.rect.x1 + 1, cellA.rect.y1 + 1] }]
        : tA.headerRow
          ? rowToPageBox(tA.headerRow)
          : [];
      const boxesB: PageBox[] = cellB
        ? [{ page: cellB.pageIndex + 1, rect: [cellB.rect.x0 - 1, cellB.rect.y0 - 1, cellB.rect.x1 + 1, cellB.rect.y1 + 1] }]
        : tB.headerRow
          ? rowToPageBox(tB.headerRow)
          : [];

      if (hA && hB) {
        const cls = classifyEdit(hA, hB, hA, hB, "TABLE_CELL", policy);
        findings.push({
          category: cls.category,
          operation: "REPLACE",
          location: "TABLE_HEADER",
          classification: cls.classification,
          severity: cls.severity,
          ruleId: cls.ruleId,
          ruleRationale: cls.ruleRationale,
          title: `Table header (col ${ci + 1}): ${hA} → ${hB}`,
          beforeText: hA,
          afterText: hB,
          contextLabel: `${tableLabel} · Header col ${ci + 1}`,
          tableContext: {
            tableId: tB.id,
            tableTitle: tableLabel,
            columnHeader: hB,
            colIndex: ci,
          },
          numericDelta: cls.numericDelta,
          boxesA,
          boxesB,
        });
      } else if (hB) {
        const cls = classifyWholeBlockPayload(hB, "INSERT", "TABLE_HEADER", policy);
        findings.push({
          category: "TABLE_CELL",
          operation: "INSERT",
          location: "TABLE_HEADER",
          classification: cls.classification,
          severity: cls.severity,
          ruleId: "CORE_TABLE_COLUMN_INSERTED",
          ruleRationale: `New column header "${hB}" added to table.`,
          title: `Table column added: ${hB}`,
          afterText: hB,
          contextLabel: `${tableLabel} · Header col ${ci + 1}`,
          tableContext: { tableId: tB.id, tableTitle: tableLabel, columnHeader: hB, colIndex: ci },
          boxesA: [],
          boxesB,
        });
      } else if (hA) {
        const cls = classifyWholeBlockPayload(hA, "DELETE", "TABLE_HEADER", policy);
        findings.push({
          category: "TABLE_CELL",
          operation: "DELETE",
          location: "TABLE_HEADER",
          classification: cls.classification,
          severity: cls.severity,
          ruleId: "CORE_TABLE_COLUMN_DELETED",
          ruleRationale: `Column header "${hA}" removed from table.`,
          title: `Table column removed: ${hA}`,
          beforeText: hA,
          contextLabel: `${tableLabel} · Header col ${ci + 1}`,
          tableContext: { tableId: tA.id, tableTitle: tableLabel, columnHeader: hA, colIndex: ci },
          boxesA,
          boxesB: [],
        });
      }
    }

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

    // 1. Inserted rows in B (with exact insertion seam anchor on Table A + financial/obligation escalation).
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

      const summary = formatRowSummary(rB);
      const payloadCls = classifyWholeBlockPayload(summary, "INSERT", "TABLE_ROW", policy);
      findings.push({
        category: "TABLE_ROW",
        operation: "INSERT",
        location: "TABLE_ROW",
        classification: payloadCls.classification,
        severity: payloadCls.severity,
        ruleId: payloadCls.ruleId,
        ruleRationale: payloadCls.ruleRationale,
        title: `Row inserted: ${summary.slice(0, 72)}`,
        afterText: summary,
        contextLabel: `${tableLabel} · Row ${rB.cells[0]?.text || rB.rowKey}`,
        tableContext: {
          tableId: tB.id,
          tableTitle: tableLabel,
          rowKey: rB.rowKey,
          rowIndex: bi,
        },
        numericDelta: payloadCls.numericDelta,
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

        const summary = formatRowSummary(rA);
        const payloadCls = classifyWholeBlockPayload(summary, "DELETE", "TABLE_ROW", policy);
        findings.push({
          category: "TABLE_ROW",
          operation: "DELETE",
          location: "TABLE_ROW",
          classification: payloadCls.classification,
          severity: payloadCls.severity,
          ruleId: payloadCls.ruleId,
          ruleRationale: payloadCls.ruleRationale,
          title: `Row removed: ${summary.slice(0, 72)}`,
          beforeText: summary,
          contextLabel: `${tableLabel} · Row ${rA.cells[0]?.text || rA.rowKey}`,
          tableContext: {
            tableId: tA.id,
            tableTitle: tableLabel,
            rowKey: rA.rowKey,
            rowIndex: ai,
          },
          numericDelta: payloadCls.numericDelta,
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

      const matchedColB = new Set<number>();
      for (const cA of rA.cells) {
        const cB =
          (cellsBByHeader ? cellsBByHeader.get(cA.colHeader.toLowerCase().trim()) : undefined) ??
          rB.cells[cA.colIndex];
        if (!cB) {
          // Removed column cell in A
          const normA = cA.text.replace(/\s+/g, " ").trim();
          if (normA) {
            const payloadCls = classifyWholeBlockPayload(normA, "DELETE", "TABLE_CELL", policy);
            const rowId = rA.cells[0]?.text || rA.rowKey;
            findings.push({
              category: "TABLE_CELL",
              operation: "DELETE",
              location: "TABLE_CELL",
              classification: payloadCls.classification,
              severity: payloadCls.severity,
              ruleId: payloadCls.ruleId,
              ruleRationale: payloadCls.ruleRationale,
              title: `${rowId} (${cA.colHeader}) removed: ${normA}`,
              beforeText: normA,
              contextLabel: `${tableLabel} · ${rowId} · ${cA.colHeader}`,
              tableContext: {
                tableId: tA.id,
                tableTitle: tableLabel,
                rowKey: rA.rowKey,
                columnHeader: cA.colHeader,
                rowIndex: ai,
                colIndex: cA.colIndex,
              },
              numericDelta: payloadCls.numericDelta,
              boxesA: [
                {
                  page: cA.pageIndex + 1,
                  rect: [cA.rect.x0 - 1, cA.rect.y0 - 1, cA.rect.x1 + 1, cA.rect.y1 + 1],
                },
              ],
              boxesB: [],
            });
          }
          continue;
        }
        matchedColB.add(cB.colIndex);
        const normA = cA.text.replace(/\s+/g, " ").trim();
        const normB = cB.text.replace(/\s+/g, " ").trim();
        if (normA === normB) continue;

        const cls = classifyEdit(normA, normB, normA, normB, "TABLE_CELL", policy);
        const rowId = rA.cells[0]?.text || rA.rowKey;
        findings.push({
          category: cls.category,
          operation: "REPLACE",
          location: "TABLE_CELL",
          classification: cls.classification,
          severity: cls.severity,
          ruleId: cls.ruleId,
          ruleRationale: cls.ruleRationale,
          title: `${rowId} (${cA.colHeader}): ${normA} → ${normB}`,
          beforeText: normA,
          afterText: normB,
          contextLabel: `${tableLabel} · ${rowId} · ${cA.colHeader}`,
          tableContext: {
            tableId: tB.id,
            tableTitle: tableLabel,
            rowKey: rB.rowKey,
            columnHeader: cB.colHeader,
            rowIndex: bi,
            colIndex: cB.colIndex,
          },
          numericDelta: cls.numericDelta,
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

      // Astra #7: Emit & classify newly added column cells in B (e.g. new Penalty column with $5,000,000!).
      for (const cB of rB.cells) {
        if (matchedColB.has(cB.colIndex)) continue;
        const normB = cB.text.replace(/\s+/g, " ").trim();
        if (!normB) continue;
        const payloadCls = classifyWholeBlockPayload(normB, "INSERT", "TABLE_CELL", policy);
        const rowId = rB.cells[0]?.text || rB.rowKey;
        findings.push({
          category: "TABLE_CELL",
          operation: "INSERT",
          location: "TABLE_CELL",
          classification: payloadCls.classification,
          severity: payloadCls.severity,
          ruleId: payloadCls.ruleId,
          ruleRationale: payloadCls.ruleRationale,
          title: `${rowId} (${cB.colHeader}) added: ${normB}`,
          afterText: normB,
          contextLabel: `${tableLabel} · ${rowId} · ${cB.colHeader}`,
          tableContext: {
            tableId: tB.id,
            tableTitle: tableLabel,
            rowKey: rB.rowKey,
            columnHeader: cB.colHeader,
            rowIndex: bi,
            colIndex: cB.colIndex,
          },
          numericDelta: payloadCls.numericDelta,
          boxesA: [],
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

  // Unmatched brand-new tables in B (preserve single-row tables via headerRow!).
  tablesB.forEach((tB, idx) => {
    if (matchedB.has(idx)) return;
    const rowsToEmit =
      tB.rows.length > 0 ? tB.rows : tB.headerRow ? [tB.headerRow] : [];
    for (let bi = 0; bi < rowsToEmit.length; bi++) {
      const row = rowsToEmit[bi]!;
      const summary = formatRowSummary(row);
      const payloadCls = classifyWholeBlockPayload(summary, "INSERT", "TABLE_WHOLE", policy);
      findings.push({
        category: "TABLE_ROW",
        operation: "INSERT",
        location: "TABLE_WHOLE",
        classification: payloadCls.classification,
        severity: payloadCls.severity,
        ruleId: payloadCls.ruleId,
        ruleRationale: payloadCls.ruleRationale,
        title: `Table row inserted: ${row.cells[0]?.text || row.rowKey}`,
        afterText: summary,
        contextLabel: tB.title ?? "Table",
        tableContext: {
          tableId: tB.id,
          tableTitle: tB.title,
          rowKey: row.rowKey,
          rowIndex: bi,
        },
        numericDelta: payloadCls.numericDelta,
        boxesA: [],
        boxesB: rowToPageBox(row),
      });
    }
  });

  return findings;
}
