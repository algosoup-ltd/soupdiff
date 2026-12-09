import type { PdfRedlineReport, RedlineFinding } from "@algosoup/soupdiff";

const RESET = "\x1b[0m";
const BOLD = "\x1b[1m";
const DIM = "\x1b[2m";
const RED = "\x1b[31m";
const AMBER = "\x1b[33m";
const CYAN = "\x1b[36m";
const GREEN = "\x1b[32m";

function severityBadge(f: RedlineFinding, color: boolean): string {
  const tag = `[${f.severity.padEnd(6)} · ${f.location}]`;
  if (!color) return tag;
  if (f.severity === "HIGH") return `${BOLD}${AMBER}${tag}${RESET}`;
  if (f.operation === "MOVE") return `${CYAN}${tag}${RESET}`;
  return `${DIM}${tag}${RESET}`;
}

function pageRangeLabel(f: RedlineFinding): string {
  const pA = [...new Set(f.boxesA.map((b) => b.page))];
  const pB = [...new Set(f.boxesB.map((b) => b.page))];
  const left = pA.length > 0 ? `p.${pA[0]}` : "—";
  const right = pB.length > 0 ? `p.${pB[0]}` : "—";
  return `${left} ↔ ${right}`;
}

export function formatTerminalReport(
  report: PdfRedlineReport,
  fileA: string,
  fileB: string,
  useColor = Boolean(process.stdout.isTTY),
): string {
  const lines: string[] = [];
  const bold = (s: string) => (useColor ? `${BOLD}${s}${RESET}` : s);
  const dim = (s: string) => (useColor ? `${DIM}${s}${RESET}` : s);

  lines.push(
    bold(`soupdiff v${report.schemaVersion}`) +
      dim(` · local engine (${report.engine.durationMs}ms · 0 bytes uploaded)`),
  );
  lines.push(dim(`  A: ${fileA} (${report.summary.pagesA}p · ${report.formatA})`));
  lines.push(dim(`  B: ${fileB} (${report.summary.pagesB}p · ${report.formatB})`));
  lines.push("");

  // Astra #15: Never describe UNREADABLE, CANCELLED, BUDGET_EXCEEDED, or PARTIAL runs as clean!
  if (
    report.status === "UNREADABLE" ||
    report.status === "CANCELLED" ||
    report.status === "BUDGET_EXCEEDED"
  ) {
    const label = `${report.status} — COMPARISON INCOMPLETE`;
    lines.push(useColor ? `${BOLD}${RED}${label}${RESET}` : label);
    for (const iss of report.readabilityIssues) {
      lines.push(`  • [${iss.code}] Side ${iss.side}: ${iss.message}`);
    }
    return lines.join("\n");
  }

  if (report.status === "PARTIAL") {
    const hdr = "PARTIAL COVERAGE WARNING — SOME PAGES OR VISUALS WERE NOT COMPARED";
    lines.push(useColor ? `${BOLD}${AMBER}${hdr}${RESET}` : hdr);
    for (const iss of report.readabilityIssues) {
      lines.push(`  • [${iss.code}] Side ${iss.side}: ${iss.message}`);
    }
    lines.push("");
  }

  const s = report.summary;
  lines.push(
    `Summary: ${bold(String(report.findings.length))} findings` +
      ` (${s.highRiskChanges} HIGH · ${s.tableChanges} table · ${s.movedClauses} moved · ${s.ignoredPaginationNoiseItems} margin footers ignored)`,
  );

  if (report.findings.length === 0) {
    if (report.status === "OK") {
      lines.push(
        useColor
          ? `${GREEN}No substantive differences detected.${RESET}`
          : "No substantive differences detected.",
      );
    } else {
      lines.push(
        useColor
          ? `${AMBER}No differences detected on readable pages, but comparison coverage was PARTIAL.${RESET}`
          : "No differences detected on readable pages, but comparison coverage was PARTIAL.",
      );
    }
    return lines.join("\n");
  }

  lines.push("");
  for (const f of report.findings) {
    lines.push(`${bold(f.id)} ${severityBadge(f, useColor)} ${dim(pageRangeLabel(f))}`);
    lines.push(`  ${f.title}`);
    if (f.contextLabel) {
      lines.push(dim(`  Context: ${f.contextLabel}`));
    }
  }

  return lines.join("\n");
}
