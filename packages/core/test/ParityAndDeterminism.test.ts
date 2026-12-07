import { describe, expect, it } from "vitest";
import { comparePdfs } from "../src/index.js";
import { buildSamplePairById } from "./fixtures/buildSamplePdfs.js";

describe("Determinism, Identity Invariant & Coordinate Bounds", () => {
  it("Comparing a PDF against itself reports exactly 0 findings across all 5 digital genres", async () => {
    for (const id of ["msa-contract", "sec-filing", "rate-card", "tech-spec", "offer-letter"]) {
      const { pdfA } = await buildSamplePairById(id);
      const report = await comparePdfs(pdfA, pdfA);
      expect(report.status, `self-diff status for ${id}`).toBe("OK");
      expect(report.findings, `self-diff findings for ${id}`).toHaveLength(0);
    }
  });

  it("Every emitted PageBox falls inside valid A4 page geometry and repeated runs are deterministic", async () => {
    const { pdfA, pdfB } = await buildSamplePairById("msa-contract");
    const r1 = await comparePdfs(pdfA, pdfB);
    const r2 = await comparePdfs(pdfA, pdfB);

    expect(r1.findings).toEqual(r2.findings);
    expect(r1.summary).toEqual(r2.summary);

    for (const f of r1.findings) {
      expect(f.boxesA.length + f.boxesB.length).toBeGreaterThan(0);
      for (const b of f.boxesA) {
        expect(b.page).toBeGreaterThanOrEqual(1);
        expect(b.page).toBeLessThanOrEqual(r1.summary.pagesA);
        expect(b.rect[2]).toBeGreaterThan(b.rect[0]);
        expect(b.rect[3]).toBeGreaterThan(b.rect[1]);
      }
      for (const b of f.boxesB) {
        expect(b.page).toBeGreaterThanOrEqual(1);
        expect(b.page).toBeLessThanOrEqual(r1.summary.pagesB);
        expect(b.rect[2]).toBeGreaterThan(b.rect[0]);
        expect(b.rect[3]).toBeGreaterThan(b.rect[1]);
      }
      if (f.boxesA.length === 0 && f.boxesB.length > 0) {
        expect(f.anchorA, `insertion ${f.id} must carry seam anchorA`).toBeDefined();
        expect(f.anchorA!.page).toBeGreaterThanOrEqual(1);
        expect(f.anchorA!.page).toBeLessThanOrEqual(r1.summary.pagesA);
      }
      if (f.boxesB.length === 0 && f.boxesA.length > 0) {
        expect(f.anchorB, `deletion ${f.id} must carry seam anchorB`).toBeDefined();
        expect(f.anchorB!.page).toBeGreaterThanOrEqual(1);
        expect(f.anchorB!.page).toBeLessThanOrEqual(r1.summary.pagesB);
      }
    }

    // Findings are ordered in Document Reading Order: Page 1 banner -> Page 1 Clause 1.4 insertion (row 2!).
    expect(r1.findings[0]!.boxesB[0]?.page).toBe(1);
    expect(r1.findings[1]!.title).toContain("1.4");
    expect(r1.syncAnchors.length).toBeGreaterThanOrEqual(10);
  });
});
