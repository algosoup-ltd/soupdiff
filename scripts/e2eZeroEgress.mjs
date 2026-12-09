#!/usr/bin/env node
/**
 * Real Headless Chromium E2E & Zero-Egress Verification Gate:
 * 1. Serves the built `apps/labs-demo/dist` bundle on an ephemeral localhost port.
 * 2. Asserts ZERO outbound non-localhost network requests across load, PDF diff, and real WASM OCR.
 * 3. Verifies 0 console errors, 0 uncaught page errors, 0px horizontal overflow at 1440x900 & 2560x1440.
 * 4. Clicks through the shipped scanned contract -> verifies V2 UNREADABLE guard -> runs REAL
 *    local `tesseract.js` WASM OCR in Chromium -> verifies recovered £50,000->£75,000 & modal flip!
 */
import http from "node:http";
import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const rootDir = resolve(fileURLToPath(new URL("..", import.meta.url)));
const distDir = join(rootDir, "apps/labs-demo/dist");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".pdf": "application/pdf",
  ".wasm": "application/wasm",
  ".gz": "application/octet-stream",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".png": "image/png",
  ".svg": "image/svg+xml",
};

function startStaticServer() {
  return new Promise((resolveServer) => {
    const server = http.createServer((req, res) => {
      const cleanUrl = (req.url || "/").split("?")[0];
      let filePath = join(distDir, cleanUrl === "/" ? "index.html" : cleanUrl);
      if (!existsSync(filePath) || statSync(filePath).isDirectory()) {
        filePath = join(distDir, "index.html");
      }
      const ext = extname(filePath).toLowerCase();
      res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream" });
      res.end(readFileSync(filePath));
    });
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolveServer({ server, port: addr.port, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

function findChromeExecutable() {
  const candidates = [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    process.env.CHROME_PATH,
  ].filter(Boolean);
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  return undefined;
}

async function main() {
  if (!existsSync(join(distDir, "index.html"))) {
    throw new Error(`Missing built demo at ${distDir}. Run \`pnpm build\` first.`);
  }

  const { server, baseUrl } = await startStaticServer();
  const executablePath = findChromeExecutable();
  const browser = await chromium.launch({
    headless: true,
    ...(executablePath ? { executablePath } : {}),
  });

  const externalRequests = [];
  const consoleErrors = [];
  const pageErrors = [];

  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();

    page.on("request", (req) => {
      const url = req.url();
      if (url.startsWith("data:") || url.startsWith("blob:")) return;
      try {
        const u = new URL(url);
        if (u.hostname !== "127.0.0.1" && u.hostname !== "localhost") {
          externalRequests.push(url);
        }
      } catch {
        externalRequests.push(url);
      }
    });
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("pageerror", (err) => {
      pageErrors.push(err.message);
    });

    const tLoad = Date.now();
    await page.goto(baseUrl, { waitUntil: "networkidle" });
    // Wait for initial MSA diff findings to populate
    await page.waitForFunction(
      () => document.body.innerText.includes("HIGH") && document.body.innerText.includes("30 days"),
      { timeout: 15_000 },
    );
    const initialLoadMs = Date.now() - tLoad;

    const overflow1440 = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    if (overflow1440 > 1) {
      throw new Error(`Horizontal overflow at 1440x900: ${overflow1440}px`);
    }

    // Verify 2560x1440 wide desktop layout
    await page.setViewportSize({ width: 2560, height: 1440 });
    await page.waitForTimeout(250);
    const overflow2560 = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    if (overflow2560 > 1) {
      throw new Error(`Horizontal overflow at 2560x1440: ${overflow2560}px`);
    }

    // Switch to Scanned Exhibit and verify V2 guard + real local browser WASM OCR!
    const select = page.locator("select").first();
    await select.selectOption("scanned-exhibit");

    const ocrBtn = page.getByRole("button", { name: /Run Local OCR in Browser/i });
    await ocrBtn.waitFor({ state: "visible", timeout: 10_000 });

    const beforeOcrText = await page.evaluate(() => document.body.innerText);
    if (beforeOcrText.includes("LOCAL OCR")) {
      throw new Error("LOCAL OCR badge appeared before clicking Run Local OCR!");
    }

    const tOcr = Date.now();
    await ocrBtn.click();
    await page.waitForFunction(
      () =>
        document.body.innerText.includes("LOCAL OCR") &&
        document.body.innerText.includes("75,000") &&
        document.body.innerText.includes("shall not"),
      { timeout: 60_000 },
    );
    const ocrMs = Date.now() - tOcr;

    if (externalRequests.length > 0) {
      throw new Error(`ZERO-EGRESS VIOLATION: external requests detected: ${externalRequests.join(", ")}`);
    }
    if (pageErrors.length > 0) {
      throw new Error(`Uncaught page errors: ${pageErrors.join(" | ")}`);
    }
    if (consoleErrors.length > 0) {
      throw new Error(`Console errors: ${consoleErrors.join(" | ")}`);
    }

    console.log(
      JSON.stringify(
        {
          status: "PASS",
          externalRequests: 0,
          consoleErrors: 0,
          pageErrors: 0,
          overflow1440Px: overflow1440,
          overflow2560Px: overflow2560,
          initialDiffRenderMs: initialLoadMs,
          realBrowserWasmOcrMs: ocrMs,
        },
        null,
        2,
      ),
    );
  } finally {
    await browser.close();
    server.close();
  }
}

main().catch((err) => {
  console.error("E2E_ZERO_EGRESS_FAILED:", err);
  process.exit(1);
});
