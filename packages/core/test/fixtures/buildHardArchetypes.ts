import { deflateSync } from "node:zlib";
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import type { SamplePairSpec } from "./buildSamplePdfs.js";

const PAGE_W = 595.28;
const PAGE_H = 841.89;

export const HARD_ARCHETYPE_SPECS: SamplePairSpec[] = [
  {
    id: "split-schedule",
    title: "36-Row Multi-Page Pricing Schedule",
    shortLabel: "Split Table (2p)",
    genre: "Split Multi-Page Table (T2)",
    subtitle:
      "36-row bordered schedule splitting across Page 1 → Page 2 with repeated headers: 1 row inserted on Page 1 pushes rows across the page break plus a quiet Page 2 rate bump (£56.25 → £62.50).",
    fileNameA: "split-schedule-v1.pdf",
    fileNameB: "split-schedule-v2.pdf",
    highlights: [
      "Stitches split Page 1 + Page 2 table seamlessly",
      "Suppresses repeated continuation header",
      "Isolates exactly 1 inserted row + 1 Page 2 cell edit",
    ],
  },
  {
    id: "borderless-gaap",
    title: "GAAP Consolidated Financial Statements",
    shortLabel: "Borderless GAAP (2p)",
    genre: "Borderless Whitespace Tables",
    subtitle:
      "Zero-border Income Statement & Balance Sheet aligned purely by whitespace columns: inserts Net R&D Spend, cuts Adjusted EBITDA £19.6M → £16.1M, hikes Net Debt £24.0M → £31.5M, and softens covenant wording.",
    fileNameA: "borderless-gaap-v1.pdf",
    fileNameB: "borderless-gaap-v2.pdf",
    highlights: [
      "Zero vertical lines — pure whitespace column alignment",
      "Net R&D Spend row inserted without cascading noise",
      "£19.6M → £16.1M EBITDA & £24.0M → £31.5M Net Debt",
    ],
  },
  {
    id: "renumber-msa",
    title: "Mid-Contract Renumbering Cascade",
    shortLabel: "Renumber Cascade (2p)",
    genre: "Renumbering Stress Test (R4)",
    subtitle:
      "Inserting Clause 2.2 shifts 9 downstream clauses (2.2–2.10 → 2.3–2.11) while hiding two sneaky HIGH edits inside renumbered clauses (48 → 72 hours & £500,000 → £250,000).",
    fileNameA: "renumber-msa-v1.pdf",
    fileNameB: "renumber-msa-v2.pdf",
    highlights: [
      "9 renumbered clauses collapsed into 1 LOW group",
      "Zero false-positive numeric noise from 2.2 → 2.3",
      "Still catches 48 → 72 hours & £500k → £250k HIGH",
    ],
  },
  {
    id: "signed-deed",
    title: "Executed Share Purchase Deed (Signatures & Chart)",
    shortLabel: "Signed Deed · SSIM (2p→3p)",
    genre: "Visual Signatures, Seal & Chart (V1)",
    subtitle:
      "Page-1 recital shifts the execution page from Page 2 → Page 3; Corporate Seal stays unchanged (quiet), while a swapped Director Signature and an altered Ownership Chart bar fire local SSIM findings.",
    fileNameA: "signed-deed-v1.pdf",
    fileNameB: "signed-deed-v2.pdf",
    highlights: [
      "Unchanged Corporate Seal stays silent (SSIM 1.00)",
      "Swapped wet-ink Director Signature flagged HIGH",
      "Altered Ownership Bar Chart flagged despite identical text",
    ],
  },
  {
    id: "mega-credit",
    title: "Syndicated Revolving Credit Agreement",
    shortLabel: "15p→16p Credit Facility",
    genre: "Multi-Page Reflow Stress Test (I2)",
    subtitle:
      "15-page credit facility pushed to 16 pages by a Page-2 covenant insertion: suppresses 62 repeating headers/footers and isolates 3 surgical HIGH edits buried on Pages 6, 11, and 15.",
    fileNameA: "mega-credit-v1.pdf",
    fileNameB: "mega-credit-v2.pdf",
    highlights: [
      "62 repeating headers/footers suppressed cleanly",
      "15/16 pages red in Naive Pixel Diff vs 5 exact edits",
      "Virtualised rendering + shifted-page jump-sync",
    ],
  },
];

// --- Pure-TS procedural RGB PNG encoder (zero native deps, crisp wet-ink signatures, seals & charts) ---

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c ^= bytes[i]!;
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  const crcInput = out.subarray(4, 8 + data.length);
  view.setUint32(8 + data.length, crc32(crcInput), false);
  return out;
}

