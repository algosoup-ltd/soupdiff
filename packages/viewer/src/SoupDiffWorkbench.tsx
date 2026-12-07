import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { exportRedlinePdf, type RedlineFinding } from "@algosoup/soupdiff";
import { ComparisonBar } from "./ComparisonBar.js";
import {
  DiffConnectorsOverlay,
  type PaneGeometryAccess,
} from "./DiffConnectorsOverlay.js";
import { FindingsSidebar } from "./FindingsSidebar.js";
import { PdfCanvasPane, type LayoutMode, type ViewMode } from "./PdfCanvasPane.js";
import { useDiffWorker } from "./useDiffWorker.js";

export interface SoupDiffWorkbenchProps {
  pdfA: Uint8Array | null;
  pdfB: Uint8Array | null;
  fileNameA: string;
  fileNameB: string;
  theme?: "paper" | "ink";
  createWorker?: () => Worker;
  onReplaceFile?: (side: "A" | "B", file: File) => void;
  sidebarFooterSlot?: React.ReactNode;
}

const STAGE_LABELS: Record<string, string> = {
  extracting: "Extracting glyphs & vectors",
  filtering_margins: "Suppressing repeating margins",
  segmenting_layout: "Segmenting columns & tables",
  aligning_blocks: "Aligning reflowed clauses",
  diffing_tokens: "Escalating numeric & modal edits",
  done: "Complete",
};

function panePdfPointToScrollY(
  pane: PaneGeometryAccess,
  pageNum: number,
  yPt: number,
): number | null {
  const scrollEl = pane.getScrollContainer();
  const cardEl = pane.getPageCard(pageNum);
  const pdfSize = pane.getPagePdfSize(pageNum);
  if (!scrollEl || !cardEl || !pdfSize || pdfSize.height <= 0) return null;
  const cardRect = cardEl.getBoundingClientRect();
  const scrollRect = scrollEl.getBoundingClientRect();
  const scaleY = cardRect.height / pdfSize.height;
  const pageTopInScroll = cardRect.top - scrollRect.top + scrollEl.scrollTop;
  return pageTopInScroll + yPt * scaleY;
}

function interpolateMonotonic(
  pairs: Array<[number, number]>,
  x: number,
): number {
  if (pairs.length === 0) return x;
  if (x <= pairs[0]![0]) return pairs[0]![1];
  const last = pairs[pairs.length - 1]!;
  if (x >= last[0]) return last[1];
  for (let i = 1; i < pairs.length; i++) {
    const [x0, y0] = pairs[i - 1]!;
    const [x1, y1] = pairs[i]!;
    if (x >= x0 && x <= x1) {
      if (x1 <= x0) return y0;
      const t = (x - x0) / (x1 - x0);
      return y0 + t * (y1 - y0);
    }
  }
  return last[1];
}

/**
 * Embeddable zero-upload dual-pane PDF redline workbench (`@algosoup/soupdiff-viewer`).
 * Features live Bezier diff connectors, insertion/deletion seam markers, and reflow-aware synced scrolling.
 */
