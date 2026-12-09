import { sha256Hex } from "../../crypto/sha256.js";
import type { Rect, TableBlock, TableCell, TableRow } from "../../types/index.js";
import { openOoxmlArchive, parseRelationships, type OoxmlArchive } from "../zipXml.js";

const EMU_PER_PT = 12700;

export interface SlideBulletLine {
  level: number;
  text: string;
}

export interface SlideShapeModel {
  id: string;
  name: string;
  placeholderType?: string;
  rect: Rect;
  lines: SlideBulletLine[];
  text: string;
}

export interface SlideChartModel {
  id: string;
  title?: string;
  table: TableBlock;
}

export interface SlideMediaRef {
  path: string;
  sha256: string;
  byteLength: number;
}

export interface SlideModel {
  slideNumber: number; // 1-based presentation order
  slideId: string;
  slidePartPath: string;
  widthPt: number;
  heightPt: number;
  title: string;
  shapes: SlideShapeModel[];
  tables: TableBlock[];
  charts: SlideChartModel[];
  notes: string;
  media: SlideMediaRef[];
  /** Canonical hashes of non-text drawing geometry (arrows, connectors, textless shapes, picture transforms). */
  nonTextDrawings: string[];
  /** Canonical normalized full text (title + shapes + tables + charts + notes) for alignment. */
  fullText: string;
  fingerprint: string;
}

export interface SlideDeckModel {
  widthPt: number;
  heightPt: number;
  slides: SlideModel[];
}

function asArray<T>(val: T | T[] | undefined): T[] {
  if (val === undefined || val === null) return [];
  return Array.isArray(val) ? val : [val];
}

function extractTextFromNode(node: unknown): string {
  if (typeof node === "string") return node;
  if (typeof node === "number") return String(node);
  if (!node || typeof node !== "object") return "";
  if (Array.isArray(node)) return node.map(extractTextFromNode).join("");
  const rec = node as Record<string, unknown>;
  if ("#text" in rec && typeof rec["#text"] === "string") return rec["#text"];
  let out = "";
  for (const [k, v] of Object.entries(rec)) {
    if (k.startsWith("@_")) continue;
    out += extractTextFromNode(v);
  }
  return out;
}

function extractParagraphsFromTxBody(txBody: unknown): SlideBulletLine[] {
  if (!txBody || typeof txBody !== "object") return [];
  const body = txBody as Record<string, unknown>;
  const paras = asArray(body["a:p"]);
  const lines: SlideBulletLine[] = [];
  for (const p of paras) {
    if (!p || typeof p !== "object") continue;
    const pRec = p as Record<string, unknown>;
    const pPr = pRec["a:pPr"] as Record<string, unknown> | undefined;
    const level = Number(pPr?.["@_lvl"] ?? 0) || 0;

    const pieces: string[] = [];
    for (const r of asArray(pRec["a:r"])) {
      const rRec = r as Record<string, unknown> | undefined;
      if (rRec && "a:t" in rRec) {
        pieces.push(extractTextFromNode(rRec["a:t"]));
      }
    }
    for (const fld of asArray(pRec["a:fld"])) {
      const fRec = fld as Record<string, unknown> | undefined;
      if (fRec && "a:t" in fRec) {
        pieces.push(extractTextFromNode(fRec["a:t"]));
      }
    }
    const text = pieces.join("").replace(/\s+/g, " ").trim();
    if (text) {
      lines.push({ level, text });
    }
  }
  return lines;
}

function parseXfrmRect(
  xfrm: unknown,
  offsetX = 0,
  offsetY = 0,
  scaleX = 1,
  scaleY = 1,
): Rect {
  const xRec = (xfrm ?? {}) as Record<string, unknown>;
  const off = (xRec["a:off"] ?? {}) as Record<string, unknown>;
  const ext = (xRec["a:ext"] ?? {}) as Record<string, unknown>;
  const x0 = offsetX + (Number(off["@_x"] ?? 0) / EMU_PER_PT) * scaleX;
  const y0 = offsetY + (Number(off["@_y"] ?? 0) / EMU_PER_PT) * scaleY;
  const w = Math.max(10, (Number(ext["@_cx"] ?? 0) / EMU_PER_PT) * scaleX);
  const h = Math.max(10, (Number(ext["@_cy"] ?? 0) / EMU_PER_PT) * scaleY);
  return { x0, y0, x1: x0 + w, y1: y0 + h };
}

