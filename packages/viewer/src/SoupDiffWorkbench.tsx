import { useCallback, useEffect, useRef, useState } from "react";
import type { RedlineFinding } from "@algosoup/soupdiff";
import { ComparisonBar } from "./ComparisonBar.js";
import { FindingsSidebar } from "./FindingsSidebar.js";
import { PdfCanvasPane, type ViewMode } from "./PdfCanvasPane.js";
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

/**
 * Embeddable zero-upload dual-pane PDF redline workbench (`@algosoup/soupdiff-viewer`).
 * Runs 100% locally in browser and renders crisply in both Paper (light) and Ink (dark) modes.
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
  const [zoom, setZoom] = useState<number>(0.92);
  const [selectedFindingId, setSelectedFindingId] = useState<string | null>(null);
  const [hoveredFindingId, setHoveredFindingId] = useState<string | null>(null);
  const [pixelStats, setPixelStats] = useState<{ redPages: number; totalPages: number } | null>(null);

  const jumpSeqRef = useRef(0);
  const [scrollTargetA, setScrollTargetA] = useState<{ page: number; yPt: number; seq: number } | null>(null);
  const [scrollTargetB, setScrollTargetB] = useState<{ page: number; yPt: number; seq: number } | null>(null);

  // Reset selection cleanly when a new pair loads.
  useEffect(() => {
    setSelectedFindingId(null);
    setHoveredFindingId(null);
    setPixelStats(null);
    setScrollTargetA(null);
    setScrollTargetB(null);
  }, [pdfA, pdfB]);

  const jumpToFinding = useCallback((finding: RedlineFinding) => {
    setSelectedFindingId(finding.id);
    const seq = ++jumpSeqRef.current;
    const boxA = finding.boxesA[0];
    const boxB = finding.boxesB[0];
    if (boxA) {
      setScrollTargetA({ page: boxA.page, yPt: boxA.rect[1], seq });
    }
    if (boxB) {
      setScrollTargetB({ page: boxB.page, yPt: boxB.rect[1], seq });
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
        onChangeViewMode={setViewMode}
        pixelStats={pixelStats}
        zoom={zoom}
        onZoomChange={setZoom}
        onUploadFile={(side, file) => onReplaceFile?.(side, file)}
        onExportJson={handleExportJson}
      />

      <div className="sd-workbench-grid">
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
        />
        <PdfCanvasPane
          side="B"
          label="v2"
          fileName={fileNameB}
          pdfBytes={pdfB}
          counterpartBytes={pdfA}
          report={diff.report}
          viewMode={viewMode}
          zoom={zoom}
          selectedFindingId={selectedFindingId}
          hoveredFindingId={hoveredFindingId}
          onSelectFinding={handleSelectById}
          onHoverFinding={setHoveredFindingId}
          scrollTarget={scrollTargetB}
          onPixelStats={handlePixelStats}
        />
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
