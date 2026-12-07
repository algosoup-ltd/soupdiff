import type { FindingCategory, RedlineFinding } from "../../packages/core/dist/index.js";

export interface ExpectedChange {
  id: string;
  label: string;
  highRisk: boolean;
  /** Checks whether a soupdiff finding genuinely captures this ground-truth change. */
  matchesFinding: (f: RedlineFinding) => boolean;
  /** Checks whether a naive line-diff hunk captures this change (for apples-to-apples baseline Recall). */
  matchesNaiveLine: (line: string) => boolean;
}

export interface ArchetypeGroundTruth {
  id: string;
  genre: string;
  /** If true, the pair is intentionally unreadable (scanned) and MUST emit status === "UNREADABLE". */
  expectUnreadable?: boolean;
  expectedChanges: ExpectedChange[];
}

function textOf(f: RedlineFinding): string {
  return `${f.title} ${f.beforeText ?? ""} ${f.afterText ?? ""} ${f.contextLabel ?? ""}`;
}

function hasAll(s: string, patterns: RegExp[]): boolean {
  return patterns.every((p) => p.test(s));
}

function makeChange(
  id: string,
  label: string,
  highRisk: boolean,
  categories: FindingCategory[],
  findingPatterns: RegExp[],
  naivePatterns: RegExp[],
): ExpectedChange {
  return {
    id,
    label,
    highRisk,
    matchesFinding: (f) => categories.includes(f.category) && hasAll(textOf(f), findingPatterns),
    matchesNaiveLine: (line) => naivePatterns.length > 0 && hasAll(line, naivePatterns),
  };
}

/**
 * Independent, hand-authored Ground-Truth Change Manifest for all 11 benchmark pairs.
 * Every single intentional v1 -> v2 mutation is enumerated here so TP / FP / FN, Precision,
 * Recall, F1, and High-Risk Recall are measured strictly 1-to-1 with zero circularity.
 */
