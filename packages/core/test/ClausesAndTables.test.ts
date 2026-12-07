import { describe, expect, it } from "vitest";
import { comparePdfs } from "../src/index.js";
import { buildSamplePairById } from "./fixtures/buildSamplePdfs.js";

describe("R4 & T1 — Moved Clauses and Row-Keyed 2D Table Alignment", () => {
  it("R4: Detects moved clauses with inner numeric edits cleanly on MSA and Tech Spec", async () => {
    const msa = await buildSamplePairById("msa-contract");
    const msaReport = await comparePdfs(msa.pdfA, msa.pdfB);

    expect(msaReport.summary.movedClauses).toBeGreaterThanOrEqual(1);
    expect(
      msaReport.findings.some(
        (f) => f.category === "CLAUSE_MOVED" && /6\.2/.test(f.title) && /7\.1/.test(f.title),
      ),
    ).toBe(true);
    expect(
      msaReport.findings.some(
        (f) => f.category === "NUMERIC_EDIT" && /30/.test(f.beforeText ?? "") && /90/.test(f.afterText ?? ""),
      ),
    ).toBe(true);

    const spec = await buildSamplePairById("tech-spec");
    const specReport = await comparePdfs(spec.pdfA, spec.pdfB);
    expect(specReport.summary.movedClauses).toBeGreaterThanOrEqual(1);
    expect(
      specReport.findings.some(
        (f) => f.category === "CLAUSE_MOVED" && /4\.2/.test(f.title) && /5\.1/.test(f.title),
      ),
    ).toBe(true);
    expect(
      specReport.findings.some(
        (f) => f.category === "NUMERIC_EDIT" && /85/.test(f.beforeText ?? "") && /75/.test(f.afterText ?? ""),
      ),
    ).toBe(true);
  });

  it("T1: Commercial Rate Card aligns rows by lane key so 2 inserted rows do NOT cascade across 7 lower rows", async () => {
    const { pdfA, pdfB } = await buildSamplePairById("rate-card");
    const report = await comparePdfs(pdfA, pdfB);

    expect(report.status).toBe("OK");
    // 2 inserted rows (LDN-FRA, LDN-AMS) + 1 removed row (ADD-03) + 2 price bumps (LDN-PAR, MAN-DUB)
    // + SLA 99.95% -> 99.90% + expiry date 31 Dec -> 30 Nov + banner Revision A -> B = ~8 clean findings!
    expect(report.findings.length).toBeLessThanOrEqual(10);

    const insertedRows = report.findings.filter(
      (f) => f.category === "TABLE_ROW" && f.boxesA.length === 0 && f.boxesB.length > 0,
    );
    expect(insertedRows.length).toBe(2);
    expect(insertedRows.some((f) => /LDN-FRA/.test(f.afterText ?? ""))).toBe(true);
    expect(insertedRows.some((f) => /LDN-AMS/.test(f.afterText ?? ""))).toBe(true);

    const removedRows = report.findings.filter(
      (f) => f.category === "TABLE_ROW" && f.boxesA.length > 0 && f.boxesB.length === 0,
    );
    expect(removedRows.length).toBe(1);
    expect(removedRows[0]!.beforeText).toContain("ADD-03");

    // Quietly bumped unit rates must be isolated as HIGH NUMERIC_EDITs.
    expect(
      report.findings.some(
        (f) => f.category === "NUMERIC_EDIT" && /240\.00/.test(f.beforeText ?? "") && /275\.00/.test(f.afterText ?? ""),
      ),
    ).toBe(true);
    expect(
      report.findings.some(
        (f) => f.category === "NUMERIC_EDIT" && /185\.00/.test(f.beforeText ?? "") && /210\.00/.test(f.afterText ?? ""),
      ),
    ).toBe(true);
  });
});
