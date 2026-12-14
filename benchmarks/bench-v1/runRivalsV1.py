#!/usr/bin/env python3
"""
Pinned head-to-head open-source PDF diff rival runner for soupdiff-bench v1.0.
Evaluates unmodified upstream CLI/library tools on the exact same naturally typeset PDFs:
  1. pdftotext + difflib (Poppler CLI baseline)
  2. PyMuPDF (fitz) + difflib
  3. JoshData/pdf-diff (token/layout PDF diff package)
  4. vslavik/diff-pdf (pixel-based visual PDF comparator)

Outputs uniform JSON hunks (`{ beforeText, afterText, pageA, pageB }`) so TypeScript's
strict 1-to-1 directional + page-localised scorer grades every engine identically.
"""
import difflib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path


def _word_hunks(words_a, words_b, page_map_a=None, page_map_b=None):
    sm = difflib.SequenceMatcher(None, words_a, words_b, autojunk=False)
    hunks = []
    for tag, i1, i2, j1, j2 in sm.get_opcodes():
        if tag == "equal":
            continue
        before = " ".join(words_a[i1:i2]).strip()
        after = " ".join(words_b[j1:j2]).strip()
        if not before and not after:
            continue
        op = "REPLACE" if tag == "replace" else ("DELETE" if tag == "delete" else "INSERT")
        pA = page_map_a[i1] if page_map_a and i1 < len(page_map_a) else (page_map_a[-1] if page_map_a else 1)
        pB = page_map_b[j1] if page_map_b and j1 < len(page_map_b) else (page_map_b[-1] if page_map_b else 1)
        hunks.append({
            "operation": op,
            "beforeText": before,
            "afterText": after,
            "pageA": pA if tag != "insert" else None,
            "pageB": pB if tag != "delete" else None,
        })
    return hunks


def run_pdftotext(pdf_a: str, pdf_b: str):
    t0 = time.perf_counter()
    if not shutil.which("pdftotext"):
        return {"available": False, "error": "pdftotext not found"}
    def extract(path):
        out = subprocess.check_output(["pdftotext", path, "-"], text=True, stderr=subprocess.DEVNULL)
        pages = out.split("\x0c")
        words, pmap = [], []
        for idx, page_txt in enumerate(pages, start=1):
            for w in page_txt.split():
                words.append(w)
                pmap.append(idx)
        return words, pmap, len([p for p in pages if p.strip() or len(pages) == 1])
    wA, pA, _ = extract(pdf_a)
    wB, pB, _ = extract(pdf_b)
    hunks = _word_hunks(wA, wB, pA, pB)
    # Note: text-only CLI tools have NO scanned-page readability guard — they return status OK / 0 hunks on scans!
    return {
        "available": True,
        "status": "OK",
        "durationMs": max(1, round((time.perf_counter() - t0) * 1000)),
        "hunks": hunks,
    }


def run_pymupdf(pdf_a: str, pdf_b: str):
    t0 = time.perf_counter()
    try:
        import pymupdf as fitz
    except Exception as e:
        return {"available": False, "error": str(e)}
    def extract(path):
        doc = fitz.open(path)
        words, pmap = [], []
        for idx, page in enumerate(doc, start=1):
            for w in page.get_text("words"):
                txt = str(w[4]).strip()
                if txt:
                    words.append(txt)
                    pmap.append(idx)
        doc.close()
        return words, pmap
    wA, pA = extract(pdf_a)
    wB, pB = extract(pdf_b)
    hunks = _word_hunks(wA, wB, pA, pB)
    return {
        "available": True,
        "status": "OK",
        "durationMs": max(1, round((time.perf_counter() - t0) * 1000)),
        "hunks": hunks,
    }


