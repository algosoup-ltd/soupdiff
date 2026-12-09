import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { XMLParser } from "fast-xml-parser";
import type { DocumentFormat } from "../types/index.js";

export interface OoxmlArchive {
  files: Record<string, Uint8Array>;
  readText(path: string): string | undefined;
  readXml(path: string): unknown | undefined;
  readOrderedXml(path: string): unknown[] | undefined;
  list(prefix?: string): string[];
}

const stdParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  textNodeName: "#text",
  parseTagValue: false,
  trimValues: false,
});

const orderedParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  textNodeName: "#text",
  parseTagValue: false,
  trimValues: false,
  preserveOrder: true,
});

export function openOoxmlArchive(bytes: Uint8Array): OoxmlArchive {
  const files = unzipSync(bytes);
  return {
    files,
    readText(path: string): string | undefined {
      const normalized = path.replace(/^\/+/, "");
      const entry = files[normalized];
      return entry ? strFromU8(entry) : undefined;
    },
    readXml(path: string): unknown | undefined {
      const txt = this.readText(path);
      return txt !== undefined ? stdParser.parse(txt) : undefined;
    },
    readOrderedXml(path: string): unknown[] | undefined {
      const txt = this.readText(path);
      if (txt === undefined) return undefined;
      const parsed = orderedParser.parse(txt);
      return Array.isArray(parsed) ? parsed : [];
    },
    list(prefix = ""): string[] {
      const normPrefix = prefix.replace(/^\/+/, "");
      return Object.keys(files)
        .filter((k) => k.startsWith(normPrefix))
        .sort();
    },
  };
}

export function repackOoxmlArchive(files: Record<string, Uint8Array>): Uint8Array {
  return zipSync(files, { level: 6 });
}

export function encodeUtf8(text: string): Uint8Array {
  return strToU8(text);
}

/**
 * Resolves an OOXML relationship target relative to the source part directory
 * (e.g. `ppt/slides/slide1.xml` + `../notesSlides/notesSlide1.xml` -> `ppt/notesSlides/notesSlide1.xml`).
 */
export function resolveOoxmlTarget(sourcePartPath: string, target: string): string {
  if (target.startsWith("/")) return target.replace(/^\/+/, "");
  const baseParts = sourcePartPath.split("/").slice(0, -1);
  for (const seg of target.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") {
      baseParts.pop();
    } else {
      baseParts.push(seg);
    }
  }
  return baseParts.join("/");
}

/**
 * Parses an OOXML `.rels` XML file into `{ rId -> { type, target } }`.
 */
export function parseRelationships(
  archive: OoxmlArchive,
  sourcePartPath: string,
): Map<string, { type: string; target: string }> {
  const parts = sourcePartPath.split("/");
  const fileName = parts.pop() ?? "";
  const relsPath = [...parts, "_rels", `${fileName}.rels`].filter(Boolean).join("/");
  const parsed = archive.readXml(relsPath) as
    | { Relationships?: { Relationship?: unknown } }
    | undefined;
  const map = new Map<string, { type: string; target: string }>();
  const rawRels = parsed?.Relationships?.Relationship;
  if (!rawRels) return map;
  const arr = Array.isArray(rawRels) ? rawRels : [rawRels];
  for (const r of arr) {
    const rec = r as Record<string, string | undefined>;
    const id = rec["@_Id"];
    const type = rec["@_Type"] ?? "";
    const target = rec["@_Target"];
    if (id && target) {
      map.set(id, { type, target: resolveOoxmlTarget(sourcePartPath, target) });
    }
  }
  return map;
}

/**
 * Detects PDF vs PPTX vs DOCX strictly from magic bytes & OOXML ZIP structure.
 */
export function detectDocumentFormat(bytes: Uint8Array): DocumentFormat | null {
  if (bytes.byteLength >= 5) {
    // %PDF- anywhere in first 1024 bytes (per PDF spec).
    const head = strFromU8(bytes.subarray(0, Math.min(1024, bytes.byteLength)), true);
    if (head.includes("%PDF-")) return "pdf";
  }
  // ZIP local file header PK\x03\x04
  if (bytes.byteLength >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04) {
    try {
      const files = unzipSync(bytes);
      if (files["ppt/presentation.xml"]) return "pptx";
      if (files["word/document.xml"]) return "docx";
    } catch {
      return null;
    }
  }
  return null;
}
