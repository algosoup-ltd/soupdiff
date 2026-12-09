import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import {
  detectDocumentFormat,
  extractDocxLogicalDocument,
  extractPptxDeck,
  PdfJsExtractor,
} from "@algosoup/soupdiff";

export const GIT_CONFIG_SNIPPET = `# 1. Add to .gitattributes in your repository:
*.pdf  diff=soupdiff
*.pptx diff=soupdiff
*.docx diff=soupdiff

# 2. Configure Git once (repo-local or --global):
git config diff.soupdiff.textconv "soupdiff textconv"
git config diff.soupdiff.cachetextconv true

# Optional: full semantic redline difftool (git difftool -t soupdiff HEAD~1 contract.pdf):
git config difftool.soupdiff.cmd 'soupdiff "$LOCAL" "$REMOTE"'
`;

/**
 * Configures the current Git repository's `diff.soupdiff.textconv` and `difftool.soupdiff.cmd`
 * without touching global user config unless explicitly requested.
 */
export function applyLocalGitConfig(): void {
  execFileSync("git", ["config", "diff.soupdiff.textconv", "soupdiff textconv"], {
    stdio: "inherit",
  });
  execFileSync("git", ["config", "diff.soupdiff.cachetextconv", "true"], {
    stdio: "inherit",
  });
  execFileSync("git", ["config", "difftool.soupdiff.cmd", 'soupdiff "$LOCAL" "$REMOTE"'], {
    stdio: "inherit",
  });
}

/**
 * Deterministic `git diff` textconv converter for `.pdf`, `.pptx`, and `.docx`.
 * Produces clean, line-stable canonical text so `git diff HEAD~1 deck.pptx` and
 * `git diff HEAD~1 contract.pdf` show readable structural diffs in any terminal or IDE.
 */
export async function renderGitTextconv(filePath: string): Promise<string> {
  const bytes = new Uint8Array(await readFile(filePath));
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

  // Default: PDF text layer via PdfJsExtractor
  const extractor = new PdfJsExtractor();
  const geom = await extractor.extract(bytes);
  const out: string[] = [];
  for (const page of geom.pages) {
    out.push(`--- Page ${page.pageIndex + 1} ---`);
    // Group runs into reading-order lines by Y coordinate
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
    out.push("");
  }
  return `${out.join("\n").trimEnd()}\n`;
}