function parsePptxTable(
  tblNode: Record<string, unknown>,
  tableRect: Rect,
  slideIdx0: number,
  tableId: string,
  title?: string,
): TableBlock | null {
  const trs = asArray(tblNode["a:tr"]);
  if (trs.length === 0) return null;

  const rowHeight = Math.max(14, (tableRect.y1 - tableRect.y0) / Math.max(1, trs.length));
  const rawRows: TableRow[] = [];

  trs.forEach((tr, ri) => {
    const trRec = (tr ?? {}) as Record<string, unknown>;
    const tcs = asArray(trRec["a:tc"]);
    if (tcs.length === 0) return;
    const colWidth = Math.max(20, (tableRect.x1 - tableRect.x0) / Math.max(1, tcs.length));
    const y0 = tableRect.y0 + ri * rowHeight;
    const y1 = y0 + rowHeight;

    const cells: TableCell[] = tcs.map((tc, ci) => {
      const tcRec = (tc ?? {}) as Record<string, unknown>;
      const lines = extractParagraphsFromTxBody(tcRec["a:txBody"]);
      const text = lines.map((l) => l.text).join(" ").trim();
      const x0 = tableRect.x0 + ci * colWidth;
      const x1 = x0 + colWidth;
      return {
        colIndex: ci,
        colHeader: `Column ${ci + 1}`,
        text,
        spans: [
          {
            pageIndex: slideIdx0,
            rect: { x0, y0, x1, y1 },
            startChar: 0,
            endChar: text.length,
            charOffsets: [x0, x1],
          },
        ],
        rect: { x0, y0, x1, y1 },
        pageIndex: slideIdx0,
      };
    });

    const firstNonEmpty = cells.find((c) => c.text.length > 0)?.text ?? "";
    rawRows.push({
      rowKey: firstNonEmpty.toLowerCase().replace(/\s+/g, " "),
      cells,
      pageIndex: slideIdx0,
      rect: { x0: tableRect.x0, y0, x1: tableRect.x1, y1 },
    });
  });

  if (rawRows.length === 0) return null;
  const headerRow = rawRows[0]!;
  const headers = headerRow.cells.map((c, ci) => c.text || `Column ${ci + 1}`);
  headerRow.cells.forEach((c, ci) => {
    c.colHeader = headers[ci]!;
  });

  const dataRows = rawRows.slice(1).map((r) => ({
    ...r,
    cells: r.cells.map((c, ci) => ({ ...c, colHeader: headers[ci] ?? `Column ${ci + 1}` })),
  }));

  return {
    kind: "table",
    id: tableId,
    title,
    headers,
    headerRow,
    rows: dataRows,
    pageRange: [slideIdx0, slideIdx0],
  };
}

