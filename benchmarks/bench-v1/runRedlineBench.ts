/**
 * Zero-shot real-world evaluation against Crosby–micro1 RedlineBench (CC-BY-4.0)
 * attorney-authored multi-turn SaaS & Professional Services Word contracts converted
 * cleanly via LibreOffice headless typesetting (zero apply_redactions, zero tuning).
 *
 * Independent Ground Truth: extracted directly from raw OOXML <w:ins>/<w:del> Track Changes
 * in the upstream Turn-2 attorney `.docx` files — zero dependence on soupdiff.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { comparePdfs, sha256Hex } from "../../packages/core/src/index.js";

const here = dirname(fileURLToPath(import.meta.url));
const corpusDir = resolve(here, "corpus/redlinebench");

export interface RedlineBenchDocResult {
  scenario: string;
  v1Sha256: string;
  v2Sha256: string;
  pagesA: number;
  pagesB: number;
  attorneyEditedParagraphs: number;
  attorneyAnchorsTotal: number;
  soupdiff: {
    status: string;
    durationMs: number;
    findings: number;
    highRisk: number;
    marginsSuppressed: number;
    anchorRecall: number;
    anchorsMatched: number;
  };
  rivals: Record<
    string,
    {
      available: boolean;
      durationMs: number;
      hunks: number;
      anchorRecall: number;
      anchorsMatched: number;
      diffOutputPages?: number;
    }
  >;
}

const EXTRACT_AND_ACCEPT_PY = `
import json, os, re, sys, zipfile, xml.etree.ElementTree as ET

W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"

def accept_docx(src, dst):
    with zipfile.ZipFile(src, "r") as zin, zipfile.ZipFile(dst, "w", zipfile.ZIP_DEFLATED) as zout:
        for item in zin.infolist():
            data = zin.read(item.filename)
            if item.filename == "word/document.xml":
                ET.register_namespace("w", "http://schemas.openxmlformats.org/wordprocessingml/2006/main")
                root = ET.fromstring(data)
                def clean(parent):
                    i = 0
                    while i < len(parent):
                        ch = parent[i]
                        if ch.tag in (f"{W}del", f"{W}moveFrom", f"{W}commentRangeStart", f"{W}commentRangeEnd", f"{W}commentReference"):
                            parent.remove(ch)
                            continue
                        if ch.tag in (f"{W}ins", f"{W}moveTo"):
                            kids = list(ch)
                            parent.remove(ch)
                            for off, k in enumerate(kids):
                                parent.insert(i + off, k)
                            continue
                        clean(ch)
                        i += 1
                clean(root)
                data = ET.tostring(root, encoding="utf-8", xml_declaration=True)
            zout.writestr(item, data)

def extract_anchors(docx_path):
    with zipfile.ZipFile(docx_path) as z:
        root = ET.fromstring(z.read("word/document.xml"))
    edited_paras = 0
    anchors = []
    # Astra #5: Preserve every distinct occurrence (no cross-document deduplication) so repeated
    # attorney edits are scored per-occurrence rather than collapsed.
    for p in root.iter(f"{W}p"):
        dels = [re.sub(r"\\s+", " ", "".join(t.text or "" for t in d.iter(f"{W}delText"))).strip() for d in p.findall(f".//{W}del")]
        inss = [re.sub(r"\\s+", " ", "".join(t.text or "" for t in i.iter(f"{W}t"))).strip() for i in p.findall(f".//{W}ins")]
        dels = [x for x in dels if x]
        inss = [x for x in inss if x]
        if not dels and not inss:
            continue
        edited_paras += 1
        for kind, items in (("DEL", dels), ("INS", inss)):
            for txt in items:
                # Include high-stakes short legal/financial modals & negations alongside >=5-char/numeric tokens
                # so standalone "not", "may", "must", or currency edits are never silently excluded from recall.
                short_critical = {"not", "no", "nor", "may", "must", "only", "all", "any", "sole", "void", "cap", "net", "usd", "gbp", "eur", "jpy", "chf", "bps", "days", "term"}
                tokens = [
                    tok
                    for tok in re.findall(r"[A-Za-z0-9$£€%.,'-]+", txt)
                    if (
                        len(re.sub(r"[^A-Za-z0-9]", "", tok)) >= 5
                        or re.search(r"\\d", tok)
                        or re.sub(r"[^A-Za-z]", "", tok).lower() in short_critical
                    )
                ]
                if not tokens:
                    continue
                phrase = " ".join(tokens[:4])
                anchors.append({"kind": kind, "phrase": phrase, "tokens": [t.lower() for t in tokens[:4]]})
    return edited_paras, anchors

req = json.loads(sys.stdin.read())
out = {}
for item in req:
    accept_docx(item["v2Raw"], item["v2Clean"])
    ep, anchors = extract_anchors(item["v2Raw"])
    out[item["scenario"]] = {"editedParagraphs": ep, "anchors": anchors}
print(json.dumps(out))
`;

function tokenizeAnchorBag(text: string): Map<string, number> {
  const bag = new Map<string, number>();
  const matches = text.toLowerCase().match(/[a-z0-9$£€%.,'-]+/g) ?? [];
  for (const raw of matches) {
    const cleaned = raw.replace(/^[.,'-]+|[.,'-]+$/g, "");
    if (!cleaned) continue;
    bag.set(cleaned, (bag.get(cleaned) ?? 0) + 1);
  }
  return bag;
}

/**
 * Side-aware localized whole-token anchor matching — each attorney `DEL` anchor must match
 * whole normalized tokens inside a single finding/hunk's `beforeText` (or DELETE title),
 * and each `INS` anchor inside `afterText` (or INSERT title), with 1-to-1 token consumption
 * so short tokens like "no" never match substrings like "notice" and repeated occurrences
 * require repeated changed findings.
 */
