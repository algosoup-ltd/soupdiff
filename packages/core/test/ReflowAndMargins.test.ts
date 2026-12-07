import { describe, expect, it } from "vitest";
import { comparePdfs } from "../src/index.js";
import { buildSamplePairById } from "./fixtures/buildSamplePdfs.js";

describe("R1, R2, R3 — Reflow Immunity, Margin Suppression & Two-Column Reading Order", () => {
  it("R1 & R2: Page-1 insertion reflows MSA across pages without false positives and suppresses repeating margins", async () => {
    const { pdfA, pdfB } = await buildSamplePairById("msa-contract");
    const report = await comparePdfs(pdfA, pdfB);

    expect(report.status).toBe("OK");
    expect(report.summary.pagesB).toBeGreaterThanOrEqual(report.summary.pagesA);
    // Repeating top headers and bottom "Page X of Y" footers must be suppressed.
    expect(report.summary.ignoredPaginationNoiseItems).toBeGreaterThanOrEqual(
      (report.summary.pagesA + report.summary.pagesB) * 2 - 2,
    );

    // Every finding must be a real intentional change (banner version, 1.4 insertion, moved 6.2->7.1 + 30->90 days,
    // 9.4 shall->shall not, Schedule A inserted row SKU-102B, Schedule A SKU-104 £14.20->£14.80).
    // Zero cascading false positives from the Page 1 reflow!
    expect(report.findings.length).toBeLessThanOrEqual(8);
    expect(report.findings.some((f) => f.title.includes("1.4") || f.afterText?.includes("Data Residency"))).toBe(true);
    expect(report.findings.some((f) => f.category === "MODAL_NEGATION" && f.severity === "HIGH")).toBe(true);
    expect(
      report.findings.some(
        (f) => f.category === "NUMERIC_EDIT" && f.severity === "HIGH" && /14\.20/.test(f.beforeText ?? "") && /14\.80/.test(f.afterText ?? ""),
      ),
    ).toBe(true);
  });

  it("R2 single-page guard: 1-page offer letter never strips top or bottom body lines", async () => {
    const { pdfA, pdfB } = await buildSamplePairById("offer-letter");
    const report = await comparePdfs(pdfA, pdfB);

    expect(report.status).toBe("OK");
    expect(report.summary.pagesA).toBe(1);
    expect(report.summary.pagesB).toBe(1);
    expect(report.summary.ignoredPaginationNoiseItems).toBe(0);

    // Salary, bonus, vesting/cliff, and clawback negation must all be HIGH findings.
    const highFindings = report.findings.filter((f) => f.severity === "HIGH");
    expect(highFindings.length).toBeGreaterThanOrEqual(4);
    expect(highFindings.some((f) => /115,000/.test(f.beforeText ?? "") && /128,000/.test(f.afterText ?? ""))).toBe(true);
    expect(highFindings.some((f) => f.category === "MODAL_NEGATION")).toBe(true);
  });

  it("R3: Two-column Form 10-Q reads columns in order, stitches hyphenated breaks, and catches financial/modal edits", async () => {
    const { pdfA, pdfB } = await buildSamplePairById("sec-filing");
    const report = await comparePdfs(pdfA, pdfB);

    expect(report.status).toBe("OK");
    expect(report.summary.ignoredPaginationNoiseItems).toBeGreaterThan(0);

    // Must NOT emit a bogus diff for "consoli-dated" or "indemni-fication" hyphenated splits.
    const hyphenNoise = report.findings.filter((f) =>
      /consoli|indemni/i.test(`${f.beforeText ?? ""} ${f.afterText ?? ""}`),
    );
    expect(hyphenNoise).toHaveLength(0);

    // Must catch $48.2M -> $44.9M, 14.5% -> 11.8%, and must disclose -> may elect to disclose.
    expect(
      report.findings.some(
        (f) => f.category === "NUMERIC_EDIT" && /48\.2M/.test(f.beforeText ?? "") && /44\.9M/.test(f.afterText ?? ""),
      ),
    ).toBe(true);
    expect(
      report.findings.some(
        (f) => f.category === "MODAL_NEGATION" && /must/i.test(f.beforeText ?? "") && /may/i.test(f.afterText ?? ""),
      ),
    ).toBe(true);
    // Clean total findings (no interleaved column garbage).
    expect(report.findings.length).toBeLessThanOrEqual(7);
  });
});
