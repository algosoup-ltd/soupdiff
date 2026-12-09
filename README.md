# soupdiff

**Zero-upload, reflow-aware document redline engine for PDF, PowerPoint (`.pptx`), Word (`.docx`), and cross-format `.docx ↔ .pdf`** built by [Algosoup](https://www.algosoup.ai) under **Apache-2.0**.

Pixel-based PDF differs (`diff-pdf`) paint all downstream pages solid red when two lines inserted on Page 1 shift text downward. Flat text extractors (`pdftotext` + `git diff`) scramble multi-column filings, drown reviewers in repeating `Page X of Y` footers, and break tables across page breaks. `soupdiff` reconstructs continuous logical reading order, 2D bordered/borderless/split tables, moved clauses, embedded graphics, native `.pptx` slide decks (including chart data, speaker notes, and incremental build-up slide deduplication), and native `.docx` Track Changes — running **100% locally in Browser, Node.js, CLI, and MCP (`0 bytes uploaded`)**, with selective per-page local WASM OCR for scanned PDFs.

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

## Verification & `soupdiff-bench` v1.0

Every claim in this repository is mechanically generated and gated in CI:

- **Unit, Integration & Audit Regressions (`just verify`):** `67` Vitest tests (`61` core + `6` CLI/MCP) covering reflow, multi-column, bordered/borderless/split tables, header currency flips, minority scanned annexes, stamped scans, empty/degraded OCR fail-closed guards, OCR visual preservation, deterministic `f_<12hex>` SHA-256 finding IDs, `O(N log N)` Fenwick move alignment, accounting sign preservation, Unicode printable Redline PDF export (object-purged `--changed-only` + PARTIAL-page retention + Deletion Appendix), Markdown Departures Tables, XSS-safe offline HTML reports, `.pptx` diff + diagram-safe incremental slide deduplication, `.docx` Track Changes + headers/footnotes/content controls, cross-format `.docx ↔ .pdf` (including scanned PDF OCR), batch/policy CLI, live Node CropBox `--ocr auto`, media/scan-aware `git-config`/`textconv`, paginated symlink-safe MCP, and strict occurrence scorer self-tests.
- **4-Track Strict Benchmark (`just bench-v1` → [`benchmarks/BENCHMARK.md`](benchmarks/BENCHMARK.md)):**
  - **Track 1 — Head-to-Head OSS Rivals (Strict 1-to-1 Directional + Page-Localised Scorer, natural PDFs + scanned trap):** `soupdiff v1.0` **100.0% F1** (`16/0/0`, `0` false-clean, `113 ms`) vs `pdftotext 26.12.0 + difflib` (`35.3%` F1, `40` FPs, `1` false-clean, `592 ms`), `PyMuPDF 2.2 + difflib` (`35.3%` F1, `40` FPs, `1` false-clean, `736 ms`), `JoshData/pdf-diff 0.9.3` (`21.2%` F1, `60` FPs, `1` false-clean, `378 ms`), and `vslavik/diff-pdf` (pixel-only: flags `16/17` reflow pages red, `3,221 ms`).
  - **Track 2 — Zero-Shot Real Attorney Holdout ([Crosby–micro1 RedlineBench](https://huggingface.co/datasets/crosbylegal/RedlineBench), CC-BY-4.0):** 3 unseen `13p–27p` attorney-negotiated contracts (`357` edited paragraphs, `1,334` per-occurrence independent OOXML `<w:ins>`/`<w:del>` anchors scored with side-aware localized matching, converted via LibreOffice with zero tuning): **90.9%–99.2% side-aware recall** in `217–487 ms` (cutting `45` repeating headers/footers per 24p contract; `2.4×–12.1×` faster than `JoshData/pdf-diff`; vs `24–27` solid-red pages in `diff-pdf`).
  - **Track 3 — Unmodified Upstream Public PDFs:** `0` identity false positives on `IETF RFC 9114` (`57p`, `346 ms`), `Bitcoin Whitepaper` (`9p`, `60 ms`), `IRS W-9` (`6p`, `56 ms`), and `arXiv:1706.03762 v1 → v2` (`15p → 16p`, `576 ms` warm median).
  - **Track 4 — Multi-Scale Curve (`100p → 1,000p`):** `100p` in **75 ms**, `500p` in **385 ms**, and **`1,000p` in 868 ms** warm median (`4,000` margins suppressed, `4/4` buried edits, `0` FPs, process peak high-water RSS `999 MB`); `maxPages: 50` budget gate fails closed in **26 ms**.
- **Out-of-Monorepo Packaging & Zero-Egress Browser E2E (`just smoke-pack`, `just e2e-browser`):** Installs packed `pnpm pack` tarballs outside the workspace and runs headless Chromium across PDF review triage, Visual Diff Onion-Skin/Flicker, `.pptx` Paper/Ink, `.docx ↔ .pdf`, standalone `.pptx` Deduplicator tab, and real client-side `tesseract.js` WASM OCR (`~1.9 s`) asserting **`0` external requests**, `0` console/page errors, and `0px` overflow at `1440×900` and `2560×1440`.

*(Historical `v0.1` dev-corpus notes are archived in [`benchmarks/WHITEPAPER.md`](benchmarks/WHITEPAPER.md) and are not claimed as unseen comparative rankings.)*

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
├─ packages/viewer/     @algosoup/soupdiff-viewer Embeddable React workbench (2-Up, Unified, Onion-Skin/Flicker, PPTX/DOCX, Triage, WASM OCR)
├─ apps/labs-demo/      Self-contained labs.algosoup.ai/soupdiff preview (14 PDF/PPTX/DOCX pairs + PPTX Deduplicator + offline /ocr/)
└─ benchmarks/          Reproducible strict v1.0 4-track suite (`benchmarks/bench-v1/`) & demo harness (`benchmarks/demo/`)
```

## Quickstart (CLI · MCP · Library · Viewer)

```bash
pnpm install
just verify            # builds all 4 packages, typechecks, runs all 67 tests
just bench-v1          # runs 4-track strict benchmark (rivals + RedlineBench + public PDFs + 1,000p curve)
just smoke-pack        # installs packed npm tarballs outside the monorepo
just e2e-browser       # runs headless Chromium zero-egress + multi-format + live WASM OCR E2E
just dev               # launches local preview at http://127.0.0.1:4173
```

### CLI, Batch Folders, Git Integration, Local OCR & Exports

```bash
soupdiff v1.pdf v2.pdf --out redline.pdf --changed-only              # Changed Pages Only Unicode Redline PDF
soupdiff v1.pdf v2.pdf --markdown departures.md --html report.html   # Departures Table + Offline CI HTML
soupdiff scanned-v1.pdf scanned-v2.pdf --ocr auto                    # Selective local OCR (pdftoppm/gs + tesseract)
soupdiff negotiated.docx executed.pdf                                # Cross-format DOCX <-> PDF (zero LibreOffice)
soupdiff deck-v1.pptx deck-v2.pptx                                   # PowerPoint slides, tables, charts & notes
soupdiff dedup lecture-slides.pptx --out lecture-clean.pptx          # Strip incremental build-up duplicate slides
soupdiff dirA/ dirB/ --policy soupdiff.policy.json --csv out.csv     # Batch folder diff + policy rules + CSV
soupdiff git-config --apply                                          # Wire `git diff` / `git difftool` for PDF/PPTX/DOCX
```

Exit codes: `0` = clean / below `--fail-on-high`, `1` = diffs or policy violations, `2` = `UNREADABLE` / `PARTIAL` coverage / budget exceeded, `64` = invalid CLI usage or unknown flag.

### MCP Server (`compare_pdfs`, `get_findings`, `export_redline_pdf`, `export_departures_report`, `dedup_pptx`)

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

### Library (`@algosoup/soupdiff`)

```ts
import { readFile } from "node:fs/promises";
import { compareDocuments, exportRedlinePdf, formatDeparturesMarkdown } from "@algosoup/soupdiff";

const docA = new Uint8Array(await readFile("MSA_v4.docx"));
const docB = new Uint8Array(await readFile("MSA_signed.pdf"));
const report = await compareDocuments(docA, docB);
console.log(formatDeparturesMarkdown(report));
const redlineBytes = await exportRedlinePdf(docB, report, { changedPagesOnly: true });
```

---

## Core Behaviour Contract (`v1.0.0`)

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