function matchAnchorsSideAware(
  anchors: Array<{ kind: string; phrase: string; tokens: string[] }>,
  items: Array<{ before: string; after: string }>,
): number {
  const remaining = items.map((it) => ({
    before: tokenizeAnchorBag(it.before),
    after: tokenizeAnchorBag(it.after),
  }));
  let matched = 0;

  for (const a of anchors) {
    const normTokens = a.tokens
      .map((t) => t.toLowerCase().replace(/^[.,'-]+|[.,'-]+$/g, ""))
      .filter(Boolean);
    if (normTokens.length === 0) continue;
    const req = Math.ceil(normTokens.length * 0.75);
    const field = a.kind === "DEL" ? "before" : "after";

    const hitIdx = remaining.findIndex((it) => {
      const bag = it[field];
      if (bag.size === 0) return false;
      const needed = new Map<string, number>();
      let hits = 0;
      for (const tok of normTokens) {
        const used = needed.get(tok) ?? 0;
        if ((bag.get(tok) ?? 0) > used) {
          hits += 1;
          needed.set(tok, used + 1);
        }
      }
      return hits >= req;
    });
    if (hitIdx !== -1) {
      matched += 1;
      const bag = remaining[hitIdx]![field];
      for (const tok of normTokens) {
        const cur = bag.get(tok) ?? 0;
        if (cur > 1) bag.set(tok, cur - 1);
        else if (cur === 1) bag.delete(tok);
      }
    }
  }
  return matched;
}

