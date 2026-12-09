import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildAllSamplePairs } from "./buildSamplePdfs.js";

const here = dirname(fileURLToPath(import.meta.url));
const outDir = resolve(here, "../../../../apps/labs-demo/public/samples");

async function main(): Promise<void> {
  await mkdir(outDir, { recursive: true });
  const pairs = await buildAllSamplePairs();
  const manifestPath = resolve(outDir, "manifest.json");
  const pdfIds = new Set(pairs.map((p) => p.spec.id));

  // Astra #17: Preserve non-PDF Office sample entries (.pptx / .docx) in manifest.json when regenerating PDF pairs.
  let existingOfficeEntries: Array<Record<string, unknown>> = [];
  try {
    const raw = JSON.parse(await readFile(manifestPath, "utf8")) as Array<Record<string, unknown>>;
    existingOfficeEntries = raw.filter(
      (entry) => typeof entry.id === "string" && !pdfIds.has(entry.id),
    );
  } catch {
    existingOfficeEntries = [];
  }

  const manifest: Array<Record<string, unknown>> = [];

  for (const pair of pairs) {
    await writeFile(resolve(outDir, pair.spec.fileNameA), pair.pdfA);
    await writeFile(resolve(outDir, pair.spec.fileNameB), pair.pdfB);
    manifest.push({
      ...pair.spec,
      bytesA: pair.pdfA.byteLength,
      bytesB: pair.pdfB.byteLength,
    });
  }

  const combined = [...manifest, ...existingOfficeEntries];
  await writeFile(
    manifestPath,
    `${JSON.stringify(combined, null, 2)}\n`,
    "utf8",
  );
  console.log(`Generated ${pairs.length} real binary PDF pairs (preserved ${existingOfficeEntries.length} Office entries) into ${outDir}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