export const BENCHMARK_GROUND_TRUTH: ArchetypeGroundTruth[] = [
  {
    id: "msa-contract",
    genre: "Legal MSA (3p→4p)",
    expectedChanges: [
      makeChange("msa-ver", "Banner version 4.0 -> 5.0", true, ["NUMERIC_EDIT", "TEXT_EDIT"], [/4\.0/, /5\.0/], [/VERSION 5\.0/]),
      makeChange("msa-1.4", "Inserted Clause 1.4 Data Residency", false, ["TEXT_EDIT"], [/1\.4|Data Residency/i], [/1\.4 Data Residency/]),
      makeChange("msa-move", "Clause 6.2 moved -> 7.1", false, ["CLAUSE_MOVED"], [/6\.2/, /7\.1/], [/7\.1 Indemnity Cap/]),
      makeChange("msa-30-90", "Payment notice 30 days -> 90 days", true, ["NUMERIC_EDIT"], [/30/, /90/], [/90 days/]),
      makeChange("msa-modal", "shall notify -> shall not be required to notify", true, ["MODAL_NEGATION"], [/shall not/i, /notify/i], [/shall not be required to notify/]),
      makeChange("msa-row", "Inserted row SKU-102B", false, ["TABLE_ROW"], [/SKU-102B/], [/SKU-102B/]),
      makeChange("msa-price", "SKU-104 £14.20 -> £14.80", true, ["NUMERIC_EDIT"], [/14\.20/, /14\.80/], [/14\.80/]),
    ],
  },
  {
    id: "sec-filing",
    genre: "2-Col 10-Q (2p)",
    expectedChanges: [
      makeChange("sec-hdr", "Banner INITIAL FILING -> AMENDED DRAFT", false, ["TEXT_EDIT"], [/INITIAL FILING/i, /AMENDED DRAFT/i], [/AMENDED DRAFT/]),
      makeChange("sec-ins", "Inserted Q3 port congestion paragraph", false, ["TEXT_EDIT"], [/port congestion/i], [/port congestion/i]),
      makeChange("sec-rev", "Revenue guidance $48.2M -> $44.9M", true, ["NUMERIC_EDIT"], [/48\.2M/, /44\.9M/], [/\$44\.9M/]),
      makeChange("sec-mgn", "Operating margin 14.5% -> 11.8%", true, ["NUMERIC_EDIT"], [/14\.5%/, /11\.8%/], [/11\.8%/]),
      makeChange("sec-mod", "must disclose -> may elect to disclose", true, ["MODAL_NEGATION"], [/must/i, /may/i], [/may elect to disclose/i]),
    ],
  },
  {
    id: "rate-card",
    genre: "Multi-Table Rate Card (2p)",
    expectedChanges: [
      makeChange("rc-rev", "Banner Revision A -> B", false, ["TEXT_EDIT"], [/BASELINE/i, /UPDATED/i], [/REVISION B/]),
      makeChange("rc-date", "Expiry 31 Dec 2026 -> 30 Nov 2026", true, ["NUMERIC_EDIT"], [/31 Dec 2026/, /30 Nov 2026/], [/30 Nov 2026/]),
      makeChange("rc-fra", "Inserted row LDN-FRA", false, ["TABLE_ROW"], [/LDN-FRA/], [/LDN-FRA/]),
      makeChange("rc-ams", "Inserted row LDN-AMS", false, ["TABLE_ROW"], [/LDN-AMS/], [/LDN-AMS/]),
      makeChange("rc-par", "LDN-PAR £240.00 -> £275.00", true, ["NUMERIC_EDIT"], [/240\.00/, /275\.00/], [/275\.00/]),
      makeChange("rc-dub", "MAN-DUB £185.00 -> £210.00", true, ["NUMERIC_EDIT"], [/185\.00/, /210\.00/], [/210\.00/]),
      makeChange("rc-sla", "SLA uptime 99.95% -> 99.90%", true, ["NUMERIC_EDIT"], [/99\.95%/, /99\.90%/], [/99\.90%/]),
      makeChange("rc-del", "Removed row ADD-03", false, ["TABLE_ROW"], [/ADD-03/], [/ADD-03/]),
    ],
  },
  {
    id: "tech-spec",
    genre: "Hardware Spec (2p)",
    expectedChanges: [
      makeChange("ts-rev", "Banner Rev 2.1 -> 2.2", true, ["NUMERIC_EDIT"], [/2\.1/, /2\.2/], [/REV 2\.2/]),
      makeChange("ts-rel", "Banner PRODUCTION BASELINE -> RELEASE CANDIDATE", false, ["TEXT_EDIT"], [/PRODUCTION BASELINE/i, /RELEASE CANDIDATE/i], [/RELEASE CANDIDATE/]),
      makeChange("ts-boot", "BOOT-01 120 ms -> 250 ms", true, ["NUMERIC_EDIT"], [/120 ms/, /250 ms/], [/250 ms/]),
      makeChange("ts-pwr", "PWR-02 3.3 V +/- 5% -> +/- 2%", true, ["NUMERIC_EDIT"], [/5%/, /2%/], [/\+\/- 2%/]),
      makeChange("ts-thm", "THM-03 -20 C -> -10 C", true, ["NUMERIC_EDIT"], [/-20 C/, /-10 C/], [/-10 C/]),
      makeChange("ts-mod", "must verify -> should verify", true, ["MODAL_NEGATION"], [/must/i, /should/i], [/should verify/i]),
      makeChange("ts-move", "Section 4.2 moved -> 5.1", false, ["CLAUSE_MOVED"], [/4\.2/, /5\.1/], [/5\.1 Thermal Shutdown/]),
      makeChange("ts-temp", "Thermal shutdown 85 C -> 75 C", true, ["NUMERIC_EDIT"], [/85 C/, /75 C/], [/75 C/]),
    ],
  },
  {
    id: "offer-letter",
    genre: "1-Page Offer Letter (1p)",
    expectedChanges: [
      makeChange("ol-sal", "Salary £115,000 -> £128,000", true, ["NUMERIC_EDIT"], [/115,000/, /128,000/], [/128,000/]),
      makeChange("ol-bon", "Bonus 15% -> 20%", true, ["NUMERIC_EDIT"], [/15%/, /20%/], [/20%/]),
      makeChange("ol-vest", "Vesting 4 years -> 3 years", true, ["NUMERIC_EDIT"], [/4 years/, /3 years/], [/3 years/]),
      makeChange("ol-cliff", "Cliff 12 months -> 6 months", true, ["NUMERIC_EDIT"], [/12 months/, /6 months/], [/6 months/]),
      makeChange("ol-claw", "shall be repayable -> shall not be repayable", true, ["MODAL_NEGATION"], [/repayable/i, /not/i], [/shall not be repayable/i]),
    ],
  },
  {
    id: "split-schedule",
    genre: "Split 36-Row Table (2p)",
    expectedChanges: [
      makeChange("sp-row", "Inserted row SKU-02B", false, ["TABLE_ROW"], [/SKU-02B/], [/SKU-02B/]),
      makeChange("sp-price", "SKU-30 £56.25 -> £62.50 (Page 2)", true, ["NUMERIC_EDIT"], [/56\.25/, /62\.50/], [/62\.50/]),
    ],
  },
  {
    id: "borderless-gaap",
    genre: "Borderless GAAP (2p)",
    expectedChanges: [
      makeChange("bg-hdr", "Banner BASELINE DRAFT 1 -> RESTATEMENT DRAFT 2", false, ["TEXT_EDIT", "NUMERIC_EDIT"], [/BASELINE|DRAFT 1/i, /RESTATEMENT|DRAFT 2/i], [/RESTATEMENT/]),
      makeChange("bg-rd", "Inserted Net R&D Spend row", false, ["TABLE_ROW"], [/Net R&D Spend/], [/Net R&D Spend/]),
      makeChange("bg-ebitda", "Adjusted EBITDA £19.6M -> £16.1M", true, ["NUMERIC_EDIT"], [/19\.6M/, /16\.1M/], [/16\.1M/]),
      makeChange("bg-sdebt", "Total Senior Debt £43.4M -> £50.9M", true, ["NUMERIC_EDIT"], [/43\.4M/, /50\.9M/], [/50\.9M/]),
      makeChange("bg-ndebt", "Net Debt £24.0M -> £31.5M", true, ["NUMERIC_EDIT"], [/24\.0M/, /31\.5M/], [/31\.5M/]),
      makeChange("bg-mod", "shall maintain -> may maintain", true, ["MODAL_NEGATION"], [/shall/i, /may/i], [/may maintain/i]),
    ],
  },
  {
    id: "renumber-msa",
    genre: "Renumber Cascade (2p)",
    expectedChanges: [
      makeChange("rn-ins", "Inserted Clause 2.2 Sovereign AI", false, ["TEXT_EDIT"], [/Sovereign AI/i], [/2\.2 Sovereign AI/]),
      makeChange("rn-grp", "9 clauses renumbered (2.2-2.10 -> 2.3-2.11)", false, ["CLAUSE_RENUMBERED"], [/9 clauses renumbered/i], []),
      makeChange("rn-48-72", "Incident escalation 48 hours -> 72 hours", true, ["NUMERIC_EDIT"], [/48 hours/, /72 hours/], [/72 hours/]),
      makeChange("rn-cap", "Liquidated delay cap £500,000 -> £250,000", true, ["NUMERIC_EDIT"], [/500,000/, /250,000/], [/250,000/]),
    ],
  },
  {
    id: "signed-deed",
    genre: "Signed Deed · SSIM (2p→3p)",
    expectedChanges: [
      makeChange("sd-1a", "Inserted Recital 1A Escrow", false, ["TEXT_EDIT"], [/1A|Escrow/i], [/1A\. Post-Closing Escrow/]),
      makeChange("sd-1b", "Inserted Recital 1B Regulatory Clearance", false, ["TEXT_EDIT"], [/1B|Regulatory Clearance/i], [/1B\. Regulatory Clearance/]),
      makeChange("sd-sec3", "Inserted Section 3 header & 3.1 Warranties", false, ["TEXT_EDIT"], [/REPRESENTATIONS|Warranties/i], [/Warranties/]),
      // Pure visual changes: text dumpers have 0% recall here (naivePatterns = []).
      makeChange("sd-chart", "Altered Ownership Bar Chart (Visual SSIM)", false, ["VISUAL_REGION"], [/chart|figure/i], []),
      makeChange("sd-sig", "Swapped wet-ink Director Signature (HIGH SSIM)", true, ["VISUAL_REGION"], [/signature|seal/i], []),
    ],
  },
  {
    id: "mega-credit",
    genre: "15p→16p Credit Facility",
    expectedChanges: [
      makeChange("mc-2a", "Inserted Covenant 2.2A ESG Ratchet", false, ["TEXT_EDIT"], [/2\.2A|Sustainability/i], [/2\.2A Sustainability/]),
      makeChange("mc-2b", "Inserted Covenant 2.2B Sanctions", false, ["TEXT_EDIT"], [/2\.2B|Sanctions/i], [/2\.2B Sovereign Escrow/]),
      makeChange("mc-bps", "Applicable Margin 225 bps -> 275 bps", true, ["NUMERIC_EDIT"], [/225/, /275/], [/275 bps/]),
      makeChange("mc-lev", "Max Leverage 3.50x -> 3.00x", true, ["NUMERIC_EDIT"], [/3\.50x/, /3\.00x/], [/3\.00x/]),
      makeChange("mc-mod", "shall not incur -> may incur", true, ["MODAL_NEGATION"], [/shall not/i, /may/i], [/may incur/i]),
    ],
  },
  {
    id: "scanned-exhibit",
    genre: "Scanned Exhibit (V2 Guard)",
    expectUnreadable: true,
    expectedChanges: [],
  },
];
