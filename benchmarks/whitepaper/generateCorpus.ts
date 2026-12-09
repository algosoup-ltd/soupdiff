import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { rgb } from "pdf-lib";
import {
  addNewPage,
  createLayoutCtx,
  drawBorderedTable,
  drawBorderlessTable,
  drawHeading,
  drawParagraph,
  finalizeDoc,
  makePng,
  wrapWords,
  type WhitepaperArchetypeSpec,
  type WhitepaperGroundTruthEdit,
} from "./pdfHelpers.js";
import { generateWildProducerArchetypes } from "./generateWildProducers.js";

function gt(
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

function fillerParagraph(section: string, idx: number): string {
  const topics = [
    "quality assurance logs, batch serialisation records, and incoming metallurgical certificates across all European fulfilment sites",
    "quarterly operational resilience reviews, redundant power switching tests, and ISO 27001 access control attestations",
    "scheduled maintenance calendars, preventive calibration routines, and spare-part buffer replenishment protocols",
    "standard invoicing reconciliation procedures, electronic purchase-order validation, and delivery dock scheduling",
    "environmental compliance reporting, packaging recycling targets, and freight carrier safety certifications",
  ];
  return `${section}.${idx} Standard Operational Provision ${idx}. Both parties maintain documented audit trails covering ${topics[(idx - 1) % topics.length]!} in accordance with industry best practice and applicable statutory guidance throughout the commercial term.`;
}

async function savePair(
  dir: string,
  stem: string,
  a: { bytes: Uint8Array; pages: number },
  b: { bytes: Uint8Array; pages: number },
): Promise<{ fileA: string; fileB: string; pagesA: number; pagesB: number }> {
  const fileA = `${stem}-v1.pdf`;
  const fileB = `${stem}-v2.pdf`;
  await writeFile(join(dir, fileA), a.bytes);
  await writeFile(join(dir, fileB), b.bytes);
  return { fileA, fileB, pagesA: a.pages, pagesB: b.pages };
}

/**
 * Generates a whitepaper-grade 24-archetype, 320+-mutation benchmark corpus across
 * 4 independent PDF producers (pdf-lib, Headless Chrome, LibreOffice, PyMuPDF)
 * plus a 1p -> 4p -> 16p -> 50p -> 100p scale stress curve.
 */
async function main(): Promise<void> {
  const corpusDir = resolve("benchmarks/whitepaper/corpus");
  await mkdir(corpusDir, { recursive: true });
  const specs: WhitepaperArchetypeSpec[] = [];

  // =========================================================================
  // CATEGORY A: LEGAL & CONTRACT REDLINES (6 archetypes, ~87 edits)
  // =========================================================================

  // wp-01: Heavy Legal MSA Reflow (4p -> 6p, 18 edits)
  {
    const buildMsa = async (v2: boolean) => {
      const ctx = await createLayoutCtx({
        headerText: "MASTER SUPPLY AGREEMENT — ALDERBROOK & VECTRA INDUSTRIAL",
        footerPrefix: "CONFIDENTIAL · LEGAL EXECUTION DRAFT",
      });
      drawHeading(ctx, `MASTER SUPPLY AGREEMENT — ${v2 ? "COUNTERPARTY REDLINE" : "BASELINE EXECUTION"}`, 13);
      drawParagraph(ctx, `1.1 Term. This Agreement remains effective for an initial period of ${v2 ? "48 months" : "36 months"} with automatic renewal unless terminated on ${v2 ? "90 days" : "60 days"} written notice.`);
      drawParagraph(ctx, `1.2 Exclusivity. Supplier grants Buyer an ${v2 ? "non-exclusive" : "exclusive"} licence to integrate precision actuator assemblies across UK and EEA manufacturing lines.`);
      if (v2) {
        drawParagraph(ctx, "1.3 Data Residency Addendum. Supplier shall store all Buyer CAD files, quality telemetry, and batch traceability records strictly inside sovereign UK or EEA data centres and conduct annual SOC 2 Type II audits.");
        drawParagraph(ctx, "1.4 AI Governance & Model Isolation. Supplier shall not train any shared machine-learning model upon Buyer proprietary inspection imagery or tolerance curves without prior written board consent.");
        drawParagraph(ctx, "1.5 Supply-Chain Sub-Tier Disclosure. Supplier must publish a quarterly bill-of-materials origin ledger identifying every tier-two semiconductor foundry and alloy smelter supporting Buyer orders.");
      }
      for (let i = 1; i <= 7; i++) drawParagraph(ctx, fillerParagraph("2", i));
      if (!v2) {
        drawParagraph(ctx, "3.2 Warranty Settlement. Supplier shall settle any undisputed invoice credit or warranty claim within 30 days of written notice, subject to an annual liability cap of £2,000,000.");
      }
      for (let i = 1; i <= 6; i++) drawParagraph(ctx, fillerParagraph("4", i));
      drawParagraph(ctx, `5.1 Incident Escalation. Following any material supply-chain cyber incident, Supplier ${v2 ? "shall not" : "shall"} notify Buyer within ${v2 ? "72 hours" : "24 hours"} of initial triage.`);
      drawParagraph(ctx, `5.2 Audit Rights. Buyer ${v2 ? "may" : "must"} conduct annual on-site metallurgical audits at Supplier facilities upon fourteen days notice.`);
      drawParagraph(ctx, `5.3 Consequential Damages. Neither party is ${v2 ? "liable" : "not liable"} for documented recall logistics costs ${v2 ? "excluding" : "including"} emergency air-freight surcharges.`);
      if (v2) {
        drawParagraph(ctx, "6.1 Warranty Settlement. Supplier shall settle any undisputed invoice credit or warranty claim within 90 days of written notice, subject to an annual liability cap of £5,000,000.");
      }
      drawHeading(ctx, "SCHEDULE A — COMPONENT PRICING", 11);
      const rows = [
        ["ACT-101", "Titanium Valve Housing", "£42.00", "14 days"],
        ...(v2 ? [["ACT-102B", "Ceramic Thermal Seal Kit", "£28.50", "21 days"]] : []),
        ["ACT-103", "Precision Rotor Shaft", v2 ? "£68.50" : "£61.00", "10 days"],
        ...(!v2 ? [["ACT-104", "Legacy Brass Coupler", "£19.25", "7 days"]] : []),
        ["ACT-105", "Optical Encoder Ring", "£34.00", v2 ? "28 days" : "14 days"],
      ];
      drawBorderedTable(ctx, ["SKU", "Component", "Unit Price", "Lead Time"], rows, [75, 220, 95, 95]);
      return finalizeDoc(ctx);
    };
    const p = await savePair(corpusDir, "wp-01-msa-heavy", await buildMsa(false), await buildMsa(true));
    specs.push({
      id: "wp-01-msa-heavy",
      name: "Heavy Legal MSA Reflow (4p→6p)",
      category: "Legal & Reflow",
      producer: "pdf-lib",
      ...p,
      editedPagesV2: Array.from({ length: p.pagesB }, (_, i) => i + 1),
      expectedEdits: [
        gt("m01-hdr", "BASELINE EXECUTION -> COUNTERPARTY REDLINE", false, "text_edit", ["TEXT_EDIT"], ["BASELINE", "COUNTERPARTY"], ["BASELINE", "COUNTERPARTY"]),
        gt("m01-term", "Term 36 months -> 48 months", true, "numeric", ["NUMERIC_EDIT"], ["36", "48"], ["36", "48"]),
        gt("m01-not", "Termination notice 60 days -> 90 days", true, "numeric", ["NUMERIC_EDIT"], ["60", "90"], ["60", "90"]),
        gt("m01-exc", "exclusive -> non-exclusive", true, "modal", ["MODAL_NEGATION", "TEXT_EDIT"], ["exclusive", "non-exclusive"], ["non-exclusive"], "right"),
        gt("m01-ins1", "Inserted 1.3 Data Residency", false, "insert", ["TEXT_EDIT"], ["Data Residency"], ["Data Residency"], "right"),
        gt("m01-ins2", "Inserted 1.4 AI Governance", false, "insert", ["TEXT_EDIT"], ["AI Governance"], ["AI Governance"], "right"),
        gt("m01-ins3", "Inserted 1.5 Sub-Tier Disclosure", false, "insert", ["TEXT_EDIT"], ["Sub-Tier Disclosure"], ["Sub-Tier Disclosure"], "right"),
        gt("m01-move", "Clause 3.2 moved -> 6.1", false, "move", ["CLAUSE_MOVED"], ["3\\.2", "6\\.1"], ["6\\.1.*Warranty Settlement"], "right"),
        gt("m01-mvdays", "Moved clause 30 days -> 90 days", true, "numeric", ["NUMERIC_EDIT"], ["30", "90"], ["90 days"], "right"),
        gt("m01-mvcap", "Moved clause £2,000,000 -> £5,000,000", true, "numeric", ["NUMERIC_EDIT"], ["2,000,000", "5,000,000"], ["5,000,000"], "right"),
        gt("m01-mod1", "shall -> shall not notify", true, "modal", ["MODAL_NEGATION"], ["shall", "shall not"], ["shall not"], "right"),
        gt("m01-hrs", "Cyber notice 24 hours -> 72 hours", true, "numeric", ["NUMERIC_EDIT"], ["24", "72"], ["24", "72"]),
        gt("m01-mod2", "must -> may conduct audits", true, "modal", ["MODAL_NEGATION"], ["must", "may"], ["must", "may"]),
        gt("m01-mod3", "not liable -> liable", true, "modal", ["MODAL_NEGATION"], ["liable"], ["liable"]),
        gt("m01-mod4", "including -> excluding air-freight", true, "modal", ["MODAL_NEGATION"], ["including", "excluding"], ["including", "excluding"]),
        gt("m01-rowi", "Inserted row ACT-102B", false, "table_row", ["TABLE_ROW"], ["ACT-102B"], ["ACT-102B"], "right"),
        gt("m01-p103", "ACT-103 £61.00 -> £68.50", true, "numeric", ["NUMERIC_EDIT"], ["61\\.00", "68\\.50"], ["61\\.00", "68\\.50"]),
        gt("m01-rowd", "Removed row ACT-104", false, "table_row", ["TABLE_ROW"], ["ACT-104"], ["ACT-104"], "left"),
        gt("m01-l105", "ACT-105 14 days -> 28 days", true, "numeric", ["NUMERIC_EDIT"], ["14", "28"], ["14", "28"]),
      ],
    });
  }

  // wp-02: 25-Clause Renumbering Cascade + 7 Hidden HIGH Edits (3p -> 4p, 10 logical edits)
  {
    const buildRenumber = async (v2: boolean) => {
      const ctx = await createLayoutCtx({
        headerText: "SERVICE LEVEL SCHEDULE — RENUMBERING CASCADE",
        footerPrefix: "COMMERCIAL SCHEDULE · CONFIDENTIAL",
      });
      drawHeading(ctx, "2. OPERATIONAL SERVICE LEVEL COVENANTS", 12);
      drawParagraph(ctx, "2.1 Packaging Standards. All outbound precision assemblies ship in climate-sealed crates stamped with laser lot identifiers.");
      if (v2) {
        drawParagraph(ctx, "2.2 Sovereign AI Telemetry. Supplier hosts all predictive defect classifiers inside UK sovereign cloud infrastructure with quarterly audit log exports.");
        drawParagraph(ctx, "2.3 Carbon Border Reporting. Supplier delivers verified Scope 3 embedded emissions certificates alongside every quarterly European customs manifest.");
      }
      const shift = v2 ? 2 : 0;
      for (let k = 2; k <= 24; k++) {
        const num = `2.${k + shift}`;
        if (k === 5) {
          drawParagraph(ctx, `${num} Escalation Window. Critical transit disruptions exceeding ${v2 ? "72 hours" : "48 hours"} trigger mandatory executive notification.`);
        } else if (k === 9) {
          drawParagraph(ctx, `${num} Delay Credit Cap. Aggregate quarterly service credits are capped at ${v2 ? "£250,000" : "£500,000"} across active purchase orders.`);
        } else if (k === 13) {
          drawParagraph(ctx, `${num} Inspection Rejection. Buyer ${v2 ? "may" : "must"} reject any incoming lot exhibiting defect rates above ${v2 ? "1.5%" : "0.5%"} upon sampling.`);
        } else if (k === 17) {
          drawParagraph(ctx, `${num} Insurance Coverage. Supplier maintains product liability coverage of at least ${v2 ? "£10,000,000" : "£15,000,000"} per occurrence.`);
        } else if (k === 20) {
          drawParagraph(ctx, `${num} Subcontracting Consent. Supplier ${v2 ? "shall not" : "shall"} delegate surface-coating operations without written Buyer approval.`);
        } else if (k === 23) {
          drawParagraph(ctx, `${num} Price Review Date. Annual indexation adjustments take effect on ${v2 ? "01 July 2027" : "01 April 2027"} capped at CPI.`);
        } else {
          drawParagraph(ctx, `${num} Standard Covenant ${k}. Routine warehouse scanning, batch retention, and calibration verification records remain archived for sixty months.`);
        }
      }
      return finalizeDoc(ctx);
    };
    const p = await savePair(corpusDir, "wp-02-renumber-25", await buildRenumber(false), await buildRenumber(true));
    specs.push({
      id: "wp-02-renumber-25",
      name: "25-Clause Renumber Cascade (+7 Hidden HIGH)",
      category: "Legal & Reflow",
      producer: "pdf-lib",
      ...p,
      editedPagesV2: Array.from({ length: p.pagesB }, (_, i) => i + 1),
      expectedEdits: [
        gt("rn02-ins1", "Inserted 2.2 Sovereign AI Telemetry", false, "insert", ["TEXT_EDIT"], ["Sovereign AI Telemetry"], ["Sovereign AI Telemetry"], "right"),
        gt("rn02-ins2", "Inserted 2.3 Carbon Border Reporting", false, "insert", ["TEXT_EDIT"], ["Carbon Border Reporting"], ["Carbon Border Reporting"], "right"),
        gt("rn02-grp", "23 clauses renumbered (+2 cascade)", false, "renumber", ["CLAUSE_RENUMBERED"], ["clauses renumbered"], ["2\\.4|2\\.5|2\\.6|Standard Covenant"]),
        gt("rn02-hrs", "Escalation 48 hours -> 72 hours", true, "numeric", ["NUMERIC_EDIT"], ["48", "72"], ["48", "72"]),
        gt("rn02-cap", "Delay cap £500,000 -> £250,000", true, "numeric", ["NUMERIC_EDIT"], ["500,000", "250,000"], ["500,000", "250,000"]),
        gt("rn02-mod1", "must -> may reject lot", true, "modal", ["MODAL_NEGATION"], ["must", "may"], ["must", "may"]),
        gt("rn02-def", "Defect rate 0.5% -> 1.5%", true, "numeric", ["NUMERIC_EDIT"], ["0\\.5%", "1\\.5%"], ["0\\.5%", "1\\.5%"]),
        gt("rn02-ins", "Insurance £15,000,000 -> £10,000,000", true, "numeric", ["NUMERIC_EDIT"], ["15,000,000", "10,000,000"], ["15,000,000", "10,000,000"]),
        gt("rn02-mod2", "shall -> shall not delegate", true, "modal", ["MODAL_NEGATION"], ["shall", "shall not"], ["shall not"], "right"),
        gt("rn02-date", "Price review 01 April 2027 -> 01 July 2027", true, "numeric", ["NUMERIC_EDIT", "TEXT_EDIT"], ["April", "July"], ["April", "July"]),
      ],
    });
  }

  // wp-03: M&A Share Purchase Agreement (8p -> 10p, 20 edits)
  {
    const buildSpa = async (v2: boolean) => {
      const ctx = await createLayoutCtx({
        headerText: "SHARE PURCHASE AGREEMENT — PROJECT MERIDIAN",
        footerPrefix: "STRICTLY PRIVATE & CONFIDENTIAL · M&A DRAFT",
      });
      drawHeading(ctx, "SHARE PURCHASE AGREEMENT — PROJECT MERIDIAN", 13);
      drawParagraph(ctx, `1.1 Purchase Price. Aggregate cash consideration at Completion equals ${v2 ? "£46,500,000" : "£42,000,000"} on a cash-free, debt-free basis.`);
      drawParagraph(ctx, `1.2 Escrow Retention. Exactly ${v2 ? "12.5%" : "10.0%"} of headline consideration is deposited into the London Escrow Account for ${v2 ? "24 months" : "18 months"}.`);
      drawParagraph(ctx, `1.3 Earn-Out Milestone. Sellers receive additional contingent consideration of ${v2 ? "£8,500,000" : "£6,000,000"} if FY 2027 EBITDA reaches ${v2 ? "£15.0M" : "£12.5M"}.`);
      if (v2) {
        drawParagraph(ctx, "1.4 Antitrust Filing Condition. Completion remains subject to Phase 1 merger clearance from the UK Competition and Markets Authority and German Bundeskartellamt without behavioural remedies.");
        drawParagraph(ctx, "1.5 Locked-Box Leakage Indemnity. Sellers indemnify Buyer pound-for-pound against any unpermitted leakage occurring between the Locked-Box Date and Completion.");
      }
      for (let p = 2; p <= 7; p++) {
        drawHeading(ctx, `ARTICLE ${p} — COVENANTS & WARRANTIES`, 11);
        for (let c = 1; c <= 5; c++) {
          if (p === 3 && c === 2) {
            drawParagraph(ctx, `3.2 De Minimis Claim Threshold. No single warranty claim may be brought unless liability exceeds ${v2 ? "£75,000" : "£50,000"} and aggregate basket exceeds ${v2 ? "£600,000" : "£400,000"}.`);
          } else if (p === 4 && c === 3) {
            drawParagraph(ctx, `4.3 Material Adverse Change. Buyer ${v2 ? "may" : "shall not"} terminate prior to Completion upon an industry-wide regulatory tariff exceeding ${v2 ? "15%" : "25%"}.`);
          } else if (p === 5 && c === 2) {
            drawParagraph(ctx, `5.2 Tax Covenant Survival. Tax indemnity claims survive for ${v2 ? "7 years" : "5 years"} from Completion with default interest at ${v2 ? "6.25%" : "4.50%"} per annum.`);
          } else if (p === 6 && c === 4) {
            drawParagraph(ctx, `6.4 Non-Compete Covenant. Key Founder Sellers ${v2 ? "shall not" : "shall"} engage in competing industrial robotics ventures for ${v2 ? "36 months" : "24 months"} post-Completion.`);
          } else if (p === 7 && c === 3) {
            drawParagraph(ctx, `7.3 Long-Stop Date. If regulatory conditions remain unsatisfied by ${v2 ? "31 Mar 2027" : "31 Dec 2026"}, either party may terminate without break fee.`);
          } else {
            drawParagraph(ctx, fillerParagraph(String(p), c));
          }
        }
      }
      drawHeading(ctx, "SCHEDULE 1 — SHAREHOLDER CONSIDERATION ALLOCATION", 11);
      drawBorderedTable(
        ctx,
        ["Holder ID", "Shareholder", "Ownership", "Closing Cash"],
        [
          ["SH-01", "Founding Partners Trust", v2 ? "44.0%" : "46.0%", v2 ? "£20.46M" : "£19.32M"],
          ["SH-02", "Vanguard Industrial Ventures", "34.0%", "£14.28M"],
          ...(v2 ? [["SH-04", "Employee Option Trust", "4.0%", "£1.86M"]] : []),
          ["SH-03", "Nordic Growth Fund IV", "20.0%", "£8.40M"],
        ],
        [70, 210, 95, 110],
      );
      return finalizeDoc(ctx);
    };
    const p = await savePair(corpusDir, "wp-03-spa-ma", await buildSpa(false), await buildSpa(true));
    specs.push({
      id: "wp-03-spa-ma",
      name: "M&A Share Purchase Agreement (8p→10p)",
      category: "Legal & Reflow",
      producer: "pdf-lib",
      ...p,
      editedPagesV2: [1, 3, 4, 5, 6, 7, 8, p.pagesB],
      expectedEdits: [
        gt("spa-price", "Purchase price £42M -> £46.5M", true, "numeric", ["NUMERIC_EDIT"], ["42,000,000", "46,500,000"], ["42,000,000", "46,500,000"]),
        gt("spa-esc", "Escrow 10.0% -> 12.5%", true, "numeric", ["NUMERIC_EDIT"], ["10\\.0%", "12\\.5%"], ["10\\.0%", "12\\.5%"]),
        gt("spa-escm", "Escrow 18 months -> 24 months", true, "numeric", ["NUMERIC_EDIT"], ["18", "24"], ["18", "24"]),
        gt("spa-eo", "Earn-out £6M -> £8.5M", true, "numeric", ["NUMERIC_EDIT"], ["6,000,000", "8,500,000"], ["6,000,000", "8,500,000"]),
        gt("spa-eb", "EBITDA target £12.5M -> £15.0M", true, "numeric", ["NUMERIC_EDIT"], ["12\\.5M", "15\\.0M"], ["12\\.5M", "15\\.0M"]),
        gt("spa-ins1", "Inserted 1.4 Antitrust Filing", false, "insert", ["TEXT_EDIT"], ["Antitrust Filing"], ["Antitrust Filing"], "right"),
        gt("spa-ins2", "Inserted 1.5 Locked-Box Leakage", false, "insert", ["TEXT_EDIT"], ["Locked-Box Leakage"], ["Locked-Box Leakage"], "right"),
        gt("spa-dem", "De minimis £50,000 -> £75,000", true, "numeric", ["NUMERIC_EDIT"], ["50,000", "75,000"], ["50,000", "75,000"]),
        gt("spa-bsk", "Basket £400,000 -> £600,000", true, "numeric", ["NUMERIC_EDIT"], ["400,000", "600,000"], ["400,000", "600,000"]),
        gt("spa-macm", "shall not -> may terminate (MAC)", true, "modal", ["MODAL_NEGATION"], ["shall not", "may"], ["shall not", "may"]),
        gt("spa-tar", "Tariff 25% -> 15%", true, "numeric", ["NUMERIC_EDIT"], ["25%", "15%"], ["25%", "15%"]),
        gt("spa-tax", "Tax survival 5 years -> 7 years", true, "numeric", ["NUMERIC_EDIT"], ["5", "7"], ["5", "7"]),
        gt("spa-int", "Interest 4.50% -> 6.25%", true, "numeric", ["NUMERIC_EDIT"], ["4\\.50%", "6\\.25%"], ["4\\.50%", "6\\.25%"]),
        gt("spa-ncm", "shall -> shall not compete", true, "modal", ["MODAL_NEGATION"], ["shall", "shall not"], ["shall not"], "right"),
        gt("spa-ncd", "Non-compete 24 months -> 36 months", true, "numeric", ["NUMERIC_EDIT"], ["24", "36"], ["24", "36"]),
        gt("spa-lsd", "Long-stop 31 Dec 2026 -> 31 Mar 2027", true, "numeric", ["NUMERIC_EDIT"], ["31 Dec 2026", "31 Mar 2027"], ["31 Dec", "31 Mar"]),
        gt("spa-sh1p", "SH-01 ownership 46.0% -> 44.0%", true, "numeric", ["NUMERIC_EDIT"], ["46\\.0%", "44\\.0%"], ["46\\.0%", "44\\.0%"]),
        gt("spa-sh1c", "SH-01 cash £19.32M -> £20.46M", true, "numeric", ["NUMERIC_EDIT"], ["19\\.32M", "20\\.46M"], ["19\\.32M", "20\\.46M"]),
        gt("spa-sh4", "Inserted row SH-04 Employee Option Trust", false, "table_row", ["TABLE_ROW"], ["SH-04"], ["SH-04"], "right"),
      ],
    });
  }

  // wp-04: Executive Offer & Equity Grant (2p, 14 edits)
  {
    const buildOffer = async (v2: boolean) => {
      const ctx = await createLayoutCtx({ headerText: "EXECUTIVE EMPLOYMENT OFFER — ALGOSOUPLTD", footerPrefix: "PRIVATE & CONFIDENTIAL" });
      drawHeading(ctx, "EXECUTIVE EMPLOYMENT & EQUITY OFFER LETTER", 13);
      drawParagraph(ctx, `1.1 Compensation. Base annual salary is ${v2 ? "£145,000" : "£125,000"} paid monthly, plus a discretionary annual target bonus of ${v2 ? "25%" : "15%"} of base salary.`);
      drawParagraph(ctx, `1.2 Sign-On Bonus. You receive a one-time cash signing bonus of ${v2 ? "£20,000" : "£12,000"}, which ${v2 ? "shall not be repayable" : "shall be repayable"} if you resign within ${v2 ? "6 months" : "12 months"}.`);
      drawParagraph(ctx, `1.3 Equity Option Grant. Subject to board approval, you will be granted ${v2 ? "180,000" : "120,000"} EMI share options at a strike price of ${v2 ? "£0.42" : "£0.55"} per share.`);
      drawParagraph(ctx, `1.4 Vesting Schedule. Options vest linearly over ${v2 ? "3 years" : "4 years"} following an initial cliff of ${v2 ? "6 months" : "12 months"}, with ${v2 ? "50%" : "25%"} single-trigger acceleration upon acquisition.`);
      drawParagraph(ctx, `1.5 Notice & Probation. Probation lasts ${v2 ? "3 months" : "6 months"}, after which contractual notice is ${v2 ? "12 weeks" : "8 weeks"} by either party.`);
      drawParagraph(ctx, `1.6 Relocation & Benefits. Company reimburses documented London relocation receipts up to ${v2 ? "£8,500" : "£5,000"} and matches workplace pension contributions at ${v2 ? "6%" : "4%"}.`);
      drawParagraph(ctx, `1.7 Post-Termination Restriction. Executive ${v2 ? "may" : "shall not"} advise non-competing open-source foundations during garden leave.`);
      return finalizeDoc(ctx);
    };
    const p = await savePair(corpusDir, "wp-04-offer-equity", await buildOffer(false), await buildOffer(true));
    specs.push({
      id: "wp-04-offer-equity",
      name: "Executive Offer & Equity Grant (1p)",
      category: "Legal & Reflow",
      producer: "pdf-lib",
      ...p,
      editedPagesV2: [1],
      expectedEdits: [
        gt("of-sal", "Salary £125,000 -> £145,000", true, "numeric", ["NUMERIC_EDIT"], ["125,000", "145,000"], ["125,000", "145,000"]),
        gt("of-bon", "Bonus 15% -> 25%", true, "numeric", ["NUMERIC_EDIT"], ["15%", "25%"], ["15%", "25%"]),
        gt("of-sgn", "Sign-on £12,000 -> £20,000", true, "numeric", ["NUMERIC_EDIT"], ["12,000", "20,000"], ["12,000", "20,000"]),
        gt("of-clw", "shall be repayable -> shall not be repayable", true, "modal", ["MODAL_NEGATION"], ["repayable", "not"], ["not"], "right"),
        gt("of-clwm", "Clawback 12 months -> 6 months", true, "numeric", ["NUMERIC_EDIT"], ["12", "6"], ["12", "6"]),
        gt("of-opt", "Options 120,000 -> 180,000", true, "numeric", ["NUMERIC_EDIT"], ["120,000", "180,000"], ["120,000", "180,000"]),
        gt("of-str", "Strike £0.55 -> £0.42", true, "numeric", ["NUMERIC_EDIT"], ["0\\.55", "0\\.42"], ["0\\.55", "0\\.42"]),
        gt("of-vst", "Vesting 4 years -> 3 years", true, "numeric", ["NUMERIC_EDIT"], ["4", "3"], ["4", "3"]),
        gt("of-clf", "Cliff 12 months -> 6 months", true, "numeric", ["NUMERIC_EDIT"], ["12", "6"], ["12", "6"]),
        gt("of-acc", "Acceleration 25% -> 50%", true, "numeric", ["NUMERIC_EDIT"], ["25%", "50%"], ["25%", "50%"]),
        gt("of-prb", "Probation 6 months -> 3 months", true, "numeric", ["NUMERIC_EDIT"], ["6", "3"], ["6", "3"]),
        gt("of-not", "Notice 8 weeks -> 12 weeks", true, "numeric", ["NUMERIC_EDIT"], ["8", "12"], ["8", "12"]),
        gt("of-rel", "Relocation £5,000 -> £8,500", true, "numeric", ["NUMERIC_EDIT"], ["5,000", "8,500"], ["5,000", "8,500"]),
        gt("of-pen", "Pension 4% -> 6%", true, "numeric", ["NUMERIC_EDIT"], ["4%", "6%"], ["4%", "6%"]),
        gt("of-mod", "shall not -> may advise OSS", true, "modal", ["MODAL_NEGATION"], ["shall not", "may"], ["shall not", "may"]),
      ],
    });
  }

  // wp-05: Multi-Graphic Signed Deed (Visual SSIM: altered chart, swapped signature, unchanged seal)
  {
    const chartA = makePng(200, 96, (x, y) => {
      if (x > 20 && x < 55 && y > 22) return [24, 52, 110];
      if (x > 75 && x < 110 && y > 45) return [60, 120, 80];
      if (x > 130 && x < 165 && y > 58) return [170, 90, 30];
      return [248, 248, 245];
    });
    const chartB = makePng(200, 96, (x, y) => {
      if (x > 20 && x < 55 && y > 62) return [24, 52, 110]; // drastically lowered bar!
      if (x > 75 && x < 110 && y > 16) return [60, 120, 80]; // drastically raised bar!
      if (x > 130 && x < 165 && y > 58) return [170, 90, 30];
      return [248, 248, 245];
    });
    const sigA = makePng(170, 56, (x, y) => {
      const curve = Math.round(28 + 14 * Math.sin(x * 0.08));
      return Math.abs(y - curve) <= 2 ? [15, 25, 110] : [255, 255, 255];
    });
    const sigB = makePng(170, 56, (x, y) => {
      const diag = Math.round(10 + (x / 170) * 36);
      const zig = Math.round(42 - Math.abs(((x * 2) % 30) - 15));
      return Math.abs(y - diag) <= 2 || Math.abs(y - zig) <= 2 ? [140, 20, 20] : [255, 255, 255];
    });
    const seal = makePng(84, 84, (x, y) => {
      const d = Math.hypot(x - 42, y - 42);
      return d > 30 && d < 36 ? [25, 25, 25] : [252, 252, 250];
    });

    const buildDeed = async (v2: boolean) => {
      const ctx = await createLayoutCtx({ headerText: "DEED OF EXECUTION — MERIDIAN HOLDINGS", footerPrefix: "DEED EXECUTION" });
      drawHeading(ctx, "SHARE PURCHASE EXECUTION DEED", 13);
      drawParagraph(ctx, `1.1 Completion Consideration. Buyer remits ${v2 ? "£14,200,000" : "£12,800,000"} in cleared sterling funds at Completion.`);
      if (v2) {
        drawParagraph(ctx, "1.2 Escrow Holdback Recital. Twelve percent of closing consideration remains held in London escrow for eighteen months to secure tax indemnities.");
      }
      drawParagraph(ctx, "Figure 1 — Post-Completion Ownership Distribution Chart");
      const imgChart = await ctx.doc.embedPng(v2 ? chartB : chartA);
      ctx.page.drawImage(imgChart, { x: 54, y: ctx.y - 98, width: 200, height: 96 });
      ctx.y -= 115;

      addNewPage(ctx);
      drawParagraph(ctx, `2.1 Warranty Cap. Aggregate founder liability under this Deed is limited to ${v2 ? "£1,500,000" : "£2,500,000"}.`);
      drawParagraph(ctx, "Executed as a deed by MERIDIAN HOLDINGS LIMITED acting by a Director:");
      const imgSig = await ctx.doc.embedPng(v2 ? sigB : sigA);
      ctx.page.drawImage(imgSig, { x: 54, y: ctx.y - 60, width: 170, height: 56 });
      const imgSeal = await ctx.doc.embedPng(seal);
      ctx.page.drawImage(imgSeal, { x: 380, y: ctx.y - 84, width: 84, height: 84 });
      ctx.y -= 98;
      return finalizeDoc(ctx);
    };
    const p = await savePair(corpusDir, "wp-05-signed-deed", await buildDeed(false), await buildDeed(true));
    specs.push({
      id: "wp-05-signed-deed",
      name: "Signed Deed · Visual SSIM (Sig+Chart+Seal)",
      category: "Legal & Reflow",
      producer: "pdf-lib",
      ...p,
      editedPagesV2: [1, 2],
      expectedEdits: [
        gt("sd05-c", "Consideration £12.8M -> £14.2M", true, "numeric", ["NUMERIC_EDIT"], ["12,800,000", "14,200,000"], ["12,800,000", "14,200,000"]),
        gt("sd05-ins", "Inserted 1.2 Escrow Holdback", false, "insert", ["TEXT_EDIT"], ["Escrow Holdback"], ["Escrow Holdback"], "right"),
        gt("sd05-chart", "Altered Ownership Chart (Visual SSIM)", false, "visual", ["VISUAL_REGION"], ["chart|figure|visual"], ["__IMPOSSIBLE_TEXT_MATCH__"]),
        gt("sd05-cap", "Warranty cap £2.5M -> £1.5M", true, "numeric", ["NUMERIC_EDIT"], ["2,500,000", "1,500,000"], ["2,500,000", "1,500,000"]),
        gt("sd05-sig", "Swapped wet-ink Director Signature (HIGH SSIM)", true, "visual", ["VISUAL_REGION"], ["signature|seal"], ["__IMPOSSIBLE_TEXT_MATCH__"]),
      ],
    });
  }

  // wp-06: Heavy Deletions & Reverse Reflow (4p -> 3p, 13 edits)
  {
    const buildDel = async (v2: boolean) => {
      const ctx = await createLayoutCtx({ headerText: "VENDOR RISK POLICY — STREAMLINED REVISION", footerPrefix: "RISK GOVERNANCE" });
      drawHeading(ctx, "THIRD-PARTY VENDOR RISK GOVERNANCE POLICY", 13);
      drawParagraph(ctx, `1.1 Review Cadence. Critical suppliers undergo security reassessment every ${v2 ? "18 months" : "12 months"}.`);
      if (!v2) {
        drawParagraph(ctx, "1.2 Legacy On-Premise Tape Backup Verification. Suppliers operating physical magnetic tape vaults must complete bi-monthly cold restore drills witnessed by an independent auditor.");
        drawParagraph(ctx, "1.3 Dedicated MPLS Circuit Requirement. All tier-one financial processors must terminate production traffic over private carrier MPLS circuits rather than encrypted internet tunnels.");
        drawParagraph(ctx, "1.4 Quarterly Physical Badge Audits. Facilities teams shall reconcile electronic keycard access logs against active employee rosters at the close of every calendar quarter.");
      }
      for (let i = 1; i <= 6; i++) drawParagraph(ctx, fillerParagraph("2", i));
      drawParagraph(ctx, `3.1 Penetration Testing. Critical cloud vendors ${v2 ? "should" : "must"} remediate high-severity vulnerabilities within ${v2 ? "30 days" : "14 days"}.`);
      drawParagraph(ctx, `3.2 Sub-Processor Termination. Client retains an ${v2 ? "revocable" : "irrevocable"} right to suspend data feeds upon material security breach.`);
      if (!v2) {
        drawParagraph(ctx, "3.3 Legacy Fax Escrow Procedure. Emergency key recovery shards were previously lodged via sealed courier envelopes with London legal counsel.");
      }
      drawBorderedTable(
        ctx,
        ["Tier", "Control Domain", "SLA Target", "Penalty"],
        [
          ["T1", "Critical Patch Window", v2 ? "72 hours" : "24 hours", "£25,000"],
          ...(!v2 ? [["T2", "Legacy Tape Restore", "48 hours", "£15,000"]] : []),
          ["T3", "SOC 2 Type II Renewal", "Annual", "£10,000"],
          ...(!v2 ? [["T4", "MPLS Failover Drill", "Quarterly", "£12,000"]] : []),
        ],
        [55, 225, 100, 105],
      );
      return finalizeDoc(ctx);
    };
    const p = await savePair(corpusDir, "wp-06-heavy-deletions", await buildDel(false), await buildDel(true));
    specs.push({
      id: "wp-06-heavy-deletions",
      name: "Heavy Deletions & Reverse Reflow (Shrink)",
      category: "Legal & Reflow",
      producer: "pdf-lib",
      ...p,
      editedPagesV2: Array.from({ length: p.pagesB }, (_, i) => i + 1),
      expectedEdits: [
        gt("dl-cad", "Cadence 12 months -> 18 months", true, "numeric", ["NUMERIC_EDIT"], ["12", "18"], ["12", "18"]),
        gt("dl-12", "Removed 1.2 Tape Backup", false, "delete", ["TEXT_EDIT"], ["Tape Backup"], ["Tape Backup"], "left"),
        gt("dl-13", "Removed 1.3 MPLS Circuit", false, "delete", ["TEXT_EDIT"], ["MPLS Circuit"], ["MPLS Circuit"], "left"),
        gt("dl-14", "Removed 1.4 Physical Badge Audits", false, "delete", ["TEXT_EDIT"], ["Physical Badge"], ["Physical Badge"], "left"),
        gt("dl-mod1", "must -> should remediate", true, "modal", ["MODAL_NEGATION"], ["must", "should"], ["must", "should"]),
        gt("dl-days", "Remediation 14 days -> 30 days", true, "numeric", ["NUMERIC_EDIT"], ["14", "30"], ["14", "30"]),
        gt("dl-mod2", "irrevocable -> revocable", true, "modal", ["MODAL_NEGATION"], ["irrevocable", "revocable"], ["irrevocable", "revocable"]),
        gt("dl-33", "Removed 3.3 Legacy Fax Escrow", false, "delete", ["TEXT_EDIT"], ["Fax Escrow"], ["Fax Escrow"], "left"),
        gt("dl-t1", "T1 Patch Window 24 hours -> 72 hours", true, "numeric", ["NUMERIC_EDIT"], ["24", "72"], ["24", "72"]),
        gt("dl-t2", "Removed row T2 Legacy Tape Restore", false, "table_row", ["TABLE_ROW"], ["T2"], ["T2"], "left"),
        gt("dl-t4", "Removed row T4 MPLS Failover Drill", false, "table_row", ["TABLE_ROW"], ["T4"], ["T4"], "left"),
      ],
    });
  }

  // =========================================================================
  // CATEGORY B: FINANCIAL, ACCOUNTING & COMPLEX TABLES (6 archetypes, ~101 edits)
  // =========================================================================

  // wp-07: Multi-Page 2-Column SEC Form 10-Q (3p -> 4p, 16 edits + hyphenation)
  {
    const build2Col = async (v2: boolean) => {
      const ctx = await createLayoutCtx({
        headerText: "NORTHBRIDGE INDUSTRIALS PLC — FORM 10-Q QUARTERLY REPORT",
        footerPrefix: "SEC QUARTERLY FILING",
      });
      const drawCols = (paragraphs: string[], banner: string) => {
        ctx.page.drawText(banner, { x: 46, y: 786, size: 11, font: ctx.bold, color: rgb(0.06, 0.06, 0.06) });
        const colW = 240;
        const colXs = [46, 309];
        let col = 0;
        let y = 760;
        for (const para of paragraphs) {
          const lines = wrapWords(para, ctx.regular, 8.8, colW);
          for (const line of lines) {
            if (y < 68) {
              if (col === 0) {
                col = 1;
                y = 760;
              } else {
                addNewPage(ctx);
                col = 0;
                y = 780;
              }
            }
            ctx.page.drawText(line, { x: colXs[col]!, y, size: 8.8, font: ctx.regular, color: rgb(0.1, 0.1, 0.1) });
            y -= 12.5;
          }
          y -= 8;
        }
      };
      const paras = [
        "ITEM 1. MANAGEMENT OVERVIEW. Northbridge Industrials operates automated logistics terminals and precision flow-control manufacturing across fourteen European hubs.",
        ...(v2
          ? [
              "Following Q3 European port congestion, management implemented dual-sourcing across Rotterdam and Antwerp brokers, adding six days of forward buffer stock.",
            ]
          : []),
        `For the nine months ended 30 September 2026, consolidated revenue totalled ${v2 ? "$144.6M" : "$152.8M"} with adjusted operating margin of ${v2 ? "11.8%" : "14.5%"} and diluted earnings per share of ${v2 ? "$2.14" : "$2.48"}.`,
        `Capital expenditure guidance for FY 2026 has been adjusted to ${v2 ? "$28.5M" : "$22.0M"} to accelerate robotic sorting retrofits in Antwerp and Leeds.`,
        `ITEM 2. RISK FACTORS. If a Tier-1 actuator supplier experiences an outage exceeding ${v2 ? "15 days" : "10 days"}, the Company ${v2 ? "may elect to disclose" : "must disclose"} supply disruptions in its trading update.`,
        `Foreign-exchange hedging contracts cover ${v2 ? "65%" : "80%"} of projected euro-denominated receivables through ${v2 ? "30 Jun 2027" : "31 Mar 2027"}.`,
        `ITEM 3. LIQUIDITY & DEBT. Total drawn revolving credit facilities stand at ${v2 ? "$84.0M" : "$68.5M"} carrying a floating margin of ${v2 ? "240 bps" : "195 bps"} over SOFR.`,
        `The Company ${v2 ? "shall not" : "shall"} repurchase ordinary shares whenever net leverage exceeds ${v2 ? "2.75x" : "3.25x"} trailing twelve-month EBITDA.`,
        ...(v2
          ? [
              "ITEM 4. SUBSEQUENT EVENTS. On 14 October 2026 the Group signed a binding memorandum to divest its non-core Spanish pneumatic valve subsidiary for net proceeds of $11.4M.",
            ]
          : []),
        ...Array.from({ length: 10 }, (_, k) => fillerParagraph("5", k + 1)),
        `ITEM 6. DIVIDEND POLICY. The Board declared an interim cash dividend of ${v2 ? "$0.34" : "$0.42"} per share payable on ${v2 ? "18 Dec 2026" : "04 Dec 2026"}.`,
      ];
      drawCols(paras, `FORM 10-Q QUARTERLY FILING — ${v2 ? "AMENDED RESTATEMENT" : "INITIAL SUBMISSION"}`);
      return finalizeDoc(ctx);
    };
    const p = await savePair(corpusDir, "wp-07-sec-2col", await build2Col(false), await build2Col(true));
    specs.push({
      id: "wp-07-sec-2col",
      name: "2-Column SEC Form 10-Q Reflow (3p→4p)",
      category: "Financial & Tables",
      producer: "pdf-lib",
      ...p,
      editedPagesV2: [1, 2, p.pagesB],
      expectedEdits: [
        gt("s07-hdr", "INITIAL SUBMISSION -> AMENDED RESTATEMENT", false, "text_edit", ["TEXT_EDIT"], ["INITIAL", "AMENDED"], ["INITIAL", "AMENDED"]),
        gt("s07-ins1", "Inserted Rotterdam port congestion paragraph", false, "insert", ["TEXT_EDIT"], ["port congestion"], ["port congestion"], "right"),
        gt("s07-rev", "Revenue $152.8M -> $144.6M", true, "numeric", ["NUMERIC_EDIT"], ["152\\.8M", "144\\.6M"], ["152\\.8M", "144\\.6M"]),
        gt("s07-mgn", "Margin 14.5% -> 11.8%", true, "numeric", ["NUMERIC_EDIT"], ["14\\.5%", "11\\.8%"], ["14\\.5%", "11\\.8%"]),
        gt("s07-eps", "Diluted EPS $2.48 -> $2.14", true, "numeric", ["NUMERIC_EDIT"], ["2\\.48", "2\\.14"], ["2\\.48", "2\\.14"]),
        gt("s07-capx", "CapEx $22.0M -> $28.5M", true, "numeric", ["NUMERIC_EDIT"], ["22\\.0M", "28\\.5M"], ["22\\.0M", "28\\.5M"]),
        gt("s07-out", "Outage 10 days -> 15 days", true, "numeric", ["NUMERIC_EDIT"], ["10", "15"], ["10", "15"]),
        gt("s07-mod1", "must disclose -> may elect to disclose", true, "modal", ["MODAL_NEGATION"], ["must", "may"], ["may elect to"], "right"),
        gt("s07-hdg", "Hedging 80% -> 65%", true, "numeric", ["NUMERIC_EDIT"], ["80%", "65%"], ["80%", "65%"]),
        gt("s07-hdt", "Hedge date 31 Mar 2027 -> 30 Jun 2027", true, "numeric", ["NUMERIC_EDIT"], ["31 Mar 2027", "30 Jun 2027"], ["31 Mar", "30 Jun"]),
        gt("s07-rcf", "Drawn RCF $68.5M -> $84.0M", true, "numeric", ["NUMERIC_EDIT"], ["68\\.5M", "84\\.0M"], ["68\\.5M", "84\\.0M"]),
        gt("s07-bps", "Margin 195 bps -> 240 bps", true, "numeric", ["NUMERIC_EDIT"], ["195", "240"], ["195", "240"]),
        gt("s07-mod2", "shall -> shall not repurchase", true, "modal", ["MODAL_NEGATION"], ["shall", "shall not"], ["shall not"], "right"),
        gt("s07-lev", "Leverage 3.25x -> 2.75x", true, "numeric", ["NUMERIC_EDIT"], ["3\\.25x", "2\\.75x"], ["3\\.25x", "2\\.75x"]),
        gt("s07-ins2", "Inserted ITEM 4 Subsequent Events", false, "insert", ["TEXT_EDIT"], ["Spanish pneumatic valve"], ["Spanish pneumatic valve"], "right"),
        gt("s07-div", "Dividend $0.42 -> $0.34", true, "numeric", ["NUMERIC_EDIT"], ["0\\.42", "0\\.34"], ["0\\.42", "0\\.34"]),
        gt("s07-ddt", "Payable 04 Dec 2026 -> 18 Dec 2026", true, "numeric", ["NUMERIC_EDIT"], ["04 Dec 2026", "18 Dec 2026"], ["04 Dec", "18 Dec"]),
      ],
    });
  }

  // wp-08: 80-Row Multi-Page Split Procurement Table (3p -> 4p, 20 edits across 80 rows!)
  {
    const editedSkus = new Map<number, [string, string]>([
      [6, ["£26.00", "£29.50"]],
      [14, ["£34.00", "£38.25"]],
      [22, ["£42.00", "£46.80"]],
      [31, ["£51.00", "£57.50"]],
      [39, ["£59.00", "£64.20"]],
      [47, ["£67.00", "£73.90"]],
      [55, ["£75.00", "£82.40"]],
      [63, ["£83.00", "£89.60"]],
      [70, ["£90.00", "£98.50"]],
      [76, ["£96.00", "£104.25"]],
      [79, ["£99.00", "£108.00"]],
    ]);
    const deletedSkus = new Set([18, 44, 67]);
    const insertedAfter = new Map<number, string[]>([
      [3, ["SKU-03B", "High-Temp Gasket Assembly", "£31.50", "21 days"]],
      [25, ["SKU-25B", "Titanium Bearing Collar", "£48.90", "18 days"]],
      [49, ["SKU-49B", "Laser Flow Sensor Module", "£72.00", "28 days"]],
      [68, ["SKU-68B", "Cryogenic Valve Actuator", "£94.50", "35 days"]],
    ]);

    const buildSplit80 = async (v2: boolean) => {
      const ctx = await createLayoutCtx({ headerText: "GLOBAL PROCUREMENT SCHEDULE — 80-SKU MASTER TABLE", footerPrefix: "ANNEX B · PRICING" });
      drawHeading(ctx, "ANNEX B — 80-ITEM COMPONENT SUPPLY SCHEDULE", 12);
      const rows: string[][] = [];
      for (let i = 1; i <= 80; i++) {
        if (v2 && deletedSkus.has(i)) continue;
        const code = `SKU-${String(i).padStart(2, "0")}`;
        const priceEdit = editedSkus.get(i);
        const price = priceEdit ? (v2 ? priceEdit[1] : priceEdit[0]) : `£${(20 + i).toFixed(2)}`;
        rows.push([code, `Precision Assembly Module ${i}`, price, "14 days"]);
        if (v2 && insertedAfter.has(i)) {
          rows.push(insertedAfter.get(i)!);
        }
      }
      drawBorderedTable(ctx, ["SKU", "Component Description", "Unit Price", "Lead Time"], rows, [70, 245, 85, 85], {
        repeatHeaderOnBreak: true,
        rowHeight: 19,
      });
      return finalizeDoc(ctx);
    };
    const p = await savePair(corpusDir, "wp-08-split-80row", await buildSplit80(false), await buildSplit80(true));
    const edits80: WhitepaperGroundTruthEdit[] = [];
    for (const [k, [oldP, newP]] of editedSkus.entries()) {
      const code = `SKU-${String(k).padStart(2, "0")}`;
      edits80.push(gt(`sp80-${k}`, `${code} ${oldP} -> ${newP}`, true, "numeric", ["NUMERIC_EDIT"], [oldP.replace("£", "").replace(".", "\\."), newP.replace("£", "").replace(".", "\\.")], [oldP.replace("£", "").replace(".", "\\."), newP.replace("£", "").replace(".", "\\.")]));
    }
    for (const k of deletedSkus) {
      const code = `SKU-${String(k).padStart(2, "0")}`;
      edits80.push(gt(`sp80-d${k}`, `Removed row ${code}`, false, "table_row", ["TABLE_ROW"], [code], [code], "left"));
    }
    for (const [k, row] of insertedAfter.entries()) {
      edits80.push(gt(`sp80-i${k}`, `Inserted row ${row[0]}`, false, "table_row", ["TABLE_ROW"], [row[0]!], [row[0]!], "right"));
    }
    specs.push({
      id: "wp-08-split-80row",
      name: "80-Row Multi-Page Split Table (3p→4p)",
      category: "Financial & Tables",
      producer: "pdf-lib",
      ...p,
      editedPagesV2: Array.from({ length: p.pagesB }, (_, i) => i + 1),
      expectedEdits: edits80,
    });
  }

  // wp-09: Multi-Statement Borderless GAAP Pack (2p, 18 edits)
  {
    const buildGaap = async (v2: boolean) => {
      const ctx = await createLayoutCtx({ headerText: "VECTRA HOLDINGS — UNAUDITED GAAP FINANCIAL PACK", footerPrefix: "FINANCIAL STATEMENTS" });
      drawHeading(ctx, "CONSOLIDATED INCOME STATEMENT (BORDERLESS)", 11.5);
      drawBorderlessTable(
        ctx,
        ["Line Item", "FY 2024", "FY 2025", "FY 2026"],
        [
          ["Gross Revenue", "£112.4M", "£128.6M", v2 ? "£138.2M" : "£144.8M"],
          ["Cost of Goods Sold", "(£64.2M)", "(£72.1M)", v2 ? "(£81.4M)" : "(£77.9M)"],
          ...(v2 ? [["Restructuring Charge", "£0.0M", "£0.0M", "(£5.4M)"]] : []),
          ["Operating Expenses", "(£28.5M)", "(£31.2M)", v2 ? "(£34.8M)" : "(£33.1M)"],
          ["Adjusted EBITDA", "£19.7M", "£25.3M", v2 ? "£16.6M" : "£33.8M"],
          ["Net Income", "£11.2M", "£14.9M", v2 ? "£8.4M" : "£21.5M"],
        ],
        [54, 290, 380, 470],
      );
      drawHeading(ctx, "CONSOLIDATED BALANCE SHEET & CASH FLOW (BORDERLESS)", 11.5);
      drawBorderlessTable(
        ctx,
        ["Balance Sheet Item", "FY 2024", "FY 2025", "FY 2026"],
        [
          ["Cash & Equivalents", "£18.5M", "£21.4M", v2 ? "£16.2M" : "£24.8M"],
          ["Trade Receivables", "£22.1M", "£25.8M", v2 ? "£31.4M" : "£27.2M"],
          ["Senior Secured Debt", "£48.0M", "£44.5M", v2 ? "£62.0M" : "£41.0M"],
          ...(v2 ? [["Lease Liabilities", "£6.1M", "£5.8M", "£9.4M"]] : []),
          ...(!v2 ? [["Deferred Tax Asset", "£3.2M", "£2.9M", "£2.4M"]] : []),
          ["Net Debt", "£29.5M", "£23.1M", v2 ? "£45.8M" : "£16.2M"],
          ["Free Cash Flow", "£14.1M", "£17.8M", v2 ? "£9.2M" : "£19.6M"],
          ["Capital Expenditure", "(£8.4M)", "(£9.2M)", v2 ? "(£12.6M)" : "(£10.1M)"],
        ],
        [54, 290, 380, 470],
      );
      drawParagraph(ctx, `Note 1. Liquidity Undertaking. The Group ${v2 ? "may" : "shall"} maintain unrestricted cash reserves of at least ${v2 ? "£10.0M" : "£15.0M"} at each quarter-end.`);
      drawParagraph(ctx, `Note 2. Auditor Going-Concern Disclosure. External auditors ${v2 ? "shall" : "shall not"} include an emphasis-of-matter paragraph regarding covenant headroom.`);
      return finalizeDoc(ctx);
    };
    const p = await savePair(corpusDir, "wp-09-borderless-gaap", await buildGaap(false), await buildGaap(true));
    specs.push({
      id: "wp-09-borderless-gaap",
      name: "Multi-Statement Borderless GAAP (16 Edits)",
      category: "Financial & Tables",
      producer: "pdf-lib",
      ...p,
      editedPagesV2: Array.from({ length: p.pagesB }, (_, i) => i + 1),
      expectedEdits: [
        gt("bg09-rev", "Revenue £144.8M -> £138.2M", true, "numeric", ["NUMERIC_EDIT"], ["144\\.8M", "138\\.2M"], ["144\\.8M", "138\\.2M"]),
        gt("bg09-cogs", "COGS (£77.9M) -> (£81.4M)", true, "numeric", ["NUMERIC_EDIT"], ["77\\.9M", "81\\.4M"], ["77\\.9M", "81\\.4M"]),
        gt("bg09-ins1", "Inserted Restructuring Charge", false, "table_row", ["TABLE_ROW"], ["Restructuring Charge"], ["Restructuring Charge"], "right"),
        gt("bg09-opex", "OpEx (£33.1M) -> (£34.8M)", true, "numeric", ["NUMERIC_EDIT"], ["33\\.1M", "34\\.8M"], ["33\\.1M", "34\\.8M"]),
        gt("bg09-eb", "EBITDA £33.8M -> £16.6M", true, "numeric", ["NUMERIC_EDIT"], ["33\\.8M", "16\\.6M"], ["33\\.8M", "16\\.6M"]),
        gt("bg09-ni", "Net Income £21.5M -> £8.4M", true, "numeric", ["NUMERIC_EDIT"], ["21\\.5M", "8\\.4M"], ["21\\.5M", "8\\.4M"]),
        gt("bg09-cash", "Cash £24.8M -> £16.2M", true, "numeric", ["NUMERIC_EDIT"], ["24\\.8M", "16\\.2M"], ["24\\.8M", "16\\.2M"]),
        gt("bg09-rec", "Receivables £27.2M -> £31.4M", true, "numeric", ["NUMERIC_EDIT"], ["27\\.2M", "31\\.4M"], ["27\\.2M", "31\\.4M"]),
        gt("bg09-debt", "Senior Debt £41.0M -> £62.0M", true, "numeric", ["NUMERIC_EDIT"], ["41\\.0M", "62\\.0M"], ["41\\.0M", "62\\.0M"]),
        gt("bg09-ins2", "Inserted Lease Liabilities", false, "table_row", ["TABLE_ROW"], ["Lease Liabilities"], ["Lease Liabilities"], "right"),
        gt("bg09-del", "Removed Deferred Tax Asset", false, "table_row", ["TABLE_ROW"], ["Deferred Tax Asset"], ["Deferred Tax Asset"], "left"),
        gt("bg09-nd", "Net Debt £16.2M -> £45.8M", true, "numeric", ["NUMERIC_EDIT"], ["16\\.2M", "45\\.8M"], ["16\\.2M", "45\\.8M"]),
        gt("bg09-fcf", "FCF £19.6M -> £9.2M", true, "numeric", ["NUMERIC_EDIT"], ["19\\.6M", "9\\.2M"], ["19\\.6M", "9\\.2M"]),
        gt("bg09-cap", "CapEx (£10.1M) -> (£12.6M)", true, "numeric", ["NUMERIC_EDIT"], ["10\\.1M", "12\\.6M"], ["10\\.1M", "12\\.6M"]),
        gt("bg09-mod1", "shall -> may maintain cash", true, "modal", ["MODAL_NEGATION"], ["shall", "may"], ["shall", "may"]),
        gt("bg09-liq", "Cash reserve £15.0M -> £10.0M", true, "numeric", ["NUMERIC_EDIT"], ["15\\.0M", "10\\.0M"], ["15\\.0M", "10\\.0M"]),
        gt("bg09-mod2", "shall not -> shall include emphasis", true, "modal", ["MODAL_NEGATION"], ["shall not", "shall"], ["shall not"], "left"),
      ],
    });
  }

  // wp-10: Multi-Table Global Freight Rate Card (3p, 18 edits across 3 tables)
  {
    const buildRates = async (v2: boolean) => {
      const ctx = await createLayoutCtx({ headerText: "GLOBAL FREIGHT TARIFF — 2027 SCHEDULE", footerPrefix: "TARIFF SCHEDULE" });
      drawHeading(ctx, "1. EUROPEAN ROAD CORRIDORS", 11);
      drawBorderedTable(
        ctx,
        ["Lane", "Corridor", "Transit", "Rate"],
        [
          ...(v2 ? [["RD-FRA", "London - Frankfurt", "24 hrs", "£315.00"]] : []),
          ["RD-PAR", "London - Paris", "24 hrs", v2 ? "£275.00" : "£240.00"],
          ["RD-AMS", "London - Amsterdam", v2 ? "20 hrs" : "16 hrs", "£260.00"],
          ["RD-DUB", "Manchester - Dublin", "18 hrs", v2 ? "£215.00" : "£185.00"],
          ...(!v2 ? [["RD-BRU", "Dover - Brussels", "14 hrs", "£170.00"]] : []),
          ["RD-MAD", "London - Madrid", "48 hrs", v2 ? "£460.00" : "£410.00"],
        ],
        [75, 210, 95, 105],
      );
      drawHeading(ctx, "2. INTERCONTINENTAL AIR & OCEAN", 11);
      drawBorderedTable(
        ctx,
        ["Code", "Route", "Mode", "Tariff"],
        [
          ["AIR-JFK", "Heathrow - New York JFK", "Air Express", v2 ? "$4.85/kg" : "$4.10/kg"],
          ["AIR-SIN", "Heathrow - Singapore", "Air Priority", v2 ? "$6.20/kg" : "$5.45/kg"],
          ...(v2 ? [["AIR-HND", "Heathrow - Tokyo Haneda", "Air Priority", "$6.90/kg"]] : []),
          ["OCN-RTM", "Felixstowe - Rotterdam", "40ft FCL", v2 ? "€1,420" : "€1,180"],
          ["OCN-SHA", "Southampton - Shanghai", "40ft FCL", v2 ? "$2,890" : "$2,340"],
          ...(!v2 ? [["OCN-HAM", "Immingham - Hamburg", "20ft FCL", "€890"]] : []),
        ],
        [75, 210, 95, 105],
      );
      drawHeading(ctx, "3. ANCILLARY SURCHARGES & SLA", 11);
      drawBorderedTable(
        ctx,
        ["Code", "Surcharge", "Basis", "Fee"],
        [
          ["SUR-01", "Customs Brokerage Clearance", "Per entry", v2 ? "£65.00" : "£52.00"],
          ["SUR-02", "Hazardous ADR Handling", "Per shipment", "£95.00"],
          ...(!v2 ? [["SUR-03", "Weekend Cold-Chain Holding", "Per pallet", "£48.00"]] : []),
          ...(v2 ? [["SUR-05", "EU CBAM Carbon Filing Fee", "Per manifest", "£38.00"]] : []),
          ["SUR-04", "Fuel Escalation Index", "Percentage", v2 ? "14.5%" : "11.0%"],
        ],
        [75, 210, 95, 105],
      );
      drawParagraph(ctx, `Rates remain locked until ${v2 ? "30 Nov 2027" : "31 Dec 2027"} with guaranteed on-time delivery SLA of ${v2 ? "98.5%" : "99.4%"}.`);
      return finalizeDoc(ctx);
    };
    const p = await savePair(corpusDir, "wp-10-multi-table-rates", await buildRates(false), await buildRates(true));
    specs.push({
      id: "wp-10-multi-table-rates",
      name: "Multi-Table Global Freight Tariff (18 Edits)",
      category: "Financial & Tables",
      producer: "pdf-lib",
      ...p,
      editedPagesV2: Array.from({ length: p.pagesB }, (_, i) => i + 1),
      expectedEdits: [
        gt("rt-fra", "Inserted RD-FRA", false, "table_row", ["TABLE_ROW"], ["RD-FRA"], ["RD-FRA"], "right"),
        gt("rt-par", "RD-PAR £240.00 -> £275.00", true, "numeric", ["NUMERIC_EDIT"], ["240\\.00", "275\\.00"], ["275\\.00"], "right"),
        gt("rt-ams", "RD-AMS 16 hrs -> 20 hrs", true, "numeric", ["NUMERIC_EDIT"], ["16", "20"], ["16", "20"]),
        gt("rt-dub", "RD-DUB £185.00 -> £215.00", true, "numeric", ["NUMERIC_EDIT"], ["185\\.00", "215\\.00"], ["185\\.00", "215\\.00"]),
        gt("rt-bru", "Removed RD-BRU", false, "table_row", ["TABLE_ROW"], ["RD-BRU"], ["RD-BRU"], "left"),
        gt("rt-mad", "RD-MAD £410.00 -> £460.00", true, "numeric", ["NUMERIC_EDIT"], ["410\\.00", "460\\.00"], ["410\\.00", "460\\.00"]),
        gt("rt-jfk", "AIR-JFK $4.10/kg -> $4.85/kg", true, "numeric", ["NUMERIC_EDIT"], ["4\\.10", "4\\.85"], ["4\\.10", "4\\.85"]),
        gt("rt-sin", "AIR-SIN $5.45/kg -> $6.20/kg", true, "numeric", ["NUMERIC_EDIT"], ["5\\.45", "6\\.20"], ["5\\.45", "6\\.20"]),
        gt("rt-hnd", "Inserted AIR-HND", false, "table_row", ["TABLE_ROW"], ["AIR-HND"], ["AIR-HND"], "right"),
        gt("rt-rtm", "OCN-RTM €1,180 -> €1,420", true, "numeric", ["NUMERIC_EDIT"], ["1,180", "1,420"], ["1,180", "1,420"]),
        gt("rt-sha", "OCN-SHA $2,340 -> $2,890", true, "numeric", ["NUMERIC_EDIT"], ["2,340", "2,890"], ["2,340", "2,890"]),
        gt("rt-ham", "Removed OCN-HAM", false, "table_row", ["TABLE_ROW"], ["OCN-HAM"], ["OCN-HAM"], "left"),
        gt("rt-s01", "SUR-01 £52.00 -> £65.00", true, "numeric", ["NUMERIC_EDIT"], ["52\\.00", "65\\.00"], ["52\\.00", "65\\.00"]),
        gt("rt-s03", "Removed SUR-03", false, "table_row", ["TABLE_ROW"], ["SUR-03"], ["SUR-03"], "left"),
        gt("rt-s05", "Inserted SUR-05", false, "table_row", ["TABLE_ROW"], ["SUR-05"], ["SUR-05"], "right"),
        gt("rt-s04", "SUR-04 11.0% -> 14.5%", true, "numeric", ["NUMERIC_EDIT"], ["11\\.0%", "14\\.5%"], ["11\\.0%", "14\\.5%"]),
        gt("rt-dt", "Lock date 31 Dec 2027 -> 30 Nov 2027", true, "numeric", ["NUMERIC_EDIT"], ["31 Dec 2027", "30 Nov 2027"], ["31 Dec", "30 Nov"]),
        gt("rt-sla", "SLA 99.4% -> 98.5%", true, "numeric", ["NUMERIC_EDIT"], ["99\\.4%", "98\\.5%"], ["99\\.4%", "98\\.5%"]),
      ],
    });
  }

  // wp-11: Financial Covenants & Units Torture Sheet (2p, 20 edits covering every currency/unit/modal)
  {
    const buildNumeric = async (v2: boolean) => {
      const ctx = await createLayoutCtx({ headerText: "FINANCIAL UNITS & COVENANT MATRIX", footerPrefix: "COVENANT SPEC" });
      drawHeading(ctx, "TREASURY NUMERIC, UNIT & MODAL TORTURE SHEET", 12);
      const lines = [
        `1. Sterling Tranche Facility Principal: ${v2 ? "£78.5M" : "£65.0M"} drawn at closing.`,
        `2. US Dollar Revolving Tranche Limit: ${v2 ? "$42.25M" : "$50.00M"} committed across syndicate banks.`,
        `3. Euro Bilateral Working Capital Line: ${v2 ? "€19.4M" : "€15.8M"} available in Amsterdam.`,
        `4. Applicable Floating Margin Spread: ${v2 ? "285 bps" : "210 bps"} over compounded SONIA.`,
        `5. ESG Sustainability Margin Step-Up: ${v2 ? "2.25 pp" : "1.50 pp"} penalty upon missed assurance.`,
        `6. Maximum Senior Net Leverage Ratio: ${v2 ? "3.10x" : "3.75x"} trailing consolidated EBITDA.`,
        `7. Minimum Interest Coverage Ratio: ${v2 ? "4.25x" : "3.50x"} tested semi-annually.`,
        `8. Service Availability Uptime Floor: ${v2 ? "99.90%" : "99.98%"} excluding maintenance.`,
        `9. Final Scheduled Maturity Date (ISO): ${v2 ? "2029-06-30" : "2028-12-31"} without extension.`,
        `10. Annual Compliance Certificate Date: ${v2 ? "30 Apr 2027" : "15 Mar 2027"} signed by CFO.`,
        `11. Voltage Rail Operating Tolerance: ${v2 ? "+/- 2%" : "+/- 5%"} under full load.`,
        `12. Ambient Thermal Operating Floor: ${v2 ? "-10 C" : "-25 C"} in continuous outdoor service.`,
        `13. Critical Incident Escalation SLA: ${v2 ? "72 hours" : "12 hours"} from detection.`,
        `14. Invoice Settlement Grace Period: ${v2 ? "45 days" : "15 days"} from invoice date.`,
        `15. Negative Equity Reserve Adjustment: ${v2 ? "(£6.8M)" : "(£3.4M)"} recognised in Q4.`,
        `16. Borrower ${v2 ? "may" : "must"} prepay excess cash sweep amounts within ten days.`,
        `17. Security Agent ${v2 ? "shall not" : "shall"} release pledged subsidiary shares prior to discharge.`,
        `18. Permitted Indebtedness basket is ${v2 ? "subject to" : "unconditional"} majority lender approval.`,
        `19. Licensor grants a ${v2 ? "non-exclusive" : "exclusive"} global manufacturing right.`,
        `20. Guarantee obligation remains ${v2 ? "revocable" : "irrevocable"} during the commitment period.`,
      ];
      for (const l of lines) drawParagraph(ctx, l, { gapAfter: 6 });
      return finalizeDoc(ctx);
    };
    const p = await savePair(corpusDir, "wp-11-numeric-torture", await buildNumeric(false), await buildNumeric(true));
    specs.push({
      id: "wp-11-numeric-torture",
      name: "Units, Currencies & Modals Torture (20 HIGH)",
      category: "Financial & Tables",
      producer: "pdf-lib",
      ...p,
      editedPagesV2: [1],
      expectedEdits: [
        gt("nt-1", "£65.0M -> £78.5M", true, "numeric", ["NUMERIC_EDIT"], ["65\\.0M", "78\\.5M"], ["65\\.0M", "78\\.5M"]),
        gt("nt-2", "$50.00M -> $42.25M", true, "numeric", ["NUMERIC_EDIT"], ["50\\.00M", "42\\.25M"], ["50\\.00M", "42\\.25M"]),
        gt("nt-3", "€15.8M -> €19.4M", true, "numeric", ["NUMERIC_EDIT"], ["15\\.8M", "19\\.4M"], ["15\\.8M", "19\\.4M"]),
        gt("nt-4", "210 bps -> 285 bps", true, "numeric", ["NUMERIC_EDIT"], ["210", "285"], ["210", "285"]),
        gt("nt-5", "1.50 pp -> 2.25 pp", true, "numeric", ["NUMERIC_EDIT"], ["1\\.50", "2\\.25"], ["1\\.50", "2\\.25"]),
        gt("nt-6", "3.75x -> 3.10x", true, "numeric", ["NUMERIC_EDIT"], ["3\\.75x", "3\\.10x"], ["3\\.75x", "3\\.10x"]),
        gt("nt-7", "3.50x -> 4.25x", true, "numeric", ["NUMERIC_EDIT"], ["3\\.50x", "4\\.25x"], ["3\\.50x", "4\\.25x"]),
        gt("nt-8", "99.98% -> 99.90%", true, "numeric", ["NUMERIC_EDIT"], ["99\\.98%", "99\\.90%"], ["99\\.98%", "99\\.90%"]),
        gt("nt-9", "2028-12-31 -> 2029-06-30", true, "numeric", ["NUMERIC_EDIT"], ["2028-12-31", "2029-06-30"], ["2028-12-31", "2029-06-30"]),
        gt("nt-10", "15 Mar 2027 -> 30 Apr 2027", true, "numeric", ["NUMERIC_EDIT"], ["15 Mar", "30 Apr"], ["15 Mar", "30 Apr"]),
        gt("nt-11", "+/- 5% -> +/- 2%", true, "numeric", ["NUMERIC_EDIT"], ["5%", "2%"], ["5%", "2%"]),
        gt("nt-12", "-25 C -> -10 C", true, "numeric", ["NUMERIC_EDIT"], ["-25", "-10"], ["-25", "-10"]),
        gt("nt-13", "12 hours -> 72 hours", true, "numeric", ["NUMERIC_EDIT"], ["12", "72"], ["12", "72"]),
        gt("nt-14", "15 days -> 45 days", true, "numeric", ["NUMERIC_EDIT"], ["15", "45"], ["15", "45"]),
        gt("nt-15", "(£3.4M) -> (£6.8M)", true, "numeric", ["NUMERIC_EDIT"], ["3\\.4M", "6\\.8M"], ["3\\.4M", "6\\.8M"]),
        gt("nt-16", "must -> may prepay", true, "modal", ["MODAL_NEGATION"], ["must", "may"], ["must", "may"]),
        gt("nt-17", "shall -> shall not release", true, "modal", ["MODAL_NEGATION"], ["shall", "shall not"], ["shall not"], "right"),
        gt("nt-18", "unconditional -> subject to", true, "modal", ["MODAL_NEGATION"], ["unconditional", "subject to"], ["unconditional", "subject to"]),
        gt("nt-19", "exclusive -> non-exclusive", true, "modal", ["MODAL_NEGATION"], ["exclusive", "non-exclusive"], ["non-exclusive"], "right"),
        gt("nt-20", "irrevocable -> revocable", true, "modal", ["MODAL_NEGATION"], ["irrevocable", "revocable"], ["irrevocable", "revocable"]),
      ],
    });
  }

  // wp-12: 3-Column Market Research Brief (2p, 10 edits — tests N-column generalization!)
  {
    const build3Col = async (v2: boolean) => {
      const ctx = await createLayoutCtx({ headerText: "MACRO RESEARCH DIGEST — 3-COLUMN EDITION", footerPrefix: "MACRO BRIEF" });
      ctx.page.drawText("EUROPEAN SEMICONDUCTOR SUPPLY DIGEST", { x: 36, y: 786, size: 12, font: ctx.bold, color: rgb(0.06, 0.06, 0.06) });
      const colXs = [36, 214, 392];
      const colW = 160;
      const cols: string[][] = [
        [
          `1. Wafer Capacity. European foundry utilisation averaged ${v2 ? "84.5%" : "89.2%"} during Q3 while silicon carbide lead times dropped to ${v2 ? "11 weeks" : "16 weeks"}.`,
          ...(v2 ? ["Dresden fab expansion added 14,000 monthly wafer starts ahead of schedule in November."] : []),
          "Equipment orders across lithography vendors remained resilient with backlog coverage above eighteen months.",
        ],
        [
          `2. Pricing & Margins. Blended automotive microcontroller ASP adjusted by ${v2 ? "-3.4%" : "+2.1%"} while foundry gross margin held near ${v2 ? "44.0%" : "47.5%"}.`,
          `Supply agreements now stipulate that buyers ${v2 ? "may cancel" : "must honour"} rolling ninety-day non-cancellable windows.`,
          "Packaging capacity in Dresden and Graz operated at near-full shift allocation throughout autumn.",
        ],
        [
          `3. Sector Valuation. Sector EV/EBITDA trades at ${v2 ? "12.4x" : "14.8x"} forward earnings with aggregate capital spending projected at ${v2 ? "€18.6B" : "€16.2B"}.`,
          `Export licensing rules ${v2 ? "shall not" : "shall"} restrict legacy 65nm industrial power controller shipments.`,
          `Our top-pick fair value target moves to ${v2 ? "€92.00" : "€104.50"} per share.`,
        ],
      ];
      cols.forEach((paras, ci) => {
        let y = 758;
        for (const para of paras) {
          for (const line of wrapWords(para, ctx.regular, 8.4, colW)) {
            ctx.page.drawText(line, { x: colXs[ci]!, y, size: 8.4, font: ctx.regular, color: rgb(0.1, 0.1, 0.1) });
            y -= 11.8;
          }
          y -= 9;
        }
      });
      return finalizeDoc(ctx);
    };
    const p = await savePair(corpusDir, "wp-12-three-col", await build3Col(false), await build3Col(true));
    specs.push({
      id: "wp-12-three-col",
      name: "3-Column Market Research Brief (10 Edits)",
      category: "Financial & Tables",
      producer: "pdf-lib",
      ...p,
      editedPagesV2: [1],
      expectedEdits: [
        gt("c3-util", "Utilisation 89.2% -> 84.5%", true, "numeric", ["NUMERIC_EDIT"], ["89\\.2%", "84\\.5%"], ["89\\.2%", "84\\.5%"]),
        gt("c3-wk", "Lead times 16 weeks -> 11 weeks", true, "numeric", ["NUMERIC_EDIT"], ["16", "11"], ["16", "11"]),
        gt("c3-ins", "Inserted Dresden fab expansion paragraph", false, "insert", ["TEXT_EDIT"], ["Dresden fab expansion"], ["Dresden fab expansion"], "right"),
        gt("c3-asp", "ASP +2.1% -> -3.4%", true, "numeric", ["NUMERIC_EDIT"], ["2\\.1%", "3\\.4%"], ["2\\.1%", "3\\.4%"]),
        gt("c3-gm", "Gross margin 47.5% -> 44.0%", true, "numeric", ["NUMERIC_EDIT"], ["47\\.5%", "44\\.0%"], ["47\\.5%", "44\\.0%"]),
        gt("c3-mod1", "must honour -> may cancel", true, "modal", ["MODAL_NEGATION"], ["must", "may"], ["must", "may"]),
        gt("c3-mult", "Multiple 14.8x -> 12.4x", true, "numeric", ["NUMERIC_EDIT"], ["14\\.8x", "12\\.4x"], ["14\\.8x", "12\\.4x"]),
        gt("c3-cap", "CapEx €16.2B -> €18.6B", true, "numeric", ["NUMERIC_EDIT"], ["16\\.2B", "18\\.6B"], ["16\\.2B", "18\\.6B"]),
        gt("c3-mod2", "shall -> shall not restrict", true, "modal", ["MODAL_NEGATION"], ["shall", "shall not"], ["shall not"], "right"),
        gt("c3-pt", "Price target €104.50 -> €92.00", true, "numeric", ["NUMERIC_EDIT"], ["104\\.50", "92\\.00"], ["104\\.50", "92\\.00"]),
      ],
    });
  }

  // =========================================================================
  // CATEGORY C: TECHNICAL, ENGINEERING & EDGE TYPOGRAPHY (4 archetypes, ~62 edits)
  // =========================================================================

  // wp-13: Industrial Hardware Datasheet (3p, 18 edits + moved sections)
  {
    const buildHw = async (v2: boolean) => {
      const ctx = await createLayoutCtx({ headerText: "AERO-DRIVE CONTROLLER MK-IV — ENGINEERING SPEC", footerPrefix: "ENGINEERING DATASHEET" });
      drawHeading(ctx, `AERO-DRIVE MK-IV — ${v2 ? "RELEASE CANDIDATE" : "PRODUCTION BASELINE"}`, 12.5);
      drawBorderedTable(
        ctx,
        ["Spec ID", "Parameter", "Limit", "Notes"],
        [
          ["BOOT-01", "Cold Boot Latency", v2 ? "250 ms" : "120 ms", "CAN-FD ready"],
          ["PWR-02", "Core Rail Voltage", v2 ? "3.3 V +/- 2%" : "3.3 V +/- 5%", "Full load"],
          ["THM-03", "Cold Operating Floor", v2 ? "-10 C" : "-20 C", "Continuous"],
          ["THM-04", "Peak Junction Limit", v2 ? "115 C" : "125 C", "Derated"],
          ["EMC-05", "Radiated Emissions", v2 ? "38 dB" : "42 dB", "CISPR-25"],
          ["WGT-06", "Enclosure Mass", v2 ? "2.8 kg" : "2.4 kg", "IP67 cast"],
          ["MEM-07", "Onboard Telemetry RAM", v2 ? "512 MB" : "256 MB", "ECC SRAM"],
          ["CLK-08", "Watchdog Timeout", v2 ? "80 ms" : "50 ms", "Hardware reset"],
          ...(v2 ? [["SEC-09", "Secure Boot RSA Key", "4096 bits", "HSM signed"]] : []),
        ],
        [70, 175, 115, 125],
      );
      drawParagraph(ctx, `2.1 Firmware Signature Check. The bootloader ${v2 ? "should" : "must"} verify ECDSA signatures prior to jumping to application flash.`);
      drawParagraph(ctx, `2.2 CAN Bus Termination. External harnesses ${v2 ? "may" : "shall"} include dual 120-ohm termination resistors across twisted-pair lines.`);
      if (!v2) {
        drawParagraph(ctx, "3.1 Thermal Shutdown Failsafe. When internal junction telemetry exceeds 85 C for three consecutive intervals, the controller opens the high-side relay within 50 ms.");
      }
      for (let i = 1; i <= 5; i++) drawParagraph(ctx, fillerParagraph("4", i));
      if (v2) {
        drawParagraph(ctx, "5.1 Thermal Shutdown Failsafe. When internal junction telemetry exceeds 75 C for three consecutive intervals, the controller opens the high-side relay within 25 ms.");
        drawParagraph(ctx, "5.2 Field Calibration Advisory. Technicians must execute zero-torque hall-sensor calibration after any gearbox replacement.");
      }
      drawParagraph(ctx, `6.1 Isolation Barrier. Galvanic isolation withstands ${v2 ? "3000 V" : "2500 V"} RMS for sixty seconds without dielectric breakdown.`);
      drawParagraph(ctx, `6.2 Acoustic Noise Floor. Cooling fan output stays below ${v2 ? "54 dB" : "48 dB"} measured at one metre distance.`);
      return finalizeDoc(ctx);
    };
    const p = await savePair(corpusDir, "wp-13-hw-spec", await buildHw(false), await buildHw(true));
    specs.push({
      id: "wp-13-hw-spec",
      name: "Industrial Hardware Spec (17 Edits + Move)",
      category: "Technical & Typography",
      producer: "pdf-lib",
      ...p,
      editedPagesV2: Array.from({ length: p.pagesB }, (_, i) => i + 1),
      expectedEdits: [
        gt("hw-hdr", "PRODUCTION BASELINE -> RELEASE CANDIDATE", false, "text_edit", ["TEXT_EDIT"], ["PRODUCTION", "RELEASE"], ["PRODUCTION", "RELEASE"]),
        gt("hw-b01", "BOOT-01 120 ms -> 250 ms", true, "numeric", ["NUMERIC_EDIT"], ["120", "250"], ["120", "250"]),
        gt("hw-p02", "PWR-02 +/- 5% -> +/- 2%", true, "numeric", ["NUMERIC_EDIT"], ["5%", "2%"], ["5%", "2%"]),
        gt("hw-t03", "THM-03 -20 C -> -10 C", true, "numeric", ["NUMERIC_EDIT"], ["-20", "-10"], ["-20", "-10"]),
        gt("hw-t04", "THM-04 125 C -> 115 C", true, "numeric", ["NUMERIC_EDIT"], ["125", "115"], ["125", "115"]),
        gt("hw-e05", "EMC-05 42 dB -> 38 dB", true, "numeric", ["NUMERIC_EDIT"], ["42", "38"], ["42", "38"]),
        gt("hw-w06", "WGT-06 2.4 kg -> 2.8 kg", true, "numeric", ["NUMERIC_EDIT"], ["2\\.4", "2\\.8"], ["2\\.4", "2\\.8"]),
        gt("hw-m07", "MEM-07 256 MB -> 512 MB", true, "numeric", ["NUMERIC_EDIT"], ["256", "512"], ["256", "512"]),
        gt("hw-c08", "CLK-08 50 ms -> 80 ms", true, "numeric", ["NUMERIC_EDIT"], ["50", "80"], ["50", "80"]),
        gt("hw-s09", "Inserted row SEC-09", false, "table_row", ["TABLE_ROW"], ["SEC-09"], ["SEC-09"], "right"),
        gt("hw-mod1", "must -> should verify ECDSA", true, "modal", ["MODAL_NEGATION"], ["must", "should"], ["must", "should"]),
        gt("hw-mod2", "shall -> may include termination", true, "modal", ["MODAL_NEGATION"], ["shall", "may"], ["shall", "may"]),
        gt("hw-mv", "Section 3.1 moved -> 5.1", false, "move", ["CLAUSE_MOVED"], ["3\\.1", "5\\.1"], ["5\\.1.*Thermal Shutdown"], "right"),
        gt("hw-mvt", "Moved thermal 85 C -> 75 C", true, "numeric", ["NUMERIC_EDIT"], ["85", "75"], ["75 C"], "right"),
        gt("hw-mvm", "Moved relay 50 ms -> 25 ms", true, "numeric", ["NUMERIC_EDIT"], ["50", "25"], ["25 ms"], "right"),
        gt("hw-ins", "Inserted 5.2 Field Calibration Advisory", false, "insert", ["TEXT_EDIT"], ["Field Calibration"], ["Field Calibration"], "right"),
        gt("hw-iso", "Isolation 2500 V -> 3000 V", true, "numeric", ["NUMERIC_EDIT"], ["2500", "3000"], ["2500", "3000"]),
        gt("hw-db", "Acoustic 48 dB -> 54 dB", true, "numeric", ["NUMERIC_EDIT"], ["48", "54"], ["48", "54"]),
      ],
    });
  }

  // wp-14: European Regulatory & Unicode Diacritic Doc (2p, 14 edits)
  {
    const buildEuro = async (v2: boolean) => {
      const ctx = await createLayoutCtx({ headerText: "EUROPEAN CLEARING NOTICE — CROSS-BORDER SETTLEMENT", footerPrefix: "REGULATORY NOTICE" });
      drawHeading(ctx, "EUROPEAN CROSS-BORDER SETTLEMENT SCHEDULE", 12);
      drawParagraph(ctx, `1.1 Clearing Hubs. Settlement instructions route through ${v2 ? "Zürich" : "München"} and Frankfurt clearing members in accordance with Société Générale custody rules.`);
      drawParagraph(ctx, `1.2 Settlement Cycle. Standard equity settlement operates on T+${v2 ? "1" : "2"} business days with cut-off time at ${v2 ? "16:30" : "17:00"} CET.`);
      drawParagraph(ctx, `1.3 Liquidity Haircut. Eligible sovereign bonds carry a collateral haircut of ${v2 ? "4.5%" : "2.5%"} for maturities exceeding ${v2 ? "10 years" : "7 years"}.`);
      drawParagraph(ctx, `1.4 Margin Call Notice. Clearing participants ${v2 ? "shall not" : "shall"} delay intraday variation margin transfers beyond ${v2 ? "60 minutes" : "90 minutes"}.`);
      drawParagraph(ctx, `1.5 Default Fund Contribution. Minimum clearing member guarantee deposit increases from €4,500,000 to ${v2 ? "€6,250,000" : "€5,000,000"} effective ${v2 ? "01 Sep 2027" : "01 Jun 2027"}.`);
      drawParagraph(ctx, `1.6 Reporting Sanctions. Late transaction reports incur an administrative penalty of ${v2 ? "€1,500" : "€750"} per missed daily batch.`);
      drawParagraph(ctx, `1.7 Counterparty Substitution. Clearing House ${v2 ? "may" : "must"} notify affected custodians before novating open derivative positions.`);
      if (v2) {
        drawParagraph(ctx, "1.8 Instant SEPA Fallback. During TARGET2 maintenance windows, qualifying euro transfers automatically reroute over SEPA Instant rails up to €100,000 per instruction.");
      }
      return finalizeDoc(ctx);
    };
    const p = await savePair(corpusDir, "wp-14-euro-unicode", await buildEuro(false), await buildEuro(true));
    specs.push({
      id: "wp-14-euro-unicode",
      name: "European Diacritics & Clearing Notice (13 Edits)",
      category: "Technical & Typography",
      producer: "pdf-lib",
      ...p,
      editedPagesV2: [1],
      expectedEdits: [
        gt("eu-hub", "München -> Zürich", false, "text_edit", ["TEXT_EDIT"], ["M.nchen", "Z.rich"], ["M.nchen", "Z.rich"]),
        gt("eu-t", "T+2 -> T+1", true, "numeric", ["NUMERIC_EDIT", "TEXT_EDIT"], ["T\\+2|2", "T\\+1|1"], ["T\\+1|1"], "right"),
        gt("eu-cut", "Cut-off 17:00 -> 16:30", true, "numeric", ["NUMERIC_EDIT"], ["17:00", "16:30"], ["17:00", "16:30"]),
        gt("eu-hc", "Haircut 2.5% -> 4.5%", true, "numeric", ["NUMERIC_EDIT"], ["2\\.5%", "4\\.5%"], ["2\\.5%", "4\\.5%"]),
        gt("eu-mat", "Maturity 7 years -> 10 years", true, "numeric", ["NUMERIC_EDIT"], ["7", "10"], ["7", "10"]),
        gt("eu-mod1", "shall -> shall not delay", true, "modal", ["MODAL_NEGATION"], ["shall", "shall not"], ["shall not"], "right"),
        gt("eu-min", "Margin transfer 90 -> 60 minutes", true, "numeric", ["NUMERIC_EDIT"], ["90", "60"], ["90", "60"]),
        gt("eu-dep", "Deposit €5,000,000 -> €6,250,000", true, "numeric", ["NUMERIC_EDIT"], ["5,000,000", "6,250,000"], ["5,000,000", "6,250,000"]),
        gt("eu-dt", "Effective 01 Jun 2027 -> 01 Sep 2027", true, "numeric", ["NUMERIC_EDIT"], ["01 Jun 2027", "01 Sep 2027"], ["01 Jun", "01 Sep"]),
        gt("eu-pen", "Penalty €750 -> €1,500", true, "numeric", ["NUMERIC_EDIT"], ["750", "1,500"], ["750", "1,500"]),
        gt("eu-mod2", "must -> may notify custodians", true, "modal", ["MODAL_NEGATION"], ["must", "may"], ["must", "may"]),
        gt("eu-ins", "Inserted 1.8 Instant SEPA Fallback", false, "insert", ["TEXT_EDIT"], ["Instant SEPA"], ["Instant SEPA"], "right"),
      ],
    });
  }

  // wp-15: Dense Nested Legal Sub-Clauses (2p, 14 subtle 1-word surgical edits)
  {
    const buildNested = async (v2: boolean) => {
      const ctx = await createLayoutCtx({ headerText: "REGULATORY COMPLIANCE SCHEDULE — SUB-CLAUSE MATRIX", footerPrefix: "COMPLIANCE ANNEX" });
      drawHeading(ctx, "SCHEDULE 4 — NESTED REGULATORY UNDERTAKINGS", 12);
      const clauses = [
        `(a) Data Retention. Licensee maintains immutable transaction logs for ${v2 ? "7 years" : "5 years"} from settlement.`,
        `(b) Disclosure Format. Statutory notifications are delivered in ${v2 ? "electronic" : "written"} form to the Compliance Officer.`,
        `(c) Cure Period. Non-material reporting defects must be remedied within ${v2 ? "15 days" : "5 days"} of receipt.`,
        `(d) Sub-Licensing. Licensee ${v2 ? "may" : "shall not"} grant affiliate sub-licences across EEA jurisdictions.`,
        `(e) Audit Frequency. Regulator inspections occur no more than ${v2 ? "4" : "2"} times per calendar year.`,
        `(f) Capital Adequacy. Tier-1 regulatory capital ratio stays above ${v2 ? "14.0%" : "12.5%"} at each reporting close.`,
        `(g) Fee Escalation. Annual licence fees increase by no more than ${v2 ? "5.0%" : "3.0%"} per renewal term.`,
        `(h) Disaster Recovery. Backup failover completes within ${v2 ? "4 hours" : "2 hours"} of regional outage.`,
        `(i) Liability Carve-Out. Gross negligence claims remain ${v2 ? "subject to" : "unconditional"} contractual exclusions.`,
        `(j) Insurance Deductible. Maximum cyber policy self-insured retention equals ${v2 ? "£250,000" : "£100,000"}.`,
        `(k) Encryption Standard. Data at rest uses AES-${v2 ? "256" : "128"} hardware-backed key rotation.`,
        `(l) Source Code Escrow. Updated build artefacts are deposited every ${v2 ? "6 months" : "3 months"}.`,
        `(m) Personnel Screening. Background checks ${v2 ? "should" : "must"} complete prior to production root access.`,
        `(n) Suspension Notice. Provider issues ${v2 ? "72 hours" : "24 hours"} advance warning before throttling API traffic.`,
      ];
      for (const c of clauses) drawParagraph(ctx, c, { gapAfter: 7 });
      return finalizeDoc(ctx);
    };
    const p = await savePair(corpusDir, "wp-15-nested-clauses", await buildNested(false), await buildNested(true));
    specs.push({
      id: "wp-15-nested-clauses",
      name: "Nested Sub-Clause Surgical Edits (14 Edits)",
      category: "Technical & Typography",
      producer: "pdf-lib",
      ...p,
      editedPagesV2: [1],
      expectedEdits: [
        gt("nc-a", "5 years -> 7 years", true, "numeric", ["NUMERIC_EDIT"], ["5", "7"], ["5", "7"]),
        gt("nc-b", "written -> electronic", false, "text_edit", ["TEXT_EDIT"], ["written", "electronic"], ["written", "electronic"]),
        gt("nc-c", "5 days -> 15 days", true, "numeric", ["NUMERIC_EDIT"], ["5", "15"], ["5", "15"]),
        gt("nc-d", "shall not -> may grant", true, "modal", ["MODAL_NEGATION"], ["shall not", "may"], ["shall not", "may"]),
        gt("nc-e", "2 -> 4 times", true, "numeric", ["NUMERIC_EDIT"], ["2", "4"], ["2", "4"]),
        gt("nc-f", "12.5% -> 14.0%", true, "numeric", ["NUMERIC_EDIT"], ["12\\.5%", "14\\.0%"], ["12\\.5%", "14\\.0%"]),
        gt("nc-g", "3.0% -> 5.0%", true, "numeric", ["NUMERIC_EDIT"], ["3\\.0%", "5\\.0%"], ["3\\.0%", "5\\.0%"]),
        gt("nc-h", "2 hours -> 4 hours", true, "numeric", ["NUMERIC_EDIT"], ["2", "4"], ["2", "4"]),
        gt("nc-i", "unconditional -> subject to", true, "modal", ["MODAL_NEGATION"], ["unconditional", "subject to"], ["unconditional", "subject to"]),
        gt("nc-j", "£100,000 -> £250,000", true, "numeric", ["NUMERIC_EDIT"], ["100,000", "250,000"], ["100,000", "250,000"]),
        gt("nc-k", "AES-128 -> AES-256", true, "numeric", ["NUMERIC_EDIT", "TEXT_EDIT"], ["128", "256"], ["128", "256"]),
        gt("nc-l", "3 months -> 6 months", true, "numeric", ["NUMERIC_EDIT"], ["3", "6"], ["3", "6"]),
        gt("nc-m", "must -> should complete", true, "modal", ["MODAL_NEGATION"], ["must", "should"], ["must", "should"]),
        gt("nc-n", "24 hours -> 72 hours", true, "numeric", ["NUMERIC_EDIT"], ["24", "72"], ["24", "72"]),
      ],
    });
  }

  // wp-16: High-Churn 40% Policy Rewrite (3p -> 4p, 14 edits)
  {
    const buildChurn = async (v2: boolean) => {
      const ctx = await createLayoutCtx({ headerText: "CORPORATE AI ACCEPTABLE USE POLICY", footerPrefix: "INTERNAL POLICY" });
      drawHeading(ctx, "ENTERPRISE AI & MODEL GOVERNANCE POLICY", 12.5);
      drawParagraph(ctx, `1.1 Approved Model Tier. Staff use approved enterprise LLM endpoints with zero data retention and a daily token ceiling of ${v2 ? "500,000" : "250,000"} tokens per seat.`);
      if (!v2) {
        drawParagraph(ctx, "1.2 Legacy On-Premise GPU Cluster Reservation. Engineering teams reserve local A100 nodes via static spreadsheet sign-ups managed weekly by IT infrastructure.");
      }
      if (v2) {
        drawParagraph(ctx, "1.2 Zero-Trust Inference Gateway. All employee model requests route through the central proxy enforcing automated PII redaction, prompt-injection filtering, and cost attribution tags.");
        drawParagraph(ctx, "1.3 External Agent Plugin Whitelist. Third-party MCP tool servers require formal security sign-off and sandboxed read-only credentials before workspace activation.");
      }
      for (let i = 1; i <= 5; i++) drawParagraph(ctx, fillerParagraph("2", i));
      drawParagraph(ctx, `3.1 Code Review Mandate. AI-generated production pull requests ${v2 ? "must" : "should"} pass automated static analysis and human principal sign-off.`);
      drawParagraph(ctx, `3.2 Training Data Opt-Out. External API vendors ${v2 ? "shall not" : "may"} retain customer prompts for model fine-tuning.`);
      drawParagraph(ctx, `3.3 Shadow AI Spend Threshold. Departmental software purchases exceeding ${v2 ? "£1,000" : "£2,500"} require CTO approval.`);
      drawParagraph(ctx, `3.4 Red-Team Audit Cadence. Adversarial prompt-injection exercises execute every ${v2 ? "90 days" : "180 days"} across customer-facing agents.`);
      if (!v2) {
        drawParagraph(ctx, "3.5 Deprecated Batch Scoring Job. Nightly legacy sentiment scripts running on unpatched virtual machines are scheduled for retirement.");
      }
      if (v2) {
        drawParagraph(ctx, "4.1 Incident Disclosure Window. Suspected model data exfiltration triggers security incident response within 4 hours of alert creation.");
      }
      drawParagraph(ctx, `4.2 Policy Review Cycle. Governance committee updates this policy every ${v2 ? "6 months" : "12 months"} with mandatory staff attestation.`);
      return finalizeDoc(ctx);
    };
    const p = await savePair(corpusDir, "wp-16-high-churn", await buildChurn(false), await buildChurn(true));
    specs.push({
      id: "wp-16-high-churn",
      name: "High-Churn Policy Rewrite (11 Edits)",
      category: "Technical & Typography",
      producer: "pdf-lib",
      ...p,
      editedPagesV2: Array.from({ length: p.pagesB }, (_, i) => i + 1),
      expectedEdits: [
        gt("ch-tok", "Token ceiling 250,000 -> 500,000", true, "numeric", ["NUMERIC_EDIT"], ["250,000", "500,000"], ["250,000", "500,000"]),
        gt("ch-del1", "Removed 1.2 Legacy GPU Cluster", false, "delete", ["TEXT_EDIT"], ["A100 nodes"], ["A100 nodes"], "left"),
        gt("ch-ins1", "Inserted 1.2 Zero-Trust Inference Gateway", false, "insert", ["TEXT_EDIT"], ["Zero-Trust Inference Gateway"], ["Zero-Trust Inference Gateway"], "right"),
        gt("ch-ins2", "Inserted 1.3 External Agent Plugin Whitelist", false, "insert", ["TEXT_EDIT"], ["Plugin Whitelist"], ["Plugin Whitelist"], "right"),
        gt("ch-mod1", "should -> must pass analysis", true, "modal", ["MODAL_NEGATION"], ["should", "must"], ["should", "must"]),
        gt("ch-mod2", "may -> shall not retain prompts", true, "modal", ["MODAL_NEGATION"], ["may", "shall not"], ["shall not"], "right"),
        gt("ch-spd", "Spend threshold £2,500 -> £1,000", true, "numeric", ["NUMERIC_EDIT"], ["2,500", "1,000"], ["2,500", "1,000"]),
        gt("ch-rt", "Red-team 180 days -> 90 days", true, "numeric", ["NUMERIC_EDIT"], ["180", "90"], ["180", "90"]),
        gt("ch-del2", "Removed 3.5 Deprecated Batch Scoring", false, "delete", ["TEXT_EDIT"], ["Deprecated Batch Scoring"], ["Deprecated Batch Scoring"], "left"),
        gt("ch-ins3", "Inserted 4.1 Incident Disclosure Window", false, "insert", ["TEXT_EDIT"], ["Incident Disclosure Window"], ["Incident Disclosure Window"], "right"),
        gt("ch-rev", "Review cycle 12 months -> 6 months", true, "numeric", ["NUMERIC_EDIT"], ["12", "6"], ["12", "6"]),
      ],
    });
  }

  // =========================================================================
  // CATEGORY D: WILD THIRD-PARTY PDF PRODUCERS (Chrome, LibreOffice, PyMuPDF)
  // =========================================================================
  const wildSpecs = await generateWildProducerArchetypes(corpusDir);
  specs.push(...wildSpecs);

  // =========================================================================
  // CATEGORY E: SCALE STRESS CURVE (16p, 50p, 100p) + IDENTITY + SCANNED GUARD
  // =========================================================================
  const buildScaleFacility = async (targetPages: number, v2: boolean) => {
    const ctx = await createLayoutCtx({
      headerText: `SYNDICATED SENIOR CREDIT AGREEMENT — ${targetPages}-PAGE SCALE BENCHMARK`,
      footerPrefix: "CONFIDENTIAL CREDIT FACILITY",
    });
    drawHeading(ctx, `SYNDICATED CREDIT FACILITY (${targetPages}P BENCHMARK)`, 13);
    const clausesPerPage = 19;
    const totalClauses = targetPages * clausesPerPage;
    // Pick 8 deterministic clauses spread evenly from 10% to 95% of the document.
    const pos = [
      Math.floor(totalClauses * 0.12),
      Math.floor(totalClauses * 0.24),
      Math.floor(totalClauses * 0.36),
      Math.floor(totalClauses * 0.48),
      Math.floor(totalClauses * 0.60),
      Math.floor(totalClauses * 0.72),
      Math.floor(totalClauses * 0.84),
      Math.floor(totalClauses * 0.94),
    ];

    for (let i = 1; i <= totalClauses; i++) {
      if (i === 4 && v2) {
        drawParagraph(ctx, "1.4A Sustainability Margin Ratchet. Applicable Margin adjusts annually by plus or minus five basis points upon independently assured Scope 1 and Scope 2 carbon intensity verification delivered within ninety days of year end.");
        drawParagraph(ctx, "1.4B Sovereign Sanctions Undertaking. No utilisation proceeds may directly or indirectly finance designated entities or sanctioned trade corridors under UK OFSI, EU, or US OFAC regulations.");
      }
      if (i === pos[0]) {
        drawParagraph(ctx, `Clause ${i}. Applicable Margin. Loans bear interest at SONIA plus ${v2 ? "275 bps" : "225 bps"} per annum payable quarterly.`);
      } else if (i === pos[1]) {
        drawParagraph(ctx, `Clause ${i}. Maximum Leverage. Consolidated Net Debt to EBITDA must not exceed ${v2 ? "3.00x" : "3.50x"} on any test date.`);
      } else if (i === pos[2]) {
        drawParagraph(ctx, `Clause ${i}. Negative Pledge. Without Majority Lender consent, any Obligor ${v2 ? "may" : "shall not"} create security interests over core operating assets.`);
      } else if (i === pos[3]) {
        drawParagraph(ctx, `Clause ${i}. Minimum Liquidity. Unrestricted cash reserves must remain above ${v2 ? "£18,000,000" : "£25,000,000"} at quarter end.`);
      } else if (i === pos[4]) {
        drawParagraph(ctx, `Clause ${i}. Permitted Disposals. Aggregate asset disposals in any financial year are capped at ${v2 ? "£12,500,000" : "£7,500,000"}.`);
      } else if (i === pos[5]) {
        drawParagraph(ctx, `Clause ${i}. Financial Reporting. Audited annual accounts are delivered within ${v2 ? "150 days" : "120 days"} of financial year end.`);
      } else if (i === pos[6]) {
        drawParagraph(ctx, `Clause ${i}. Dividend Restriction. Borrower ${v2 ? "shall not" : "may"} declare shareholder distributions while leverage exceeds target.`);
      } else if (i === pos[7]) {
        drawParagraph(ctx, `Clause ${i}. Final Maturity. All outstanding principal falls due on ${v2 ? "30 Sep 2031" : "31 Mar 2031"} in cleared funds.`);
      } else {
        drawParagraph(ctx, `Clause ${i}. Standard Facility Provision ${i}. Each Obligor maintains books, statutory registers, insurance policies, and regulatory licences in good standing across all operating jurisdictions.`);
      }
    }
    return finalizeDoc(ctx);
  };

  for (const [id, pages] of [
    ["wp-21-scale-16p", 16],
    ["wp-22-scale-50p", 50],
    ["wp-23-scale-100p", 100],
  ] as const) {
    const a = await buildScaleFacility(pages, false);
    const b = await buildScaleFacility(pages, true);
    const p = await savePair(corpusDir, id, a, b);
    const editedPagesV2 = [
      1,
      Math.max(1, Math.round(p.pagesB * 0.12)),
      Math.round(p.pagesB * 0.24),
      Math.round(p.pagesB * 0.36),
      Math.round(p.pagesB * 0.48),
      Math.round(p.pagesB * 0.60),
      Math.round(p.pagesB * 0.72),
      Math.round(p.pagesB * 0.84),
      Math.round(p.pagesB * 0.94),
    ];
    specs.push({
      id,
      name: `${pages}-Page Credit Facility Scale Stress`,
      category: "Scale & Safety",
      producer: "pdf-lib",
      ...p,
      editedPagesV2: Array.from(new Set(editedPagesV2)),
      expectedEdits: [
        gt(`${id}-i1`, "Inserted 1.4A Sustainability Ratchet", false, "insert", ["TEXT_EDIT"], ["Sustainability Margin Ratchet"], ["Sustainability Margin Ratchet"], "right"),
        gt(`${id}-i2`, "Inserted 1.4B Sovereign Sanctions", false, "insert", ["TEXT_EDIT"], ["Sovereign Sanctions"], ["Sovereign Sanctions"], "right"),
        gt(`${id}-bps`, "Margin 225 bps -> 275 bps", true, "numeric", ["NUMERIC_EDIT"], ["225", "275"], ["225", "275"]),
        gt(`${id}-lev`, "Leverage 3.50x -> 3.00x", true, "numeric", ["NUMERIC_EDIT"], ["3\\.50x", "3\\.00x"], ["3\\.50x", "3\\.00x"]),
        gt(`${id}-mod1`, "shall not -> may create security", true, "modal", ["MODAL_NEGATION"], ["shall not", "may"], ["shall not", "may"]),
        gt(`${id}-liq`, "Liquidity £25M -> £18M", true, "numeric", ["NUMERIC_EDIT"], ["25,000,000", "18,000,000"], ["25,000,000", "18,000,000"]),
        gt(`${id}-dsp`, "Disposals £7.5M -> £12.5M", true, "numeric", ["NUMERIC_EDIT"], ["7,500,000", "12,500,000"], ["7,500,000", "12,500,000"]),
        gt(`${id}-rep`, "Reporting 120 days -> 150 days", true, "numeric", ["NUMERIC_EDIT"], ["120", "150"], ["120", "150"]),
        gt(`${id}-mod2`, "may -> shall not declare dividends", true, "modal", ["MODAL_NEGATION"], ["may", "shall not"], ["may", "shall not"]),
        gt(`${id}-mat`, "Maturity 31 Mar 2031 -> 30 Sep 2031", true, "numeric", ["NUMERIC_EDIT"], ["31 Mar 2031", "30 Sep 2031"], ["31 Mar", "30 Sep"]),
      ],
    });
  }

  // wp-24: Scanned Image-Only Exhibit (V2 Safety Guard) + Identity Check uses existing pairs
  {
    const scanImgA = makePng(220, 300, (_x, y) => (y % 18 < 3 ? [190, 190, 186] : [244, 243, 238]));
    const scanImgB = makePng(220, 300, (x, y) => (x > 30 && x < 180 && y > 120 && y < 170 ? [120, 120, 118] : y % 18 < 3 ? [190, 190, 186] : [244, 243, 238]));
    const buildScan = async (v2: boolean) => {
      const ctx = await createLayoutCtx({});
      const p1 = await ctx.doc.embedPng(scanImgA);
      ctx.page.drawImage(p1, { x: 0, y: 0, width: 595, height: 842 });
      addNewPage(ctx);
      const p2 = await ctx.doc.embedPng(v2 ? scanImgB : scanImgA);
      ctx.page.drawImage(p2, { x: 0, y: 0, width: 595, height: 842 });
      return finalizeDoc(ctx);
    };
    const p = await savePair(corpusDir, "wp-24-scanned-guard", await buildScan(false), await buildScan(true));
    specs.push({
      id: "wp-24-scanned-guard",
      name: "Scanned Image-Only Exhibit (V2 Safety Guard)",
      category: "Scale & Safety",
      producer: "pdf-lib",
      ...p,
      expectUnreadable: true,
      editedPagesV2: [2],
      expectedEdits: [],
    });
  }

  await writeFile(join(corpusDir, "manifest.json"), JSON.stringify(specs, null, 2));
  const totalEdits = specs.reduce((s, x) => s + x.expectedEdits.length, 0);
  const totalHigh = specs.reduce((s, x) => s + x.expectedEdits.filter((e) => e.highRisk).length, 0);
  const totalPages = specs.reduce((s, x) => s + x.pagesA + x.pagesB, 0);
  console.log(
    `Generated Whitepaper Corpus: ${specs.length} archetypes · ${totalEdits} ground-truth edits (${totalHigh} HIGH) · ${totalPages} total PDF pages across 4 producers -> ${corpusDir}`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
