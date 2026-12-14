# @algosoup/soupdiff-cli

Local CLI, Git diff driver, and stdio MCP server for [soupdiff](https://www.algosoup.ai/soupdiff) — zero-upload, reflow-aware document redlining for PDF, `.pptx`, `.docx`, and cross-format `.docx ↔ .pdf`.

## CLI Usage

```bash
# Compare two documents and write a Changed Pages Only Unicode Redline PDF
npx @algosoup/soupdiff-cli v1.pdf v2.pdf --out redline.pdf --changed-only

# Generate Markdown Departures Table + offline HTML CI report
npx @algosoup/soupdiff-cli v1.pdf v2.pdf --markdown departures.md --html report.html

# Cross-format Word draft vs signed PDF (zero LibreOffice)
npx @algosoup/soupdiff-cli negotiated.docx executed.pdf

# Selective local OCR for scanned PDFs (requires local pdftoppm/gs + tesseract)
npx @algosoup/soupdiff-cli scanned-v1.pdf scanned-v2.pdf --ocr auto

# Strip incremental build-up duplicate slides from a PowerPoint deck
npx @algosoup/soupdiff-cli dedup lecture-slides.pptx --out lecture-clean.pptx

# Wire into `git diff` and `git difftool`
npm install -g @algosoup/soupdiff-cli
soupdiff git-config --apply
```

Exit codes: `0` clean / below `--fail-on-high`, `1` diffs or policy violations, `2` unreadable / `PARTIAL` coverage / budget exceeded, `64` invalid usage.

## MCP Server (Claude · Cursor · Antigravity)

Exposes `compare_pdfs` (including `nonFullCoverage` per-page flags, `passwordA`/`passwordB`, `docxTrackedChangesMode`, and `collapseDuplicateSlides`), `get_findings` (cursor-paginated), `export_redline_pdf`, `export_departures_report`, and `dedup_pptx` over local stdio with symlink-safe `--allow-dir` path confinement:

```json
{
  "mcpServers": {
    "soupdiff": {
      "command": "npx",
      "args": ["-y", "@algosoup/soupdiff-cli", "--mcp", "--allow-dir", "/path/to/docs"]
    }
  }
}
```

## Links

- Live zero-upload playground & stack integration (Dynamics, SharePoint, ERP, internal platforms): https://www.algosoup.ai/soupdiff
- Source & benchmarks: https://github.com/algosoup-ltd/soupdiff
- License: Apache-2.0 (Copyright 2026 Algosoup Ltd)
