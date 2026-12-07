import { copyFileSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const appRoot = resolve(here, "..");
const outDir = join(appRoot, "public", "ocr");
mkdirSync(outDir, { recursive: true });

const viewerRequire = createRequire(resolve(appRoot, "../../packages/viewer/package.json"));
const demoRequire = createRequire(resolve(appRoot, "package.json"));

const tesseractPkgDir = dirname(viewerRequire.resolve("tesseract.js/package.json"));
const tesseractCoreDir = dirname(
  createRequire(join(tesseractPkgDir, "package.json")).resolve("tesseract.js-core/package.json"),
);
const engDataDir = dirname(demoRequire.resolve("@tesseract.js-data/eng/package.json"));

// 1. Copy Tesseract Web Worker
const workerSrc = join(tesseractPkgDir, "dist", "worker.min.js");
if (!existsSync(workerSrc)) {
  throw new Error(`Missing tesseract.js worker at ${workerSrc}`);
}
copyFileSync(workerSrc, join(outDir, "worker.min.js"));

// 2. Copy Tesseract WASM core variants (so browser picks SIMD/LSTM automatically with 0 CDN calls)
let coreCount = 0;
for (const entry of readdirSync(tesseractCoreDir)) {
  if (/^tesseract-core.*\.(js|wasm)$/.test(entry)) {
    copyFileSync(join(tesseractCoreDir, entry), join(outDir, entry));
    coreCount++;
  }
}

// 3. Copy English traineddata (best_int compact ~2.9 MB gzipped)
const langSrc = join(engDataDir, "4.0.0_best_int", "eng.traineddata.gz");
if (!existsSync(langSrc)) {
  throw new Error(`Missing eng.traineddata.gz at ${langSrc}`);
}
copyFileSync(langSrc, join(outDir, "eng.traineddata.gz"));

console.log(`Staged local offline OCR assets into ${outDir} (worker + ${coreCount} core files + eng.traineddata.gz).`);
