import { describe, expect, it } from "vitest";
import {
  scoreDocumentStrict,
  type StrictGroundTruthEdit,
} from "../../../benchmarks/bench-v1/scorer.js";
import type { PdfRedlineReport, RedlineFinding } from "../src/index.js";

function makeStubReport(findings: RedlineFinding[], status: PdfRedlineReport["status"] = "OK"): PdfRedlineReport {
  return {
    schemaVersion: "1.0",
    engine: { name: "soupdiff", version: "1.0.0", extractor: "pdfjs", durationMs: 1 },
    docAHash: "a".repeat(64),
    docBHash: "b".repeat(64),
    formatA: "pdf",
    formatB: "pdf",
    status,
    readabilityIssues: [],
    coverage: [],
    suppressedMargins: [],
    effectiveOptions: { suppressMargins: true, ocrMode: "off", policyApplied: false },
    summary: {
      pagesA: 6,
      pagesB: 6,
      highRiskChanges: findings.filter((f) => f.severity === "HIGH").length,
      substantiveTextChanges: 0,
      tableChanges: 0,
      movedClauses: 0,
      renumberedClauses: 0,
      marginChanges: 0,
      visualChanges: 0,
      slideChanges: 0,
      duplicateBuildUpSlides: 0,
      ignoredPaginationNoiseItems: 0,
      unreadablePagesA: 0,
      unreadablePagesB: 0,
    },
    syncAnchors: [],
    findings,
  };
}

function makeFinding(
  id: string,
  beforeText: string,
  afterText: string,
  page: number,
  severity: "HIGH" | "MEDIUM" | "LOW" = "HIGH",
): RedlineFinding {
  return {
    id,
    displayIndex: 1,
    category: "NUMERIC_EDIT",
    operation: "REPLACE",
    location: "PROSE",
    classification: "NUMERIC",
    severity,
    ruleId: "TEST",
    ruleRationale: "Test",
    title: `${beforeText} -> ${afterText}`,
    beforeText,
    afterText,
    boxesA: [{ page, rect: [50, 100, 150, 114] }],
    boxesB: [{ page, rect: [50, 100, 150, 114] }],
  };
}

describe("Wave 4 — Strict Occurrence Scorer Self-Tests (Astra Adversarial Probes)", () => {
  it("Astra W-9 adversarial probe: 4 reversed findings placed on Page 6 MUST score 0 TP / 0.0% F1", () => {
    const w9GroundTruth: StrictGroundTruthEdit[] = [
      { id: "w9-1", label: "p.2: 24% -> 30%", operation: "REPLACE", beforePattern: "24%", afterPattern: "30%", pageA: 2, pageB: 2, highRisk: true },
      { id: "w9-2", label: "p.2: $50 -> $95", operation: "REPLACE", beforePattern: "\\$50\\b", afterPattern: "\\$95\\b", pageA: 2, pageB: 2, highRisk: true },
      { id: "w9-3", label: "p.2: $500 -> $900", operation: "REPLACE", beforePattern: "\\$500\\b", afterPattern: "\\$900\\b", pageA: 2, pageB: 2, highRisk: true },
      { id: "w9-4", label: "p.1: must -> may", operation: "REPLACE", beforePattern: "\\bmust\\b", afterPattern: "\\bmay\\b", pageA: 1, pageB: 1, highRisk: true },
      { id: "w9-5", label: "p.3: must -> may", operation: "REPLACE", beforePattern: "\\bmust\\b", afterPattern: "\\bmay\\b", pageA: 3, pageB: 3, highRisk: true },
      { id: "w9-6", label: "p.4: must -> may", operation: "REPLACE", beforePattern: "\\bmust\\b", afterPattern: "\\bmay\\b", pageA: 4, pageB: 4, highRisk: true },
    ];

    // Exact Astra probe: 4 findings, EVERY value reversed, ALL boxes on Page 6!
    const reversedWrongPageReport = makeStubReport([
      makeFinding("f_000000000001", "30%", "24%", 6, "HIGH"),
      makeFinding("f_000000000002", "$95", "$50", 6, "HIGH"),
      makeFinding("f_000000000003", "$900", "$500", 6, "HIGH"),
      makeFinding("f_000000000004", "may", "must", 6, "HIGH"),
    ]);

    const score = scoreDocumentStrict("w9-probe", w9GroundTruth, reversedWrongPageReport);
    expect(score.tp).toBe(0);
    expect(score.fn).toBe(6);
    expect(score.fp).toBe(4);
    expect(score.f1).toBe(0);
    expect(score.highTp).toBe(0);
  });

  it("Forbids 1-to-many finding reuse across duplicate occurrences on the same page", () => {
    const gt: StrictGroundTruthEdit[] = [
      { id: "dup-1", label: "occ 1", beforePattern: "12 months", afterPattern: "6 months", pageB: 1, highRisk: true },
      { id: "dup-2", label: "occ 2", beforePattern: "12 months", afterPattern: "6 months", pageB: 1, highRisk: true },
    ];
    const singleFinding = makeStubReport([
      makeFinding("f_000000000001", "12 months", "6 months", 1, "HIGH"),
    ]);

    const score = scoreDocumentStrict("dup-occ", gt, singleFinding);
    expect(score.tp).toBe(1);
    expect(score.fn).toBe(1);
  });

  it("Penalises HIGH over-escalation in highPrecision and catches false-clean documents", () => {
    const gt: StrictGroundTruthEdit[] = [
      { id: "t1", label: "benign typo", beforePattern: "colour", afterPattern: "color", pageB: 1, highRisk: false },
    ];
    const overEscalated = makeStubReport([
      makeFinding("f_000000000001", "colour", "color", 1, "HIGH"),
    ]);
    const s1 = scoreDocumentStrict("over-high", gt, overEscalated);
    expect(s1.tp).toBe(1);
    expect(s1.highFp).toBe(1);
    expect(s1.highPrecision).toBe(0);

    const falseCleanReport = makeStubReport([], "OK");
    const s2 = scoreDocumentStrict("false-clean", gt, falseCleanReport);
    expect(s2.falseClean).toBe(true);
    expect(s2.fn).toBe(1);
  });
});
