# soupdiff

**Zero-upload, reflow-aware PDF & contract redline engine** built by [Algosoup](https://www.algosoup.ai) under **Apache-2.0**.

Pixel-based PDF differs (`diff-pdf`) paint all downstream pages solid red when two lines inserted on Page 1 shift text downward. Flat text extractors (`pdftotext` + `git diff`) scramble multi-column filings, drown reviewers in repeating `Page X of Y` footers, and break tables across page breaks. `soupdiff` reconstructs continuous logical reading order, 2D tables, moved clauses, and embedded graphics while preserving exact character-to-PDF coordinates — running **100% locally in Browser, Node.js, CLI, and MCP (`0 bytes uploaded`)**.

---

## 7-Engine Open-Source Benchmark (321 Edits · 24 Archetypes · 4 PDF Producers)

Evaluated locally across **24 archetypes**, **321 ground-truth mutations (`250` HIGH-risk)**, **391 PDF pages** (`1p → 100p`), and **4 independent PDF producers** (`pdf-lib`, Headless Chrome Skia, LibreOffice Writer, PyMuPDF Story). Reproduce via `just bench-whitepaper` (see [`benchmarks/README.md`](benchmarks/README.md)).

| Engine (Stars · License) | Precision | Recall | F1 | Noise Ratio | HIGH Triaged | `≥90%` Archetypes | Scan Guard | Total Time (391p) | 100p Runtime | Browser? |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| **`soupdiff` (Ours · Apache-2.0)** | **100.0%** | **100.0%** | **100.0%** | **1.00×** | **250 / 250** | **23 / 23** | **PASS** | **871 ms** (`449 p/s`) | **390 ms** | **Yes** |
| `mli55/pdfdelta` (50★ · MIT) | 76.1% | 95.0% | 84.5% | 1.17× | 0 / 250 | 15 / 23 | FAIL (0) | 14,289 ms (`16.4×`) | 11,369 ms | No |
| `JoshData/pdf-diff` (530★ · CC0) | 38.9% | 90.0% | 54.4% | 2.21× | 0 / 250 | 6 / 23 | FAIL (0) | 4,726 ms (`5.4×`) | 2,460 ms | No |
| `ssibb/PDF-Diff-Viewer` (67★ · GPL-3.0) | 38.0% | 93.5% | 54.0% | 2.38× | 0 / 250 | 12 / 23 | FAIL (0) | 3,030 ms (`3.5×`) | 1,464 ms | No |
| `kdyy88/diff` (100★ · GPL-2.0) | 35.7% | 89.7% | 51.1% | 2.41× | 0 / 250 | 5 / 23 | FAIL (0) | 36,825 ms (`42.3×`) | 19,582 ms | No |
| `jamesmontemagno/pdf-diff` (93★ · MIT) | 2.3% | 49.2% | 4.4% | 21.08× | 0 / 250 | 1 / 23 | FAIL (0) | 1,038 ms (`1.2×`) | 505 ms | **Yes** |
| `vslavik/diff-pdf` (4.4k★ · GPL-2.0)* | 27.8%* | 100.0%* | 43.5%* | N/A | N/A | 19 / 23* | **PASS** | 39,043 ms (`44.8×`) | 21,031 ms | No |

*\*`vslavik/diff-pdf` emits visual raster diff PDFs only (zero structured findings) and is scored at Page Level (`flaggedPages` vs exact mutated `v2` pages; paints `100/100` pages red on a Page-1 insertion).*

---

## Architecture & Data Flow

```mermaid
flowchart LR
    PDF["v1.pdf + v2.pdf (Local Bytes)"] --> EX["1. PdfJsExtractor (Parallel 6-page batch + Ligatures + 16×16 Luma)"]
    EX --> G[("PageGeometry")]
    G --> RG["ReadabilityGuard (V2)"]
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
├─ packages/viewer/     @algosoup/soupdiff-viewer Embeddable React Unified & 2-Up redline workbench
├─ apps/labs-demo/      Self-contained labs.algosoup.ai/soupdiff preview (11 real binary PDF pairs)
└─ benchmarks/          Reproducible demo (`benchmarks/demo/`) & 7-engine whitepaper (`benchmarks/whitepaper/`) suites
```

## Quickstart (CLI · MCP · Library · Viewer)

```bash
pnpm install
just verify            # regenerates 11 PDF demo pairs, builds, typechecks, runs all 25 tests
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

## Core Behaviour Contract (`v1.0`)

- **`R1` Reflow immunity:** Inserting or deleting clauses across pages produces zero false positives on shifted pages.
- **`R2` Margin suppression:** Repeating headers, footers (`Page X of Y`), and revision bands are suppressed on multi-page PDFs while 1-page documents and top-band body clauses remain untouched.
- **`R3` Multi-column (2-col & 3-col) & hyphenation:** Joint-anchored gutter segmentation orders columns left-to-right and stitches hyphenated line breaks (`indemni-\nfication`) without spurious edits.
- **`R4` Moved clauses & renumbering cascades:** Inverted-shingle bipartite matching links moved clauses (`Clause 6.2 → 7.1`) and collapses consecutive clause renumberings (`2.2–2.24 → 2.4–2.26`) into a single `LOW` group while surfacing buried edits.
- **`T1 / T2` Bordered, borderless & split multi-page tables:** Detects both vector-bordered (with physical vertical-bridge separation) and whitespace-aligned borderless tables, stitches multi-page tables suppressing repeated headers, and aligns rows by semantic key.
- **`T3` Semantic escalation:** Numeric, currency (`£`/`$`/`€`/`¥`), bps/pp/leverage (`3.50x`), date triples (`01 Jun 2027 → 01 Sep 2027`), unit tolerances, and modal/negation flips (`shall → shall not`, `must → may`) deterministically escalate to `HIGH`.
- **`V1 / V2` Visual region SSIM & honest failure:** Embedded figures, bar charts, and wet-ink signatures are compared via local 16×16 tile SSIM (leaving unchanged corporate seals silent); image-only scanned PDFs (`SCANNED_LOW_TEXT_LAYER`), encrypted PDFs (`ENCRYPTED_UNREADABLE`), and corrupt bytes (`CORRUPT_PDF`) fail loudly instead of emitting `"0 changes"`.
- **`I1 / I2 / I3` Zero-egress viewer, Unified + 2-Up modes & cross-surface parity:** Browser workbench runs `0-byte` upload with virtualised `activePage ± 2` canvas rendering, reflow-aware synced scrolling, Bezier connectors, and auto-engaging **Unified Single-PDF Redline Mode** on tighter viewports (`< 1280px`). Library, CLI, MCP, and viewer share identical `PdfRedlineReport` output.

## Ubiquitous Glossary

- **PageGeometry:** Checkpoint 1 — top-left-origin PDF points (`TextRun`, `VectorSegment`, `ExtractedImageRegion` + 16×16 luma grid) emitted by any `PdfExtractor`.
- **LogicalDocument:** Checkpoint 2 — margin-filtered, column-ordered, stitched `ParagraphBlock` and `TableBlock` graph carrying exact character-to-PDF-rect `TextSpanRef` maps.
- **PdfRedlineReport:** Final deterministic redline contract shared verbatim across library, CLI, MCP, Redline PDF exporter, and browser viewer.

## License

Apache-2.0 — Copyright 2026 Algosoup Ltd.
