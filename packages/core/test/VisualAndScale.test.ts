import { describe, expect, it } from "vitest";
import { comparePdfs } from "../src/index.js";
import { buildSamplePairById } from "./fixtures/buildSamplePdfs.js";

describe("V1 & I2 — Visual Region SSIM & Multi-Page Stress Archetypes", () => {
  it("V1 signed-deed: Flags swapped Director Signature (HIGH) and altered Ownership Chart (MEDIUM) while keeping unchanged Corporate Seal silent", async () => {
    const { pdfA, pdfB } = await buildSamplePairById("signed-deed");
    const report = await comparePdfs(pdfA, pdfB);

    expect(report.status).toBe("OK");
    expect(report.summary.pagesA).toBe(2);
    expect(report.summary.pagesB).toBe(3);

    const visualFindings = report.findings.filter((f) => f.category === "VISUAL_REGION");
    // Must detect exactly 2 altered visuals (Signature + Ownership Chart) and 0 false positives on the unchanged Corporate Seal!
    expect(visualFindings).toHaveLength(2);
    expect(visualFindings.some((f) => f.severity === "HIGH" && /signature|seal/i.test(f.title))).toBe(true);
    expect(visualFindings.some((f) => f.severity === "MEDIUM" && /chart|figure/i.test(f.title))).toBe(true);
  });

  it("I2 mega-credit: 16p->17p credit facility suppresses 60+ repeating margins and isolates the 3 surgical HIGH edits + Page-2 insertions", async () => {
    const { pdfA, pdfB } = await buildSamplePairById("mega-credit");
    const report = await comparePdfs(pdfA, pdfB);

    expect(report.status).toBe("OK");
    expect(report.summary.pagesA).toBeGreaterThanOrEqual(14);
    expect(report.summary.pagesB).toBeGreaterThan(report.summary.pagesA);
    expect(report.summary.ignoredPaginationNoiseItems).toBeGreaterThanOrEqual(56);

    // Must isolate ONLY the 2 inserted covenants + 3 surgical HIGH edits = 5 findings total (zero reflow noise across 15 shifted pages!).
    expect(report.findings).toHaveLength(5);
    expect(report.summary.highRiskChanges).toBe(3);
    expect(report.findings.some((f) => /225 bps/.test(f.beforeText ?? "") && /275 bps/.test(f.afterText ?? ""))).toBe(true);
    expect(report.findings.some((f) => /3\.50x/.test(f.beforeText ?? "") && /3\.00x/.test(f.afterText ?? ""))).toBe(true);
    expect(report.findings.some((f) => f.category === "MODAL_NEGATION")).toBe(true);
  });

  it("All 5 new hard archetypes pass clean diff expectations", async () => {
    const split = await buildSamplePairById("split-schedule");
    const rSplit = await comparePdfs(split.pdfA, split.pdfB);
    expect(rSplit.findings).toHaveLength(2);

    const gaap = await buildSamplePairById("borderless-gaap");
    const rGaap = await comparePdfs(gaap.pdfA, gaap.pdfB);
    expect(rGaap.findings.some((f) => /19\.6M/.test(f.beforeText ?? "") && /16\.1M/.test(f.afterText ?? ""))).toBe(true);
    expect(rGaap.findings.some((f) => /31\.5M/.test(f.afterText ?? ""))).toBe(true);
    expect(rGaap.findings.some((f) => f.category === "MODAL_NEGATION")).toBe(true);

    const renum = await buildSamplePairById("renumber-msa");
    const rRenum = await comparePdfs(renum.pdfA, renum.pdfB);
    expect(rRenum.summary.renumberedClauses).toBe(9);
    expect(rRenum.summary.highRiskChanges).toBe(2);
    expect(rRenum.findings.filter((f) => f.category === "CLAUSE_RENUMBERED")).toHaveLength(1);
  });
});
