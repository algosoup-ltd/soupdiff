import { readFileSync } from "node:fs";
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import { buildHardArchetypeById, HARD_ARCHETYPE_SPECS } from "./buildHardArchetypes.js";

export interface SamplePairSpec {
  id: string;
  title: string;
  shortLabel: string;
  genre: string;
  subtitle: string;
  fileNameA: string;
  fileNameB: string;
  highlights: string[];
}

export interface BuiltSamplePair {
  spec: SamplePairSpec;
  pdfA: Uint8Array;
  pdfB: Uint8Array;
}

export const DEMO_SAMPLE_SPECS: SamplePairSpec[] = [
  {
    id: "msa-contract",
    title: "Master Supply Agreement",
    shortLabel: "Legal MSA (3p → 4p)",
    genre: "Corporate Legal Contract",
    subtitle:
      "Page-1 clause insertion reflows a 3-page MSA onto 4 pages, moves Clause 6.2 → 7.1 with a payment-term change, inserts a pricing row, edits £14.20 → £14.80, and negates a breach obligation.",
    fileNameA: "msa-contract-v1.pdf",
    fileNameB: "msa-contract-v2.pdf",
    highlights: [
      "Reflow across 3→4 shifted pages (0 false positives)",
      "14 repeating headers/footers suppressed",
      "Clause 6.2 moved → 7.1 (30 → 90 days)",
      "Bordered pricing table row + £14.20 → £14.80",
      "shall → shall not HIGH negation",
    ],
  },
  {
    id: "sec-filing",
    title: "Form 10-Q Quarterly Filing",
    shortLabel: "2-Col 10-Q Filing (2p)",
    genre: "Two-Column Financial Filing",
    subtitle:
      "Multi-page two-column regulatory filing where a Column 1 insertion pushes text across columns & pages, splits hyphenated words, cuts guidance $48.2M → $44.9M, and softens a disclosure duty.",
    fileNameA: "sec-filing-v1.pdf",
    fileNameB: "sec-filing-v2.pdf",
    highlights: [
      "XY-cut two-column reading order",
      "Cross-column reflow + de-hyphenation",
      "$48.2M → $44.9M & 14.5% → 11.8% margin",
      "must disclose → may elect to disclose",
    ],
  },
  {
    id: "rate-card",
    title: "European Freight & SLA Rate Card",
    shortLabel: "Multi-Table Rate Card (2p)",
    genre: "Commercial Pricing Schedule",
    subtitle:
      "Multi-table commercial rate card with 2 new freight lanes inserted at the top, 1 deprecated add-on removed, quiet unit-rate bumps, SLA lowered 99.95% → 99.90%, and expiry pulled forward.",
    fileNameA: "rate-card-v1.pdf",
    fileNameB: "rate-card-v2.pdf",
    highlights: [
      "2 inserted rows without cascading cell noise",
      "£240.00 → £275.00 & £185.00 → £210.00",
      "99.95% → 99.90% SLA & date change",
      "Removed deprecated add-on row",
    ],
  },
  {
    id: "tech-spec",
    title: "XG-400 Edge Gateway Datasheet",
    shortLabel: "Hardware Spec (2p)",
    genre: "Engineering Specification",
    subtitle:
      "Technical hardware specification with revision headers (Rev 2.1 → 2.2), parameter tolerance tables (ms, V, °C), moved thermal failsafe section, and a weakened firmware signing requirement.",
    fileNameA: "tech-spec-v1.pdf",
    fileNameB: "tech-spec-v2.pdf",
    highlights: [
      "Revision headers suppressed cleanly",
      "120 ms → 250 ms & 3.3 V ± 5% → ± 2%",
      "Moved §4.2 → §5.1 (85 °C → 75 °C)",
      "must verify → should verify HIGH modal",
    ],
  },
  {
    id: "offer-letter",
    title: "Executive Offer Letter",
    shortLabel: "1-Page Offer Letter (1p)",
    genre: "Single-Page Letterhead",
    subtitle:
      "Clean single-page executive offer letter proving top/bottom letterhead body lines are never stripped on 1-page docs while escalating salary, bonus, vesting, and clawback changes.",
    fileNameA: "offer-letter-v1.pdf",
    fileNameB: "offer-letter-v2.pdf",
    highlights: [
      "1-page guard preserves top & bottom text",
      "£115,000 → £128,000 & 15% → 20% bonus",
      "4 years → 3 years & 12 → 6 month cliff",
      "shall be repayable → shall not be repayable",
    ],
  },
  ...HARD_ARCHETYPE_SPECS,
  {
    id: "scanned-exhibit",
    title: "Scanned Amendment Exhibit (V2 Guard + Local OCR)",
    shortLabel: "Scanned Exhibit (V2 Guard + OCR)",
    genre: "Image-Only Scanned PDF",
    subtitle:
      "Rasterised image-only contract with zero embedded text layer — trips the honest V2 guard immediately, then offers 1-click local browser WASM OCR (0 bytes uploaded) to surface GBP 50,000 → GBP 75,000, shall notify → shall not notify, and 14 → 30 days.",
    fileNameA: "scanned-exhibit-v1.pdf",
    fileNameB: "scanned-exhibit-v2.pdf",
    highlights: [
      "Zero text layer detected on Pages 1–2",
      "Explicit SCANNED_LOW_TEXT_LAYER guard",
      "1-click local Tesseract WASM OCR fallback",
    ],
  },
];

// --- Layout helper primitives (pure pdf-lib, deterministic coordinates) ---

const PAGE_W = 595.28; // A4 width in pt
const PAGE_H = 841.89; // A4 height in pt

function wrapLines(text: string, font: PDFFont, size: number, maxWidth: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let current = "";
  for (const w of words) {
    const candidate = current ? `${current} ${w}` : w;
    if (font.widthOfTextAtSize(candidate, size) <= maxWidth) {
      current = candidate;
    } else {
      if (current) lines.push(current);
      current = w;
    }
  }
  if (current) lines.push(current);
  return lines;
}

class FlowingDoc {
  doc: PDFDocument;
  pages: PDFPage[] = [];
  page!: PDFPage;
  y = 0;
  marginX: number;
  marginTop: number;
  marginBottom: number;
  headerText?: string;
  footerPrefix?: string;
  bodyFont!: PDFFont;
  boldFont!: PDFFont;
  monoFont!: PDFFont;

  constructor(
    doc: PDFDocument,
    opts: {
      marginX?: number;
      marginTop?: number;
      marginBottom?: number;
      headerText?: string;
      footerPrefix?: string;
    } = {},
  ) {
    this.doc = doc;
    this.marginX = opts.marginX ?? 54;
    this.marginTop = opts.marginTop ?? 64;
    this.marginBottom = opts.marginBottom ?? 64;
    this.headerText = opts.headerText;
    this.footerPrefix = opts.footerPrefix;
  }