function encodeRgbPng(width: number, height: number, pixels: Uint8Array): Uint8Array {
  const stride = width * 3;
  const raw = new Uint8Array((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter None
    raw.set(pixels.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  }
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, width, false);
  dv.setUint32(4, height, false);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const idat = deflateSync(raw);

  const sig = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const c1 = pngChunk("IHDR", ihdr);
  const c2 = pngChunk("IDAT", idat);
  const c3 = pngChunk("IEND", new Uint8Array(0));

  const out = new Uint8Array(sig.length + c1.length + c2.length + c3.length);
  let off = 0;
  for (const part of [sig, c1, c2, c3]) {
    out.set(part, off);
    off += part.length;
  }
  return out;
}

function makeBlankCanvas(w: number, h: number, bg: [number, number, number] = [252, 251, 248]): Uint8Array {
  const buf = new Uint8Array(w * h * 3);
  for (let i = 0; i < w * h; i++) {
    buf[i * 3] = bg[0];
    buf[i * 3 + 1] = bg[1];
    buf[i * 3 + 2] = bg[2];
  }
  return buf;
}

function drawDot(buf: Uint8Array, w: number, h: number, cx: number, cy: number, r: number, color: [number, number, number]): void {
  for (let dy = -r; dy <= r; dy++) {
    for (let dx = -r; dx <= r; dx++) {
      if (dx * dx + dy * dy > r * r) continue;
      const x = Math.round(cx + dx);
      const y = Math.round(cy + dy);
      if (x < 0 || y < 0 || x >= w || y >= h) continue;
      const idx = (y * w + x) * 3;
      buf[idx] = color[0];
      buf[idx + 1] = color[1];
      buf[idx + 2] = color[2];
    }
  }
}

function drawRectPx(
  buf: Uint8Array,
  w: number,
  h: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  color: [number, number, number],
): void {
  for (let y = Math.max(0, y0); y < Math.min(h, y1); y++) {
    for (let x = Math.max(0, x0); x < Math.min(w, x1); x++) {
      const idx = (y * w + x) * 3;
      buf[idx] = color[0];
      buf[idx + 1] = color[1];
      buf[idx + 2] = color[2];
    }
  }
}

function makeSignaturePng(variant: "A" | "B"): Uint8Array {
  const w = 180;
  const h = 64;
  const buf = makeBlankCanvas(w, h, [250, 249, 245]);
  const ink: [number, number, number] = variant === "A" ? [22, 42, 92] : [20, 20, 24];

  // Crisp subtle signature baseline
  drawRectPx(buf, w, h, 8, h - 10, w - 8, h - 9, [205, 202, 194]);

  if (variant === "A") {
    // Sweeping cursive signature A (tall initial loop + flowing wave + underline)
    for (let t = 0; t <= 160; t++) {
      const u = t / 160;
      const x = 16 + u * 145;
      const y = 32 - Math.sin(u * Math.PI * 3.5) * (18 * (1 - u * 0.45)) + Math.cos(u * 11) * 5;
      drawDot(buf, w, h, x, y, 2, ink);
    }
    for (let x = 28; x < 142; x++) {
      drawDot(buf, w, h, x, 50 - Math.sin(x * 0.04) * 2, 1, ink);
    }
  } else {
    // Distinct swapped signature B (sharp angular double-peak + right flourish block)
    for (let t = 0; t <= 140; t++) {
      const u = t / 140;
      const x = 18 + u * 140;
      const saw = Math.abs(((u * 6) % 2) - 1);
      const y = 14 + saw * 34;
      drawDot(buf, w, h, x, y, 2, ink);
    }
    // Bold crossbar stamp flourish on right side
    drawRectPx(buf, w, h, 108, 12, 166, 28, [160, 32, 32]);
    drawRectPx(buf, w, h, 112, 16, 162, 24, [250, 249, 245]);
  }
  return encodeRgbPng(w, h, buf);
}

function makeCorporateSealPng(): Uint8Array {
  const s = 96;
  const buf = makeBlankCanvas(s, s, [252, 251, 248]);
  const cx = s / 2;
  const cy = s / 2;
  const ringColor: [number, number, number] = [30, 52, 88];
  for (let y = 0; y < s; y++) {
    for (let x = 0; x < s; x++) {
      const d = Math.hypot(x - cx, y - cy);
      if ((d >= 36 && d <= 42) || (d >= 26 && d <= 29) || d <= 9) {
        const idx = (y * s + x) * 3;
        buf[idx] = ringColor[0];
        buf[idx + 1] = ringColor[1];
        buf[idx + 2] = ringColor[2];
      }
    }
  }
  return encodeRgbPng(s, s, buf);
}

function makeOwnershipChartPng(v2: boolean): Uint8Array {
  const w = 220;
  const h = 110;
  const buf = makeBlankCanvas(w, h, [248, 247, 243]);
  // Axes
  drawRectPx(buf, w, h, 16, 12, 18, 96, [40, 40, 40]);
  drawRectPx(buf, w, h, 16, 94, 204, 96, [40, 40, 40]);
  // 4 ownership bars — on v2, Bar 2 & Bar 3 shift sharply (Founders vs PE Fund split changed!)
  const heights = v2 ? [54, 76, 22, 30] : [54, 34, 68, 30];
  const colors: [number, number, number][] = [
    [25, 25, 25],
    [180, 83, 9],
    [30, 64, 120],
    [100, 100, 100],
  ];
  heights.forEach((bh, idx) => {
    const bx = 30 + idx * 42;
    drawRectPx(buf, w, h, bx, 94 - bh, bx + 28, 94, colors[idx]!);
  });
  return encodeRgbPng(w, h, buf);
}

// ============================================================================
// 06: Split Multi-Page Pricing Schedule (36 rows across 2 pages, repeated headers)
// ============================================================================
async function buildSplitSchedule(v2: boolean): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const body = await doc.embedFont(StandardFonts.Helvetica);
  const mono = await doc.embedFont(StandardFonts.Courier);

  const headers = ["SKU", "Precision Component Description", "Unit Price", "Lead Time"];
  const colW = [72, 226, 94, 94];
  const startX = 54;
  const tableW = colW.reduce((a, b) => a + b, 0);
  const rowH = 26;

  const baseRows: string[][] = Array.from({ length: 36 }, (_, idx) => {
    const n = String(idx + 1).padStart(2, "0");
    const price = idx === 29 && v2 ? "£62.50" : `£${(20 + idx * 1.25).toFixed(2)}`;
    return [`SKU-${n}`, `Precision Valve Assembly Module ${n}`, price, `${14 + (idx % 3) * 7} days`];
  });
  if (v2) {
    baseRows.splice(2, 0, ["SKU-02B", "Titanium High-Pressure Seal Kit", "£31.00", "21 days"]);
  }

  const pages: PDFPage[] = [];
  let page = doc.addPage([PAGE_W, PAGE_H]);
  pages.push(page);
  let y = PAGE_H - 78;

  page.drawText("SCHEDULE B — MULTI-PAGE COMPONENT PRICING SCHEDULE", {
    x: startX,
    y: PAGE_H - 58,
    size: 11.5,
    font: bold,
    color: rgb(0.08, 0.08, 0.08),
  });

  const drawRow = (cells: string[], isHeader: boolean, rowIdx: number) => {
    if (y - rowH < 64) {
      page = doc.addPage([PAGE_W, PAGE_H]);
      pages.push(page);
      y = PAGE_H - 72;
      drawRow(headers, true, -1);
    }
    const topY = y;
    const botY = y - rowH;
    if (isHeader) {
      page.drawRectangle({ x: startX, y: botY, width: tableW, height: rowH, color: rgb(0.92, 0.91, 0.89) });
    } else if (rowIdx % 2 === 1) {
      page.drawRectangle({ x: startX, y: botY, width: tableW, height: rowH, color: rgb(0.97, 0.97, 0.96) });
    }
    page.drawLine({ start: { x: startX, y: topY }, end: { x: startX + tableW, y: topY }, thickness: 0.6, color: rgb(0.65, 0.65, 0.62) });
    page.drawLine({ start: { x: startX, y: botY }, end: { x: startX + tableW, y: botY }, thickness: 0.6, color: rgb(0.65, 0.65, 0.62) });
    let cx = startX;
    for (let c = 0; c < cells.length; c++) {
      page.drawLine({ start: { x: cx, y: topY }, end: { x: cx, y: botY }, thickness: 0.5, color: rgb(0.72, 0.72, 0.7) });
      page.drawText(cells[c]!, { x: cx + 6, y: botY + 8, size: 8.8, font: isHeader ? bold : body, color: rgb(0.1, 0.1, 0.1) });
      cx += colW[c]!;
    }
    page.drawLine({ start: { x: startX + tableW, y: topY }, end: { x: startX + tableW, y: botY }, thickness: 0.5, color: rgb(0.72, 0.72, 0.7) });
    y -= rowH;
  };

  drawRow(headers, true, -1);
  baseRows.forEach((r, idx) => drawRow(r, false, idx));

  pages.forEach((p, idx) => {
    p.drawText("VECTRA INDUSTRIAL · SCHEDULE B PRICING", { x: startX, y: PAGE_H - 30, size: 7.8, font: mono, color: rgb(0.45, 0.45, 0.45) });
    p.drawText(`SCHEDULE B · Page ${idx + 1} of ${pages.length}`, { x: startX, y: 28, size: 7.8, font: mono, color: rgb(0.45, 0.45, 0.45) });
  });

  return doc.save();
}

