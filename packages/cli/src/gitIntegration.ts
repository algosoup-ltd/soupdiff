import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import {
  detectDocumentFormat,
  extractDocxLogicalDocument,
  extractPptxDeck,
  PdfJsExtractor,
  sha256Hex,
} from "@algosoup/soupdiff";

export const GIT_CONFIG_SNIPPET = `# 1. Install the CLI globally so Git can invoke a persistent binary:
npm install -g @algosoup/soupdiff-cli

# 2. Add to .gitattributes in your repository:
*.pdf  diff=soupdiff
*.pptx diff=soupdiff
*.docx diff=soupdiff

# 3. Configure Git once (repo-local or --global):
git config diff.soupdiff.textconv "soupdiff textconv"
git config diff.soupdiff.cachetextconv true

# Optional: full semantic redline difftool (git difftool -t soupdiff HEAD~1 contract.pdf):
git config difftool.soupdiff.cmd 'soupdiff "$LOCAL" "$REMOTE"'
`;

function resolvePersistentCliCommand(): string {
  // Astra #16: Verify a persistent executable exists before persisting git config
  // (never leave a broken bare `soupdiff` driver when invoked ephemerally via npx).
  try {
    const resolved = execFileSync(
      process.platform === "win32" ? "where" : "which",
      ["soupdiff"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    )
      .split(/\r?\n/)[0]
      ?.trim();
    if (resolved && !resolved.includes("_npx")) {
      return "soupdiff";
    }
  } catch {
    // Not on PATH — fall through to explicit check below.
  }
  const scriptPath = process.argv[1];
  if (scriptPath && !scriptPath.includes("_npx") && !scriptPath.includes("npm-cache")) {
    const escapedNode = process.execPath.replace(/"/g, '\\"');
    const escapedBin = scriptPath.replace(/"/g, '\\"');
    return `"${escapedNode}" "${escapedBin}"`;
  }
  throw new Error(
    "Cannot apply Git diff driver from an ephemeral npx cache without a persistent `soupdiff` binary on PATH. Install globally first (`npm install -g @algosoup/soupdiff-cli`) and re-run `soupdiff git-config --apply`.",
  );
}

/**
 * Configures the current Git repository's `diff.soupdiff.textconv` and `difftool.soupdiff.cmd`
 * after verifying that a persistent executable is available for future Git invocations.
 */
export function applyLocalGitConfig(): string {
  const cmd = resolvePersistentCliCommand();
  execFileSync("git", ["config", "diff.soupdiff.textconv", `${cmd} textconv`], {
    stdio: "inherit",
  });
  execFileSync("git", ["config", "diff.soupdiff.cachetextconv", "true"], {
    stdio: "inherit",
  });
  execFileSync("git", ["config", "difftool.soupdiff.cmd", `${cmd} "$LOCAL" "$REMOTE"`], {
    stdio: "inherit",
  });
  return cmd;
}

/**
 * Deterministic `git diff` textconv converter for `.pdf`, `.pptx`, and `.docx`.
 * Produces clean, line-stable canonical text AND includes media/drawing/scan content digests
 * (Astra #3) so replacing an image, diagram, or scanned PDF page never looks clean in `git diff`.
 */
export async function renderGitTextconv(filePath: string): Promise<string> {
  const bytes = new Uint8Array(await readFile(filePath));
  const fileDigest = sha256Hex(bytes).slice(0, 16);
  const fmt = detectDocumentFormat(bytes);

  if (fmt === "pptx") {
    const deck = extractPptxDeck(bytes);
    const out: string[] = [];
    for (const s of deck.slides) {
      out.push(`=== Slide ${s.slideNumber}: ${s.title || "(untitled)"} ===`);
      for (const sh of s.shapes) {
        for (const l of sh.lines) {
          out.push(`${"  ".repeat(l.level)}${l.text}`);
        }
      }
      for (const tbl of s.tables) {
        out.push("[Table]");
        if (tbl.headers.length > 0) {
          out.push(`| ${tbl.headers.join(" | ")} |`);
        }
        for (const row of tbl.rows) {
          out.push(`| ${row.cells.map((c) => c.text).join(" | ")} |`);
        }
      }
      for (const ch of s.charts) {
        out.push(`[Chart: ${ch.title || ch.id}]`);
        if (ch.table.headers.length > 0) {
          out.push(`  | ${ch.table.headers.join(" | ")} |`);
        }
        for (const row of ch.table.rows) {
          out.push(`  | ${row.cells.map((c) => c.text).join(" | ")} |`);
        }
      }
      for (const m of s.media) {
        out.push(`[Media: ${m.path} sha256=${m.sha256.slice(0, 16)} bytes=${m.byteLength}]`);
      }
      if (s.nonTextDrawings.length > 0) {
        out.push(`[Drawings: ${s.nonTextDrawings.join(",")}]`);
      }
      if (s.notes) {
        out.push(`[Speaker Notes] ${s.notes}`);
      }
      out.push("");
    }
    return `${out.join("\n").trimEnd()}\n`;
  }

  if (fmt === "docx") {
    const doc = extractDocxLogicalDocument(bytes);
    const out: string[] = [];
    for (const blk of doc.blocks) {
      if (blk.kind === "paragraph") {
        out.push(blk.text);
      } else {
        if (blk.headers.length > 0) {
          out.push(`| ${blk.headers.join(" | ")} |`);
        }
        for (const row of blk.rows) {
          out.push(`| ${row.cells.map((c) => c.text).join(" | ")} |`);
        }
      }
      out.push("");
    }
    return `${out.join("\n").trimEnd()}\n`;
  }

  // Default: PDF text layer + visual image digests & explicit scan-page digest markers
  const extractor = new PdfJsExtractor();
  const geom = await extractor.extract(bytes);
  const out: string[] = [];
  for (const page of geom.pages) {
    out.push(`--- Page ${page.pageIndex + 1} ---`);
    const totalChars = page.runs.reduce((s, r) => s + r.text.trim().length, 0);
    if (totalChars < 20 && (page.images.length > 0 || page.imageRects.length > 0)) {
      const imgDigest = sha256Hex(
        JSON.stringify(page.images.map((im) => [im.pixelWidth, im.pixelHeight, im.lumaGrid])),
      ).slice(0, 16);
      out.push(`[UNREPRESENTED_SCAN_PAGE fileSha256=${fileDigest} visualDigest=${imgDigest}]`);
    }
    const sorted = [...page.runs].sort(
      (a, b) => Math.round(a.rect.y0 / 4) - Math.round(b.rect.y0 / 4) || a.rect.x0 - b.rect.x0,
    );
    let currentLineY: number | null = null;
    let currentLine: string[] = [];
    for (const run of sorted) {
      const yBucket = Math.round(run.rect.y0 / 5);
      if (currentLineY !== null && Math.abs(yBucket - currentLineY) > 1) {
        out.push(currentLine.join(" ").replace(/\s+/g, " ").trim());
        currentLine = [];
      }
      currentLineY = yBucket;
      currentLine.push(run.text);
    }
    if (currentLine.length > 0) {
      out.push(currentLine.join(" ").replace(/\s+/g, " ").trim());
    }
    if (page.images.length > 0 && totalChars >= 20) {
      const imgDigest = sha256Hex(
        JSON.stringify(page.images.map((im) => [Math.round(im.rect.x0), Math.round(im.rect.y0), im.lumaGrid])),
      ).slice(0, 16);
      out.push(`[Embedded Visuals: count=${page.images.length} digest=${imgDigest}]`);
    }
    out.push("");
  }
  return `${out.join("\n").trimEnd()}\n`;
}
