import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { comparePdfs, PdfJsExtractor, type RedlineFinding } from "../../packages/core/dist/index.js";
import { BENCHMARK_GROUND_TRUTH, type ExpectedChange } from "./groundTruth.js";

/**
 * Reproducible Ground-Truth Evaluation Harness (I4):
 * Measures strict 1-to-1 TP / FP / FN, Precision, Recall, F1, and HIGH-Risk Recall
 * for both `soupdiff` and a naive line-order text diff baseline across all 11 archetypes.
 */
async function extractNaiveDiffLines(pdfA: Uint8Array, pdfB: Uint8Array): Promise<string[]> {
  const ext = new PdfJsExtractor();
  const [gA, gB] = await Promise.all([ext.extract(pdfA), ext.extract(pdfB)]);

  const toLines = (doc: typeof gA): string[] => {
    const out: string[] = [];
    for (const p of doc.pages) {
      const sorted = [...p.runs].sort(
        (a, b) => Math.round(a.rect.y0 / 4) - Math.round(b.rect.y0 / 4) || a.rect.x0 - b.rect.x0,
      );
      let curY = -999;
      let buf = "";
      for (const r of sorted) {
        if (Math.abs(r.rect.y0 - curY) > 5) {
          if (buf.trim()) out.push(buf.trim());
          buf = r.text;
          curY = r.rect.y0;
        } else {
          buf += ` ${r.text}`;
        }
      }
      if (buf.trim()) out.push(buf.trim());
    }
    return out;
  };

  const linesA = toLines(gA);
  const linesB = toLines(gB);
  const countsA = new Map<string, number>();
  for (const l of linesA) countsA.set(l, (countsA.get(l) ?? 0) + 1);

  const diffLines: string[] = [];
  for (const l of linesB) {
    const c = countsA.get(l) ?? 0;
    if (c > 0) countsA.set(l, c - 1);
    else diffLines.push(l);
  }
  for (const [l, rem] of countsA.entries()) {
    for (let k = 0; k < rem; k++) diffLines.push(l);
  }
  return diffLines;
}

interface EvalScore {
  gtTotal: number;
  tp: number;
  fp: number;
  fn: number;
  highGt: number;
  highTp: number;
  precision: number;
  recall: number;
  f1: number;
  missed: string[];
  extra: string[];
}

function scoreFindings(gt: ExpectedChange[], findings: RedlineFinding[]): EvalScore {
  const usedFindings = new Set<number>();
  const matchedGt = new Set<number>();
  let highTp = 0;
  const highGt = gt.filter((c) => c.highRisk).length;

  // Greedy 1-to-1 matching between expected changes and predicted findings.
  gt.forEach((change, gi) => {
    for (let fi = 0; fi < findings.length; fi++) {
      if (usedFindings.has(fi)) continue;
      const f = findings[fi]!;
      if (change.matchesFinding(f)) {
        usedFindings.add(fi);
        matchedGt.add(gi);
        if (change.highRisk && f.severity === "HIGH") {
          highTp++;
        }
        break;
      }
    }
  });

  const tp = matchedGt.size;
  const fp = findings.length - usedFindings.size;
  const fn = gt.length - tp;
  const precision = tp + fp > 0 ? tp / (tp + fp) : 1;
  const recall = tp + fn > 0 ? tp / (tp + fn) : 1;
  const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;

  const missed = gt.filter((_, i) => !matchedGt.has(i)).map((c) => c.label);
  const extra = findings.filter((_, i) => !usedFindings.has(i)).map((f) => `${f.id} [${f.severity} ${f.category}] ${f.title}`);

  return { gtTotal: gt.length, tp, fp, fn, highGt, highTp, precision, recall, f1, missed, extra };
}

function scoreNaiveLines(gt: ExpectedChange[], diffLines: string[]): EvalScore {
  const usedLines = new Set<number>();
  const matchedGt = new Set<number>();

  gt.forEach((change, gi) => {
    for (let li = 0; li < diffLines.length; li++) {
      if (usedLines.has(li)) continue;
      if (change.matchesNaiveLine(diffLines[li]!)) {
        usedLines.add(li);
        matchedGt.add(gi);
        break;
      }
    }
  });

  const tp = matchedGt.size;
  const fp = diffLines.length - usedLines.size;
  const fn = gt.length - tp;
  const precision = tp + fp > 0 ? tp / (tp + fp) : 1;
  const recall = tp + fn > 0 ? tp / (tp + fn) : 1;
  const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;

  return {
    gtTotal: gt.length,
    tp,
    fp,
    fn,
    highGt: gt.filter((c) => c.highRisk).length,
    highTp: 0, // Naive text diff has zero risk/severity classification.
    precision,
    recall,
    f1,
    missed: [],
    extra: [],
  };
}

