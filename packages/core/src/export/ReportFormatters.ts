import type {
  PdfRedlineReport,
  RedlineFinding,
  ReviewDecision,
} from "../types/index.js";

export interface ReportFormatOptions {
  fileNameA?: string;
  fileNameB?: string;
  reviewState?: Record<string, ReviewDecision>;
}

function escapeMarkdownCell(text: string | undefined): string {
  if (!text) return "—";
  return text
    .replace(/\r?\n+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\|/g, "\\|")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function escapeHtml(text: string | undefined): string {
  if (!text) return "";
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatLocationLabel(f: RedlineFinding): string {
  const pA = f.boxesA[0]?.page ?? f.anchorA?.page;
  const pB = f.boxesB[0]?.page ?? f.anchorB?.page;
  const isSlide =
    f.location === "SLIDE_SHAPE" ||
    f.location === "SLIDE_NOTES" ||
    f.location === "SLIDE_CHART" ||
    f.operation === "SLIDE_INSERT" ||
    f.operation === "SLIDE_DELETE" ||
    f.operation === "SLIDE_REORDER" ||
    f.operation === "SLIDE_DUPLICATE_BUILDUP";
  const prefix = isSlide ? "s." : "p.";
  if (pA && pB && pA !== pB) return `${prefix}${pA} → ${prefix}${pB}`;
  if (pB) return `${prefix}${pB}`;
  if (pA) return `${prefix}${pA}`;
  return "—";
}

function formatNumericDelta(f: RedlineFinding): string {
  if (!f.numericDelta || f.numericDelta.absDelta === undefined) return "";
  const { absDelta, pctDelta } = f.numericDelta;
  const sign = absDelta > 0 ? "+" : "";
  const pct =
    pctDelta !== undefined && Number.isFinite(pctDelta)
      ? ` (${pctDelta > 0 ? "+" : ""}${pctDelta.toFixed(1)}%)`
      : "";
  return `${sign}${absDelta}${pct}`;
}

/**
 * Formats a `PdfRedlineReport` as a legal/PM-ready Markdown Departures Table
 * ready to paste into Word, email, Slack, or a GitHub Pull Request comment.
 */
export function formatDeparturesMarkdown(
  report: PdfRedlineReport,
  options: ReportFormatOptions = {},
): string {
  const nameA = options.fileNameA ?? `v1.${report.formatA}`;
  const nameB = options.fileNameB ?? `v2.${report.formatB}`;
  const lines: string[] = [];

  lines.push(`# Departures Table — ${nameA} → ${nameB}`);
  lines.push("");
  lines.push(
    `**Status:** \`${report.status}\` · **Findings:** ${report.findings.length} (${report.summary.highRiskChanges} HIGH, ${report.summary.tableChanges} table, ${report.summary.movedClauses} moved, ${report.summary.renumberedClauses} renumbered) · **Engine:** soupdiff v${report.engine.version} (${report.engine.durationMs} ms, 0 bytes uploaded)`,
  );

  if (report.status !== "OK" && report.readabilityIssues.length > 0) {
    lines.push("");
    lines.push(`> **Coverage Warning (${report.status}):**`);
    for (const issue of report.readabilityIssues) {
      const pages = issue.pages.length > 0 ? ` (pages ${issue.pages.join(", ")})` : "";
      lines.push(`> - \`${issue.code}\` Side ${issue.side}${pages}: ${issue.message}`);
    }
  }

  lines.push("");

  if (report.findings.length === 0) {
    lines.push(
      report.status === "OK"
        ? "_No substantive differences detected._"
        : `_No findings emitted under status \`${report.status}\` — inspect coverage warnings above._`,
    );
    return `${lines.join("\n")}\n`;
  }

  lines.push("| # | ID | Risk | Page | Clause / Context | Original (v1) | Revised (v2) | Rule / Review |");
  lines.push("| ---: | :--- | :--- | :--- | :--- | :--- | :--- | :--- |");

  for (const f of report.findings) {
    const review = options.reviewState?.[f.id];
    const delta = formatNumericDelta(f);
    const context = f.contextLabel ? `${f.title} (${f.contextLabel})` : f.title;
    const ruleBits = [f.ruleId];
    if (delta) ruleBits.push(`Δ ${delta}`);
    if (review) {
      ruleBits.push(
        `[${review.status.toUpperCase()}${review.note ? `: ${review.note}` : ""}]`,
      );
    }

    lines.push(
      `| ${f.displayIndex} | \`${f.id}\` | **${f.severity}** | ${escapeMarkdownCell(formatLocationLabel(f))} | ${escapeMarkdownCell(context)} | ${escapeMarkdownCell(f.beforeText)} | ${escapeMarkdownCell(f.afterText)} | ${escapeMarkdownCell(ruleBits.join(" · "))} |`,
    );
  }

  return `${lines.join("\n")}\n`;
}

/**
 * Renders a completely self-contained, zero-network offline HTML redline report
 * suitable for GitHub Actions / GitLab CI artifacts, email attachments, or archival.
 * Every text field is strictly HTML-escaped; zero external fonts, images, or scripts.
 */
export function formatOfflineHtmlReport(
  report: PdfRedlineReport,
  options: ReportFormatOptions = {},
): string {
  const nameA = options.fileNameA ?? `v1.${report.formatA}`;
  const nameB = options.fileNameB ?? `v2.${report.formatB}`;
  const s = report.summary;

  const issueBanner =
    report.status !== "OK" && report.readabilityIssues.length > 0
      ? `<section class="banner banner-${report.status === "PARTIAL" ? "warn" : "err"}">
  <strong>Coverage Warning (${escapeHtml(report.status)}):</strong>
  <ul>${report.readabilityIssues
    .map(
      (iss) =>
        `<li><code>${escapeHtml(iss.code)}</code> · Side ${escapeHtml(iss.side)}${iss.pages.length ? ` (pages ${iss.pages.join(", ")})` : ""}: ${escapeHtml(iss.message)}</li>`,
    )
    .join("")}</ul>
</section>`
      : "";

  const rowsHtml = report.findings
    .map((f) => {
      const review = options.reviewState?.[f.id];
      const delta = formatNumericDelta(f);
      const sevClass = f.severity.toLowerCase();
      const reviewBadge = review
        ? `<span class="pill pill-review">${escapeHtml(review.status.toUpperCase())}${review.note ? `: ${escapeHtml(review.note)}` : ""}</span>`
        : "";
      return `<tr data-sev="${escapeHtml(f.severity)}" data-loc="${escapeHtml(f.location)}">
  <td class="num">${f.displayIndex}</td>
  <td class="mono">${escapeHtml(f.id)}</td>
  <td><span class="pill pill-${sevClass}">${escapeHtml(f.severity)}</span></td>
  <td class="mono">${escapeHtml(formatLocationLabel(f))}</td>
  <td>
    <div class="title">${escapeHtml(f.title)}</div>
    ${f.contextLabel ? `<div class="ctx">${escapeHtml(f.contextLabel)}</div>` : ""}
    ${f.ruleRationale ? `<div class="rationale">${escapeHtml(f.ruleRationale)}</div>` : ""}
    ${reviewBadge}
  </td>
  <td class="diff-before">${f.beforeText ? `<del>${escapeHtml(f.beforeText)}</del>` : "<span class='muted'>—</span>"}</td>
  <td class="diff-after">${f.afterText ? `<ins>${escapeHtml(f.afterText)}</ins>` : "<span class='muted'>—</span>"}</td>
  <td class="mono">${escapeHtml(f.ruleId)}${delta ? `<div class="delta">${escapeHtml(delta)}</div>` : ""}</td>
</tr>`;
    })
    .join("\n");

  const tableOrEmpty =
    report.findings.length === 0
      ? `<div class="empty">${
          report.status === "OK"
            ? "No substantive differences detected."
            : `No findings emitted under status ${escapeHtml(report.status)}.`
        }</div>`
      : `<div class="table-wrap">
<table id="findings-table">
  <thead>
    <tr>
      <th class="num">#</th>
      <th>ID</th>
      <th>Risk</th>
      <th>Page</th>
      <th>Clause &amp; Rationale</th>
      <th>Original (v1)</th>
      <th>Revised (v2)</th>
      <th>Rule / Delta</th>
    </tr>
  </thead>
  <tbody>
${rowsHtml}
  </tbody>
</table>
</div>`;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>soupdiff Redline Report — ${escapeHtml(nameA)} vs ${escapeHtml(nameB)}</title>
<style>
  :root {
    --paper: #f7f6f2; --surface: #ffffff; --mute: #edebe4; --ink: #0f0f0f;
    --quiet: #57534e; --line: rgba(15,15,15,0.12);
    --high: #b45309; --high-bg: rgba(217,119,6,0.13);
    --add: #047857; --add-bg: rgba(5,150,105,0.12);
    --del: #b91c1c; --del-bg: rgba(220,38,38,0.12);
    --edit: #1d4ed8; --edit-bg: rgba(37,99,235,0.12);
  }
  * { box-sizing: border-box; }
  body { margin: 0; font: 14px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif; background: var(--paper); color: var(--ink); }
  .wrap { max-width: 1380px; margin: 0 auto; padding: 28px 24px 56px; }
  header { background: var(--ink); color: var(--paper); padding: 20px 24px; border-radius: 10px; display: flex; flex-wrap: wrap; justify-content: space-between; align-items: flex-end; gap: 16px; }
  header h1 { margin: 0; font-size: 18px; letter-spacing: -0.02em; }
  header .meta { font: 12px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace; opacity: 0.78; margin-top: 4px; }
  header .trust { font: 11.5px ui-monospace, SFMono-Regular, Menlo, monospace; background: rgba(52,211,153,0.16); color: #6ee7b7; border: 1px solid rgba(52,211,153,0.4); padding: 4px 10px; border-radius: 999px; }
  .stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(145px, 1fr)); gap: 10px; margin: 16px 0; }
  .stat { background: var(--surface); border: 1px solid var(--line); border-radius: 8px; padding: 12px 14px; }
  .stat .k { font: 11px ui-monospace, SFMono-Regular, Menlo, monospace; text-transform: uppercase; color: var(--quiet); letter-spacing: 0.05em; }
  .stat .v { font: 600 22px/1.2 ui-monospace, SFMono-Regular, Menlo, monospace; margin-top: 4px; }
  .stat.high .v { color: var(--high); }
  .banner { border-radius: 8px; padding: 12px 16px; margin: 14px 0; font-size: 13px; }
  .banner-warn { background: var(--high-bg); border: 1px solid rgba(180,83,9,0.45); color: #78350f; }
  .banner-err { background: var(--del-bg); border: 1px solid rgba(185,28,28,0.45); color: #7f1d1d; }
  .banner ul { margin: 6px 0 0; padding-left: 20px; }
  .controls { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; justify-content: space-between; margin: 16px 0 12px; }
  .filters { display: flex; flex-wrap: wrap; gap: 6px; }
  .btn { font: 500 12px -apple-system, system-ui, sans-serif; padding: 5px 12px; border-radius: 999px; border: 1px solid rgba(15,15,15,0.22); background: var(--surface); color: var(--ink); cursor: pointer; }
  .btn.active { background: var(--ink); color: var(--paper); border-color: var(--ink); }
  .search { font: 12.5px ui-monospace, SFMono-Regular, Menlo, monospace; padding: 6px 12px; border-radius: 999px; border: 1px solid rgba(15,15,15,0.22); background: var(--surface); min-width: 240px; }
  .table-wrap { background: var(--surface); border: 1px solid var(--line); border-radius: 10px; overflow-x: auto; }
  table { width: 100%; border-collapse: collapse; font-size: 13px; }
  th { text-align: left; font: 600 11px ui-monospace, SFMono-Regular, Menlo, monospace; text-transform: uppercase; letter-spacing: 0.04em; color: var(--quiet); background: var(--mute); padding: 10px 12px; border-bottom: 1px solid var(--line); }
  td { padding: 10px 12px; border-bottom: 1px solid var(--line); vertical-align: top; }
  tr:last-child td { border-bottom: none; }
  .num { text-align: right; font-variant-numeric: tabular-nums; }
  .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11.5px; }
  .title { font-weight: 600; color: var(--ink); }
  .ctx, .rationale { font-size: 11.5px; color: var(--quiet); margin-top: 3px; }
  .pill { display: inline-block; padding: 2px 7px; border-radius: 4px; font: 600 10.5px ui-monospace, SFMono-Regular, Menlo, monospace; text-transform: uppercase; }
  .pill-high { color: var(--high); background: var(--high-bg); }
  .pill-medium { color: var(--edit); background: var(--edit-bg); }
  .pill-low { color: var(--quiet); background: var(--mute); }
  .pill-review { color: var(--ink); background: var(--mute); border: 1px solid var(--line); margin-top: 5px; }
  del { background: var(--del-bg); color: var(--del); padding: 1px 4px; border-radius: 3px; text-decoration: line-through; }
  ins { background: var(--add-bg); color: var(--add); padding: 1px 4px; border-radius: 3px; text-decoration: none; }
  .delta { color: var(--high); font-weight: 600; margin-top: 4px; }
  .muted { color: var(--quiet); }
  .empty { background: var(--surface); border: 1px solid var(--line); border-radius: 10px; padding: 36px; text-align: center; color: var(--quiet); }
  footer { margin-top: 20px; font: 11.5px ui-monospace, SFMono-Regular, Menlo, monospace; color: var(--quiet); display: flex; justify-content: space-between; flex-wrap: wrap; gap: 8px; }
  @media print { body { background: #fff; } .controls { display: none; } .wrap { padding: 0; } }
</style>
</head>
<body>
<div class="wrap">
  <header>
    <div>
      <h1>soupdiff Redline Report · ${escapeHtml(nameA)} → ${escapeHtml(nameB)}</h1>
      <div class="meta">Formats: ${escapeHtml(report.formatA.toUpperCase())} → ${escapeHtml(report.formatB.toUpperCase())} · Status: ${escapeHtml(report.status)} · Pages: ${s.pagesA} → ${s.pagesB} · ${report.engine.durationMs} ms · v${escapeHtml(report.engine.version)}</div>
    </div>
    <span class="trust">100% Offline HTML · 0 external requests</span>
  </header>

  <section class="stats">
    <div class="stat"><div class="k">Total Findings</div><div class="v">${report.findings.length}</div></div>
    <div class="stat high"><div class="k">High Risk</div><div class="v">${s.highRiskChanges}</div></div>
    <div class="stat"><div class="k">Table Changes</div><div class="v">${s.tableChanges}</div></div>
    <div class="stat"><div class="k">Moved / Renumbered</div><div class="v">${s.movedClauses} / ${s.renumberedClauses}</div></div>
    <div class="stat"><div class="k">Margins Suppressed</div><div class="v">${s.ignoredPaginationNoiseItems}</div></div>
  </section>

  ${issueBanner}

  <div class="controls">
    <div class="filters">
      <button type="button" class="btn active" data-filter="ALL">All (${report.findings.length})</button>
      <button type="button" class="btn" data-filter="HIGH">High (${s.highRiskChanges})</button>
      <button type="button" class="btn" data-filter="MEDIUM">Medium (${report.findings.filter((f) => f.severity === "MEDIUM").length})</button>
      <button type="button" class="btn" data-filter="LOW">Low (${report.findings.filter((f) => f.severity === "LOW").length})</button>
    </div>
    <input id="search" class="search" type="search" placeholder="Filter findings by text, clause, or ID…" />
  </div>

  ${tableOrEmpty}

  <footer>
    <span>docA sha256: ${escapeHtml(report.docAHash.slice(0, 16))}… · docB sha256: ${escapeHtml(report.docBHash.slice(0, 16))}…</span>
    <span>Generated locally by soupdiff (Apache-2.0)</span>
  </footer>
</div>
<script>
(function(){
  var active = "ALL";
  var q = "";
  var rows = Array.prototype.slice.call(document.querySelectorAll("#findings-table tbody tr"));
  function apply() {
    rows.forEach(function(tr) {
      var sev = tr.getAttribute("data-sev");
      var text = (tr.textContent || "").toLowerCase();
      var okSev = active === "ALL" || sev === active;
      var okQ = !q || text.indexOf(q) !== -1;
      tr.style.display = okSev && okQ ? "" : "none";
    });
  }
  document.querySelectorAll(".filters .btn").forEach(function(btn) {
    btn.addEventListener("click", function() {
      active = btn.getAttribute("data-filter") || "ALL";
      document.querySelectorAll(".filters .btn").forEach(function(b) { b.classList.remove("active"); });
      btn.classList.add("active");
      apply();
    });
  });
  var search = document.getElementById("search");
  if (search) {
    search.addEventListener("input", function() {
      q = (search.value || "").trim().toLowerCase();
      apply();
    });
  }
})();
</script>
</body>
</html>
`;
}
