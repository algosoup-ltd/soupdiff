# @algosoup/soupdiff

Zero-upload, reflow-aware document redline engine for PDF, PowerPoint (`.pptx`), Word (`.docx`), and cross-format `.docx ↔ .pdf` — built by [Algosoup](https://www.algosoup.ai/soupdiff) under Apache-2.0.

- Reconstructs logical reading order across multi-column pages, suppresses repeating headers/footers, stitches bordered/borderless/split tables, links moved clauses, and runs 16×16 tile SSIM on embedded figures and signatures.
- Deterministic semantic risk escalation (`HIGH` / `MEDIUM` / `LOW`) for numbers, currencies, dates, percentages/bps, and modal/negation flips (`shall` → `shall not`).
- Fails closed on scanned/encrypted/corrupt pages instead of returning false-clean `"0 changes"`, with pluggable local OCR adapters.
- Exports annotated Unicode Redline PDFs (`--changed-only`), Markdown Departures Tables, and self-contained offline HTML reports.

## Install

```bash
pnpm add @algosoup/soupdiff
# or
npm install @algosoup/soupdiff
```

## Quickstart

```ts
import { readFile } from "node:fs/promises";
import {
  compareDocuments,
  exportRedlinePdf,
  formatDeparturesMarkdown,
} from "@algosoup/soupdiff";

const docA = new Uint8Array(await readFile("MSA_v4.docx"));
const docB = new Uint8Array(await readFile("MSA_signed.pdf"));

const report = await compareDocuments(docA, docB);
console.log(formatDeparturesMarkdown(report));

const redlineBytes = await exportRedlinePdf(docB, report, {
  changedPagesOnly: true,
});
```

## Entrypoints

- `@algosoup/soupdiff` — core comparison, OOXML extractors/deduplicator, and exporters
- `@algosoup/soupdiff/types` — frozen `PdfRedlineReport` v1.0 TypeScript contract
- `@algosoup/soupdiff/worker` — browser Web Worker wrapper

## Links

- Live zero-upload playground & stack integration (Dynamics, SharePoint, ERP, internal platforms): https://www.algosoup.ai/soupdiff
- Source, benchmarks & CLI/MCP/viewer packages: https://github.com/algosoup-ltd/soupdiff
- License: Apache-2.0 (Copyright 2026 Algosoup Ltd)
