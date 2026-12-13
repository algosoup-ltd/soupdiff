#!/usr/bin/env node
/**
 * Out-of-monorepo `pnpm pack` tarball installation smoke test (#6):
 * Packs @algosoup/soupdiff, @algosoup/soupdiff-cli, and @algosoup/soupdiff-viewer,
 * installs them into a clean temporary directory completely outside this workspace,
 * verifies README/LICENSE presence, imports core & viewer ESM modules + tokens.css,
 * and exercises the packed CLI binary (--version, diff --json, and --mcp stdio handshake).
 */
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = resolve(fileURLToPath(new URL("..", import.meta.url)));
const tmp = mkdtempSync(join(tmpdir(), "soupdiff-pack-smoke-"));

function runMcpListTools(binPath, cwd) {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(binPath, ["--mcp", "--allow-dir", cwd], {
      cwd,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      rejectPromise(new Error(`Packed MCP server timed out. stderr=${stderr}`));
    }, 10_000);

    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.stdout.on("data", (chunk) => {
      stdout += String(chunk);
      const lines = stdout.split("\n").filter((l) => l.trim().length > 0);
      for (const line of lines) {
        try {
          const msg = JSON.parse(line);
          if (msg.id === 2 && msg.result?.tools) {
            clearTimeout(timer);
            child.kill("SIGTERM");
            resolvePromise(msg.result.tools.map((t) => t.name));
            return;
          }
        } catch {
          // wait for full JSON line
        }
      }
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      rejectPromise(err);
    });

    const initReq = JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: { name: "pack-smoke", version: "1.0.0" },
      },
    });
    const listReq = JSON.stringify({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/list",
      params: {},
    });
    child.stdin.write(`${initReq}\n${listReq}\n`);
  });
}

try {
  const packDir = join(tmp, "tarballs");
  const consumerDir = join(tmp, "consumer");
  execFileSync("mkdir", ["-p", packDir, consumerDir]);

  for (const pkgDir of ["packages/core", "packages/cli", "packages/viewer"]) {
    execFileSync("pnpm", ["pack", "--pack-destination", packDir], {
      cwd: join(rootDir, pkgDir),
      stdio: "pipe",
    });
  }

  const tarballs = readdirSync(packDir).filter((f) => f.endsWith(".tgz"));
  const coreTgz = tarballs.find((f) => /^algosoup-soupdiff-\d/.test(f));
  const cliTgz = tarballs.find((f) => f.startsWith("algosoup-soupdiff-cli-"));
  const viewerTgz = tarballs.find((f) => f.startsWith("algosoup-soupdiff-viewer-"));
  if (!coreTgz || !cliTgz || !viewerTgz) {
    throw new Error(`Expected core, cli, and viewer tarballs, found: ${tarballs.join(", ")}`);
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
          "@algosoup/soupdiff-viewer": `file:${join(packDir, viewerTgz)}`,
          react: "^19.1.0",
          "react-dom": "^19.1.0",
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

  execFileSync("pnpm", ["install", "--no-frozen-lockfile", "--prefer-offline", "--ignore-scripts"], {
    cwd: consumerDir,
    stdio: "pipe",
  });

  // Verify README.md & LICENSE shipped in every packed tarball
  for (const pkgName of ["@algosoup/soupdiff", "@algosoup/soupdiff-cli", "@algosoup/soupdiff-viewer"]) {
    const pkgRoot = join(consumerDir, "node_modules", pkgName);
    for (const reqFile of ["README.md", "LICENSE"]) {
      if (!existsSync(join(pkgRoot, reqFile))) {
        throw new Error(`Packed ${pkgName} is missing ${reqFile}`);
      }
    }
  }
  if (!existsSync(join(consumerDir, "node_modules/@algosoup/soupdiff-viewer/src/tokens.css"))) {
    throw new Error("Packed @algosoup/soupdiff-viewer is missing src/tokens.css");
  }

  const msaA = join(rootDir, "apps/labs-demo/public/samples/msa-contract-v1.pdf");
  const msaB = join(rootDir, "apps/labs-demo/public/samples/msa-contract-v2.pdf");

  const smokeScript = join(consumerDir, "run.mjs");
  writeFileSync(
    smokeScript,
    `import { readFileSync } from "node:fs";
import { compareDocuments, detectDocumentFormat, SOUPDIFF_VERSION } from "@algosoup/soupdiff";
import { SoupDiffWorkbench } from "@algosoup/soupdiff-viewer";

if (typeof SoupDiffWorkbench !== "function") throw new Error("viewer export missing");
const a = new Uint8Array(readFileSync(${JSON.stringify(msaA)}));
const b = new Uint8Array(readFileSync(${JSON.stringify(msaB)}));
if (detectDocumentFormat(a) !== "pdf") throw new Error("format detection failed");
const report = await compareDocuments(a, b);
if (report.schemaVersion !== "1.0" || report.status !== "OK" || report.findings.length === 0) {
  throw new Error("unexpected report: " + JSON.stringify(report.summary));
}
console.log("PACK_SMOKE_LIB_AND_VIEWER_OK", SOUPDIFF_VERSION, report.findings.length, report.summary.highRiskChanges);
`,
  );

  const libOut = execFileSync(process.execPath, [smokeScript], {
    cwd: consumerDir,
    encoding: "utf8",
  }).trim();
  console.log(libOut);

  const expectedCliVersion = JSON.parse(
    readFileSync(join(consumerDir, "node_modules/@algosoup/soupdiff-cli/package.json"), "utf8"),
  ).version;
  const binPath = join(consumerDir, "node_modules/.bin/soupdiff");
  const verOut = execFileSync(binPath, ["--version"], { cwd: consumerDir, encoding: "utf8" }).trim();
  if (verOut !== expectedCliVersion) {
    throw new Error(`Expected --version ${expectedCliVersion}, got ${JSON.stringify(verOut)}`);
  }

  // Execute packed CLI binary directly (expect exit 1 on changed PDF pair)
  let cliExit = 0;
  let cliStdout = "";
  try {
    cliStdout = execFileSync(binPath, [msaA, msaB, "--json"], {
      cwd: consumerDir,
      encoding: "utf8",
    });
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

  // Exercise packed MCP server stdio handshake
  const tools = await runMcpListTools(binPath, consumerDir);
  for (const expected of [
    "compare_pdfs",
    "get_findings",
    "export_redline_pdf",
    "export_departures_report",
    "dedup_pptx",
  ]) {
    if (!tools.includes(expected)) {
      throw new Error(`Packed MCP server missing tool ${expected}; got ${tools.join(", ")}`);
    }
  }
  console.log("PACK_SMOKE_MCP_OK", tools.length, tools.join(","));
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
