import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  detectDocumentFormat,
  exportRedlinePdf,
  formatDeparturesMarkdown,
  formatOfflineHtmlReport,
  type PdfRedlineReport,
  type RedlineFinding,
  type ReviewDecision,
  type ReviewSidecarFile,
} from "@algosoup/soupdiff";
import { ComparisonBar } from "./ComparisonBar.js";
import {
  DiffConnectorsOverlay,
  SidebarConnectorsOverlay,
  type PaneGeometryAccess,
  type SidebarGeometryAccess,
} from "./DiffConnectorsOverlay.js";
import { DocxStructuredPane } from "./DocxStructuredPane.js";
import { FindingsSidebar } from "./FindingsSidebar.js";
import { PdfCanvasPane, type LayoutMode, type ViewMode } from "./PdfCanvasPane.js";
import { runLocalBrowserOcr } from "./runLocalBrowserOcr.js";
import { SlideDeckDiffPane } from "./SlideDeckDiffPane.js";
import { useDiffWorker } from "./useDiffWorker.js";
import { VisualDiffPane, type VisualSubMode } from "./VisualDiffPane.js";

export interface SoupDiffWorkbenchProps {
  pdfA: Uint8Array | null;
  pdfB: Uint8Array | null;
  fileNameA: string;
  fileNameB: string;
  theme?: "paper" | "ink";
  createWorker?: () => Worker;
  /** Optional externally computed report for controlled host-app integration (#8). */
  report?: PdfRedlineReport | null;
  /** Optional portable per-finding review state keyed by deterministic v1 finding IDs (#8). */
  reviewState?: Record<string, ReviewDecision>;
  onReviewChange?: (findingId: string, decision: ReviewDecision | null) => void;
  /** Optional local base URL serving Tesseract worker/WASM/traineddata for 100% offline browser OCR. */
  ocrAssetBaseUrl?: string;
  /** Initial pane layout mode (`"unified"` single-page or `"side-by-side"` 2-Up). Defaults to responsive width detection. */
  defaultLayoutMode?: LayoutMode;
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
  report: controlledReport,
  reviewState: controlledReviewState,
  onReviewChange: controlledOnReviewChange,
  ocrAssetBaseUrl,
  defaultLayoutMode,
  onReplaceFile,
  sidebarFooterSlot,
}: SoupDiffWorkbenchProps) {
  const diff = useDiffWorker(
    controlledReport ? null : pdfA,
    controlledReport ? null : pdfB,
    createWorker,
  );
  const [ocrReport, setOcrReport] = useState<PdfRedlineReport | null>(null);
  const [ocrRunning, setOcrRunning] = useState<boolean>(false);
  const [ocrStageLabel, setOcrStageLabel] = useState<string>("");
  const [ocrProgress, setOcrProgress] = useState<number>(0);
  const [ocrError, setOcrError] = useState<string | null>(null);
  const ocrRunIdRef = useRef(0);

  const effectiveReport = controlledReport ?? ocrReport ?? diff.report;
  // Astra #18: Bind format dispatch directly to current input bytes rather than stale report state.
  const liveFormatA = useMemo(() => (pdfA ? detectDocumentFormat(pdfA) : null), [pdfA]);
  const liveFormatB = useMemo(() => (pdfB ? detectDocumentFormat(pdfB) : null), [pdfB]);
  const isPptxMode = liveFormatA === "pptx" && liveFormatB === "pptx" && Boolean(pdfA && pdfB);
  const isPdfPair = liveFormatA === "pdf" && liveFormatB === "pdf";

  const [viewMode, setViewMode] = useState<ViewMode>("reflow");
  const [visualSubMode, setVisualSubMode] = useState<VisualSubMode>("xor");
  const [changedPagesOnly, setChangedPagesOnly] = useState<boolean>(false);
  const [copiedDepartures, setCopiedDepartures] = useState<boolean>(false);
  const [localReviewState, setLocalReviewState] = useState<Record<string, ReviewDecision>>({});
  const [reviewImportError, setReviewImportError] = useState<string | null>(null);
  const effectiveReviewState = controlledReviewState ?? localReviewState;
  const [layoutMode, setLayoutMode] = useState<LayoutMode>(() => {
    if (defaultLayoutMode) return defaultLayoutMode;
    return typeof window !== "undefined" && window.innerWidth < 1280 ? "unified" : "side-by-side";
  });
  const userOverrodeLayoutRef = useRef<boolean>(Boolean(defaultLayoutMode));
  const [syncScroll, setSyncScroll] = useState<boolean>(true);
  const [showConnectors, setShowConnectors] = useState<boolean>(true);
  const [zoom, setZoom] = useState<number>(() => {
    if (defaultLayoutMode === "unified") return 1.18;
    if (defaultLayoutMode === "side-by-side") return 0.92;
    return typeof window !== "undefined" && window.innerWidth < 1280 ? 1.05 : 0.92;
  });
  const [selectedFindingId, setSelectedFindingId] = useState<string | null>(null);
  const [hoveredFindingId, setHoveredFindingId] = useState<string | null>(null);
  const [pixelStats, setPixelStats] = useState<{ redPages: number; totalPages: number } | null>(null);
  const [redrawTick, setRedrawTick] = useState<number>(0);
  const [isExportingPdf, setIsExportingPdf] = useState<boolean>(false);

  const gridRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const paneARef = useRef<PaneGeometryAccess | null>(null);
  const paneBRef = useRef<PaneGeometryAccess | null>(null);
  const sidebarRef = useRef<SidebarGeometryAccess | null>(null);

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

  const sidebarAccess = useMemo<SidebarGeometryAccess>(
    () => ({
      getScrollContainer: () => sidebarRef.current?.getScrollContainer() ?? null,
      getFindingCard: (id) => sidebarRef.current?.getFindingCard(id) ?? null,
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

  // Reset selection, local triage state, and any prior local OCR override cleanly when a new pair loads.
  useEffect(() => {
    ocrRunIdRef.current++;
    setOcrReport(null);
    setOcrRunning(false);
    setOcrStageLabel("");
    setOcrProgress(0);
    setOcrError(null);
    setLocalReviewState({});
    setReviewImportError(null);
    setSelectedFindingId(null);
    setHoveredFindingId(null);
    setPixelStats(null);
    setScrollTargetA(null);
    setScrollTargetB(null);
    bumpRedraw();
  }, [pdfA, pdfB, bumpRedraw]);

  // Redraw connectors once diff or OCR report arrives or zoom/mode changes.
  useEffect(() => {
    bumpRedraw();
  }, [effectiveReport, zoom, viewMode, showConnectors, bumpRedraw]);

  const handleRunLocalOcr = useCallback(async () => {
    if (!pdfA || !pdfB || ocrRunning) return;
    const runId = ++ocrRunIdRef.current;
    setOcrRunning(true);
    setOcrError(null);
    setOcrProgress(0.05);
    setOcrStageLabel("Starting local WASM OCR…");
    try {
      const report = await runLocalBrowserOcr(pdfA, pdfB, {
        assetBaseUrl: ocrAssetBaseUrl,
        onProgress: (label, pct) => {
          if (ocrRunIdRef.current !== runId) return;
          setOcrStageLabel(label);
          setOcrProgress(pct);
        },
      });
      if (ocrRunIdRef.current !== runId) return;
      setOcrReport(report);
      setOcrRunning(false);
    } catch (err) {
      if (ocrRunIdRef.current !== runId) return;
      setOcrRunning(false);
      setOcrError(err instanceof Error ? err.message : String(err));
    }
  }, [pdfA, pdfB, ocrRunning, ocrAssetBaseUrl]);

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
      const anchors = effectiveReport?.syncAnchors ?? [];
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
    [syncScroll, effectiveReport, paneAAccess, paneBAccess, bumpRedraw],
  );

  // Press Escape to dismiss any active finding selection / floating callout cleanly.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setSelectedFindingId(null);
        setHoveredFindingId(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // Clicking any finding (including pure insertions/deletions!) jump-syncs BOTH panes via boxes or seam anchors.
  const jumpToFinding = useCallback((finding: RedlineFinding) => {
    setSelectedFindingId((cur) => (cur === finding.id ? null : finding.id));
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
      const f = effectiveReport?.findings.find((item) => item.id === id);
      if (f) jumpToFinding(f);
    },
    [effectiveReport, jumpToFinding],
  );

  const handleReviewChange = useCallback(
    (findingId: string, decision: ReviewDecision | null) => {
      if (controlledOnReviewChange) {
        controlledOnReviewChange(findingId, decision);
        return;
      }
      setLocalReviewState((prev) => {
        const next = { ...prev };
        if (decision === null) delete next[findingId];
        else next[findingId] = decision;
        return next;
      });
    },
    [controlledOnReviewChange],
  );

  const handleExportReviewSidecar = useCallback(() => {
    if (!effectiveReport) return;
    const payload: ReviewSidecarFile = {
      schemaVersion: "1.0",
      docAHash: effectiveReport.docAHash,
      docBHash: effectiveReport.docBHash,
      reviews: effectiveReviewState,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${fileNameB.replace(/\.[^.]+$/, "")}.soupdiff-review.json`;
    a.click();
    URL.revokeObjectURL(url);
  }, [effectiveReport, effectiveReviewState, fileNameB]);

  const handleImportReviewSidecar = useCallback(
    async (file: File) => {
      setReviewImportError(null);
      if (!effectiveReport) return;
      try {
        const parsed = JSON.parse(await file.text()) as ReviewSidecarFile;
        if (
          parsed.schemaVersion !== "1.0" ||
          parsed.docAHash !== effectiveReport.docAHash ||
          parsed.docBHash !== effectiveReport.docBHash
        ) {
          setReviewImportError("Sidecar hash mismatch — belongs to a different document pair.");
          return;
        }
        // Astra #8: Match imported review IDs against active findings and report any unmatched IDs loudly.
        const validIds = new Set(effectiveReport.findings.map((f) => f.id));
        const matched: Record<string, ReviewDecision> = {};
        let unmatchedCount = 0;
        for (const [fid, dec] of Object.entries(parsed.reviews ?? {})) {
          if (validIds.has(fid)) {
            matched[fid] = dec;
          } else {
            unmatchedCount += 1;
          }
        }
        if (controlledOnReviewChange) {
          for (const [fid, dec] of Object.entries(matched)) {
            controlledOnReviewChange(fid, dec);
          }
        } else {
          setLocalReviewState(matched);
        }
        if (unmatchedCount > 0) {
          setReviewImportError(
            `Imported ${Object.keys(matched).length} decision(s); ${unmatchedCount} sidecar ID(s) did not match current findings.`,
          );
        }
      } catch (err) {
        setReviewImportError(err instanceof Error ? err.message : "Invalid review JSON file.");
      }
    },
    [effectiveReport, controlledOnReviewChange],
  );

  const handleCopyDepartures = useCallback(async () => {
    if (!effectiveReport) return;
    const md = formatDeparturesMarkdown(effectiveReport, {
      fileNameA,
      fileNameB,
      reviewState: effectiveReviewState,
    });
    // Astra #22: Report "Copied" ONLY after clipboard write succeeds; fall back to downloading .md otherwise.
    let copied = false;
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      try {
        await navigator.clipboard.writeText(md);
        copied = true;
      } catch {
        copied = false;
      }
    }
    if (copied) {
      setCopiedDepartures(true);
      window.setTimeout(() => setCopiedDepartures(false), 1800);
    } else {
      const blob = new Blob([md], { type: "text/markdown;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `soupdiff-departures-${fileNameB.replace(/\.[^.]+$/, "")}.md`;
      a.click();
      URL.revokeObjectURL(url);
    }
  }, [effectiveReport, fileNameA, fileNameB, effectiveReviewState]);

  const handleExportHtml = useCallback(() => {
    if (!effectiveReport) return;
    const html = formatOfflineHtmlReport(effectiveReport, {
      fileNameA,
      fileNameB,
      reviewState: effectiveReviewState,
    });
    const blob = new Blob([html], { type: "text/html;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `soupdiff-report-${fileNameB.replace(/\.[^.]+$/, "")}.html`;
    a.click();
    URL.revokeObjectURL(url);
  }, [effectiveReport, fileNameA, fileNameB, effectiveReviewState]);

  const handleExportJson = useCallback(() => {
    if (!effectiveReport) return;
    const blob = new Blob([JSON.stringify(effectiveReport, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `soupdiff-${fileNameA.replace(/\.[^.]+$/, "")}-vs-${fileNameB.replace(/\.[^.]+$/, "")}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }, [effectiveReport, fileNameA, fileNameB]);

  const handleExportRedlinePdf = useCallback(async () => {
    if (
      !effectiveReport ||
      (effectiveReport.status !== "OK" && effectiveReport.status !== "PARTIAL") ||
      effectiveReport.formatB !== "pdf" ||
      !pdfB
    ) {
      return;
    }
    setIsExportingPdf(true);
    try {
      const redlineBytes = await exportRedlinePdf(pdfB, effectiveReport, {
        includeCoverSheet: true,
        changedPagesOnly,
        fileNameA,
        fileNameB,
        reviewState: effectiveReviewState,
      });
      const copy = new Uint8Array(redlineBytes.byteLength);
      copy.set(redlineBytes);
      const blob = new Blob([copy.buffer], { type: "application/pdf" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `soupdiff-redline-${changedPagesOnly ? "changed-only-" : ""}${fileNameB.replace(/\.pdf$/i, "")}.pdf`;
      a.click();
      URL.revokeObjectURL(url);
    } finally {
      setIsExportingPdf(false);
    }
  }, [effectiveReport, pdfB, fileNameA, fileNameB, changedPagesOnly, effectiveReviewState]);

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
        report={effectiveReport}
        viewMode={viewMode}
        onChangeViewMode={handleChangeViewMode}
        visualSubMode={visualSubMode}
        onChangeVisualSubMode={setVisualSubMode}
        layoutMode={layoutMode}
        onChangeLayoutMode={handleChangeLayoutMode}
        isPdfPair={isPdfPair}
        syncScroll={syncScroll}
        onToggleSyncScroll={() => setSyncScroll((s) => !s)}
        showConnectors={showConnectors}
        onToggleConnectors={() => setShowConnectors((c) => !c)}
        pixelStats={pixelStats}
        zoom={zoom}
        onZoomChange={setZoom}
        onUploadFile={(side, file) => onReplaceFile?.(side, file)}
        onExportJson={handleExportJson}
        onCopyDepartures={handleCopyDepartures}
        copiedDepartures={copiedDepartures}
        onExportHtml={handleExportHtml}
        changedPagesOnly={changedPagesOnly}
        onToggleChangedPagesOnly={() => setChangedPagesOnly((v) => !v)}
        onExportRedlinePdf={handleExportRedlinePdf}
        isExportingPdf={isExportingPdf}
      />

      <div ref={gridRef} className="sd-workbench-grid">
        {/* Shared dual-pane, unified PDF, single-canvas Visual Diff, or PowerPoint slide-canvas stage */}
        <div
          ref={stageRef}
          className="sd-dual-stage"
          data-layout={
            isPptxMode
              ? "pptx"
              : isPdfPair && viewMode === "pixel" && visualSubMode !== "xor"
                ? "visual"
                : viewMode === "reflow" && isPdfPair
                  ? layoutMode
                  : "side-by-side"
          }
        >
          {isPptxMode && pdfA && pdfB && effectiveReport ? (
            <SlideDeckDiffPane
              pptxA={pdfA}
              pptxB={pdfB}
              fileNameA={fileNameA}
              fileNameB={fileNameB}
              report={effectiveReport}
              selectedFindingId={selectedFindingId}
              onSelectFinding={handleSelectById}
            />
          ) : isPdfPair && viewMode === "pixel" && visualSubMode !== "xor" ? (
            <VisualDiffPane
              pdfA={pdfA}
              pdfB={pdfB}
              fileNameA={fileNameA}
              fileNameB={fileNameB}
              subMode={visualSubMode}
              zoom={zoom}
            />
          ) : (
            <>
              {(layoutMode === "side-by-side" || viewMode === "pixel" || !isPdfPair) &&
                (liveFormatA === "docx" && pdfA ? (
                  <DocxStructuredPane
                    side="A"
                    label="v1"
                    fileName={fileNameA}
                    docxBytes={pdfA}
                    report={effectiveReport}
                    selectedFindingId={selectedFindingId}
                    onSelectFinding={handleSelectById}
                  />
                ) : (
                  <PdfCanvasPane
                    side="A"
                    label="v1"
                    fileName={fileNameA}
                    pdfBytes={pdfA}
                    counterpartBytes={liveFormatB === "pdf" ? pdfB : null}
                    report={effectiveReport}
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
                ))}
              {liveFormatB === "docx" && pdfB ? (
                <DocxStructuredPane
                  side="B"
                  label="v2"
                  fileName={fileNameB}
                  docxBytes={pdfB}
                  report={effectiveReport}
                  selectedFindingId={selectedFindingId}
                  onSelectFinding={handleSelectById}
                />
              ) : (
                <PdfCanvasPane
                  side="B"
                  label={layoutMode === "unified" && viewMode === "reflow" && liveFormatA === "pdf" ? "UNIFIED" : "v2"}
                  fileName={
                    layoutMode === "unified" && viewMode === "reflow" && liveFormatA === "pdf"
                      ? `${fileNameB} (redlined vs ${fileNameA})`
                      : fileNameB
                  }
                  pdfBytes={pdfB}
                  counterpartBytes={liveFormatA === "pdf" ? pdfA : null}
                  report={effectiveReport}
                  viewMode={viewMode}
                  unifiedMode={layoutMode === "unified" && viewMode === "reflow" && liveFormatA === "pdf"}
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
              )}

              <DiffConnectorsOverlay
                stageRef={stageRef}
                paneA={paneAAccess}
                paneB={paneBAccess}
                report={effectiveReport}
                visible={
                  showConnectors &&
                  viewMode === "reflow" &&
                  layoutMode === "side-by-side" &&
                  liveFormatA === "pdf" &&
                  liveFormatB === "pdf"
                }
                selectedFindingId={selectedFindingId}
                hoveredFindingId={hoveredFindingId}
                redrawTick={redrawTick}
              />
            </>
          )}
        </div>

        <FindingsSidebar
          report={effectiveReport}
          isRunning={diff.status === "running" || ocrRunning}
          stageLabel={ocrRunning ? ocrStageLabel : (STAGE_LABELS[diff.stage] ?? diff.stage)}
          progress={ocrRunning ? ocrProgress : diff.progress}
          selectedFindingId={selectedFindingId}
          hoveredFindingId={hoveredFindingId}
          onSelectFinding={jumpToFinding}
          onHoverFinding={setHoveredFindingId}
          reviewState={effectiveReviewState}
          onReviewChange={handleReviewChange}
          onExportReviewSidecar={handleExportReviewSidecar}
          onImportReviewSidecar={handleImportReviewSidecar}
          reviewImportError={reviewImportError}
          onRunLocalOcr={handleRunLocalOcr}
          ocrError={ocrError}
          footerSlot={sidebarFooterSlot}
          geometryRef={sidebarRef}
          onSidebarScroll={bumpRedraw}
        />

        <SidebarConnectorsOverlay
          gridRef={gridRef}
          pane={paneBAccess}
          sidebar={sidebarAccess}
          report={effectiveReport}
          visible={
            showConnectors &&
            viewMode === "reflow" &&
            liveFormatB === "pdf" &&
            (layoutMode === "unified" || liveFormatA !== "pdf")
          }
          selectedFindingId={selectedFindingId}
          hoveredFindingId={hoveredFindingId}
          redrawTick={redrawTick}
        />
      </div>
    </div>
  );
}