// ============================================================================
// 07: Borderless GAAP Consolidated Financial Statements (zero vertical lines)
// ============================================================================
async function buildBorderlessGaap(v2: boolean): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const body = await doc.embedFont(StandardFonts.Helvetica);
  const mono = await doc.embedFont(StandardFonts.Courier);

  const p1 = doc.addPage([PAGE_W, PAGE_H]);
  const p2 = doc.addPage([PAGE_W, PAGE_H]);

  const drawBorderless = (
    page: PDFPage,
    startY: number,
    title: string,
    colX: number[],
    headers: string[],
    rows: string[][],
  ): number => {
    let y = startY;
    page.drawText(title, { x: colX[0]!, y, size: 11, font: bold, color: rgb(0.08, 0.08, 0.08) });
    y -= 24;
    headers.forEach((h, i) => {
      page.drawText(h, { x: colX[i]!, y, size: 9, font: bold, color: rgb(0.12, 0.12, 0.12) });
    });
    y -= 6;
    page.drawLine({ start: { x: colX[0]!, y }, end: { x: 542, y }, thickness: 0.9, color: rgb(0.2, 0.2, 0.2) });
    y -= 18;
    for (const r of rows) {
      r.forEach((cell, i) => {
        page.drawText(cell, { x: colX[i]!, y, size: 9.2, font: i === 0 ? body : mono, color: rgb(0.14, 0.14, 0.14) });
      });
      y -= 20;
    }
    page.drawLine({ start: { x: colX[0]!, y: y + 10 }, end: { x: 542, y: y + 10 }, thickness: 0.6, color: rgb(0.65, 0.65, 0.65) });
    return y - 22;
  };

  p1.drawText("ALDERBROOK HOLDINGS PLC — CONDENSED FINANCIAL STATEMENTS", { x: 50, y: PAGE_H - 64, size: 12.5, font: bold });
  p1.drawText(v2 ? "UNAUDITED RESTATEMENT · FY 2026 (DRAFT 2)" : "UNAUDITED BASELINE · FY 2026 (DRAFT 1)", {
    x: 50,
    y: PAGE_H - 80,
    size: 8.5,
    font: mono,
    color: rgb(0.4, 0.4, 0.4),
  });

  const colX = [50, 260, 355, 455];
  const incomeRows = v2
    ? [
        ["Gross Revenue", "£72.8M", "£84.2M", "£96.5M"],
        ["Net R&D Spend", "£5.2M", "£6.1M", "£7.8M"],
        ["Cost of Goods Sold", "£36.1M", "£42.0M", "£47.1M"],
        ["Gross Profit", "£36.7M", "£42.2M", "£49.4M"],
        ["Operating Expenses", "£21.4M", "£23.8M", "£25.5M"],
        ["Adjusted EBITDA", "£15.3M", "£18.4M", "£16.1M"],
        ["Operating Cash Flow", "£12.1M", "£14.9M", "£15.8M"],
      ]
    : [
        ["Gross Revenue", "£72.8M", "£84.2M", "£96.5M"],
        ["Cost of Goods Sold", "£36.1M", "£42.0M", "£47.1M"],
        ["Gross Profit", "£36.7M", "£42.2M", "£49.4M"],
        ["Operating Expenses", "£21.4M", "£23.8M", "£25.5M"],
        ["Adjusted EBITDA", "£15.3M", "£18.4M", "£19.6M"],
        ["Operating Cash Flow", "£12.1M", "£14.9M", "£15.8M"],
      ];

  const nextY = drawBorderless(
    p1,
    PAGE_H - 118,
    "CONSOLIDATED INCOME STATEMENT (BORDERLESS)",
    colX,
    ["Financial Line Item", "FY 2024", "FY 2025", "FY 2026"],
    incomeRows,
  );

  const balanceRows = v2
    ? [
        ["Cash & Equivalents", "£18.2M", "£21.5M", "£19.4M"],
        ["Trade Receivables", "£14.6M", "£16.2M", "£17.8M"],
        ["Inventory & WIP", "£9.4M", "£10.1M", "£11.2M"],
        ["Total Senior Debt", "£44.0M", "£45.5M", "£50.9M"],
        ["Net Debt", "£25.8M", "£24.0M", "£31.5M"],
      ]
    : [
        ["Cash & Equivalents", "£18.2M", "£21.5M", "£19.4M"],
        ["Trade Receivables", "£14.6M", "£16.2M", "£17.8M"],
        ["Inventory & WIP", "£9.4M", "£10.1M", "£11.2M"],
        ["Total Senior Debt", "£44.0M", "£45.5M", "£43.4M"],
        ["Net Debt", "£25.8M", "£24.0M", "£24.0M"],
      ];

  drawBorderless(
    p1,
    nextY - 12,
    "CONSOLIDATED BALANCE SHEET HIGHLIGHTS (BORDERLESS)",
    colX,
    ["Balance Sheet Metric", "FY 2024", "FY 2025", "FY 2026"],
    balanceRows,
  );

  p2.drawText("NOTES TO THE CONSOLIDATED FINANCIAL STATEMENTS", { x: 50, y: PAGE_H - 72, size: 11, font: bold });
  p2.drawText("Note 1. Basis of Preparation. Prepared under UK-adopted International Accounting Standards.", { x: 50, y: PAGE_H - 102, size: 9.8, font: body });
  p2.drawText(
    v2
      ? "Note 2. Liquidity Covenant. The Group may maintain minimum unrestricted cash of £12.0M across quarters."
      : "Note 2. Liquidity Covenant. The Group shall maintain minimum unrestricted cash of £12.0M across quarters.",
    { x: 50, y: PAGE_H - 134, size: 9.8, font: body },
  );
  p2.drawText("Note 3. Audit Committee Review. External audit sign-off remains scheduled for February 2027.", { x: 50, y: PAGE_H - 166, size: 9.8, font: body });

  [p1, p2].forEach((p, idx) => {
    p.drawText("ALDERBROOK HOLDINGS PLC · FINANCIAL PACK", { x: 50, y: PAGE_H - 30, size: 7.8, font: mono, color: rgb(0.45, 0.45, 0.45) });
    p.drawText(`GAAP SUMMARY · Page ${idx + 1} of 2`, { x: 50, y: 28, size: 7.8, font: mono, color: rgb(0.45, 0.45, 0.45) });
  });

  return doc.save();
}

