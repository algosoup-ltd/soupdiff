import { useEffect, useMemo, useRef } from "react";
import {
  extractDocxLogicalDocument,
  type LogicalBlock,
  type PageBox,
  type PdfRedlineReport,
  type RedlineFinding,
} from "@algosoup/soupdiff";

export interface DocxStructuredPaneProps {
  side: "A" | "B";
  label: string;
  fileName: string;
  docxBytes: Uint8Array;
  report: PdfRedlineReport | null;
  selectedFindingId?: string | null;
  onSelectFinding?: (id: string) => void;
}

function boxOverlapsBlock(box: PageBox, block: LogicalBlock): boolean {
  const [bx0, by0, bx1, by1] = box.rect;
  if (block.kind === "paragraph") {
    return block.spans.some(
      (s) =>
        s.pageIndex + 1 === box.page &&
        bx1 >= s.rect.x0 - 2 &&
        bx0 <= s.rect.x1 + 2 &&
        by1 >= s.rect.y0 - 2 &&
        by0 <= s.rect.y1 + 2,
    );
  }
  const allCells = [
    ...(block.headerRow?.cells ?? []),
    ...block.rows.flatMap((r) => r.cells),
  ];
  return allCells.some(
    (c) =>
      c.pageIndex + 1 === box.page &&
      bx1 >= c.rect.x0 - 2 &&
      bx0 <= c.rect.x1 + 2 &&
      by1 >= c.rect.y0 - 2 &&
      by0 <= c.rect.y1 + 2,
  );
}

/**
 * Matches EVERY finding associated with a Word block using side-specific synthetic geometry
 * boxes (Astra #11) so repeated clauses highlight only the modified occurrence and multi-edit
 * tables retain every selectable finding badge.
 */
function findMatchingFindingsForBlock(
  block: LogicalBlock,
  side: "A" | "B",
  findings: RedlineFinding[],
): RedlineFinding[] {
  const hits: RedlineFinding[] = [];
  for (const f of findings) {
    const boxes = side === "A" ? f.boxesA : f.boxesB;
    if (boxes.some((b) => boxOverlapsBlock(b, block))) {
      hits.push(f);
    }
  }
  return hits;
}

/**
 * Zero-upload client-side Word (.docx) structured document viewer so `.docx ↔ .docx` and
 * `.docx ↔ .pdf` execution-copy checks render cleanly inside the Paper/Ink dot-grid stage.
 */