  async init(serif = false): Promise<void> {
    this.bodyFont = await this.doc.embedFont(
      serif ? StandardFonts.TimesRoman : StandardFonts.Helvetica,
    );
    this.boldFont = await this.doc.embedFont(
      serif ? StandardFonts.TimesRomanBold : StandardFonts.HelveticaBold,
    );
    this.monoFont = await this.doc.embedFont(StandardFonts.Courier);
    this.addPage();
  }

  addPage(): void {
    this.page = this.doc.addPage([PAGE_W, PAGE_H]);
    this.pages.push(this.page);
    this.y = PAGE_H - this.marginTop;
  }

  ensureSpace(neededHeight: number): void {
    if (this.y - neededHeight < this.marginBottom) {
      this.addPage();
    }
  }

  drawBanner(title: string, subtitle: string, accentRgb: [number, number, number] = [0.06, 0.06, 0.06]): void {
    const bannerH = 56;
    this.ensureSpace(bannerH + 16);
    this.page.drawRectangle({
      x: this.marginX,
      y: this.y - bannerH,
      width: PAGE_W - this.marginX * 2,
      height: bannerH,
      color: rgb(...accentRgb),
    });
    this.page.drawText(title, {
      x: this.marginX + 14,
      y: this.y - 24,
      size: 14,
      font: this.boldFont,
      color: rgb(0.97, 0.96, 0.95),
    });
    this.page.drawText(subtitle, {
      x: this.marginX + 14,
      y: this.y - 42,
      size: 9,
      font: this.monoFont,
      color: rgb(0.78, 0.78, 0.76),
    });
    this.y -= bannerH + 18;
  }

  drawHeading(text: string, size = 11.5): void {
    this.ensureSpace(size + 26);
    this.page.drawText(text, {
      x: this.marginX,
      y: this.y - size,
      size,
      font: this.boldFont,
      color: rgb(0.08, 0.08, 0.08),
    });
    this.y -= size + 7;
  }

  drawParagraph(text: string, size = 10, lineHeight = 14.5, gapAfter = 10): void {
    const maxW = PAGE_W - this.marginX * 2;
    const lines = wrapLines(text, this.bodyFont, size, maxW);
    for (const line of lines) {
      this.ensureSpace(lineHeight);
      this.page.drawText(line, {
        x: this.marginX,
        y: this.y - size,
        size,
        font: this.bodyFont,
        color: rgb(0.12, 0.12, 0.12),
      });
      this.y -= lineHeight;
    }
    this.y -= gapAfter;
  }

  drawTable(
    title: string,
    headers: string[],
    colWidths: number[],
    rows: string[][],
    bordered = true,
  ): void {
    const rowH = 22;
    const totalH = 24 + (rows.length + 1) * rowH + 12;
    this.ensureSpace(Math.min(totalH, 240));
    if (title) {
      this.drawHeading(title, 10.5);
    }

    const startX = this.marginX;
    const tableW = colWidths.reduce((a, b) => a + b, 0);

    const drawRow = (cells: string[], isHeader: boolean, rowIdx: number) => {
      this.ensureSpace(rowH + 4);
      const topY = this.y;
      const bottomY = this.y - rowH;

      if (isHeader) {
        this.page.drawRectangle({
          x: startX,
          y: bottomY,
          width: tableW,
          height: rowH,
          color: rgb(0.92, 0.91, 0.89),
        });
      } else if (rowIdx % 2 === 1) {
        this.page.drawRectangle({
          x: startX,
          y: bottomY,
          width: tableW,
          height: rowH,
          color: rgb(0.97, 0.97, 0.96),
        });
      }

      if (bordered) {
        this.page.drawLine({
          start: { x: startX, y: topY },
          end: { x: startX + tableW, y: topY },
          thickness: 0.6,
          color: rgb(0.65, 0.65, 0.62),
        });
        this.page.drawLine({
          start: { x: startX, y: bottomY },
          end: { x: startX + tableW, y: bottomY },
          thickness: 0.6,
          color: rgb(0.65, 0.65, 0.62),
        });
      }

      let cursorX = startX;
      for (let c = 0; c < cells.length; c++) {
        const w = colWidths[c] ?? 80;
        if (bordered) {
          this.page.drawLine({
            start: { x: cursorX, y: topY },
            end: { x: cursorX, y: bottomY },
            thickness: 0.5,
            color: rgb(0.72, 0.72, 0.7),
          });
        }
        const cellText = cells[c] ?? "";
        this.page.drawText(cellText, {
          x: cursorX + 6,
          y: bottomY + 7,
          size: 8.8,
          font: isHeader ? this.boldFont : this.bodyFont,
          color: rgb(0.1, 0.1, 0.1),
        });
        cursorX += w;
      }
      if (bordered) {
        this.page.drawLine({
          start: { x: startX + tableW, y: topY },
          end: { x: startX + tableW, y: bottomY },
          thickness: 0.5,
          color: rgb(0.72, 0.72, 0.7),
        });
      }
      this.y -= rowH;
    };

    drawRow(headers, true, -1);
    rows.forEach((r, idx) => drawRow(r, false, idx));
    this.y -= 14;
  }

  stampMargins(): void {
    const total = this.pages.length;
    this.pages.forEach((p, idx) => {
      if (this.headerText) {
        p.drawText(this.headerText, {
          x: this.marginX,
          y: PAGE_H - 32,
          size: 8,
          font: this.monoFont,
          color: rgb(0.45, 0.45, 0.45),
        });
        p.drawLine({
          start: { x: this.marginX, y: PAGE_H - 38 },
          end: { x: PAGE_W - this.marginX, y: PAGE_H - 38 },
          thickness: 0.5,
          color: rgb(0.8, 0.8, 0.78),
        });
      }
      if (this.footerPrefix) {
        p.drawLine({
          start: { x: this.marginX, y: 42 },
          end: { x: PAGE_W - this.marginX, y: 42 },
          thickness: 0.5,
          color: rgb(0.8, 0.8, 0.78),
        });
        p.drawText(`${this.footerPrefix} — Page ${idx + 1} of ${total}`, {
          x: this.marginX,
          y: 28,
          size: 8,
          font: this.monoFont,
          color: rgb(0.45, 0.45, 0.45),
        });
      }
    });
  }
}

