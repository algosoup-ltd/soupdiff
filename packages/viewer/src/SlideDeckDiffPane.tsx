import { useEffect, useMemo, useRef } from "react";
import { BarChart3, Download, Layers, StickyNote, Table2 } from "lucide-react";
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
  const hasSelected = slideFindings.some((f) => f.id === selectedFindingId);
  const isBuildUp = slideFindings.some((f) => f.operation === "SLIDE_DUPLICATE_BUILDUP");

  return (
    <div
      style={{
        border: `1px solid ${
          hasSelected
            ? "var(--sd-ink)"
            : hasHigh
              ? "var(--sd-high-border)"
              : slideFindings.length > 0
                ? "var(--sd-edit-border)"
                : "var(--sd-hairline-strong)"
        }`,
        boxShadow: hasSelected ? "0 0 0 2px var(--sd-ink)" : "var(--sd-shadow)",
        borderRadius: "8px",
        padding: "12px",
        background: "var(--sd-surface)",
        color: "var(--sd-ink)",
        display: "flex",
        flexDirection: "column",
        gap: "8px",
      }}
    >
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "7px", minWidth: 0 }}>
          <span className="sd-badge sd-badge-neutral">{side === "A" ? "v1" : "v2"}</span>
          <span
            className="sd-mono"
            style={{
              fontSize: "12px",
              fontWeight: 600,
              color: "var(--sd-ink)",
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
            title={slide.title || `Slide ${slide.slideNumber}`}
          >
            Slide {slide.slideNumber} · {slide.title || "(untitled)"}
          </span>
        </div>
        <div style={{ display: "flex", gap: "5px", flexShrink: 0 }}>
          {isBuildUp && (
            <span className="sd-badge sd-badge-move">
              <Layers size={10} />
              BUILD-UP
            </span>
          )}
          {slideFindings.length > 0 && (
            <span className={`sd-badge ${hasHigh ? "sd-badge-high" : "sd-badge-neutral"}`}>
              {slideFindings.length} edit{slideFindings.length === 1 ? "" : "s"}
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
          background: "var(--sd-paper)",
          border: "1px solid var(--sd-hairline)",
          borderRadius: "5px",
          overflow: "hidden",
        }}
      >
        {slide.shapes.map((sh) => {
          const leftPct = (sh.rect.x0 / Math.max(1, slide.widthPt)) * 100;
          const topPct = (sh.rect.y0 / Math.max(1, slide.heightPt)) * 100;
          const widthPct = Math.min(
            100 - leftPct,
            ((sh.rect.x1 - sh.rect.x0) / Math.max(1, slide.widthPt)) * 100,
          );
          const matching = slideFindings.find((f) =>
            (side === "A" ? f.boxesA : f.boxesB).some(
              (b) =>
                b.page === slide.slideNumber &&
                Math.abs(b.rect[0] - sh.rect.x0) < 8 &&
                Math.abs(b.rect[1] - sh.rect.y0) < 8,
            ),
          );
          const isSel = matching?.id === selectedFindingId;
          const isTitle = sh.placeholderType === "title" || sh.placeholderType === "ctrTitle";

          return (
            <div
              key={sh.id}
              onClick={() => matching && onSelectFinding(matching.id)}
              style={{
                position: "absolute",
                left: `${Math.max(1, leftPct)}%`,
                top: `${Math.max(1, topPct)}%`,
                width: `${Math.max(16, Math.min(98 - leftPct, widthPct))}%`,
                padding: "4px 6px",
                fontSize: isTitle ? "12.5px" : "10.5px",
                fontWeight: isTitle ? 600 : 400,
                color: "var(--sd-ink)",
                background: matching
                  ? matching.severity === "HIGH"
                    ? "var(--sd-high-bg)"
                    : matching.operation === "INSERT"
                      ? "var(--sd-add-bg)"
                      : matching.operation === "DELETE"
                        ? "var(--sd-del-bg)"
                        : "var(--sd-edit-bg)"
                  : "transparent",
                border: matching
                  ? `1px solid ${
                      isSel
                        ? "var(--sd-ink)"
                        : matching.severity === "HIGH"
                          ? "var(--sd-high-border)"
                          : "var(--sd-edit-border)"
                    }`
                  : "1px solid transparent",
                borderRadius: "4px",
                cursor: matching ? "pointer" : "default",
                overflow: "hidden",
              }}
            >
              {sh.lines.map((l, idx) => (
                <div key={idx} style={{ paddingLeft: `${l.level * 10}px`, lineHeight: 1.35 }}>
                  {l.level > 0 ? "• " : ""}
                  {l.text}
                </div>
              ))}
            </div>
          );
        })}
      </div>

      {/* Native table preview */}
      {slide.tables.map((tbl, ti) => (
        <div
          key={ti}
          style={{
            border: "1px solid var(--sd-hairline)",
            borderRadius: "5px",
            overflowX: "auto",
            background: "var(--sd-paper)",
          }}
        >
          <div
            className="sd-mono"
            style={{
              display: "flex",
              alignItems: "center",
              gap: "5px",
              padding: "4px 8px",
              fontSize: "10.5px",
              color: "var(--sd-quiet)",
              borderBottom: "1px solid var(--sd-hairline)",
            }}
          >
            <Table2 size={11} />
            Native Slide Table ({tbl.rows.length} rows)
          </div>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "11px" }}>
            {tbl.headers.length > 0 && (
              <thead>
                <tr style={{ background: "var(--sd-paper-mute)" }}>
                  {tbl.headers.map((h, ci) => (
                    <th
                      key={ci}
                      style={{
                        textAlign: "left",
                        padding: "4px 7px",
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
              {tbl.rows.slice(0, 6).map((r, ri) => (
                <tr key={ri}>
                  {r.cells.map((c, ci) => (
                    <td
                      key={ci}
                      className="sd-mono"
                      style={{
                        padding: "4px 7px",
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
      ))}

      {/* Embedded Chart data series */}
      {slide.charts.map((ch) => (
        <div
          key={ch.id}
          style={{
            border: "1px solid var(--sd-hairline)",
            borderRadius: "5px",
            padding: "6px 8px",
            background: "var(--sd-paper)",
            fontSize: "11px",
          }}
        >
          <div
            className="sd-mono"
            style={{ display: "flex", alignItems: "center", gap: "5px", color: "var(--sd-quiet)", marginBottom: "4px" }}
          >
            <BarChart3 size={11} />
            Embedded Chart: <strong style={{ color: "var(--sd-ink)" }}>{ch.title || ch.id}</strong>
          </div>
          <div className="sd-mono" style={{ display: "flex", flexWrap: "wrap", gap: "6px", fontSize: "10.5px" }}>
            {ch.table.rows.map((r, ri) => (
              <span
                key={ri}
                style={{
                  padding: "2px 6px",
                  borderRadius: "4px",
                  background: "var(--sd-surface)",
                  border: "1px solid var(--sd-hairline)",
                }}
              >
                {r.cells.map((c) => c.text).join(" · ")}
              </span>
            ))}
          </div>
        </div>
      ))}

      {slide.notes && (
        <div
          style={{
            display: "flex",
            alignItems: "flex-start",
            gap: "6px",
            fontSize: "11.5px",
            padding: "6px 8px",
            borderRadius: "5px",
            background: "var(--sd-paper-mute)",
            color: "var(--sd-ink-soft)",
            lineHeight: 1.4,
          }}
        >
          <StickyNote size={12} style={{ marginTop: "2px", flexShrink: 0, color: "var(--sd-quiet)" }} />
          <span>
            <strong style={{ color: "var(--sd-ink)" }}>Speaker notes:</strong> {slide.notes.slice(0, 220)}
          </span>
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
  const rowRefs = useRef<Map<string, HTMLDivElement>>(new Map());

  // Astra #10: Build slide alignment rows from core's matched slide pairs (report.syncAnchors)
  // plus unmatched inserted/deleted slides, so a middle slide insertion never shifts downstream pairs!
  const alignedRows = useMemo(() => {
    const byNumA = new Map(deckA.slides.map((s) => [s.slideNumber, s]));
    const byNumB = new Map(deckB.slides.map((s) => [s.slideNumber, s]));
    const anchors = report.syncAnchors
      .filter((a) => byNumA.has(a.pageA) && byNumB.has(a.pageB))
      .sort((x, y) => x.pageB - y.pageB || x.pageA - y.pageA);

    if (anchors.length === 0) {
      const n = Math.max(deckA.slides.length, deckB.slides.length);
      return Array.from({ length: n }, (_, i) => ({
        key: `idx-${i}`,
        slideA: deckA.slides[i],
        slideB: deckB.slides[i],
      }));
    }

    const rows: Array<{ key: string; slideA?: SlideModel; slideB?: SlideModel }> = [];
    const usedA = new Set<number>();
    const usedB = new Set<number>();
    let curA = 1;
    let curB = 1;

    for (const anc of anchors) {
      if (usedA.has(anc.pageA) || usedB.has(anc.pageB)) continue;
      while (curA < anc.pageA) {
        if (!usedA.has(curA) && byNumA.has(curA)) {
          rows.push({ key: `del-${curA}`, slideA: byNumA.get(curA) });
          usedA.add(curA);
        }
        curA++;
      }
      while (curB < anc.pageB) {
        if (!usedB.has(curB) && byNumB.has(curB)) {
          rows.push({ key: `ins-${curB}`, slideB: byNumB.get(curB) });
          usedB.add(curB);
        }
        curB++;
      }
      rows.push({
        key: `pair-${anc.pageA}-${anc.pageB}`,
        slideA: byNumA.get(anc.pageA),
        slideB: byNumB.get(anc.pageB),
      });
      usedA.add(anc.pageA);
      usedB.add(anc.pageB);
      curA = Math.max(curA, anc.pageA + 1);
      curB = Math.max(curB, anc.pageB + 1);
    }

    for (const sA of deckA.slides) {
      if (!usedA.has(sA.slideNumber)) rows.push({ key: `del-tail-${sA.slideNumber}`, slideA: sA });
    }
    for (const sB of deckB.slides) {
      if (!usedB.has(sB.slideNumber)) rows.push({ key: `ins-tail-${sB.slideNumber}`, slideB: sB });
    }
    return rows;
  }, [deckA.slides, deckB.slides, report.syncAnchors]);

  // Smoothly scroll the relevant aligned slide row into view when a finding is clicked in FindingsSidebar.
  useEffect(() => {
    if (!selectedFindingId) return;
    const f = report.findings.find((item) => item.id === selectedFindingId);
    if (!f) return;
    const targetB = f.boxesB[0]?.page;
    const targetA = f.boxesA[0]?.page;
    const row = alignedRows.find(
      (r) =>
        (targetB !== undefined && r.slideB?.slideNumber === targetB) ||
        (targetA !== undefined && r.slideA?.slideNumber === targetA),
    );
    if (row) {
      rowRefs.current.get(row.key)?.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }, [selectedFindingId, report.findings, alignedRows]);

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
    <div className="sd-pane" style={{ borderRight: "none" }}>
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          justifyContent: "space-between",
          alignItems: "center",
          gap: "10px",
          padding: "8px 16px",
          borderBottom: "1px solid var(--sd-hairline)",
          background: "var(--sd-surface)",
          minHeight: "42px",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
          <span className="sd-badge sd-badge-neutral">PPTX OOXML</span>
          <span className="sd-mono" style={{ fontSize: "12px", color: "var(--sd-ink)", fontWeight: 500 }}>
            {fileNameA} ({deckA.slides.length} slides) → {fileNameB} ({deckB.slides.length} slides)
          </span>
        </div>
        {report.summary.duplicateBuildUpSlides > 0 && (
          <button
            type="button"
            onClick={handleDownloadDedup}
            className="sd-btn sd-btn-active"
            style={{ fontSize: "11.5px", padding: "4px 11px" }}
          >
            <Download size={12} />
            Download Deduplicated .pptx ({report.summary.duplicateBuildUpSlides} build-up chain
            {report.summary.duplicateBuildUpSlides === 1 ? "" : "s"})
          </button>
        )}
      </div>

      <div
        className="sd-dot-grid"
        style={{
          padding: "18px 20px 40px",
          overflowY: "auto",
          flex: 1,
          display: "flex",
          flexDirection: "column",
          gap: "16px",
        }}
      >
        {alignedRows.map((row) => {
          const sA = row.slideA;
          const sB = row.slideB;
          return (
            <div
              key={row.key}
              ref={(node) => {
                if (node) rowRefs.current.set(row.key, node);
                else rowRefs.current.delete(row.key);
              }}
              style={{
                display: "grid",
                gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr)",
                gap: "14px",
                width: "100%",
                maxWidth: "1480px",
                margin: "0 auto",
              }}
            >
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
                  <div
                    className="sd-mono"
                    style={{
                      padding: "24px 16px",
                      fontSize: "11.5px",
                      color: "var(--sd-quiet)",
                      border: "1px dashed var(--sd-hairline-strong)",
                      borderRadius: "8px",
                      background: "var(--sd-paper)",
                    }}
                  >
                    Slide {sB?.slideNumber ?? "?"} added in v2 (absent from v1)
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
                  <div
                    className="sd-mono"
                    style={{
                      padding: "24px 16px",
                      fontSize: "11.5px",
                      color: "var(--sd-del)",
                      border: "1px dashed var(--sd-del-border)",
                      borderRadius: "8px",
                      background: "var(--sd-del-bg)",
                    }}
                  >
                    Slide {sA?.slideNumber ?? "?"} removed in v2
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