function parseChartPart(
  archive: OoxmlArchive,
  chartPartPath: string,
  slideIdx0: number,
  chartRect: Rect,
  chartId: string,
): SlideChartModel | null {
  const xml = archive.readXml(chartPartPath) as Record<string, unknown> | undefined;
  const chartSpace = xml?.["c:chartSpace"] as Record<string, unknown> | undefined;
  const chart = chartSpace?.["c:chart"] as Record<string, unknown> | undefined;
  if (!chart) return null;

  const titleText = extractTextFromNode(chart["c:title"]).replace(/\s+/g, " ").trim() || undefined;
  const plotArea = chart["c:plotArea"] as Record<string, unknown> | undefined;
  if (!plotArea) return null;

  // Collect all `c:ser` series nodes across barChart, lineChart, pieChart, areaChart, scatterChart, etc.
  const seriesNodes: Record<string, unknown>[] = [];
  for (const [k, v] of Object.entries(plotArea)) {
    if (!k.endsWith("Chart")) continue;
    for (const chartObj of asArray(v)) {
      if (!chartObj || typeof chartObj !== "object") continue;
      for (const ser of asArray((chartObj as Record<string, unknown>)["c:ser"])) {
        if (ser && typeof ser === "object") seriesNodes.push(ser as Record<string, unknown>);
      }
    }
  }
  if (seriesNodes.length === 0) return null;

  // Build canonical rows: Series | Category -> Value
  const categories: string[] = [];
  const seriesData: Array<{ name: string; values: string[] }> = [];

  for (let si = 0; si < seriesNodes.length; si++) {
    const ser = seriesNodes[si]!;
    const tx = ser["c:tx"] as Record<string, unknown> | undefined;
    const serName =
      extractTextFromNode(tx?.["c:v"] ?? (tx?.["c:strRef"] as Record<string, unknown> | undefined)?.["c:strCache"])
        .replace(/\s+/g, " ")
        .trim() || `Series ${si + 1}`;

    const catNode = ser["c:cat"] as Record<string, unknown> | undefined;
    const strCache = (catNode?.["c:strRef"] as Record<string, unknown> | undefined)?.["c:strCache"] ??
      catNode?.["c:strLit"] ??
      (catNode?.["c:numRef"] as Record<string, unknown> | undefined)?.["c:numCache"];
    const pts = asArray((strCache as Record<string, unknown> | undefined)?.["c:pt"]);
    if (categories.length === 0 && pts.length > 0) {
      for (const pt of pts) {
        categories.push(extractTextFromNode((pt as Record<string, unknown>)["c:v"]).trim());
      }
    }

    const valNode = ser["c:val"] as Record<string, unknown> | undefined;
    const numCache = (valNode?.["c:numRef"] as Record<string, unknown> | undefined)?.["c:numCache"] ??
      valNode?.["c:numLit"];
    const vPts = asArray((numCache as Record<string, unknown> | undefined)?.["c:pt"]);
    const values = vPts.map((pt) => extractTextFromNode((pt as Record<string, unknown>)["c:v"]).trim());
    seriesData.push({ name: serName, values });
  }

  const maxLen = Math.max(categories.length, ...seriesData.map((s) => s.values.length));
  const headers = ["Series", ...Array.from({ length: maxLen }, (_, i) => categories[i] || `Point ${i + 1}`)];

  const makeCell = (colIndex: number, colHeader: string, text: string): TableCell => ({
    colIndex,
    colHeader,
    text,
    spans: [{ pageIndex: slideIdx0, rect: chartRect, startChar: 0, endChar: text.length, charOffsets: [chartRect.x0, chartRect.x1] }],
    rect: chartRect,
    pageIndex: slideIdx0,
  });

  const headerRow: TableRow = {
    rowKey: "series",
    cells: headers.map((h, ci) => makeCell(ci, h, h)),
    pageIndex: slideIdx0,
    rect: chartRect,
  };

  const rows: TableRow[] = seriesData.map((s) => {
    const cells = [
      makeCell(0, "Series", s.name),
      ...Array.from({ length: maxLen }, (_, i) => makeCell(i + 1, headers[i + 1]!, s.values[i] ?? "")),
    ];
    return {
      rowKey: s.name.toLowerCase(),
      cells,
      pageIndex: slideIdx0,
      rect: chartRect,
    };
  });

  return {
    id: chartId,
    title: titleText,
    table: {
      kind: "table",
      id: chartId,
      title: titleText ? `Chart: ${titleText}` : `Chart ${chartId}`,
      headers,
      headerRow,
      rows,
      pageRange: [slideIdx0, slideIdx0],
    },
  };
}

/**
 * Extracts slides, shapes, bullet hierarchies, tables, embedded chart data, speaker notes,
 * and media hashes from a `.pptx` OOXML archive 100% locally in Browser or Node.js.
 */
