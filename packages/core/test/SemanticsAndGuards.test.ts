import { describe, expect, it } from "vitest";
import { comparePdfs } from "../src/index.js";
import { buildSamplePairById } from "./fixtures/buildSamplePdfs.js";

describe("T3 & V2 — Semantic High-Risk Escalation and Honest Unreadable Guards", () => {
  it("T3: Hardware spec escalates latency, voltage tolerance, thermal floor, and firmware modal flip to HIGH", async () => {
    const { pdfA, pdfB } = await buildSamplePairById("tech-spec");
    const report = await comparePdfs(pdfA, pdfB);

    expect(report.status).toBe("OK");
    expect(
      report.findings.some(
        (f) => f.severity === "HIGH" && f.category === "NUMERIC_EDIT" && /120 ms/.test(f.beforeText ?? "") && /250 ms/.test(f.afterText ?? ""),
      ),
    ).toBe(true);
    expect(
      report.findings.some(
        (f) => f.severity === "HIGH" && f.category === "NUMERIC_EDIT" && /5%/.test(f.beforeText ?? "") && /2%/.test(f.afterText ?? ""),
      ),
    ).toBe(true);
    expect(
      report.findings.some(
        (f) => f.severity === "HIGH" && f.category === "NUMERIC_EDIT" && /-20/.test(f.beforeText ?? "") && /-10/.test(f.afterText ?? ""),
      ),
    ).toBe(true);
    expect(
      report.findings.some(
        (f) => f.severity === "HIGH" && f.category === "MODAL_NEGATION" && /must/i.test(f.beforeText ?? "") && /should/i.test(f.afterText ?? ""),
      ),
    ).toBe(true);
  });

  it("V2: Scanned image-only PDFs return UNREADABLE (SCANNED_LOW_TEXT_LAYER) instead of lying '0 changes'", async () => {
    const { pdfA, pdfB } = await buildSamplePairById("scanned-exhibit");
    const report = await comparePdfs(pdfA, pdfB);

    expect(report.status).toBe("UNREADABLE");
    expect(report.readabilityIssues.length).toBeGreaterThanOrEqual(2);
    expect(report.readabilityIssues[0]!.code).toBe("SCANNED_LOW_TEXT_LAYER");
    expect(report.readabilityIssues[0]!.pages).toEqual([1, 2]);
  });

  it("V2: Corrupt or truncated bytes return UNREADABLE (CORRUPT_PDF) cleanly without throwing", async () => {
    const { pdfA } = await buildSamplePairById("offer-letter");
    const badBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x00, 0x01, 0x02, 0x03, 0xff]);
    const report = await comparePdfs(pdfA, badBytes);

    expect(report.status).toBe("UNREADABLE");
    expect(report.readabilityIssues).toHaveLength(1);
    expect(report.readabilityIssues[0]!.code).toBe("CORRUPT_PDF");
    expect(report.readabilityIssues[0]!.side).toBe("B");
  });
});