export function DocxStructuredPane({
  side,
  label,
  fileName,
  docxBytes,
  report,
  selectedFindingId,
  onSelectFinding,
}: DocxStructuredPaneProps) {
  const blockRefs = useRef<Map<string, HTMLElement>>(new Map());

  const doc = useMemo(() => {
    try {
      return extractDocxLogicalDocument(docxBytes);
    } catch {
      return null;
    }
  }, [docxBytes]);

  const findings =
    report && (report.status === "OK" || report.status === "PARTIAL") ? report.findings : [];

  const matchedMap = useMemo(() => {
    const map = new Map<string, RedlineFinding[]>();
    if (!doc) return map;
    for (const block of doc.blocks) {
      const hits = findMatchingFindingsForBlock(block, side, findings);
      if (hits.length > 0) map.set(block.id, hits);
    }
    return map;
  }, [doc, side, findings]);

  useEffect(() => {
    if (!selectedFindingId) return;
    for (const [blockId, list] of matchedMap.entries()) {
      if (list.some((f) => f.id === selectedFindingId)) {
        blockRefs.current.get(blockId)?.scrollIntoView({ behavior: "smooth", block: "center" });
        break;
      }
    }
  }, [selectedFindingId, matchedMap]);

  return (
    <div className="sd-pane">
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "10px",
          padding: "8px 14px",
          borderBottom: "1px solid var(--sd-hairline)",
          background: "var(--sd-surface)",
          minHeight: "38px",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "8px", minWidth: 0 }}>
          <span className="sd-badge sd-badge-neutral">{label}</span>
          <span
            className="sd-mono"
            style={{
              fontSize: "12px",
              color: "var(--sd-ink)",
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
            title={fileName}
          >
            {fileName}
          </span>
        </div>
        <span className="sd-mono" style={{ fontSize: "11px", color: "var(--sd-quiet)", flexShrink: 0 }}>
          DOCX OOXML · {doc ? `${doc.blocks.length} blocks` : "parse error"}
        </span>
      </div>

      <div className="sd-pane-scroll sd-dot-grid">
        <div
          style={{
            width: "min(680px, 100%)",
            background: "var(--sd-surface)",
            border: "1px solid var(--sd-hairline-strong)",
            boxShadow: "var(--sd-shadow)",
            padding: "28px 32px",
            display: "flex",
            flexDirection: "column",
            gap: "12px",
            color: "var(--sd-ink)",
          }}
        >
          {!doc ? (
            <div style={{ color: "var(--sd-del)", fontSize: "12.5px" }}>
              Could not parse Word OOXML archive on side {side}.
            </div>
          ) : (
            doc.blocks.map((block) => {
              const hits = matchedMap.get(block.id) ?? [];
              const primaryHit =
                hits.find((h) => h.id === selectedFindingId) ??
                hits.find((h) => h.severity === "HIGH") ??
                hits[0];
              const isSelected = Boolean(selectedFindingId && hits.some((h) => h.id === selectedFindingId));
              const highlightStyle = primaryHit
                ? {
                    background:
                      primaryHit.severity === "HIGH"
                        ? "var(--sd-high-bg)"
                        : side === "A"
                          ? "var(--sd-del-bg)"
                          : "var(--sd-add-bg)",
                    borderLeft: `3px solid ${
                      isSelected
                        ? "var(--sd-ink)"
                        : primaryHit.severity === "HIGH"
                          ? "var(--sd-high)"
                          : side === "A"
                            ? "var(--sd-del)"
                            : "var(--sd-add)"
                    }`,
                    padding: "6px 10px",
                    borderRadius: "4px",
                    cursor: onSelectFinding ? "pointer" : "default",
                  }
                : undefined;

              return block.kind === "paragraph" ? (
                <p
                  key={block.id}
                  ref={(node) => {
                    if (node) blockRefs.current.set(block.id, node);
                    else blockRefs.current.delete(block.id);
                  }}
                  onClick={() => primaryHit && onSelectFinding?.(primaryHit.id)}
                  style={{
                    margin: 0,
                    fontSize: "13px",
                    lineHeight: 1.6,
                    color: "var(--sd-ink)",
                    ...highlightStyle,
                  }}
                >
                  {hits.map((h) => (
                    <span
                      key={h.id}
                      onClick={(e) => {
                        e.stopPropagation();
                        onSelectFinding?.(h.id);
                      }}
                      className={`sd-badge ${h.severity === "HIGH" ? "sd-badge-high" : "sd-badge-neutral"}`}
                      style={{
                        marginRight: "6px",
                        fontSize: "9.5px",
                        outline: h.id === selectedFindingId ? "1.5px solid var(--sd-ink)" : undefined,
                      }}
                    >
                      #{h.displayIndex} {h.severity}
                    </span>
                  ))}
                  {block.text}
                </p>
              ) : (
                <div
                  key={block.id}
                  ref={(node) => {
                    if (node) blockRefs.current.set(block.id, node);
                    else blockRefs.current.delete(block.id);
                  }}
                  onClick={() => primaryHit && onSelectFinding?.(primaryHit.id)}
                  style={{
                    overflowX: "auto",
                    border: `1px solid ${primaryHit ? "var(--sd-high-border)" : "var(--sd-hairline)"}`,
                    borderRadius: "6px",
                    boxShadow: isSelected ? "0 0 0 2px var(--sd-ink)" : undefined,
                    cursor: primaryHit && onSelectFinding ? "pointer" : "default",
                  }}
                >
                  {hits.length > 0 && (
                    <div
                      style={{
                        padding: "5px 9px",
                        background: "var(--sd-high-bg)",
                        borderBottom: "1px solid var(--sd-high-border)",
                        display: "flex",
                        flexWrap: "wrap",
                        alignItems: "center",
                        gap: "6px",
                        fontSize: "11px",
                      }}
                    >
                      {hits.map((h) => (
                        <button
                          key={h.id}
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onSelectFinding?.(h.id);
                          }}
                          className={`sd-badge ${h.severity === "HIGH" ? "sd-badge-high" : "sd-badge-neutral"}`}
                          style={{
                            fontSize: "9.5px",
                            cursor: "pointer",
                            outline: h.id === selectedFindingId ? "1.5px solid var(--sd-ink)" : undefined,
                          }}
                        >
                          #{h.displayIndex} {h.title.slice(0, 48)}
                        </button>
                      ))}
                    </div>
                  )}
                  <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "12px" }}>
                    {block.headers.length > 0 && (
                      <thead>
                        <tr style={{ background: "var(--sd-paper-mute)" }}>
                          {block.headers.map((h, ci) => (
                            <th
                              key={ci}
                              style={{
                                textAlign: "left",
                                padding: "7px 9px",
                                borderBottom: "1px solid var(--sd-hairline)",
                                color: "var(--sd-ink)",
                              }}
                            >
                              {h}
                            </th>
                          ))}
                        </tr>
                      </thead>
                    )}
                    <tbody>
                      {block.rows.map((r, ri) => (
                        <tr key={ri}>
                          {r.cells.map((c, ci) => (
                            <td
                              key={ci}
                              className="sd-mono"
                              style={{
                                padding: "6px 9px",
                                borderBottom: "1px solid var(--sd-hairline)",
                                color: "var(--sd-ink)",
                              }}
                            >
                              {c.text}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
