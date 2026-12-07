import ast
import json
import os
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from types import SimpleNamespace

RIVALS_DIR = Path(os.environ.get("SOUPDIFF_RIVALS_DIR", ".oss-rivals"))
sys.path.insert(0, str(RIVALS_DIR / "kdyy88-diff" / "backend"))
sys.path.insert(0, str(RIVALS_DIR / "mli55-pdfdelta" / "src"))

import pymupdf as fitz
from pdf_diff import command_line as josh_pdf_diff
from app.core.config import DEFAULT_FOOTER_MARGIN, DEFAULT_HEADER_MARGIN
from app.services.differ import compare_documents as kdyy_compare
from app.services.extractor import extract_document as kdyy_extract
from pdfdelta.compare import compare_documents as pdfdelta_compare
from pdfdelta.extract import extract_document as pdfdelta_extract


def _load_ssibb_engine():
    """Load pure diff/extraction functions from ssibb/PDF-Diff-Viewer without launching Tkinter."""
    src_path = RIVALS_DIR / "ssibb-pdf-diff-viewer" / "pdf_viewer_app.py"
    src = src_path.read_text(encoding="utf-8", errors="replace")
    tree = ast.parse(src)
    wanted = {
        "extract_words_with_styles",
        "helper_case_quotes",
        "GitSequenceMatcher",
        "align_words_with_difflib",
        "align_words_with_git_diff",
    }
    ns = {
        "fitz": fitz,
        "difflib": __import__("difflib"),
        "subprocess": subprocess,
        "tempfile": tempfile,
        "os": __import__("os"),
        "re": __import__("re"),
        "shutil": __import__("shutil"),
        "time": time,
        "sys": sys,
        "Path": Path,
        "app": SimpleNamespace(ignore_ligatures=SimpleNamespace(get=lambda: False)),
    }
    for node in tree.body:
        if isinstance(node, (ast.FunctionDef, ast.ClassDef)) and node.name in wanted:
            mod = ast.Module(body=[node], type_ignores=[])
            exec(compile(mod, str(src_path), "exec"), ns)
    return ns


SSIBB = _load_ssibb_engine()


def run_kdyy88(pdf_a: Path, pdf_b: Path) -> dict:
    t0 = time.perf_counter()
    try:
        proj_a = kdyy_extract(pdf_a, header_margin=DEFAULT_HEADER_MARGIN, footer_margin=DEFAULT_FOOTER_MARGIN)
        proj_b = kdyy_extract(pdf_b, header_margin=DEFAULT_HEADER_MARGIN, footer_margin=DEFAULT_FOOTER_MARGIN)
        res = kdyy_compare(proj_a, proj_b, include_reflow=False)
        elapsed_ms = round((time.perf_counter() - t0) * 1000)
        anchors = []
        for a in res.anchors:
            if a.kind == "reflow":
                continue
            lr = a.left_range
            rr = a.right_range
            full_left = proj_a.normalized_text[lr.start:lr.end] if lr else a.excerpt_left
            full_right = proj_b.normalized_text[rr.start:rr.end] if rr else a.excerpt_right
            ctx_left = (
                proj_a.normalized_text[max(0, lr.start - 35):min(len(proj_a.normalized_text), lr.end + 35)]
                if lr
                else a.excerpt_left
            )
            ctx_right = (
                proj_b.normalized_text[max(0, rr.start - 35):min(len(proj_b.normalized_text), rr.end + 35)]
                if rr
                else a.excerpt_right
            )
            anchors.append({
                "id": a.id,
                "kind": a.kind,
                "source_type": a.source_type,
                "left": full_left,
                "right": full_right,
                "ctx_left": ctx_left,
                "ctx_right": ctx_right,
                "pages_left": sorted({f.page + 1 for f in a.left_fragments}),
                "pages_right": sorted({f.page + 1 for f in a.right_fragments}),
            })
        return {"ok": True, "durationMs": elapsed_ms, "hunks": anchors}
    except Exception as exc:
        elapsed_ms = round((time.perf_counter() - t0) * 1000)
        return {"ok": False, "durationMs": elapsed_ms, "error": str(exc), "hunks": []}


def run_joshdata(pdf_a: Path, pdf_b: Path) -> dict:
    t0 = time.perf_counter()
    try:
        raw_changes = josh_pdf_diff.compute_changes(str(pdf_a), str(pdf_b))
        elapsed_ms = round((time.perf_counter() - t0) * 1000)
        grouped = []
        left_tokens = []
        right_tokens = []
        pages_l = set()
        pages_r = set()

        def flush():
            if left_tokens or right_tokens:
                kind = "replace" if (left_tokens and right_tokens) else ("delete" if left_tokens else "insert")
                grouped.append({
                    "kind": kind,
                    "left": " ".join(left_tokens).strip(),
                    "right": " ".join(right_tokens).strip(),
                    "pages_left": sorted(pages_l),
                    "pages_right": sorted(pages_r),
                })
                left_tokens.clear()
                right_tokens.clear()
                pages_l.clear()
                pages_r.clear()

        for item in raw_changes:
            if item == "*":
                flush()
            elif isinstance(item, dict):
                txt = str(item.get("text", "")).strip()
                pnum = item.get("page", {}).get("number")
                if item.get("pdf", {}).get("index") == 0:
                    if txt:
                        left_tokens.append(txt)
                    if pnum is not None:
                        pages_l.add(int(pnum))
                else:
                    if txt:
                        right_tokens.append(txt)
                    if pnum is not None:
                        pages_r.add(int(pnum))
        flush()
        return {"ok": True, "durationMs": elapsed_ms, "hunks": grouped}
    except Exception as exc:
        elapsed_ms = round((time.perf_counter() - t0) * 1000)
        return {"ok": False, "durationMs": elapsed_ms, "error": str(exc), "hunks": []}


