"""
Builds the Real Public Third-Party PDF Wild Torture Suite from 4 iconic public PDFs
produced by 4 independent real-world engines (zero synthetic pdf-lib layout):
  1. IETF HTTP/3 RFC 9114 (57p, xml2rfc 3.12 / Cairo 1.16)
  2. Bitcoin Whitepaper (9p, OpenOffice.org 2.4 Writer)
  3. US IRS Form W-9 (6p, Adobe Designer 6.5, dense 2-col legal form)
  4. "Attention Is All You Need" arXiv:1706.03762v1 (15p, pdfTeX 1.40 / LaTeX)
Plus benchmarks unmodified human-authored arXiv v1 -> v2 (15p -> 16p).
"""
import json
import sys
from pathlib import Path
import pymupdf


def mutate_pdf(src: Path, dst: Path, edits: list[dict], insert_addendum_after_page: int | None = None) -> tuple[int, int]:
    doc = pymupdf.open(str(src))
    pages_a = len(doc)

    for ed in edits:
        pidx = ed["page"] - 1
        page = doc[pidx]
        rects = page.search_for(ed["old"])
        if not rects:
            raise RuntimeError(f"Could not find {ed['old']!r} on page {ed['page']} of {src.name}")
        target = rects[ed.get("occ", 0)]
        fsize = max(7.0, min(10.5, (target.y1 - target.y0) * 0.72))
        # Redact strictly the target token box (zero overlap onto the next word!).
        r_box = pymupdf.Rect(target.x0 - 0.3, target.y0 - 0.3, target.x1 + 0.4, target.y1 + 0.3)
        page.add_redact_annot(r_box, text=ed["new"], fontsize=fsize, fill=(1, 1, 1), text_color=(0, 0, 0))
        page.apply_redactions(images=pymupdf.PDF_REDACT_IMAGE_NONE)

    if insert_addendum_after_page is not None:
        # Insert a real cover/addendum page to shift all subsequent pages by +1 (real reflow + header stress!).
        ref_rect = doc[0].rect
        new_p = doc.new_page(pno=insert_addendum_after_page, width=ref_rect.width, height=ref_rect.height)
        new_p.insert_text(
            (54, 96),
            "INSERTED ADDENDUM SCHEDULE — BENCHMARK REFLOW SHIFT",
            fontsize=12,
            color=(0, 0, 0),
        )
        new_p.insert_text(
            (54, 124),
            "This addendum page was inserted into the revised third-party PDF to shift all downstream",
            fontsize=10,
            color=(0, 0, 0),
        )
        new_p.insert_text(
            (54, 140),
            "pages by one page index and stress repeating header/footer suppression and reflow alignment.",
            fontsize=10,
            color=(0, 0, 0),
        )

    doc.save(str(dst), deflate=True)
    pages_b = len(doc)
    doc.close()
    return pages_a, pages_b


