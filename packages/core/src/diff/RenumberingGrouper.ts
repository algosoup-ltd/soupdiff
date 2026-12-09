import type { PageBox, RedlineFinding } from "../types/index.js";

export interface RenumberingEvent {
  fromPrefix: string;
  toPrefix: string;
  boxesA: PageBox[];
  boxesB: PageBox[];
  bodyUnchanged: boolean;
}

/**
 * R4 Clause Renumbering Cascade Grouper:
 * Collapses consecutive non-moved clause number shifts (e.g. 2.2->2.3, 2.3->2.4, 2.4->2.5)
 * into a single LOW-severity CLAUSE_RENUMBERED summary finding so inserting one clause never
 * floods reviewers with 15+ false-positive numeric diffs.
 */
export function groupRenumberingEvents(
  events: RenumberingEvent[],
): { findings: Omit<RedlineFinding, "id" | "displayIndex">[]; totalRenumbered: number } {
  if (events.length === 0) {
    return { findings: [], totalRenumbered: 0 };
  }

  // Group events sharing the same major section prefix (e.g. "2.*") or consecutive pages.
  const groups: RenumberingEvent[][] = [];
  for (const ev of events) {
    const major = ev.fromPrefix.split(".")[0];
    const lastGroup = groups[groups.length - 1];
    const lastEv = lastGroup?.[lastGroup.length - 1];
    const lastMajor = lastEv?.fromPrefix.split(".")[0];

    if (lastGroup && lastMajor === major) {
      lastGroup.push(ev);
    } else {
      groups.push([ev]);
    }
  }

  const findings: Omit<RedlineFinding, "id" | "displayIndex">[] = groups.map((group) => {
    const first = group[0]!;
    const last = group[group.length - 1]!;
    const items = group.map((g) => `${g.fromPrefix} → ${g.toPrefix}`);
    const unchangedCount = group.filter((g) => g.bodyUnchanged).length;

    const title =
      group.length === 1
        ? `Clause renumbered: ${first.fromPrefix} → ${first.toPrefix}`
        : `${group.length} clauses renumbered (${first.fromPrefix}–${last.fromPrefix} → ${first.toPrefix}–${last.toPrefix})`;

    const pStart = first.boxesB[0]?.page ?? first.boxesA[0]?.page ?? 1;
    const pEnd = last.boxesB[0]?.page ?? last.boxesA[0]?.page ?? pStart;
    const pageSpan = pStart === pEnd ? `p.${pStart}` : `p.${pStart}–${pEnd}`;

    return {
      category: "CLAUSE_RENUMBERED",
      operation: "RENUMBER",
      location: "PROSE",
      classification: "STRUCTURE",
      severity: "LOW",
      ruleId: "CORE_RENUMBER_CASCADE",
      ruleRationale: `${group.length} consecutive clause prefix shift(s) grouped (${unchangedCount} identical body).`,
      title,
      contextLabel: `${unchangedCount}/${group.length} identical body text · ${pageSpan}`,
      boxesA: first.boxesA.slice(0, 1),
      boxesB: first.boxesB.slice(0, 1),
      renumberedItems: items,
    };
  });

  return { findings, totalRenumbered: events.length };
}
