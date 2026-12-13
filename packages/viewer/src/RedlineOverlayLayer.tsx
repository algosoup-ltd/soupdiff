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

  // Group boxes by finding so multi-line clauses get a clean soft highlighter wash + continuous
  // left accent bar instead of jagged per-line stroked debug rectangles.
  const boxesByFinding = new Map<string, PageBoxItem[]>();
  for (const item of pageBoxes) {
    const arr = boxesByFinding.get(item.finding.id);
    if (arr) arr.push(item);
    else boxesByFinding.set(item.finding.id, [item]);
  }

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
        {Array.from(boxesByFinding.entries()).map(([findingId, items]) => {
          const finding = items[0]!.finding;
          const isSelected = selectedFindingId === findingId;
          const isHovered = hoveredFindingId === findingId;
          const style = findingStrokeFill(finding, side, isSelected, isHovered, unifiedMode);
          const isMultiLine = items.length > 1;
          const minX = Math.min(...items.map((it) => it.box.rect[0]));
          const minY = Math.min(...items.map((it) => it.box.rect[1]));
          const maxY = Math.max(...items.map((it) => it.box.rect[3]));

          return (
            <g
              key={findingId}
              style={{ cursor: "pointer" }}
              onClick={() => onSelectFinding(findingId)}
              onMouseEnter={() => onHoverFinding(findingId)}
              onMouseLeave={() => onHoverFinding(null)}
            >
              {items.map(({ box, key }) => {
                const [x0, y0, x1, y1] = box.rect;
                const w = Math.max(4, x1 - x0);
                const h = Math.max(8, y1 - y0);
                return (
                  <rect
                    key={key}
                    x={x0 - 1}
                    y={y0 - 0.5}
                    width={w + 2}
                    height={h + 1}
                    rx={isMultiLine ? 2 : 3}
                    fill={style.fill}
                    stroke={isMultiLine ? "none" : style.stroke}
                    strokeWidth={isMultiLine ? 0 : isSelected ? 1.4 : isHovered ? 1.1 : 0.75}
                  />
                );
              })}

              {(isMultiLine || (unifiedMode && finding.boxesA.length === 0)) && (
                <rect
                  x={Math.max(2, minX - 5)}
                  y={minY}
                  width={isSelected || isHovered ? 2.8 : 2}
                  height={Math.max(8, maxY - minY)}
                  rx={1.4}
                  fill={style.stroke}
                />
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
            let yPct = Math.max(0.6, (box.rect[1] / pdfHeight) * 100);
            while (placedRailY.some((py) => Math.abs(py - yPct) < 2.6)) {
              yPct += 2.6;
            }
            placedRailY.push(yPct);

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
                  top: `${Math.min(96, yPct)}%`,
                  zIndex: isActive ? 22 : 12,
                  pointerEvents: "auto",
                  width: "18px",
                  height: "18px",
                  padding: 0,
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  borderRadius: "9999px",
                  border: isActive ? "2px solid #0f0f0f" : "1.5px solid #ffffff",
                  background: bg,
                  color: "#ffffff",
                  fontFamily: "var(--sd-font-mono)",
                  fontSize: "10px",
                  fontWeight: 600,
                  lineHeight: 1,
                  cursor: "pointer",
                  opacity: isActive ? 1 : 0.9,
                  boxShadow: isActive
                    ? "0 2px 8px rgba(15,15,15,0.28)"
                    : "0 1px 3px rgba(15,15,15,0.18)",
                  transition: "transform 140ms ease, box-shadow 140ms ease",
                  transform: isActive ? "scale(1.12)" : "scale(1)",
                }}
                title={finding.title}
                aria-label={finding.title}
              >
                {sym}
              </button>
            );
          })}

          {pageSeams.map(({ finding, anchor }) => {
            const isActive = selectedFindingId === finding.id || hoveredFindingId === finding.id;
            const leftPct = Math.min(18, Math.max(6, (anchor.x0 / pdfWidth) * 100));
            const topPct = Math.min(95, Math.max(1, (anchor.y / pdfHeight) * 100));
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
                  top: `calc(${topPct}% + 2px)`,
                  whiteSpace: isActive ? "normal" : "nowrap",
                  zIndex: isActive ? 26 : 16,
                  fontSize: "10px",
                  padding: "2px 8px",
                }}
                title={finding.title}
              >
                <strong>− Removed:</strong>{" "}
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
            const topPct = (box.rect[1] / pdfHeight) * 100;
            const bottomPct = (box.rect[3] / pdfHeight) * 100;
            const placeAbove = bottomPct > 84;
            const hasDiffTexts = Boolean(finding.beforeText || finding.afterText);
            return (
              <div
                key={`callout-${finding.id}`}
                className="sd-unified-callout"
                onClick={() => onSelectFinding(finding.id)}
                style={{
                  left: `${Math.min(44, Math.max(6, xPct))}%`,
                  ...(placeAbove
                    ? { bottom: `calc(${Math.max(0, 100 - topPct)}% + 8px)` }
                    : { top: `calc(${bottomPct}% + 8px)` }),
                }}
              >
                {hasDiffTexts ? (
                  <>
                    {finding.beforeText && finding.boxesA.length > 0 && (
                      <span
                        style={{
                          color: "var(--sd-del)",
                          background: "var(--sd-del-bg)",
                          padding: "1px 6px",
                          borderRadius: "4px",
                          textDecoration: "line-through",
                        }}
                      >
                        {finding.beforeText.slice(0, 44)}
                        {finding.beforeText.length > 44 ? "…" : ""}
                      </span>
                    )}
                    {finding.beforeText && finding.afterText && finding.boxesA.length > 0 && (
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
                          background:
                            finding.severity === "HIGH"
                              ? "var(--sd-high-bg)"
                              : finding.boxesA.length === 0
                                ? "var(--sd-add-bg)"
                                : "var(--sd-edit-bg)",
                          padding: "1px 6px",
                          borderRadius: "4px",
                          fontWeight: 500,
                        }}
                      >
                        {finding.boxesA.length === 0 ? "+ " : ""}
                        {finding.afterText.slice(0, 64)}
                        {finding.afterText.length > 64 ? "…" : ""}
                      </span>
                    )}
                  </>
                ) : (
                  <span style={{ color: "var(--sd-ink)", fontWeight: 500 }}>
                    {finding.title}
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