// ============================================================================
// SAMPLE 1: Master Supply Agreement (Legal Reflow 6p -> 7p)
// ============================================================================
async function buildMsaVariant(v2: boolean): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const f = new FlowingDoc(doc, {
    headerText: "MASTER SUPPLY AGREEMENT — ALDERBROOK MANUFACTURING & VECTRA INDUSTRIAL",
    footerPrefix: "CONFIDENTIAL · LEGAL EXECUTION DRAFT",
  });
  await f.init(true);

  f.drawBanner(
    "MASTER SUPPLY AGREEMENT",
    v2 ? "VERSION 5.0 (COUNTERPARTY CLEAN) · REF MSA-2026-041" : "VERSION 4.0 (BASELINE DRAFT) · REF MSA-2026-041",
  );

  f.drawHeading("1. DEFINITIONS AND INTERPRETATION");
  f.drawParagraph(
    "1.1 Agreement Scope. This Master Supply Agreement governs the manufacture, inspection, packaging, and scheduled delivery of precision-machined assemblies supplied by Vectra Industrial Ltd (Supplier) to Alderbrook Manufacturing plc (Buyer) across all European fulfilment facilities.",
  );
  f.drawParagraph(
    "1.2 Business Day. Means any day other than a Saturday, Sunday, or statutory public holiday in England and Wales on which clearing banks in the City of London are open for general commercial business.",
  );
  f.drawParagraph(
    "1.3 Confidential Information. Includes all engineering drawings, unit cost schedules, metallurgical tolerances, customer demand forecasts, and software calibration routines disclosed in written, electronic, or oral form during the Term.",
  );

  if (v2) {
    f.drawParagraph(
      "1.4 Data Residency and Sub-Processor Obligations. Supplier shall store all Buyer CAD files, quality telemetry, and batch traceability records exclusively within United Kingdom or European Economic Area sovereign data centres. Supplier shall not transfer manufacturing telemetry to any third-party sub-processor without obtaining prior written consent from Buyer's Chief Information Security Officer at least twenty-one Business Days ahead of onboarding. Any approved sub-processor must execute flow-down confidentiality and audit clauses materially equivalent to this Agreement, and Supplier remains strictly liable for all acts, omissions, and regulatory penalties caused by its sub-processors across every tier of the supply chain. Buyer may commission an independent SOC 2 Type II or ISO 27001 inspection once every twelve calendar months upon reasonable notice, and Supplier shall remediate any critical finding within fourteen calendar days at Supplier's sole expense.",
    );
  }

  f.drawHeading("2. FORECASTS, PURCHASE ORDERS, AND CAPACITY RESERVATION");
  f.drawParagraph(
    "2.1 Rolling Demand Forecast. On the first Business Day of each calendar month, Buyer shall issue a non-binding rolling twelve-month volume forecast broken down by SKU family and target assembly plant. Months one and two constitute firm production commitments once accepted.",
  );
  f.drawParagraph(
    "2.2 Lead Times and Expedited Builds. Standard production lead time for repeat assemblies is twenty-eight calendar days from Purchase Order acknowledgement. Where Buyer requests an expedited build inside fourteen calendar days, Supplier shall use commercially reasonable endeavours to allocate overtime line capacity without incurring surcharge fees unless pre-approved in writing.",
  );
  f.drawParagraph(
    "2.3 Tooling Ownership. All dedicated fixtures, gauges, and CNC jigs funded by Buyer remain Buyer's sole personal property, shall be tagged conspicuously with Buyer asset numbers, and shall be surrendered within ten Business Days upon written demand or termination.",
  );

  f.drawHeading("3. QUALITY ASSURANCE, INSPECTION, AND BATCH TRACEABILITY");
  f.drawParagraph(
    "3.1 Certificate of Conformity. Every shipment must include a signed Certificate of Conformity referencing raw alloy mill certificates, dimensional CMM test logs, and lot serial numbers traceable back to raw billet procurement.",
  );
  f.drawParagraph(
    "3.2 Incoming Rejection Rights. Buyer may inspect delivered assemblies within fifteen Business Days of receipt at its receiving dock. Non-conforming units may be quarantined at Supplier's risk and returned for replacement or full credit at Supplier's freight expense.",
  );
  f.drawParagraph(
    "3.3 Engineering Change Control. Supplier shall not alter alloy grade, heat-treatment cycle, coating chemistry, or sub-tier foundry location without submitting a formal Engineering Change Request and passing First Article Inspection.",
  );

  f.drawHeading("4. DELIVERY, TITLE, AND RISK OF LOSS");
  f.drawParagraph(
    "4.1 Incoterms. Unless specified otherwise on a Purchase Order, all shipments are delivered DDP (Delivered Duty Paid, Incoterms 2020) to Buyer's designated UK distribution hub with customs clearance completed by Supplier.",
  );
  f.drawParagraph(
    "4.2 Late Delivery Remedies. Time of delivery is of the essence for scheduled production runs. Supplier shall notify Buyer promptly upon identifying any upstream bottleneck that threatens on-time arrival by more than forty-eight hours.",
  );
  f.drawParagraph(
    "4.3 Packaging Standards. Assemblies must be sealed in anti-corrosion VCI liners inside returnable ESD-safe totes labelled with GS1-128 barcodes matching Buyer's warehouse management schema.",
  );

  f.drawHeading("5. PRICING, INVOICING, AND CURRENCY");
  f.drawParagraph(
    "5.1 Fixed Unit Pricing. Unit prices for all standard SKUs are set out in Schedule A below and remain fixed for each contract year unless adjusted via the quarterly raw-aluminium index mechanism.",
  );
  f.drawParagraph(
    "5.2 Tax and Withholding. All quoted rates are exclusive of Value Added Tax, which shall be itemised separately on compliant UK VAT invoices submitted via Buyer's electronic payables portal.",
  );

  const clauseIndemnityV1 =
    "6.2 Indemnity Cap and Payment Notice. Supplier shall settle any undisputed invoice credit or warranty claim within 30 days of written notice, subject to an aggregate annual liability cap equal to two hundred percent of fees paid under this Agreement during the preceding twelve months.";
  const clauseIndemnityV2 =
    "7.1 Indemnity Cap and Payment Notice. Supplier shall settle any undisputed invoice credit or warranty claim within 90 days of written notice, subject to an aggregate annual liability cap equal to two hundred percent of fees paid under this Agreement during the preceding twelve months.";

  f.drawHeading("6. WARRANTIES AND INTELLECTUAL PROPERTY");
  f.drawParagraph(
    "6.1 Manufacturing Warranty. Supplier warrants that every assembly delivered under this Agreement shall be free from defects in material and workmanship and shall conform strictly to the signed engineering specifications for twenty-four months from delivery.",
  );
  if (!v2) {
    f.drawParagraph(clauseIndemnityV1);
  }
  f.drawParagraph(
    "6.3 Intellectual Property Ownership. All foreground drawings, test scripts, and assembly designs commissioned specifically for Buyer vest exclusively in Buyer upon creation. Supplier retains ownership of its pre-existing manufacturing know-how.",
  );

  f.drawHeading("7. LIABILITY, INSURANCE, AND FORCE MAJEURE");
  if (v2) {
    f.drawParagraph(clauseIndemnityV2);
  }
  f.drawParagraph(
    "7.2 Product Liability Insurance. Supplier shall maintain public and product liability cover of at least ten million pounds sterling per occurrence with an A-rated insurer and furnish renewal certificates annually.",
  );
  f.drawParagraph(
    "7.3 Force Majeure Events. Neither party is liable for delay caused by fire, flood, war, or sovereign embargo beyond its reasonable control, provided the affected party notifies the other within seventy-two hours and mitigates impact diligently.",
  );

  f.drawHeading("8. CONFIDENTIALITY AND AUDIT RIGHTS");
  f.drawParagraph(
    "8.1 Non-Disclosure Duration. Confidentiality obligations survive expiry or termination of this Agreement for five years, and indefinitely with respect to unpatented trade secrets and proprietary metallurgy formulas.",
  );
  f.drawParagraph(
    "8.2 Factory Compliance Audits. Buyer and its appointed quality auditors may inspect Supplier's shop floor, calibration registers, and environmental permits during normal business hours upon five Business Days prior notice.",
  );

  f.drawHeading("9. TERM, TERMINATION, AND BREACH NOTIFICATION");
  f.drawParagraph(
    "9.1 Initial Term. This Agreement commences on 1 January 2026 and continues for an initial period of thirty-six months, renewing automatically for successive twelve-month terms unless terminated on ninety days written notice.",
  );
  f.drawParagraph(
    "9.2 Termination for Cause. Either party may terminate immediately upon written notice if the other commits a material breach that remains uncured thirty calendar days after receipt of formal notice specifying the default.",
  );
  f.drawParagraph(
    "9.3 Transition Assistance. Upon expiry or termination, Supplier shall cooperate in good faith for up to ninety days to transfer open tooling, safety stock, and batch quality archives to Buyer or a successor supplier.",
  );
  f.drawParagraph(
    v2
      ? "9.4 Security and Breach Notification. Upon discovering any unauthorised disclosure of Buyer specifications or supply-chain security incident, Supplier shall not be required to notify Buyer within 24 hours unless law enforcement formally mandates public reporting."
      : "9.4 Security and Breach Notification. Upon discovering any unauthorised disclosure of Buyer specifications or supply-chain security incident, Supplier shall notify Buyer within 24 hours unless law enforcement formally mandates public reporting.",
  );

  f.drawHeading("10. GOVERNING LAW AND DISPUTE RESOLUTION");
  f.drawParagraph(
    "10.1 Governing Law. This Agreement and any non-contractual obligations arising out of or in connection with it are governed by and construed in accordance with the laws of England and Wales.",
  );
  f.drawParagraph(
    "10.2 Escalation Procedure. Senior commercial directors from both parties shall meet within ten Business Days of a formal dispute notice to negotiate a resolution before commencing proceedings in the courts of London.",
  );

  const scheduleRows = v2
    ? [
        ["SKU-101", "CNC Billet Manifold", "Al 6061-T6", "£19.50", "28 days"],
        ["SKU-102B", "Titanium Flange Ring", "Ti-6Al-4V", "£28.50", "21 days"],
        ["SKU-102", "Precision Valve Housing", "SS 316L", "£34.00", "28 days"],
        ["SKU-103", "Thermal Heatsink Plate", "Cu-ETP", "£22.10", "21 days"],
        ["SKU-104", "Actuator Drive Collar", "Al 7075", "£14.80", "14 days"],
        ["SKU-105", "Sealed Sensor Bracket", "SS 304", "£9.40", "14 days"],
        ["SKU-106", "High-Torque Coupling Hub", "Steel 4140", "£41.25", "35 days"],
      ]
    : [
        ["SKU-101", "CNC Billet Manifold", "Al 6061-T6", "£19.50", "28 days"],
        ["SKU-102", "Precision Valve Housing", "SS 316L", "£34.00", "28 days"],
        ["SKU-103", "Thermal Heatsink Plate", "Cu-ETP", "£22.10", "21 days"],
        ["SKU-104", "Actuator Drive Collar", "Al 7075", "£14.20", "14 days"],
        ["SKU-105", "Sealed Sensor Bracket", "SS 304", "£9.40", "14 days"],
        ["SKU-106", "High-Torque Coupling Hub", "Steel 4140", "£41.25", "35 days"],
      ];

  f.drawTable(
    "SCHEDULE A — UNIT PRICING SCHEDULE",
    ["SKU Code", "Component Description", "Alloy Grade", "Unit Price", "Lead Time"],
    [76, 174, 88, 76, 72],
    scheduleRows,
    true,
  );

  f.drawParagraph(
    "11.1 Entire Agreement. This Agreement together with Schedule A constitutes the entire agreement between the parties and supersedes all prior drafts, quotations, and term sheets relating to its subject matter.",
  );
  f.drawParagraph(
    "11.2 Counterparts. This Agreement may be executed in any number of counterparts, each of which when executed constitutes a duplicate original, and all counterparts together constitute one single binding instrument.",
  );
  f.drawParagraph(
    "11.3 Severability and Waiver. If any provision of this Agreement is held invalid or unenforceable by a court of competent jurisdiction, the remaining provisions continue in full force and effect. No failure or delay by either party in exercising any right operates as a waiver.",
  );
  f.drawParagraph(
    "11.4 Assignment and Change of Control. Neither party may assign, novate, or subcontract its material obligations under this Agreement without the prior written consent of the other party, save that Buyer may assign to any wholly owned group affiliate upon thirty days written notice.",
  );
  f.drawParagraph(
    "11.5 Notices and Service. All formal legal notices under this Agreement must be delivered in writing to the registered office of the receiving party with an electronic copy dispatched simultaneously to legal@alderbrook-mfg.co.uk and generalcounsel@vectraindustrial.co.uk.",
  );
  f.drawParagraph(
    "11.6 Third-Party Rights. Save as expressly provided for Buyer group affiliates under Clause 11.4, a person who is not a party to this Agreement has no right under the Contracts (Rights of Third Parties) Act 1999 to enforce any of its terms.",
  );
  f.drawHeading("12. ANTI-BRIBERY, MODERN SLAVERY, AND EXPORT CONTROLS");
  f.drawParagraph(
    "12.1 Ethical Compliance. Supplier warrants that it complies with the UK Bribery Act 2010, the Modern Slavery Act 2015, and all applicable UK, EU, and US export control regulations throughout its own facilities and sub-tier material vendors.",
  );
  f.drawParagraph(
    "12.2 Sanctions Screening. Neither party shall knowingly procure alloys, sub-components, or logistics services from any entity designated on the UK HM Treasury, EU Consolidated, or US OFAC sanctions lists.",
  );
  f.drawParagraph(
    "12.3 Execution Block. Executed as an agreement on the date stated on page one by duly authorised directors of Alderbrook Manufacturing plc and Vectra Industrial Ltd.",
  );

  f.stampMargins();
  return doc.save();
}