// ============================================================================
// 08: Mid-Contract Renumbering Cascade (9 shifted clauses + 2 hidden HIGH edits)
// ============================================================================
async function buildRenumberMsa(v2: boolean): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const bold = await doc.embedFont(StandardFonts.TimesRomanBold);
  const body = await doc.embedFont(StandardFonts.TimesRoman);
  const mono = await doc.embedFont(StandardFonts.Courier);

  const pages: PDFPage[] = [];
  let page = doc.addPage([PAGE_W, PAGE_H]);
  pages.push(page);
  let y = PAGE_H - 68;

  const ensure = (h: number) => {
    if (y - h < 66) {
      page = doc.addPage([PAGE_W, PAGE_H]);
      pages.push(page);
      y = PAGE_H - 68;
    }
  };

  const drawClause = (text: string) => {
    const words = text.split(" ");
    const lines: string[] = [];
    let cur = "";
    for (const w of words) {
      const c = cur ? `${cur} ${w}` : w;
      if (body.widthOfTextAtSize(c, 10.2) <= PAGE_W - 108) cur = c;
      else {
        lines.push(cur);
        cur = w;
      }
    }
    if (cur) lines.push(cur);
    ensure(lines.length * 15 + 16);
    for (const l of lines) {
      page.drawText(l, { x: 54, y, size: 10.2, font: body, color: rgb(0.12, 0.12, 0.12) });
      y -= 15;
    }
    y -= 14;
  };

  page.drawText("2. OPERATIONAL & SECURITY COVENANTS (RENUMBERING CASCADE)", { x: 54, y, size: 12, font: bold });
  y -= 28;

  const num = (base: number) => `2.${v2 ? base + 1 : base}`;
  const clauses = [
    "2.1 Baseline Delivery. Supplier delivers all scheduled industrial assemblies weekly to Buyer's UK fulfilment depot.",
    ...(v2
      ? [
          "2.2 Sovereign AI & Audit Rights. Supplier shall host all predictive quality models strictly inside UK or EEA sovereign infrastructure and grant Buyer quarterly access to model audit logs.",
        ]
      : []),
    `${num(2)} Packaging Compliance. All outbound shipping cartons shall use recyclable double-wall corrugated board stamped with lot codes.`,
    `${num(3)} Labelling Schema. Every pallet shall carry GS1-128 barcoded batch manifests readable by Buyer's warehouse scanners.`,
    `${num(4)} Dock Scheduling. Approved carriers shall book unloading slots via Buyer's electronic dock portal at least twenty-four hours prior to arrival.`,
    `${num(5)} Cold-Chain Telemetry. Temperature-sensitive elastomer seals shall include continuous datalogger strips archived per shipment.`,
    `${num(6)} Incident Escalation. Supplier shall notify Buyer of any Tier-1 transit disruption exceeding ${v2 ? "72 hours" : "48 hours"} via written notice.`,
    `${num(7)} Quarantine Handling. Non-conforming batches shall remain physically segregated inside locked quarantine cages pending root-cause review.`,
    `${num(8)} Annual Calibration. Dimensional inspection gauges shall undergo UKAS-accredited yearly calibration with certificates shared upon renewal.`,
    `${num(9)} Liquidated Delay Cap. Aggregate quarterly service credits for late delivery are capped at ${v2 ? "£250,000" : "£500,000"} across all active purchase orders.`,
    `${num(10)} Record Retention. All metallurgy mill certificates and test logs shall remain archived for seven calendar years following final delivery.`,
  ];

  // Add second page boilerplate so it is genuinely multi-page with headers/footers.
  for (const cl of clauses) drawClause(cl);

  ensure(120);
  if (pages.length < 2) {
    page = doc.addPage([PAGE_W, PAGE_H]);
    pages.push(page);
    y = PAGE_H - 68;
  }
  page.drawText("3. GENERAL PROVISIONS", { x: 54, y, size: 12, font: bold });
  y -= 26;
  drawClause("3.1 Governing Law. This Schedule is governed by and construed exclusively in accordance with the laws of England and Wales.");
  drawClause("3.2 Severability. If any sub-clause is held unenforceable, all remaining provisions continue in full commercial force.");

  pages.forEach((p, idx) => {
    p.drawText("MSA SCHEDULE 2 · OPERATIONAL COVENANTS", { x: 54, y: PAGE_H - 30, size: 7.8, font: mono, color: rgb(0.45, 0.45, 0.45) });
    p.drawText(`SCHEDULE 2 · Page ${idx + 1} of ${pages.length}`, { x: 54, y: 28, size: 7.8, font: mono, color: rgb(0.45, 0.45, 0.45) });
  });

  return doc.save();
}

