import type { PageBox, RedlineFinding, SeamAnchor } from "@algosoup/soupdiff";

export interface PageBoxItem {
  finding: RedlineFinding;
  box: PageBox;
  isFirstOnPage: boolean;
  key: string;
}

export interface PageSeamItem {
  finding: RedlineFinding;
  anchor: SeamAnchor;
}

interface RedlineOverlayLayerProps {
  side: "A" | "B";
  pdfWidth: number;
  pdfHeight: number;
  zoom: number;
  unifiedMode: boolean;
  pageBoxes: PageBoxItem[];
  pageSeams: PageSeamItem[];
  selectedFindingId: string | null;
  hoveredFindingId: string | null;
  onSelectFinding: (findingId: string) => void;
  onHoverFinding: (findingId: string | null) => void;
}

function findingStrokeFill(
  f: RedlineFinding,
  side: "A" | "B",
  isSelected: boolean,
  isHovered: boolean,
  unifiedMode: boolean,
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

/**
 * Renders reflow-aware SVG bounding polygons, insertion/deletion seam markers, and
 * (in Unified Single-PDF Mode) zero-overlap left-gutter badges + active before->after callouts.
 */
export function RedlineOverlayLayer({
  side,
  pdfWidth,
  pdfHeight,
  zoom,
  unifiedMode,
  pageBoxes,
  pageSeams,
  selectedFindingId,
  hoveredFindingId,
  onSelectFinding,
  onHoverFinding,
}: RedlineOverlayLayerProps) {
  if (pageBoxes.length === 0 && pageSeams.length === 0) {
    return null;
  }

  const placedRailY: number[] = [];
  const firstBoxByFinding = pageBoxes.filter((b) => b.isFirstOnPage);
  const activeId = hoveredFindingId ?? selectedFindingId;
  const activeBoxItem = activeId ? firstBoxByFinding.find((b) => b.finding.id === activeId) : undefined;

  return (
    <>
      <svg
        viewBox={`0 0 ${pdfWidth} ${pdfHeight}`}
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

        {pageSeams.map(({ finding, anchor }) => {
          const isSelected = selectedFindingId === finding.id;
          const isHovered = hoveredFindingId === finding.id;
          const isInsertionSeam = side === "A";
          const color = isInsertionSeam ? "#059669" : "#dc2626";
          const labelText = isInsertionSeam ? `+ ${finding.id} inserted` : `− ${finding.id} removed`;
          const tagWidth = labelText.length * 4.7 + 10;
          const tagX = isInsertionSeam ? Math.max(anchor.x0, anchor.x1 - tagWidth) : anchor.x0;
          return (
            <g
              key={`seam-${finding.id}`}
              style={{ cursor: "pointer" }}
              onClick={() => onSelectFinding(finding.id)}
              onMouseEnter={() => onHoverFinding(finding.id)}
              onMouseLeave={() => onHoverFinding(null)}
            >
              <line x1={anchor.x0} y1={anchor.y} x2={anchor.x1} y2={anchor.y} stroke="transparent" strokeWidth={12} />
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

      {unifiedMode && (
        <div style={{ position: "absolute", inset: 0, pointerEvents: "none" }}>
          {firstBoxByFinding.map(({ finding, box }) => {
            const isActive = selectedFindingId === finding.id || hoveredFindingId === finding.id;
            const isHigh = finding.severity === "HIGH";
            const isAdded = finding.boxesA.length === 0;
            const isMoved = finding.category === "CLAUSE_MOVED";
            let yPx = Math.max(4, box.rect[1] * zoom);
            while (placedRailY.some((py) => Math.abs(py - yPx) < 16)) {
              yPx += 16;
            }
            placedRailY.push(yPx);

            const bg = isMoved ? "#4338ca" : isHigh ? "#b45309" : isAdded ? "#047857" : "#1d4ed8";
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
          })}

          {pageSeams.map(({ finding, anchor }) => {
            const isActive = selectedFindingId === finding.id || hoveredFindingId === finding.id;
            const leftPct = Math.min(18, Math.max(7, (anchor.x0 / pdfWidth) * 100));
            const topPx = Math.min(pdfHeight * zoom - 24, anchor.y * zoom + 2);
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
          })}

          {activeBoxItem && (() => {
            const { finding, box } = activeBoxItem;
            const xPct = (box.rect[0] / pdfWidth) * 100;
            const bottomPx = box.rect[3] * zoom;
            const cardHeightPx = pdfHeight * zoom;
            const placeAbove = bottomPx > cardHeightPx - 56;
            return (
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
          })()}
        </div>
      )}
    </>
  );
}