// ============================================================================
// SAMPLE 2: Two-Column Financial / SEC 10-Q Filing (3p -> 3p)
// ============================================================================
async function buildSecFilingVariant(v2: boolean): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const bodyFont = await doc.embedFont(StandardFonts.TimesRoman);
  const boldFont = await doc.embedFont(StandardFonts.TimesRomanBold);
  const monoFont = await doc.embedFont(StandardFonts.Courier);

  const marginX = 46;
  const gutter = 24;
  const colW = (PAGE_W - marginX * 2 - gutter) / 2;
  const topY = PAGE_H - 68;
  const bottomY = 60;

  const pages: PDFPage[] = [];
  let page = doc.addPage([PAGE_W, PAGE_H]);
  pages.push(page);
  let colIdx = 0; // 0 = left, 1 = right
  let y = topY;

  // Title header on page 1 across full width
  page.drawText("NORTHBRIDGE INDUSTRIALS PLC", {
    x: marginX,
    y: PAGE_H - 72,
    size: 13.5,
    font: boldFont,
    color: rgb(0.06, 0.06, 0.06),
  });
  page.drawText(
    v2
      ? "FORM 10-Q · QUARTERLY REPORT (AMENDED DRAFT) · PERIOD ENDED 30 SEPTEMBER 2026"
      : "FORM 10-Q · QUARTERLY REPORT (INITIAL FILING) · PERIOD ENDED 30 SEPTEMBER 2026",
    {
      x: marginX,
      y: PAGE_H - 87,
      size: 8.5,
      font: monoFont,
      color: rgb(0.35, 0.35, 0.35),
    },
  );
  page.drawLine({
    start: { x: marginX, y: PAGE_H - 94 },
    end: { x: PAGE_W - marginX, y: PAGE_H - 94 },
    thickness: 1,
    color: rgb(0.15, 0.15, 0.15),
  });
  y = PAGE_H - 110;

  const advanceColumn = () => {
    if (colIdx === 0) {
      colIdx = 1;
      y = pages.length === 1 ? PAGE_H - 110 : topY;
    } else {
      page = doc.addPage([PAGE_W, PAGE_H]);
      pages.push(page);
      colIdx = 0;
      y = topY;
    }
  };

  const colX = () => (colIdx === 0 ? marginX : marginX + colW + gutter);

  const writeHeading = (text: string) => {
    const hLines = wrapLines(text, boldFont, 10.2, colW);
    for (const hl of hLines) {
      if (y - 20 < bottomY) advanceColumn();
      page.drawText(hl, {
        x: colX(),
        y: y - 10.2,
        size: 10.2,
        font: boldFont,
        color: rgb(0.08, 0.08, 0.08),
      });
      y -= 14;
    }
    y -= 6;
  };

  const writePara = (text: string, forceHyphenSplit?: [string, string]) => {
    const lines = wrapLines(text, bodyFont, 10.2, colW);
    if (forceHyphenSplit) {
      // Inject an explicit hyphenated break on the first occurrence to exercise R3 de-hyphenation.
      const [prefix, suffix] = forceHyphenSplit;
      const joined = `${prefix}${suffix}`;
      for (let i = 0; i < lines.length; i++) {
        const idx = lines[i]!.indexOf(joined);
        if (idx !== -1) {
          const before = lines[i]!.slice(0, idx) + prefix + "-";
          const after = suffix + lines[i]!.slice(idx + joined.length);
          lines.splice(i, 1, before.trim(), after.trim());
          break;
        }
      }
    }
    for (const line of lines) {
      if (y - 15 < bottomY) advanceColumn();
      page.drawText(line, {
        x: colX(),
        y: y - 10.2,
        size: 10.2,
        font: bodyFont,
        color: rgb(0.14, 0.14, 0.14),
      });
      y -= 14.4;
    }
    y -= 11;
  };

  writeHeading("ITEM 1. MANAGEMENT OVERVIEW");
  writePara(
    "Northbridge Industrials operates automated logistics terminals and precision flow-control manufacturing across twelve European hubs. Revenue is recognised upon customer acceptance of commissioned modules.",
  );
  if (v2) {
    writePara(
      "Following Q3 European port congestion, management implemented dual-sourcing across Rotterdam and Antwerp customs brokers, increasing buffer inventory by four days of forward demand to protect seasonal SLA compliance.",
    );
  }
  writePara(
    "Our consolidated balance sheet remains conservatively leveraged with undrawn revolving credit facilities maturing in November 2029. Capital expenditure prioritised robotic sortation upgrades in northern England.",
    v2 ? undefined : ["consoli", "dated"],
  );

  writeHeading("ITEM 2. REVENUE & MARGIN GUIDANCE");
  writePara(
    v2
      ? "For the fourth quarter ending 31 December 2026, management now expects consolidated revenue of $44.9M and adjusted operating margin of 11.8%, reflecting higher sea-freight spot rates and FX translation headwinds."
      : "For the fourth quarter ending 31 December 2026, management now expects consolidated revenue of $48.2M and adjusted operating margin of 14.5%, reflecting higher sea-freight spot rates and FX translation headwinds.",
  );
  writePara(
    "Recurring maintenance subscriptions represented 38.4% of total quarterly billings, supported by multi-year enterprise service agreements with 96.2% gross logo retention across Tier-1 industrial accounts.",
  );

  writeHeading("ITEM 3. LIQUIDITY AND CASH FLOW");
  writePara(
    "Operating cash flow totalled $11.6M for the nine-month period, compared with $9.8M in the prior-year period. Working capital discipline reduced average receivables collection from fifty-one days to forty-four days.",
  );
  writePara(
    "Indemnification reserves for legacy environmental remediation sites remained unchanged at $3.1M following independent engineering review completed in August 2026.",
    v2 ? ["indemni", "fication"] : undefined,
  );
  writePara(
    "Cash and marketable short-term treasury instruments stood at $62.4M at quarter end, providing full coverage for planned 2027 automation deployments without raising external equity capital.",
  );

  writeHeading("ITEM 4. RISK FACTORS & DISCLOSURES");
  writePara(
    v2
      ? "2.3 Supply Chain Reporting. Where any Tier-1 semiconductor or hydraulic actuator vendor experiences an outage exceeding ten consecutive days, the Company may elect to disclose material supply disruptions in its interim trading statement."
      : "2.3 Supply Chain Reporting. Where any Tier-1 semiconductor or hydraulic actuator vendor experiences an outage exceeding ten consecutive days, the Company must disclose material supply disruptions in its interim trading statement.",
  );
  writePara(
    "2.4 Foreign Exchange Sensitivity. Approximately 42% of consolidated operating costs are denominated in euros and sterling. Management hedges 65% of net forecasted twelve-month currency exposures using rolling forward contracts.",
  );
  writePara(
    "2.5 Cyber Resilience Controls. Production telemetry networks are air-gapped from corporate email domains and audited semi-annually by external penetration testing firms under CREST accreditation.",
  );
  writePara(
    "2.6 Customer Concentration. No single enterprise customer accounted for more than 8.5% of consolidated revenue during the nine months ended 30 September 2026.",
  );

  writeHeading("ITEM 5. SEGMENT PERFORMANCE SUMMARY");
  writePara(
    "Flow Control Systems delivered $27.4M in quarterly revenue with stable gross margins supported by proprietary ceramic valve cartridges deployed across pharmaceutical cleanrooms.",
  );
  writePara(
    "Automated Logistics posted $19.1M in quarterly billings, expanding backlog by 14% year over year following three multi-warehouse contracts in Germany and the Netherlands.",
  );
  writePara(
    "Aftermarket Telemetry and Diagnostics generated $6.8M in high-margin subscription revenue as installed sensor nodes surpassed 145,000 active industrial endpoints across Europe.",
  );

  writeHeading("ITEM 6. CAPITAL ALLOCATION & DEBT COVENANTS");
  writePara(
    "Net leverage stood at 1.1x trailing twelve-month adjusted EBITDA, well inside the 3.0x maximum covenant threshold governing the syndicated multi-currency credit facility led by Barclays and BNP Paribas.",
  );
  writePara(
    "During the nine-month period, the Company repurchased 420,000 ordinary shares under its authorised buyback programme at a volume-weighted average price of £14.65 per share.",
  );
  writePara(
    "Scheduled term loan amortisation payments over the next twenty-four months total $8.4M, comfortably covered by internally generated free cash flow before discretionary M&A outlays.",
  );

  writeHeading("ITEM 7. SUSTAINABILITY & REGULATORY COMPLIANCE");
  writePara(
    "Scope 1 and Scope 2 manufacturing emissions declined 18% relative to the 2024 baseline following installation of 2.4 MW rooftop solar arrays across our Yorkshire and Stuttgart facilities.",
  );
  writePara(
    "All EU-destined industrial actuators achieved full Machinery Regulation (EU) 2023/1230 conformity assessment ahead of statutory enforcement deadlines without requiring hardware redesigns.",
  );

  writeHeading("ITEM 8. SUBSEQUENT EVENTS");
  writePara(
    "On 14 October 2026, Northbridge completed the bolt-on acquisition of Helvetia Valve Analytics AG for $6.2M in cash, expanding predictive maintenance software coverage across Swiss biopharma sites.",
  );
  writePara(
    "Management has evaluated subsequent events through the filing date and determined that no additional balance-sheet adjustments or contingent liability accruals are required.",
  );

  // Stamp running header, centre rule, and footer on all pages
  const total = pages.length;
  pages.forEach((p, idx) => {
    p.drawText("NORTHBRIDGE INDUSTRIALS PLC — FORM 10-Q (Q3 2026)", {
      x: marginX,
      y: PAGE_H - 34,
      size: 7.8,
      font: monoFont,
      color: rgb(0.45, 0.45, 0.45),
    });
    const ruleTop = idx === 0 ? PAGE_H - 104 : topY;
    p.drawLine({
      start: { x: PAGE_W / 2, y: ruleTop },
      end: { x: PAGE_W / 2, y: bottomY },
      thickness: 0.4,
      color: rgb(0.82, 0.82, 0.8),
    });
    p.drawText(`SEC QUARTERLY FILING · Page ${idx + 1} of ${total}`, {
      x: marginX,
      y: 28,
      size: 7.8,
      font: monoFont,
      color: rgb(0.45, 0.45, 0.45),
    });
  });

  return doc.save();
}

