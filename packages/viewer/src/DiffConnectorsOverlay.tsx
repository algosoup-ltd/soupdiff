import { useEffect, useState } from "react";
import type { PdfRedlineReport, RedlineFinding } from "@algosoup/soupdiff";

export interface PaneGeometryAccess {
  getScrollContainer: () => HTMLDivElement | null;
  getPageCard: (pageNum: number) => HTMLDivElement | null;
  getPagePdfSize: (pageNum: number) => { width: number; height: number } | null;
}

interface DiffConnectorsOverlayProps {
  stageRef: React.RefObject<HTMLDivElement | null>;
  paneA: PaneGeometryAccess;
  paneB: PaneGeometryAccess;
  report: PdfRedlineReport | null;
  visible: boolean;
  selectedFindingId: string | null;
  hoveredFindingId: string | null;
  /** Incrementing tick fired on pane scroll, zoom, resize, or PDF canvas paint. */
  redrawTick: number;
}

interface ComputedConnector {
  id: string;
  xL: number;
  yL: number;
  xR: number;
  yR: number;
  color: string;
  dashed: boolean;
  isActive: boolean;
}

function connectorColor(f: RedlineFinding): string {
  if (f.severity === "HIGH") return "#d97706";
  if (f.category === "VISUAL_REGION") return "#0284c7";
  if (f.category === "CLAUSE_MOVED") return "#4f46e5";
  if (f.category === "CLAUSE_RENUMBERED") return "#64748b";
  if (f.boxesA.length === 0) return "#059669";
  if (f.boxesB.length === 0) return "#dc2626";
  return "#64748b";
}

function projectEndpoint(
  pane: PaneGeometryAccess,
  stageRect: DOMRect,
  pageNum: number,
  pdfX: number,
  pdfY: number,
): { x: number; y: number; visible: boolean } | null {
  const scrollEl = pane.getScrollContainer();
  const cardEl = pane.getPageCard(pageNum);
  const pdfSize = pane.getPagePdfSize(pageNum);
  if (!scrollEl || !cardEl || !pdfSize || pdfSize.width <= 0 || pdfSize.height <= 0) {
    return null;
  }

  const cardRect = cardEl.getBoundingClientRect();
  const scrollRect = scrollEl.getBoundingClientRect();
  if (cardRect.width <= 0 || cardRect.height <= 0) return null;

  const scaleX = cardRect.width / pdfSize.width;
  const scaleY = cardRect.height / pdfSize.height;

  const absX = cardRect.left + pdfX * scaleX;
  const absY = cardRect.top + pdfY * scaleY;

  const visible = absY >= scrollRect.top - 12 && absY <= scrollRect.bottom + 12;

  return {
    x: absX - stageRect.left,
    y: absY - stageRect.top,
    visible,
  };
}

function findingLeftPoint(
  f: RedlineFinding,
  paneA: PaneGeometryAccess,
  stageRect: DOMRect,
): { x: number; y: number; visible: boolean } | null {
  if (f.boxesA.length > 0) {
    const page = f.boxesA[0]!.page;
    const samePage = f.boxesA.filter((b) => b.page === page);
    const x1 = Math.max(...samePage.map((b) => b.rect[2]));
    const y0 = Math.min(...samePage.map((b) => b.rect[1]));
    const y1 = Math.max(...samePage.map((b) => b.rect[3]));
    return projectEndpoint(paneA, stageRect, page, x1, (y0 + y1) / 2);
  }
  if (f.anchorA) {
    return projectEndpoint(paneA, stageRect, f.anchorA.page, f.anchorA.x1, f.anchorA.y);
  }
  return null;
}

function findingRightPoint(
  f: RedlineFinding,
  paneB: PaneGeometryAccess,
  stageRect: DOMRect,
): { x: number; y: number; visible: boolean } | null {
  if (f.boxesB.length > 0) {
    const page = f.boxesB[0]!.page;
    const samePage = f.boxesB.filter((b) => b.page === page);
    const x0 = Math.min(...samePage.map((b) => b.rect[0]));
    const y0 = Math.min(...samePage.map((b) => b.rect[1]));
    const y1 = Math.max(...samePage.map((b) => b.rect[3]));
    return projectEndpoint(paneB, stageRect, page, x0, (y0 + y1) / 2);
  }
  if (f.anchorB) {
    return projectEndpoint(paneB, stageRect, f.anchorB.page, f.anchorB.x0, f.anchorB.y);
  }
  return null;
}

/**
 * Live 60fps SVG Bezier connector layer linking every v1 <-> v2 diff (including insertion/deletion seams)
 * directly across the dual-pane stage.
 */
