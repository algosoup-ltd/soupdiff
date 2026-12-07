import type { PdfRedlineReport, RedlineFinding } from "@algosoup/soupdiff";

const RESET = "\x1b[0m";
const BOLD = "\x1b[1m";
const DIM = "\x1b[2m";
const RED = "\x1b[31m";
const AMBER = "\x1b[33m";
const CYAN = "\x1b[36m";
const GREEN = "\x1b[32m";

function severityBadge(f: RedlineFinding, color: boolean): string {
  const tag = `[${f.severity.padEnd(6)} · ${f.category}]`;
  if (!color) return tag;
  if (f.severity === "HIGH") return `${BOLD}${AMBER}${tag}${RESET}`;
  if (f.category === "CLAUSE_MOVED") return `${CYAN}${tag}${RESET}`;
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

  lines.push(bold(`soupdiff v${report.schemaVersion}`) + dim(` · local engine (${report.engine.durationMs}ms · 0 bytes uploaded)`));
  lines.push(dim(`  A: ${fileA} (${report.summary.pagesA}p)`));
  lines.push(dim(`  B: ${fileB} (${report.summary.pagesB}p)`));
  lines.push("");

  if (report.status === "UNREADABLE") {
    const hdr = useColor ? `${BOLD}${RED}UNREADABLE INPUT — COMPARISON REFUSED${RESET}` : "UNREADABLE INPUT — COMPARISON REFUSED";
    lines.push(hdr);
    for (const iss of report.readabilityIssues) {
      lines.push(`  • [${iss.code}] Side ${iss.side}: ${iss.message}`);
    }
    return lines.join("\n");
  }

  const s = report.summary;
  lines.push(
    `Summary: ${bold(String(report.findings.length))} findings` +
      ` (${s.highRiskChanges} HIGH · ${s.tableChanges} table · ${s.movedClauses} moved · ${s.ignoredPaginationNoiseItems} margin footers ignored)`,
  );

  if (report.findings.length === 0) {
    lines.push(useColor ? `${GREEN}No substantive differences detected.${RESET}` : "No substantive differences detected.");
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