export function SoupDiffWorkbench({
  pdfA,
  pdfB,
  fileNameA,
  fileNameB,
  theme = "paper",
  createWorker,
  onReplaceFile,
  sidebarFooterSlot,
}: SoupDiffWorkbenchProps) {
  const diff = useDiffWorker(pdfA, pdfB, createWorker);

  const [viewMode, setViewMode] = useState<ViewMode>("reflow");
  const [layoutMode, setLayoutMode] = useState<LayoutMode>(() =>
    typeof window !== "undefined" && window.innerWidth < 1280 ? "unified" : "side-by-side",
  );
  const userOverrodeLayoutRef = useRef<boolean>(false);
  const [syncScroll, setSyncScroll] = useState<boolean>(true);
  const [showConnectors, setShowConnectors] = useState<boolean>(true);
  const [zoom, setZoom] = useState<number>(() =>
    typeof window !== "undefined" && window.innerWidth < 1280 ? 1.05 : 0.92,
  );
  const [selectedFindingId, setSelectedFindingId] = useState<string | null>(null);
  const [hoveredFindingId, setHoveredFindingId] = useState<string | null>(null);
  const [pixelStats, setPixelStats] = useState<{ redPages: number; totalPages: number } | null>(null);
  const [redrawTick, setRedrawTick] = useState<number>(0);
  const [isExportingPdf, setIsExportingPdf] = useState<boolean>(false);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const paneARef = useRef<PaneGeometryAccess | null>(null);
  const paneBRef = useRef<PaneGeometryAccess | null>(null);

  // Re-entrancy guard preventing scroll feedback loops between Pane A and Pane B.
  const scrollDriverRef = useRef<{ side: "A" | "B" | "jump"; until: number }>({
    side: "jump",
    until: 0,
  });

  const jumpSeqRef = useRef(0);
  const [scrollTargetA, setScrollTargetA] = useState<{ page: number; yPt: number; seq: number } | null>(null);
  const [scrollTargetB, setScrollTargetB] = useState<{ page: number; yPt: number; seq: number } | null>(null);

  const paneAAccess = useMemo<PaneGeometryAccess>(
    () => ({
      getScrollContainer: () => paneARef.current?.getScrollContainer() ?? null,
      getPageCard: (p) => paneARef.current?.getPageCard(p) ?? null,
      getPagePdfSize: (p) => paneARef.current?.getPagePdfSize(p) ?? null,
    }),
    [],
  );

  const paneBAccess = useMemo<PaneGeometryAccess>(
    () => ({
      getScrollContainer: () => paneBRef.current?.getScrollContainer() ?? null,
      getPageCard: (p) => paneBRef.current?.getPageCard(p) ?? null,
      getPagePdfSize: (p) => paneBRef.current?.getPagePdfSize(p) ?? null,
    }),
    [],
  );

  const bumpRedraw = useCallback(() => {
    setRedrawTick((t) => t + 1);
  }, []);

  // Auto-adapt layout to Unified single-PDF mode on tighter screens (< 1280px) unless user explicitly toggled.
  useEffect(() => {
    const onResize = () => {
      bumpRedraw();
      if (!userOverrodeLayoutRef.current) {
        setLayoutMode(window.innerWidth < 1280 ? "unified" : "side-by-side");
      }
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [bumpRedraw]);

  const handleChangeLayoutMode = useCallback((next: LayoutMode) => {
    userOverrodeLayoutRef.current = true;
    setLayoutMode(next);
    setZoom((z) => {
      if (next === "unified" && z < 1.0) return 1.08;
      if (next === "side-by-side" && z > 1.0) return 0.92;
      return z;
    });
  }, []);

  const handleChangeViewMode = useCallback((next: ViewMode) => {
    setViewMode(next);
    if (next === "pixel") {
      setLayoutMode("side-by-side");
    }
  }, []);

  // Reset selection cleanly when a new pair loads.
  useEffect(() => {
    setSelectedFindingId(null);
    setHoveredFindingId(null);
    setPixelStats(null);
    setScrollTargetA(null);
    setScrollTargetB(null);
    bumpRedraw();
  }, [pdfA, pdfB, bumpRedraw]);

  // Redraw connectors once diff report arrives or zoom/mode changes.
  useEffect(() => {
    bumpRedraw();
  }, [diff.report, zoom, viewMode, showConnectors, bumpRedraw]);

  // Reflow-aware continuous dual-pane scroll sync using core's matched syncAnchors.
  const handlePaneScroll = useCallback(
    (sourceSide: "A" | "B", sourceScrollTop: number) => {
      bumpRedraw();
      if (!syncScroll) return;

      const now = performance.now();
      const driver = scrollDriverRef.current;
      // Ignore synthetic scroll events triggered by the opposite pane or programmatic click-jump.
      if (driver.side !== sourceSide && now < driver.until) {
        return;
      }

      const srcPane = sourceSide === "A" ? paneAAccess : paneBAccess;
      const dstPane = sourceSide === "A" ? paneBAccess : paneAAccess;
      const srcEl = srcPane.getScrollContainer();
      const dstEl = dstPane.getScrollContainer();
      if (!srcEl || !dstEl) return;

      const srcMax = Math.max(1, srcEl.scrollHeight - srcEl.clientHeight);
      const dstMax = Math.max(1, dstEl.scrollHeight - dstEl.clientHeight);

      // Build live piecewise-linear anchor mapping from matched blocks (reflow-aware!).
      const anchors = diff.report?.syncAnchors ?? [];
      const viewportMidBias = srcEl.clientHeight * 0.28;
      const pairs: Array<[number, number]> = [[0, 0]];

      for (const a of anchors) {
        const yA = panePdfPointToScrollY(paneAAccess, a.pageA, a.yA);
        const yB = panePdfPointToScrollY(paneBAccess, a.pageB, a.yB);
        if (yA === null || yB === null) continue;
        const srcCoord = Math.max(0, Math.min(srcMax, (sourceSide === "A" ? yA : yB) - viewportMidBias));
        const dstCoord = Math.max(0, Math.min(dstMax, (sourceSide === "A" ? yB : yA) - viewportMidBias));
        const prev = pairs[pairs.length - 1]!;
        if (srcCoord > prev[0] + 4 && dstCoord >= prev[1]) {
          pairs.push([srcCoord, dstCoord]);
        }
      }
      pairs.push([srcMax, dstMax]);

      const targetDstScroll =
        pairs.length > 2
          ? interpolateMonotonic(pairs, sourceScrollTop)
          : (sourceScrollTop / srcMax) * dstMax;

      if (Math.abs(dstEl.scrollTop - targetDstScroll) > 1.5) {
        scrollDriverRef.current = { side: sourceSide, until: now + 90 };
        dstEl.scrollTop = targetDstScroll;
      }
    },
    [syncScroll, diff.report, paneAAccess, paneBAccess, bumpRedraw],
  );

  // Clicking any finding (including pure insertions/deletions!) jump-syncs BOTH panes via boxes or seam anchors.
  const jumpToFinding = useCallback((finding: RedlineFinding) => {
    setSelectedFindingId(finding.id);
    const seq = ++jumpSeqRef.current;
    // Pause passive scroll-sync briefly while smooth click-jump aligns shifted pages directly side by side.
    scrollDriverRef.current = { side: "jump", until: performance.now() + 650 };

    const boxA = finding.boxesA[0];
    const boxB = finding.boxesB[0];

    if (boxA) {
      setScrollTargetA({ page: boxA.page, yPt: boxA.rect[1], seq });
    } else if (finding.anchorA) {
      setScrollTargetA({ page: finding.anchorA.page, yPt: finding.anchorA.y, seq });
    }

    if (boxB) {
      setScrollTargetB({ page: boxB.page, yPt: boxB.rect[1], seq });
    } else if (finding.anchorB) {
      setScrollTargetB({ page: finding.anchorB.page, yPt: finding.anchorB.y, seq });
    }
  }, []);

  const handleSelectById = useCallback(
    (id: string) => {
      const f = diff.report?.findings.find((item) => item.id === id);
      if (f) jumpToFinding(f);
    },
    [diff.report, jumpToFinding],
  );

  const handleExportJson = useCallback(() => {
    if (!diff.report) return;
    const blob = new Blob([JSON.stringify(diff.report, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `soupdiff-${fileNameA.replace(/\.pdf$/i, "")}-vs-${fileNameB.replace(/\.pdf$/i, "")}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }, [diff.report, fileNameA, fileNameB]);

  const handleExportRedlinePdf = useCallback(async () => {
    if (!diff.report || diff.report.status !== "OK" || !pdfB) return;
    setIsExportingPdf(true);
    try {
      const redlineBytes = await exportRedlinePdf(pdfB, diff.report, {
        includeCoverSheet: true,
        fileNameA,
        fileNameB,
      });
      const copy = new Uint8Array(redlineBytes.byteLength);
      copy.set(redlineBytes);
      const blob = new Blob([copy.buffer], { type: "application/pdf" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `soupdiff-redline-${fileNameB.replace(/\.pdf$/i, "")}.pdf`;
      a.click();
      URL.revokeObjectURL(url);
    } finally {
      setIsExportingPdf(false);
    }
  }, [diff.report, pdfB, fileNameA, fileNameB]);

  const handlePixelStats = useCallback((redPages: number, totalPages: number) => {
    setPixelStats({ redPages, totalPages });
  }, []);

  return (
    <div
      className="sd-root"
      data-theme={theme}
      style={{
        display: "flex",
        flexDirection: "column",
        flex: 1,
        minHeight: 0,
        width: "100%",
      }}
    >
      <ComparisonBar
        report={diff.report}
        viewMode={viewMode}
        onChangeViewMode={handleChangeViewMode}
        layoutMode={layoutMode}
        onChangeLayoutMode={handleChangeLayoutMode}
        syncScroll={syncScroll}
        onToggleSyncScroll={() => setSyncScroll((s) => !s)}
        showConnectors={showConnectors}
        onToggleConnectors={() => setShowConnectors((c) => !c)}
        pixelStats={pixelStats}
        zoom={zoom}
        onZoomChange={setZoom}
        onUploadFile={(side, file) => onReplaceFile?.(side, file)}
        onExportJson={handleExportJson}
        onExportRedlinePdf={handleExportRedlinePdf}
        isExportingPdf={isExportingPdf}
      />

      <div className="sd-workbench-grid">
        {/* Shared dual-pane or unified single-PDF stage */}
        <div
          ref={stageRef}
          className="sd-dual-stage"
          data-layout={viewMode === "reflow" ? layoutMode : "side-by-side"}
        >
          {(layoutMode === "side-by-side" || viewMode === "pixel") && (
            <PdfCanvasPane
              side="A"
              label="v1"
              fileName={fileNameA}
              pdfBytes={pdfA}
              counterpartBytes={pdfB}
              report={diff.report}
              viewMode={viewMode}
              zoom={zoom}
              selectedFindingId={selectedFindingId}
              hoveredFindingId={hoveredFindingId}
              onSelectFinding={handleSelectById}
              onHoverFinding={setHoveredFindingId}
              scrollTarget={scrollTargetA}
              geometryRef={paneARef}
              onPaneScroll={handlePaneScroll}
              onLayoutReady={bumpRedraw}
            />
          )}
          <PdfCanvasPane
            side="B"
            label={layoutMode === "unified" && viewMode === "reflow" ? "UNIFIED" : "v2"}
            fileName={
              layoutMode === "unified" && viewMode === "reflow"
                ? `${fileNameB} (redlined vs ${fileNameA})`
                : fileNameB
            }
            pdfBytes={pdfB}
            counterpartBytes={pdfA}
            report={diff.report}
            viewMode={viewMode}
            unifiedMode={layoutMode === "unified" && viewMode === "reflow"}
            zoom={zoom}
            selectedFindingId={selectedFindingId}
            hoveredFindingId={hoveredFindingId}
            onSelectFinding={handleSelectById}
            onHoverFinding={setHoveredFindingId}
            scrollTarget={scrollTargetB}
            onPixelStats={handlePixelStats}
            geometryRef={paneBRef}
            onPaneScroll={handlePaneScroll}
            onLayoutReady={bumpRedraw}
          />

          <DiffConnectorsOverlay
            stageRef={stageRef}
            paneA={paneAAccess}
            paneB={paneBAccess}
            report={diff.report}
            visible={showConnectors && viewMode === "reflow" && layoutMode === "side-by-side"}
            selectedFindingId={selectedFindingId}
            hoveredFindingId={hoveredFindingId}
            redrawTick={redrawTick}
          />
        </div>

        <FindingsSidebar
          report={diff.report}
          isRunning={diff.status === "running"}
          stageLabel={STAGE_LABELS[diff.stage] ?? diff.stage}
          progress={diff.progress}
          selectedFindingId={selectedFindingId}
          hoveredFindingId={hoveredFindingId}
          onSelectFinding={jumpToFinding}
          onHoverFinding={setHoveredFindingId}
          footerSlot={sidebarFooterSlot}
        />
      </div>
    </div>
  );
}