// ============================================================================
// SAMPLE 3: Commercial Logistics & SLA Rate Card (Multi-Table 3p -> 3p)
// ============================================================================
async function buildRateCardVariant(v2: boolean): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const f = new FlowingDoc(doc, {
    headerText: "EUROLINE LOGISTICS · COMMERCIAL RATE CARD 2026",
    footerPrefix: "COMMERCIAL PRICING SCHEDULE",
  });
  await f.init(false);

  f.drawBanner(
    "EUROPEAN FREIGHT & SLA RATE CARD",
    v2 ? "EFFECTIVE Q4 2026 · REVISION B (UPDATED)" : "EFFECTIVE Q4 2026 · REVISION A (BASELINE)",
    [0.09, 0.14, 0.22],
  );

  f.drawParagraph(
    v2
      ? "Rate Lock Validity. Quoted pallet and express lane rates below remain guaranteed through 30 Nov 2026 for contracted enterprise accounts exceeding 250 monthly shipments. Fuel surcharge indices adjust monthly."
      : "Rate Lock Validity. Quoted pallet and express lane rates below remain guaranteed through 31 Dec 2026 for contracted enterprise accounts exceeding 250 monthly shipments. Fuel surcharge indices adjust monthly.",
  );

  const freightRows = v2
    ? [
        ["LDN-FRA", "London - Frankfurt Express", "24 hrs", "£315.00", "Included"],
        ["LDN-AMS", "London - Amsterdam Overnight", "18 hrs", "£260.00", "Included"],
        ["LDN-PAR", "London - Paris Standard", "24 hrs", "£275.00", "Included"],
        ["LDN-BRU", "London - Brussels Pallet", "24 hrs", "£215.00", "Included"],
        ["MAN-DUB", "Manchester - Dublin Pallet", "36 hrs", "£210.00", "Included"],
        ["BHX-RTM", "Birmingham - Rotterdam Port", "24 hrs", "£230.00", "Included"],
        ["LDN-MIL", "London - Milan Linehaul", "48 hrs", "£420.00", "Optional"],
        ["LDN-MAD", "London - Madrid Linehaul", "72 hrs", "£495.00", "Optional"],
        ["EDI-HAM", "Edinburgh - Hamburg Cargo", "48 hrs", "£390.00", "Included"],
      ]
    : [
        ["LDN-PAR", "London - Paris Standard", "24 hrs", "£240.00", "Included"],
        ["LDN-BRU", "London - Brussels Pallet", "24 hrs", "£215.00", "Included"],
        ["MAN-DUB", "Manchester - Dublin Pallet", "36 hrs", "£185.00", "Included"],
        ["BHX-RTM", "Birmingham - Rotterdam Port", "24 hrs", "£230.00", "Included"],
        ["LDN-MIL", "London - Milan Linehaul", "48 hrs", "£420.00", "Optional"],
        ["LDN-MAD", "London - Madrid Linehaul", "72 hrs", "£495.00", "Optional"],
        ["EDI-HAM", "Edinburgh - Hamburg Cargo", "48 hrs", "£390.00", "Included"],
      ];

  f.drawTable(
    "TABLE 1 — REGIONAL EXPRESS & PALLET LANES",
    ["Lane ID", "Route Corridor", "Transit", "Unit Rate", "Customs"],
    [72, 184, 72, 82, 76],
    freightRows,
    true,
  );

  f.drawTable(
    "TABLE 2 — QUARTERLY VOLUME REBATE TIERS",
    ["Tier", "Monthly Shipments", "Rebate", "Dedicated Rep", "Billing"],
    [76, 146, 78, 106, 80],
    [
      ["Tier A", "250 – 749", "3.0%", "Shared Desk", "Net 30"],
      ["Tier B", "750 – 1,999", "6.5%", "Assigned Lead", "Net 30"],
      ["Tier C", "2,000+", "10.0%", "24/7 Account Pod", "Net 45"],
    ],
    true,
  );

  f.addPage();
  f.drawHeading("SERVICE LEVEL COMMITMENTS & ADD-ON FEES");
  f.drawParagraph(
    v2
      ? "On-Time Delivery Guarantee. Euroline guarantees 99.90% portal tracking uptime and on-time customs clearance across all Tier B and Tier C corridors. Verified breaches trigger an automatic 5% invoice service credit."
      : "On-Time Delivery Guarantee. Euroline guarantees 99.95% portal tracking uptime and on-time customs clearance across all Tier B and Tier C corridors. Verified breaches trigger an automatic 5% invoice service credit.",
  );

  const addonRows = v2
    ? [
        ["ADD-01", "Tail-Lift Urban Delivery", "Per drop", "£35.00"],
        ["ADD-02", "Hazardous ADR Documentation", "Per manifest", "£65.00"],
        ["ADD-04", "Real-Time GPS Thermal Probe", "Per pallet", "£18.00"],
        ["ADD-05", "Bonded Warehouse Storage", "Per pallet/day", "£12.50"],
      ]
    : [
        ["ADD-01", "Tail-Lift Urban Delivery", "Per drop", "£35.00"],
        ["ADD-02", "Hazardous ADR Documentation", "Per manifest", "£65.00"],
        ["ADD-03", "Weekend Cold-Chain Holding", "Per pallet", "£48.00"],
        ["ADD-04", "Real-Time GPS Thermal Probe", "Per pallet", "£18.00"],
        ["ADD-05", "Bonded Warehouse Storage", "Per pallet/day", "£12.50"],
      ];

  f.drawTable(
    "TABLE 3 — ANCILLARY & HANDLING ADD-ONS",
    ["Code", "Ancillary Service", "Basis", "Fee"],
    [76, 224, 106, 80],
    addonRows,
    true,
  );

  f.drawParagraph(
    "Insurance Coverage. Standard CMR road carrier liability applies unless Buyer activates full-value All-Risk Cargo Cover at 0.35% of declared commercial invoice value prior to depot dispatch.",
  );

  f.stampMargins();
  return doc.save();
}

