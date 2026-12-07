# Benchmarks

Reproducible evaluation suites measuring **`soupdiff`** on ground-truth Precision, Recall, F1, HIGH-risk semantic triage, latency scaling (`1p → 100p`), identity invariance, and head-to-head OSS parity.

## Layout

- **`benchmarks/demo/`** — 11-pair interactive demo suite (`55` hand-authored edits + scanned guard). Run via `just eval`.
- **`benchmarks/whitepaper/`** — 24-archetype, `321`-edit, `391`-page multi-producer corpus (`pdf-lib`, Headless Chrome Skia, LibreOffice Writer, PyMuPDF Story) + 7-engine OSS evaluator (`mli55/pdfdelta`, `JoshData/pdf-diff`, `ssibb/PDF-Diff-Viewer`, `kdyy88/diff`, `jamesmontemagno/pdf-diff`, `vslavik/diff-pdf`).

## Reproducing Locally

```bash
# 1. Fast 11-pair ground-truth Precision / Recall / F1 check (~300ms)
just eval

# 2. Full 24-archetype, 321-edit, 4-producer whitepaper suite (~1s after corpus generation)
# Optional env vars: SOUPDIFF_CHROME_BIN, SOUPDIFF_SOFFICE_BIN, SOUPDIFF_PYTHON_BIN
just bench-whitepaper

# 3. Optional: run the 6 external OSS rivals and score all 7 engines head-to-head
SOUPDIFF_RIVALS_DIR=/path/to/rivals python3 benchmarks/whitepaper/runRivals.py \
  benchmarks/whitepaper/corpus benchmarks/whitepaper/results/oss_rivals.json
SOUPDIFF_JM_DIR=/path/to/jamesmontemagno-pdf-diff pnpm exec tsx benchmarks/whitepaper/runJamesMontemagno.ts
pnpm exec tsx benchmarks/whitepaper/runWhitepaperBench.ts \
  benchmarks/whitepaper/results/oss_rivals.json \
  benchmarks/whitepaper/results/jamesmontemagno_whitepaper.json
```

Generated PDFs (`benchmarks/whitepaper/corpus/`) and result JSONs (`benchmarks/whitepaper/results/`) are gitignored so the repository stays lean while remaining 100% deterministic to regenerate.
