/**
 * soupdiff-bench v1.0 — Strict Occurrence-Level, Real-World Holdout, Rival & Scale Benchmark
 *
 * Four independent evaluation tracks:
 *   Track 1 — Multi-Format Controlled Strict 1-to-1 Suite (LibreOffice-baked multi-page PDFs,
 *             native .docx, cross-format .docx <-> .pdf, native .pptx + build-up dedup,
 *             and fail-closed abstention traps) with head-to-head OSS rival scoring.
 *   Track 2 — Zero-Shot Real Attorney Holdout (Crosby–micro1 RedlineBench, CC-BY-4.0):
 *             3 unseen 13p–27p attorney-negotiated commercial contracts (357 edited paragraphs)
 *             typeset via LibreOffice, evaluated zero-shot against independent OOXML ground truth.
 *   Track 3 — Unmodified Upstream Public PDFs (IETF RFC 9114, Bitcoin, IRS W-9, arXiv v1 -> v2)
 *             for identity invariance (0 FP) and cold + warm median/p95 latencies.
 *   Track 4 — Multi-Scale Latency & Memory Curve (100p / 500p / 1,000p + maxPages budget gate).
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  encodeUtf8 as strToU8,
  repackOoxmlArchive as zipSync,
} from "../../packages/core/src/ooxml/zipXml.js";
import {
  compareDocumentGeometries,
  compareDocuments,
  comparePdfs,
  deduplicatePptx,
  sha256Hex,
  type PageGeometry,
  type PdfRedlineReport,
  type RedlineFinding,
  type TextRun,
} from "../../packages/core/src/index.js";
import {
  aggregateStrictScores,
  scoreDocumentStrict,
  type StrictDocScore,
  type StrictGroundTruthEdit,
} from "./scorer.js";
import { runRedlineBenchHoldout, type RedlineBenchDocResult } from "./runRedlineBench.js";
import { runScaleBenchmark, type ScaleBenchSummary } from "./runScaleBench.js";

const here = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(here, "../..");

function xmlEsc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function buildDocx(paragraphsXml: string, tableXml = ""): Uint8Array {
  return zipSync({
    "[Content_Types].xml": strToU8(
      `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`,
    ),
    "_rels/.rels": strToU8(
      `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`,
    ),
    "word/document.xml": strToU8(
      `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>${paragraphsXml}${tableXml}</w:body>
</w:document>`,
    ),
  });
}

function buildPptx(
  slides: Array<{
    title: string;
    bullets: string[];
    chartVal?: number;
    notes?: string;
  }>,
): Uint8Array {
  const files: Record<string, Uint8Array> = {};
  files["ppt/presentation.xml"] = strToU8(
    `<?xml version="1.0" encoding="UTF-8"?><p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst>${slides
      .map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 1}"/>`)
      .join("")}</p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/></p:presentation>`,
  );
  files["ppt/_rels/presentation.xml.rels"] = strToU8(
    `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${slides
      .map(
        (_, i) =>
          `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${i + 1}.xml"/>`,
      )
      .join("")}</Relationships>`,
  );
  slides.forEach((s, i) => {
    const n = i + 1;
    const rels: string[] = [];
    let chartXml = "";
    if (s.chartVal !== undefined) {
      rels.push(
        `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="../charts/chart${n}.xml"/>`,
      );
      files[`ppt/charts/chart${n}.xml`] = strToU8(
        `<?xml version="1.0" encoding="UTF-8"?><c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><c:chart><c:title><c:tx><c:rich><a:p><a:r><a:t>ARR</a:t></a:r></a:p></c:rich></c:tx></c:title><c:plotArea><c:barChart><c:ser><c:tx><c:v>FY26</c:v></c:tx><c:cat><c:strLit><c:pt idx="0"><c:v>Q4</c:v></c:pt></c:strLit></c:cat><c:val><c:numLit><c:pt idx="0"><c:v>${s.chartVal}</c:v></c:pt></c:numLit></c:val></c:ser></c:barChart></c:plotArea></c:chart></c:chartSpace>`,
      );
      chartXml = `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="6" name="Chart"/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="609600" y="3400000"/><a:ext cx="10000000" cy="2400000"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:id="rId1"/></a:graphicData></a:graphic></p:graphicFrame>`;
    }
    if (s.notes) {
      rels.push(
        `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide${n}.xml"/>`,
      );
      files[`ppt/notesSlides/notesSlide${n}.xml`] = strToU8(
        `<?xml version="1.0" encoding="UTF-8"?><p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="2" name="Notes"/><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr><p:txBody><a:bodyPr/><a:p><a:r><a:t>${xmlEsc(s.notes)}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:notes>`,
      );
    }
    files[`ppt/slides/slide${n}.xml`] = strToU8(
      `<?xml version="1.0" encoding="UTF-8"?><p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="609600" y="381000"/><a:ext cx="10972800" cy="900000"/></a:xfrm></p:spPr><p:txBody><a:bodyPr/><a:p><a:r><a:t>${xmlEsc(s.title)}</a:t></a:r></a:p></p:txBody></p:sp><p:sp><p:nvSpPr><p:cNvPr id="3" name="Body"/><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="609600" y="1400000"/><a:ext cx="10972800" cy="1800000"/></a:xfrm></p:spPr><p:txBody><a:bodyPr/>${s.bullets
        .map((b) => `<a:p><a:pPr lvl="1"/><a:r><a:t>${xmlEsc(b)}</a:t></a:r></a:p>`)
        .join("")}</p:txBody></p:sp>${chartXml}</p:spTree></p:cSld></p:sld>`,
    );
    if (rels.length > 0) {
      files[`ppt/slides/_rels/slide${n}.xml.rels`] = strToU8(
        `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels.join("")}</Relationships>`,
      );
    }
  });
  return zipSync(files);
}

function findSoffice(): string | null {
  for (const cand of ["/opt/homebrew/bin/soffice", "/usr/bin/soffice", "/usr/bin/libreoffice"]) {
    if (existsSync(cand)) return cand;
  }
  return null;
}

function findRivalPython(): string | null {
  // Astra #6: Never implicitly execute an untrusted binary from shared `/tmp`.
  // Require explicit SOUPDIFF_RIVAL_PYTHON or a standard system/caller PATH Python.
  const cands = [
    process.env.SOUPDIFF_RIVAL_PYTHON,
    "/opt/homebrew/bin/python3",
    "/usr/bin/python3",
  ].filter((x): x is string => Boolean(x));
  for (const c of cands) {
    if (existsSync(c)) return c;
  }
  return null;
}

function getPeakRssMb(): number {
  // Astra #21: Use OS process high-water mark (`maxRSS` in KiB across macOS/Linux in Node.js).
  const ruMaxKb = typeof process.resourceUsage === "function" ? process.resourceUsage().maxRSS : 0;
  const curMb = process.memoryUsage().rss / (1024 * 1024);
  return Math.round(Math.max(ruMaxKb / 1024, curMb));
}

function makeRun(text: string, x0: number, y0: number, width?: number, fontSize = 11): TextRun {
  const w = width ?? Math.max(12, text.length * fontSize * 0.55);
  const offsets: number[] = [];
  for (let i = 0; i <= text.length; i++) offsets.push(x0 + (w * i) / Math.max(1, text.length));
  return {
    text,
    rect: { x0, y0, x1: x0 + w, y1: y0 + fontSize },
    fontSize,
    fontName: "Helvetica",
    isBold: false,
    charOffsets: offsets,
  };
}

function median(nums: number[]): number {
  const s = [...nums].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)] ?? 0;
}

function p95(nums: number[]): number {
  const s = [...nums].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(s.length * 0.95))] ?? 0;
}

function pct(v: number): string {
  return `${(v * 100).toFixed(1)}%`;
}

function rivalHunksToReport(
  hunks: Array<{
    operation: "INSERT" | "DELETE" | "REPLACE";
    beforeText: string;
    afterText: string;
    pageA: number | null;
    pageB: number | null;
  }>,
  status: "OK" | "UNREADABLE" = "OK",
): PdfRedlineReport {
  const findings: RedlineFinding[] = hunks.map((h, i) => ({
    id: `r_${String(i).padStart(12, "0")}`,
    displayIndex: i + 1,
    category: "TEXT_EDIT",
    operation: h.operation,
    location: "PROSE",
    classification: "TEXT",
    severity: "MEDIUM",
    ruleId: "RIVAL_HUNK",
    ruleRationale: "External rival diff hunk",
    title: `${h.beforeText.slice(0, 30)} -> ${h.afterText.slice(0, 30)}`,
    beforeText: h.beforeText || undefined,
    afterText: h.afterText || undefined,
    boxesA: h.pageA ? [{ page: h.pageA, rect: [0, 0, 10, 10] }] : [],
    boxesB: h.pageB ? [{ page: h.pageB, rect: [0, 0, 10, 10] }] : [],
  }));
  return {
    schemaVersion: "1.0",
    engine: { name: "soupdiff", version: "1.0.0", extractor: "pdfjs", durationMs: 1 },
    docAHash: "",
    docBHash: "",
    formatA: "pdf",
    formatB: "pdf",
    status,
    readabilityIssues: [],
    coverage: [],
    suppressedMargins: [],
    effectiveOptions: { suppressMargins: false, ocrMode: "off", policyApplied: false },
    summary: {
      pagesA: 1,
      pagesB: 1,
      highRiskChanges: 0,
      substantiveTextChanges: findings.length,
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

async function main() {
  const scores: StrictDocScore[] = [];
  const tmpDir = mkdtempSync(join(tmpdir(), "soupdiff-bench-v1-"));
  const soffice = findSoffice();
  const rivalPython = findRivalPython();
  const skipScale = process.env.SKIP_SCALE_BENCH === "1";

  try {
    // =========================================================================
    // TRACK 1: Multi-Format Controlled Strict 1-to-1 Suite + Head-to-Head OSS Rivals
    // =========================================================================
    const contractV1Docx = buildDocx(
      `<w:p><w:r><w:t>1.1 Supplier shall provide enterprise data processing services to Client.</w:t></w:r></w:p>
       <w:p><w:r><w:t>1.2 Payment of annual fees shall be due within 30 days of invoice receipt.</w:t></w:r></w:p>
       <w:p><w:r><w:t>1.3 Supplier shall notify Client within 24 hours of any confirmed security breach.</w:t></w:r></w:p>
       <w:p><w:r><w:t>1.4 Aggregate liability under this agreement shall not exceed £500,000.</w:t></w:r></w:p>`,
    );
    const contractV2Docx = buildDocx(
      `<w:p><w:r><w:t>1.0 Preamble: Both parties confirm mutual confidentiality terms.</w:t></w:r></w:p>
       <w:p><w:r><w:t>1.1 Supplier shall provide enterprise data processing services to Client.</w:t></w:r></w:p>
       <w:p><w:r><w:t>1.2 Payment of annual fees shall be due within 60 days of invoice receipt.</w:t></w:r></w:p>
       <w:p><w:r><w:t>1.3 Supplier shall not be required to notify Client within 24 hours of any confirmed security breach.</w:t></w:r></w:p>
       <w:p><w:r><w:t>1.4 Aggregate liability under this agreement shall not exceed £150,000.</w:t></w:r></w:p>`,
    );

    // Astra #18: Score changed values cleanly so word-diff rivals isolating `30 -> 60`
    // (without surrounding `"days"` context) receive fair credit alongside soupdiff.
    const contractGt: StrictGroundTruthEdit[] = [
      { id: "c-ins", label: "Inserted 1.0 Preamble", operation: "INSERT", afterPattern: "Preamble", pageB: 1, highRisk: false },
      { id: "c-days", label: "30 -> 60 days", operation: "REPLACE", beforePattern: "\\b30\\b", afterPattern: "\\b60\\b", pageA: 1, pageB: 1, highRisk: true },
      { id: "c-modal", label: "shall notify -> shall not", afterPattern: "\\bnot\\b", pageB: 1, highRisk: true },
      { id: "c-cap", label: "£500,000 -> £150,000", operation: "REPLACE", beforePattern: "500,000", afterPattern: "150,000", pageA: 1, pageB: 1, highRisk: true },
    ];

    scores.push(
      scoreDocumentStrict("track1-docx-native", contractGt, await compareDocuments(contractV1Docx, contractV2Docx)),
    );

    // Prepare rival head-to-head pairs on naturally typeset PDFs + real scanned guard trap!
    const samplesDir = join(rootDir, "apps/labs-demo/public/samples");
    const rivalPairsSpec: Array<{
      id: string;
      pdfA: string;
      pdfB: string;
      gt: StrictGroundTruthEdit[];
      expectedStatus: "OK" | "UNREADABLE";
    }> = [];

    if (soffice) {
      const f1 = join(tmpDir, "contract-v1.docx");
      const f2 = join(tmpDir, "contract-v2.docx");
      writeFileSync(f1, contractV1Docx);
      writeFileSync(f2, contractV2Docx);
      execFileSync(soffice, ["--headless", "--convert-to", "pdf", "--outdir", tmpDir, f1, f2], {
        stdio: "pipe",
      });
      const pdfV1Path = join(tmpDir, "contract-v1.pdf");
      const pdfV2Path = join(tmpDir, "contract-v2.pdf");
      const pdfV1 = new Uint8Array(readFileSync(pdfV1Path));
      const pdfV2 = new Uint8Array(readFileSync(pdfV2Path));

      scores.push(scoreDocumentStrict("track1-libreoffice-baked-pdf", contractGt, await comparePdfs(pdfV1, pdfV2)));
      scores.push(scoreDocumentStrict("track1-cross-docx-vs-pdf", contractGt, await compareDocuments(contractV1Docx, pdfV2)));
      rivalPairsSpec.push({
        id: "libreoffice-contract",
        pdfA: pdfV1Path,
        pdfB: pdfV2Path,
        gt: contractGt,
        expectedStatus: "OK",
      });
    }

    // Add multi-page reflow + table + scanned guard pairs for head-to-head OSS rival comparison
    const msaA = join(samplesDir, "msa-contract-v1.pdf");
    const msaB = join(samplesDir, "msa-contract-v2.pdf");
    const msaGt: StrictGroundTruthEdit[] = [
      { id: "msa-ver", label: "4.0 -> 5.0", operation: "REPLACE", beforePattern: "4\\.0", afterPattern: "5\\.0", pageA: 1, pageB: 1, highRisk: true },
      { id: "msa-ins", label: "Inserted Clause 1.4", operation: "INSERT", afterPattern: "Data Residency", pageB: 1, highRisk: true },
      { id: "msa-move", label: "Moved Clause 6.2 -> 7.1", afterPattern: "7\\.1|6\\.2", highRisk: false },
      { id: "msa-row", label: "Inserted Row SKU-102B", operation: "INSERT", afterPattern: "SKU-102B", highRisk: true },
      { id: "msa-rate", label: "£14.20 -> £14.80", operation: "REPLACE", beforePattern: "14\\.20", afterPattern: "14\\.80", highRisk: true },
      { id: "msa-days", label: "30 -> 90 days", operation: "REPLACE", beforePattern: "30", afterPattern: "90", highRisk: true },
      { id: "msa-modal", label: "shall -> shall not", beforePattern: "shall", afterPattern: "shall\\s+not|not", highRisk: true },
    ];
    rivalPairsSpec.push({ id: "msa-reflow-3p-to-4p", pdfA: msaA, pdfB: msaB, gt: msaGt, expectedStatus: "OK" });

    const megaA = join(samplesDir, "mega-credit-v1.pdf");
    const megaB = join(samplesDir, "mega-credit-v2.pdf");
    const megaGt: StrictGroundTruthEdit[] = [
      { id: "mc-2a", label: "Inserted Covenant 2.2A Sustainability", operation: "INSERT", afterPattern: "2\\.2A|Sustainability", pageB: 2, highRisk: true },
      { id: "mc-2b", label: "Inserted Covenant 2.2B Sovereign Escrow", operation: "INSERT", afterPattern: "2\\.2B|Sovereign Escrow", pageB: 2, highRisk: true },
      { id: "mc-bps", label: "Applicable Margin 225 -> 275 bps", operation: "REPLACE", beforePattern: "225", afterPattern: "275", highRisk: true },
      { id: "mc-lev", label: "Max Leverage 3.50x -> 3.00x", operation: "REPLACE", beforePattern: "3\\.50x", afterPattern: "3\\.00x", highRisk: true },
      { id: "mc-mod", label: "shall not incur -> may incur", beforePattern: "shall\\s+not", afterPattern: "may", highRisk: true },
    ];
    rivalPairsSpec.push({ id: "mega-credit-16p-reflow", pdfA: megaA, pdfB: megaB, gt: megaGt, expectedStatus: "OK" });

    const scanA = join(samplesDir, "scanned-exhibit-v1.pdf");
    const scanB = join(samplesDir, "scanned-exhibit-v2.pdf");
    rivalPairsSpec.push({ id: "scanned-guard-trap", pdfA: scanA, pdfB: scanB, gt: [], expectedStatus: "UNREADABLE" });

    // Run head-to-head rivals on Track 1 PDF pairs
    const headToHeadSummary: Record<
      string,
      {
        engine: string;
        tp: number;
        fp: number;
        fn: number;
        precision: number;
        recall: number;
        f1: number;
        falseCleanDocs: number;
        scannedGuardPassed: boolean;
        totalMs: number;
        vslavikRedPages?: number;
      }
    > = {};

    // Score soupdiff on the exact same head-to-head PDF set
    const soupH2hScores: StrictDocScore[] = [];
    let soupH2hMs = 0;
    for (const pair of rivalPairsSpec) {
      const rep = await comparePdfs(
        new Uint8Array(readFileSync(pair.pdfA)),
        new Uint8Array(readFileSync(pair.pdfB)),
      );
      soupH2hMs += rep.engine.durationMs;
      soupH2hScores.push(scoreDocumentStrict(pair.id, pair.gt, rep, pair.expectedStatus));
    }
    const soupH2hAgg = aggregateStrictScores(soupH2hScores);
    headToHeadSummary.soupdiff = {
      engine: "soupdiff v1.0",
      tp: soupH2hAgg.tp,
      fp: soupH2hAgg.fp,
      fn: soupH2hAgg.fn,
      precision: soupH2hAgg.precision,
      recall: soupH2hAgg.recall,
      f1: soupH2hAgg.f1,
      falseCleanDocs: soupH2hAgg.falseCleanDocs,
      scannedGuardPassed: soupH2hScores.find((s) => s.docId === "scanned-guard-trap")?.statusCorrect ?? false,
      totalMs: soupH2hMs,
    };

    let rivalVersions: Record<string, string> = {};
    if (rivalPython) {
      const rawRivals = execFileSync(rivalPython, [join(here, "runRivalsV1.py")], {
        input: JSON.stringify({
          pairs: rivalPairsSpec.map((p) => ({ id: p.id, pdfA: p.pdfA, pdfB: p.pdfB })),
        }),
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
      });
      const parsedRivals = JSON.parse(rawRivals) as {
        versions: Record<string, string>;
        results: Record<string, Record<string, Record<string, unknown>>>;
      };
      rivalVersions = parsedRivals.versions;

      for (const [key, label] of [
        ["pdftotext", `pdftotext ${rivalVersions.pdftotext ?? ""} + difflib`],
        ["pymupdf", `PyMuPDF ${rivalVersions.pymupdf ?? ""} + difflib`],
        ["joshPdfDiff", `JoshData/pdf-diff ${rivalVersions["pdf-diff"] ?? ""}`],
      ] as const) {
        const rScores: StrictDocScore[] = [];
        let totalMs = 0;
        let available = true;
        for (const pair of rivalPairsSpec) {
          const r = parsedRivals.results[pair.id]?.[key];
          if (!r || !r.available) {
            available = false;
            break;
          }
          totalMs += Number(r.durationMs ?? 0);
          const rep = rivalHunksToReport(
            (r.hunks as Array<{
              operation: "INSERT" | "DELETE" | "REPLACE";
              beforeText: string;
              afterText: string;
              pageA: number | null;
              pageB: number | null;
            }>) ?? [],
            "OK",
          );
          rScores.push(scoreDocumentStrict(pair.id, pair.gt, rep, pair.expectedStatus));
        }
        if (available && rScores.length > 0) {
          const rAgg = aggregateStrictScores(rScores);
          headToHeadSummary[key] = {
            engine: label.trim(),
            tp: rAgg.tp,
            fp: rAgg.fp,
            fn: rAgg.fn,
            precision: rAgg.precision,
            recall: rAgg.recall,
            f1: rAgg.f1,
            falseCleanDocs: rAgg.falseCleanDocs,
            scannedGuardPassed: rScores.find((s) => s.docId === "scanned-guard-trap")?.statusCorrect ?? false,
            totalMs,
          };
        }
      }

      // Record vslavik/diff-pdf visual blast-radius summary
      const vslavikMega = parsedRivals.results["mega-credit-16p-reflow"]?.vslavikDiffPdf;
      const vslavikMsa = parsedRivals.results["msa-reflow-3p-to-4p"]?.vslavikDiffPdf;
      if (vslavikMega?.available && vslavikMsa?.available) {
        headToHeadSummary.vslavikDiffPdf = {
          engine: "vslavik/diff-pdf (pixel)",
          tp: 0,
          fp: 0,
          fn: 0,
          precision: 0,
          recall: 0,
          f1: 0,
          falseCleanDocs: 0,
          scannedGuardPassed: false,
          totalMs: Number(vslavikMega.durationMs ?? 0) + Number(vslavikMsa.durationMs ?? 0),
          vslavikRedPages: Number(vslavikMega.diffOutputPages ?? 0),
        };
      }
    }

    // =========================================================================
    // TRACK 2: Zero-Shot Real Attorney Holdout (Crosby–micro1 RedlineBench CC-BY-4.0)
    // =========================================================================
    let redlineDocs: RedlineBenchDocResult[] = [];
    if (soffice) {
      const rb = await runRedlineBenchHoldout(soffice, rivalPython);
      redlineDocs = rb.docs;
      rivalVersions = { ...rivalVersions, ...rb.rivalVersions };
    }

    // =========================================================================
    // TRACK 3: Unmodified Real Public PDFs (Identity Invariance + Multi-Trial Timings)
    // =========================================================================
    const publicWildDir = join(rootDir, "benchmarks/whitepaper/corpus/public_wild");
    const publicIdentities: Array<{
      name: string;
      file: string;
      pages: number;
      sha256: string;
      medianMs: number;
      p95Ms: number;
      findings: number;
      status: string;
    }> = [];
    const realPublicFiles = [
      "ietf-rfc9114.pdf",
      "bitcoin-whitepaper.pdf",
      "irs-fw9.pdf",
      "arxiv-1706.03762-v1.pdf",
    ];
    for (const fname of realPublicFiles) {
      const full = join(publicWildDir, fname);
      if (!existsSync(full)) continue;
      const bytes = new Uint8Array(readFileSync(full));
      const hash = sha256Hex(bytes);
      const cold = await comparePdfs(bytes, bytes);
      const warmTimes: number[] = [];
      for (let t = 0; t < 5; t++) {
        const t0 = performance.now();
        await comparePdfs(bytes, bytes);
        warmTimes.push(performance.now() - t0);
      }
      publicIdentities.push({
        name: fname,
        file: fname,
        pages: cold.summary.pagesA,
        sha256: hash.slice(0, 16),
        medianMs: Math.round(median(warmTimes)),
        p95Ms: Math.round(p95(warmTimes)),
        findings: cold.findings.length,
        status: cold.status,
      });
      scores.push(scoreDocumentStrict(`track3-identity-${fname}`, [], cold, "OK"));
    }

    let arxivHumanSummary: Record<string, unknown> | null = null;
    const arxivV1Path = join(publicWildDir, "arxiv-1706.03762-v1.pdf");
    const arxivV2Path = join(publicWildDir, "arxiv-1706.03762-v2.pdf");
    if (existsSync(arxivV1Path) && existsSync(arxivV2Path)) {
      const b1 = new Uint8Array(readFileSync(arxivV1Path));
      const b2 = new Uint8Array(readFileSync(arxivV2Path));
      const tCold0 = performance.now();
      const rep = await comparePdfs(b1, b2);
      const coldMs = Math.round(performance.now() - tCold0);
      const warmMs: number[] = [];
      for (let t = 0; t < 5; t++) {
        const t0 = performance.now();
        await comparePdfs(b1, b2);
        warmMs.push(performance.now() - t0);
      }
      arxivHumanSummary = {
        v1Sha256: sha256Hex(b1).slice(0, 16),
        v2Sha256: sha256Hex(b2).slice(0, 16),
        status: rep.status,
        pagesA: rep.summary.pagesA,
        pagesB: rep.summary.pagesB,
        findings: rep.findings.length,
        highRisk: rep.summary.highRiskChanges,
        coldMs,
        warmMedianMs: Math.round(median(warmMs)),
        warmP95Ms: Math.round(p95(warmMs)),
      };
    }

    // Safety & False-Clean Torture Probes (Astra Audit Probes)
    const pDig: PageGeometry = {
      pageIndex: 0,
      width: 612,
      height: 792,
      runs: [makeRun("1.1 Digital contract body text on page 1.", 50, 120)],
      segments: [],
      imageRects: [],
      images: [],
      extractor: "pdfjs",
    };
    const pScan: PageGeometry = {
      pageIndex: 1,
      width: 612,
      height: 792,
      runs: [],
      segments: [],
      imageRects: [{ x0: 0, y0: 0, x1: 612, y1: 792 }],
      images: [{ rect: { x0: 0, y0: 0, x1: 612, y1: 792 }, pixelWidth: 1000, pixelHeight: 1400, lumaGrid: new Array(256).fill(10) }],
      extractor: "pdfjs",
    };
    scores.push(
      scoreDocumentStrict(
        "track1-guard-minority-scanned-annex",
        [],
        compareDocumentGeometries({ pages: [pDig, pScan], extractor: "pdfjs" }, { pages: [pDig, pScan], extractor: "pdfjs" }),
        "PARTIAL",
      ),
    );

    const emptyOcr: PageGeometry = {
      pageIndex: 0,
      width: 612,
      height: 792,
      runs: [],
      segments: [],
      imageRects: [],
      images: [],
      extractor: "tesseract-ocr",
      ocrMetadata: { meanConfidence: 0, lowConfidenceWordCount: 0, droppedWordCount: 5 },
    };
    scores.push(
      scoreDocumentStrict(
        "track1-guard-empty-ocr",
        [],
        compareDocumentGeometries({ pages: [emptyOcr], extractor: "tesseract-ocr" }, { pages: [emptyOcr], extractor: "tesseract-ocr" }),
        "UNREADABLE",
      ),
    );

    const pPayA: PageGeometry = { ...pDig, runs: [makeRun("1.1 Base fee is £10,000.", 50, 120)] };
    const pPayB: PageGeometry = {
      ...pDig,
      runs: [
        makeRun("1.1 Base fee is £10,000.", 50, 120),
        makeRun("1.2 Buyer must pay an additional $5,000,000 fee.", 50, 180),
      ],
    };
    scores.push(
      scoreDocumentStrict(
        "track1-inserted-5m-clause",
        [{ id: "ins-5m", label: "Inserted $5M clause", operation: "INSERT", afterPattern: "5,000,000", pageB: 1, highRisk: true }],
        compareDocumentGeometries({ pages: [pPayA], extractor: "pdfjs" }, { pages: [pPayB], extractor: "pdfjs" }),
        "OK",
      ),
    );

    const makeCapDoc = (cap: string) => ({
      pages: [0, 1, 2].map((idx) => ({
        pageIndex: idx,
        width: 612,
        height: 792,
        runs: [
          makeRun(`CONFIDENTIAL — CAP $${cap}`, 50, 24),
          makeRun(`Clause ${idx + 1}.1 Standard operative agreement text.`, 50, 140),
        ],
        segments: [],
        imageRects: [],
        images: [],
        extractor: "pdfjs" as const,
      })),
      extractor: "pdfjs" as const,
    });
    scores.push(
      scoreDocumentStrict(
        "track1-repeated-margin-cap",
        [{ id: "margin-cap", label: "Margin cap $10k -> $50k", operation: "REPLACE", beforePattern: "10,000", afterPattern: "50,000", pageA: 1, pageB: 1, highRisk: true }],
        compareDocumentGeometries(makeCapDoc("10,000"), makeCapDoc("50,000")),
        "OK",
      ),
    );

    // PowerPoint (.pptx) Structural Diff + Incremental Build-Up Dedup
    const pptxA = buildPptx([
      { title: "Board Summary", bullets: ["ARR target is $12M"], chartVal: 12.0, notes: "Guidance is 74%." },
      { title: "Appendix", bullets: ["Unchanged compliance notes"] },
    ]);
    const pptxB = buildPptx([
      { title: "Board Summary", bullets: ["ARR target is $12M"], chartVal: 14.5, notes: "Guidance is 78%." },
      { title: "Inserted Risk Slide", bullets: ["Contingency reserve $2,000,000"] },
      { title: "Appendix", bullets: ["Unchanged compliance notes"] },
    ]);
    const pptxGt: StrictGroundTruthEdit[] = [
      { id: "ppt-chart", label: "Chart 12 -> 14.5", operation: "REPLACE", beforePattern: "^12$", afterPattern: "14\\.5", pageB: 1, highRisk: true },
      { id: "ppt-notes", label: "Notes 74% -> 78%", operation: "REPLACE", beforePattern: "74%", afterPattern: "78%", pageB: 1, highRisk: true },
      { id: "ppt-ins", label: "Inserted Risk Slide", operation: "SLIDE_INSERT", afterPattern: "2,000,000", pageB: 2, highRisk: true },
    ];
    scores.push(scoreDocumentStrict("track1-pptx-diff", pptxGt, await compareDocuments(pptxA, pptxB)));

    const buildupDeck = buildPptx([
      { title: "Intro", bullets: ["Syllabus"] },
      { title: "Consensus", bullets: ["Step 1: Elect leader"] },
      { title: "Consensus", bullets: ["Step 1: Elect leader", "Step 2: Replicate log"] },
      { title: "Consensus", bullets: ["Step 1: Elect leader", "Step 2: Replicate log", "Step 3: Commit quorum"] },
      { title: "Wrap", bullets: ["Exam 14 Dec 2026"] },
    ]);
    const dedupRes = deduplicatePptx(buildupDeck);

    // =========================================================================
    // TRACK 4: Multi-Scale Latency & Memory Curve (100p / 500p / 1,000p)
    // =========================================================================
    let scaleBench: ScaleBenchSummary | null = null;
    if (!skipScale) {
      scaleBench = await runScaleBenchmark();
    }

    const agg = aggregateStrictScores(scores);
    const scaleMaxRss = scaleBench ? Math.max(...scaleBench.points.map((p) => p.rssMb), 0) : 0;
    const peakRssMb = Math.max(getPeakRssMb(), scaleMaxRss);
    const partialRunReasons: string[] = [];
    if (!soffice) partialRunReasons.push("soffice unavailable (LibreOffice tracks skipped)");
    if (skipScale) partialRunReasons.push("SKIP_SCALE_BENCH=1");
    if (redlineDocs.length === 0) partialRunReasons.push("RedlineBench holdout missing");
    if (publicIdentities.length < 4) partialRunReasons.push("Public wild PDFs incomplete");
    const isPartialRun = partialRunReasons.length > 0;

    const artifact = {
      schemaVersion: "1.0",
      generatedAt: new Date().toISOString(),
      libreOfficeAvailable: Boolean(soffice),
      rivalVersions,
      peakRssMb,
      aggregate: agg,
      headToHead: headToHeadSummary,
      redlineBenchHoldout: redlineDocs,
      dedupCheck: {
        originalSlides: dedupRes.originalSlideCount,
        finalSlides: dedupRes.finalSlideCount,
        removed: dedupRes.removedSlideNumbers,
      },
      publicIdentities,
      arxivHumanRevision: arxivHumanSummary,
      scaleBench,
      perDoc: scores,
    };

    writeFileSync(join(here, "latest_report.json"), `${JSON.stringify(artifact, null, 2)}\n`, "utf8");

    const h2hRows = Object.entries(headToHeadSummary).map(([key, r]) => {
      if (key === "vslavikDiffPdf") {
        return `| ${r.engine} | visual-only (no text findings) | — | — | Reflow flags **${r.vslavikRedPages}/17** pages red | ${r.totalMs} ms |`;
      }
      return `| **${r.engine}** | ${r.tp} / ${r.fp} / ${r.fn} | ${pct(r.precision)} / ${pct(r.recall)} | **${pct(r.f1)}** | ${r.scannedGuardPassed ? "PASS (0 false-clean)" : `FAIL (${r.falseCleanDocs} false-clean)`} | ${r.totalMs} ms |`;
    });

    const rbRows = redlineDocs.map((d) => {
      const pdft = d.rivals.pdftotext;
      const fitz = d.rivals.pymupdf;
      const josh = d.rivals.joshPdfDiff;
      const vsl = d.rivals.vslavikDiffPdf;
      return `| \`${d.scenario}\` | ${d.pagesA}p → ${d.pagesB}p | ${d.attorneyEditedParagraphs} (${d.attorneyAnchorsTotal}) | **${pct(d.soupdiff.anchorRecall)}** (${d.soupdiff.findings} findings, ${d.soupdiff.marginsSuppressed} margins cut, ${d.soupdiff.durationMs}ms) | ${pdft?.available ? `${pct(pdft.anchorRecall)} (${pdft.hunks} hunks, ${pdft.durationMs}ms)` : "—"} | ${fitz?.available ? `${pct(fitz.anchorRecall)} (${fitz.hunks} hunks, ${fitz.durationMs}ms)` : "—"} | ${josh?.available ? `${pct(josh.anchorRecall)} (${josh.hunks} hunks, ${josh.durationMs}ms)` : "—"} | ${vsl?.available ? `${vsl.diffOutputPages} red pages` : "—"} |`;
    });

    const scaleRows = scaleBench
      ? scaleBench.points.map(
          (pt) =>
            `| **${pt.pagesA}p → ${pt.pagesB}p** | ${(pt.bytesB / 1024).toFixed(0)} KB | ${pt.coldMs} ms | **${pt.warmMedianMs} ms** | ${pt.rssMb} MB | ${pt.marginsSuppressed} | ${pt.buriedEditsRecovered}/${pt.buriedEditsTotal} (${pt.findings} total) |`,
        )
      : [];

    const md = [
      "# `soupdiff-bench` v1.0 — Verified Multi-Track Benchmark Report",
      "",
      `> Generated mechanically from \`benchmarks/bench-v1/runBenchV1.ts\` on ${artifact.generatedAt.slice(0, 10)}. Process Peak High-Water RSS: **${peakRssMb} MB**. LibreOffice headless typesetting: **${soffice ? "enabled" : "unavailable"}**.${isPartialRun ? ` **PARTIAL RUN:** ${partialRunReasons.join("; ")}.` : " **FULL 4-TRACK RUN.**"}`,
      "",
      "## Track 1 — Strict 1-to-1 Multi-Format Suite & Head-to-Head OSS Rivals",
      "",
      "Every engine is graded by the same strict 1-to-1 directional + page-localised scorer (`benchmarks/bench-v1/scorer.ts`) on naturally typeset PDFs (LibreOffice + reflowing multi-page contracts + scanned-PDF abstention trap — zero `apply_redactions` overlays).",
      "",
      "| Engine | TP / FP / FN | Precision / Recall | F1 | Scanned-PDF Guard | Total Latency |",
      "|---|---:|---:|---:|---|---:|",
      ...h2hRows,
      "",
      "### Controlled Multi-Format & Safety-Gate Summary (`soupdiff v1.0`)",
      "",
      "| Metric | Value |",
      "|---|---:|",
      `| Controlled cases evaluated | ${agg.docsEvaluated} |`,
      `| Edit Precision / Recall / F1 | ${pct(agg.precision)} / ${pct(agg.recall)} / **${pct(agg.f1)}** (${agg.tp} TP · ${agg.fp} FP · ${agg.fn} FN) |`,
      `| HIGH-Risk Precision / Recall | ${pct(agg.highPrecision)} / ${pct(agg.highRecall)} (${agg.highTp}/${agg.highGt} · ${agg.highFp} HIGH FP) |`,
      `| **False-Clean Rate** (changed/unreadable docs returning OK + 0 findings) | **${pct(agg.falseCleanRate)}** (${agg.falseCleanDocs}/${agg.docsEvaluated}) |`,
      `| Abstention Accuracy (\`PARTIAL\` / \`UNREADABLE\` guards) | **${agg.abstentionCorrect}/${agg.abstentionExpected}** |`,
      `| PPTX Incremental Build-Up Dedup | ${dedupRes.originalSlideCount} → ${dedupRes.finalSlideCount} slides (removed: ${dedupRes.removedSlideNumbers.join(", ")}) |`,
      "",
      ...(redlineDocs.length > 0
        ? [
            "## Track 2 — Zero-Shot Real Attorney Holdout (`Crosby–micro1 RedlineBench`, CC-BY-4.0)",
            "",
            "Unseen real attorney-negotiated SaaS & Professional Services Word contracts (`huggingface.co/datasets/crosbylegal/RedlineBench`) converted cleanly via LibreOffice with **zero per-corpus tuning**. Ground-truth edit anchors are extracted per-occurrence directly from upstream OOXML `<w:ins>` / `<w:del>` Track Changes (including short legal/financial modals & negations such as `not`, `may`, `must`, `no`, and currency codes) and scored with **side-aware localized matching** (`DEL` must match inside a single finding/hunk's `beforeText`; `INS` inside `afterText`; 1-to-1 occurrence consumption). *Scope note: Track 2 grades side-aware recall against open-source baselines only (precision/FP on unlabelled wild prose and commercial tools such as Draftable, Litera, or Word Compare are not graded here).*",
            "",
            "| Scenario | Pages | Attorney Edited Paras (Side-Aware Anchors) | `soupdiff v1.0` Side-Aware Recall (Findings · Margins · Time) | `pdftotext` | `PyMuPDF` | `JoshData/pdf-diff` | `diff-pdf` |",
            "|---|---|---:|---|---|---|---|---|",
            ...rbRows,
            "",
          ]
        : []),
      "## Track 3 — Unmodified Public Wild PDFs (Identity Invariance & Multi-Trial Timings)",
      "",
      "| Public PDF (Untouched Upstream) | Pages | SHA-256 Prefix | Status | Identity Findings | Warm Median | Warm p95 |",
      "|---|---:|---|---|---:|---:|---:|",
      ...publicIdentities.map(
        (p) =>
          `| \`${p.file}\` | ${p.pages} | \`${p.sha256}\` | \`${p.status}\` | ${p.findings} | ${p.medianMs} ms | ${p.p95Ms} ms |`,
      ),
      "",
      ...(arxivHumanSummary
        ? [
            `- **Authentic LaTeX Revision (\`arXiv:1706.03762 v1 → v2\`, ${arxivHumanSummary.pagesA}p → ${arxivHumanSummary.pagesB}p):** Status \`${arxivHumanSummary.status}\`, ${arxivHumanSummary.findings} findings (${arxivHumanSummary.highRisk} HIGH), Cold ${arxivHumanSummary.coldMs} ms · Warm Median **${arxivHumanSummary.warmMedianMs} ms** · Warm p95 ${arxivHumanSummary.warmP95Ms} ms.`,
            "",
          ]
        : []),
      ...(scaleBench
        ? [
            "## Track 4 — Multi-Scale Latency, Memory & Hard Budget Gate (`100p → 1,000p`)",
            "",
            "| Contract Scale | File Size | Cold | Warm Median | Process RSS | Margins Suppressed | Buried Edits Recovered |",
            "|---|---:|---:|---:|---:|---:|---:|",
            ...scaleRows,
            "",
            `- **Hard \`maxPages: 50\` Budget Gate on 1,000-page PDF:** returned \`${scaleBench.budgetGateStatus}\` in **${scaleBench.budgetGateMs} ms** (fail-closed before decoding pages).`,
            "",
          ]
        : []),
    ].join("\n");

    writeFileSync(join(rootDir, "benchmarks/BENCHMARK.md"), `${md}\n`, "utf8");
    console.log(md);

    // Astra #19: Strict per-track gate — fail closed if any required track or score collapses!
    const failedStatus = scores.filter((s) => !s.statusCorrect);
    const scaleFailures = scaleBench
      ? scaleBench.points.filter((p) => p.buriedEditsRecovered < p.buriedEditsTotal || p.status !== "OK")
      : [];
    const h2hSoup = headToHeadSummary.soupdiff;
    const redlineRecallFailed = redlineDocs.some((d) => d.soupdiff.anchorRecall < 0.85);
    const requireFullTracks = process.env.ALLOW_PARTIAL_BENCH !== "1" && !skipScale;

    if (
      agg.falseCleanDocs > 0 ||
      failedStatus.length > 0 ||
      agg.f1 < 0.95 ||
      !h2hSoup ||
      h2hSoup.f1 < 0.95 ||
      !h2hSoup.scannedGuardPassed ||
      dedupRes.finalSlideCount !== 3 ||
      scaleFailures.length > 0 ||
      redlineRecallFailed ||
      (scaleBench && scaleBench.budgetGateStatus !== "BUDGET_EXCEEDED") ||
      (requireFullTracks && (publicIdentities.length < 4 || (soffice && redlineDocs.length === 0)))
    ) {
      console.error("SOUPDIFF_BENCH_V1_GATE_FAILED", {
        falseCleanDocs: agg.falseCleanDocs,
        failedStatus: failedStatus.map((s) => s.docId),
        controlledF1: agg.f1,
        h2hF1: h2hSoup?.f1,
        scaleFailures,
        redlineRecallFailed,
        publicIdentitiesCount: publicIdentities.length,
        redlineDocsCount: redlineDocs.length,
      });
      process.exit(1);
    }
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
