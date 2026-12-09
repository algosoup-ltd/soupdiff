#!/usr/bin/env node
/**
 * Out-of-monorepo `pnpm pack` tarball installation smoke test (#6):
 * Packs @algosoup/soupdiff and @algosoup/soupdiff-cli, installs them into a clean
 * temporary directory completely outside this workspace, imports the ESM library,
 * and executes the packed CLI binary against real PDF fixtures.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = resolve(fileURLToPath(new URL("..", import.meta.url)));
const tmp = mkdtempSync(join(tmpdir(), "soupdiff-pack-smoke-"));

try {
  const packDir = join(tmp, "tarballs");
  const consumerDir = join(tmp, "consumer");
  execFileSync("mkdir", ["-p", packDir, consumerDir]);

  execFileSync("pnpm", ["pack", "--pack-destination", packDir], {
    cwd: join(rootDir, "packages/core"),
    stdio: "pipe",
  });
  execFileSync("pnpm", ["pack", "--pack-destination", packDir], {
    cwd: join(rootDir, "packages/cli"),
    stdio: "pipe",
  });

  const tarballs = readdirSync(packDir).filter((f) => f.endsWith(".tgz"));
  const coreTgz = tarballs.find((f) => f.startsWith("algosoup-soupdiff-0") || f.startsWith("algosoup-soupdiff-1"));
  const cliTgz = tarballs.find((f) => f.startsWith("algosoup-soupdiff-cli-"));
  if (!coreTgz || !cliTgz) {
    throw new Error(`Expected core and cli tarballs, found: ${tarballs.join(", ")}`);
  }

  writeFileSync(
    join(consumerDir, "package.json"),
    JSON.stringify(
      {
        name: "soupdiff-external-consumer-smoke",
        type: "module",
        private: true,
        dependencies: {
          "@algosoup/soupdiff": `file:${join(packDir, coreTgz)}`,
          "@algosoup/soupdiff-cli": `file:${join(packDir, cliTgz)}`,
        },
      },
      null,
      2,
    ),
  );
  writeFileSync(
    join(consumerDir, "pnpm-workspace.yaml"),
    `overrides:\n  "@algosoup/soupdiff": "file:${join(packDir, coreTgz)}"\n`,
  );

  execFileSync("pnpm", ["install", "--no-frozen-lockfile", "--prefer-offline"], {
    cwd: consumerDir,
    stdio: "pipe",
  });

  const msaA = join(rootDir, "apps/labs-demo/public/samples/msa-contract-v1.pdf");
  const msaB = join(rootDir, "apps/labs-demo/public/samples/msa-contract-v2.pdf");

  const smokeScript = join(consumerDir, "run.mjs");
  writeFileSync(
    smokeScript,
    `import { readFileSync } from "node:fs";
import { compareDocuments, detectDocumentFormat } from "@algosoup/soupdiff";

const a = new Uint8Array(readFileSync(${JSON.stringify(msaA)}));
const b = new Uint8Array(readFileSync(${JSON.stringify(msaB)}));
if (detectDocumentFormat(a) !== "pdf") throw new Error("format detection failed");
const report = await compareDocuments(a, b);
if (report.schemaVersion !== "1.0" || report.status !== "OK" || report.findings.length === 0) {
  throw new Error("unexpected report: " + JSON.stringify(report.summary));
}
console.log("PACK_SMOKE_LIB_OK", report.schemaVersion, report.findings.length, report.summary.highRiskChanges);
`,
  );

  const libOut = execFileSync(process.execPath, [smokeScript], {
    cwd: consumerDir,
    encoding: "utf8",
  }).trim();
  console.log(libOut);

  // Execute packed CLI binary directly (expect exit 1 on changed PDF pair)
  let cliExit = 0;
  let cliStdout = "";
  try {
    cliStdout = execFileSync(
      join(consumerDir, "node_modules/.bin/soupdiff"),
      [msaA, msaB, "--json"],
      { cwd: consumerDir, encoding: "utf8" },
    );
  } catch (err) {
    const e = err;
    cliExit = Number(e.status ?? 2);
    cliStdout = String(e.stdout ?? "");
  }
  if (cliExit !== 1) {
    throw new Error(`Expected packed CLI exit 1 on changed MSA, got ${cliExit}`);
  }
  const parsed = JSON.parse(cliStdout);
  if (parsed.schemaVersion !== "1.0" || parsed.findings.length === 0) {
    throw new Error("Packed CLI returned invalid JSON report");
  }
  console.log("PACK_SMOKE_CLI_OK", parsed.schemaVersion, parsed.findings.length);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
