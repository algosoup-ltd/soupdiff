# `soupdiff-bench` v1.0 — Verified Benchmark Report

> Generated mechanically from `benchmarks/bench-v1/runBenchV1.ts` on 2026-12-09. Peak Node RSS: **792 MB**. LibreOffice headless typesetting: **enabled**.

## Summary Metrics (Strict 1-to-1 Directional + Page-Localised Scorer)

| Metric | Value |
|---|---:|
| Documents evaluated | 12 |
| Edit Precision / Recall / F1 | 100.0% / 100.0% / **100.0%** (17 TP · 0 FP · 0 FN) |
| HIGH-Risk Precision / Recall | 100.0% / 100.0% (14/14 · 0 HIGH FP) |
| **False-Clean Rate** (changed/unreadable docs returning OK + 0 findings) | **0.0%** (0/12) |
| Abstention Accuracy (`PARTIAL` / `UNREADABLE` guards) | **2/2** |
| PPTX Incremental Build-Up Dedup | 5 → 3 slides (removed: 2, 3) |

## Per-Document Breakdown

| Case | Expected / Actual Status | TP / FP / FN | F1 | HIGH P / R | False Clean? |
|---|---|---:|---:|---:|---|
| `track1-docx-native` | `OK` / `OK` | 4 / 0 / 0 | 100.0% | 100.0% / 100.0% | 0 |
| `track1-libreoffice-baked-pdf` | `OK` / `OK` | 4 / 0 / 0 | 100.0% | 100.0% / 100.0% | 0 |
| `track1-cross-docx-vs-pdf` | `OK` / `OK` | 4 / 0 / 0 | 100.0% | 100.0% / 100.0% | 0 |
| `track2-identity-ietf-rfc9114.pdf` | `OK` / `OK` | 0 / 0 / 0 | 100.0% | 100.0% / 100.0% | 0 |
| `track2-identity-bitcoin-whitepaper.pdf` | `OK` / `OK` | 0 / 0 / 0 | 100.0% | 100.0% / 100.0% | 0 |
| `track2-identity-irs-fw9.pdf` | `OK` / `OK` | 0 / 0 / 0 | 100.0% | 100.0% / 100.0% | 0 |
| `track2-identity-arxiv-1706.03762-v1.pdf` | `OK` / `OK` | 0 / 0 / 0 | 100.0% | 100.0% / 100.0% | 0 |
| `track3-minority-scanned-annex` | `PARTIAL` / `PARTIAL` | 0 / 0 / 0 | 100.0% | 100.0% / 100.0% | 0 |
| `track3-empty-ocr` | `UNREADABLE` / `UNREADABLE` | 0 / 0 / 0 | 100.0% | 100.0% / 100.0% | 0 |
| `track3-inserted-5m-clause` | `OK` / `OK` | 1 / 0 / 0 | 100.0% | 100.0% / 100.0% | 0 |
| `track3-repeated-margin-cap` | `OK` / `OK` | 1 / 0 / 0 | 100.0% | 100.0% / 100.0% | 0 |
| `track4-pptx-diff` | `OK` / `OK` | 3 / 0 / 0 | 100.0% | 100.0% / 100.0% | 0 |

## Unmodified Public PDF Identity Invariance & Multi-Trial Timings (1 Cold + 5 Warm)

| Public PDF (Untouched Upstream) | Pages | SHA-256 Prefix | Status | Identity Findings | Warm Median | Warm p95 |
|---|---:|---|---|---:|---:|---:|
| `ietf-rfc9114.pdf` | 57 | `ecc538dc3d8e9cb3` | `OK` | 0 | 368 ms | 393 ms |
| `bitcoin-whitepaper.pdf` | 9 | `b1674191a88ec5cd` | `OK` | 0 | 59 ms | 61 ms |
| `irs-fw9.pdf` | 6 | `2d420cbb4123dcf1` | `OK` | 0 | 55 ms | 61 ms |
| `arxiv-1706.03762-v1.pdf` | 15 | `0a9bff1be3575cf9` | `OK` | 0 | 495 ms | 498 ms |

## Authentic Human Revision (`arXiv:1706.03762 v1 → v2`, Unmodified LaTeX PDFs)

- **Pages:** 15p → 16p · **Status:** `OK` · **Findings:** 188 (73 HIGH)
- **Timings (1 cold + 5 warm):** Cold 587 ms · Warm Median **567 ms** · Warm p95 591 ms

