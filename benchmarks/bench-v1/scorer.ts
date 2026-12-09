import type {
  FindingOperation,
  PdfRedlineReport,
  RedlineFinding,
  ReportStatus,
} from "../../packages/core/src/index.js";

export interface StrictGroundTruthEdit {
  id: string;
  label: string;
  /** Expected finding operation (if specified, finding.operation must match). */
  operation?: FindingOperation;
  /** Required pattern on BEFORE side strictly (`finding.beforeText`). Never matched against afterText! */
  beforePattern?: string;
  /** Required pattern on AFTER side strictly (`finding.afterText`). Never matched against beforeText! */
  afterPattern?: string;
  /** Expected 1-based page on Document A (checked strictly against boxesA / anchorA). */
  pageA?: number;
  /** Expected 1-based page on Document B (checked strictly against boxesB / anchorB). */
  pageB?: number;
  /** Optional expected bounding box on Document B `[x0, y0, x1, y1]` (requires IoU >= 0.25 or center containment). */
  boxB?: [number, number, number, number];
  /** True when this edit MUST be escalated to HIGH severity; false penalises over-escalation in HIGH Precision. */
  highRisk: boolean;
}

export interface StrictDocScore {
  docId: string;
  expectedStatus: ReportStatus;
  actualStatus: ReportStatus;
  statusCorrect: boolean;
  falseClean: boolean;
  tp: number;
  fp: number;
  fn: number;
  precision: number;
  recall: number;
  f1: number;
  highGt: number;
  highTp: number;
  highFp: number;
  highFn: number;
  highPrecision: number;
  highRecall: number;
  boxChecked: number;
  boxMatched: number;
  missed: string[];
  extra: string[];
}

export interface AggregateStrictMetrics {
  docsEvaluated: number;
  tp: number;
  fp: number;
  fn: number;
  precision: number;
  recall: number;
  f1: number;
  highGt: number;
  highTp: number;
  highFp: number;
  highFn: number;
  highPrecision: number;
  highRecall: number;
  falseCleanDocs: number;
  falseCleanRate: number;
  abstentionExpected: number;
  abstentionCorrect: number;
  boxChecked: number;
  boxMatched: number;
}

function norm(s: string | undefined): string {
  return (s ?? "").replace(/\s+/g, " ").trim();
}

function rectIoU(
  a: [number, number, number, number],
  b: [number, number, number, number],
): number {
  const ix0 = Math.max(a[0], b[0]);
  const iy0 = Math.max(a[1], b[1]);
  const ix1 = Math.min(a[2], b[2]);
  const iy1 = Math.min(a[3], b[3]);
  const iw = Math.max(0, ix1 - ix0);
  const ih = Math.max(0, iy1 - iy0);
  const inter = iw * ih;
  if (inter <= 0) return 0;
  const areaA = Math.max(1, (a[2] - a[0]) * (a[3] - a[1]));
  const areaB = Math.max(1, (b[2] - b[0]) * (b[3] - b[1]));
  return inter / (areaA + areaB - inter);
}

function boxMatches(
  findingBox: [number, number, number, number],
  gtBox: [number, number, number, number],
): boolean {
  if (rectIoU(findingBox, gtBox) >= 0.25) return true;
  // Also accept when GT token center lies strictly inside the finding's highlight box.
  const cx = (gtBox[0] + gtBox[2]) / 2;
  const cy = (gtBox[1] + gtBox[3]) / 2;
  return cx >= findingBox[0] - 4 && cx <= findingBox[2] + 4 && cy >= findingBox[1] - 4 && cy <= findingBox[3] + 4;
}