def _rect_intersects(a, b, pad=1.5):
    return not (a[2] + pad < b[0] or b[2] + pad < a[0] or a[3] + pad < b[1] or b[3] + pad < a[1])


def _extract_pdfdelta_chunks(pages, rects_by_page):
    """Map pdfdelta surviving highlight rects back to contiguous word chunks + surrounding +-3 word context."""
    flat_words = []
    for p in pages:
        for line in p.lines:
            for w in line.words:
                flat_words.append(w)

    flagged = set()
    for idx, w in enumerate(flat_words):
        rects = rects_by_page.get(w.page_index)
        if not rects:
            continue
        for r in rects:
            if _rect_intersects(w.rect, r):
                flagged.add(idx)
                break

    chunks = []
    sorted_idx = sorted(flagged)
    if not sorted_idx:
        return chunks

    run_start = sorted_idx[0]
    run_prev = sorted_idx[0]
    for cur in sorted_idx[1:] + [-1]:
        if cur != -1 and cur <= run_prev + 1 and flat_words[cur].page_index == flat_words[run_prev].page_index:
            run_prev = cur
            continue
        text = " ".join(flat_words[k].text for k in range(run_start, run_prev + 1))
        ctx_lo = max(0, run_start - 3)
        ctx_hi = min(len(flat_words), run_prev + 4)
        ctx = " ".join(flat_words[k].text for k in range(ctx_lo, ctx_hi))
        before_anchor = [flat_words[k].text.lower() for k in range(ctx_lo, run_start)]
        after_anchor = [flat_words[k].text.lower() for k in range(run_prev + 1, ctx_hi)]
        chunks.append({
            "text": text,
            "ctx": ctx,
            "anchors": set(before_anchor + after_anchor),
            "page": flat_words[run_start].page_index + 1,
        })
        if cur != -1:
            run_start = cur
            run_prev = cur
    return chunks


def run_pdfdelta(pdf_a: Path, pdf_b: Path) -> dict:
    t0 = time.perf_counter()
    try:
        old_pages = pdfdelta_extract(str(pdf_a))
        new_pages = pdfdelta_extract(str(pdf_b))
        old_rects, new_rects = pdfdelta_compare(old_pages, new_pages)
        elapsed_ms = round((time.perf_counter() - t0) * 1000)

        old_chunks = _extract_pdfdelta_chunks(old_pages, old_rects)
        new_chunks = _extract_pdfdelta_chunks(new_pages, new_rects)

        # Pair old & new chunks sharing >=2 surrounding anchor words into clean replace hunks (0 double-counting).
        used_new = set()
        hunks = []
        for oc in old_chunks:
            best_j = -1
            best_ov = 0
            for j, nc in enumerate(new_chunks):
                if j in used_new:
                    continue
                ov = len(oc["anchors"] & nc["anchors"])
                if ov >= 2 and ov > best_ov:
                    best_ov = ov
                    best_j = j
            if best_j >= 0:
                used_new.add(best_j)
                nc = new_chunks[best_j]
                hunks.append({
                    "kind": "replace",
                    "left": oc["text"],
                    "right": nc["text"],
                    "ctx_left": oc["ctx"],
                    "ctx_right": nc["ctx"],
                    "pages_left": [oc["page"]],
                    "pages_right": [nc["page"]],
                })
            else:
                hunks.append({
                    "kind": "delete",
                    "left": oc["text"],
                    "right": "",
                    "ctx_left": oc["ctx"],
                    "ctx_right": "",
                    "pages_left": [oc["page"]],
                    "pages_right": [],
                })
        for j, nc in enumerate(new_chunks):
            if j not in used_new:
                hunks.append({
                    "kind": "insert",
                    "left": "",
                    "right": nc["text"],
                    "ctx_left": "",
                    "ctx_right": nc["ctx"],
                    "pages_left": [],
                    "pages_right": [nc["page"]],
                })
        return {"ok": True, "durationMs": elapsed_ms, "hunks": hunks}
    except Exception as exc:
        elapsed_ms = round((time.perf_counter() - t0) * 1000)
        return {"ok": False, "durationMs": elapsed_ms, "error": str(exc), "hunks": []}


