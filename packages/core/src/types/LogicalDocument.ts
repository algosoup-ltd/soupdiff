import type { Rect } from "./PageGeometry.js";

export interface TextSpanRef {
  pageIndex: number;
  rect: Rect;
  /** Offset inside parent block or cell normalised text. */
  startChar: number;
  endChar: number;
  /** Per-character x-coordinates aligned with text slice for tight token boxes. */
  charOffsets: number[];
}

export interface ParagraphBlock {
  kind: "paragraph";
  id: string;
  /** Optional clause or section prefix like "6.2" or "§4.2". */
  headingPrefix?: string;
  text: string;
  spans: TextSpanRef[];
  pageRange: [number, number];
}

export interface TableCell {
  colIndex: number;
  colHeader: string;
  text: string;
  spans: TextSpanRef[];
  rect: Rect;
  pageIndex: number;
}

export interface TableRow {
  rowKey: string;
  cells: TableCell[];
  pageIndex: number;
  rect: Rect;
}

export interface TableBlock {
  kind: "table";
  id: string;
  title?: string;
  headers: string[];
  /** Preserves full header cell geometry so header edits (e.g. USD->EUR) and headerless split continuations never lose data. */
  headerRow?: TableRow;
  rows: TableRow[];
  pageRange: [number, number];
}

export type LogicalBlock = ParagraphBlock | TableBlock;

export interface LogicalDocument {
  pagesCount: number;
  blocks: LogicalBlock[];
  ignoredPaginationNoiseItems: number;
}
