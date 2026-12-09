import { useMemo } from "react";
import {
  deduplicatePptx,
  extractPptxDeck,
  type PdfRedlineReport,
  type RedlineFinding,
  type SlideModel,
} from "@algosoup/soupdiff";

export interface SlideDeckDiffPaneProps {
  pptxA: Uint8Array;
  pptxB: Uint8Array;
  fileNameA: string;
  fileNameB: string;
  report: PdfRedlineReport;
  selectedFindingId: string | null;
  onSelectFinding: (id: string) => void;
}

function SlideBlueprintCard({
  slide,
  side,
  findings,
  selectedFindingId,
  onSelectFinding,
}: {
  slide: SlideModel;
  side: "A" | "B";
  findings: RedlineFinding[];
  selectedFindingId: string | null;
  onSelectFinding: (id: string) => void;
}) {
  const aspect = slide.widthPt / Math.max(1, slide.heightPt);
  const slideFindings = findings.filter((f) =>
    (side === "A" ? f.boxesA : f.boxesB).some((b) => b.page === slide.slideNumber),
  );
  const hasHigh = slideFindings.some((f) => f.severity === "HIGH");
  const isBuildUp = slideFindings.some((f) => f.operation === "SLIDE_DUPLICATE_BUILDUP");

  return (
    <div
      style={{
        border: `1px solid ${hasHigh ? "var(--sd-amber, #d97706)" : slideFindings.length > 0 ? "var(--sd-accent, #0ea5e9)" : "var(--sd-border, #e5e5e5)"}`,
        borderRadius: 8,
        padding: 12,
        background: "var(--sd-surface, #ffffff)",
        display: "flex",
        flexDirection: "column",
        gap: 8,
      }}
    >
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 12 }}>
        <strong>
          {side === "A" ? "v1" : "v2"} · Slide {slide.slideNumber} — {slide.title.slice(0, 48)}
        </strong>
        <div style={{ display: "flex", gap: 6 }}>
          {isBuildUp && (
            <span style={{ fontSize: 10, padding: "2px 6px", borderRadius: 4, background: "#e2e8f0", color: "#334155" }}>
              BUILD-UP DUPLICATE
            </span>
          )}
          {slideFindings.length > 0 && (
            <span
              style={{
                fontSize: 10,
                padding: "2px 6px",
                borderRadius: 4,
                background: hasHigh ? "#fef3c7" : "#e0f2fe",
                color: hasHigh ? "#92400e" : "#075985",
              }}
            >
              {slideFindings.length} change{slideFindings.length === 1 ? "" : "s"}
            </span>
          )}
        </div>
      </div>

      {/* Zero-upload client-side EMU vector slide blueprint */}
      <div
        style={{
          position: "relative",
          width: "100%",
          aspectRatio: `${aspect}`,
          background: "var(--sd-canvas-bg, #fafaf9)",
          border: "1px solid var(--sd-border-subtle, #e7e5e4)",
          borderRadius: 4,
          overflow: "hidden",
        }}
      >
        {slide.shapes.map((sh) => {
          const leftPct = (sh.rect.x0 / Math.max(1, slide.widthPt)) * 100;
          const topPct = (sh.rect.y0 / Math.max(1, slide.heightPt)) * 100;
          const widthPct = Math.min(100 - leftPct, ((sh.rect.x1 - sh.rect.x0) / Math.max(1, slide.widthPt)) * 100);
          const matching = slideFindings.find((f) =>
            (side === "A" ? f.boxesA : f.boxesB).some(
              (b) =>
                b.page === slide.slideNumber &&
                Math.abs(b.rect[0] - sh.rect.x0) < 6 &&
                Math.abs(b.rect[1] - sh.rect.y0) < 6,
            ),
          );
          const isSel = matching?.id === selectedFindingId;

          return (
            <div
              key={sh.id}
              onClick={() => matching && onSelectFinding(matching.id)}
              style={{
                position: "absolute",
                left: `${Math.max(0, leftPct)}%`,
                top: `${Math.max(0, topPct)}%`,
                width: `${Math.max(12, widthPct)}%`,
                padding: "3px 5px",
                fontSize: sh.placeholderType === "title" || sh.placeholderType === "ctrTitle" ? 13 : 10.5,
                fontWeight: sh.placeholderType === "title" || sh.placeholderType === "ctrTitle" ? 600 : 400,
                background: matching
                  ? matching.severity === "HIGH"
                    ? "rgba(217,119,6,0.16)"
                    : "rgba(14,165,233,0.14)"
                  : "transparent",
                border: matching ? `1px solid ${isSel ? "#0f172a" : "#d97706"}` : "1px dashed transparent",
                borderRadius: 3,
                cursor: matching ? "pointer" : "default",
                overflow: "hidden",
              }}
            >
              {sh.lines.map((l, idx) => (
                <div key={idx} style={{ paddingLeft: l.level * 10, lineHeight: 1.3 }}>
                  {l.level > 0 ? "• " : ""}
                  {l.text}
                </div>
              ))}
            </div>
          );
        })}
      </div>

      {slide.tables.length > 0 && (
        <div style={{ fontSize: 11, opacity: 0.85 }}>
          {slide.tables.length} native table(s) · {slide.tables.reduce((s, t) => s + t.rows.length, 0)} rows
        </div>
      )}
      {slide.charts.length > 0 && (
        <div style={{ fontSize: 11, opacity: 0.85 }}>
          {slide.charts.length} embedded chart(s): {slide.charts.map((c) => c.title || c.id).join(", ")}
        </div>
      )}
      {slide.notes && (
        <div style={{ fontSize: 11, padding: "6px 8px", borderRadius: 4, background: "rgba(0,0,0,0.03)" }}>
          <strong>Speaker notes:</strong> {slide.notes.slice(0, 180)}
        </div>
      )}
    </div>
  );
}

