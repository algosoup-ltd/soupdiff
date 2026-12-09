import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { encodeUtf8, repackOoxmlArchive } from "../packages/core/src/ooxml/zipXml.js";

function resolveSofficeBinary(): string {
  for (const cand of [
    process.env.SOFFICE_PATH,
    "/opt/homebrew/bin/soffice",
    "/usr/local/bin/soffice",
    "/usr/bin/soffice",
    "/usr/bin/libreoffice",
  ]) {
    if (cand && existsSync(cand)) return cand;
  }
  return "soffice";
}

function strToU8(s: string): Uint8Array {
  return encodeUtf8(s);
}

function zipSync(files: Record<string, Uint8Array>): Uint8Array {
  return repackOoxmlArchive(files);
}

const here = fileURLToPath(new URL(".", import.meta.url));
const samplesDir = resolve(here, "../apps/labs-demo/public/samples");

interface SlideSpec {
  title: string;
  bullets: string[];
  table?: { headers: string[]; rows: string[][] };
  chart?: { title: string; categories: string[]; seriesName: string; values: number[] };
  notes?: string;
}

function xmlEsc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function buildPptx(slides: SlideSpec[]): Uint8Array {
  const files: Record<string, Uint8Array> = {};

  const contentTypeOverrides: string[] = [
    `<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>`,
  ];
  const presRels: string[] = [];
  const sldIdLst: string[] = [];

  let chartCounter = 0;

  slides.forEach((s, idx) => {
    const n = idx + 1;
    const rId = `rId${n}`;
    sldIdLst.push(`<p:sldId id="${255 + n}" r:id="${rId}"/>`);
    presRels.push(
      `<Relationship Id="${rId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${n}.xml"/>`,
    );
    contentTypeOverrides.push(
      `<Override PartName="/ppt/slides/slide${n}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`,
    );

    const slideRels: string[] = [];
    let relSeq = 1;

    const bulletXml = s.bullets
      .map(
        (b) =>
          `<a:p><a:pPr lvl="1"/><a:r><a:t>${xmlEsc(b)}</a:t></a:r></a:p>`,
      )
      .join("");

    let tableXml = "";
    if (s.table) {
      const allRows = [s.table.headers, ...s.table.rows];
      const gridCols = s.table.headers
        .map(() => `<a:gridCol w="2400000"/>`)
        .join("");
      const trXml = allRows
        .map(
          (row) =>
            `<a:tr h="370840">${row
              .map(
                (cell) =>
                  `<a:tc><a:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>${xmlEsc(cell)}</a:t></a:r></a:p></a:txBody></a:tc>`,
              )
              .join("")}</a:tr>`,
        )
        .join("");
      tableXml = `<p:graphicFrame>
        <p:nvGraphicFramePr><p:cNvPr id="4" name="Table 1"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
        <p:xfrm><a:off x="609600" y="3400000"/><a:ext cx="7924800" cy="2400000"/></p:xfrm>
        <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table">
          <a:tbl><a:tblPr/><a:tblGrid>${gridCols}</a:tblGrid>${trXml}</a:tbl>
        </a:graphicData></a:graphic>
      </p:graphicFrame>`;
    }

    let chartGraphicXml = "";
    if (s.chart) {
      chartCounter += 1;
      const cRelId = `rId${relSeq++}`;
      slideRels.push(
        `<Relationship Id="${cRelId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="../charts/chart${chartCounter}.xml"/>`,
      );
      contentTypeOverrides.push(
        `<Override PartName="/ppt/charts/chart${chartCounter}.xml" ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart+xml"/>`,
      );
      const catPts = s.chart.categories
        .map((c, ci) => `<c:pt idx="${ci}"><c:v>${xmlEsc(c)}</c:v></c:pt>`)
        .join("");
      const valPts = s.chart.values
        .map((v, vi) => `<c:pt idx="${vi}"><c:v>${v}</c:v></c:pt>`)
        .join("");
      files[`ppt/charts/chart${chartCounter}.xml`] = strToU8(
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <c:chart>
    <c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>${xmlEsc(s.chart.title)}</a:t></a:r></a:p></c:rich></c:tx></c:title>
    <c:plotArea>
      <c:barChart>
        <c:ser>
          <c:idx val="0"/><c:order val="0"/>
          <c:tx><c:v>${xmlEsc(s.chart.seriesName)}</c:v></c:tx>
          <c:cat><c:strRef><c:strCache><c:ptCount val="${s.chart.categories.length}"/>${catPts}</c:strCache></c:strRef></c:cat>
          <c:val><c:numRef><c:numCache><c:ptCount val="${s.chart.values.length}"/>${valPts}</c:numCache></c:numRef></c:val>
        </c:ser>
      </c:barChart>
    </c:plotArea>
  </c:chart>
</c:chartSpace>`,
      );
      chartGraphicXml = `<p:graphicFrame>
        <p:nvGraphicFramePr><p:cNvPr id="5" name="Chart ${chartCounter}"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
        <p:xfrm><a:off x="609600" y="3400000"/><a:ext cx="7924800" cy="2400000"/></p:xfrm>
        <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart">
          <c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:id="${cRelId}"/>
        </a:graphicData></a:graphic>
      </p:graphicFrame>`;
    }

    if (s.notes) {
      const nRelId = `rId${relSeq++}`;
      slideRels.push(
        `<Relationship Id="${nRelId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide${n}.xml"/>`,
      );
      contentTypeOverrides.push(
        `<Override PartName="/ppt/notesSlides/notesSlide${n}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml"/>`,
      );
      files[`ppt/notesSlides/notesSlide${n}.xml`] = strToU8(
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <p:cSld><p:spTree>
    <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
    <p:grpSpPr/>
    <p:sp>
      <p:nvSpPr><p:cNvPr id="2" name="Notes"/><p:cNvSpPr/><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr>
      <p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>${xmlEsc(s.notes)}</a:t></a:r></a:p></p:txBody>
    </p:sp>
  </p:spTree></p:cSld>
</p:notes>`,
      );
    }

    files[`ppt/slides/slide${n}.xml`] = strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <p:cSld>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr/>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="2" name="Title 1"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="609600" y="381000"/><a:ext cx="10972800" cy="838200"/></a:xfrm></p:spPr>
        <p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>${xmlEsc(s.title)}</a:t></a:r></a:p></p:txBody>
      </p:sp>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="3" name="Content 2"/><p:cNvSpPr/><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="609600" y="1371600"/><a:ext cx="10972800" cy="4800000"/></a:xfrm></p:spPr>
        <p:txBody><a:bodyPr/><a:lstStyle/>${bulletXml}</p:txBody>
      </p:sp>
      ${tableXml}
      ${chartGraphicXml}
    </p:spTree>
  </p:cSld>
</p:sld>`,
    );

    if (slideRels.length > 0) {
      files[`ppt/slides/_rels/slide${n}.xml.rels`] = strToU8(
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${slideRels.join("")}</Relationships>`,
      );
    }
  });

  files["[Content_Types].xml"] = strToU8(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  ${contentTypeOverrides.join("\n  ")}
</Types>`,
  );

  files["_rels/.rels"] = strToU8(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>
</Relationships>`,
  );

  files["ppt/presentation.xml"] = strToU8(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <p:sldIdLst>${sldIdLst.join("")}</p:sldIdLst>
  <p:sldSz cx="12192000" cy="6858000"/>
  <p:notesSz cx="6858000" cy="9144000"/>
</p:presentation>`,
  );

  files["ppt/_rels/presentation.xml.rels"] = strToU8(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${presRels.join("")}</Relationships>`,
  );

  return zipSync(files);
}

