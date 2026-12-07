# soupdiff

**Zero-upload, reflow-aware PDF & contract redline engine** built by [Algosoup](https://www.algosoup.ai) under **Apache-2.0**.

Pixel-based PDF differs (`diff-pdf`) paint 40 downstream pages solid red when two lines inserted on Page 1 shift text downward by 20px. Flat text extractors (`pdftotext` + `git diff`) scramble two-column filings, break pricing tables, and throw away the original visual layout. `soupdiff` reconstructs continuous logical reading order, 2D tables, and moved clauses while keeping exact character-to-PDF coordinate back-pointers — running 100% locally in **Node.js, CLI, MCP, and browser WebAssembly/JS (`0 bytes uploaded`)**.

## Architecture & Data Flow

```mermaid
flowchart LR
    PDF["v1.pdf + v2.pdf (Local Bytes)"] --> EX["1. PdfExtractor (pdfjs-dist / PDFium seam)"]
    EX --> G[("PageGeometry")]
    G --> RG["ReadabilityGuard (V2)"]
    G --> MB["2. MarginBandFilter (R2) + Joint ColumnSegmenter (R3)"]
    MB --> ST["3. TableDetector (T1) + ParagraphStitcher (R1/R3)"]
    ST --> LD[("LogicalDocument")]
    LD --> AL["4. BlockAligner (R4) + TableDiffer (T1) + TokenDiffer"]
    AL --> ES["5. SemanticEscalator (T3)"]
    ES --> OUT[("PdfRedlineReport JSON")]
```

## Monorepo Layout

```text
soupdiff/
├─ packages/core/       @algosoup/soupdiff        Pure TS reflow, table, clause & semantic diff engine
├─ packages/cli/        @algosoup/soupdiff-cli    Terminal CLI (`soupdiff`) + stdio MCP server (`--mcp`)
├─ packages/viewer/     @algosoup/soupdiff-viewer Embeddable React dual-pane redline workbench
└─ apps/labs-demo/      Self-contained labs.algosoup.ai/soupdiff preview with 5 diverse real PDF pairs
```

## Quickstart (CLI · MCP · Library · Demo UI)

```bash
pnpm install
just verify         # regenerates 5 PDF demo pairs, builds, typechecks, runs all 17 tests
just bench          # runs empirical comparison vs naive line diffing across all archetypes
just dev            # launches local preview at http://127.0.0.1:4173
```

### CLI

```bash
node packages/cli/dist/bin.js v1.pdf v2.pdf
node packages/cli/dist/bin.js v1.pdf v2.pdf --json --fail-on-high
node packages/cli/dist/bin.js v1.pdf v2.pdf --out redline.pdf          # annotated PDF + cover sheet
```

Exit codes: `0` = no substantive diffs (or below `--fail-on-high`), `1` = diffs found, `2` = unreadable/encrypted/scanned input.

### MCP Server (`compare_pdfs`)

```json
{
  "mcpServers": {
    "soupdiff": {
      "command": "npx",
      "args": ["-y", "@algosoup/soupdiff-cli", "--mcp"]
    }
  }
}
```

### Library (`@algosoup/soupdiff`)

```ts
import { readFile } from "node:fs/promises";
import { comparePdfs } from "@algosoup/soupdiff";

const report = await comparePdfs(
  new Uint8Array(await readFile("MSA_v4.pdf")),
  new Uint8Array(await readFile("MSA_v5.pdf")),
);
```

## Ubiquitous Glossary

- **PageGeometry:** Checkpoint 1 — top-left-origin PDF points (`TextRun`, `VectorSegment`, `imageRects`) emitted by any `PdfExtractor`.
- **LogicalDocument:** Checkpoint 2 — margin-filtered, column-ordered, stitched `ParagraphBlock` and `TableBlock` graph carrying exact character-to-PDF-rect `TextSpanRef` maps.
- **PdfRedlineReport:** Final deterministic output shared verbatim across library, CLI, MCP, and browser viewer.

## Behaviour Contract (`v0.2`)

- **`R1` Reflow immunity:** Inserting a Page-1 clause shifting downstream pages produces zero false-positive diffs on shifted pages.
- **`R2` Margin suppression:** Repeating headers, footers (`Page X of Y`), and revision bands are suppressed on multi-page PDFs while 1-page documents never lose top/bottom body text.
- **`R3` Two-column & hyphenation:** Joint-anchored XY-cut reads columns in true order and stitches hyphenated line breaks (`indemni-\nfication`) without spurious edits.
- **`R4` Moved clauses & renumbering cascades:** Bipartite similarity detects moved clauses (`Clause 6.2 → 7.1`) and collapses consecutive clause-renumbering shifts (`2.2–2.8 → 2.3–2.9`) into a single `LOW` group while still surfacing any inner text/numeric edits.
- **`T1 / T2` Bordered, borderless & split multi-page tables:** Detects both vector-bordered and whitespace-aligned borderless tables, stitches multi-page tables across page breaks (suppressing repeated headers), and aligns rows by semantic key + column header.
- **`T3` Semantic escalation:** Numeric, currency, percentage, date, unit, and modal/negation flips (`shall → shall not`, `must → should`) always escalate to `HIGH`.
- **`V2` Honest failure:** Image-only scanned PDFs (`SCANNED_LOW_TEXT_LAYER`), encrypted PDFs (`ENCRYPTED_UNREADABLE`), and corrupt bytes (`CORRUPT_PDF`) fail loudly instead of reporting `"0 changes"`.
- **`I1 / I3 / I4` Zero-egress, Redline PDF export & parity:** Browser mode sends `0 bytes` externally; library, CLI (`--out`), MCP (`outputPdfPath`), and browser viewer emit identical `PdfRedlineReport` findings and annotated Redline PDFs with native `/Annot` comments.

## Decisions & Scope Laws

- **Extractor seam (`PdfExtractor`):** `pdfjs-dist` ships as default for zero-native-build Node + Browser parity; PDFium WASM stays a 1-file adapter swap if future CID-font torture tests need it.
- **Joint-anchored column detection (Candidate C):** Vertical column gutters are estimated jointly across `v1` and `v2` so borderline spacing shifts never cause asymmetric layout drift.
- **Deferred to Batch 2B (`v1.0`):** Local non-text image/seal SSIM (`V1`), 100+ page canvas virtualisation (`I2`), and optional Docker REST API (`packages/server`).

## License

Apache-2.0 — Copyright 2026 Algosoup Ltd.