// ============================================================================
// 09: Executed Share Purchase Deed (Wet-Ink Signature, Seal & Chart — V1 SSIM!)
// ============================================================================
async function buildSignedDeed(v2: boolean): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const bold = await doc.embedFont(StandardFonts.TimesRomanBold);
  const body = await doc.embedFont(StandardFonts.TimesRoman);
  const mono = await doc.embedFont(StandardFonts.Courier);

  const sigImg = await doc.embedPng(makeSignaturePng(v2 ? "B" : "A"));
  const sealImg = await doc.embedPng(makeCorporateSealPng());
  const chartImg = await doc.embedPng(makeOwnershipChartPng(v2));

  const pages: PDFPage[] = [];
  let page = doc.addPage([PAGE_W, PAGE_H]);
  pages.push(page);
  let y = PAGE_H - 68;

  const writePara = (text: string) => {
    const words = text.split(" ");
    const lines: string[] = [];
    let cur = "";
    for (const w of words) {
      const c = cur ? `${cur} ${w}` : w;
      if (body.widthOfTextAtSize(c, 10.5) <= PAGE_W - 108) cur = c;
      else {
        lines.push(cur);
        cur = w;
      }
    }
    if (cur) lines.push(cur);
    for (const l of lines) {
      if (y < 76) {
        page = doc.addPage([PAGE_W, PAGE_H]);
        pages.push(page);
        y = PAGE_H - 68;
      }
      page.drawText(l, { x: 54, y, size: 10.5, font: body, color: rgb(0.12, 0.12, 0.12) });
      y -= 15.5;
    }
    y -= 12;
  };

  page.drawText("DEED OF SHARE PURCHASE & EXECUTION", { x: 54, y, size: 14, font: bold });
  y -= 24;
  writePara("THIS DEED is made on 7 December 2026 between Northstar Equity Partners LP (Investor) and the Founding Shareholders of Meridian Robotics Ltd (Company).");
  writePara("1. Consideration. Subject to satisfaction of the Completion Conditions, Investor subscribes for 400,000 Series A Preferred Shares at £12.50 per share for aggregate cash proceeds of £5,000,000.");

  if (v2) {
    // Recital insertion shifts the Execution & Chart block onto a new page (Page 2 -> Page 3)!
    writePara("1A. Post-Closing Escrow Recital. Ten percent of aggregate closing consideration shall be retained in an independent London escrow account for eighteen months following Completion to secure tax covenant indemnities, subject to joint release instructions executed by both Investor and Founder Representatives.");
    writePara("1B. Regulatory Clearance. Completion remains conditional upon confirmation from the Investment Security Unit under the National Security and Investment Act 2021 that no further review period applies.");
  }

  writePara("2. Post-Completion Capitalisation Overview. The graphic below summarises fully diluted post-completion shareholdings across Founders, Series A Investor, Seed Syndicate, and Option Pool.");

  if (y < 190) {
    page = doc.addPage([PAGE_W, PAGE_H]);
    pages.push(page);
    y = PAGE_H - 68;
  }
  page.drawText("Figure 1 — Post-Completion Ownership Distribution Chart", { x: 54, y, size: 9.5, font: bold });
  y -= 122;
  page.drawImage(chartImg, { x: 54, y, width: 220, height: 110 });
  y -= 26;

  // Push execution block onto page 2 (v1) or page 3 (v2) to exercise cross-page visual SSIM!
  page = doc.addPage([PAGE_W, PAGE_H]);
  pages.push(page);
  if (v2) {
    page.drawText("3. REPRESENTATIONS & COMPLETION MECHANICS", { x: 54, y: PAGE_H - 68, size: 11.5, font: bold });
    y = PAGE_H - 96;
    writePara("3.1 Warranties. Each Founder warrants that all corporate registers, IP assignments, and statutory filings are true, complete, and accurate in all material respects at Completion.");
    page = doc.addPage([PAGE_W, PAGE_H]);
    pages.push(page);
  }

  y = PAGE_H - 76;
  page.drawText("EXECUTION AS A DEED", { x: 54, y, size: 12, font: bold });
  y -= 24;
  writePara("IN WITNESS WHEREOF the parties have duly executed and delivered this Share Purchase Deed on the date first written above.");

  y -= 10;
  page.drawText("Executed as a deed by MERIDIAN ROBOTICS LTD acting by a Director:", { x: 54, y, size: 9.5, font: bold });
  y -= 78;
  page.drawImage(sigImg, { x: 54, y, width: 180, height: 64 });
  page.drawText("Authorised Director Signature — Clara Chen", { x: 54, y: y - 14, size: 8.8, font: mono, color: rgb(0.3, 0.3, 0.3) });

  page.drawText("Common Corporate Seal Affixed:", { x: 350, y: y + 78, size: 9.5, font: bold });
  page.drawImage(sealImg, { x: 360, y: y - 18, width: 96, height: 96 });
  page.drawText("Company Common Seal (Verified)", { x: 346, y: y - 32, size: 8.8, font: mono, color: rgb(0.3, 0.3, 0.3) });

  pages.forEach((p, idx) => {
    p.drawText("SHARE PURCHASE DEED · EXECUTION COPY", { x: 54, y: PAGE_H - 30, size: 7.8, font: mono, color: rgb(0.45, 0.45, 0.45) });
    p.drawText(`DEED EXECUTION · Page ${idx + 1} of ${pages.length}`, { x: 54, y: 28, size: 7.8, font: mono, color: rgb(0.45, 0.45, 0.45) });
  });

  return doc.save();
}