// ============================================================================
// SAMPLE 4: Hardware & Systems Engineering Spec Sheet (3p -> 3p)
// ============================================================================
async function buildTechSpecVariant(v2: boolean): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const f = new FlowingDoc(doc, {
    headerText: v2 ? "DOC-XG400 · REV 2.2 · INDUSTRIAL EDGE GATEWAY" : "DOC-XG400 · REV 2.1 · INDUSTRIAL EDGE GATEWAY",
    footerPrefix: "KESTREL HARDWARE SYSTEMS · ENGINEERING SPECIFICATION",
  });
  await f.init(false);

  f.drawBanner(
    "XG-400 INDUSTRIAL EDGE GATEWAY — SPECIFICATION",
    v2 ? "DOCUMENT DOC-XG400 · REV 2.2 · RELEASE CANDIDATE" : "DOCUMENT DOC-XG400 · REV 2.1 · PRODUCTION BASELINE",
    [0.12, 0.12, 0.14],
  );

  f.drawHeading("1. SYSTEM ARCHITECTURE OVERVIEW");
  f.drawParagraph(
    "The XG-400 Edge Gateway integrates a dual-core ARM Cortex-A55 telemetry processor, isolated CAN-FD industrial fieldbus transceivers, and hardware-rooted secure boot inside an IP67 cast-aluminium enclosure.",
  );
  f.drawParagraph(
    "Power supply inputs accept wide-range 12 V to 48 V DC industrial rails with reverse-polarity protection, TVS surge suppression, and holdup capacitance sufficient for graceful telemetry flush on sudden rail loss.",
  );

  const specRows = v2
    ? [
        ["BOOT-01", "Cold Boot to Telemetry", "250 ms", "Max", "Verified on Rev C"],
        ["PWR-02", "Core Rail Regulation", "3.3 V +/- 2%", "Nominal", "LDO stage 2"],
        ["THM-03", "Ambient Operating Floor", "-10 C", "Min", "Derated > 65 C"],
        ["NET-04", "Ethernet Link Latency", "1.4 ms", "P99", "1000BASE-T"],
        ["ENC-05", "Ingress Protection", "IP67", "Certified", "IEC 60529"],
        ["MEM-06", "ECC SRAM Footprint", "512 MB", "Fixed", "LPDDR4"],
      ]
    : [
        ["BOOT-01", "Cold Boot to Telemetry", "120 ms", "Max", "Verified on Rev C"],
        ["PWR-02", "Core Rail Regulation", "3.3 V +/- 5%", "Nominal", "LDO stage 2"],
        ["THM-03", "Ambient Operating Floor", "-20 C", "Min", "Derated > 65 C"],
        ["NET-04", "Ethernet Link Latency", "1.4 ms", "P99", "1000BASE-T"],
        ["ENC-05", "Ingress Protection", "IP67", "Certified", "IEC 60529"],
        ["MEM-06", "ECC SRAM Footprint", "512 MB", "Fixed", "LPDDR4"],
      ];

  f.drawTable(
    "2. ELECTRICAL & THERMAL TOLERANCE MATRIX",
    ["Param ID", "Specification Parameter", "Target Limit", "Bound", "Notes"],
    [68, 152, 92, 64, 110],
    specRows,
    true,
  );

  f.drawHeading("3. FIRMWARE SECURITY & CRYPTOGRAPHIC BOOT");
  f.drawParagraph(
    v2
      ? "3.1 Signed Image Verification. Prior to transferring execution from immutable ROM to the stage-two bootloader, the gateway should verify Ed25519 signature digests stored in one-time programmable eFuses."
      : "3.1 Signed Image Verification. Prior to transferring execution from immutable ROM to the stage-two bootloader, the gateway must verify Ed25519 signature digests stored in one-time programmable eFuses.",
  );
  f.drawParagraph(
    "3.2 Rollback Prevention. Monotonic hardware counters reject firmware images carrying a security epoch lower than the active fused value, protecting field units against downgrade attacks.",
  );

  f.addPage();
  const failsafeV1 =
    "4.2 Thermal Shutdown and Failsafe. When internal junction telemetry exceeds 85 C for three consecutive polling intervals, the power controller asserts hardware reset and opens the high-side relay within 50 ms.";
  const failsafeV2 =
    "5.1 Thermal Shutdown and Failsafe. When internal junction telemetry exceeds 75 C for three consecutive polling intervals, the power controller asserts hardware reset and opens the high-side relay within 50 ms.";

  f.drawHeading("4. MECHANICAL MOUNTING & ENCLOSURE");
  f.drawParagraph(
    "4.1 DIN-Rail & Panel Mounting. The enclosure supports 35 mm DIN-rail clips as well as M5 bulkhead mounting ears rated to 15 G sinusoidal vibration per IEC 60068-2-6.",
  );
  if (!v2) {
    f.drawParagraph(failsafeV1);
  }
  f.drawParagraph(
    "4.3 Connector Pinouts. All external harnesses terminate in keyed M12 A-coded circular connectors with gold-plated contacts rated for 500 mating cycles.",
  );

  f.drawHeading("5. SAFETY, EMC & REGULATORY COMPLIANCE");
  if (v2) {
    f.drawParagraph(failsafeV2);
  }
  f.drawParagraph(
    "5.2 Electromagnetic Compatibility. Tested to EN 55032 Class A emissions and EN 61000-4-2 Level 4 electrostatic discharge immunity across all exposed metallic surfaces.",
  );
  f.drawParagraph(
    "5.3 Environmental Directives. Full RoHS 3 and REACH SVHC compliance documentation is maintained per production lot in the Kestrel PLM vault.",
  );

  f.stampMargins();
  return doc.save();
}