function pct(v: number): string {
  return `${(v * 100).toFixed(1)}%`;
}

async function main(): Promise<void> {
  const samplesDir = resolve("apps/labs-demo/public/samples");
  const manifest = JSON.parse(await readFile(resolve(samplesDir, "manifest.json"), "utf8")) as Array<{
    id: string;
    fileNameA: string;
    fileNameB: string;
  }>;

  let totTp = 0, totFp = 0, totFn = 0, totHighGt = 0, totHighTp = 0;
  let naiveTp = 0, naiveFp = 0, naiveFn = 0;
  const details: Array<{ id: string; missed: string[]; extra: string[] }> = [];

  console.log("| Archetype | GT | TP / FP / FN | Precision | Recall | F1 | HIGH Recall | Naive P / R / F1 | Time |");
  console.log("|---|---:|---:|---:|---:|---:|---:|---:|---:|");

  let failedGuards = 0;
  let missingFixtures = 0;

  for (const gt of BENCHMARK_GROUND_TRUTH) {
    const entry = manifest.find((m) => m.id === gt.id);
    if (!entry) {
      missingFixtures += 1;
      console.error(`MISSING FIXTURE IN MANIFEST: ${gt.id}`);
      continue;
    }
    const pdfA = new Uint8Array(await readFile(resolve(samplesDir, entry.fileNameA)));
    const pdfB = new Uint8Array(await readFile(resolve(samplesDir, entry.fileNameB)));
    const report = await comparePdfs(pdfA, pdfB);

    if (gt.expectUnreadable) {
      const pass = report.status === "UNREADABLE";
      if (!pass) failedGuards += 1;
      console.log(
        `| ${gt.genre} | Guard | ${pass ? "PASS" : "FAIL"} | — | — | — | — | FAIL (0 diffs) | ${report.engine.durationMs}ms |`,
      );
      continue;
    }

    const sd = scoreFindings(gt.expectedChanges, report.findings);
    const naiveLines = await extractNaiveDiffLines(pdfA, pdfB);
    const nv = scoreNaiveLines(gt.expectedChanges, naiveLines);

    totTp += sd.tp;
    totFp += sd.fp;
    totFn += sd.fn;
    totHighGt += sd.highGt;
    totHighTp += sd.highTp;

    naiveTp += nv.tp;
    naiveFp += nv.fp;
    naiveFn += nv.fn;

    if (sd.missed.length > 0 || sd.extra.length > 0) {
      details.push({ id: gt.id, missed: sd.missed, extra: sd.extra });
    }

    console.log(
      `| ${gt.genre} | ${sd.gtTotal} | ${sd.tp} / ${sd.fp} / ${sd.fn} | ${pct(sd.precision)} | ${pct(sd.recall)} | **${pct(sd.f1)}** | ${sd.highTp}/${sd.highGt} | ${pct(nv.precision)} / ${pct(nv.recall)} / ${pct(nv.f1)} | ${report.engine.durationMs}ms |`,
    );
  }

  const sdP = totTp / Math.max(1, totTp + totFp);
  const sdR = totTp / Math.max(1, totTp + totFn);
  const sdF1 = (2 * sdP * sdR) / Math.max(1e-9, sdP + sdR);

  const nvP = naiveTp / Math.max(1, naiveTp + naiveFp);
  const nvR = naiveTp / Math.max(1, naiveTp + naiveFn);
  const nvF1 = (2 * nvP * nvR) / Math.max(1e-9, nvP + nvR);

  console.log(
    `| **MICRO-TOTAL (10 Digital Pairs)** | **${totTp + totFn}** | **${totTp} / ${totFp} / ${totFn}** | **${pct(sdP)}** | **${pct(sdR)}** | **${pct(sdF1)}** | **${totHighTp}/${totHighGt} (${pct(totHighTp / Math.max(1, totHighGt))})** | ${pct(nvP)} / ${pct(nvR)} / ${pct(nvF1)} | — |`,
  );

  if (details.length > 0) {
    console.log("\n### Exact False Positives & False Negatives Found:");
    for (const d of details) {
      console.log(`- **${d.id}**:`);
      for (const m of d.missed) console.log(`  - FN (missed): ${m}`);
      for (const e of d.extra) console.log(`  - FP (extra/split): ${e}`);
    }
  }

  if (missingFixtures > 0 || failedGuards > 0 || totFn > 0) {
    console.error(
      `DEMO_BENCH_GATE_FAILED: missingFixtures=${missingFixtures}, failedGuards=${failedGuards}, fn=${totFn}`,
    );
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