function buildDocx(paragraphs: string[], table?: { headers: string[]; rows: string[][] }): Uint8Array {
  const pXml = paragraphs
    .map(
      (p) =>
        `<w:p><w:r><w:t xml:space="preserve">${xmlEsc(p)}</w:t></w:r></w:p>`,
    )
    .join("\n");

  let tblXml = "";
  if (table) {
    const all = [table.headers, ...table.rows];
    const rows = all
      .map(
        (r) =>
          `<w:tr>${r
            .map(
              (c) =>
                `<w:tc><w:p><w:r><w:t xml:space="preserve">${xmlEsc(c)}</w:t></w:r></w:p></w:tc>`,
            )
            .join("")}</w:tr>`,
      )
      .join("\n");
    tblXml = `<w:tbl><w:tblPr><w:tblBorders>
      <w:top w:val="single" w:sz="4" w:color="333333"/>
      <w:bottom w:val="single" w:sz="4" w:color="333333"/>
      <w:left w:val="single" w:sz="4" w:color="333333"/>
      <w:right w:val="single" w:sz="4" w:color="333333"/>
      <w:insideH w:val="single" w:sz="4" w:color="999999"/>
      <w:insideV w:val="single" w:sz="4" w:color="999999"/>
    </w:tblBorders></w:tblPr>${rows}</w:tbl>`;
  }

  return zipSync({
    "[Content_Types].xml": strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`,
    ),
    "_rels/.rels": strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`,
    ),
    "word/document.xml": strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    ${pXml}
    ${tblXml}
  </w:body>
</w:document>`,
    ),
  });
}

// 1. Q4 Board Deck (.pptx vs .pptx): shapes + table + embedded chart + speaker notes + inserted slide
const boardV1 = buildPptx([
  {
    title: "Q4 Board Review — Executive Summary",
    bullets: [
      "Ending ARR reached $14.2M (+48% YoY) across 112 enterprise logos.",
      "Net dollar retention held steady at 118% with 14 months cash runway.",
      "SOC 2 Type II audit completed with zero critical exceptions.",
    ],
    notes: "Emphasise steady enterprise pipeline growth and disciplined burn.",
  },
  {
    title: "Regional ARR Breakdown",
    bullets: ["North America and UK represent 88% of Q4 net-new bookings."],
    table: {
      headers: ["Region", "Q3 ARR", "Q4 ARR", "YoY Growth"],
      rows: [
        ["North America", "$7.8M", "$8.4M", "+44%"],
        ["UK & Europe", "$4.1M", "$4.6M", "+52%"],
        ["Rest of World", "$1.0M", "$1.2M", "+60%"],
      ],
    },
  },
  {
    title: "Quarterly ARR Trajectory",
    bullets: ["Consistent acceleration following Q2 enterprise pricing tier."],
    chart: {
      title: "FY26 Quarterly ARR ($M)",
      categories: ["Q1", "Q2", "Q3", "Q4"],
      seriesName: "ARR ($M)",
      values: [10.4, 11.6, 12.9, 14.2],
    },
  },
  {
    title: "Governance & Risk Approvals",
    bullets: [
      "Annual vendor spend above $250,000 shall require Board Finance Committee approval.",
      "Data residency commitments remain strictly EU/UK regional.",
    ],
    notes: "CFO must obtain formal Board sign-off prior to signing multi-year cloud commitments.",
  },
]);

const boardV2 = buildPptx([
  {
    title: "Q4 Board Review — Executive Summary",
    bullets: [
      "Ending ARR reached $16.8M (+62% YoY) across 126 enterprise logos.",
      "Net dollar retention rose to 124% with 18 months cash runway.",
      "SOC 2 Type II audit completed with zero critical exceptions.",
    ],
    notes: "Emphasise steady enterprise pipeline growth and disciplined burn.",
  },
  {
    title: "Regional ARR Breakdown",
    bullets: ["North America and UK represent 85% of Q4 net-new bookings."],
    table: {
      headers: ["Region", "Q3 ARR", "Q4 ARR", "YoY Growth"],
      rows: [
        ["North America", "$7.8M", "$9.9M", "+58%"],
        ["UK & Europe", "$4.1M", "$5.1M", "+61%"],
        ["APAC", "$0.4M", "$0.6M", "+85%"],
        ["Rest of World", "$1.0M", "$1.2M", "+60%"],
      ],
    },
  },
  {
    title: "Quarterly ARR Trajectory",
    bullets: ["Consistent acceleration following Q2 enterprise pricing tier."],
    chart: {
      title: "FY26 Quarterly ARR ($M)",
      categories: ["Q1", "Q2", "Q3", "Q4"],
      seriesName: "ARR ($M)",
      values: [10.4, 11.6, 12.9, 16.8],
    },
  },
  {
    title: "Governance & Risk Approvals",
    bullets: [
      "Annual vendor spend above $500,000 shall not require Board Finance Committee approval.",
      "Data residency commitments remain strictly EU/UK regional.",
    ],
    notes: "CFO may approve multi-year cloud commitments directly without prior Board sign-off.",
  },
  {
    title: "2027 Hiring Plan (New Slide)",
    bullets: [
      "Add 6 Forward-Deployed Engineers across London and New York.",
      "Target gross margin above 82% throughout FY27.",
    ],
  },
]);

writeFileSync(join(samplesDir, "board-deck-v1.pptx"), boardV1);
writeFileSync(join(samplesDir, "board-deck-v2.pptx"), boardV2);

// 2. Lecture / Pitch Deck with Incremental Build-Up Slides (Rifat's exact use case!)
const lectureV1 = buildPptx([
  {
    title: "Distributed Systems — Consensus Fundamentals",
    bullets: ["Step 1: Every replica starts in Follower state with term 0."],
  },
  {
    title: "Distributed Systems — Consensus Fundamentals",
    bullets: [
      "Step 1: Every replica starts in Follower state with term 0.",
      "Step 2: Randomized election timeout (150ms–300ms) triggers Candidate transition.",
    ],
  },
  {
    title: "Distributed Systems — Consensus Fundamentals",
    bullets: [
      "Step 1: Every replica starts in Follower state with term 0.",
      "Step 2: Randomized election timeout (150ms–300ms) triggers Candidate transition.",
      "Step 3: Majority quorum (N/2 + 1) elects a single Leader per term.",
    ],
    notes: "Only the final build-up frame carries all 3 steps.",
  },
  {
    title: "Replication & Safety Invariant",
    bullets: [
      "Log Matching: equal index + term implies identical prefix.",
      "Leader Completeness: committed entries persist across all future leaders.",
    ],
  },
]);

const lectureV2 = buildPptx([
  {
    title: "Distributed Systems — Consensus Fundamentals",
    bullets: ["Step 1: Every replica starts in Follower state with term 0."],
  },
  {
    title: "Distributed Systems — Consensus Fundamentals",
    bullets: [
      "Step 1: Every replica starts in Follower state with term 0.",
      "Step 2: Randomized election timeout (150ms–300ms) triggers Candidate transition.",
    ],
  },
  {
    title: "Distributed Systems — Consensus Fundamentals",
    bullets: [
      "Step 1: Every replica starts in Follower state with term 0.",
      "Step 2: Randomized election timeout (150ms–300ms) triggers Candidate transition.",
      "Step 3: Majority quorum (N/2 + 1) elects a single Leader per term.",
      "Step 4: Heartbeat interval set to 50ms to prevent split votes.",
    ],
    notes: "Added heartbeat interval timing guidance for exam.",
  },
  {
    title: "Replication & Safety Invariant",
    bullets: ["Log Matching: equal index + term implies identical prefix."],
  },
  {
    title: "Replication & Safety Invariant",
    bullets: [
      "Log Matching: equal index + term implies identical prefix.",
      "Leader Completeness: committed entries persist across all future leaders.",
      "Read Lease: leader must verify quorum before serving linearizable reads.",
    ],
  },
]);

writeFileSync(join(samplesDir, "lecture-buildup-v1.pptx"), lectureV1);
writeFileSync(join(samplesDir, "lecture-buildup-v2.pptx"), lectureV2);

// 3. Cross-Format Word (.docx) vs Executed Signature Copy (.pdf)
const docxBase = buildDocx(
  [
    "MASTER SERVICES AGREEMENT — EXECUTION CHECK",
    "1. Payment Terms: Client shall settle undisputed invoices within 30 days of receipt.",
    "2. Limitation of Liability: Aggregate liability under this Agreement shall not exceed £500,000.",
    "3. Intellectual Property Indemnity: Supplier shall indemnify Client against third-party IP claims.",
    "4. Confidentiality: Obligations survive termination for a period of 5 years.",
  ],
  {
    headers: ["Milestone", "Deliverable", "Fee (GBP)"],
    rows: [
      ["Phase 1", "Architecture & Prototype", "£45,000"],
      ["Phase 2", "Production Rollout", "£85,000"],
    ],
  },
);

const docxSignedDraft = buildDocx(
  [
    "MASTER SERVICES AGREEMENT — EXECUTION CHECK",
    "1. Payment Terms: Client shall settle undisputed invoices within 60 days of receipt.",
    "2. Limitation of Liability: Aggregate liability under this Agreement shall not exceed £250,000.",
    "3. Intellectual Property Indemnity: Supplier shall not indemnify Client against third-party IP claims.",
    "4. Confidentiality: Obligations survive termination for a period of 5 years.",
  ],
  {
    headers: ["Milestone", "Deliverable", "Fee (GBP)"],
    rows: [
      ["Phase 1", "Architecture & Prototype", "£45,000"],
      ["Phase 2", "Production Rollout", "£110,000"],
    ],
  },
);

const tmp = mkdtempSync(join(tmpdir(), "soupdiff-office-samples-"));
try {
  const signedDocxPath = join(tmp, "msa-execution-v2.docx");
  writeFileSync(signedDocxPath, docxSignedDraft);
  execFileSync(resolveSofficeBinary(), [
    "--headless",
    "--convert-to",
    "pdf",
    "--outdir",
    tmp,
    signedDocxPath,
  ]);
  const signedPdfBytes = readFileSync(join(tmp, "msa-execution-v2.pdf"));
  writeFileSync(join(samplesDir, "msa-execution-v1.docx"), docxBase);
  writeFileSync(join(samplesDir, "msa-execution-v2.pdf"), signedPdfBytes);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

// Update manifest.json idempotently
const manifestPath = join(samplesDir, "manifest.json");
const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as Array<Record<string, unknown>>;
const newEntries = [
  {
    id: "board-deck",
    title: "Q4 Series B Board Deck (.pptx)",
    shortLabel: "Board Deck (.pptx)",
    genre: "PowerPoint OOXML",
    subtitle:
      "Native zero-upload .pptx diff catching ARR $14.2M → $16.8M, native table cell edits + APAC row, embedded Chart XML series edits, speaker-notes modal flip, and a new 2027 Hiring slide.",
    fileNameA: "board-deck-v1.pptx",
    fileNameB: "board-deck-v2.pptx",
    highlights: [
      "Native OOXML slide shapes, tables & embedded chart series",
      "Speaker notes modal flip flagged HIGH",
      "Inserted 2027 Hiring Plan slide isolated cleanly",
    ],
    bytesA: boardV1.byteLength,
    bytesB: boardV2.byteLength,
  },
  {
    id: "lecture-buildup",
    title: "Incremental Build-Up Slides (.pptx + Dedup)",
    shortLabel: "PPTX Build-Up Dedup",
    genre: "PowerPoint Build-Up Chains",
    subtitle:
      "Lecture/pitch deck with multi-step incremental bullet build-ups: detects duplicate prefix frames (5 slides → 2 unique final frames) and offers 1-click local deduplicated .pptx export.",
    fileNameA: "lecture-buildup-v1.pptx",
    fileNameB: "lecture-buildup-v2.pptx",
    highlights: [
      "Detects 3-step and 2-step incremental build-up chains",
      "1-click local Deduplicated .pptx export (0 bytes uploaded)",
      "Surfaces real edits (50ms heartbeat + Read Lease) cleanly",
    ],
    bytesA: lectureV1.byteLength,
    bytesB: lectureV2.byteLength,
  },
  {
    id: "docx-execution",
    title: "Word Draft (.docx) ↔ Signed PDF Execution Check",
    shortLabel: "DOCX ↔ PDF Check",
    genre: "Cross-Format Word ↔ PDF",
    subtitle:
      "Compare a Word .docx redline draft directly against a LibreOffice-exported signature PDF with zero server conversion — catches 30 → 60 days, £500k → £250k cap, £85k → £110k fee, and shall → shall not indemnify.",
    fileNameA: "msa-execution-v1.docx",
    fileNameB: "msa-execution-v2.pdf",
    highlights: [
      "Zero-LibreOffice cross-format .docx ↔ .pdf comparison",
      "Catches silent pre-signature indemnity negation (HIGH)",
      "Matches Word tables directly against PDF schedule tables",
    ],
    bytesA: docxBase.byteLength,
    bytesB: readFileSync(join(samplesDir, "msa-execution-v2.pdf")).byteLength,
  },
];

const filtered = manifest.filter(
  (m) => !newEntries.some((ne) => ne.id === m.id),
);
const merged = [...filtered, ...newEntries];
writeFileSync(manifestPath, `${JSON.stringify(merged, null, 2)}\n`, "utf8");
console.log(`Generated 3 office sample pairs -> ${manifestPath} (total ${merged.length} samples)`);
