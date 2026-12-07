import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { comparePdfs, PdfJsExtractor } from "../packages/core/dist/index.js";

/**
 * Reproducible empirical benchmark (I4): compares `soupdiff` against a naive line-order
 * text differ (simulating `pdftotext + diff` without reflow stitching, margin suppression,
 * two-column XY-cut, or row-keyed table matching) across all bundled real-PDF archetypes.
 */
async function naiveLineDiffCount(pdfA: Uint8Array, pdfB: Uint8Array): Promise<number> {
  const ext = new PdfJsExtractor();
  const [gA, gB] = await Promise.all([ext.extract(pdfA), ext.extract(pdfB)]);

  const toNaiveLines = (doc: typeof gA): string[] => {
    const out: string[] = [];
    for (const p of doc.pages) {
      const sorted = [...p.runs].sort((a, b) => Math.round(a.rect.y0 / 4) - Math.round(b.rect.y0 / 4) || a.rect.x0 - b.rect.x0);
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

  const linesA = toNaiveLines(gA);
  const linesB = toNaiveLines(gB);
  const setA = new Map<string, number>();
  for (const l of linesA) setA.set(l, (setA.get(l) ?? 0) + 1);
  let diffLines = 0;
  for (const l of linesB) {
    const c = setA.get(l) ?? 0;
    if (c > 0) setA.set(l, c - 1);
    else diffLines++;
  }
  for (const rem of setA.values()) diffLines += rem;
  return diffLines;
}

async function main(): Promise<void> {
  const samplesDir = resolve("apps/labs-demo/public/samples");
  const manifest = JSON.parse(await readFile(resolve(samplesDir, "manifest.json"), "utf8")) as Array<{
    id: string;
    genre: string;
    fileNameA: string;
    fileNameB: string;
  }>;

  console.log("| Archetype | Pages | Naive Line Diff Hunks | soupdiff Findings | High Risk | Margins Ignored | Noise Reduction | Runtime |");
  console.log("|---|---:|---:|---:|---:|---:|---:|---:|");

  for (const item of manifest) {
    const pdfA = new Uint8Array(await readFile(resolve(samplesDir, item.fileNameA)));
    const pdfB = new Uint8Array(await readFile(resolve(samplesDir, item.fileNameB)));
    const report = await comparePdfs(pdfA, pdfB);

    if (report.status === "UNREADABLE") {
      console.log(
        `| ${item.id} (${item.genre}) | ${report.summary.pagesA}→${report.summary.pagesB} | 0 (false clean!) | **UNREADABLE (V2)** | — | — | Guarded | ${report.engine.durationMs}ms |`,
      );
      continue;
    }

    const naiveDiffs = await naiveLineDiffCount(pdfA, pdfB);
    const ratio = naiveDiffs > 0 && report.findings.length > 0
      ? `${(naiveDiffs / report.findings.length).toFixed(1)}× fewer`
      : "—";

    console.log(
      `| ${item.id} (${item.genre}) | ${report.summary.pagesA}→${report.summary.pagesB} | ${naiveDiffs} | **${report.findings.length}** | ${report.summary.highRiskChanges} | ${report.summary.ignoredPaginationNoiseItems} | ${ratio} | ${report.engine.durationMs}ms |`,
    );
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
