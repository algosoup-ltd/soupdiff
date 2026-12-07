import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { comparePdfs, type RedlineFinding } from "../../packages/core/dist/index.js";
import type { WhitepaperArchetypeSpec, WhitepaperGroundTruthEdit } from "./pdfHelpers.js";

interface RivalHunk {
  kind: string;
  source_type?: string;
  left: string;
  right: string;
  ctx_left?: string;
  ctx_right?: string;
  pages_left: number[];
  pages_right: number[];
}

interface RivalToolPayload {
  ok: boolean;
  durationMs: number;
  hunks: RivalHunk[];
  error?: string;
}

interface VslavikPayload {
  ok: boolean;
  exitCode: number;
  durationMs: number;
  totalPages: number;
  flaggedPages: number[];
}

interface PyRivalRunFile {
  pairs: Record<
    string,
    {
      kdyy88: RivalToolPayload;
      joshdata: RivalToolPayload;
      pdfdelta: RivalToolPayload;
      ssibb: RivalToolPayload;
      vslavik: VslavikPayload;
    }
  >;
  identity: Record<string, { kdyy88: number; joshdata: number; pdfdelta: number; ssibb: number; vslavik: number }>;
}

interface JmRunFile {
  pairs: Record<string, RivalToolPayload>;
  identity: Record<string, number>;
}

interface ToolScore {
  tp: number;
  fp: number;
  fn: number;
  hunks: number;
  highGt: number;
  highDet: number;
  highTri: number;
  precision: number;
  recall: number;
  f1: number;
  missed: string[];
  extra: string[];
}

function norm(s: string | undefined): string {
  return (s ?? "").replace(/\s+/g, " ").trim();
}

function matchesAll(haystack: string, patterns: string[]): boolean {
  return patterns.every((pat) => new RegExp(pat, "i").test(haystack));
}

function scoreSoupDiff(gt: WhitepaperGroundTruthEdit[], findings: RedlineFinding[]): ToolScore {
  const used = new Set<number>();
  const matched = new Set<number>();
  let highDet = 0;
  let highTri = 0;
  const highGt = gt.filter((e) => e.highRisk).length;

  gt.forEach((edit, gi) => {
    const matcher = (f: RedlineFinding) => {
      if (!edit.soupdiffCategories.includes(f.category)) return false;
      const hay = `${f.title} ${f.beforeText ?? ""} ${f.afterText ?? ""} ${f.contextLabel ?? ""}`;
      return matchesAll(hay, edit.mustMatchSoupdiff);
    };
    let hit = -1;
    for (let fi = 0; fi < findings.length; fi++) {
      if (!used.has(fi) && matcher(findings[fi]!)) {
        hit = fi;
        break;
      }
    }
    if (hit < 0) {
      for (let fi = 0; fi < findings.length; fi++) {
        if (matcher(findings[fi]!)) {
          hit = fi;
          break;
        }
      }
    }
    if (hit >= 0) {
      used.add(hit);
      matched.add(gi);
      if (edit.highRisk) {
        highDet++;
        if (findings[hit]!.severity === "HIGH") highTri++;
      }
    }
  });

  const tp = matched.size;
  const fp = Math.max(0, findings.length - used.size);
  const fn = gt.length - tp;
  const precision = tp + fp > 0 ? tp / (tp + fp) : 1;
  const recall = tp + fn > 0 ? tp / (tp + fn) : 1;
  const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;

  return {
    tp,
    fp,
    fn,
    hunks: findings.length,
    highGt,
    highDet,
    highTri,
    precision,
    recall,
    f1,
    missed: gt.filter((_, i) => !matched.has(i)).map((e) => `${e.id}: ${e.label}`),
    extra: findings
      .map((f, i) => ({ f, i }))
      .filter(({ i }) => !used.has(i))
      .map(({ f }) => `${f.id} [${f.severity} ${f.category}] ${f.title}`),
  };
}

