import type {
  LogicalDocument,
  ParagraphBlock,
  Rect,
  TableBlock,
  TableCell,
  TableRow,
} from "../../types/index.js";
import { openOoxmlArchive } from "../zipXml.js";

const CLAUSE_PREFIX_RE = /^\s*((?:§\s*)?\d+(?:\.\d+)*[A-Z]?\.?|\([a-z0-9]+\))\s+/;

type OrderedXmlNode = Record<string, unknown>;

function getTagName(node: OrderedXmlNode): string | undefined {
  for (const k of Object.keys(node)) {
    if (k !== ":@" && k !== "#text") return k;
  }
  return undefined;
}

function getChildren(node: OrderedXmlNode, tag: string): OrderedXmlNode[] {
  const v = node[tag];
  return Array.isArray(v) ? (v as OrderedXmlNode[]) : [];
}

/**
 * Recursively collects text inside a Word paragraph or table cell while respecting
 * native Word Track Changes (`w:ins` / `w:del`) according to `mode`:
 * - `"accept"` (default): includes `w:ins`, omits `w:del` (matches clean accepted draft).
 * - `"reject"`: includes `w:del`, omits `w:ins` (matches original pre-markup draft).
 */
function extractWordRunText(nodes: OrderedXmlNode[], mode: "accept" | "reject"): string {
  let out = "";
  for (const n of nodes) {
    if (typeof n["#text"] === "string") {
      out += n["#text"];
      continue;
    }
    const tag = getTagName(n);
    if (!tag) continue;
    if (tag === "w:del" || tag === "w:moveFrom") {
      if (mode === "reject") {
        out += extractWordRunText(getChildren(n, tag), mode);
      }
      continue;
    }
    if (tag === "w:ins" || tag === "w:moveTo") {
      if (mode === "accept") {
        out += extractWordRunText(getChildren(n, tag), mode);
      }
      continue;
    }
    if (tag === "w:tab" || tag === "w:br" || tag === "w:cr") {
      out += " ";
      continue;
    }
    if (tag === "w:t" || tag === "w:delText") {
      out += extractWordRunText(getChildren(n, tag), mode);
      continue;
    }
    if (
      tag === "w:r" ||
      tag === "w:hyperlink" ||
      tag === "w:smartTag" ||
      tag === "w:sdtContent" ||
      tag === "w:sdt"
    ) {
      out += extractWordRunText(getChildren(n, tag), mode);
    }
  }
  return out;
}

function syntheticRect(yCursor: number, height = 18): { pageIndex: number; rect: Rect } {
  const usableHeight = 720;
  const pageIndex = Math.floor(yCursor / usableHeight);
  const y0 = 48 + (yCursor % usableHeight);
  return {
    pageIndex,
    rect: { x0: 48, y0, x1: 547, y1: y0 + height },
  };
}

/**
 * Flattens container nodes (including body-level `w:sdt` -> `w:sdtContent` content controls,
 * `w:hdr`, `w:ftr`, and `w:footnote`) into ordered `w:p` and `w:tbl` elements so no clause
 * inside a content control, header, footer, or footnote is silently skipped (Astra #5).
 */
function collectBlockNodes(nodes: OrderedXmlNode[]): OrderedXmlNode[] {
  const out: OrderedXmlNode[] = [];
  for (const node of nodes) {
    const tag = getTagName(node);
    if (!tag) continue;
    if (tag === "w:p" || tag === "w:tbl") {
      out.push(node);
    } else if (tag === "w:sdt" || tag === "w:sdtContent" || tag === "w:footnote" || tag === "w:endnote" || tag === "w:hdr" || tag === "w:ftr") {
      out.push(...collectBlockNodes(getChildren(node, tag)));
    }
  }
  return out;
}

export interface DocxExtractionResult {
  document: LogicalDocument;
  /** Uncompared non-text parts present in the archive (e.g. embedded images) so coverage stays fail-closed. */
  uncoveredMediaCount: number;
}