export function extractPptxDeck(bytes: Uint8Array): SlideDeckModel {
  const archive = openOoxmlArchive(bytes);
  const presXml = archive.readXml("ppt/presentation.xml") as Record<string, unknown> | undefined;
  const pres = presXml?.["p:presentation"] as Record<string, unknown> | undefined;
  if (!pres) {
    throw new Error("Invalid .pptx archive: missing ppt/presentation.xml");
  }

  const sldSz = (pres["p:sldSz"] ?? {}) as Record<string, unknown>;
  const widthPt = Math.round((Number(sldSz["@_cx"] ?? 12192000) / EMU_PER_PT) * 10) / 10;
  const heightPt = Math.round((Number(sldSz["@_cy"] ?? 6858000) / EMU_PER_PT) * 10) / 10;

  const presRels = parseRelationships(archive, "ppt/presentation.xml");
  const sldIdLst = (pres["p:sldIdLst"] ?? {}) as Record<string, unknown>;
  const sldIds = asArray(sldIdLst["p:sldId"]);

  const slides: SlideModel[] = [];

  for (let i = 0; i < sldIds.length; i++) {
    const sldEntry = sldIds[i] as Record<string, string | undefined>;
    const rId = sldEntry["@_r:id"];
    const slideId = String(sldEntry["@_id"] ?? i + 1);
    if (!rId) continue;
    const rel = presRels.get(rId);
    if (!rel) continue;

    const slidePartPath = rel.target;
    const slideXml = archive.readXml(slidePartPath) as Record<string, unknown> | undefined;
    const sld = slideXml?.["p:sld"] as Record<string, unknown> | undefined;
    const cSld = sld?.["p:cSld"] as Record<string, unknown> | undefined;
    const spTree = cSld?.["p:spTree"] as Record<string, unknown> | undefined;
    const slideRels = parseRelationships(archive, slidePartPath);

    const shapes: SlideShapeModel[] = [];
    const tables: TableBlock[] = [];
    const charts: SlideChartModel[] = [];
    const nonTextDrawings: string[] = [];
    let tableSeq = 0;
    let chartSeq = 0;

    const visitTree = (
      container: Record<string, unknown> | undefined,
      offX = 0,
      offY = 0,
      scX = 1,
      scY = 1,
    ) => {
      if (!container) return;

      for (const sp of asArray(container["p:sp"])) {
        const spRec = (sp ?? {}) as Record<string, unknown>;
        const nvSpPr = spRec["p:nvSpPr"] as Record<string, unknown> | undefined;
        const cNvPr = nvSpPr?.["p:cNvPr"] as Record<string, unknown> | undefined;
        const nvPr = nvSpPr?.["p:nvPr"] as Record<string, unknown> | undefined;
        const ph = nvPr?.["p:ph"] as Record<string, string | undefined> | undefined;
        const phType = ph?.["@_type"];

        // Ignore pure slide-number placeholders so inserting a slide never marks every slide modified.
        if (phType === "sldNum") continue;

        const spPr = spRec["p:spPr"] as Record<string, unknown> | undefined;
        const rect = parseXfrmRect(spPr?.["a:xfrm"], offX, offY, scX, scY);
        const lines = extractParagraphsFromTxBody(spRec["p:txBody"]);
        const text = lines.map((l) => l.text).join("\n").trim();
        if (!text) {
          // Astra #4: Record textless drawing/diagram geometry (boxes, callouts, freeforms) so
          // slide deduplication never silently discards a distinct diagram step.
          const geomSig = JSON.stringify({
            kind: "sp",
            rect: [Math.round(rect.x0), Math.round(rect.y0), Math.round(rect.x1), Math.round(rect.y1)],
            prstGeom: spPr?.["a:prstGeom"] ?? null,
            custGeom: spPr?.["a:custGeom"] ?? null,
            solidFill: spPr?.["a:solidFill"] ?? null,
            ln: spPr?.["a:ln"] ?? null,
          });
          nonTextDrawings.push(sha256Hex(geomSig).slice(0, 16));
          continue;
        }

        shapes.push({
          id: String(cNvPr?.["@_id"] ?? shapes.length + 1),
          name: String(cNvPr?.["@_name"] ?? `Shape ${shapes.length + 1}`),
          placeholderType: phType,
          rect,
          lines,
          text,
        });
      }

      // Astra #4: Record native arrows & connectors (p:cxnSp) and picture placements (p:pic).
      for (const cxn of asArray(container["p:cxnSp"])) {
        const cxnRec = (cxn ?? {}) as Record<string, unknown>;
        const spPr = cxnRec["p:spPr"] as Record<string, unknown> | undefined;
        const rect = parseXfrmRect(spPr?.["a:xfrm"], offX, offY, scX, scY);
        const sig = JSON.stringify({
          kind: "cxnSp",
          rect: [Math.round(rect.x0), Math.round(rect.y0), Math.round(rect.x1), Math.round(rect.y1)],
          prstGeom: spPr?.["a:prstGeom"] ?? null,
          ln: spPr?.["a:ln"] ?? null,
        });
        nonTextDrawings.push(sha256Hex(sig).slice(0, 16));
      }

      for (const pic of asArray(container["p:pic"])) {
        const picRec = (pic ?? {}) as Record<string, unknown>;
        const spPr = picRec["p:spPr"] as Record<string, unknown> | undefined;
        const rect = parseXfrmRect(spPr?.["a:xfrm"], offX, offY, scX, scY);
        const blipFill = picRec["p:blipFill"] as Record<string, unknown> | undefined;
        const blip = blipFill?.["a:blip"] as Record<string, string | undefined> | undefined;
        const embedId = blip?.["@_r:embed"];
        const target = embedId ? slideRels.get(embedId)?.target : undefined;
        const rawBytes = target ? archive.files[target.replace(/^\/+/, "")] : undefined;
        const sig = JSON.stringify({
          kind: "pic",
          rect: [Math.round(rect.x0), Math.round(rect.y0), Math.round(rect.x1), Math.round(rect.y1)],
          mediaHash: rawBytes ? sha256Hex(rawBytes).slice(0, 16) : embedId ?? "",
        });
        nonTextDrawings.push(sha256Hex(sig).slice(0, 16));
      }

      for (const gf of asArray(container["p:graphicFrame"])) {
        const gfRec = (gf ?? {}) as Record<string, unknown>;
        const nvGf = gfRec["p:nvGraphicFramePr"] as Record<string, unknown> | undefined;
        const cNvPr = nvGf?.["p:cNvPr"] as Record<string, unknown> | undefined;
        const gfName = String(cNvPr?.["@_name"] ?? "");
        const rect = parseXfrmRect(gfRec["p:xfrm"], offX, offY, scX, scY);
        const graphic = gfRec["a:graphic"] as Record<string, unknown> | undefined;
        const gData = graphic?.["a:graphicData"] as Record<string, unknown> | undefined;

        if (gData?.["a:tbl"]) {
          tableSeq += 1;
          const tbl = parsePptxTable(
            gData["a:tbl"] as Record<string, unknown>,
            rect,
            i,
            `S${i + 1}-T${tableSeq}`,
            gfName || undefined,
          );
          if (tbl) tables.push(tbl);
        }

        if (gData?.["c:chart"]) {
          const chartRef = gData["c:chart"] as Record<string, string | undefined>;
          const chartRId = chartRef["@_r:id"];
          const chartTarget = chartRId ? slideRels.get(chartRId)?.target : undefined;
          if (chartTarget) {
            chartSeq += 1;
            const parsedChart = parseChartPart(archive, chartTarget, i, rect, `S${i + 1}-C${chartSeq}`);
            if (parsedChart) charts.push(parsedChart);
          }
        }
      }

      // Recurse into grouped shapes (p:grpSp) preserving nested offsets.
      for (const grp of asArray(container["p:grpSp"])) {
        const grpRec = (grp ?? {}) as Record<string, unknown>;
        const grpSpPr = grpRec["p:grpSpPr"] as Record<string, unknown> | undefined;
        const xfrm = grpSpPr?.["a:xfrm"] as Record<string, unknown> | undefined;
        const off = (xfrm?.["a:off"] ?? {}) as Record<string, unknown>;
        const chOff = (xfrm?.["a:chOff"] ?? {}) as Record<string, unknown>;
        const nextOffX = offX + ((Number(off["@_x"] ?? 0) - Number(chOff["@_x"] ?? 0)) / EMU_PER_PT) * scX;
        const nextOffY = offY + ((Number(off["@_y"] ?? 0) - Number(chOff["@_y"] ?? 0)) / EMU_PER_PT) * scY;
        visitTree(grpRec, nextOffX, nextOffY, scX, scY);
      }
    };

    visitTree(spTree);

    // Speaker notes
    let notes = "";
    for (const relInfo of slideRels.values()) {
      if (relInfo.type.includes("/notesSlide")) {
        const notesXml = archive.readXml(relInfo.target) as Record<string, unknown> | undefined;
        const nSpTree = ((notesXml?.["p:notes"] as Record<string, unknown> | undefined)?.[
          "p:cSld"
        ] as Record<string, unknown> | undefined)?.["p:spTree"] as
          | Record<string, unknown>
          | undefined;
        const noteLines: string[] = [];
        for (const sp of asArray(nSpTree?.["p:sp"])) {
          const spRec = (sp ?? {}) as Record<string, unknown>;
          const ph = ((spRec["p:nvSpPr"] as Record<string, unknown> | undefined)?.[
            "p:nvPr"
          ] as Record<string, unknown> | undefined)?.["p:ph"] as
            | Record<string, string | undefined>
            | undefined;
          if (ph?.["@_type"] === "sldNum" || ph?.["@_type"] === "sldImg") continue;
          const extracted = extractParagraphsFromTxBody(spRec["p:txBody"]);
          for (const l of extracted) noteLines.push(l.text);
        }
        notes = noteLines.join("\n").trim();
      }
    }

    // Embedded media hashes
    const media: SlideMediaRef[] = [];
    for (const relInfo of slideRels.values()) {
      if (relInfo.type.includes("/image") || relInfo.target.startsWith("ppt/media/")) {
        const mediaBytes = archive.files[relInfo.target];
        if (mediaBytes) {
          media.push({
            path: relInfo.target,
            sha256: sha256Hex(mediaBytes),
            byteLength: mediaBytes.byteLength,
          });
        }
      }
    }
    media.sort((a, b) => a.path.localeCompare(b.path));

    // Title heuristic: explicit title/ctrTitle placeholder, else topmost short shape.
    const titleShape =
      shapes.find((s) => s.placeholderType === "title" || s.placeholderType === "ctrTitle") ??
      [...shapes].sort((a, b) => a.rect.y0 - b.rect.y0)[0];
    const title = titleShape?.lines[0]?.text ?? `Slide ${i + 1}`;

    const fullTextParts = [
      ...shapes.map((s) => s.text),
      ...tables.map((t) => [t.headers.join(" "), ...t.rows.map((r) => r.cells.map((c) => c.text).join(" "))].join("\n")),
      // Astra #10: Include chart category headers (e.g. FY2025 vs FY2026) in fullText & fingerprint!
      ...charts.map((c) =>
        [
          c.title ?? "",
          c.table.headers.join(" | "),
          ...c.table.rows.map((r) => r.cells.map((x) => x.text).join(" | ")),
        ].join("\n"),
      ),
      notes,
    ].filter(Boolean);
    const fullText = fullTextParts.join("\n").replace(/\s+/g, " ").trim();

    const fingerprint = sha256Hex(
      `${fullText.toLowerCase()}||${media.map((m) => m.sha256).join(",")}`,
    );

    slides.push({
      slideNumber: i + 1,
      slideId,
      slidePartPath,
      widthPt,
      heightPt,
      title,
      shapes,
      tables,
      charts,
      notes,
      media,
      nonTextDrawings,
      fullText,
      fingerprint,
    });
  }

  return { widthPt, heightPt, slides };
}