/**
 * Zero-upload client-side PowerPoint (.pptx) dual-deck diff viewer with 1-click
 * incremental build-up slide deduplication export.
 */
export function SlideDeckDiffPane({
  pptxA,
  pptxB,
  fileNameA,
  fileNameB,
  report,
  selectedFindingId,
  onSelectFinding,
}: SlideDeckDiffPaneProps) {
  const deckA = useMemo(() => extractPptxDeck(pptxA), [pptxA]);
  const deckB = useMemo(() => extractPptxDeck(pptxB), [pptxB]);
  const maxSlides = Math.max(deckA.slides.length, deckB.slides.length);

  const handleDownloadDedup = () => {
    const res = deduplicatePptx(pptxB);
    const copy = new Uint8Array(res.deduplicatedBytes.byteLength);
    copy.set(res.deduplicatedBytes);
    const blob = new Blob([copy], {
      type: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = fileNameB.replace(/\.pptx$/i, ".deduped.pptx");
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div style={{ padding: 16, overflowY: "auto", width: "100%", display: "flex", flexDirection: "column", gap: 14 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <div style={{ fontSize: 13 }}>
          <strong>PowerPoint Slide Diff</strong> · {fileNameA} ({deckA.slides.length} slides) → {fileNameB} ({deckB.slides.length} slides)
        </div>
        {report.summary.duplicateBuildUpSlides > 0 && (
          <button
            type="button"
            onClick={handleDownloadDedup}
            style={{
              fontSize: 12,
              padding: "6px 10px",
              borderRadius: 6,
              border: "1px solid var(--sd-border, #d4d4d8)",
              background: "var(--sd-surface, #ffffff)",
              cursor: "pointer",
            }}
          >
            Download Deduplicated .pptx ({report.summary.duplicateBuildUpSlides} build-up chain
            {report.summary.duplicateBuildUpSlides === 1 ? "" : "s"})
          </button>
        )}
      </div>

      {Array.from({ length: maxSlides }, (_, idx) => {
        const sA = deckA.slides[idx];
        const sB = deckB.slides[idx];
        return (
          <div key={idx} style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 14 }}>
            <div>
              {sA ? (
                <SlideBlueprintCard
                  slide={sA}
                  side="A"
                  findings={report.findings}
                  selectedFindingId={selectedFindingId}
                  onSelectFinding={onSelectFinding}
                />
              ) : (
                <div style={{ padding: 16, fontSize: 12, opacity: 0.5, border: "1px dashed #d4d4d8", borderRadius: 8 }}>
                  No counterpart slide at position {idx + 1} in v1
                </div>
              )}
            </div>
            <div>
              {sB ? (
                <SlideBlueprintCard
                  slide={sB}
                  side="B"
                  findings={report.findings}
                  selectedFindingId={selectedFindingId}
                  onSelectFinding={onSelectFinding}
                />
              ) : (
                <div style={{ padding: 16, fontSize: 12, opacity: 0.5, border: "1px dashed #d4d4d8", borderRadius: 8 }}>
                  Slide {idx + 1} removed in v2
                </div>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
