import { useMemo, useState } from "react";
import { AlertTriangle, ArrowRight, CheckCircle2, ScanText, ShieldAlert } from "lucide-react";
import type { PdfRedlineReport, RedlineFinding } from "@algosoup/soupdiff";

type FilterKind = "ALL" | "HIGH" | "TABLES" | "MOVED";
type SortOrder = "DOCUMENT" | "RISK";

const SEVERITY_WEIGHT: Record<RedlineFinding["severity"], number> = {
  HIGH: 0,
  MEDIUM: 1,
  LOW: 2,
};

interface FindingsSidebarProps {
  report: PdfRedlineReport | null;
  isRunning: boolean;
  stageLabel: string;
  progress: number;
  selectedFindingId: string | null;
  hoveredFindingId: string | null;
  onSelectFinding: (finding: RedlineFinding) => void;
  onHoverFinding: (findingId: string | null) => void;
  onRunLocalOcr?: () => void;
  ocrError?: string | null;
  footerSlot?: React.ReactNode;
}

function categoryBadgeClass(f: RedlineFinding): string {
  if (f.severity === "HIGH") return "sd-badge sd-badge-high";
  if (f.category === "CLAUSE_MOVED") return "sd-badge sd-badge-move";
  if (f.boxesA.length === 0) return "sd-badge sd-badge-add";
  if (f.boxesB.length === 0) return "sd-badge sd-badge-del";
  return "sd-badge sd-badge-neutral";
}

function categoryLabel(f: RedlineFinding): string {
  switch (f.category) {
    case "NUMERIC_EDIT":
      return "HIGH · NUMERIC";
    case "MODAL_NEGATION":
      return "HIGH · MODAL";
    case "CLAUSE_MOVED":
      return "MOVED CLAUSE";
    case "CLAUSE_RENUMBERED":
      return "LOW · RENUMBERED";
    case "TABLE_ROW":
      return f.boxesA.length === 0 ? "TABLE · +ROW" : "TABLE · -ROW";
    case "TABLE_CELL":
      return "TABLE CELL";
    case "VISUAL_REGION":
      return f.severity === "HIGH" ? "HIGH · VISUAL SSIM" : "VISUAL SSIM";
    default:
      return f.boxesA.length === 0 ? "INSERTED" : f.boxesB.length === 0 ? "REMOVED" : "TEXT EDIT";
  }
}

function pageJumpTag(f: RedlineFinding): string {
  const pA = f.boxesA[0]?.page;
  const pB = f.boxesB[0]?.page;
  if (pA && pB && pA !== pB) return `p.${pA} ↔ p.${pB} (shifted)`;
  if (pA && pB) return `p.${pA}`;
  if (pB) return `+ p.${pB}`;
  if (pA) return `- p.${pA}`;
  return "";
}