function findingMatchesGroundTruth(
  f: RedlineFinding,
  gt: StrictGroundTruthEdit,
): { matched: boolean; boxOk: boolean } {
  // 1. Strict operation check when specified.
  if (gt.operation && f.operation !== gt.operation) {
    return { matched: false, boxOk: false };
  }

  // 2. Strict directional text check — BEFORE strictly on beforeText, AFTER strictly on afterText!
  if (gt.beforePattern) {
    const re = new RegExp(gt.beforePattern, "i");
    if (!re.test(norm(f.beforeText))) {
      return { matched: false, boxOk: false };
    }
  }
  if (gt.afterPattern) {
    const re = new RegExp(gt.afterPattern, "i");
    if (!re.test(norm(f.afterText))) {
      return { matched: false, boxOk: false };
    }
  }

  // 3. Strict page localization check.
  if (gt.pageA !== undefined) {
    const pagesA = new Set([
      ...f.boxesA.map((b) => b.page),
      ...(f.anchorA ? [f.anchorA.page] : []),
    ]);
    if (!pagesA.has(gt.pageA)) {
      return { matched: false, boxOk: false };
    }
  }
  if (gt.pageB !== undefined) {
    const pagesB = new Set([
      ...f.boxesB.map((b) => b.page),
      ...(f.anchorB ? [f.anchorB.page] : []),
    ]);
    if (!pagesB.has(gt.pageB)) {
      return { matched: false, boxOk: false };
    }
  }

  // 4. Optional spatial bounding-box check.
  let boxOk = true;
  if (gt.boxB) {
    boxOk = f.boxesB.some(
      (b) => (gt.pageB === undefined || b.page === gt.pageB) && boxMatches(b.rect, gt.boxB!),
    );
    if (!boxOk) {
      return { matched: false, boxOk: false };
    }
  }

  return { matched: true, boxOk };
}

/**
 * Strict 1-to-1 Occurrence-Level Scorer (`soupdiff-bench` v1.0):
 * - Enforces direction (`beforeText` vs `afterText` never concatenated).
 * - Enforces exact page localization (`pageA` / `pageB`) and optional bounding-box IoU.
 * - Forbids finding reuse: 1 emitted finding can satisfy at most 1 ground-truth occurrence.
 * - Tracks BOTH HIGH Precision (penalising over-escalation) and HIGH Recall.
 * - Explicitly flags False-Clean documents (`status === "OK"` + `0 findings` when edits exist).
 */
