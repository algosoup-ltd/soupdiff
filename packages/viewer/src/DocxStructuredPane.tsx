import { useEffect, useMemo, useRef } from "react";
import {
  extractDocxLogicalDocument,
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

function findMatchingFinding(
  text: string,
  side: "A" | "B",
  findings: RedlineFinding[],
): RedlineFinding | undefined {
  const hay = text.toLowerCase();
  return findings.find((f) => {
    const needle = (side === "A" ? f.beforeText : f.afterText)?.trim().toLowerCase();
    if (needle && needle.length >= 3 && hay.includes(needle)) return true;
    const alt = (side === "A" ? f.afterText : f.beforeText)?.trim().toLowerCase();
    if (!needle && alt && alt.length >= 6 && hay.includes(alt)) return true;
    return false;
  });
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
    const map = new Map<string, RedlineFinding>();
    if (!doc) return map;
    for (const block of doc.blocks) {
      const fullText =
        block.kind === "paragraph"
          ? block.text
          : `${block.headers.join(" ")} ${block.rows.map((r) => r.cells.map((c) => c.text).join(" ")).join(" ")}`;
      const hit = findMatchingFinding(fullText, side, findings);
      if (hit) map.set(block.id, hit);
    }
    return map;
  }, [doc, side, findings]);

  useEffect(() => {
    if (!selectedFindingId) return;
    for (const [blockId, f] of matchedMap.entries()) {
      if (f.id === selectedFindingId) {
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
              const hit = matchedMap.get(block.id);
              const isSelected = Boolean(hit && hit.id === selectedFindingId);
              const highlightStyle = hit
                ? {
                    background:
                      hit.severity === "HIGH"
                        ? "var(--sd-high-bg)"
                        : side === "A"
                          ? "var(--sd-del-bg)"
                          : "var(--sd-add-bg)",
                    borderLeft: `3px solid ${
                      isSelected
                        ? "var(--sd-ink)"
                        : hit.severity === "HIGH"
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
                  onClick={() => hit && onSelectFinding?.(hit.id)}
                  style={{
                    margin: 0,
                    fontSize: "13px",
                    lineHeight: 1.6,
                    color: "var(--sd-ink)",
                    ...highlightStyle,
                  }}
                >
                  {hit && (
                    <span
                      className={`sd-badge ${hit.severity === "HIGH" ? "sd-badge-high" : "sd-badge-neutral"}`}
                      style={{ marginRight: "8px", fontSize: "9.5px" }}
                    >
                      #{hit.displayIndex} {hit.severity}
                    </span>
                  )}
                  {block.text}
                </p>
              ) : (
                <div
                  key={block.id}
                  ref={(node) => {
                    if (node) blockRefs.current.set(block.id, node);
                    else blockRefs.current.delete(block.id);
                  }}
                  onClick={() => hit && onSelectFinding?.(hit.id)}
                  style={{
                    overflowX: "auto",
                    border: `1px solid ${hit ? "var(--sd-high-border)" : "var(--sd-hairline)"}`,
                    borderRadius: "6px",
                    boxShadow: isSelected ? "0 0 0 2px var(--sd-ink)" : undefined,
                    cursor: hit && onSelectFinding ? "pointer" : "default",
                  }}
                >
                  {hit && (
                    <div
                      style={{
                        padding: "5px 9px",
                        background: "var(--sd-high-bg)",
                        borderBottom: "1px solid var(--sd-high-border)",
                        display: "flex",
                        alignItems: "center",
                        gap: "7px",
                        fontSize: "11px",
                      }}
                    >
                      <span className={`sd-badge ${hit.severity === "HIGH" ? "sd-badge-high" : "sd-badge-neutral"}`} style={{ fontSize: "9.5px" }}>
                        #{hit.displayIndex} {hit.severity}
                      </span>
                      <span className="sd-mono" style={{ color: "var(--sd-ink)" }}>{hit.title}</span>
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
