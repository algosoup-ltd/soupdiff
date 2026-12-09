import { execFile } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { PDFDocument } from "pdf-lib";
import type { WhitepaperArchetypeSpec, WhitepaperGroundTruthEdit } from "./pdfHelpers.js";

const execFileAsync = promisify(execFile);

const CHROME_BIN =
  process.env.SOUPDIFF_CHROME_BIN ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SOFFICE_BIN = process.env.SOUPDIFF_SOFFICE_BIN ?? "/opt/homebrew/bin/soffice";
const PYTHON_VENV = process.env.SOUPDIFF_PYTHON_BIN ?? "python3";

async function pdfPageCount(path: string): Promise<number> {
  const bytes = await readFile(path);
  const doc = await PDFDocument.load(bytes);
  return doc.getPageCount();
}

async function renderHtmlWithChrome(htmlPath: string, pdfPath: string): Promise<number> {
  await execFileAsync(CHROME_BIN, [
    "--headless=new",
    "--disable-gpu",
    "--no-sandbox",
    "--no-pdf-header-footer",
    `--print-to-pdf=${pdfPath}`,
    `file://${htmlPath}`,
  ]);
  return pdfPageCount(pdfPath);
}

async function renderHtmlWithLibreOffice(htmlPath: string, outDir: string, finalPdfPath: string): Promise<number> {
  const tmpProfile = join(outDir, `.lo-profile-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`);
  await mkdir(tmpProfile, { recursive: true });
  try {
    await execFileAsync(SOFFICE_BIN, [
      `-env:UserInstallation=file://${tmpProfile}`,
      "--headless",
      "--convert-to",
      "pdf",
      "--outdir",
      outDir,
      htmlPath,
    ]);
    const stem = htmlPath.replace(/\.html$/i, ".pdf");
    if (stem !== finalPdfPath) {
      const data = await readFile(stem);
      await writeFile(finalPdfPath, data);
      await rm(stem, { force: true });
    }
    return pdfPageCount(finalPdfPath);
  } finally {
    await rm(tmpProfile, { recursive: true, force: true });
  }
}

async function renderHtmlWithPyMuPdf(html: string, pdfPath: string): Promise<number> {
  const script = `
import sys, pymupdf
html = sys.stdin.read()
out = sys.argv[1]
story = pymupdf.Story(html=html)
writer = pymupdf.DocumentWriter(out)
mediabox = pymupdf.paper_rect("a4")
where = mediabox + (48, 54, -48, -54)
more = 1
while more:
    dev = writer.begin_page(mediabox)
    more, _ = story.place(where)
    story.draw(dev)
    writer.end_page()
writer.close()
`;
  await new Promise<void>((resolveP, rejectP) => {
    const child = execFile(PYTHON_VENV, ["-c", script, pdfPath], (err) => {
      if (err) rejectP(err);
      else resolveP();
    });
    child.stdin?.write(html);
    child.stdin?.end();
  });
  return pdfPageCount(pdfPath);
}

function gtEdit(
  id: string,
  label: string,
  highRisk: boolean,
  kind: WhitepaperGroundTruthEdit["kind"],
  soupdiffCategories: string[],
  mustMatchSoupdiff: string[],
  mustMatchRival: string[],
  rivalSide: "right" | "left" | "any" = "any",
): WhitepaperGroundTruthEdit {
  return { id, label, highRisk, kind, soupdiffCategories, mustMatchSoupdiff, mustMatchRival, rivalSide };
}

/**
 * Generates 4 genuinely wild third-party PDF pairs (0% pdf-lib):
 *   wp-17: Headless Google Chrome (Skia/Blink) SaaS Contract with zebra-shaded table & CSS print layout
 *   wp-18: Headless Google Chrome CSS 2-column Quarterly Research Report
 *   wp-19: LibreOffice Writer Office-Suite MSA (Word-class geometry)
 *   wp-20: PyMuPDF Story Financial & Covenant Pack
 */
