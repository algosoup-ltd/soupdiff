import { Columns2, Download, FileOutput, FileText, GitCompareArrows, Link2, Minus, Plus, Upload } from "lucide-react";
import type { PdfRedlineReport } from "@algosoup/soupdiff";
import type { LayoutMode, ViewMode } from "./PdfCanvasPane.js";

interface ComparisonBarProps {
  report: PdfRedlineReport | null;
  viewMode: ViewMode;
  onChangeViewMode: (mode: ViewMode) => void;
  layoutMode: LayoutMode;
  onChangeLayoutMode: (layout: LayoutMode) => void;
  syncScroll: boolean;
  onToggleSyncScroll: () => void;
  showConnectors: boolean;
  onToggleConnectors: () => void;
  pixelStats: { redPages: number; totalPages: number } | null;
  zoom: number;
  onZoomChange: (zoom: number) => void;
  onUploadFile: (side: "A" | "B", file: File) => void;
  onExportJson: () => void;
  onExportRedlinePdf: () => void;
  isExportingPdf: boolean;
}

export function ComparisonBar({
  report,
  viewMode,
  onChangeViewMode,
  layoutMode,
  onChangeLayoutMode,
  syncScroll,
  onToggleSyncScroll,
  showConnectors,
  onToggleConnectors,
  pixelStats,
  zoom,
  onZoomChange,
  onUploadFile,
  onExportJson,
  onExportRedlinePdf,
  isExportingPdf,
}: ComparisonBarProps) {
  return (
    <div
      style={{
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        justifyContent: "space-between",
        gap: "12px",
        padding: "8px 16px",
        borderBottom: "1px solid var(--sd-hairline)",
        background: "var(--sd-paper)",
      }}
    >
      {/* Left: Reflow Redline vs Naive Pixel Diff segmented switcher */}
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "10px" }}>
        <div
          role="group"
          aria-label="Comparison Mode"
          style={{
            display: "inline-flex",
            padding: "2px",
            borderRadius: "9999px",
            border: "1px solid var(--sd-hairline-strong)",
            background: "var(--sd-paper-mute)",
            gap: "2px",
          }}
        >
          <button
            type="button"
            onClick={() => onChangeViewMode("reflow")}
            className={`sd-btn ${viewMode === "reflow" ? "sd-btn-active" : ""}`}
            style={{ border: "none", padding: "4px 11px", fontSize: "12px" }}
          >
            soupdiff Reflow
          </button>
          <button
            type="button"
            onClick={() => onChangeViewMode("pixel")}
            className="sd-btn"
            style={{
              border: "none",
              padding: "4px 11px",
              fontSize: "12px",
              ...(viewMode === "pixel"
                ? { background: "var(--sd-del)", color: "#ffffff" }
                : { background: "transparent" }),
            }}
          >
            Naive Pixel Diff
          </button>
        </div>

        {/* Unified Single-PDF vs Side-by-Side layout switcher (auto-Unified on tighter screens) */}
        {viewMode === "reflow" && (
          <div
            role="group"
            aria-label="Document Layout"
            style={{
              display: "inline-flex",
              padding: "2px",
              borderRadius: "9999px",
              border: "1px solid var(--sd-hairline-strong)",
              background: "var(--sd-paper-mute)",
              gap: "2px",
            }}
          >
            <button
              type="button"
              onClick={() => onChangeLayoutMode("side-by-side")}
              className={`sd-btn ${layoutMode === "side-by-side" ? "sd-btn-active" : ""}`}
              style={{ border: "none", padding: "4px 10px", fontSize: "12px" }}
              title="Side-by-side v1 and v2 panes with Bezier diff connectors"
            >
              <Columns2 size={13} />
              2-Up
            </button>
            <button
              type="button"
              onClick={() => onChangeLayoutMode("unified")}
              className={`sd-btn ${layoutMode === "unified" ? "sd-btn-active" : ""}`}
              style={{ border: "none", padding: "4px 10px", fontSize: "12px" }}
              title="Single-PDF unified redline overlay (all insertions, edits, and deletions on Document B)"
            >
              <FileText size={13} />
              Unified
            </button>
          </div>
        )}

        {/* Live empirical metrics */}
        {report && (
          <div className="sd-mono" style={{ fontSize: "11.5px", color: "var(--sd-quiet)", display: "flex", gap: "12px", flexWrap: "wrap" }}>
            {viewMode === "pixel" && pixelStats ? (
              <span style={{ color: "var(--sd-del)", fontWeight: 600 }}>
                Pixel XOR flagged {pixelStats.redPages}/{pixelStats.totalPages} pages red
              </span>
            ) : report.status === "OK" ? (
              <>
                <span style={{ color: "var(--sd-ink)", fontWeight: 500 }}>
                  {report.findings.length} findings
                </span>
                <span>{report.summary.highRiskChanges} HIGH</span>
                <span>{report.summary.ignoredPaginationNoiseItems} margins suppressed</span>
                <span>{report.engine.durationMs}ms</span>
              </>
            ) : (
              <span style={{ color: "var(--sd-del)", fontWeight: 600 }}>
                UNREADABLE · {report.readabilityIssues[0]?.code}
              </span>
            )}
          </div>
        )}
      </div>

      {/* Right: Sync Scroll, Connectors, Upload local PDFs, Zoom, Export JSON */}
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "8px" }}>
        {layoutMode === "side-by-side" && (
          <button
            type="button"
            className={`sd-btn ${syncScroll ? "sd-btn-active" : ""}`}
            style={{ padding: "4px 10px", fontSize: "12px" }}
            onClick={onToggleSyncScroll}
            title="Keep left and right panes locked to the same reflowed reading position while scrolling"
          >
            <Link2 size={13} />
            Sync Scroll
          </button>
        )}

        {viewMode === "reflow" && layoutMode === "side-by-side" && (
          <button
            type="button"
            className={`sd-btn ${showConnectors ? "sd-btn-active" : ""}`}
            style={{ padding: "4px 10px", fontSize: "12px" }}
            onClick={onToggleConnectors}
            title="Draw live Bezier curves connecting each v1 change or insertion seam to its v2 counterpart"
          >
            <GitCompareArrows size={13} />
            Links
          </button>
        )}

        <label className="sd-btn" style={{ padding: "4px 10px", fontSize: "12px" }}>
          <Upload size={13} />
          Replace v1
          <input
            type="file"
            accept=".pdf,.pptx,.docx,application/pdf,application/vnd.openxmlformats-officedocument.presentationml.presentation,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
            style={{ display: "none" }}
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) onUploadFile("A", file);
              e.target.value = "";
            }}
          />
        </label>
        <label className="sd-btn" style={{ padding: "4px 10px", fontSize: "12px" }}>
          <Upload size={13} />
          Replace v2
          <input
            type="file"
            accept=".pdf,.pptx,.docx,application/pdf,application/vnd.openxmlformats-officedocument.presentationml.presentation,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
            style={{ display: "none" }}
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) onUploadFile("B", file);
              e.target.value = "";
            }}
          />
        </label>

        <div
          style={{
            display: "inline-flex",
            alignItems: "center",
            border: "1px solid var(--sd-hairline-strong)",
            borderRadius: "9999px",
            background: "var(--sd-surface)",
            padding: "1px 4px",
          }}
        >
          <button
            type="button"
            aria-label="Zoom out"
            onClick={() => onZoomChange(Math.max(0.6, Number((zoom - 0.1).toFixed(2))))}
            style={{
              border: "none",
              background: "transparent",
              color: "var(--sd-ink)",
              padding: "4px 6px",
              cursor: "pointer",
              display: "inline-flex",
            }}
          >
            <Minus size={13} />
          </button>
          <span className="sd-mono" style={{ fontSize: "11.5px", padding: "0 4px", minWidth: "38px", textAlign: "center" }}>
            {Math.round(zoom * 100)}%
          </span>
          <button
            type="button"
            aria-label="Zoom in"
            onClick={() => onZoomChange(Math.min(1.6, Number((zoom + 0.1).toFixed(2))))}
            style={{
              border: "none",
              background: "transparent",
              color: "var(--sd-ink)",
              padding: "4px 6px",
              cursor: "pointer",
              display: "inline-flex",
            }}
          >
            <Plus size={13} />
          </button>
        </div>

        <button
          type="button"
          className="sd-btn"
          style={{ padding: "4px 10px", fontSize: "12px" }}
          onClick={onExportJson}
          disabled={!report}
        >
          <Download size={13} />
          JSON
        </button>

        <button
          type="button"
          className="sd-btn sd-btn-active"
          style={{ padding: "4px 11px", fontSize: "12px" }}
          onClick={onExportRedlinePdf}
          disabled={!report || report.status !== "OK" || isExportingPdf}
          title="Stamp highlights, comment annotations, and an executive summary cover sheet into a standalone local PDF"
        >
          <FileOutput size={13} />
          {isExportingPdf ? "Exporting…" : "Export Redline PDF"}
        </button>
      </div>
    </div>
  );
}
