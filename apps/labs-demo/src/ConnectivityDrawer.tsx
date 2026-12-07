import { useState } from "react";
import { Check, Copy, X } from "lucide-react";

interface ConnectivityDrawerProps {
  open: boolean;
  onClose: () => void;
}

const SNIPPETS = [
  {
    id: "cli",
    label: "CLI (Terminal & CI)",
    description: "Run locally on any two PDFs. Exits 0 if clean, 1 on diffs, 2 on unreadable/scanned PDFs.",
    code: `npx @algosoup/soupdiff-cli v1.pdf v2.pdf
npx @algosoup/soupdiff-cli v1.pdf v2.pdf --json --fail-on-high`,
  },
  {
    id: "mcp",
    label: "MCP Server (Claude / Cursor / Antigravity)",
    description: "Drop into mcp.json to give any agent deterministic local PDF redlining via compare_pdfs.",
    code: `{
  "mcpServers": {
    "soupdiff": {
      "command": "npx",
      "args": ["-y", "@algosoup/soupdiff-cli", "--mcp"]
    }
  }
}`,
  },
  {
    id: "npm",
    label: "TypeScript / Node Library",
    description: "Drop-in local replacement for $10k–$40k/yr cloud document comparison REST APIs.",
    code: `import { readFile } from "node:fs/promises";
import { comparePdfs } from "@algosoup/soupdiff";

const report = await comparePdfs(
  new Uint8Array(await readFile("MSA_v4.pdf")),
  new Uint8Array(await readFile("MSA_v5.pdf")),
);
console.log(report.summary, report.findings);`,
  },
  {
    id: "react",
    label: "Embeddable React Workbench",
    description: "Mount the exact zero-upload dual-pane viewer inside internal deal-rooms or labs.algosoup.ai.",
    code: `import { SoupDiffWorkbench } from "@algosoup/soupdiff-viewer";
import "@algosoup/soupdiff-viewer/tokens.css";

<SoupDiffWorkbench
  pdfA={bytesV1}
  pdfB={bytesV2}
  fileNameA="MSA_v4.pdf"
  fileNameB="MSA_v5.pdf"
  theme="paper"
/>`,
  },
] as const;

export function ConnectivityDrawer({ open, onClose }: ConnectivityDrawerProps) {
  const [copiedId, setCopiedId] = useState<string | null>(null);

  if (!open) return null;

  const copyText = async (id: string, code: string) => {
    await navigator.clipboard.writeText(code).catch(() => undefined);
    setCopiedId(id);
    window.setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 1600);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Connect soupdiff via CLI, MCP, npm, or React"
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 50,
        background: "rgba(15, 15, 15, 0.45)",
        display: "flex",
        justifyContent: "flex-end",
      }}
      onClick={onClose}
    >
      <div
        style={{
          width: "min(560px, 100vw)",
          height: "100%",
          background: "var(--sd-surface)",
          color: "var(--sd-ink)",
          borderLeft: "1px solid var(--sd-hairline-strong)",
          display: "flex",
          flexDirection: "column",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "16px 20px",
            borderBottom: "1px solid var(--sd-hairline)",
          }}
        >
          <div>
            <div style={{ fontSize: "15px", fontWeight: 600, letterSpacing: "-0.015em" }}>
              Use soupdiff Everywhere
            </div>
            <div className="sd-mono" style={{ fontSize: "11.5px", color: "var(--sd-quiet)", marginTop: "2px" }}>
              One Apache-2.0 engine · CLI · MCP · npm · React embed
            </div>
          </div>
          <button type="button" className="sd-btn" onClick={onClose} aria-label="Close drawer">
            <X size={14} />
            Close
          </button>
        </div>

        <div style={{ flex: 1, overflowY: "auto", padding: "18px 20px", display: "flex", flexDirection: "column", gap: "18px" }}>
          {SNIPPETS.map((s) => (
            <section
              key={s.id}
              style={{
                flexShrink: 0,
                border: "1px solid var(--sd-hairline)",
                borderRadius: "10px",
                background: "var(--sd-paper)",
                overflow: "hidden",
              }}
            >
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  padding: "10px 14px",
                  borderBottom: "1px solid var(--sd-hairline)",
                  background: "var(--sd-surface)",
                }}
              >
                <div>
                  <div style={{ fontSize: "13px", fontWeight: 600 }}>{s.label}</div>
                  <div style={{ fontSize: "11.5px", color: "var(--sd-quiet)", marginTop: "2px" }}>
                    {s.description}
                  </div>
                </div>
                <button
                  type="button"
                  className="sd-btn"
                  style={{ fontSize: "11.5px", padding: "4px 9px" }}
                  onClick={() => copyText(s.id, s.code)}
                >
                  {copiedId === s.id ? <Check size={12} /> : <Copy size={12} />}
                  {copiedId === s.id ? "Copied" : "Copy"}
                </button>
              </div>
              <pre
                className="sd-mono"
                style={{
                  margin: 0,
                  padding: "12px 14px",
                  fontSize: "12px",
                  lineHeight: 1.55,
                  overflowX: "auto",
                  color: "var(--sd-ink)",
                }}
              >
                <code>{s.code}</code>
              </pre>
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}
