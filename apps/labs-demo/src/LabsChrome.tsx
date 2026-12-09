import { GitCompareArrows, Layers, Moon, ShieldCheck, Sun, Terminal } from "lucide-react";

export type LabsTab = "compare" | "dedup";

interface LabsChromeProps {
  theme: "paper" | "ink";
  activeTab: LabsTab;
  onChangeTab: (tab: LabsTab) => void;
  onToggleTheme: () => void;
  onOpenConnect: () => void;
}

export function LabsChrome({
  theme,
  activeTab,
  onChangeTab,
  onToggleTheme,
  onOpenConnect,
}: LabsChromeProps) {
  return (
    <header
      style={{
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        justifyContent: "space-between",
        gap: "12px",
        padding: "10px 18px",
        borderBottom: "1px solid var(--sd-hairline)",
        background: "var(--sd-surface)",
      }}
    >
      {/* Left: algosoup.ai wordmark + labs breadcrumb + tool name */}
      <div style={{ display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" }}>
        <a
          href="https://www.algosoup.ai"
          target="_blank"
          rel="noreferrer"
          className="sd-mono"
          style={{
            fontWeight: 700,
            fontSize: "14px",
            letterSpacing: "-0.02em",
            color: "var(--sd-ink)",
            textDecoration: "none",
          }}
        >
          {"{algosoup}"}
        </a>
        <span className="sd-mono" style={{ color: "var(--sd-quiet)", fontSize: "13px" }}>
          / labs /
        </span>
        <span
          className="sd-mono"
          style={{
            fontWeight: 600,
            fontSize: "14px",
            color: "var(--sd-ink)",
            letterSpacing: "-0.015em",
          }}
        >
          soupdiff
        </span>
        <span className="sd-badge sd-badge-neutral">Apache-2.0 · v1.0</span>

        <div
          role="tablist"
          aria-label="soupdiff tools"
          style={{
            display: "inline-flex",
            padding: "2px",
            borderRadius: "9999px",
            border: "1px solid var(--sd-hairline-strong)",
            background: "var(--sd-paper-mute)",
            gap: "2px",
            marginLeft: "4px",
          }}
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "compare"}
            className={`sd-btn ${activeTab === "compare" ? "sd-btn-active" : ""}`}
            style={{ border: "none", padding: "3px 10px", fontSize: "11.5px" }}
            onClick={() => onChangeTab("compare")}
          >
            <GitCompareArrows size={12} />
            Compare Docs
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "dedup"}
            className={`sd-btn ${activeTab === "dedup" ? "sd-btn-active" : ""}`}
            style={{ border: "none", padding: "3px 10px", fontSize: "11.5px" }}
            onClick={() => onChangeTab("dedup")}
          >
            <Layers size={12} />
            PPTX Deduplicator
          </button>
        </div>
      </div>

      {/* Right: Zero-upload trust signal + CLI/MCP drawer + Paper/Ink switch */}
      <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
        <span
          className="sd-mono"
          title="All PDF parsing and diffing executes locally in your browser — zero bytes leave your machine."
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: "6px",
            padding: "4px 10px",
            borderRadius: "9999px",
            fontSize: "11.5px",
            color: "var(--sd-add)",
            background: "var(--sd-add-bg)",
            border: "1px solid var(--sd-add-border)",
          }}
        >
          <ShieldCheck size={13} />
          0 bytes uploaded · Local engine
        </span>

        <button type="button" className="sd-btn" onClick={onOpenConnect}>
          <Terminal size={13} />
          CLI · MCP · npm
        </button>

        <button
          type="button"
          className="sd-btn"
          onClick={onToggleTheme}
          aria-label={`Switch to ${theme === "paper" ? "Ink dark" : "Paper light"} mode`}
        >
          {theme === "paper" ? <Moon size={13} /> : <Sun size={13} />}
          {theme === "paper" ? "Ink" : "Paper"}
        </button>
      </div>
    </header>
  );
}
