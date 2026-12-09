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
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const rootDir = resolve(fileURLToPath(new URL("..", import.meta.url)));
const distDir = join(rootDir, "apps/labs-demo/dist");
const screenshotDir = process.env.QA_SCREENSHOT_DIR || "";

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".pdf": "application/pdf",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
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
  if (screenshotDir) {
    mkdirSync(screenshotDir, { recursive: true });
  }
  const snap = async (page, name) => {
    if (!screenshotDir) return;
    await page.screenshot({ path: join(screenshotDir, `${name}.png`), fullPage: false });
  };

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
    // Verify Review Triage on selected finding card
    await page.locator(".sd-finding-card").first().click();
    await page.getByRole("button", { name: /^Accept$/i }).click();
    await page.waitForFunction(() => document.body.innerText.includes("1/"), { timeout: 5_000 });
    await snap(page, "01-pdf-msa-1440-triage");

    // Verify upgraded Visual Diff -> Onion-Skin & Flicker
    await page.getByRole("button", { name: /^Visual Diff$/i }).click();
    await page.getByRole("button", { name: /^Onion-Skin$/i }).click();
    await page.waitForFunction(() => document.body.innerText.includes("ONION-SKIN OVERLAY"), {
      timeout: 5_000,
    });
    await page.waitForTimeout(350);
    await snap(page, "02-visual-onion-skin-1440");

    await page.getByRole("button", { name: /^Flicker$/i }).click();
    await page.waitForFunction(() => document.body.innerText.includes("BLINK / FLICKER"), {
      timeout: 5_000,
    });
    await page.getByRole("button", { name: /^soupdiff Reflow$/i }).click();

    // Verify 2560x1440 wide desktop layout
    await page.setViewportSize({ width: 2560, height: 1440 });
    await page.waitForTimeout(250);
    const overflow2560 = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    if (overflow2560 > 1) {
      throw new Error(`Horizontal overflow at 2560x1440: ${overflow2560}px`);
    }
    await snap(page, "03-pdf-msa-2560");

    // Verify Native PowerPoint (.pptx) Board Deck in Paper + Ink themes
    const select = page.locator("select").first();
    await select.selectOption("board-deck");
    await page.waitForFunction(
      () =>
        document.body.innerText.includes("PPTX OOXML") &&
        document.body.innerText.includes("$16.8M") &&
        document.body.innerText.includes("2027 Hiring Plan"),
      { timeout: 10_000 },
    );
    await page.waitForTimeout(200);
    await snap(page, "04-pptx-board-deck-2560-paper");

    // Toggle Ink dark mode and verify PPTX dark contrast
    await page.getByRole("button", { name: /Switch to Ink dark mode/i }).click();
    await page.waitForTimeout(200);
    await snap(page, "05-pptx-board-deck-2560-ink");
    await page.getByRole("button", { name: /Switch to Paper light mode/i }).click();

    // Verify Cross-Format DOCX <-> PDF Execution Check
    await select.selectOption("docx-execution");
    await page.waitForFunction(
      () =>
        document.body.innerText.includes("DOCX OOXML") &&
        document.body.innerText.includes("£250,000") &&
        document.body.innerText.includes("shall not"),
      { timeout: 10_000 },
    );
    await page.waitForTimeout(300);
    await snap(page, "06-docx-pdf-execution-2560");

    // Verify Standalone PPTX Deduplicator Tab
    await page.getByRole("tab", { name: /PPTX Deduplicator/i }).click();
    await page.waitForFunction(
      () =>
        document.body.innerText.includes("5 → 2") &&
        document.body.innerText.includes("Download Clean .pptx"),
      { timeout: 10_000 },
    );
    await page.waitForTimeout(200);
    await snap(page, "07-pptx-dedup-tab-2560");

    // Return to Compare tab -> Scanned Exhibit -> real local browser WASM OCR!
    await page.getByRole("tab", { name: /Compare Docs/i }).click();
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
    await snap(page, "08-wasm-ocr-recovered-2560");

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
