import { useEffect, useImperativeHandle, useRef, useState } from "react";
import * as pdfjsLib from "pdfjs-dist/legacy/build/pdf.mjs";
import type { PdfRedlineReport, RedlineFinding } from "@algosoup/soupdiff";
import type { PaneGeometryAccess } from "./DiffConnectorsOverlay.js";

let workerConfigured = false;
function ensurePdfWorker(): void {
  if (workerConfigured) return;
  try {
    pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
      "pdfjs-dist/legacy/build/pdf.worker.min.mjs",
      import.meta.url,
    ).toString();
    workerConfigured = true;
  } catch {
    // Fallback to inline fake worker in non-bundler environments.
  }
}

export type ViewMode = "reflow" | "pixel";
export type LayoutMode = "side-by-side" | "unified";

interface RenderedPageMeta {
  pageNum: number;
  pdfWidth: number;
  pdfHeight: number;
}

interface PdfCanvasPaneProps {
  side: "A" | "B";
  label: string;
  fileName: string;
  pdfBytes: Uint8Array | null;
  counterpartBytes: Uint8Array | null;
  report: PdfRedlineReport | null;
  viewMode: ViewMode;
  unifiedMode?: boolean;
  zoom: number;
  selectedFindingId: string | null;
  hoveredFindingId: string | null;
  onSelectFinding: (findingId: string) => void;
  onHoverFinding: (findingId: string | null) => void;
  scrollTarget: { page: number; yPt: number; seq: number } | null;
  onPixelStats?: (redPages: number, totalPages: number) => void;
  geometryRef?: React.Ref<PaneGeometryAccess>;
  onPaneScroll?: (side: "A" | "B", scrollTop: number) => void;
  onLayoutReady?: () => void;
}

function findingStrokeFill(
  f: RedlineFinding,
  side: "A" | "B",
  isSelected: boolean,
  isHovered: boolean,
  unifiedMode = false,
): { fill: string; stroke: string; strokeWidth: number } {
  const alpha = isSelected ? 0.34 : isHovered ? 0.28 : 0.17;
  const sw = isSelected ? 2 : isHovered ? 1.5 : 1;

  if (f.severity === "HIGH") {
    return {
      fill: `rgba(217, 119, 6, ${alpha})`,
      stroke: isSelected ? "#b45309" : "rgba(180, 83, 9, 0.85)",
      strokeWidth: sw,
    };
  }
  if (f.category === "CLAUSE_MOVED") {
    return {
      fill: `rgba(79, 70, 229, ${alpha})`,
      stroke: isSelected ? "#4338ca" : "rgba(67, 56, 202, 0.8)",
      strokeWidth: sw,
    };
  }
  if (f.category === "CLAUSE_RENUMBERED") {
    return {
      fill: `rgba(100, 116, 139, ${isSelected ? 0.28 : 0.14})`,
      stroke: isSelected ? "#475569" : "rgba(100, 116, 139, 0.65)",
      strokeWidth: sw,
    };
  }
  // In Unified single-PDF mode: pure additions are emerald green, in-place edits are cobalt blue.
  if (unifiedMode) {
    if (f.boxesA.length === 0) {
      return {
        fill: `rgba(5, 150, 105, ${alpha})`,
        stroke: isSelected ? "#047857" : "rgba(4, 120, 87, 0.85)",
        strokeWidth: sw,
      };
    }
    return {
      fill: `rgba(37, 99, 235, ${alpha})`,
      stroke: isSelected ? "#1d4ed8" : "rgba(29, 78, 216, 0.85)",
      strokeWidth: sw,
    };
  }
  if (side === "A" && f.boxesB.length === 0) {
    return {
      fill: `rgba(220, 38, 38, ${alpha})`,
      stroke: isSelected ? "#b91c1c" : "rgba(185, 28, 28, 0.8)",
      strokeWidth: sw,
    };
  }
  if (side === "B" && f.boxesA.length === 0) {
    return {
      fill: `rgba(5, 150, 105, ${alpha})`,
      stroke: isSelected ? "#047857" : "rgba(4, 120, 87, 0.8)",
      strokeWidth: sw,
    };
  }
  return {
    fill: side === "A" ? `rgba(220, 38, 38, ${alpha})` : `rgba(5, 150, 105, ${alpha})`,
    stroke: side === "A" ? "rgba(185, 28, 28, 0.8)" : "rgba(4, 120, 87, 0.8)",
    strokeWidth: sw,
  };
}