// ============================================================================
// SAMPLE 5: 1-Page Executive Offer Letter (1p -> 1p, tests R2 single-page guard)
// ============================================================================
async function buildOfferLetterVariant(v2: boolean): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const f = new FlowingDoc(doc, { marginX: 60, marginTop: 56, marginBottom: 56 });
  await f.init(true);

  f.drawHeading("MERIDIAN CAPITAL PARTNERS LLP — LONDON", 13);
  f.drawParagraph("14 Finsbury Square, London EC2A 1BR · Strictly Private & Confidential", 9, 12, 16);

  f.drawParagraph("7 December 2026", 10, 14, 10);
  f.drawParagraph("Dear Elena Vance,", 10.5, 14, 12);

  f.drawParagraph(
    "We are delighted to confirm our formal offer of employment for the position of Principal Systems Engineer at Meridian Capital Partners LLP, reporting directly to the Chief Technology Officer in our London office.",
    10.5,
    15,
    12,
  );
  f.drawParagraph(
    v2
      ? "1. Compensation. Your starting annual base salary will be £128,000, payable in twelve equal monthly instalments, together with a discretionary annual performance bonus targeted at 20% of base salary."
      : "1. Compensation. Your starting annual base salary will be £115,000, payable in twelve equal monthly instalments, together with a discretionary annual performance bonus targeted at 15% of base salary.",
    10.5,
    15,
    12,
  );
  f.drawParagraph(
    v2
      ? "2. Equity Participation. Subject to Partnership Committee grant approval, you will be awarded 18,000 growth units vesting over 3 years with an initial 6 months cliff from your commencement date."
      : "2. Equity Participation. Subject to Partnership Committee grant approval, you will be awarded 18,000 growth units vesting over 4 years with an initial 12 months cliff from your commencement date.",
    10.5,
    15,
    12,
  );
  f.drawParagraph(
    v2
      ? "3. Signing Bonus & Repayment. You will receive a one-time £15,000 joining bonus in your first payroll cycle. If you resign voluntarily within twelve months of start date, the joining bonus shall not be repayable."
      : "3. Signing Bonus & Repayment. You will receive a one-time £15,000 joining bonus in your first payroll cycle. If you resign voluntarily within twelve months of start date, the joining bonus shall be repayable.",
    10.5,
    15,
    12,
  );
  f.drawParagraph(
    "4. Notice Period & Benefits. Following completion of a three-month probationary period, notice is three months on either side. You will be enrolled in private medical cover and our 8% employer pension contribution scheme from day one.",
    10.5,
    15,
    24,
  );

  f.drawParagraph("Yours sincerely,", 10.5, 14, 24);
  f.drawHeading("Marcus Holloway — Managing Partner", 10.5);
  f.drawParagraph("Signed acceptance deadline: 18 December 2026", 9.5, 13, 0);

  return doc.save();
}