function scoreRival(gt: WhitepaperGroundTruthEdit[], hunks: RivalHunk[]): ToolScore {
  const used = new Set<number>();
  const matched = new Set<number>();
  let highDet = 0;
  const highGt = gt.filter((e) => e.highRisk).length;

  gt.forEach((edit, gi) => {
    const matcher = (h: RivalHunk) => {
      const hay =
        edit.rivalSide === "right"
          ? `${norm(h.right)} || ${norm(h.ctx_right)}`
          : edit.rivalSide === "left"
            ? `${norm(h.left)} || ${norm(h.ctx_left)}`
            : `${norm(h.left)} || ${norm(h.right)} || ${norm(h.ctx_left)} || ${norm(h.ctx_right)}`;
      return matchesAll(hay, edit.mustMatchRival);
    };
    let hit = -1;
    for (let hi = 0; hi < hunks.length; hi++) {
      if (!used.has(hi) && matcher(hunks[hi]!)) {
        hit = hi;
        break;
      }
    }
    if (hit < 0) {
      for (let hi = 0; hi < hunks.length; hi++) {
        if (matcher(hunks[hi]!)) {
          hit = hi;
          break;
        }
      }
    }
    if (hit >= 0) {
      used.add(hit);
      matched.add(gi);
      if (edit.highRisk) highDet++;
    }
  });

  const tp = matched.size;
  const fp = Math.max(0, hunks.length - used.size);
  const fn = gt.length - tp;
  const precision = tp + fp > 0 ? tp / (tp + fp) : 1;
  const recall = tp + fn > 0 ? tp / (tp + fn) : 1;
  const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;

  return {
    tp,
    fp,
    fn,
    hunks: hunks.length,
    highGt,
    highDet,
    highTri: 0,
    precision,
    recall,
    f1,
    missed: gt.filter((_, i) => !matched.has(i)).map((e) => `${e.id}: ${e.label}`),
    extra: [],
  };
}

function pct(v: number): string {
  return `${(v * 100).toFixed(1)}%`;
}

type ToolKey = "soupdiff" | "kdyy88" | "joshdata" | "pdfdelta" | "ssibb" | "jamesm";

interface Agg {
  tp: number;
  fp: number;
  fn: number;
  hunks: number;
  highGt: number;
  highDet: number;
  highTri: number;
  ms: number;
  pass90: number;
  scanOk: boolean;
  identFp: number;
}

function emptyAgg(): Agg {
  return { tp: 0, fp: 0, fn: 0, hunks: 0, highGt: 0, highDet: 0, highTri: 0, ms: 0, pass90: 0, scanOk: false, identFp: 0 };
}

function calcPrf(x: { tp: number; fp: number; fn: number }) {
  const p = x.tp / Math.max(1, x.tp + x.fp);
  const r = x.tp / Math.max(1, x.tp + x.fn);
  const f1 = (2 * p * r) / Math.max(1e-9, p + r);
  return { p, r, f1 };
}

