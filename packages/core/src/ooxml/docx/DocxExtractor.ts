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
    if (tag === "w:del") {
      if (mode === "reject") {
        out += extractWordRunText(getChildren(n, tag), mode);
      }
      continue;
    }
    if (tag === "w:ins") {
      if (mode === "accept") {
        out += extractWordRunText(getChildren(n, tag), mode);
      }
      continue;
    }
    if (tag === "w:tab") {
      out += " ";
      continue;
    }
    if (tag === "w:br" || tag === "w:cr") {
      out += " ";
      continue;
    }
    if (tag === "w:t" || tag === "w:delText") {
      out += extractWordRunText(getChildren(n, tag), mode);
      continue;
    }
    if (tag === "w:r" || tag === "w:hyperlink" || tag === "w:smartTag" || tag === "w:sdtContent" || tag === "w:sdt") {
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
 * Extracts a Word `.docx` OOXML archive directly into soupdiff's canonical `LogicalDocument`
 * (`ParagraphBlock[]` + `TableBlock[]` with `headerRow`), enabling 100% zero-upload
 * `.docx ↔ .docx` AND cross-format `.docx ↔ .pdf` comparison in both Browser and Node.js.
 */
export function extractDocxLogicalDocument(
  bytes: Uint8Array,
  options: { trackedChangesMode?: "accept" | "reject" } = {},
): LogicalDocument {
  const mode = options.trackedChangesMode ?? "accept";
  const archive = openOoxmlArchive(bytes);
  const ordered = archive.readOrderedXml("word/document.xml");
  if (!ordered || ordered.length === 0) {
    throw new Error("Invalid .docx archive: missing word/document.xml");
  }

  // Locate w:document -> w:body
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

  const paragraphs: ParagraphBlock[] = [];
  const tables: TableBlock[] = [];
  let yCursor = 0;
  let paraSeq = 0;
  let tableSeq = 0;
  let lastHeading: string | undefined;

  for (const node of bodyChildren) {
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
      const headingPrefix = prefixMatch?.[1]?.replace(/\.$/, "");
      if (rawText.length <= 80) lastHeading = rawText;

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
          for (const tcChild of getChildren(cellNode, "w:tc")) {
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

  return {
    pagesCount: maxPage,
    blocks: [...paragraphs, ...tables],
    ignoredPaginationNoiseItems: 0,
  };
}