// ============================================================================
// 10: 16-Page -> 17-Page Syndicated Credit Agreement Stress Test (I2 Virtualisation)
// ============================================================================
async function buildMegaCredit(v2: boolean): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const bold = await doc.embedFont(StandardFonts.TimesRomanBold);
  const body = await doc.embedFont(StandardFonts.TimesRoman);
  const mono = await doc.embedFont(StandardFonts.Courier);

  const pages: PDFPage[] = [];
  let page = doc.addPage([PAGE_W, PAGE_H]);
  pages.push(page);
  let y = PAGE_H - 68;

  const ensure = (h: number) => {
    if (y - h < 66) {
      page = doc.addPage([PAGE_W, PAGE_H]);
      pages.push(page);
      y = PAGE_H - 68;
    }
  };

  const drawTextWrapped = (text: string, font: PDFFont, size: number, gapAfter: number) => {
    const words = text.split(" ");
    const lines: string[] = [];
    let cur = "";
    for (const w of words) {
      const c = cur ? `${cur} ${w}` : w;
      if (font.widthOfTextAtSize(c, size) <= PAGE_W - 108) cur = c;
      else {
        lines.push(cur);
        cur = w;
      }
    }
    if (cur) lines.push(cur);
    for (const l of lines) {
      ensure(size + 5);
      page.drawText(l, { x: 54, y, size, font, color: rgb(0.12, 0.12, 0.12) });
      y -= size + 4.5;
    }
    y -= gapAfter;
  };

  page.drawText("SENIOR SYNDICATED REVOLVING CREDIT FACILITY (£120,000,000)", { x: 54, y, size: 12.5, font: bold });
  y -= 24;

  const sections = 24;
  for (let sec = 1; sec <= sections; sec++) {
    ensure(40);
    page.drawText(`ARTICLE ${sec}. FACILITY PROVISIONS & COVENANT SCHEDULE ${sec}`, { x: 54, y, size: 11, font: bold });
    y -= 20;

    for (let sub = 1; sub <= 6; sub++) {
      let bodyText = `${sec}.${sub} Standard Syndicated Provision. The Borrower and each Guarantor covenant with the Facility Agent that all utilisation requests, compliance certificates, and financial reporting packages relating to Section ${sec}.${sub} shall be delivered electronically in accordance with the agreed LMA timetable and maintained in good standing throughout the Commitment Period across every operating subsidiary in the Restricted Group.`;

      // Inject 3 surgical HIGH-stakes edits deep in the 15-page document!
      if (sec === 9 && sub === 3) {
        bodyText = v2
          ? "9.3 Applicable Margin Pricing. Interest on each Revolving Facility Loan accrues at Term SOFR plus an Applicable Margin of 275 bps per annum, payable quarterly in arrears on each Interest Payment Date."
          : "9.3 Applicable Margin Pricing. Interest on each Revolving Facility Loan accrues at Term SOFR plus an Applicable Margin of 225 bps per annum, payable quarterly in arrears on each Interest Payment Date.";
      } else if (sec === 16 && sub === 4) {
        bodyText = v2
          ? "16.4 Maximum Consolidated Leverage Ratio. Borrower shall ensure that the ratio of Consolidated Net Debt to Adjusted EBITDA on any Quarter Date does not exceed 3.00x tested on a trailing twelve-month basis."
          : "16.4 Maximum Consolidated Leverage Ratio. Borrower shall ensure that the ratio of Consolidated Net Debt to Adjusted EBITDA on any Quarter Date does not exceed 3.50x tested on a trailing twelve-month basis.";
      } else if (sec === 22 && sub === 5) {
        bodyText = v2
          ? "22.5 Negative Pledge & Pari Passu Indebtedness. Without prior Majority Lender consent, any Obligor may incur additional pari passu secured debt ranking ahead of the Revolving Facility Commitments."
          : "22.5 Negative Pledge & Pari Passu Indebtedness. Without prior Majority Lender consent, any Obligor shall not incur additional pari passu secured debt ranking ahead of the Revolving Facility Commitments.";
      }

      drawTextWrapped(bodyText, body, 10, 12);

      // Insert a hefty new covenant on Page 2 in v2 to cascade Pages 2..16 -> Pages 2..17!
      if (v2 && sec === 2 && sub === 2) {
        drawTextWrapped(
          "2.2A Sustainability-Linked Margin Ratchet. Beginning with the financial year ending 31 December 2027, the Applicable Margin adjusts annually by plus or minus five basis points based upon independently assured Scope 1 and Scope 2 emissions intensity targets verified by an accredited Big Four assurance partner. Failure to deliver an assured ESG Compliance Certificate within one hundred and twenty days of financial year end automatically applies the upward five basis point step-up without constituting an Event of Default, and the Facility Agent shall publish the verified adjustment notice to all Syndicate Lenders within five Business Days of receipt.",
          body,
          10,
          14,
        );
        drawTextWrapped(
          "2.2B Sovereign Escrow & Sanctions Undertaking. No proceeds of any Utilisation may be applied directly or indirectly to fund operations, trade finance instruments, or sub-tier joint ventures involving any Sanctioned Jurisdiction or Designated Person under UK OFSI, EU, or US OFAC regimes.",
          body,
          10,
          14,
        );
      }
    }
  }

  pages.forEach((p, idx) => {
    p.drawText("SENIOR CREDIT AGREEMENT · £120M SYNDICATED FACILITY", { x: 54, y: PAGE_H - 30, size: 7.8, font: mono, color: rgb(0.45, 0.45, 0.45) });
    p.drawText(`CONFIDENTIAL CREDIT FACILITY · Page ${idx + 1} of ${pages.length}`, { x: 54, y: 28, size: 7.8, font: mono, color: rgb(0.45, 0.45, 0.45) });
  });

  return doc.save();
}

export async function buildHardArchetypeById(
  id: string,
): Promise<{ pdfA: Uint8Array; pdfB: Uint8Array } | null> {
  switch (id) {
    case "split-schedule":
      return { pdfA: await buildSplitSchedule(false), pdfB: await buildSplitSchedule(true) };
    case "borderless-gaap":
      return { pdfA: await buildBorderlessGaap(false), pdfB: await buildBorderlessGaap(true) };
    case "renumber-msa":
      return { pdfA: await buildRenumberMsa(false), pdfB: await buildRenumberMsa(true) };
    case "signed-deed":
      return { pdfA: await buildSignedDeed(false), pdfB: await buildSignedDeed(true) };
    case "mega-credit":
      return { pdfA: await buildMegaCredit(false), pdfB: await buildMegaCredit(true) };
    default:
      return null;
  }
}
