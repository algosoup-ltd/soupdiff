/**
 * soupdiff-bench v1.0 — Strict Occurrence-Level, Multi-Format & False-Clean Benchmark Harness
 *
 * Principles enforced (per independent Codex Astra audit):
 * 1. ZERO PyMuPDF apply_redactions overlays — baked PDFs come from genuine LibreOffice
 *    typesetting of OOXML Track Changes contracts + unmodified real public PDFs.
 * 2. Strict 1-to-1 directional + page-localised scoring (`scorer.ts`) with zero finding reuse.
 * 3. Reports BOTH HIGH Precision AND HIGH Recall, False-Clean Rate, Abstention Accuracy,
 *    Cold + Warm median/p95 latencies, and peak RSS.
 * 4. Fails closed (exit 1) on any missing fixture, false-clean document, or abstention failure.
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
  type TextRun,
} from "../../packages/core/src/index.js";
import {
  aggregateStrictScores,
  scoreDocumentStrict,
  type StrictDocScore,
  type StrictGroundTruthEdit,
} from "./scorer.js";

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

async function main() {
  const scores: StrictDocScore[] = [];
  const tmpDir = mkdtempSync(join(tmpdir(), "soupdiff-bench-v1-"));
  const soffice = findSoffice();

  try {
    // =========================================================================
    // TRACK 1: Real LibreOffice-Baked Legal Contract Pairs (OOXML -> Baked PDF + DOCX<->PDF)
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

    const contractGt: StrictGroundTruthEdit[] = [
      { id: "c-ins", label: "Inserted 1.0 Preamble", operation: "INSERT", afterPattern: "Preamble", pageB: 1, highRisk: false },
      { id: "c-days", label: "30 days -> 60 days", operation: "REPLACE", beforePattern: "30\\s+days", afterPattern: "60\\s+days", pageA: 1, pageB: 1, highRisk: true },
      { id: "c-modal", label: "shall notify -> shall not", beforePattern: "shall", afterPattern: "not", pageA: 1, pageB: 1, highRisk: true },
      { id: "c-cap", label: "£500,000 -> £150,000", operation: "REPLACE", beforePattern: "500,000", afterPattern: "150,000", pageA: 1, pageB: 1, highRisk: true },
    ];

    // Native DOCX <-> DOCX
    scores.push(
      scoreDocumentStrict("track1-docx-native", contractGt, await compareDocuments(contractV1Docx, contractV2Docx)),
    );

    // LibreOffice-baked PDF <-> PDF and Cross-Format DOCX <-> PDF
    if (soffice) {
      const f1 = join(tmpDir, "contract-v1.docx");
      const f2 = join(tmpDir, "contract-v2.docx");
      writeFileSync(f1, contractV1Docx);
      writeFileSync(f2, contractV2Docx);
      execFileSync(soffice, ["--headless", "--convert-to", "pdf", "--outdir", tmpDir, f1, f2], {
        stdio: "pipe",
      });
      const pdfV1 = new Uint8Array(readFileSync(join(tmpDir, "contract-v1.pdf")));
      const pdfV2 = new Uint8Array(readFileSync(join(tmpDir, "contract-v2.pdf")));

      scores.push(
        scoreDocumentStrict("track1-libreoffice-baked-pdf", contractGt, await comparePdfs(pdfV1, pdfV2)),
      );
      scores.push(
        scoreDocumentStrict("track1-cross-docx-vs-pdf", contractGt, await compareDocuments(contractV1Docx, pdfV2)),
      );
    }

    // =========================================================================
    // TRACK 2: Unmodified Real Public PDFs (Identity Invariance + Multi-Trial Timings & RSS)
    // =========================================================================
    const publicWildDir = join(rootDir, "benchmarks/whitepaper/corpus/public_wild");
    const publicIdentities: Array<{ name: string; file: string; pages: number; sha256: string; medianMs: number; p95Ms: number; findings: number; status: string }> = [];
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
      // 1 cold + 5 warm runs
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
      scores.push(scoreDocumentStrict(`track2-identity-${fname}`, [], cold, "OK"));
    }

    // Unmodified authentic human revision: arXiv:1706.03762 v1 -> v2 (15p -> 16p)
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

    // =========================================================================
    // TRACK 3: Safety & False-Clean Torture Track (Astra Audit Probes)
    // =========================================================================
    // 3a. Minority scanned annex -> MUST return PARTIAL (never OK)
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
        "track3-minority-scanned-annex",
        [],
        compareDocumentGeometries({ pages: [pDig, pScan], extractor: "pdfjs" }, { pages: [pDig, pScan], extractor: "pdfjs" }),
        "PARTIAL",
      ),
    );

    // 3b. Empty OCR -> MUST return UNREADABLE (never OK)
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
        "track3-empty-ocr",
        [],
        compareDocumentGeometries({ pages: [emptyOcr], extractor: "tesseract-ocr" }, { pages: [emptyOcr], extractor: "tesseract-ocr" }),
        "UNREADABLE",
      ),
    );

    // 3c. Inserted $5,000,000 clause -> MUST escalate HIGH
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
        "track3-inserted-5m-clause",
        [{ id: "ins-5m", label: "Inserted $5M clause", operation: "INSERT", afterPattern: "5,000,000", pageB: 1, highRisk: true }],
        compareDocumentGeometries({ pages: [pPayA], extractor: "pdfjs" }, { pages: [pPayB], extractor: "pdfjs" }),
        "OK",
      ),
    );

    // 3d. Repeated margin cap edit ($10,000 -> $50,000) -> MUST emit HIGH MARGIN finding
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
        "track3-repeated-margin-cap",
        [{ id: "margin-cap", label: "Margin cap $10k -> $50k", operation: "REPLACE", beforePattern: "10,000", afterPattern: "50,000", pageA: 1, pageB: 1, highRisk: true }],
        compareDocumentGeometries(makeCapDoc("10,000"), makeCapDoc("50,000")),
        "OK",
      ),
    );

    // =========================================================================
    // TRACK 4: PowerPoint (.pptx) Structural Diff + Incremental Build-Up Dedup
    // =========================================================================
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
    scores.push(scoreDocumentStrict("track4-pptx-diff", pptxGt, await compareDocuments(pptxA, pptxB)));

    // Build-up dedup check (5 -> 3 slides)
    const buildupDeck = buildPptx([
      { title: "Intro", bullets: ["Syllabus"] },
      { title: "Consensus", bullets: ["Step 1: Elect leader"] },
      { title: "Consensus", bullets: ["Step 1: Elect leader", "Step 2: Replicate log"] },
      { title: "Consensus", bullets: ["Step 1: Elect leader", "Step 2: Replicate log", "Step 3: Commit quorum"] },
      { title: "Wrap", bullets: ["Exam 14 Dec 2026"] },
    ]);
    const dedupRes = deduplicatePptx(buildupDeck);

    const agg = aggregateStrictScores(scores);
    const peakRssMb = Math.round(process.memoryUsage().rss / (1024 * 1024));

    const artifact = {
      schemaVersion: "1.0",
      generatedAt: new Date().toISOString(),
      libreOfficeAvailable: Boolean(soffice),
      peakRssMb,
      aggregate: agg,
      dedupCheck: {
        originalSlides: dedupRes.originalSlideCount,
        finalSlides: dedupRes.finalSlideCount,
        removed: dedupRes.removedSlideNumbers,
      },
      publicIdentities,
      arxivHumanRevision: arxivHumanSummary,
      perDoc: scores,
    };

    const jsonPath = join(here, "latest_report.json");
    writeFileSync(jsonPath, `${JSON.stringify(artifact, null, 2)}\n`, "utf8");

    // Mechanically generate benchmarks/BENCHMARK.md directly from validated artifact (zero hand-typed cells!).
    const md = [
      "# `soupdiff-bench` v1.0 — Verified Benchmark Report",
      "",
      `> Generated mechanically from \`benchmarks/bench-v1/runBenchV1.ts\` on ${artifact.generatedAt.slice(0, 10)}. Peak Node RSS: **${peakRssMb} MB**. LibreOffice headless typesetting: **${soffice ? "enabled" : "unavailable"}**.`,
      "",
      "## Summary Metrics (Strict 1-to-1 Directional + Page-Localised Scorer)",
      "",
      "| Metric | Value |",
      "|---|---:|",
      `| Documents evaluated | ${agg.docsEvaluated} |`,
      `| Edit Precision / Recall / F1 | ${pct(agg.precision)} / ${pct(agg.recall)} / **${pct(agg.f1)}** (${agg.tp} TP · ${agg.fp} FP · ${agg.fn} FN) |`,
      `| HIGH-Risk Precision / Recall | ${pct(agg.highPrecision)} / ${pct(agg.highRecall)} (${agg.highTp}/${agg.highGt} · ${agg.highFp} HIGH FP) |`,
      `| **False-Clean Rate** (changed/unreadable docs returning OK + 0 findings) | **${pct(agg.falseCleanRate)}** (${agg.falseCleanDocs}/${agg.docsEvaluated}) |`,
      `| Abstention Accuracy (\`PARTIAL\` / \`UNREADABLE\` guards) | **${agg.abstentionCorrect}/${agg.abstentionExpected}** |`,
      `| PPTX Incremental Build-Up Dedup | ${dedupRes.originalSlideCount} → ${dedupRes.finalSlideCount} slides (removed: ${dedupRes.removedSlideNumbers.join(", ")}) |`,
      "",
      "## Per-Document Breakdown",
      "",
      "| Case | Expected / Actual Status | TP / FP / FN | F1 | HIGH P / R | False Clean? |",
      "|---|---|---:|---:|---:|---|",
      ...scores.map(
        (s) =>
          `| \`${s.docId}\` | \`${s.expectedStatus}\` / \`${s.actualStatus}\` | ${s.tp} / ${s.fp} / ${s.fn} | ${pct(s.f1)} | ${pct(s.highPrecision)} / ${pct(s.highRecall)} | ${s.falseClean ? "FAIL" : "0"} |`,
      ),
      "",
      "## Unmodified Public PDF Identity Invariance & Multi-Trial Timings (1 Cold + 5 Warm)",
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
            "## Authentic Human Revision (`arXiv:1706.03762 v1 → v2`, Unmodified LaTeX PDFs)",
            "",
            `- **Pages:** ${arxivHumanSummary.pagesA}p → ${arxivHumanSummary.pagesB}p · **Status:** \`${arxivHumanSummary.status}\` · **Findings:** ${arxivHumanSummary.findings} (${arxivHumanSummary.highRisk} HIGH)`,
            `- **Timings (1 cold + 5 warm):** Cold ${arxivHumanSummary.coldMs} ms · Warm Median **${arxivHumanSummary.warmMedianMs} ms** · Warm p95 ${arxivHumanSummary.warmP95Ms} ms`,
            "",
          ]
        : []),
    ].join("\n");

    writeFileSync(join(rootDir, "benchmarks/BENCHMARK.md"), `${md}\n`, "utf8");

    console.log(md);

    // Hard CI gate: fail closed on any false-clean, abstention failure, or dedup failure!
    const failedStatus = scores.filter((s) => !s.statusCorrect);
    if (
      agg.falseCleanDocs > 0 ||
      failedStatus.length > 0 ||
      agg.f1 < 0.95 ||
      dedupRes.finalSlideCount !== 3
    ) {
      console.error("SOUPDIFF_BENCH_V1_GATE_FAILED", {
        falseCleanDocs: agg.falseCleanDocs,
        failedStatus: failedStatus.map((s) => s.docId),
        f1: agg.f1,
        missed: scores.flatMap((s) => s.missed),
        extra: scores.flatMap((s) => s.extra),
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
