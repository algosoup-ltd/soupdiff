# soupdiff

**Zero-upload, reflow-aware PDF & contract redline engine** built by [Algosoup](https://www.algosoup.ai) under **Apache-2.0**.

Pixel-based PDF differs (`diff-pdf`) paint all downstream pages solid red when two lines inserted on Page 1 shift text downward. Flat text extractors (`pdftotext` + `git diff`) scramble multi-column filings, drown reviewers in repeating `Page X of Y` footers, and break tables across page breaks. `soupdiff` reconstructs continuous logical reading order, 2D tables, moved clauses, and embedded graphics while preserving exact character-to-PDF coordinates — running **100% locally in Browser, Node.js, CLI, and MCP (`0 bytes uploaded`)**, with an optional **1-click local browser WASM OCR fallback** for scanned image-only PDFs.

<p align="center">
  <img src="assets/soupdiff-2up-bezier.png" alt="soupdiff 2-Up side-by-side redline with Bezier diff connectors across a 15p->16p credit facility" width="100%" />
</p>

<details>
<summary>More views: Unified Single-PDF Mode (tight viewports) &amp; 1-Click Local Browser WASM OCR</summary>

| Unified Single-PDF Redline (`< 1280px` auto-mode) | 1-Click Local Browser WASM OCR (`0 bytes uploaded`) |
|---|---|
| ![Unified Single-PDF Redline Mode](assets/soupdiff-unified.png) | ![Local Browser WASM OCR on Scanned Contract](assets/soupdiff-local-ocr.png) |

</details>

---

## Verification & Benchmarks (v1.0 In Progress)

`soupdiff` ships deterministic regression suites covering reflow, multi-column layouts, bordered/borderless/split tables, clause renumbering cascades, embedded visual SSIM, CLI/MCP parity, and Redline PDF round-trips (`just verify`).

> [!NOTE]
> The earlier `v0.1.0` comparative leaderboard against other open-source engines was withdrawn after an independent adversarial verification audit identified scorer leniency (missing direction/page/box assertions) and synthetic redaction stream artifacts in the `public_wild` suite. It is being replaced in `v1.0` by **`soupdiff-bench`** — a held-out, independently verifiable benchmark over real versioned public documents (IETF Internet-Drafts, arXiv `v1 → v2`, RedlineBench baked contracts, statutory bills, and `.pptx` decks) with strict 1-to-1 directional + spatial scoring. See [`benchmarks/WHITEPAPER.md`](benchmarks/WHITEPAPER.md) for the archived `v0.1` dev-corpus record.

---

## Architecture & Data Flow

```mermaid
flowchart LR
    PDF["v1.pdf + v2.pdf (Local Bytes)"] --> EX["1. PdfJsExtractor (Parallel 6-page batch + Ligatures + 16×16 Luma)"]
    EX --> G[("PageGeometry")]
    G --> RG["ReadabilityGuard (V2) → Optional Lazy Local WASM OCR"]
    G --> MB["2. MarginBandFilter (R2) + N-Column Segmenter (R3)"]
    MB --> TD["3. Bordered + Borderless TableDetector + TableStitcher (T1/T2)"]
    TD --> PS["ParagraphStitcher (R1/R3 de-hyphenation)"]
    PS --> LD[("LogicalDocument")]
    LD --> AL["4. BlockAligner (Inverted Shingle Index + R4 Move/Renumber) + TableDiffer + VisualRegionDiffer (V1 SSIM)"]
    AL --> ES["5. SemanticEscalator (T3 HIGH Risk)"]
    ES --> OUT[("PdfRedlineReport JSON + Redline PDF Exporter")]
```

## Monorepo Layout

```text
soupdiff/
├─ packages/core/       @algosoup/soupdiff        Pure TS reflow, table, clause, semantic & SSIM diff engine
├─ packages/cli/        @algosoup/soupdiff-cli    Terminal CLI (`soupdiff`) + stdio MCP server (`--mcp`)
├─ packages/viewer/     @algosoup/soupdiff-viewer Embeddable React Unified & 2-Up workbench + lazy browser WASM OCR
├─ apps/labs-demo/      Self-contained labs.algosoup.ai/soupdiff preview (11 real binary PDF pairs + offline /ocr/)
└─ benchmarks/          Reproducible demo (`benchmarks/demo/`) & 7-engine whitepaper (`benchmarks/whitepaper/`) suites
```

## Quickstart (CLI · MCP · Library · Viewer)

```bash
pnpm install
just verify            # regenerates 11 PDF demo pairs, builds, typechecks, runs all 30 tests
just eval              # runs 11-pair ground-truth Precision / Recall / F1 evaluation (100.0% F1)
just bench-whitepaper  # generates & scores 24-archetype, 321-edit, 4-producer whitepaper corpus
just dev               # launches local preview at http://127.0.0.1:4173
```

### CLI & Standalone Redline PDF Export

```bash
node packages/cli/dist/bin.js v1.pdf v2.pdf
node packages/cli/dist/bin.js v1.pdf v2.pdf --json --fail-on-high
node packages/cli/dist/bin.js v1.pdf v2.pdf --out redline.pdf          # annotated PDF + cover sheet + /Annot comments
```

Exit codes: `0` = no substantive diffs (or none `HIGH` with `--fail-on-high`), `1` = diffs found, `2` = unreadable/encrypted/scanned input.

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
import { comparePdfs, exportRedlinePdf } from "@algosoup/soupdiff";

const pdfA = new Uint8Array(await readFile("MSA_v4.pdf"));
const pdfB = new Uint8Array(await readFile("MSA_v5.pdf"));
const report = await comparePdfs(pdfA, pdfB);
const redlineBytes = await exportRedlinePdf(pdfB, report, { includeCoverSheet: true });
```

---

## Core Behaviour Contract (`v0.1.0`)

- **`R1` Reflow immunity:** Inserting or deleting clauses across pages produces zero false positives on shifted pages.
- **`R2` Margin suppression:** Repeating headers, footers (`Page X of Y`), revision bands, and standalone bottom page numbers (`88%–92.5%` OpenOffice/LaTeX band) are suppressed on multi-page PDFs while 1-page documents and top-band body clauses remain untouched.
- **`R3` Multi-column (2-col & 3-col) & hyphenation:** Joint-anchored gutter segmentation orders columns left-to-right and stitches hyphenated line breaks (`indemni-\nfication`) without spurious edits.
- **`R4` Moved clauses & renumbering cascades:** Inverted-shingle bipartite matching links moved clauses (`Clause 6.2 → 7.1`) and collapses consecutive clause renumberings (`2.2–2.24 → 2.4–2.26`) into a single `LOW` group while surfacing buried edits.
- **`T1 / T2` Bordered, borderless & split multi-page tables:** Detects both vector-bordered (with physical vertical-bridge separation) and whitespace-aligned borderless tables, handles duplicate row keys and duplicate column headers, stitches multi-page tables suppressing repeated headers, and aligns rows by semantic key.
- **`T3` Semantic escalation:** Numeric, currency (`£`/`$`/`€`/`¥`), bps/pp/leverage (`3.50x`), date triples (`01 Jun 2027 → 01 Sep 2027`), unit tolerances, and modal/negation flips (`shall → shall not`, `must → may`) deterministically escalate to `HIGH`.
- **`V1 / V2` Visual region SSIM, honest failure & lazy local WASM OCR:** Embedded figures, bar charts, and wet-ink signatures are compared via local 16×16 tile SSIM (leaving unchanged corporate seals silent); image-only scanned PDFs (`SCANNED_LOW_TEXT_LAYER`), encrypted PDFs (`ENCRYPTED_UNREADABLE`), and corrupt bytes (`CORRUPT_PDF`) fail loudly instead of emitting `"0 changes"`. In the React workbench, scanned PDFs offer a 1-click **"Run Local OCR in Browser (0 bytes uploaded)"** fallback that lazily loads `tesseract.js` WASM (`0` WASM bytes in the digital PDF bundle; supports self-hosted `ocrAssetBaseUrl` for 100% air-gapped operation) and feeds OCR word geometry straight into `compareDocumentGeometries()`.
- **`I1 / I2 / I3` Zero-egress viewer, Unified + 2-Up modes & cross-surface parity:** Browser workbench runs `0-byte` upload with virtualised `activePage ± 2` canvas rendering, reflow-aware synced scrolling, Bezier connectors, and auto-engaging **Unified Single-PDF Redline Mode** on tighter viewports (`< 1280px`). Library, CLI, MCP, and viewer share identical `PdfRedlineReport` output.

## Ubiquitous Glossary

- **PageGeometry:** Checkpoint 1 — top-left-origin PDF points (`TextRun`, `VectorSegment`, `ExtractedImageRegion` + 16×16 luma grid) emitted by `PdfJsExtractor` or local browser WASM OCR.
- **LogicalDocument:** Checkpoint 2 — margin-filtered, column-ordered, stitched `ParagraphBlock` and `TableBlock` graph carrying exact character-to-PDF-rect `TextSpanRef` maps.
- **PdfRedlineReport:** Final deterministic redline contract shared verbatim across library, CLI, MCP, Redline PDF exporter, and browser viewer.

## License

Apache-2.0 — Copyright 2026 Algosoup Ltd.
