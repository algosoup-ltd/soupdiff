import { useMemo } from "react";
import { extractDocxLogicalDocument, type PdfRedlineReport } from "@algosoup/soupdiff";

export interface DocxStructuredPaneProps {
  side: "A" | "B";
  label: string;
  fileName: string;
  docxBytes: Uint8Array;
  report: PdfRedlineReport | null;
}

/**
 * Zero-upload client-side Word (.docx) structured document viewer so `.docx ↔ .docx` and
 * `.docx ↔ .pdf` execution-copy checks render cleanly without passing Word bytes into PDF.js.
 */
export function DocxStructuredPane({
  side,
  label,
  fileName,
  docxBytes,
}: DocxStructuredPaneProps) {
  const doc = useMemo(() => {
    try {
      return extractDocxLogicalDocument(docxBytes);
    } catch {
      return null;
    }
  }, [docxBytes]);

  return (
    <div className="sd-pane">
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          padding: "8px 14px",
          borderBottom: "1px solid var(--sd-hairline)",
          background: "var(--sd-surface)",
          minHeight: "38px",
          fontSize: "12px",
        }}
      >
        <strong>
          {label} · {fileName}
        </strong>
        <span className="sd-mono" style={{ fontSize: "11px", opacity: 0.7 }}>
          DOCX OOXML · {doc ? `${doc.blocks.length} blocks` : "parse error"}
        </span>
      </div>
      <div style={{ padding: "18px 20px", overflowY: "auto", flex: 1, display: "flex", flexDirection: "column", gap: "10px" }}>
        {!doc ? (
          <div style={{ color: "var(--sd-del)", fontSize: "12.5px" }}>
            Could not parse Word OOXML archive on side {side}.
          </div>
        ) : (
          doc.blocks.map((block) =>
            block.kind === "paragraph" ? (
              <p
                key={block.id}
                style={{
                  margin: 0,
                  fontSize: "13px",
                  lineHeight: 1.55,
                  color: "var(--sd-ink)",
                }}
              >
                {block.text}
              </p>
            ) : (
              <div key={block.id} style={{ overflowX: "auto", border: "1px solid var(--sd-hairline)", borderRadius: "6px" }}>
                <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "12px" }}>
                  <thead>
                    <tr style={{ background: "var(--sd-surface)" }}>
                      {block.headers.map((h, ci) => (
                        <th key={ci} style={{ textAlign: "left", padding: "6px 8px", borderBottom: "1px solid var(--sd-hairline)" }}>
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {block.rows.map((r, ri) => (
                      <tr key={ri}>
                        {r.cells.map((c, ci) => (
                          <td key={ci} style={{ padding: "6px 8px", borderBottom: "1px solid var(--sd-hairline)" }}>
                            {c.text}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ),
          )
        )}
      </div>
    </div>
  );
}