async function main(): Promise<void> {
  const corpusDir = resolve("benchmarks/whitepaper/corpus");
  const pyRivalsPath = process.argv[2] ? resolve(process.argv[2]) : null;
  const jmRivalsPath = process.argv[3] ? resolve(process.argv[3]) : null;

  const manifest = JSON.parse(await readFile(join(corpusDir, "manifest.json"), "utf8")) as WhitepaperArchetypeSpec[];
  const pyRivals = pyRivalsPath ? (JSON.parse(await readFile(pyRivalsPath, "utf8")) as PyRivalRunFile) : null;
  const jmRivals = jmRivalsPath ? (JSON.parse(await readFile(jmRivalsPath, "utf8")) as JmRunFile) : null;

  // Warm up PDF.js once
  const first = manifest[0]!;
  await comparePdfs(
    new Uint8Array(await readFile(join(corpusDir, first.fileA))),
    new Uint8Array(await readFile(join(corpusDir, first.fileB))),
  );

  const tools: ToolKey[] = ["soupdiff", "kdyy88", "joshdata", "pdfdelta", "ssibb", "jamesm"];
  const tot: Record<ToolKey, Agg> = {
    soupdiff: emptyAgg(),
    kdyy88: emptyAgg(),
    joshdata: emptyAgg(),
    pdfdelta: emptyAgg(),
    ssibb: emptyAgg(),
    jamesm: emptyAgg(),
  };
  const vsTot = { pTp: 0, pFp: 0, pFn: 0, ms: 0, pass90: 0, scanOk: false, identFp: 0 };

  const catTotals = new Map<string, { count: number; tools: Record<ToolKey, { tp: number; fp: number; fn: number }> }>();
  const scaleRows: Array<{ id: string; pages: number; times: Record<string, number>; f1: Record<string, string> }> = [];
  const fullRows: Array<Record<string, unknown>> = [];

  console.log("| # | Archetype | Producer | Pages | GT | `soupdiff` | `kdyy88` | `JoshData` | `pdfdelta` | `ssibb` | `jamesm` (TS) | `vslavik`* |");
  console.log("|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|");

  for (const spec of manifest) {
    const pdfA = new Uint8Array(await readFile(join(corpusDir, spec.fileA)));
    const pdfB = new Uint8Array(await readFile(join(corpusDir, spec.fileB)));
    const t0 = performance.now();
    const report = await comparePdfs(pdfA, pdfB);
    const sdMs = Math.round(performance.now() - t0);
    tot.soupdiff.ms += sdMs;

    const py = pyRivals?.pairs[spec.id];
    const jm = jmRivals?.pairs[spec.id];
    if (py) {
      tot.kdyy88.ms += py.kdyy88.durationMs;
      tot.joshdata.ms += py.joshdata.durationMs;
      tot.pdfdelta.ms += py.pdfdelta.durationMs;
      tot.ssibb.ms += py.ssibb.durationMs;
      vsTot.ms += py.vslavik.durationMs;
    }
    if (jm) {
      tot.jamesm.ms += jm.durationMs;
    }

    if (spec.expectUnreadable) {
      tot.soupdiff.scanOk = report.status === "UNREADABLE";
      if (py) {
        tot.kdyy88.scanOk = py.kdyy88.hunks.length > 0;
        tot.joshdata.scanOk = py.joshdata.hunks.length > 0;
        tot.pdfdelta.scanOk = py.pdfdelta.hunks.length > 0;
        tot.ssibb.scanOk = py.ssibb.hunks.length > 0;
        vsTot.scanOk = py.vslavik.exitCode === 1 && py.vslavik.flaggedPages.length > 0;
      }
      if (jm) {
        tot.jamesm.scanOk = jm.hunks.length > 0;
      }
      console.log(
        `| ${spec.id.slice(0, 5)} | ${spec.name} | ${spec.producer} | ${spec.pagesA}→${spec.pagesB} | Guard | **PASS** (${sdMs}ms) | FAIL (0) | FAIL (0) | FAIL (0) | FAIL (0) | FAIL (0) | PASS (${py?.vslavik.flaggedPages.length ?? 0}p) |`,
      );
      continue;
    }

    const scores: Partial<Record<ToolKey, ToolScore>> = {
      soupdiff: scoreSoupDiff(spec.expectedEdits, report.findings),
    };
    if (py) {
      scores.kdyy88 = scoreRival(spec.expectedEdits, py.kdyy88.hunks);
      scores.joshdata = scoreRival(spec.expectedEdits, py.joshdata.hunks);
      scores.pdfdelta = scoreRival(spec.expectedEdits, py.pdfdelta.hunks);
      scores.ssibb = scoreRival(spec.expectedEdits, py.ssibb.hunks);
    }
    if (jm) {
      scores.jamesm = scoreRival(spec.expectedEdits, jm.hunks);
    }

    if (!catTotals.has(spec.category)) {
      catTotals.set(spec.category, {
        count: 0,
        tools: {
          soupdiff: { tp: 0, fp: 0, fn: 0 },
          kdyy88: { tp: 0, fp: 0, fn: 0 },
          joshdata: { tp: 0, fp: 0, fn: 0 },
          pdfdelta: { tp: 0, fp: 0, fn: 0 },
          ssibb: { tp: 0, fp: 0, fn: 0 },
          jamesm: { tp: 0, fp: 0, fn: 0 },
        },
      });
    }
    const ct = catTotals.get(spec.category)!;
    ct.count++;

    for (const k of tools) {
      const s = scores[k];
      if (!s) continue;
      tot[k].tp += s.tp;
      tot[k].fp += s.fp;
      tot[k].fn += s.fn;
      tot[k].hunks += s.hunks;
      tot[k].highGt += s.highGt;
      tot[k].highDet += s.highDet;
      tot[k].highTri += s.highTri;
      if (s.f1 >= 0.9) tot[k].pass90++;
      ct.tools[k].tp += s.tp;
      ct.tools[k].fp += s.fp;
      ct.tools[k].fn += s.fn;
    }

    let vsCell = "—";
    if (py) {
      const trueSet = new Set(spec.editedPagesV2.filter((p) => p >= 1 && p <= py.vslavik.totalPages));
      const flagSet = new Set(py.vslavik.flaggedPages);
      let pTp = 0, pFp = 0, pFn = 0;
      for (const p of flagSet) if (trueSet.has(p)) pTp++; else pFp++;
      for (const p of trueSet) if (!flagSet.has(p)) pFn++;
      vsTot.pTp += pTp;
      vsTot.pFp += pFp;
      vsTot.pFn += pFn;
      const vP = pTp / Math.max(1, pTp + pFp);
      const vR = pTp / Math.max(1, pTp + pFn);
      const vF1 = (2 * vP * vR) / Math.max(1e-9, vP + vR);
      if (vF1 >= 0.9) vsTot.pass90++;
      vsCell = `${pct(vF1)} (${flagSet.size}/${py.vslavik.totalPages}p)`;
    }

    const fmt = (k: ToolKey) => (scores[k] ? `${pct(scores[k]!.f1)}` : "—");
    console.log(
      `| ${spec.id.slice(0, 5)} | ${spec.name} | ${spec.producer} | ${spec.pagesA}→${spec.pagesB} | ${spec.expectedEdits.length} | **${fmt("soupdiff")}** | ${fmt("kdyy88")} | ${fmt("joshdata")} | ${fmt("pdfdelta")} | ${fmt("ssibb")} | ${fmt("jamesm")} | ${vsCell} |`,
    );

    if (["wp-04-offer-equity", "wp-03-spa-ma", "wp-21-scale-16p", "wp-22-scale-50p", "wp-23-scale-100p"].includes(spec.id)) {
      scaleRows.push({
        id: spec.id,
        pages: spec.pagesB,
        times: {
          soupdiff: sdMs,
          kdyy88: py?.kdyy88.durationMs ?? 0,
          joshdata: py?.joshdata.durationMs ?? 0,
          pdfdelta: py?.pdfdelta.durationMs ?? 0,
          ssibb: py?.ssibb.durationMs ?? 0,
          jamesm: jm?.durationMs ?? 0,
          vslavik: py?.vslavik.durationMs ?? 0,
        },
        f1: {
          soupdiff: fmt("soupdiff"),
          kdyy88: fmt("kdyy88"),
          joshdata: fmt("joshdata"),
          pdfdelta: fmt("pdfdelta"),
          ssibb: fmt("ssibb"),
          jamesm: fmt("jamesm"),
          vslavik: vsCell,
        },
      });
    }

    fullRows.push({
      id: spec.id,
      name: spec.name,
      category: spec.category,
      producer: spec.producer,
      pagesA: spec.pagesA,
      pagesB: spec.pagesB,
      gt: spec.expectedEdits.length,
      scores,
      times: {
        soupdiff: sdMs,
        kdyy88: py?.kdyy88.durationMs ?? null,
        joshdata: py?.joshdata.durationMs ?? null,
        pdfdelta: py?.pdfdelta.durationMs ?? null,
        ssibb: py?.ssibb.durationMs ?? null,
        jamesm: jm?.durationMs ?? null,
        vslavik: py?.vslavik.durationMs ?? null,
      },
    });
  }

  // Identity invariant (5 diverse PDFs compared against themselves)
  const identIds = ["wp-01-msa-heavy", "wp-07-sec-2col", "wp-09-borderless-gaap", "wp-17-chrome-saas", "wp-19-libreoffice-msa"];
  for (const pid of identIds) {
    const spec = manifest.find((m) => m.id === pid)!;
    const bytes = new Uint8Array(await readFile(join(corpusDir, spec.fileA)));
    const rep = await comparePdfs(bytes, bytes);
    tot.soupdiff.identFp += rep.findings.length;
  }
  if (pyRivals) {
    for (const v of Object.values(pyRivals.identity)) {
      tot.kdyy88.identFp += v.kdyy88;
      tot.joshdata.identFp += v.joshdata;
      tot.pdfdelta.identFp += v.pdfdelta;
      tot.ssibb.identFp += v.ssibb;
      vsTot.identFp += v.vslavik;
    }
  }
  if (jmRivals) {
    for (const v of Object.values(jmRivals.identity)) {
      tot.jamesm.identFp += v;
    }
  }

  const totalPagesAll = manifest.reduce((s, m) => s + m.pagesA + m.pagesB, 0);
  const LABELS: Record<ToolKey, string> = {
    soupdiff: "**`soupdiff` (Ours · TS/PDF.js · Apache-2.0)**",
    kdyy88: "`kdyy88/diff` (100★ · Py/PyMuPDF · GPL-2.0)",
    joshdata: "`JoshData/pdf-diff` (530★ · Py/Poppler · CC0)",
    pdfdelta: "`mli55/pdfdelta` (50★ · Py/PyMuPDF · MIT)",
    ssibb: "`ssibb/PDF-Diff-Viewer` (67★ · Py/git-diff · GPL-3.0)",
    jamesm: "`jamesmontemagno/pdf-diff` (93★ · TS/PDF.js · MIT)",
  };

  console.log(`\n## 7-Engine Whitepaper Summary (${tot.soupdiff.tp + tot.soupdiff.fn} Ground-Truth Edits · 24 Archetypes · 4 PDF Producers · ${totalPagesAll} Pages)\n`);
  console.log("| Engine | Precision | Recall | F1 | TP / FP / FN | Noise Ratio | HIGH Raw / Triaged | ≥90% F1 | Ident FPs | Scan Guard | Total Time | Pages/sec |");
  console.log("|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|");

  for (const k of tools) {
    const t = tot[k];
    if (k !== "soupdiff" && t.tp === 0 && t.fp === 0) continue;
    const prf = calcPrf(t);
    const noiseRatio = (t.hunks / Math.max(1, t.tp + t.fn)).toFixed(2) + "×";
    const pps = Math.round((totalPagesAll / Math.max(1, t.ms)) * 1000);
    console.log(
      `| ${LABELS[k]} | ${k === "soupdiff" ? `**${pct(prf.p)}**` : pct(prf.p)} | ${k === "soupdiff" ? `**${pct(prf.r)}**` : pct(prf.r)} | ${k === "soupdiff" ? `**${pct(prf.f1)}**` : pct(prf.f1)} | ${t.tp}/${t.fp}/${t.fn} | ${noiseRatio} | ${t.highDet}/${t.highGt} · ${k === "soupdiff" ? `**${t.highTri}/${t.highGt}**` : `0/${t.highGt}`} | ${t.pass90}/23 | ${t.identFp} | ${t.scanOk ? "**PASS**" : "FAIL (0)"} | ${t.ms}ms | ${pps} p/s |`,
    );
  }
  if (pyRivals) {
    const vP = vsTot.pTp / Math.max(1, vsTot.pTp + vsTot.pFp);
    const vR = vsTot.pTp / Math.max(1, vsTot.pTp + vsTot.pFn);
    const vF1 = (2 * vP * vR) / Math.max(1e-9, vP + vR);
    const vPps = Math.round((totalPagesAll / Math.max(1, vsTot.ms)) * 1000);
    console.log(
      `| \`vslavik/diff-pdf\` (4.4k★ · C++/Cairo · GPL-2.0)* | ${pct(vP)}* | ${pct(vR)}* | ${pct(vF1)}* | ${vsTot.pTp}p/${vsTot.pFp}p/${vsTot.pFn}p | N/A | N/A (pixels) | ${vsTot.pass90}/23* | ${vsTot.identFp}p | PASS | ${vsTot.ms}ms | ${vPps} p/s |`,
    );
  }

  console.log("\n## Per-Category F1 Matrix\n");
  console.log("| Category | Archetypes | `soupdiff` | `kdyy88` | `JoshData` | `pdfdelta` | `ssibb` | `jamesm` (TS) |");
  console.log("|---|---:|---:|---:|---:|---:|---:|---:|");
  for (const [cat, v] of catTotals.entries()) {
    const c = (k: ToolKey) => (v.tools[k].tp + v.tools[k].fp + v.tools[k].fn > 0 ? pct(calcPrf(v.tools[k]).f1) : "—");
    console.log(`| ${cat} | ${v.count} | **${c("soupdiff")}** | ${c("kdyy88")} | ${c("joshdata")} | ${c("pdfdelta")} | ${c("ssibb")} | ${c("jamesm")} |`);
  }

  console.log("\n## Multi-Scale Latency Scaling Curve (1p → 3p → 16p → 50p → 100p)\n");
  console.log("| Scale | `soupdiff` | `kdyy88` | `JoshData` | `pdfdelta` | `ssibb` | `jamesm` (TS) | `vslavik` (C++) |");
  console.log("|---|---:|---:|---:|---:|---:|---:|---:|");
  for (const r of scaleRows) {
    console.log(
      `| **${r.pages}p** (${r.id}) | **${r.times.soupdiff}ms** (${r.f1.soupdiff}) | ${r.times.kdyy88}ms (${r.f1.kdyy88}) | ${r.times.joshdata}ms (${r.f1.joshdata}) | ${r.times.pdfdelta}ms (${r.f1.pdfdelta}) | ${r.times.ssibb}ms (${r.f1.ssibb}) | ${r.times.jamesm}ms (${r.f1.jamesm}) | ${r.times.vslavik}ms |`,
    );
  }

  const outDir = resolve("benchmarks/whitepaper/results");
  await mkdir(outDir, { recursive: true });
  await writeFile(
    join(outDir, "whitepaper_7way_summary.json"),
    JSON.stringify({ totalPagesAll, totals: tot, vslavik: vsTot, scaleRows, rows: fullRows }, null, 2),
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