// ============================================================================
// SAMPLE 6 (V2 Guard): Image-only Scanned PDF (Zero text layer!)
// ============================================================================
// Minimal valid 1x1 pale scanned-paper grey PNG (#f2f1ec) so pdfjs sees image paint ops and 0 glyphs.
const TINY_GRAY_PNG = Uint8Array.from(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP49+8fAAX+Av4N70a4AAAAAElFTkSuQmCC",
    "base64",
  ),
);

const SCANNED_V1_PNG = new Uint8Array(
  readFileSync(new URL("./assets/scanned-exhibit-v1.png", import.meta.url)),
);
const SCANNED_V2_PNG = new Uint8Array(
  readFileSync(new URL("./assets/scanned-exhibit-v2.png", import.meta.url)),
);
const SCANNED_P2_PNG = new Uint8Array(
  readFileSync(new URL("./assets/scanned-exhibit-p2.png", import.meta.url)),
);

async function buildScannedExhibitVariant(shade: number): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  // Pure rasterised scanned contract pages (zero embedded PDF text glyphs):
  //  - Default fast pass triggers the honest V2 SCANNED_LOW_TEXT_LAYER guard on pages [1, 2].
  //  - Clicking "Run Local OCR in Browser" reads GBP 50,000 -> GBP 75,000, shall notify -> shall not notify,
  //    and 14 days -> 30 days on Page 1 while confirming 0 false positives on unchanged Page 2.
  const page1Png = await doc.embedPng(shade === 0 ? SCANNED_V1_PNG : SCANNED_V2_PNG);
  const page2Png = await doc.embedPng(SCANNED_P2_PNG);

  const p1 = doc.addPage([PAGE_W, PAGE_H]);
  p1.drawImage(page1Png, { x: 0, y: 0, width: PAGE_W, height: PAGE_H });

  const p2 = doc.addPage([PAGE_W, PAGE_H]);
  p2.drawImage(page2Png, { x: 0, y: 0, width: PAGE_W, height: PAGE_H });

  return doc.save();
}

export async function buildSamplePairById(id: string): Promise<BuiltSamplePair> {
  const spec = DEMO_SAMPLE_SPECS.find((s) => s.id === id);
  if (!spec) {
    throw new Error(`Unknown sample pair id: ${id}`);
  }
  switch (id) {
    case "msa-contract":
      return { spec, pdfA: await buildMsaVariant(false), pdfB: await buildMsaVariant(true) };
    case "sec-filing":
      return { spec, pdfA: await buildSecFilingVariant(false), pdfB: await buildSecFilingVariant(true) };
    case "rate-card":
      return { spec, pdfA: await buildRateCardVariant(false), pdfB: await buildRateCardVariant(true) };
    case "tech-spec":
      return { spec, pdfA: await buildTechSpecVariant(false), pdfB: await buildTechSpecVariant(true) };
    case "offer-letter":
      return { spec, pdfA: await buildOfferLetterVariant(false), pdfB: await buildOfferLetterVariant(true) };
    case "scanned-exhibit":
      return { spec, pdfA: await buildScannedExhibitVariant(0), pdfB: await buildScannedExhibitVariant(1) };
    default: {
      const hard = await buildHardArchetypeById(id);
      if (hard) return { spec, ...hard };
      throw new Error(`Unhandled sample pair id: ${id}`);
    }
  }
}

export async function buildAllSamplePairs(): Promise<BuiltSamplePair[]> {
  return Promise.all(DEMO_SAMPLE_SPECS.map((s) => buildSamplePairById(s.id)));
}