export function PdfCanvasPane({
  side,
  label,
  fileName,
  pdfBytes,
  counterpartBytes,
  report,
  viewMode,
  unifiedMode = false,
  zoom,
  selectedFindingId,
  hoveredFindingId,
  onSelectFinding,
  onHoverFinding,
  scrollTarget,
  onPixelStats,
  geometryRef,
  onPaneScroll,
  onLayoutReady,
}: PdfCanvasPaneProps) {
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const pageRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const pageCardRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const canvasRefs = useRef<Map<number, HTMLCanvasElement>>(new Map());
  const pixelOverlayRefs = useRef<Map<number, HTMLCanvasElement>>(new Map());

  const [pagesMeta, setPagesMeta] = useState<RenderedPageMeta[]>([]);
  const [renderError, setRenderError] = useState<string | null>(null);
  const [activePage, setActivePage] = useState<number>(1);
  const [docReadyTick, setDocReadyTick] = useState(0);

  const pagesMetaRef = useRef<RenderedPageMeta[]>([]);
  pagesMetaRef.current = pagesMeta;

  useImperativeHandle(
    geometryRef,
    () => ({
      getScrollContainer: () => scrollContainerRef.current,
      getPageCard: (pageNum: number) => pageCardRefs.current.get(pageNum) ?? null,
      getPagePdfSize: (pageNum: number) => {
        const meta = pagesMetaRef.current.find((m) => m.pageNum === pageNum);
        return meta ? { width: meta.pdfWidth, height: meta.pdfHeight } : null;
      },
    }),
    [],
  );

  const pdfDocRef = useRef<Awaited<ReturnType<typeof pdfjsLib.getDocument>["promise"]> | null>(null);
  const otherDocRef = useRef<Awaited<ReturnType<typeof pdfjsLib.getDocument>["promise"]> | null>(null);
  const renderedWindowRef = useRef<Set<number>>(new Set());
  const pixelRedPagesRef = useRef<Set<number>>(new Set());
  const renderTasksRef = useRef<Map<number, { cancel: () => void; promise: Promise<unknown> }>>(new Map());

  // Load PDF document(s) cleanly on byte change.
  useEffect(() => {
    ensurePdfWorker();
    let cancelled = false;

    async function loadDocs() {
      setRenderError(null);
      setPagesMeta([]);
      if (pdfDocRef.current) {
        await pdfDocRef.current.destroy().catch(() => undefined);
        pdfDocRef.current = null;
      }
      if (otherDocRef.current) {
        await otherDocRef.current.destroy().catch(() => undefined);
        otherDocRef.current = null;
      }
      if (!pdfBytes) return;

      try {
        const copy = new Uint8Array(pdfBytes.byteLength);
        copy.set(pdfBytes);
        const doc = await pdfjsLib.getDocument({
          data: copy,
          useWorkerFetch: false,
          isEvalSupported: false,
          verbosity: pdfjsLib.VerbosityLevel.ERRORS,
        }).promise;
        if (cancelled) {
          await doc.destroy();
          return;
        }
        pdfDocRef.current = doc;

        if (counterpartBytes) {
          const otherCopy = new Uint8Array(counterpartBytes.byteLength);
          otherCopy.set(counterpartBytes);
          try {
            const otherDoc = await pdfjsLib.getDocument({
              data: otherCopy,
              useWorkerFetch: false,
              isEvalSupported: false,
              verbosity: pdfjsLib.VerbosityLevel.ERRORS,
            }).promise;
            if (!cancelled) otherDocRef.current = otherDoc;
            else await otherDoc.destroy();
          } catch {
            // Counterpart may be corrupt in negative tests; ignore gracefully.
          }
        }

        const metas: RenderedPageMeta[] = [];
        for (let p = 1; p <= doc.numPages; p++) {
          const page = await doc.getPage(p);
          const vp = page.getViewport({ scale: 1 });
          metas.push({ pageNum: p, pdfWidth: vp.width, pdfHeight: vp.height });
        }
        if (!cancelled) {
          renderedWindowRef.current.clear();
          pixelRedPagesRef.current.clear();
          setPagesMeta(metas);
          setActivePage(1);
          setDocReadyTick((t) => t + 1);
        }
      } catch (err) {
        if (!cancelled) {
          setRenderError(err instanceof Error ? err.message : "Could not render PDF.");
        }
      }
    }

    loadDocs();
    return () => {
      cancelled = true;
    };
  }, [pdfBytes, counterpartBytes]);

  // Reset rendered canvas cache when zoom, mode, or document changes.
  useEffect(() => {
    renderedWindowRef.current.clear();
    pixelRedPagesRef.current.clear();
  }, [zoom, viewMode, docReadyTick]);

  // Virtualised canvas painting (I2): renders ONLY visible pages +/- 2 buffer at DPR and releases
  // off-screen canvas backing stores so 15p–200p contracts stay fast and low-memory.
  useEffect(() => {
    const doc = pdfDocRef.current;
    if (!doc || pagesMeta.length === 0) return;

    let cancelled = false;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const minPage = Math.max(1, activePage - 2);
    const maxPage = Math.min(pagesMeta.length, activePage + 2);

    // Release off-screen canvas bitmaps outside the active window.
    for (const meta of pagesMeta) {
      if (meta.pageNum < minPage || meta.pageNum > maxPage) {
        if (renderedWindowRef.current.has(meta.pageNum)) {
          const c = canvasRefs.current.get(meta.pageNum);
          if (c) {
            c.width = 0;
            c.height = 0;
          }
          const o = pixelOverlayRefs.current.get(meta.pageNum);
          if (o) {
            o.width = 0;
            o.height = 0;
          }
          renderedWindowRef.current.delete(meta.pageNum);
        }
      }
    }

    async function renderWindow() {
      const otherDoc = otherDocRef.current;

      for (const meta of pagesMeta) {
        if (cancelled) return;
        if (meta.pageNum < minPage || meta.pageNum > maxPage) continue;
        if (renderedWindowRef.current.has(meta.pageNum)) continue;

        const canvas = canvasRefs.current.get(meta.pageNum);
        if (!canvas) continue;

        // Cancel and await any in-flight PDF.js render task on this canvas before starting a new one
        // (prevents "Cannot use the same canvas during multiple render() operations" on rapid zoom/layout toggles).
        const prevTask = renderTasksRef.current.get(meta.pageNum);
        if (prevTask) {
          prevTask.cancel();
          try {
            await prevTask.promise;
          } catch {
            // RenderingCancelledException is expected when superseding an older zoom/layout render.
          }
          renderTasksRef.current.delete(meta.pageNum);
        }
        if (cancelled) return;

        const page = await doc!.getPage(meta.pageNum);
        if (cancelled) return;
        const cssViewport = page.getViewport({ scale: zoom });
        const renderViewport = page.getViewport({ scale: zoom * dpr });

        canvas.width = Math.round(renderViewport.width);
        canvas.height = Math.round(renderViewport.height);
        canvas.style.width = `${Math.round(cssViewport.width)}px`;
        canvas.style.height = `${Math.round(cssViewport.height)}px`;

        const ctx = canvas.getContext("2d", { willReadFrequently: viewMode === "pixel" });
        if (!ctx) continue;

        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        const task = page.render({ canvasContext: ctx, viewport: renderViewport });
        renderTasksRef.current.set(meta.pageNum, task);
        try {
          await task.promise;
        } catch (err) {
          if (err && typeof err === "object" && (err as { name?: string }).name === "RenderingCancelledException") {
            return;
          }
          throw err;
        } finally {
          if (renderTasksRef.current.get(meta.pageNum) === task) {
            renderTasksRef.current.delete(meta.pageNum);
          }
        }
        if (cancelled) return;
        renderedWindowRef.current.add(meta.pageNum);

        // Real Naive Pixel Diff mode (proves how pixel XOR breaks on reflowed pages).
        const overlay = pixelOverlayRefs.current.get(meta.pageNum);
        if (overlay) {
          overlay.width = canvas.width;
          overlay.height = canvas.height;
          overlay.style.width = `${Math.round(cssViewport.width)}px`;
          overlay.style.height = `${Math.round(cssViewport.height)}px`;
          const oCtx = overlay.getContext("2d");
          if (oCtx) {
            oCtx.clearRect(0, 0, overlay.width, overlay.height);
            if (viewMode === "pixel" && otherDoc) {
              if (meta.pageNum > otherDoc.numPages) {
                oCtx.fillStyle = "rgba(220, 38, 38, 0.34)";
                oCtx.fillRect(0, 0, overlay.width, overlay.height);
                pixelRedPagesRef.current.add(meta.pageNum);
              } else {
                const otherPage = await otherDoc.getPage(meta.pageNum);
                const off = document.createElement("canvas");
                off.width = canvas.width;
                off.height = canvas.height;
                const offCtx = off.getContext("2d", { willReadFrequently: true });
                if (offCtx) {
                  offCtx.fillStyle = "#ffffff";
                  offCtx.fillRect(0, 0, off.width, off.height);
                  await otherPage.render({ canvasContext: offCtx, viewport: renderViewport }).promise;

                  const imgA = ctx.getImageData(0, 0, canvas.width, canvas.height);
                  const imgB = offCtx.getImageData(0, 0, off.width, off.height);
                  const out = oCtx.createImageData(canvas.width, canvas.height);
                  const dA = imgA.data;
                  const dB = imgB.data;
                  const dO = out.data;

                  let diffPixels = 0;
                  for (let i = 0; i < dA.length; i += 4) {
                    const delta =
                      Math.abs(dA[i]! - dB[i]!) +
                      Math.abs(dA[i + 1]! - dB[i + 1]!) +
                      Math.abs(dA[i + 2]! - dB[i + 2]!);
                    if (delta > 36) {
                      dO[i] = 220;
                      dO[i + 1] = 38;
                      dO[i + 2] = 38;
                      dO[i + 3] = 175;
                      diffPixels++;
                    }
                  }
                  oCtx.putImageData(out, 0, 0);
                  if (diffPixels > 120) pixelRedPagesRef.current.add(meta.pageNum);
                }
              }
            }
          }
        }
      }

      if (!cancelled) {
        if (viewMode === "pixel" && onPixelStats) {
          onPixelStats(pixelRedPagesRef.current.size, pagesMeta.length);
        }
        onLayoutReady?.();
      }
    }

    renderWindow();
    return () => {
      cancelled = true;
      for (const task of renderTasksRef.current.values()) {
        task.cancel();
      }
    };
  }, [pagesMeta, activePage, zoom, viewMode, docReadyTick, onPixelStats, onLayoutReady]);

  // Smooth jump-sync when a finding is clicked (aligns shifted pages directly beside each other!).
  useEffect(() => {
    if (!scrollTarget || !scrollContainerRef.current) return;
    const el = pageRefs.current.get(scrollTarget.page);
    if (!el) return;
    const container = scrollContainerRef.current;
    const relPageTop =
      el.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop;
    const targetTop = Math.max(
      0,
      relPageTop + scrollTarget.yPt * zoom - container.clientHeight * 0.32,
    );
    container.scrollTo({ top: targetTop, behavior: "smooth" });
    setActivePage(scrollTarget.page);
  }, [scrollTarget, zoom]);

  const handleScroll = () => {
    const container = scrollContainerRef.current;
    if (!container) return;
    onPaneScroll?.(side, container.scrollTop);
    const cRect = container.getBoundingClientRect();
    const probeY = cRect.top + container.clientHeight * 0.35;
    for (const meta of pagesMeta) {
      const el = pageRefs.current.get(meta.pageNum);
      if (!el) continue;
      const r = el.getBoundingClientRect();
      if (probeY >= r.top && probeY <= r.bottom + 20) {
        setActivePage(meta.pageNum);
        break;
      }
    }
  };

  const findings = report?.status === "OK" ? report.findings : [];

  return (
    <div className="sd-pane">
      {/* Crisp pane header bar */}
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
        <div style={{ display: "flex", alignItems: "center", gap: "8px", minWidth: 0, flexWrap: "wrap" }}>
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
          {unifiedMode && viewMode === "reflow" && (
            <span
              className="sd-mono"
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: "8px",
                fontSize: "10.5px",
                color: "var(--sd-quiet)",
                marginLeft: "4px",
              }}
            >
              <span style={{ color: "var(--sd-add)", fontWeight: 600 }}>● Added</span>
              <span style={{ color: "var(--sd-edit)", fontWeight: 600 }}>● Edited</span>
              <span style={{ color: "var(--sd-high)", fontWeight: 600 }}>● HIGH</span>
              <span style={{ color: "var(--sd-del)", fontWeight: 600 }}>● Removed</span>
              <span style={{ color: "var(--sd-move)", fontWeight: 600 }}>● Moved</span>
            </span>
          )}
        </div>
        <span className="sd-mono" style={{ fontSize: "11.5px", color: "var(--sd-quiet)", flexShrink: 0 }}>
          {pagesMeta.length > 0 ? `Page ${activePage} / ${pagesMeta.length}` : "—"}
        </span>
      </div>

      {/* Dot-grid document stage */}
      <div
        ref={scrollContainerRef}
        onScroll={handleScroll}
        className="sd-pane-scroll sd-dot-grid"
      >
        {renderError ? (
          <div
            style={{
              maxWidth: "420px",
              padding: "16px 18px",
              borderRadius: "8px",
              border: "1px solid var(--sd-del-border)",
              background: "var(--sd-surface)",
              color: "var(--sd-ink)",
              fontSize: "13px",
              lineHeight: 1.5,
            }}
          >
            <div className="sd-mono" style={{ color: "var(--sd-del)", fontWeight: 600, marginBottom: "6px" }}>
              UNREADABLE PDF ({label})
            </div>
            <div>{renderError}</div>
          </div>
        ) : pagesMeta.length === 0 ? (
          <div className="sd-mono" style={{ padding: "48px 16px", fontSize: "12.5px", color: "var(--sd-quiet)" }}>
            Loading PDF pages locally…
          </div>
        ) : (
          pagesMeta.map((meta) => {
            const pageBoxes = findings.flatMap((f) => {
              const list = side === "A" ? f.boxesA : f.boxesB;
              return list
                .filter((b) => b.page === meta.pageNum)
                .map((b, bi) => ({ finding: f, box: b, isFirstOnPage: bi === 0, key: `${f.id}-${bi}` }));
            });

            const pageSeams = findings
              .map((f) => {
                const anchor = side === "A" ? f.anchorA : f.anchorB;
                if (!anchor || anchor.page !== meta.pageNum) return null;
                return { finding: f, anchor };
              })
              .filter((x): x is { finding: RedlineFinding; anchor: NonNullable<RedlineFinding["anchorA"]> } => x !== null);

            return (
              <div
                key={meta.pageNum}
                ref={(node) => {
                  if (node) pageRefs.current.set(meta.pageNum, node);
                  else pageRefs.current.delete(meta.pageNum);
                }}
                style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: "6px" }}
              >
                <div
                  className="sd-page-card"
                  style={{
                    width: `${Math.round(meta.pdfWidth * zoom)}px`,
                    height: `${Math.round(meta.pdfHeight * zoom)}px`,
                  }}
                  ref={(node) => {
                    if (node) pageCardRefs.current.set(meta.pageNum, node);
                    else pageCardRefs.current.delete(meta.pageNum);
                  }}
                >
                  <canvas
                    ref={(node) => {
                      if (node) canvasRefs.current.set(meta.pageNum, node);
                      else canvasRefs.current.delete(meta.pageNum);
                    }}
                    style={{ display: "block" }}
                  />

                  {/* Pixel-XOR mode overlay canvas */}
                  <canvas
                    ref={(node) => {
                      if (node) pixelOverlayRefs.current.set(meta.pageNum, node);
                      else pixelOverlayRefs.current.delete(meta.pageNum);
                    }}
                    style={{
                      position: "absolute",
                      inset: 0,
                      pointerEvents: "none",
                      display: viewMode === "pixel" ? "block" : "none",
                    }}
                  />

                  {/* Reflow-aware crisp SVG bounding polygons + insertion/deletion seam markers */}
                  {viewMode === "reflow" && (pageBoxes.length > 0 || pageSeams.length > 0) && (
                    <svg
                      viewBox={`0 0 ${meta.pdfWidth} ${meta.pdfHeight}`}
                      style={{
                        position: "absolute",
                        inset: 0,
                        width: "100%",
                        height: "100%",
                        overflow: "visible",
                      }}
                    >
                      {pageBoxes.map(({ finding, box, isFirstOnPage, key }) => {
                        const isSelected = selectedFindingId === finding.id;
                        const isHovered = hoveredFindingId === finding.id;
                        const style = findingStrokeFill(finding, side, isSelected, isHovered, unifiedMode);
                        const [x0, y0, x1, y1] = box.rect;
                        const w = Math.max(4, x1 - x0);
                        const h = Math.max(8, y1 - y0);
                        return (
                          <g
                            key={key}
                            style={{ cursor: "pointer" }}
                            onClick={() => onSelectFinding(finding.id)}
                            onMouseEnter={() => onHoverFinding(finding.id)}
                            onMouseLeave={() => onHoverFinding(null)}
                          >
                            <rect
                              x={x0}
                              y={y0}
                              width={w}
                              height={h}
                              rx={2}
                              fill={style.fill}
                              stroke={style.stroke}
                              strokeWidth={style.strokeWidth}
                            />
                            {unifiedMode && finding.boxesA.length === 0 && (
                              <rect x={Math.max(0, x0 - 2.5)} y={y0} width={2.2} height={h} rx={1} fill="#059669" />
                            )}
                            {!unifiedMode && isSelected && isFirstOnPage && (
                              <g transform={`translate(${Math.max(2, x0)}, ${Math.max(12, y0 - 3)})`}>
                                <rect x={-1} y={-11} width={34} height={12} rx={2} fill="#0f0f0f" />
                                <text
                                  x={3}
                                  y={-2.5}
                                  fill="#f7f6f2"
                                  fontSize={7.5}
                                  fontFamily="IBM Plex Mono, monospace"
                                  fontWeight={600}
                                >
                                  {finding.id}
                                </text>
                              </g>
                            )}
                          </g>
                        );
                      })}

                      {/* Counterpart seam markers showing exact point where insertions/deletions belong */}
                      {pageSeams.map(({ finding, anchor }) => {
                        const isSelected = selectedFindingId === finding.id;
                        const isHovered = hoveredFindingId === finding.id;
                        const isInsertionSeam = side === "A";
                        const color = isInsertionSeam ? "#059669" : "#dc2626";
                        const labelText = isInsertionSeam ? `+ ${finding.id} inserted` : `− ${finding.id} removed`;
                        const tagWidth = labelText.length * 4.7 + 10;
                        const tagX = isInsertionSeam
                          ? Math.max(anchor.x0, anchor.x1 - tagWidth)
                          : anchor.x0;
                        return (
                          <g
                            key={`seam-${finding.id}`}
                            style={{ cursor: "pointer" }}
                            onClick={() => onSelectFinding(finding.id)}
                            onMouseEnter={() => onHoverFinding(finding.id)}
                            onMouseLeave={() => onHoverFinding(null)}
                          >
                            {/* Wide invisible hit target for effortless clicking */}
                            <line
                              x1={anchor.x0}
                              y1={anchor.y}
                              x2={anchor.x1}
                              y2={anchor.y}
                              stroke="transparent"
                              strokeWidth={12}
                            />
                            <line
                              x1={anchor.x0}
                              y1={anchor.y}
                              x2={anchor.x1}
                              y2={anchor.y}
                              stroke={color}
                              strokeWidth={isSelected || isHovered ? 2.2 : 1.3}
                              strokeDasharray="4 3"
                              opacity={isSelected || isHovered ? 1 : 0.78}
                            />
                            <circle
                              cx={isInsertionSeam ? anchor.x1 : anchor.x0}
                              cy={anchor.y}
                              r={isSelected || isHovered ? 3.5 : 2.5}
                              fill={color}
                            />
                            {!unifiedMode && (
                              <g transform={`translate(${tagX}, ${Math.max(12, anchor.y - 3)})`}>
                                <rect
                                  x={0}
                                  y={-10}
                                  width={tagWidth}
                                  height={11.5}
                                  rx={2.5}
                                  fill={isSelected || isHovered ? color : "#ffffff"}
                                  stroke={color}
                                  strokeWidth={0.8}
                                />
                                <text
                                  x={5}
                                  y={-2}
                                  fill={isSelected || isHovered ? "#ffffff" : color}
                                  fontSize={7.2}
                                  fontFamily="IBM Plex Mono, monospace"
                                  fontWeight={600}
                                >
                                  {labelText}
                                </text>
                              </g>
                            )}
                          </g>
                        );
                      })}
                    </svg>
                  )}

                  {/* Unified Single-PDF HTML Redline Overlay: zero-overlap left-gutter markers, deletion tear-lines & active callout */}
                  {unifiedMode && viewMode === "reflow" && (pageBoxes.length > 0 || pageSeams.length > 0) && (() => {
                    const placedRailY: number[] = [];
                    const firstBoxByFinding = pageBoxes.filter((b) => b.isFirstOnPage);

                    // Left-margin gutter markers (inside empty left page margin -> 0px text overlap!).
                    const railNodes = firstBoxByFinding.map(({ finding, box }) => {
                      const isActive = selectedFindingId === finding.id || hoveredFindingId === finding.id;
                      const isHigh = finding.severity === "HIGH";
                      const isAdded = finding.boxesA.length === 0;
                      const isMoved = finding.category === "CLAUSE_MOVED";
                      let yPx = Math.max(4, box.rect[1] * zoom);
                      while (placedRailY.some((py) => Math.abs(py - yPx) < 16)) {
                        yPx += 16;
                      }
                      placedRailY.push(yPx);

                      const bg = isMoved
                        ? "#4338ca"
                        : isHigh
                          ? "#b45309"
                          : isAdded
                            ? "#047857"
                            : "#1d4ed8";
                      const sym = isMoved ? "⇄" : isHigh ? "!" : isAdded ? "+" : "~";
                      return (
                        <button
                          key={`rail-${finding.id}`}
                          type="button"
                          onClick={() => onSelectFinding(finding.id)}
                          onMouseEnter={() => onHoverFinding(finding.id)}
                          onMouseLeave={() => onHoverFinding(null)}
                          style={{
                            position: "absolute",
                            left: "6px",
                            top: `${yPx}px`,
                            zIndex: isActive ? 22 : 12,
                            pointerEvents: "auto",
                            padding: "1px 5px",
                            borderRadius: "3px",
                            border: "none",
                            background: bg,
                            color: "#ffffff",
                            fontFamily: "var(--sd-font-mono)",
                            fontSize: "9.5px",
                            fontWeight: 600,
                            lineHeight: 1.35,
                            cursor: "pointer",
                            opacity: isActive ? 1 : 0.86,
                            boxShadow: isActive ? "0 0 0 2px #0f0f0f" : "none",
                          }}
                          title={`${finding.id}: ${finding.title}`}
                        >
                          {sym} {finding.id.replace("F-00", "").replace("F-0", "")}
                        </button>
                      );
                    });

                    // Active (selected or hovered) rich before -> after floating callout clamped cleanly inside page bounds.
                    const activeId = hoveredFindingId ?? selectedFindingId;
                    const activeBoxItem = activeId ? firstBoxByFinding.find((b) => b.finding.id === activeId) : undefined;
                    let activeCalloutNode: React.ReactNode = null;
                    if (activeBoxItem) {
                      const { finding, box } = activeBoxItem;
                      const xPct = (box.rect[0] / meta.pdfWidth) * 100;
                      const bottomPx = box.rect[3] * zoom;
                      const cardHeightPx = meta.pdfHeight * zoom;
                      const placeAbove = bottomPx > cardHeightPx - 56;
                      activeCalloutNode = (
                        <div
                          key={`callout-${finding.id}`}
                          className="sd-unified-callout"
                          onClick={() => onSelectFinding(finding.id)}
                          style={{
                            left: `${Math.min(50, Math.max(8, xPct))}%`,
                            top: placeAbove ? `${Math.max(4, box.rect[1] * zoom - 34)}px` : `${bottomPx + 6}px`,
                          }}
                        >
                          <span className="sd-badge sd-badge-neutral" style={{ padding: "1px 5px", fontSize: "9.5px" }}>
                            {finding.id}
                          </span>
                          {finding.beforeText && finding.boxesA.length > 0 && (
                            <span style={{ color: "var(--sd-del)", textDecoration: "line-through" }}>
                              {finding.beforeText.slice(0, 44)}{finding.beforeText.length > 44 ? "…" : ""}
                            </span>
                          )}
                          {finding.beforeText && finding.afterText && (
                            <span style={{ color: "var(--sd-quiet)" }}>→</span>
                          )}
                          {finding.afterText && (
                            <span
                              style={{
                                color:
                                  finding.severity === "HIGH"
                                    ? "var(--sd-high)"
                                    : finding.boxesA.length === 0
                                      ? "var(--sd-add)"
                                      : "var(--sd-edit)",
                                fontWeight: 600,
                              }}
                            >
                              {finding.afterText.slice(0, 48)}{finding.afterText.length > 48 ? "…" : ""}
                            </span>
                          )}
                        </div>
                      );
                    }

                    // Pure deletions anchored cleanly right BELOW their crimson dashed tear-line on Document B (0 overlap on row above).
                    const deletionNodes = pageSeams.map(({ finding, anchor }) => {
                      const isActive = selectedFindingId === finding.id || hoveredFindingId === finding.id;
                      const leftPct = Math.min(18, Math.max(7, (anchor.x0 / meta.pdfWidth) * 100));
                      const topPx = Math.min(meta.pdfHeight * zoom - 24, anchor.y * zoom + 2);
                      const delPreview = (finding.beforeText ?? finding.title).replace(/\s+/g, " ").trim();
                      return (
                        <button
                          key={`del-pill-${finding.id}`}
                          type="button"
                          className="sd-unified-del-pill"
                          onClick={() => onSelectFinding(finding.id)}
                          onMouseEnter={() => onHoverFinding(finding.id)}
                          onMouseLeave={() => onHoverFinding(null)}
                          style={{
                            left: `${leftPct}%`,
                            top: `${topPx}px`,
                            whiteSpace: isActive ? "normal" : "nowrap",
                            zIndex: isActive ? 26 : 16,
                            fontSize: "9.5px",
                            padding: "1px 7px",
                          }}
                          title={finding.title}
                        >
                          <strong>− {finding.id} Removed:</strong>{" "}
                          <span style={{ textDecoration: "line-through" }}>
                            {delPreview.slice(0, isActive ? 180 : 62)}
                            {delPreview.length > (isActive ? 180 : 62) ? "…" : ""}
                          </span>
                        </button>
                      );
                    });

                    return (
                      <div style={{ position: "absolute", inset: 0, pointerEvents: "none" }}>
                        {railNodes}
                        {deletionNodes}
                        {activeCalloutNode}
                      </div>
                    );
                  })()}
                </div>
                <span className="sd-mono" style={{ fontSize: "11px", color: "var(--sd-quiet)" }}>
                  {label} · Page {meta.pageNum}
                </span>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
