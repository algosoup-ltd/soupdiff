# `soupdiff-bench` v1.0 — Verified Multi-Track Benchmark Report

> Generated mechanically from `benchmarks/bench-v1/runBenchV1.ts` on 2026-12-14. Process Peak High-Water RSS: **896 MB**. LibreOffice headless typesetting: **enabled**. **FULL 4-TRACK RUN.**

## Track 1 — Strict 1-to-1 Multi-Format Suite & Head-to-Head OSS Rivals

Every engine is graded by the same strict 1-to-1 directional + page-localised scorer (`benchmarks/bench-v1/scorer.ts`) on naturally typeset PDFs (LibreOffice + reflowing multi-page contracts + scanned-PDF abstention trap — zero `apply_redactions` overlays).

| Engine | TP / FP / FN | Precision / Recall | F1 | Scanned-PDF Guard | Total Latency |
|---|---:|---:|---:|---|---:|
| **soupdiff v1.0** | 16 / 0 / 0 | 100.0% / 100.0% | **100.0%** | PASS (0 false-clean) | 139 ms |
| **pdftotext 26.12.0 + difflib** | 12 / 40 / 4 | 23.1% / 75.0% | **35.3%** | FAIL (1 false-clean) | 672 ms |
| **PyMuPDF 2.2 + difflib** | 12 / 40 / 4 | 23.1% / 75.0% | **35.3%** | FAIL (1 false-clean) | 809 ms |
| **JoshData/pdf-diff 0.9.3** | 9 / 60 / 7 | 13.0% / 56.3% | **21.2%** | FAIL (1 false-clean) | 448 ms |
| vslavik/diff-pdf (pixel) | visual-only (no text findings) | — | — | Reflow flags **16/17** pages red | 3573 ms |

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

Unseen real attorney-negotiated SaaS & Professional Services Word contracts (`huggingface.co/datasets/crosbylegal/RedlineBench`) converted cleanly via LibreOffice with **zero per-corpus tuning**. Ground-truth edit anchors are extracted per-occurrence directly from upstream OOXML `<w:ins>` / `<w:del>` Track Changes (including short legal/financial modals & negations such as `not`, `may`, `must`, `no`, and currency codes) and scored with **side-aware localized matching** (`DEL` must match inside a single finding/hunk's `beforeText`; `INS` inside `afterText`; 1-to-1 occurrence consumption). *Scope note: Track 2 grades side-aware recall against open-source baselines only (precision/FP on unlabelled wild prose and commercial tools such as Draftable, Litera, or Word Compare are not graded here).*

| Scenario | Pages | Attorney Edited Paras (Side-Aware Anchors) | `soupdiff v1.0` Side-Aware Recall (Findings · Margins · Time) | `pdftotext` | `PyMuPDF` | `JoshData/pdf-diff` | `diff-pdf` |
|---|---|---:|---|---|---|---|---|
| `redlinebench-s1` | 24p → 21p | 167 (327) | **91.7%** (331 findings, 45 margins cut, 591ms) | 90.8% (290 hunks, 464ms) | 91.1% (290 hunks, 698ms) | 92.4% (235 hunks, 4242ms) | 24 red pages |
| `redlinebench-s2` | 13p → 27p | 161 (956) | **95.8%** (170 findings, 0 margins cut, 273ms) | 95.3% (86 hunks, 166ms) | 95.3% (86 hunks, 302ms) | 97.1% (95 hunks, 2907ms) | 27 red pages |
| `redlinebench-s3` | 24p → 23p | 29 (56) | **91.1%** (48 findings, 45 margins cut, 256ms) | 91.1% (89 hunks, 722ms) | 91.1% (89 hunks, 994ms) | 94.6% (58 hunks, 615ms) | 22 red pages |

## Track 3 — Unmodified Public Wild PDFs (Identity Invariance & Multi-Trial Timings)

| Public PDF (Untouched Upstream) | Pages | SHA-256 Prefix | Status | Identity Findings | Warm Median | Warm p95 |
|---|---:|---|---|---:|---:|---:|
| `ietf-rfc9114.pdf` | 57 | `ecc538dc3d8e9cb3` | `OK` | 0 | 400 ms | 417 ms |
| `bitcoin-whitepaper.pdf` | 9 | `b1674191a88ec5cd` | `OK` | 0 | 68 ms | 84 ms |
| `irs-fw9.pdf` | 6 | `2d420cbb4123dcf1` | `OK` | 0 | 66 ms | 72 ms |
| `arxiv-1706.03762-v1.pdf` | 15 | `0a9bff1be3575cf9` | `OK` | 0 | 585 ms | 595 ms |

- **Authentic LaTeX Revision (`arXiv:1706.03762 v1 → v2`, 15p → 16p):** Status `OK`, 186 findings (73 HIGH), Cold 755 ms · Warm Median **674 ms** · Warm p95 684 ms.

## Track 4 — Multi-Scale Latency, Memory & Hard Budget Gate (`100p → 1,000p`)

| Contract Scale | File Size | Cold | Warm Median | Process RSS | Margins Suppressed | Buried Edits Recovered |
|---|---:|---:|---:|---:|---:|---:|
| **100p → 100p** | 79 KB | 110 ms | **91 ms** | 710 MB | 400 | 4/4 (4 total) |
| **500p → 500p** | 392 KB | 499 ms | **460 ms** | 734 MB | 2000 | 4/4 (4 total) |
| **1000p → 1000p** | 784 KB | 1098 ms | **1016 ms** | 780 MB | 4000 | 4/4 (4 total) |

- **Hard `maxPages: 50` Budget Gate on 1,000-page PDF:** returned `BUDGET_EXCEEDED` in **29 ms** (fail-closed before decoding pages).

