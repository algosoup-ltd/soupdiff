# Benchmarks

Reproducible evaluation suites measuring **`soupdiff`** on controlled reflow/table/safety regressions, unseen attorney-negotiated holdouts, unmodified public PDF identity checks, and `100p → 1,000p` latency scaling.

## Layout

- **`benchmarks/bench-v1/`** *(active v1.0 suite → [`BENCHMARK.md`](./BENCHMARK.md))* — 4-track evaluation (`just bench-v1`):
  1. Controlled multi-format & 4-pair head-to-head OSS suite (`16` directional/page-localised edits + scanned-PDF abstention trap).
  2. Zero-shot holdout on 3 unseen `Crosby–micro1 RedlineBench` contracts (`s1`–`s3`, converted via LibreOffice) measuring **side-aware recall only** (including short legal/financial tokens such as `not`, `may`, `must`, `no`).
  3. Identity invariance on 4 untouched public wild PDFs (`RFC 9114`, `Bitcoin Whitepaper`, `IRS W-9`, `arXiv:1706.03762`) plus warm timings on `arXiv:1706.03762 v1 → v2`.
  4. Synthetic scale curve (`100p`, `500p`, `1,000p`) and hard `maxPages` budget gate.
- **`benchmarks/demo/`** — 11-pair local demo regression suite (`55` hand-authored edits + scanned guard). Run via `just eval`.
- **`benchmarks/whitepaper/`** *(archived `v0.1` dev corpus → [`WHITEPAPER.md`](./WHITEPAPER.md))* — Historical development corpus withdrawn from external comparative claims.

## Reproducing Locally

```bash
# Active v1.0 4-track benchmark (writes benchmarks/BENCHMARK.md + latest_report.json)
just bench-v1

# Fast 11-pair local demo regression check
just eval
```

Generated corpora and local rival artifacts are gitignored where applicable so the repository stays lean and deterministic to regenerate.