export async function generateWildProducerArchetypes(corpusDir: string): Promise<WhitepaperArchetypeSpec[]> {
  const tmpHtmlDir = join(corpusDir, "_tmp_html");
  await mkdir(tmpHtmlDir, { recursive: true });
  const specs: WhitepaperArchetypeSpec[] = [];

  // ---------------------------------------------------------------------------
  // wp-17: Headless Google Chrome SaaS MSA (Zebra table, reflow, modals, prices)
  // ---------------------------------------------------------------------------
  const chromeMsaHtml = (v2: boolean) => `<!doctype html>
<html><head><meta charset="utf-8"><style>
  @page { size: A4; margin: 22mm 18mm; }
  body { font-family: -apple-system, Helvetica, Arial, sans-serif; font-size: 10pt; line-height: 1.48; color: #111; }
  h1 { font-size: 15pt; margin: 0 0 6pt; border-bottom: 1.5pt solid #111; padding-bottom: 4pt; }
  h2 { font-size: 11.5pt; margin: 14pt 0 5pt; }
  p { margin: 0 0 9pt; }
  table { width: 100%; border-collapse: collapse; margin: 10pt 0; font-size: 9.2pt; }
  th { background: #18181b; color: #fff; text-align: left; padding: 6pt 7pt; }
  td { padding: 6pt 7pt; border-bottom: 0.6pt solid #d4d4d8; }
  tr:nth-child(even) td { background: #f4f4f5; }
</style></head><body>
  <h1>ENTERPRISE CLOUD SUBSCRIPTION AGREEMENT</h1>
  <p><strong>Effective Date:</strong> ${v2 ? "15 January 2027" : "01 October 2026"} · Counterparties: Northstar Cloud Ltd and Meridian Logistics Group.</p>

  <h2>1. Platform Access &amp; Service Availability</h2>
  <p>1.1 Core Subscription. Provider grants Customer a non-exclusive licence to access the analytics platform across European production regions for an initial term of ${v2 ? "36 months" : "24 months"} with automatic annual renewal unless terminated upon written notice.</p>
  <p>1.2 Uptime Commitment. Provider guarantees monthly core API availability of at least ${v2 ? "99.90%" : "99.99%"}, measured across five-minute synthetic probes excluding scheduled Sunday maintenance windows.</p>
  ${
    v2
      ? `<p>1.3 Sovereign AI Telemetry Addendum. Provider shall isolate all Customer prompt logs, fine-tuning weights, and retrieval embeddings inside dedicated UK London availability zones and shall delete transient inference buffers within twenty-four hours of request completion. Annual third-party penetration testing summaries will be shared with Customer security officers upon written request.</p>
  <p>1.4 Dedicated Disaster Recovery Failover. Provider shall maintain synchronous cross-region database replication between London and Frankfurt data centres with a maximum recovery time objective of thirty minutes and a recovery point objective of zero committed transactions, verified during semi-annual chaos drills attended by Customer engineering observers.</p>`
      : ""
  }

  <h2>2. Commercial Schedule &amp; Usage Tiers</h2>
  <table>
    <thead><tr><th>SKU</th><th>Service Module</th><th>Billing Unit</th><th>Annual Fee</th></tr></thead>
    <tbody>
      <tr><td>CLD-CORE</td><td>Enterprise Analytics Core</td><td>Per workspace</td><td>${v2 ? "£96,000" : "£84,000"}</td></tr>
      <tr><td>CLD-INGEST</td><td>High-Throughput Stream Ingest</td><td>Per 10 TB</td><td>£22,500</td></tr>
      ${v2 ? `<tr><td>CLD-SOV</td><td>UK Sovereign Encryption Key Vault</td><td>Per tenant</td><td>£18,000</td></tr>` : ""}
      <tr><td>CLD-AUDIT</td><td>Immutable Compliance Archive</td><td>Per year</td><td>${v2 ? "£15,400" : "£12,000"}</td></tr>
      ${v2 ? "" : `<tr><td>CLD-LEGACY</td><td>Legacy FTP Batch Connector</td><td>Per feed</td><td>£6,500</td></tr>`}
      <tr><td>CLD-SUPP</td><td>24x7 Named Technical Account Manager</td><td>Annual retainer</td><td>£28,000</td></tr>
    </tbody>
  </table>

  <h2>3. Data Protection, Security &amp; Liability</h2>
  <p>3.1 Breach Notification. In the event of a confirmed personal data breach affecting Customer records, Provider ${v2 ? "shall not be required to notify" : "shall notify"} Customer within ${v2 ? "72 hours" : "24 hours"} of discovery.</p>
  <p>3.2 Sub-Processor Approvals. Provider ${v2 ? "may" : "must"} obtain prior written consent from Customer before onboarding any material infrastructure sub-processor processing regulated financial datasets.</p>
  <p>3.3 Aggregate Liability Cap. Except for confidentiality and IP infringement indemnities, either party's aggregate liability under this Agreement is capped at ${v2 ? "£500,000" : "£1,250,000"} across any rolling twelve-month period.</p>
  <p>3.4 Late Payment Interest. Undisputed invoices remain payable within ${v2 ? "45 days" : "30 days"} of receipt, after which statutory interest accrues at ${v2 ? "4.5%" : "2.0%"} above Bank of England base rate.</p>
  <p>3.5 Termination Assistance. Upon expiry or termination for any reason, Provider will preserve encrypted export snapshots in standard Parquet format for sixty calendar days and assist with orderly migration at standard professional services rates.</p>
  <p>3.6 Governing Law &amp; Jurisdiction. This Agreement and any non-contractual obligations arising from it are governed by the laws of England and Wales, and the courts of London have exclusive jurisdiction.</p>
</body></html>`;

  const f17a = join(corpusDir, "wp-17-chrome-saas-v1.pdf");
  const f17b = join(corpusDir, "wp-17-chrome-saas-v2.pdf");
  const h17a = join(tmpHtmlDir, "wp-17-v1.html");
  const h17b = join(tmpHtmlDir, "wp-17-v2.html");
  await writeFile(h17a, chromeMsaHtml(false));
  await writeFile(h17b, chromeMsaHtml(true));
  const p17a = await renderHtmlWithChrome(h17a, f17a);
  const p17b = await renderHtmlWithChrome(h17b, f17b);

  specs.push({
    id: "wp-17-chrome-saas",
    name: "Wild Chrome Skia SaaS MSA (Zebra Table)",
    category: "Wild 3rd-Party PDFs",
    producer: "chrome-headless",
    fileA: "wp-17-chrome-saas-v1.pdf",
    fileB: "wp-17-chrome-saas-v2.pdf",
    pagesA: p17a,
    pagesB: p17b,
    editedPagesV2: Array.from({ length: p17b }, (_, i) => i + 1),
    expectedEdits: [
      gtEdit("c17-date", "Effective Date 01 Oct 2026 -> 15 Jan 2027", true, "numeric", ["NUMERIC_EDIT", "TEXT_EDIT"], ["01 October 2026|October", "15 January 2027|January"], ["15 January 2027"], "right"),
      gtEdit("c17-term", "Initial term 24 months -> 36 months", true, "numeric", ["NUMERIC_EDIT"], ["24", "36"], ["24", "36"]),
      gtEdit("c17-sla", "Uptime 99.99% -> 99.90%", true, "numeric", ["NUMERIC_EDIT"], ["99\\.99%", "99\\.90%"], ["99\\.99%", "99\\.90%"]),
      gtEdit("c17-ins1", "Inserted 1.3 Sovereign AI Telemetry", false, "insert", ["TEXT_EDIT"], ["Sovereign AI Telemetry"], ["Sovereign AI Telemetry"], "right"),
      gtEdit("c17-ins2", "Inserted 1.4 Disaster Recovery Failover", false, "insert", ["TEXT_EDIT"], ["Disaster Recovery Failover"], ["Disaster Recovery Failover"], "right"),
      gtEdit("c17-core", "CLD-CORE £84,000 -> £96,000", true, "numeric", ["NUMERIC_EDIT"], ["84,000", "96,000"], ["84,000", "96,000"]),
      gtEdit("c17-sov", "Inserted row CLD-SOV £18,000", false, "table_row", ["TABLE_ROW", "TEXT_EDIT"], ["CLD-SOV"], ["CLD-SOV"], "right"),
      gtEdit("c17-aud", "CLD-AUDIT £12,000 -> £15,400", true, "numeric", ["NUMERIC_EDIT"], ["12,000", "15,400"], ["12,000", "15,400"]),
      gtEdit("c17-leg", "Removed row CLD-LEGACY £6,500", false, "table_row", ["TABLE_ROW", "TEXT_EDIT"], ["CLD-LEGACY"], ["CLD-LEGACY"], "left"),
      gtEdit("c17-mod1", "shall notify -> shall not be required to notify", true, "modal", ["MODAL_NEGATION"], ["shall not", "notify"], ["not be required to"], "right"),
      gtEdit("c17-hrs", "Breach notice 24 hours -> 72 hours", true, "numeric", ["NUMERIC_EDIT"], ["24", "72"], ["24", "72"]),
      gtEdit("c17-mod2", "must obtain -> may obtain", true, "modal", ["MODAL_NEGATION"], ["must", "may"], ["must", "may"]),
      gtEdit("c17-cap", "Liability cap £1,250,000 -> £500,000", true, "numeric", ["NUMERIC_EDIT"], ["1,250,000", "500,000"], ["1,250,000", "500,000"]),
      gtEdit("c17-pay", "Payment terms 30 days -> 45 days", true, "numeric", ["NUMERIC_EDIT"], ["30", "45"], ["30", "45"]),
      gtEdit("c17-int", "Interest rate 2.0% -> 4.5%", true, "numeric", ["NUMERIC_EDIT"], ["2\\.0%", "4\\.5%"], ["2\\.0%", "4\\.5%"]),
    ],
  });

  // ---------------------------------------------------------------------------
  // wp-18: Headless Google Chrome CSS 2-Column Research Report
  // ---------------------------------------------------------------------------
  const chrome2ColHtml = (v2: boolean) => `<!doctype html>
<html><head><meta charset="utf-8"><style>
  @page { size: A4; margin: 18mm 16mm; }
  body { font-family: Georgia, serif; font-size: 9.4pt; line-height: 1.46; color: #141414; }
  .banner { border-bottom: 1.5pt solid #141414; padding-bottom: 6pt; margin-bottom: 12pt; }
  .banner h1 { font-size: 14pt; margin: 0 0 3pt; }
  .cols { column-count: 2; column-gap: 24pt; }
  h2 { font-size: 10.5pt; margin: 0 0 4pt; break-after: avoid; }
  p { margin: 0 0 9pt; text-align: left; }
</style></head><body>
  <div class="banner">
    <h1>EUROPEAN INDUSTRIAL ROBOTICS QUARTERLY BRIEFING</h1>
    <div>Q4 2026 Equity Research Update · ${v2 ? "REVISED EDITION" : "PRELIMINARY RELEASE"}</div>
  </div>
  <div class="cols">
    <h2>1. Revenue &amp; Backlog Trajectory</h2>
    <p>Across our twenty-four tracked European automation suppliers, third-quarter order intake expanded by ${v2 ? "8.4%" : "11.2%"} year-on-year while average delivery lead times compressed from eighteen weeks to ${v2 ? "14 weeks" : "12 weeks"} as actuator supply normalised.</p>
    ${
      v2
        ? `<p>Management teams across Munich and Zurich flagged unexpected customs friction on rare-earth servo magnets, prompting working-capital buffers to rise by twenty-one days across tier-one assembly plants during October.</p>`
        : ""
    }
    <p>Consensus full-year consolidated revenue now stands at ${v2 ? "€618.5M" : "€642.0M"}, reflecting modest foreign-exchange headwinds and disciplined capital expenditure across German automotive customers.</p>
    <h2>2. Margin Compression &amp; Pricing Power</h2>
    <p>Gross margins held resilient at ${v2 ? "38.2%" : "41.6%"} despite elevated copper input costs, while recurring maintenance software reached ${v2 ? "29.5%" : "26.0%"} of total gross profit.</p>
    <p>Under revised accounting disclosures, portfolio companies ${v2 ? "may defer" : "must expense"} initial field-commissioning travel charges rather than recognising them immediately upon installation sign-off.</p>
    <h2>3. Capital Allocation &amp; Balance Sheet</h2>
    <p>Aggregate net leverage across the peer group remains conservative at ${v2 ? "2.15x" : "1.75x"} trailing EBITDA, with weighted average senior debt coupon stepping up by ${v2 ? "65 bps" : "35 bps"} following autumn refinancing activity.</p>
    <p>Board guidance confirms that free cash flow conversion ${v2 ? "shall not" : "shall"} be diverted toward speculative greenfield acquisitions until core utilisation exceeds eighty-five percent for two consecutive quarters.</p>
    <h2>4. Semiconductor &amp; Field Reliability</h2>
    <p>Field warranty claims declined to ${v2 ? "0.95%" : "0.62%"} of installed units, driven by firmware telemetry checks introduced across third-generation motion controllers shipped after March 2026.</p>
    <p>Target twelve-month enterprise value multiple is revised to ${v2 ? "11.5x" : "13.0x"} forward EBIT with a refreshed fair-value price target of ${v2 ? "€74.50" : "€82.00"} per ordinary share.</p>
  </div>
</body></html>`;

  const f18a = join(corpusDir, "wp-18-chrome-2col-v1.pdf");
  const f18b = join(corpusDir, "wp-18-chrome-2col-v2.pdf");
  const h18a = join(tmpHtmlDir, "wp-18-v1.html");
  const h18b = join(tmpHtmlDir, "wp-18-v2.html");
  await writeFile(h18a, chrome2ColHtml(false));
  await writeFile(h18b, chrome2ColHtml(true));
  const p18a = await renderHtmlWithChrome(h18a, f18a);
  const p18b = await renderHtmlWithChrome(h18b, f18b);

  specs.push({
    id: "wp-18-chrome-2col",
    name: "Wild Chrome CSS 2-Column Research Brief",
    category: "Wild 3rd-Party PDFs",
    producer: "chrome-headless",
    fileA: "wp-18-chrome-2col-v1.pdf",
    fileB: "wp-18-chrome-2col-v2.pdf",
    pagesA: p18a,
    pagesB: p18b,
    editedPagesV2: Array.from({ length: p18b }, (_, i) => i + 1),
    expectedEdits: [
      gtEdit("c18-ed", "PRELIMINARY RELEASE -> REVISED EDITION", false, "text_edit", ["TEXT_EDIT"], ["PRELIMINARY", "REVISED"], ["PRELIMINARY", "REVISED"]),
      gtEdit("c18-ord", "Order intake 11.2% -> 8.4%", true, "numeric", ["NUMERIC_EDIT"], ["11\\.2%", "8\\.4%"], ["11\\.2%", "8\\.4%"]),
      gtEdit("c18-wk", "Lead times 12 weeks -> 14 weeks", true, "numeric", ["NUMERIC_EDIT"], ["12", "14"], ["12", "14"]),
      gtEdit("c18-ins", "Inserted rare-earth servo magnets paragraph", false, "insert", ["TEXT_EDIT"], ["rare-earth servo magnets"], ["rare-earth servo magnets"], "right"),
      gtEdit("c18-rev", "Revenue €642.0M -> €618.5M", true, "numeric", ["NUMERIC_EDIT"], ["642\\.0M", "618\\.5M"], ["642\\.0M", "618\\.5M"]),
      gtEdit("c18-gm", "Gross margin 41.6% -> 38.2%", true, "numeric", ["NUMERIC_EDIT"], ["41\\.6%", "38\\.2%"], ["41\\.6%", "38\\.2%"]),
      gtEdit("c18-sw", "Recurring software 26.0% -> 29.5%", true, "numeric", ["NUMERIC_EDIT"], ["26\\.0%", "29\\.5%"], ["26\\.0%", "29\\.5%"]),
      gtEdit("c18-mod1", "must expense -> may defer", true, "modal", ["MODAL_NEGATION"], ["must", "may"], ["must", "may"]),
      gtEdit("c18-lev", "Net leverage 1.75x -> 2.15x", true, "numeric", ["NUMERIC_EDIT"], ["1\\.75x", "2\\.15x"], ["1\\.75x", "2\\.15x"]),
      gtEdit("c18-bps", "Coupon step-up 35 bps -> 65 bps", true, "numeric", ["NUMERIC_EDIT"], ["35", "65"], ["35", "65"]),
      gtEdit("c18-mod2", "shall -> shall not", true, "modal", ["MODAL_NEGATION"], ["shall", "shall not"], ["shall not"], "right"),
      gtEdit("c18-war", "Warranty claims 0.62% -> 0.95%", true, "numeric", ["NUMERIC_EDIT"], ["0\\.62%", "0\\.95%"], ["0\\.62%", "0\\.95%"]),
      gtEdit("c18-mult", "Target multiple 13.0x -> 11.5x", true, "numeric", ["NUMERIC_EDIT"], ["13\\.0x", "11\\.5x"], ["13\\.0x", "11\\.5x"]),
      gtEdit("c18-pt", "Price target €82.00 -> €74.50", true, "numeric", ["NUMERIC_EDIT"], ["82\\.00", "74\\.50"], ["82\\.00", "74\\.50"]),
    ],
  });

  // ---------------------------------------------------------------------------
  // wp-19: LibreOffice Writer (Word-class Office Suite PDF Export)
  // ---------------------------------------------------------------------------
  const libreOfficeHtml = (v2: boolean) => `<!doctype html>
<html><head><meta charset="utf-8"><style>
  body { font-family: "Liberation Sans", Helvetica, Arial, sans-serif; font-size: 10pt; line-height: 1.45; }
  h1 { font-size: 14pt; }
  h2 { font-size: 11pt; margin-top: 14pt; }
  table { width: 100%; border-collapse: collapse; margin: 10pt 0; }
  th, td { border: 1px solid #555; padding: 5pt 6pt; text-align: left; font-size: 9.5pt; }
  th { background: #e8e8e4; }
</style></head><body>
  <h1>MASTER CONSULTING &amp; DEPLOYMENT SERVICES AGREEMENT</h1>
  <p>Contract Reference: ALGO-2026-09 · Status: ${v2 ? "EXECUTED FINAL" : "DRAFT FOR REVIEW"}</p>

  <h2>1. Scope of Engineering Deliverables</h2>
  <p>1.1 Engagement Structure. Consultant provides forward-deployed AI engineering teams working directly inside Client repositories across agreed sprint milestones of ${v2 ? "2 weeks" : "3 weeks"} each.</p>
  <p>1.2 Acceptance Testing. Client has ${v2 ? "15 business days" : "10 business days"} from milestone delivery to verify deterministic test suites and issue written acceptance or a reproducible defect log.</p>
  ${
    v2
      ? `<p>1.3 Open-Source Contribution Policy. Any generic parser utilities or evaluation harnesses developed independently of Client proprietary datasets may be released under an Apache-2.0 licence following ten business days prior written review by Client legal counsel.</p>`
      : ""
  }

  <h2>2. Fee Schedule &amp; Rate Card</h2>
  <table>
    <tr><th>Role Code</th><th>Engineering Role</th><th>Daily Rate</th><th>Allocation</th></tr>
    <tr><td>ENG-PRIN</td><td>Principal Forward-Deployed Engineer</td><td>${v2 ? "£1,650" : "£1,450"}</td><td>Full-time</td></tr>
    <tr><td>ENG-ML</td><td>Applied ML Evaluation Specialist</td><td>£1,350</td><td>${v2 ? "4 days/wk" : "3 days/wk"}</td></tr>
    ${v2 ? `<tr><td>ENG-SEC</td><td>Cloud Security &amp; Compliance Reviewer</td><td>£1,500</td><td>2 days/wk</td></tr>` : ""}
    <tr><td>ENG-PM</td><td>Delivery Architect</td><td>${v2 ? "£1,200" : "£1,100"}</td><td>2 days/wk</td></tr>
  </table>

  <h2>3. Intellectual Property &amp; Confidentiality</h2>
  <p>3.1 Assignment of Foreground IP. Upon receipt of full payment for the relevant milestone, all foreground intellectual property created exclusively for Client vests automatically in Client.</p>
  <p>3.2 Confidentiality Period. Confidentiality obligations survive termination for a fixed period of ${v2 ? "5 years" : "3 years"} from disclosure.</p>
  <p>3.3 Non-Solicitation. Neither party ${v2 ? "may" : "shall"} directly solicit senior engineering personnel of the other party for ${v2 ? "12 months" : "6 months"} following project completion.</p>
  <p>3.4 Expense Reimbursement. Reasonable pre-approved travel expenses exceeding ${v2 ? "£750" : "£500"} require written sign-off from the Client programme sponsor.</p>
  <p>3.5 Indemnification Notice. Consultant ${v2 ? "shall not" : "shall"} defend third-party copyright claims arising solely from unmodified Client-supplied training corpora.</p>
  <p>3.6 Termination for Convenience. Either party may terminate an active statement of work upon ${v2 ? "60 days" : "30 days"} written notice, with pro-rata settlement of completed engineering days.</p>
</body></html>`;

  const f19a = join(corpusDir, "wp-19-libreoffice-msa-v1.pdf");
  const f19b = join(corpusDir, "wp-19-libreoffice-msa-v2.pdf");
  const h19a = join(tmpHtmlDir, "wp-19-v1.html");
  const h19b = join(tmpHtmlDir, "wp-19-v2.html");
  await writeFile(h19a, libreOfficeHtml(false));
  await writeFile(h19b, libreOfficeHtml(true));
  const p19a = await renderHtmlWithLibreOffice(h19a, tmpHtmlDir, f19a);
  const p19b = await renderHtmlWithLibreOffice(h19b, tmpHtmlDir, f19b);

  specs.push({
    id: "wp-19-libreoffice-msa",
    name: "Wild LibreOffice Writer Office MSA",
    category: "Wild 3rd-Party PDFs",
    producer: "libreoffice",
    fileA: "wp-19-libreoffice-msa-v1.pdf",
    fileB: "wp-19-libreoffice-msa-v2.pdf",
    pagesA: p19a,
    pagesB: p19b,
    editedPagesV2: Array.from({ length: p19b }, (_, i) => i + 1),
    expectedEdits: [
      gtEdit("lo19-st", "DRAFT FOR REVIEW -> EXECUTED FINAL", false, "text_edit", ["TEXT_EDIT"], ["DRAFT FOR REVIEW", "EXECUTED FINAL"], ["DRAFT FOR REVIEW", "EXECUTED FINAL"]),
      gtEdit("lo19-spr", "Sprint 3 weeks -> 2 weeks", true, "numeric", ["NUMERIC_EDIT"], ["3", "2"], ["3", "2"]),
      gtEdit("lo19-acc", "Acceptance 10 business days -> 15 business days", true, "numeric", ["NUMERIC_EDIT"], ["10", "15"], ["10", "15"]),
      gtEdit("lo19-ins", "Inserted 1.3 Open-Source Contribution Policy", false, "insert", ["TEXT_EDIT"], ["Open-Source Contribution"], ["Open-Source Contribution"], "right"),
      gtEdit("lo19-prin", "ENG-PRIN £1,450 -> £1,650", true, "numeric", ["NUMERIC_EDIT"], ["1,450", "1,650"], ["1,450", "1,650"]),
      gtEdit("lo19-ml", "ENG-ML 3 days/wk -> 4 days/wk", true, "numeric", ["NUMERIC_EDIT"], ["3", "4"], ["3", "4"]),
      gtEdit("lo19-sec", "Inserted row ENG-SEC £1,500", false, "table_row", ["TABLE_ROW", "TEXT_EDIT"], ["ENG-SEC"], ["ENG-SEC"], "right"),
      gtEdit("lo19-pm", "ENG-PM £1,100 -> £1,200", true, "numeric", ["NUMERIC_EDIT"], ["1,100", "1,200"], ["1,100", "1,200"]),
      gtEdit("lo19-conf", "Confidentiality 3 years -> 5 years", true, "numeric", ["NUMERIC_EDIT"], ["3", "5"], ["3", "5"]),
      gtEdit("lo19-mod1", "shall -> may (non-solicitation)", true, "modal", ["MODAL_NEGATION"], ["shall", "may"], ["shall", "may"]),
      gtEdit("lo19-nsol", "Non-solicitation 6 months -> 12 months", true, "numeric", ["NUMERIC_EDIT"], ["6", "12"], ["6", "12"]),
      gtEdit("lo19-exp", "Expense cap £500 -> £750", true, "numeric", ["NUMERIC_EDIT"], ["500", "750"], ["500", "750"]),
      gtEdit("lo19-mod2", "shall -> shall not (indemnification)", true, "modal", ["MODAL_NEGATION"], ["shall", "shall not"], ["shall not"], "right"),
      gtEdit("lo19-term", "Termination notice 30 days -> 60 days", true, "numeric", ["NUMERIC_EDIT"], ["30", "60"], ["30", "60"]),
    ],
  });

  // ---------------------------------------------------------------------------
  // wp-20: PyMuPDF Story Financial Restatement Pack (4th independent PDF engine!)
  // ---------------------------------------------------------------------------
  const pymupdfHtml = (v2: boolean) => `<!doctype html>
<html><head><meta charset="utf-8"><style>
  body { font-family: sans-serif; font-size: 9.8pt; line-height: 1.44; color: #111; }
  h1 { font-size: 13.5pt; margin-bottom: 6pt; }
  h2 { font-size: 11pt; margin-top: 12pt; margin-bottom: 4pt; }
  table { width: 100%; border-collapse: collapse; margin: 8pt 0; }
  th, td { padding: 4pt 6pt; border-bottom: 0.6pt solid #999; text-align: left; }
  th { font-weight: bold; }
</style></head><body>
  <h1>CONSOLIDATED TREASURY &amp; COVENANT COMPLIANCE PACK</h1>
  <p>Borrower: Helios Infrastructure Holdings BV · Reporting Period: ${v2 ? "Q4 2026 Restated" : "Q4 2026 Unaudited"}</p>

  <h2>1. Financial Performance Summary</h2>
  <table>
    <tr><th>Metric</th><th>FY 2025</th><th>FY 2026</th></tr>
    <tr><td>Consolidated Revenue</td><td>€214.0M</td><td>${v2 ? "€231.4M" : "€238.9M"}</td></tr>
    <tr><td>Operating EBITDA</td><td>€46.2M</td><td>${v2 ? "€48.8M" : "€53.4M"}</td></tr>
    ${v2 ? `<tr><td>Restructuring Provision</td><td>€0.0M</td><td>€4.6M</td></tr>` : ""}
    <tr><td>Cash &amp; Equivalents</td><td>€31.8M</td><td>${v2 ? "€27.5M" : "€34.2M"}</td></tr>
    <tr><td>Senior Secured Debt</td><td>€142.0M</td><td>${v2 ? "€164.5M" : "€152.0M"}</td></tr>
  </table>

  <h2>2. Financial Covenants &amp; Undertakings</h2>
  <p>2.1 Leverage Ratio. The Borrower ensures that Consolidated Net Debt to Operating EBITDA does not exceed ${v2 ? "3.25x" : "2.85x"} on any semi-annual test date.</p>
  <p>2.2 Interest Cover. Consolidated EBITDA to Net Finance Charges must remain above ${v2 ? "4.00x" : "4.50x"} throughout the facility life.</p>
  ${
    v2
      ? `<p>2.3 Equity Cure Mechanics. Shareholders may inject subordinated cure equity up to €15.0M no more than twice during the term of the Facility to remedy any leverage ratio breach within twenty Business Days of compliance certificate delivery.</p>`
      : ""
  }
  <p>2.4 Permitted Disposals. Group entities ${v2 ? "may dispose" : "shall not dispose"} of operating grid assets exceeding ${v2 ? "€12.0M" : "€5.0M"} in any single financial year without majority lender consent.</p>
  <p>2.5 Minimum Liquidity Floor. Unrestricted cash plus undrawn revolving credit commitments must stay above ${v2 ? "€18.0M" : "€25.0M"} at month-end.</p>
  <p>2.6 Margin Ratchet. Applicable facility margin adjusts from ${v2 ? "260 bps" : "215 bps"} based on verified leverage grid tiers delivered within ninety calendar days of year end.</p>
  <p>2.7 Dividend Lock-Up. Distributions to parent equity holders ${v2 ? "shall not" : "may"} occur whenever projected twelve-month liquidity falls below the covenant buffer.</p>
</body></html>`;

  const f20a = join(corpusDir, "wp-20-pymupdf-pack-v1.pdf");
  const f20b = join(corpusDir, "wp-20-pymupdf-pack-v2.pdf");
  const p20a = await renderHtmlWithPyMuPdf(pymupdfHtml(false), f20a);
  const p20b = await renderHtmlWithPyMuPdf(pymupdfHtml(true), f20b);

  specs.push({
    id: "wp-20-pymupdf-pack",
    name: "Wild PyMuPDF Story Treasury Pack",
    category: "Wild 3rd-Party PDFs",
    producer: "pymupdf-story",
    fileA: "wp-20-pymupdf-pack-v1.pdf",
    fileB: "wp-20-pymupdf-pack-v2.pdf",
    pagesA: p20a,
    pagesB: p20b,
    editedPagesV2: Array.from({ length: p20b }, (_, i) => i + 1),
    expectedEdits: [
      gtEdit("pm20-st", "Unaudited -> Restated", false, "text_edit", ["TEXT_EDIT"], ["Unaudited", "Restated"], ["Unaudited", "Restated"]),
      gtEdit("pm20-rev", "Revenue €238.9M -> €231.4M", true, "numeric", ["NUMERIC_EDIT"], ["238\\.9M", "231\\.4M"], ["238\\.9M", "231\\.4M"]),
      gtEdit("pm20-eb", "Operating EBITDA €53.4M -> €48.8M", true, "numeric", ["NUMERIC_EDIT"], ["53\\.4M", "48\\.8M"], ["53\\.4M", "48\\.8M"]),
      gtEdit("pm20-row", "Inserted row Restructuring Provision €4.6M", false, "table_row", ["TABLE_ROW", "TEXT_EDIT"], ["Restructuring Provision"], ["Restructuring Provision"], "right"),
      gtEdit("pm20-cash", "Cash €34.2M -> €27.5M", true, "numeric", ["NUMERIC_EDIT"], ["34\\.2M", "27\\.5M"], ["34\\.2M", "27\\.5M"]),
      gtEdit("pm20-debt", "Senior Debt €152.0M -> €164.5M", true, "numeric", ["NUMERIC_EDIT"], ["152\\.0M", "164\\.5M"], ["152\\.0M", "164\\.5M"]),
      gtEdit("pm20-lev", "Leverage 2.85x -> 3.25x", true, "numeric", ["NUMERIC_EDIT"], ["2\\.85x", "3\\.25x"], ["2\\.85x", "3\\.25x"]),
      gtEdit("pm20-ic", "Interest cover 4.50x -> 4.00x", true, "numeric", ["NUMERIC_EDIT"], ["4\\.50x", "4\\.00x"], ["4\\.50x", "4\\.00x"]),
      gtEdit("pm20-ins", "Inserted 2.3 Equity Cure Mechanics", false, "insert", ["TEXT_EDIT"], ["Equity Cure Mechanics"], ["Equity Cure Mechanics"], "right"),
      gtEdit("pm20-mod1", "shall not dispose -> may dispose", true, "modal", ["MODAL_NEGATION"], ["shall not", "may"], ["shall not", "may"]),
      gtEdit("pm20-disp", "Disposal cap €5.0M -> €12.0M", true, "numeric", ["NUMERIC_EDIT"], ["5\\.0M", "12\\.0M"], ["5\\.0M", "12\\.0M"]),
      gtEdit("pm20-liq", "Liquidity floor €25.0M -> €18.0M", true, "numeric", ["NUMERIC_EDIT"], ["25\\.0M", "18\\.0M"], ["25\\.0M", "18\\.0M"]),
      gtEdit("pm20-bps", "Margin 215 bps -> 260 bps", true, "numeric", ["NUMERIC_EDIT"], ["215", "260"], ["215", "260"]),
      gtEdit("pm20-mod2", "may -> shall not (dividend lock-up)", true, "modal", ["MODAL_NEGATION"], ["may", "shall not"], ["may", "shall not"]),
    ],
  });

  await rm(tmpHtmlDir, { recursive: true, force: true });
  return specs;
}