export function scoreDocumentStrict(
  docId: string,
  gt: StrictGroundTruthEdit[],
  report: PdfRedlineReport,
  expectedStatus: ReportStatus = "OK",
): StrictDocScore {
  const statusCorrect = report.status === expectedStatus;
  const falseClean =
    (gt.length > 0 || expectedStatus !== "OK") &&
    report.status === "OK" &&
    report.findings.length === 0;

  // Astra #24: Even on abstention cases (expectedStatus !== "OK", gt empty), NEVER erase spurious
  // emitted findings! Score FP / highFp honestly against report.findings.
  if (expectedStatus !== "OK" && gt.length === 0) {
    const fp = report.findings.length;
    const highFp = report.findings.filter((f) => f.severity === "HIGH").length;
    return {
      docId,
      expectedStatus,
      actualStatus: report.status,
      statusCorrect,
      falseClean,
      tp: 0,
      fp,
      fn: 0,
      precision: fp === 0 ? 1 : 0,
      recall: 1,
      f1: statusCorrect && fp === 0 ? 1 : 0,
      highGt: 0,
      highTp: 0,
      highFp,
      highFn: 0,
      highPrecision: highFp === 0 ? 1 : 0,
      highRecall: 1,
      boxChecked: 0,
      boxMatched: 0,
      missed: statusCorrect ? [] : [`Expected status ${expectedStatus}, got ${report.status}`],
      extra: report.findings.map((f) => `${f.id} [${f.severity}] ${f.title}`),
    };
  }

  const usedFindings = new Set<number>();
  const matchedGt = new Set<number>();
  let highTp = 0;
  let highFp = 0;
  let highFn = 0;
  let boxChecked = 0;
  let boxMatched = 0;

  const highGt = gt.filter((e) => e.highRisk).length;

  // Strict 1-to-1 greedy matching (never reuses a consumed finding!).
  gt.forEach((edit, gi) => {
    if (edit.boxB) boxChecked++;
    for (let fi = 0; fi < report.findings.length; fi++) {
      if (usedFindings.has(fi)) continue;
      const f = report.findings[fi]!;
      const res = findingMatchesGroundTruth(f, edit);
      if (res.matched) {
        usedFindings.add(fi);
        matchedGt.add(gi);
        if (edit.boxB && res.boxOk) boxMatched++;
        if (edit.highRisk) {
          if (f.severity === "HIGH") highTp++;
          else highFn++;
        } else if (f.severity === "HIGH") {
          highFp++;
        }
        break;
      }
    }
    if (!matchedGt.has(gi) && edit.highRisk) {
      highFn++;
    }
  });

  // Unmatched extra HIGH findings also count against HIGH Precision.
  report.findings.forEach((f, fi) => {
    if (!usedFindings.has(fi) && f.severity === "HIGH") {
      highFp++;
    }
  });

  const tp = matchedGt.size;
  const fp = report.findings.length - usedFindings.size;
  const fn = gt.length - tp;
  const precision = tp + fp > 0 ? tp / (tp + fp) : 1;
  const recall = tp + fn > 0 ? tp / (tp + fn) : 1;
  const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;
  const highPrecision = highTp + highFp > 0 ? highTp / (highTp + highFp) : 1;
  const highRecall = highGt > 0 ? highTp / highGt : 1;

  return {
    docId,
    expectedStatus,
    actualStatus: report.status,
    statusCorrect,
    falseClean,
    tp,
    fp,
    fn,
    precision,
    recall,
    f1,
    highGt,
    highTp,
    highFp,
    highFn,
    highPrecision,
    highRecall,
    boxChecked,
    boxMatched,
    missed: gt.filter((_, i) => !matchedGt.has(i)).map((e) => `${e.id}: ${e.label}`),
    extra: report.findings
      .filter((_, i) => !usedFindings.has(i))
      .map((f) => `${f.id} [${f.severity} ${f.operation}/${f.location}] ${f.title}`),
  };
}

export function aggregateStrictScores(scores: StrictDocScore[]): AggregateStrictMetrics {
  const tp = scores.reduce((s, x) => s + x.tp, 0);
  const fp = scores.reduce((s, x) => s + x.fp, 0);
  const fn = scores.reduce((s, x) => s + x.fn, 0);
  const highGt = scores.reduce((s, x) => s + x.highGt, 0);
  const highTp = scores.reduce((s, x) => s + x.highTp, 0);
  const highFp = scores.reduce((s, x) => s + x.highFp, 0);
  const highFn = scores.reduce((s, x) => s + x.highFn, 0);
  const falseCleanDocs = scores.filter((x) => x.falseClean).length;
  const abstentionCases = scores.filter((x) => x.expectedStatus !== "OK");
  const abstentionCorrect = abstentionCases.filter((x) => x.statusCorrect).length;
  const boxChecked = scores.reduce((s, x) => s + x.boxChecked, 0);
  const boxMatched = scores.reduce((s, x) => s + x.boxMatched, 0);

  const precision = tp + fp > 0 ? tp / (tp + fp) : 1;
  const recall = tp + fn > 0 ? tp / (tp + fn) : 1;
  const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;
  const highPrecision = highTp + highFp > 0 ? highTp / (highTp + highFp) : 1;
  const highRecall = highGt > 0 ? highTp / highGt : 1;

  return {
    docsEvaluated: scores.length,
    tp,
    fp,
    fn,
    precision,
    recall,
    f1,
    highGt,
    highTp,
    highFp,
    highFn,
    highPrecision,
    highRecall,
    falseCleanDocs,
    falseCleanRate: scores.length > 0 ? falseCleanDocs / scores.length : 0,
    abstentionExpected: abstentionCases.length,
    abstentionCorrect,
    boxChecked,
    boxMatched,
  };
}