export function FindingsSidebar({
  report,
  isRunning,
  stageLabel,
  progress,
  selectedFindingId,
  hoveredFindingId,
  onSelectFinding,
  onHoverFinding,
  onRunLocalOcr,
  ocrError,
  footerSlot,
}: FindingsSidebarProps) {
  const [filter, setFilter] = useState<FilterKind>("ALL");
  const [sortOrder, setSortOrder] = useState<SortOrder>("DOCUMENT");

  const findings =
    report && (report.status === "OK" || report.status === "PARTIAL") ? report.findings : [];

  const counts = useMemo(
    () => ({
      all: findings.length,
      high: findings.filter((f) => f.severity === "HIGH").length,
      tables: findings.filter(
        (f) =>
          f.category === "TABLE_ROW" ||
          f.category === "TABLE_CELL" ||
          /SCHEDULE|TABLE|MATRIX/i.test(f.contextLabel ?? ""),
      ).length,
      moved: findings.filter((f) => f.category === "CLAUSE_MOVED").length,
    }),
    [findings],
  );

  const visible = useMemo(() => {
    const filtered =
      filter === "HIGH"
        ? findings.filter((f) => f.severity === "HIGH")
        : filter === "TABLES"
          ? findings.filter(
              (f) =>
                f.category === "TABLE_ROW" ||
                f.category === "TABLE_CELL" ||
                /SCHEDULE|TABLE|MATRIX/i.test(f.contextLabel ?? ""),
            )
          : filter === "MOVED"
            ? findings.filter((f) => f.category === "CLAUSE_MOVED")
            : findings;

    if (sortOrder === "RISK") {
      return [...filtered].sort((a, b) => SEVERITY_WEIGHT[a.severity] - SEVERITY_WEIGHT[b.severity]);
    }
    return filtered;
  }, [findings, filter, sortOrder]);

  return (
    <aside
      className="sd-pane"
      style={{
        background: "var(--sd-surface)",
        borderRight: "none",
      }}
    >
      {/* Rail Header */}
      <div
        style={{
          padding: "10px 14px",
          borderBottom: "1px solid var(--sd-hairline)",
          display: "flex",
          flexDirection: "column",
          gap: "8px",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "6px" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
            <span
              className="sd-mono"
              style={{
                fontSize: "11.5px",
                fontWeight: 600,
                letterSpacing: "0.06em",
                textTransform: "uppercase",
                color: "var(--sd-ink)",
              }}
            >
              Findings ({findings.length})
            </span>
            {report?.engine.extractor === "tesseract-ocr" && (
              <span
                className="sd-badge sd-badge-move"
                style={{ fontSize: "9.5px", padding: "1px 6px" }}
                title="Extracted 100% client-side via lazy Tesseract WASM (0 bytes uploaded)"
              >
                <ScanText size={10} />
                LOCAL OCR
              </span>
            )}
          </div>
          <div
            role="group"
            aria-label="Finding sort order"
            style={{
              display: "inline-flex",
              padding: "1px",
              borderRadius: "9999px",
              border: "1px solid var(--sd-hairline-strong)",
              background: "var(--sd-paper-mute)",
              gap: "1px",
            }}
          >
            <button
              type="button"
              onClick={() => setSortOrder("DOCUMENT")}
              className={`sd-btn ${sortOrder === "DOCUMENT" ? "sd-btn-active" : ""}`}
              style={{ border: "none", fontSize: "10.5px", padding: "2px 8px" }}
              title="Order findings top-to-bottom as they appear in the document"
            >
              Doc Order
            </button>
            <button
              type="button"
              onClick={() => setSortOrder("RISK")}
              className={`sd-btn ${sortOrder === "RISK" ? "sd-btn-active" : ""}`}
              style={{ border: "none", fontSize: "10.5px", padding: "2px 8px" }}
              title="Sort HIGH-risk numeric & modal changes to the top"
            >
              Risk
            </button>
          </div>
        </div>

        {/* Filter Pills */}
        <div style={{ display: "flex", flexWrap: "wrap", gap: "5px" }}>
          {(
            [
              ["ALL", `All ${counts.all}`],
              ["HIGH", `High ${counts.high}`],
              ["TABLES", `Tables ${counts.tables}`],
              ["MOVED", `Moved ${counts.moved}`],
            ] as const
          ).map(([key, text]) => (
            <button
              key={key}
              type="button"
              onClick={() => setFilter(key)}
              className={`sd-btn ${filter === key ? "sd-btn-active" : ""}`}
              style={{ fontSize: "11.5px", padding: "3px 9px" }}
            >
              {text}
            </button>
          ))}
        </div>
      </div>

      {/* Scrollable Findings Feed */}
      <div style={{ flex: 1, overflowY: "auto", minHeight: 0 }}>
        {isRunning ? (
          <div style={{ padding: "24px 16px" }}>
            <div
              className="sd-mono"
              style={{ fontSize: "12px", color: "var(--sd-ink)", marginBottom: "8px" }}
            >
              Running locally… {stageLabel}
            </div>
            <div
              style={{
                height: "4px",
                width: "100%",
                background: "var(--sd-paper-mute)",
                borderRadius: "999px",
                overflow: "hidden",
              }}
            >
              <div
                style={{
                  height: "100%",
                  width: `${Math.round(progress * 100)}%`,
                  background: "var(--sd-ink)",
                  transition: "width 140ms ease-out",
                }}
              />
            </div>
          </div>
        ) : report?.status === "UNREADABLE" ||
          report?.status === "CANCELLED" ||
          report?.status === "BUDGET_EXCEEDED" ? (
          <div style={{ padding: "18px 16px" }}>
            <div
              style={{
                border: "1px solid var(--sd-del-border)",
                background: "var(--sd-del-bg)",
                borderRadius: "8px",
                padding: "14px",
              }}
            >
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: "8px",
                  color: "var(--sd-del)",
                  fontWeight: 600,
                  fontSize: "13px",
                  marginBottom: "8px",
                }}
              >
                <ShieldAlert size={16} />
                Comparison Refused (Honest V2 Guard)
              </div>
              <p style={{ fontSize: "12.5px", lineHeight: 1.5, color: "var(--sd-ink)", marginBottom: "10px" }}>
                soupdiff never reports a false &ldquo;0 changes&rdquo; when text cannot be read reliably.
              </p>
              {report.readabilityIssues.map((iss, idx) => (
                <div
                  key={idx}
                  className="sd-mono"
                  style={{
                    fontSize: "11.5px",
                    padding: "8px 10px",
                    borderRadius: "6px",
                    background: "var(--sd-surface)",
                    border: "1px solid var(--sd-hairline)",
                    marginTop: "6px",
                    lineHeight: 1.45,
                  }}
                >
                  <div style={{ fontWeight: 600, color: "var(--sd-del)" }}>
                    {iss.code} · Side {iss.side}
                    {iss.pages.length > 0 ? ` · Pages ${iss.pages.join(", ")}` : ""}
                  </div>
                  <div style={{ color: "var(--sd-quiet)", marginTop: "3px" }}>{iss.message}</div>
                </div>
              ))}
              {onRunLocalOcr &&
                report.readabilityIssues.some((iss) => iss.code === "SCANNED_LOW_TEXT_LAYER") && (
                  <div
                    style={{
                      marginTop: "12px",
                      paddingTop: "12px",
                      borderTop: "1px solid var(--sd-del-border)",
                      display: "flex",
                      flexDirection: "column",
                      gap: "7px",
                    }}
                  >
                    <button
                      type="button"
                      onClick={onRunLocalOcr}
                      className="sd-btn sd-btn-active"
                      style={{
                        width: "100%",
                        justifyContent: "center",
                        padding: "8px 12px",
                        fontSize: "12px",
                        fontWeight: 600,
                      }}
                    >
                      <ScanText size={14} />
                      Run Local OCR in Browser (0 bytes uploaded)
                    </button>
                    <div className="sd-mono" style={{ fontSize: "10.5px", color: "var(--sd-quiet)", lineHeight: 1.4 }}>
                      Lazily loads Tesseract WASM on your CPU — digital PDFs pay 0 KB overhead.
                    </div>
                    {ocrError && (
                      <div className="sd-mono" style={{ fontSize: "11px", color: "var(--sd-del)", lineHeight: 1.4 }}>
                        OCR failed: {ocrError}
                      </div>
                    )}
                  </div>
                )}
            </div>
          </div>
        ) : report && visible.length === 0 ? (
          <div style={{ padding: "20px 16px", textAlign: "center", color: "var(--sd-quiet)" }}>
            {report.status === "PARTIAL" && (
              <div
                style={{
                  textAlign: "left",
                  border: "1px solid var(--sd-high-border, #d97706)",
                  background: "var(--sd-high-bg, #fef3c7)",
                  borderRadius: "8px",
                  padding: "12px",
                  marginBottom: "14px",
                }}
              >
                <div style={{ fontWeight: 600, fontSize: "12.5px", color: "var(--sd-high, #92400e)", marginBottom: "6px" }}>
                  Partial Coverage Warning
                </div>
                {report.readabilityIssues.map((iss, idx) => (
                  <div key={idx} className="sd-mono" style={{ fontSize: "11px", marginTop: "4px", color: "var(--sd-ink)" }}>
                    {iss.code} · Side {iss.side}
                    {iss.pages.length > 0 ? ` · Pages ${iss.pages.join(", ")}` : ""}: {iss.message}
                  </div>
                ))}
                {onRunLocalOcr &&
                  report.readabilityIssues.some((iss) => iss.code === "SCANNED_LOW_TEXT_LAYER") && (
                    <button
                      type="button"
                      onClick={onRunLocalOcr}
                      className="sd-btn sd-btn-active"
                      style={{ width: "100%", justifyContent: "center", marginTop: "10px", padding: "7px 10px", fontSize: "11.5px" }}
                    >
                      <ScanText size={13} />
                      Run Selective Local OCR (0 bytes uploaded)
                    </button>
                  )}
              </div>
            )}
            <CheckCircle2 size={20} style={{ margin: "0 auto 8px", color: report.status === "PARTIAL" ? "var(--sd-high, #d97706)" : "var(--sd-add)" }} />
            <div style={{ fontSize: "13px", fontWeight: 500, color: "var(--sd-ink)" }}>
              {findings.length === 0
                ? report.status === "PARTIAL"
                  ? "No differences on readable pages (partial coverage)"
                  : "No substantive differences"
                : "No findings in this filter"}
            </div>
            <div className="sd-mono" style={{ fontSize: "11.5px", marginTop: "4px" }}>
              {findings.length === 0
                ? `${report.summary.ignoredPaginationNoiseItems} pagination items cleanly ignored.`
                : "Switch back to All to inspect every change."}
            </div>
          </div>
        ) : (
          <>
            {report?.status === "PARTIAL" && (
              <div
                style={{
                  margin: "10px 12px 4px",
                  border: "1px solid var(--sd-high-border, #d97706)",
                  background: "var(--sd-high-bg, #fef3c7)",
                  borderRadius: "8px",
                  padding: "10px 12px",
                }}
              >
                <div style={{ fontWeight: 600, fontSize: "12px", color: "var(--sd-high, #92400e)" }}>
                  Partial Coverage — Uncompared Pages Detected
                </div>
                {report.readabilityIssues.map((iss, idx) => (
                  <div key={idx} className="sd-mono" style={{ fontSize: "10.5px", marginTop: "4px", color: "var(--sd-ink)" }}>
                    {iss.code} · Side {iss.side}
                    {iss.pages.length > 0 ? ` (p.${iss.pages.join(", ")})` : ""}: {iss.message}
                  </div>
                ))}
                {onRunLocalOcr &&
                  report.readabilityIssues.some((iss) => iss.code === "SCANNED_LOW_TEXT_LAYER") && (
                    <button
                      type="button"
                      onClick={onRunLocalOcr}
                      className="sd-btn sd-btn-active"
                      style={{ width: "100%", justifyContent: "center", marginTop: "8px", padding: "7px 10px", fontSize: "11.5px" }}
                    >
                      <ScanText size={13} />
                      Run Selective Local OCR (0 bytes uploaded)
                    </button>
                  )}
              </div>
            )}
            {visible.map((f) => {
            const isSelected = selectedFindingId === f.id;
            const isHovered = hoveredFindingId === f.id;
            return (
              <button
                key={f.id}
                type="button"
                className="sd-finding-card"
                data-selected={isSelected ? "true" : "false"}
                style={isHovered && !isSelected ? { background: "var(--sd-paper-mute)" } : undefined}
                onClick={() => onSelectFinding(f)}
                onMouseEnter={() => onHoverFinding(f.id)}
                onMouseLeave={() => onHoverFinding(null)}
              >
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: "6px",
                    marginBottom: "6px",
                  }}
                >
                  <span className={categoryBadgeClass(f)}>
                    {f.severity === "HIGH" && <AlertTriangle size={11} />}
                    {categoryLabel(f)}
                  </span>
                  <span className="sd-mono" style={{ fontSize: "11px", color: "var(--sd-quiet)" }}>
                    {f.id} · {pageJumpTag(f)}
                  </span>
                </div>

                <div
                  style={{
                    fontSize: "13px",
                    fontWeight: 500,
                    lineHeight: 1.4,
                    color: "var(--sd-ink)",
                    wordBreak: "break-word",
                  }}
                >
                  {f.title}
                </div>

                {f.beforeText && f.afterText && f.category !== "CLAUSE_MOVED" && (
                  <div
                    className="sd-mono"
                    style={{
                      display: "flex",
                      flexWrap: "wrap",
                      alignItems: "center",
                      gap: "5px",
                      marginTop: "6px",
                      fontSize: "11.5px",
                    }}
                  >
                    <span
                      style={{
                        color: "var(--sd-del)",
                        background: "var(--sd-del-bg)",
                        padding: "1px 5px",
                        borderRadius: "3px",
                        textDecoration: "line-through",
                      }}
                    >
                      {f.beforeText.slice(0, 44)}
                    </span>
                    <ArrowRight size={11} style={{ color: "var(--sd-quiet)", flexShrink: 0 }} />
                    <span
                      style={{
                        color: "var(--sd-add)",
                        background: "var(--sd-add-bg)",
                        padding: "1px 5px",
                        borderRadius: "3px",
                      }}
                    >
                      {f.afterText.slice(0, 44)}
                    </span>
                  </div>
                )}

                {f.renumberedItems && f.renumberedItems.length > 0 && (
                  <div
                    className="sd-mono"
                    style={{
                      display: "flex",
                      flexWrap: "wrap",
                      gap: "4px",
                      marginTop: "6px",
                      fontSize: "10.5px",
                    }}
                  >
                    {f.renumberedItems.slice(0, 6).map((item, idx) => (
                      <span
                        key={idx}
                        style={{
                          padding: "1px 5px",
                          borderRadius: "3px",
                          background: "var(--sd-paper-mute)",
                          border: "1px solid var(--sd-hairline)",
                          color: "var(--sd-quiet)",
                        }}
                      >
                        {item}
                      </span>
                    ))}
                    {f.renumberedItems.length > 6 && (
                      <span style={{ color: "var(--sd-quiet)", alignSelf: "center" }}>
                        +{f.renumberedItems.length - 6} more
                      </span>
                    )}
                  </div>
                )}

                {f.contextLabel && (
                  <div
                    className="sd-mono"
                    style={{
                      marginTop: "6px",
                      fontSize: "11px",
                      color: "var(--sd-quiet)",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {f.contextLabel}
                  </div>
                )}
              </button>
            );
          })}
          </>
        )}
      </div>

      {/* Optional subtle footer slot (e.g. quiet Algosoup Enterprise link in labs-demo) */}
      {footerSlot && (
        <div
          style={{
            padding: "10px 14px",
            borderTop: "1px solid var(--sd-hairline)",
            background: "var(--sd-paper)",
          }}
        >
          {footerSlot}
        </div>
      )}
    </aside>
  );
}