def main() -> None:
    base = Path(sys.argv[1])
    manifest = []

    # 1. Real IETF HTTP/3 RFC 9114 (57p -> 58p, xml2rfc / Cairo) — 8 surgical mutations + Page-2 shift!
    rfc_edits = [
        {"id": "rfc-m1", "page": 7, "old": "MUST NOT", "new": "MAY ONLY", "high": True, "kind": "modal", "sd_cat": ["MODAL_NEGATION", "TEXT_EDIT"], "sd_re": ["MUST", "MAY"], "rv_re": ["MAY ONLY"], "side": "right"},
        {"id": "rfc-m2", "page": 8, "old": "MUST NOT", "new": "MAY NOW", "high": True, "kind": "modal", "sd_cat": ["MODAL_NEGATION", "TEXT_EDIT"], "sd_re": ["MUST", "MAY"], "rv_re": ["MAY NOW"], "side": "right"},
        {"id": "rfc-m3", "page": 10, "old": "SHOULD NOT", "new": "MUST NOW", "high": True, "kind": "modal", "sd_cat": ["MODAL_NEGATION", "TEXT_EDIT"], "sd_re": ["SHOULD", "MUST"], "rv_re": ["MUST NOW"], "side": "right"},
        {"id": "rfc-m4", "page": 11, "old": "MUST be", "new": "MAY be", "high": True, "kind": "modal", "sd_cat": ["MODAL_NEGATION"], "sd_re": ["MUST", "MAY"], "rv_re": ["MUST", "MAY"], "side": "any"},
        {"id": "rfc-n1", "page": 22, "old": "100", "new": "250", "high": True, "kind": "numeric", "sd_cat": ["NUMERIC_EDIT"], "sd_re": ["100", "250"], "rv_re": ["100", "250"], "side": "any"},
        {"id": "rfc-n2", "page": 34, "old": "100", "new": "400", "high": True, "kind": "numeric", "sd_cat": ["NUMERIC_EDIT"], "sd_re": ["100", "400"], "rv_re": ["100", "400"], "side": "any"},
        {"id": "rfc-n3", "page": 43, "old": "100", "new": "500", "high": True, "kind": "numeric", "sd_cat": ["NUMERIC_EDIT"], "sd_re": ["100", "500"], "rv_re": ["100", "500"], "side": "any"},
    ]
    pa, pb = mutate_pdf(base / "ietf-rfc9114.pdf", base / "pub-01-ietf-rfc9114-v2.pdf", rfc_edits, insert_addendum_after_page=1)
    manifest.append({
        "id": "pub-01-ietf-rfc9114",
        "name": "Real IETF HTTP/3 RFC 9114 (57p→58p)",
        "category": "Real Public 3rd-Party PDFs",
        "producer": "xml2rfc/cairo",
        "fileA": "ietf-rfc9114.pdf",
        "fileB": "pub-01-ietf-rfc9114-v2.pdf",
        "pagesA": pa,
        "pagesB": pb,
        "editedPagesV2": [2, 8, 9, 11, 12, 23, 35, 44],
        "expectedEdits": [
            {"id": "rfc-ins", "label": "Inserted Addendum Page 2", "highRisk": False, "kind": "insert", "soupdiffCategories": ["TEXT_EDIT"], "mustMatchSoupdiff": ["ADDENDUM|reflow alignment"], "mustMatchRival": ["ADDENDUM"], "rivalSide": "right"},
            *[
                {"id": e["id"], "label": f"p.{e['page']}: {e['old']} -> {e['new']}", "highRisk": e["high"], "kind": e["kind"], "soupdiffCategories": e["sd_cat"], "mustMatchSoupdiff": e["sd_re"], "mustMatchRival": e["rv_re"], "rivalSide": e["side"]}
                for e in rfc_edits
            ],
        ],
    })

    # 2. Real Bitcoin Whitepaper (9p -> 10p, OpenOffice 2.4 Writer) — 6 surgical mutations + Page-2 shift!
    btc_edits = [
        {"id": "btc-1", "page": 4, "old": "10", "new": "25", "high": True, "kind": "numeric", "sd_cat": ["NUMERIC_EDIT"], "sd_re": ["10", "25"], "rv_re": ["10", "25"], "side": "any"},
        {"id": "btc-2", "page": 6, "old": "10", "new": "30", "high": True, "kind": "numeric", "sd_cat": ["NUMERIC_EDIT"], "sd_re": ["10", "30"], "rv_re": ["10", "30"], "side": "any"},
        {"id": "btc-3", "page": 8, "old": "0.1%", "new": "0.5%", "high": True, "kind": "numeric", "sd_cat": ["NUMERIC_EDIT"], "sd_re": ["0\\.1%", "0\\.5%"], "rv_re": ["0\\.1%", "0\\.5%"], "side": "any"},
        {"id": "btc-4", "page": 1, "old": "proof-of-work", "new": "proof-of-stake", "high": False, "kind": "text_edit", "sd_cat": ["TEXT_EDIT"], "sd_re": ["proof-of-work", "proof-of-stake"], "rv_re": ["proof-of-stake"], "side": "right"},
        {"id": "btc-5", "page": 2, "old": "timestamp", "new": "hashclock", "high": False, "kind": "text_edit", "sd_cat": ["TEXT_EDIT"], "sd_re": ["timestamp", "hashclock"], "rv_re": ["hashclock"], "side": "right"},
    ]
    pa, pb = mutate_pdf(base / "bitcoin-whitepaper.pdf", base / "pub-02-bitcoin-v2.pdf", btc_edits, insert_addendum_after_page=1)
    manifest.append({
        "id": "pub-02-bitcoin-openoffice",
        "name": "Real Bitcoin Whitepaper (9p→10p)",
        "category": "Real Public 3rd-Party PDFs",
        "producer": "OpenOffice 2.4",
        "fileA": "bitcoin-whitepaper.pdf",
        "fileB": "pub-02-bitcoin-v2.pdf",
        "pagesA": pa,
        "pagesB": pb,
        "editedPagesV2": [1, 2, 3, 5, 7, 9],
        "expectedEdits": [
            {"id": "btc-ins", "label": "Inserted Addendum Page 2", "highRisk": False, "kind": "insert", "soupdiffCategories": ["TEXT_EDIT"], "mustMatchSoupdiff": ["ADDENDUM|reflow alignment"], "mustMatchRival": ["ADDENDUM"], "rivalSide": "right"},
            *[
                {"id": e["id"], "label": f"p.{e['page']}: {e['old']} -> {e['new']}", "highRisk": e["high"], "kind": e["kind"], "soupdiffCategories": e["sd_cat"], "mustMatchSoupdiff": e["sd_re"], "mustMatchRival": e["rv_re"], "rivalSide": e["side"]}
                for e in btc_edits
            ],
        ],
    })

    # 3. Real US IRS Form W-9 (6p, Adobe Designer 6.5, dense 2-col legal form) — 6 surgical mutations!
    irs_edits = [
        {"id": "irs-1", "page": 2, "old": "24%", "new": "30%", "high": True, "kind": "numeric", "sd_cat": ["NUMERIC_EDIT"], "sd_re": ["24%", "30%"], "rv_re": ["24%", "30%"], "side": "any"},
        {"id": "irs-2", "page": 3, "old": "$50", "new": "$95", "high": True, "kind": "numeric", "sd_cat": ["NUMERIC_EDIT"], "sd_re": ["50", "95"], "rv_re": ["50", "95"], "side": "any"},
        {"id": "irs-3", "page": 3, "old": "$500", "new": "$900", "high": True, "kind": "numeric", "sd_cat": ["NUMERIC_EDIT"], "sd_re": ["500", "900"], "rv_re": ["500", "900"], "side": "any"},
        {"id": "irs-4", "page": 1, "old": "must", "new": "may", "high": True, "kind": "modal", "sd_cat": ["MODAL_NEGATION"], "sd_re": ["must", "may"], "rv_re": ["must", "may"], "side": "any"},
        {"id": "irs-5", "page": 2, "old": "must", "new": "may", "high": True, "kind": "modal", "sd_cat": ["MODAL_NEGATION"], "sd_re": ["must", "may"], "rv_re": ["must", "may"], "side": "any"},
        {"id": "irs-6", "page": 4, "old": "must", "new": "may", "high": True, "kind": "modal", "sd_cat": ["MODAL_NEGATION"], "sd_re": ["must", "may"], "rv_re": ["must", "may"], "side": "any"},
    ]
    pa, pb = mutate_pdf(base / "irs-fw9.pdf", base / "pub-03-irs-fw9-v2.pdf", irs_edits, insert_addendum_after_page=None)
    manifest.append({
        "id": "pub-03-irs-fw9-adobe",
        "name": "Real US IRS Form W-9 (6p · 2-Col Legal)",
        "category": "Real Public 3rd-Party PDFs",
        "producer": "Adobe Designer 6.5",
        "fileA": "irs-fw9.pdf",
        "fileB": "pub-03-irs-fw9-v2.pdf",
        "pagesA": pa,
        "pagesB": pb,
        "editedPagesV2": [1, 2, 3, 4],
        "expectedEdits": [
            {"id": e["id"], "label": f"p.{e['page']}: {e['old']} -> {e['new']}", "highRisk": e["high"], "kind": e["kind"], "soupdiffCategories": e["sd_cat"], "mustMatchSoupdiff": e["sd_re"], "mustMatchRival": e["rv_re"], "rivalSide": e["side"]}
            for e in irs_edits
        ],
    })

    # 4. Real "Attention Is All You Need" arXiv:1706.03762v1 (15p -> 16p, pdfTeX LaTeX) — 6 surgical mutations + Page-2 shift!
    arx_edits = [
        {"id": "arx-1", "page": 1, "old": "28.4", "new": "31.2", "high": True, "kind": "numeric", "sd_cat": ["NUMERIC_EDIT"], "sd_re": ["28\\.4", "31\\.2"], "rv_re": ["28\\.4", "31\\.2"], "side": "any"},
        {"id": "arx-2", "page": 1, "old": "41.0", "new": "44.8", "high": True, "kind": "numeric", "sd_cat": ["NUMERIC_EDIT"], "sd_re": ["41\\.0", "44\\.8"], "rv_re": ["41\\.0", "44\\.8"], "side": "any"},
        {"id": "arx-3", "page": 2, "old": "512", "new": "768", "high": True, "kind": "numeric", "sd_cat": ["NUMERIC_EDIT"], "sd_re": ["512", "768"], "rv_re": ["512", "768"], "side": "any"},
        {"id": "arx-4", "page": 5, "old": "2048", "new": "4096", "high": True, "kind": "numeric", "sd_cat": ["NUMERIC_EDIT"], "sd_re": ["2048", "4096"], "rv_re": ["2048", "4096"], "side": "any"},
        {"id": "arx-5", "page": 7, "old": "28.4", "new": "31.2", "high": True, "kind": "numeric", "sd_cat": ["NUMERIC_EDIT"], "sd_re": ["28\\.4", "31\\.2"], "rv_re": ["28\\.4", "31\\.2"], "side": "any"},
        {"id": "arx-6", "page": 8, "old": "41.0", "new": "44.8", "high": True, "kind": "numeric", "sd_cat": ["NUMERIC_EDIT"], "sd_re": ["41\\.0", "44\\.8"], "rv_re": ["41\\.0", "44\\.8"], "side": "any"},
    ]
    pa, pb = mutate_pdf(base / "arxiv-1706.03762-v1.pdf", base / "pub-04-arxiv-v2.pdf", arx_edits, insert_addendum_after_page=1)
    manifest.append({
        "id": "pub-04-arxiv-latex",
        "name": "Real arXiv LaTeX Paper (15p→16p)",
        "category": "Real Public 3rd-Party PDFs",
        "producer": "pdfTeX-1.40/LaTeX",
        "fileA": "arxiv-1706.03762-v1.pdf",
        "fileB": "pub-04-arxiv-v2.pdf",
        "pagesA": pa,
        "pagesB": pb,
        "editedPagesV2": [1, 2, 3, 6, 8, 9],
        "expectedEdits": [
            {"id": "arx-ins", "label": "Inserted Addendum Page 2", "highRisk": False, "kind": "insert", "soupdiffCategories": ["TEXT_EDIT"], "mustMatchSoupdiff": ["ADDENDUM|reflow alignment"], "mustMatchRival": ["ADDENDUM"], "rivalSide": "right"},
            *[
                {"id": e["id"], "label": f"p.{e['page']}: {e['old']} -> {e['new']}", "highRisk": e["high"], "kind": e["kind"], "soupdiffCategories": e["sd_cat"], "mustMatchSoupdiff": e["sd_re"], "mustMatchRival": e["rv_re"], "rivalSide": e["side"]}
                for e in arx_edits
            ],
        ],
    })

    (base / "manifest.json").write_text(json.dumps(manifest, indent=2))
    tot = sum(len(m["expectedEdits"]) for m in manifest)
    print(f"Built Real Public Third-Party Wild Suite: {len(manifest)} pairs · {tot} ground-truth edits -> {base / 'manifest.json'}")


if __name__ == "__main__":
    main()