/**
 * Extracts a Word `.docx` OOXML archive directly into soupdiff's canonical `LogicalDocument`
 * (`ParagraphBlock[]` + `TableBlock[]` with `headerRow`), covering body paragraphs, body-level
 * content controls (`w:sdt`), tables, headers, footers, and footnotes/endnotes.
 */
export function extractDocxWithMeta(
  bytes: Uint8Array,
  options: { trackedChangesMode?: "accept" | "reject" } = {},
): DocxExtractionResult {
  const mode = options.trackedChangesMode ?? "accept";
  const archive = openOoxmlArchive(bytes);
  const ordered = archive.readOrderedXml("word/document.xml");
  if (!ordered || ordered.length === 0) {
    throw new Error("Invalid .docx archive: missing word/document.xml");
  }

  let bodyChildren: OrderedXmlNode[] = [];
  for (const root of ordered) {
    const docNode = root as OrderedXmlNode;
    if ("w:document" in docNode) {
      for (const child of getChildren(docNode, "w:document")) {
        if ("w:body" in child) {
          bodyChildren = getChildren(child, "w:body");
        }
      }
    }
  }

  const allBlocks: Array<{ node: OrderedXmlNode; sourceLabel?: string }> = [];

  // 1. Word headers (`word/header*.xml`)
  for (const hdrPath of archive.list("word/header").filter((p) => p.endsWith(".xml"))) {
    const hdrXml = archive.readOrderedXml(hdrPath) as OrderedXmlNode[] | undefined;
    if (hdrXml) {
      for (const b of collectBlockNodes(hdrXml)) allBlocks.push({ node: b, sourceLabel: "Header" });
    }
  }

  // 2. Main body (recursing into w:sdt content controls!)
  for (const b of collectBlockNodes(bodyChildren)) {
    allBlocks.push({ node: b });
  }

  // 3. Footnotes & endnotes (`word/footnotes.xml`, `word/endnotes.xml`)
  for (const extraPath of ["word/footnotes.xml", "word/endnotes.xml"]) {
    const extraXml = archive.readOrderedXml(extraPath) as OrderedXmlNode[] | undefined;
    if (!extraXml) continue;
    for (const root of extraXml) {
      const rootTag = getTagName(root);
      if (!rootTag) continue;
      for (const child of getChildren(root, rootTag)) {
        const attrs = (child[":@"] ?? {}) as Record<string, string | undefined>;
        // Skip Word's built-in separator / continuationSeparator footnotes (id <= 0).
        const noteId = Number(attrs["@_w:id"] ?? 1);
        if (Number.isFinite(noteId) && noteId <= 0) continue;
        for (const b of collectBlockNodes([child])) {
          allBlocks.push({ node: b, sourceLabel: "Footnote" });
        }
      }
    }
  }

  // 4. Word footers (`word/footer*.xml`)
  for (const ftrPath of archive.list("word/footer").filter((p) => p.endsWith(".xml"))) {
    const ftrXml = archive.readOrderedXml(ftrPath) as OrderedXmlNode[] | undefined;
    if (ftrXml) {
      for (const b of collectBlockNodes(ftrXml)) allBlocks.push({ node: b, sourceLabel: "Footer" });
    }
  }

  const paragraphs: ParagraphBlock[] = [];
  const tables: TableBlock[] = [];
  let yCursor = 0;
  let paraSeq = 0;
  let tableSeq = 0;
  let lastHeading: string | undefined;

  for (const { node, sourceLabel } of allBlocks) {
    const tag = getTagName(node);
    if (tag === "w:p") {
      const rawText = extractWordRunText(getChildren(node, "w:p"), mode)
        .replace(/\s+/g, " ")
        .trim();
      if (!rawText) continue;

      paraSeq += 1;
      const pos = syntheticRect(yCursor, 20);
      yCursor += 28;
      const prefixMatch = CLAUSE_PREFIX_RE.exec(rawText);
      const headingPrefix = prefixMatch?.[1]?.replace(/\.$/, "") ?? sourceLabel;
      if (rawText.length <= 80 && !sourceLabel) lastHeading = rawText;

      paragraphs.push({
        kind: "paragraph",
        id: `DP-${paraSeq}`,
        headingPrefix,
        text: rawText,
        spans: [
          {
            pageIndex: pos.pageIndex,
            rect: pos.rect,
            startChar: 0,
            endChar: rawText.length,
            charOffsets: [pos.rect.x0, pos.rect.x1],
          },
        ],
        pageRange: [pos.pageIndex, pos.pageIndex],
      });
    } else if (tag === "w:tbl") {
      const tblChildren = getChildren(node, "w:tbl");
      const rawRows: TableRow[] = [];
      for (const rowNode of tblChildren) {
        if (getTagName(rowNode) !== "w:tr") continue;
        const trChildren = getChildren(rowNode, "w:tr");
        const cellsText: string[] = [];
        for (const cellNode of trChildren) {
          if (getTagName(cellNode) !== "w:tc") continue;
          const pTexts: string[] = [];
          for (const tcChild of collectBlockNodes(getChildren(cellNode, "w:tc"))) {
            if (getTagName(tcChild) === "w:p") {
              const t = extractWordRunText(getChildren(tcChild, "w:p"), mode)
                .replace(/\s+/g, " ")
                .trim();
              if (t) pTexts.push(t);
            }
          }
          cellsText.push(pTexts.join(" "));
        }
        if (cellsText.length === 0) continue;

        const rowPos = syntheticRect(yCursor, 20);
        yCursor += 24;
        const colW = (rowPos.rect.x1 - rowPos.rect.x0) / Math.max(1, cellsText.length);
        const cells: TableCell[] = cellsText.map((text, ci) => {
          const x0 = rowPos.rect.x0 + ci * colW;
          const x1 = x0 + colW;
          const rect: Rect = { x0, y0: rowPos.rect.y0, x1, y1: rowPos.rect.y1 };
          return {
            colIndex: ci,
            colHeader: `Column ${ci + 1}`,
            text,
            spans: [{ pageIndex: rowPos.pageIndex, rect, startChar: 0, endChar: text.length, charOffsets: [x0, x1] }],
            rect,
            pageIndex: rowPos.pageIndex,
          };
        });
        const firstNonEmpty = cells.find((c) => c.text.length > 0)?.text ?? "";
        rawRows.push({
          rowKey: firstNonEmpty.toLowerCase().replace(/\s+/g, " "),
          cells,
          pageIndex: rowPos.pageIndex,
          rect: rowPos.rect,
        });
      }

      if (rawRows.length > 0) {
        tableSeq += 1;
        const headerRow = rawRows[0]!;
        const headers = headerRow.cells.map((c, ci) => c.text || `Column ${ci + 1}`);
        headerRow.cells.forEach((c, ci) => {
          c.colHeader = headers[ci]!;
        });
        const dataRows = rawRows.slice(1).map((r) => ({
          ...r,
          cells: r.cells.map((c, ci) => ({ ...c, colHeader: headers[ci] ?? `Column ${ci + 1}` })),
        }));
        const firstPage = headerRow.pageIndex;
        const lastPage = dataRows[dataRows.length - 1]?.pageIndex ?? firstPage;
        tables.push({
          kind: "table",
          id: `DT-${tableSeq}`,
          title: lastHeading,
          headers,
          headerRow,
          rows: dataRows,
          pageRange: [firstPage, lastPage],
        });
      }
    }
  }

  const maxPage = Math.max(
    1,
    ...paragraphs.map((p) => p.pageRange[1] + 1),
    ...tables.map((t) => t.pageRange[1] + 1),
  );

  const uncoveredMediaCount = archive.list("word/media/").length;

  return {
    document: {
      pagesCount: maxPage,
      blocks: [...paragraphs, ...tables],
      ignoredPaginationNoiseItems: 0,
    },
    uncoveredMediaCount,
  };
}

export function extractDocxLogicalDocument(
  bytes: Uint8Array,
  options: { trackedChangesMode?: "accept" | "reject" } = {},
): LogicalDocument {
  return extractDocxWithMeta(bytes, options).document;
}
