import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { WhitepaperArchetypeSpec } from "./pdfHelpers.js";

// Dynamically import jamesmontemagno/pdf-diff's CLI extractor & diff engine from SOUPDIFF_JM_DIR.
const JM_ROOT = process.env.SOUPDIFF_JM_DIR;
if (!JM_ROOT) {
  console.error("Set SOUPDIFF_JM_DIR to a local clone of https://github.com/jamesmontemagno/pdf-diff");
  process.exit(2);
}

interface DiffPart {
  value: string;
  added?: boolean;
  removed?: boolean;
}

interface RivalHunk {
  kind: string;
  left: string;
  right: string;
  ctx_left: string;
  ctx_right: string;
  pages_left: number[];
  pages_right: number[];
}

function partsToHunks(parts: DiffPart[], pageNum: number): RivalHunk[] {
  const hunks: RivalHunk[] = [];
  for (let i = 0; i < parts.length; i++) {
    const cur = parts[i]!;
    if (!cur.added && !cur.removed) continue;
    const prevEq = i > 0 && !parts[i - 1]!.added && !parts[i - 1]!.removed ? parts[i - 1]!.value.trim().split(/\s+/).slice(-3).join(" ") : "";
    let left = "";
    let right = "";
    if (cur.removed) {
      left = cur.value.trim();
      const next = parts[i + 1];
      if (next && next.added) {
        right = next.value.trim();
        i++;
      }
    } else if (cur.added) {
      right = cur.value.trim();
    }
    const nextEq = i + 1 < parts.length && !parts[i + 1]!.added && !parts[i + 1]!.removed ? parts[i + 1]!.value.trim().split(/\s+/).slice(0, 3).join(" ") : "";
    if (!left && !right) continue;
    const kind = left && right ? "replace" : left ? "delete" : "insert";
    hunks.push({
      kind,
      left,
      right,
      ctx_left: `${prevEq} ${left} ${nextEq}`.trim(),
      ctx_right: `${prevEq} ${right} ${nextEq}`.trim(),
      pages_left: left ? [pageNum] : [],
      pages_right: right ? [pageNum] : [],
    });
  }
  return hunks;
}

async function main(): Promise<void> {
  const { extractTextFromPDFFile } = (await import(`${JM_ROOT}/src/cli/pdfUtils.ts`)) as {
    extractTextFromPDFFile: (p: string) => Promise<{ pages: Array<{ pageNumber: number; text: string }>; totalPages: number }>;
  };
  const { computeTextDiff } = (await import(`${JM_ROOT}/src/cli/diffUtils.ts`)) as {
    computeTextDiff: (a: string, b: string) => DiffPart[];
  };

  const corpusDir = resolve("benchmarks/whitepaper/corpus");
  const manifest = JSON.parse(await readFile(join(corpusDir, "manifest.json"), "utf8")) as WhitepaperArchetypeSpec[];

  // Warm up once
  await extractTextFromPDFFile(join(corpusDir, manifest[0]!.fileA));

  const runPair = async (pathA: string, pathB: string) => {
    const t0 = performance.now();
    const [docA, docB] = await Promise.all([extractTextFromPDFFile(pathA), extractTextFromPDFFile(pathB)]);
    const maxPages = Math.max(docA.totalPages, docB.totalPages);
    const hunks: RivalHunk[] = [];
    for (let p = 1; p <= maxPages; p++) {
      const txtA = docA.pages[p - 1]?.text ?? "";
      const txtB = docB.pages[p - 1]?.text ?? "";
      const parts = computeTextDiff(txtA, txtB);
      hunks.push(...partsToHunks(parts, p));
    }
    return { ok: true, durationMs: Math.round(performance.now() - t0), hunks };
  };

  const pairs: Record<string, { ok: boolean; durationMs: number; hunks: RivalHunk[] }> = {};
  for (const spec of manifest) {
    pairs[spec.id] = await runPair(join(corpusDir, spec.fileA), join(corpusDir, spec.fileB));
  }

  const identityIds = [
    "wp-01-msa-heavy",
    "wp-07-sec-2col",
    "wp-09-borderless-gaap",
    "wp-17-chrome-saas",
    "wp-19-libreoffice-msa",
  ];
  const identity: Record<string, number> = {};
  for (const pid of identityIds) {
    const spec = manifest.find((m) => m.id === pid)!;
    const r = await runPair(join(corpusDir, spec.fileA), join(corpusDir, spec.fileA));
    identity[pid] = r.hunks.length;
  }

  const outDir = resolve("benchmarks/whitepaper/results");
  await mkdir(outDir, { recursive: true });
  const outPath = join(outDir, "jamesmontemagno_whitepaper.json");
  await writeFile(outPath, JSON.stringify({ pairs, identity }, null, 2));
  console.log(`Saved jamesmontemagno/pdf-diff (TS/PDF.js) results across ${manifest.length} pairs -> ${outPath}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