export function DiffConnectorsOverlay({
  stageRef,
  paneA,
  paneB,
  report,
  visible,
  selectedFindingId,
  hoveredFindingId,
  redrawTick,
}: DiffConnectorsOverlayProps) {
  const [connectors, setConnectors] = useState<ComputedConnector[]>([]);
  const [clipTop, setClipTop] = useState<number>(38);
  const [stageSize, setStageSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 });

  useEffect(() => {
    if (!visible || !report || report.status !== "OK") {
      setConnectors([]);
      return;
    }

    const rafId = window.requestAnimationFrame(() => {
      const stageEl = stageRef.current;
      if (!stageEl) return;
      const stageRect = stageEl.getBoundingClientRect();
      if (stageRect.width <= 0 || stageRect.height <= 0) return;

      const scrollElA = paneA.getScrollContainer();
      const topOffset = scrollElA
        ? Math.max(0, scrollElA.getBoundingClientRect().top - stageRect.top)
        : 38;
      setClipTop(topOffset);
      setStageSize({ w: stageRect.width, h: stageRect.height });

      const activeId = hoveredFindingId ?? selectedFindingId;
      const next: ComputedConnector[] = [];

      for (const f of report.findings) {
        const left = findingLeftPoint(f, paneA, stageRect);
        const right = findingRightPoint(f, paneB, stageRect);
        if (!left || !right) continue;
        // Skip curves completely off-screen on both sides.
        if (!left.visible && !right.visible) continue;

        const isActive = activeId === f.id;
        next.push({
          id: f.id,
          xL: left.x,
          yL: left.y,
          xR: right.x,
          yR: right.y,
          color: connectorColor(f),
          dashed: f.boxesA.length === 0 || f.boxesB.length === 0,
          isActive,
        });
      }

      // Draw active connector last so it sits crisply on top of passive hairlines.
      next.sort((a, b) => Number(a.isActive) - Number(b.isActive));
      setConnectors(next);
    });

    return () => window.cancelAnimationFrame(rafId);
  }, [stageRef, paneA, paneB, report, visible, selectedFindingId, hoveredFindingId, redrawTick]);

  if (!visible || connectors.length === 0 || stageSize.w <= 0) {
    return null;
  }

  return (
    <svg
      aria-hidden="true"
      style={{
        position: "absolute",
        inset: 0,
        width: "100%",
        height: "100%",
        pointerEvents: "none",
        zIndex: 20,
        overflow: "hidden",
      }}
    >
      <defs>
        <clipPath id="sd-connectors-clip">
          <rect x={0} y={clipTop} width={stageSize.w} height={Math.max(0, stageSize.h - clipTop)} />
        </clipPath>
      </defs>

      <g clipPath="url(#sd-connectors-clip)">
        {connectors.map((c) => {
          const dx = Math.max(48, Math.abs(c.xR - c.xL) * 0.44);
          const d = `M ${c.xL.toFixed(1)} ${c.yL.toFixed(1)} C ${(c.xL + dx).toFixed(1)} ${c.yL.toFixed(1)}, ${(c.xR - dx).toFixed(1)} ${c.yR.toFixed(1)}, ${c.xR.toFixed(1)} ${c.yR.toFixed(1)}`;
          const midX = (c.xL + c.xR) / 2;
          const midY = (c.yL + c.yR) / 2;

          return (
            <g key={c.id} opacity={c.isActive ? 0.98 : 0.44}>
              {/* Subtle paper/ink halo under active line so it stays crisp over PDF borders */}
              {c.isActive && (
                <path
                  d={d}
                  fill="none"
                  stroke="var(--sd-paper)"
                  strokeWidth={5.5}
                  strokeLinecap="round"
                  opacity={0.75}
                />
              )}
              <path
                d={d}
                fill="none"
                stroke={c.color}
                strokeWidth={c.isActive ? 2.4 : 1.4}
                strokeDasharray={c.dashed ? "5 4" : undefined}
                strokeLinecap="round"
              />
              <circle
                cx={c.xL}
                cy={c.yL}
                r={c.isActive ? 4.2 : 2.8}
                fill={c.color}
                stroke="var(--sd-surface)"
                strokeWidth={c.isActive ? 1.5 : 1}
              />
              <circle
                cx={c.xR}
                cy={c.yR}
                r={c.isActive ? 4.2 : 2.8}
                fill={c.color}
                stroke="var(--sd-surface)"
                strokeWidth={c.isActive ? 1.5 : 1}
              />
              {c.isActive && (
                <g transform={`translate(${midX.toFixed(1)}, ${midY.toFixed(1)})`}>
                  <rect
                    x={-21}
                    y={-10}
                    width={42}
                    height={20}
                    rx={10}
                    fill={c.color}
                    stroke="var(--sd-surface)"
                    strokeWidth={1.5}
                  />
                  <text
                    x={0}
                    y={3.5}
                    textAnchor="middle"
                    fill="#ffffff"
                    fontSize={9.5}
                    fontFamily="IBM Plex Mono, monospace"
                    fontWeight={700}
                  >
                    {c.id}
                  </text>
                </g>
              )}
            </g>
          );
        })}
      </g>
    </svg>
  );
}