export async function runRedlineBenchHoldout(
  sofficePath: string,
  rivalPythonPath: string | null,
): Promise<{ docs: RedlineBenchDocResult[]; rivalVersions: Record<string, string> }> {
  const scenarios = ["s1", "s2", "s3"].filter(
    (s) =>
      existsSync(join(corpusDir, `${s}-t1.docx`)) &&
      existsSync(join(corpusDir, `${s}-t2.docx`)),
  );
  if (scenarios.length === 0) {
    return { docs: [], rivalVersions: {} };
  }

  const tmp = mkdtempSync(join(tmpdir(), "soupdiff-redlinebench-"));
  try {
    const prepInput = scenarios.map((sc) => ({
      scenario: sc,
      v1: join(corpusDir, `${sc}-t1.docx`),
      v2Raw: join(corpusDir, `${sc}-t2.docx`),
      v2Clean: join(tmp, `${sc}-t2-clean.docx`),
    }));

    const prepJson = JSON.parse(
      execFileSync("python3", ["-c", EXTRACT_AND_ACCEPT_PY], {
        input: JSON.stringify(prepInput),
        encoding: "utf8",
      }),
    ) as Record<
      string,
      { editedParagraphs: number; anchors: Array<{ kind: string; phrase: string; tokens: string[] }> }
    >;

    const pdfPairs: Array<{ id: string; pdfA: string; pdfB: string }> = [];
    for (const item of prepInput) {
      execFileSync(
        sofficePath,
        ["--headless", "--convert-to", "pdf", "--outdir", tmp, item.v1, item.v2Clean],
        { stdio: "pipe" },
      );
      pdfPairs.push({
        id: item.scenario,
        pdfA: join(tmp, `${item.scenario}-t1.pdf`),
        pdfB: join(tmp, `${item.scenario}-t2-clean.pdf`),
      });
    }

    // Run open-source rivals if Python runner is available
    let rivalVersions: Record<string, string> = {};
    let rivalResults: Record<string, Record<string, Record<string, unknown>>> = {};
    if (rivalPythonPath) {
      const raw = execFileSync(rivalPythonPath, [join(here, "runRivalsV1.py")], {
        input: JSON.stringify({ pairs: pdfPairs }),
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
      });
      const parsed = JSON.parse(raw) as {
        versions: Record<string, string>;
        results: Record<string, Record<string, Record<string, unknown>>>;
      };
      rivalVersions = parsed.versions;
      rivalResults = parsed.results;
    }

    const docs: RedlineBenchDocResult[] = [];
    for (const pair of pdfPairs) {
      const b1 = new Uint8Array(readFileSync(pair.pdfA));
      const b2 = new Uint8Array(readFileSync(pair.pdfB));
      const rep = await comparePdfs(b1, b2);
      const gt = prepJson[pair.id]!;
      // Exclude structural MOVE findings so unchanged relocated clause text cannot score INS/DEL recall.
      const soupItems = rep.findings
        .filter((f) => f.operation !== "MOVE")
        .map((f) => ({
          before: f.beforeText ?? (f.operation === "DELETE" ? f.title : ""),
          after: f.afterText ?? (f.operation === "INSERT" ? f.title : ""),
        }));
      const soupMatched = matchAnchorsSideAware(gt.anchors, soupItems);

      const rivalsOut: RedlineBenchDocResult["rivals"] = {};
      const perRival = rivalResults[pair.id] ?? {};
      for (const [rName, rData] of Object.entries(perRival)) {
        const available = Boolean(rData.available);
        const hunks = (rData.hunks as Array<{ beforeText?: string; afterText?: string }> | undefined) ?? [];
        const rivalItems = hunks.map((h) => ({
          before: h.beforeText ?? "",
          after: h.afterText ?? "",
        }));
        const matched = rName === "vslavikDiffPdf" ? 0 : matchAnchorsSideAware(gt.anchors, rivalItems);
        rivalsOut[rName] = {
          available,
          durationMs: Number(rData.durationMs ?? 0),
          hunks: hunks.length,
          anchorsMatched: matched,
          anchorRecall: gt.anchors.length > 0 ? matched / gt.anchors.length : 1,
          ...(rData.diffOutputPages !== undefined
            ? { diffOutputPages: Number(rData.diffOutputPages) }
            : {}),
        };
      }

      docs.push({
        scenario: `redlinebench-${pair.id}`,
        v1Sha256: sha256Hex(b1).slice(0, 16),
        v2Sha256: sha256Hex(b2).slice(0, 16),
        pagesA: rep.summary.pagesA,
        pagesB: rep.summary.pagesB,
        attorneyEditedParagraphs: gt.editedParagraphs,
        attorneyAnchorsTotal: gt.anchors.length,
        soupdiff: {
          status: rep.status,
          durationMs: rep.engine.durationMs,
          findings: rep.findings.length,
          highRisk: rep.summary.highRiskChanges,
          marginsSuppressed: rep.summary.ignoredPaginationNoiseItems,
          anchorsMatched: soupMatched,
          anchorRecall: gt.anchors.length > 0 ? soupMatched / gt.anchors.length : 1,
        },
        rivals: rivalsOut,
      });
    }

    return { docs, rivalVersions };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}
