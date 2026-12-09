# `soupdiff-bench` v1.0 — Verified Multi-Track Benchmark Report

> Generated mechanically from `benchmarks/bench-v1/runBenchV1.ts` on 2026-12-09. Peak Node RSS across all tracks (including 1,000-page stress run): **708 MB**. LibreOffice headless typesetting: **enabled**.

## Track 1 — Strict 1-to-1 Multi-Format Suite & Head-to-Head OSS Rivals

Every engine is graded by the same strict 1-to-1 directional + page-localised scorer (`benchmarks/bench-v1/scorer.ts`) on naturally typeset PDFs (LibreOffice + reflowing multi-page contracts + scanned-PDF abstention trap — zero `apply_redactions` overlays).

| Engine | TP / FP / FN | Precision / Recall | F1 | Scanned-PDF Guard | Total Latency |
|---|---:|---:|---:|---|---:|
| **soupdiff v1.0** | 16 / 0 / 0 | 100.0% / 100.0% | **100.0%** | PASS (0 false-clean) | 113 ms |
| **pdftotext 26.12.0 + difflib** | 10 / 42 / 6 | 19.2% / 62.5% | **29.4%** | FAIL (1 false-clean) | 599 ms |
| **PyMuPDF 2.2 + difflib** | 10 / 42 / 6 | 19.2% / 62.5% | **29.4%** | FAIL (1 false-clean) | 732 ms |
| **JoshData/pdf-diff 0.9.3** | 8 / 61 / 8 | 11.6% / 50.0% | **18.8%** | FAIL (1 false-clean) | 376 ms |
| vslavik/diff-pdf (pixel) | visual-only (no text findings) | — | — | Reflow flags **16/17** pages red | 3303 ms |

### Controlled Multi-Format & Safety-Gate Summary (`soupdiff v1.0`)

| Metric | Value |
|---|---:|
| Controlled cases evaluated | 12 |
| Edit Precision / Recall / F1 | 100.0% / 100.0% / **100.0%** (17 TP · 0 FP · 0 FN) |
| HIGH-Risk Precision / Recall | 100.0% / 100.0% (14/14 · 0 HIGH FP) |
| **False-Clean Rate** (changed/unreadable docs returning OK + 0 findings) | **0.0%** (0/12) |
| Abstention Accuracy (`PARTIAL` / `UNREADABLE` guards) | **2/2** |
| PPTX Incremental Build-Up Dedup | 5 → 3 slides (removed: 2, 3) |

## Track 2 — Zero-Shot Real Attorney Holdout (`Crosby–micro1 RedlineBench`, CC-BY-4.0)

Unseen real attorney-negotiated SaaS & Professional Services Word contracts (`huggingface.co/datasets/crosbylegal/RedlineBench`) converted cleanly via LibreOffice with **zero per-corpus tuning**. Ground-truth edit anchors are extracted directly from upstream OOXML `<w:ins>` / `<w:del>` Track Changes, completely independent of `soupdiff`.

| Scenario | Pages | Attorney Edited Paras (Anchors) | `soupdiff v1.0` Recall (Findings · Margins · Time) | `pdftotext` | `PyMuPDF` | `JoshData/pdf-diff` | `diff-pdf` |
|---|---|---:|---|---|---|---|---|
| `redlinebench-s1` | 24p → 21p | 167 (266) | **99.6%** (331 findings, 45 margins cut, 495ms) | 100.0% (290 hunks, 405ms) | 100.0% (290 hunks, 635ms) | 100.0% (235 hunks, 3692ms) | 24 red pages |
| `redlinebench-s2` | 13p → 27p | 161 (493) | **99.4%** (170 findings, 0 margins cut, 246ms) | 99.6% (86 hunks, 149ms) | 99.6% (86 hunks, 276ms) | 99.6% (95 hunks, 2717ms) | 27 red pages |
| `redlinebench-s3` | 24p → 23p | 29 (54) | **98.1%** (48 findings, 45 margins cut, 224ms) | 100.0% (89 hunks, 631ms) | 100.0% (89 hunks, 897ms) | 100.0% (58 hunks, 509ms) | 24 red pages |

## Track 3 — Unmodified Public Wild PDFs (Identity Invariance & Multi-Trial Timings)

| Public PDF (Untouched Upstream) | Pages | SHA-256 Prefix | Status | Identity Findings | Warm Median | Warm p95 |
|---|---:|---|---|---:|---:|---:|
| `ietf-rfc9114.pdf` | 57 | `ecc538dc3d8e9cb3` | `OK` | 0 | 344 ms | 352 ms |
| `bitcoin-whitepaper.pdf` | 9 | `b1674191a88ec5cd` | `OK` | 0 | 58 ms | 61 ms |
| `irs-fw9.pdf` | 6 | `2d420cbb4123dcf1` | `OK` | 0 | 54 ms | 56 ms |
| `arxiv-1706.03762-v1.pdf` | 15 | `0a9bff1be3575cf9` | `OK` | 0 | 500 ms | 503 ms |

- **Authentic LaTeX Revision (`arXiv:1706.03762 v1 → v2`, 15p → 16p):** Status `OK`, 191 findings (73 HIGH), Cold 547 ms · Warm Median **555 ms** · Warm p95 581 ms.

## Track 4 — Multi-Scale Latency, Memory & Hard Budget Gate (`100p → 1,000p`)

| Contract Scale | File Size | Cold | Warm Median | Process RSS | Margins Suppressed | Buried Edits Recovered |
|---|---:|---:|---:|---:|---:|---:|
| **100p → 100p** | 79 KB | 85 ms | **75 ms** | 790 MB | 400 | 4/4 (4 total) |
| **500p → 500p** | 392 KB | 438 ms | **381 ms** | 825 MB | 2000 | 4/4 (4 total) |
| **1000p → 1000p** | 784 KB | 862 ms | **865 ms** | 707 MB | 4000 | 4/4 (4 total) |

- **Hard `maxPages: 50` Budget Gate on 1,000-page PDF:** returned `BUDGET_EXCEEDED` in **28 ms** (fail-closed before decoding pages).