def run_josh_pdf_diff(pdf_a: str, pdf_b: str):
    t0 = time.perf_counter()
    try:
        from pdf_diff import command_line as jpd
    except Exception as e:
        return {"available": False, "error": str(e)}
    try:
        changes = jpd.compute_changes(pdf_a, pdf_b)
        # Group consecutive boxes from the same PDF index & page into hunks, pairing adjacent 0->1 as REPLACE.
        groups = []
        for box in changes:
            if not isinstance(box, dict):
                continue
            pdf_idx = box.get("pdf", {}).get("index", 0)
            page_num = box.get("page", {}).get("number", 1)
            txt = str(box.get("text", ""))
            if not txt:
                continue
            if groups and groups[-1]["pdf_idx"] == pdf_idx and groups[-1]["page"] == page_num:
                groups[-1]["text"] += txt
            else:
                groups.append({"pdf_idx": pdf_idx, "page": page_num, "text": txt})

        hunks = []
        i = 0
        while i < len(groups):
            g = groups[i]
            if g["pdf_idx"] == 0:
                before = g["text"].strip()
                if i + 1 < len(groups) and groups[i + 1]["pdf_idx"] == 1:
                    after = groups[i + 1]["text"].strip()
                    if before or after:
                        hunks.append({
                            "operation": "REPLACE",
                            "beforeText": before,
                            "afterText": after,
                            "pageA": g["page"],
                            "pageB": groups[i + 1]["page"],
                        })
                    i += 2
                    continue
                if before:
                    hunks.append({
                        "operation": "DELETE",
                        "beforeText": before,
                        "afterText": "",
                        "pageA": g["page"],
                        "pageB": None,
                    })
            else:
                after = g["text"].strip()
                if after:
                    hunks.append({
                        "operation": "INSERT",
                        "beforeText": "",
                        "afterText": after,
                        "pageA": None,
                        "pageB": g["page"],
                    })
            i += 1
        return {
            "available": True,
            "status": "OK",
            "durationMs": max(1, round((time.perf_counter() - t0) * 1000)),
            "hunks": hunks,
        }
    except Exception as e:
        return {
            "available": True,
            "status": "ERROR",
            "error": str(e),
            "durationMs": max(1, round((time.perf_counter() - t0) * 1000)),
            "hunks": [],
        }


def run_vslavik_diff_pdf(pdf_a: str, pdf_b: str):
    t0 = time.perf_counter()
    bin_path = shutil.which("diff-pdf")
    if not bin_path:
        return {"available": False, "error": "diff-pdf not found"}
    tmp = tempfile.mkdtemp(prefix="diff-pdf-")
    try:
        out_pdf = os.path.join(tmp, "out.pdf")
        proc = subprocess.run(
            [bin_path, "--skip-identical", "--output-diff=" + out_pdf, "--mark-differences", pdf_a, pdf_b],
            capture_output=True,
            text=True,
        )
        diff_pages = 0
        if os.path.exists(out_pdf):
            try:
                import pymupdf as fitz
                d = fitz.open(out_pdf)
                diff_pages = len(d)
                d.close()
            except Exception:
                try:
                    info = subprocess.check_output(["pdfinfo", out_pdf], text=True, stderr=subprocess.DEVNULL)
                    m = re.search(r"^Pages:\s+(\d+)", info, re.M)
                    diff_pages = int(m.group(1)) if m else -1
                except Exception:
                    diff_pages = -1
        return {
            "available": True,
            "status": "OK",
            "exitCode": proc.returncode,
            "different": proc.returncode != 0,
            "diffOutputPages": diff_pages,
            "durationMs": max(1, round((time.perf_counter() - t0) * 1000)),
        }
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def main():
    req = json.loads(sys.stdin.read())
    pairs = req.get("pairs", [])
    results = {}
    for pair in pairs:
        pid = pair["id"]
        a = pair["pdfA"]
        b = pair["pdfB"]
        results[pid] = {
            "pdftotext": run_pdftotext(a, b),
            "pymupdf": run_pymupdf(a, b),
            "joshPdfDiff": run_josh_pdf_diff(a, b),
            "vslavikDiffPdf": run_vslavik_diff_pdf(a, b),
        }
    # Record exact installed versions for reproducibility
    versions = {}
    try:
        import pymupdf as fitz
        versions["pymupdf"] = getattr(fitz, "__version__", fitz.VersionBind)
    except Exception:
        pass
    try:
        import importlib.metadata as md
        versions["pdf-diff"] = md.version("pdf-diff")
    except Exception:
        pass
    if shutil.which("pdftotext"):
        v = subprocess.run(["pdftotext", "-v"], capture_output=True, text=True)
        m = re.search(r"version\s+([\d.]+)", v.stderr or v.stdout)
        versions["pdftotext"] = m.group(1) if m else "installed"
    if shutil.which("diff-pdf"):
        versions["diff-pdf"] = "homebrew"
    print(json.dumps({"versions": versions, "results": results}))


if __name__ == "__main__":
    main()