def run_ssibb(pdf_a: Path, pdf_b: Path) -> dict:
    t0 = time.perf_counter()
    try:
        doc_a = fitz.open(str(pdf_a))
        doc_b = fitz.open(str(pdf_b))
        words_a = SSIBB["extract_words_with_styles"](doc_a)
        words_b = SSIBB["extract_words_with_styles"](doc_b)
        doc_a.close()
        doc_b.close()

        a_cmp, b_cmp = SSIBB["helper_case_quotes"](words_a, words_b, False, False)
        with tempfile.TemporaryDirectory() as tmp:
            matcher = SSIBB["GitSequenceMatcher"](a_cmp, b_cmp, temp_dir=tmp)
            opcodes = matcher.get_opcodes()
        elapsed_ms = round((time.perf_counter() - t0) * 1000)

        hunks = []
        for tag, i1, i2, j1, j2, is_moved in opcodes:
            if tag == "equal":
                continue
            left = " ".join(w["text"] for w in words_a[i1:i2])
            right = " ".join(w["text"] for w in words_b[j1:j2])
            ctx_l = " ".join(w["text"] for w in words_a[max(0, i1 - 3):min(len(words_a), i2 + 3)])
            ctx_r = " ".join(w["text"] for w in words_b[max(0, j1 - 3):min(len(words_b), j2 + 3)])
            pages_l = sorted({int(w["page_num"]) + 1 for w in words_a[i1:i2]})
            pages_r = sorted({int(w["page_num"]) + 1 for w in words_b[j1:j2]})
            hunks.append({
                "kind": f"{tag}:moved" if is_moved else tag,
                "left": left,
                "right": right,
                "ctx_left": ctx_l,
                "ctx_right": ctx_r,
                "pages_left": pages_l,
                "pages_right": pages_r,
            })
        return {"ok": True, "durationMs": elapsed_ms, "hunks": hunks}
    except Exception as exc:
        elapsed_ms = round((time.perf_counter() - t0) * 1000)
        return {"ok": False, "durationMs": elapsed_ms, "error": str(exc), "hunks": []}


def run_vslavik(pdf_a: Path, pdf_b: Path) -> dict:
    t0 = time.perf_counter()
    with tempfile.TemporaryDirectory() as tmp:
        out_pdf = Path(tmp) / "diff.pdf"
        proc = subprocess.run(
            ["/opt/homebrew/bin/diff-pdf", "--mark-differences", f"--output-diff={out_pdf}", str(pdf_a), str(pdf_b)],
            capture_output=True,
            text=True,
            timeout=180,
        )
        elapsed_ms = round((time.perf_counter() - t0) * 1000)
        total_pages = 0
        flagged_pages = []
        if out_pdf.exists():
            doc = fitz.open(str(out_pdf))
            total_pages = len(doc)
            for idx, page in enumerate(doc):
                pix = page.get_pixmap(dpi=60)
                samples = pix.samples
                red_px = 0
                step = pix.n
                for off in range(0, len(samples), step * 4):
                    r, g, b = samples[off], samples[off + 1], samples[off + 2]
                    if r > 150 and (r - g) > 45 and (r - b) > 45:
                        red_px += 1
                        if red_px > 20:
                            flagged_pages.append(idx + 1)
                            break
            doc.close()
        return {
            "ok": True,
            "exitCode": proc.returncode,
            "durationMs": elapsed_ms,
            "totalPages": total_pages,
            "flaggedPages": flagged_pages,
        }


def main() -> None:
    corpus_dir = Path(sys.argv[1])
    out_path = Path(sys.argv[2])
    manifest = json.loads((corpus_dir / "manifest.json").read_text())
    results = {}
    for entry in manifest:
        pid = entry["id"]
        pdf_a = corpus_dir / entry["fileA"]
        pdf_b = corpus_dir / entry["fileB"]
        print(f"Running 5 Python/C++ OSS rivals on {pid} ({entry['pagesA']}p->{entry['pagesB']}p)...", flush=True)
        results[pid] = {
            "kdyy88": run_kdyy88(pdf_a, pdf_b),
            "joshdata": run_joshdata(pdf_a, pdf_b),
            "pdfdelta": run_pdfdelta(pdf_a, pdf_b),
            "ssibb": run_ssibb(pdf_a, pdf_b),
            "vslavik": run_vslavik(pdf_a, pdf_b),
        }
    identity_ids = [
        "wp-01-msa-heavy",
        "wp-07-sec-2col",
        "wp-09-borderless-gaap",
        "wp-17-chrome-saas",
        "wp-19-libreoffice-msa",
    ]
    ident = {}
    for pid in identity_ids:
        entry = next(e for e in manifest if e["id"] == pid)
        pdf_a = corpus_dir / entry["fileA"]
        ident[pid] = {
            "kdyy88": len(run_kdyy88(pdf_a, pdf_a)["hunks"]),
            "joshdata": len(run_joshdata(pdf_a, pdf_a)["hunks"]),
            "pdfdelta": len(run_pdfdelta(pdf_a, pdf_a)["hunks"]),
            "ssibb": len(run_ssibb(pdf_a, pdf_a)["hunks"]),
            "vslavik": len(run_vslavik(pdf_a, pdf_a)["flaggedPages"]),
        }
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps({"pairs": results, "identity": ident}, indent=2))
    print(f"Saved 24-archetype 5-rival OSS results -> {out_path}")


if __name__ == "__main__":
    main()
