import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildAllSamplePairs } from "./buildSamplePdfs.js";

const here = dirname(fileURLToPath(import.meta.url));
const outDir = resolve(here, "../../../../apps/labs-demo/public/samples");

async function main(): Promise<void> {
  await mkdir(outDir, { recursive: true });
  const pairs = await buildAllSamplePairs();
  const manifest = [];

  for (const pair of pairs) {
    await writeFile(resolve(outDir, pair.spec.fileNameA), pair.pdfA);
    await writeFile(resolve(outDir, pair.spec.fileNameB), pair.pdfB);
    manifest.push({
      ...pair.spec,
      bytesA: pair.pdfA.byteLength,
      bytesB: pair.pdfB.byteLength,
    });
  }

  await writeFile(
    resolve(outDir, "manifest.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
    "utf8",
  );
  console.log(`Generated ${pairs.length} real binary PDF pairs into ${outDir}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
