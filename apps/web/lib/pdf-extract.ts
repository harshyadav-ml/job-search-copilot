/**
 * apps/web/lib/pdf-extract.ts
 *
 * Pure-Node PDF text extraction using true CTM * Tm page coordinates:
 * - Decompresses FlateDecode streams via node:zlib
 * - Decodes /ToUnicode CMaps (beginbfchar / beginbfrange) for FlowCV / Skia / Firefox / Chrome PDFs
 * - Tracks graphics state (q/Q/cm), font size (Tf), text matrices (Tm/Td/TD/T*),
 *   and TJ kerning offsets to reconstruct visual rows by (Y, X) coordinates
 *   without inserting spaces between individual characters or breaking words across BT..ET blocks.
 */

import zlib from "node:zlib";

interface CMap {
  single: Map<string, string>;
  ranges: Array<{ start: number; end: number; destStart: number; bytes: number }>;
}

type Matrix6 = [number, number, number, number, number, number];

function mulMatrix(m1: Matrix6, m2: Matrix6): Matrix6 {
  const [a1, b1, c1, d1, e1, f1] = m1;
  const [a2, b2, c2, d2, e2, f2] = m2;
  return [
    a1 * a2 + b1 * c2,
    a1 * b2 + b1 * d2,
    c1 * a2 + d1 * c2,
    c1 * b2 + d1 * d2,
    e1 * a2 + f1 * c2 + e2,
    e1 * b2 + f1 * d2 + f2,
  ];
}

function applyPoint(m: Matrix6, x: number, y: number): { x: number; y: number } {
  return {
    x: m[0] * x + m[2] * y + m[4],
    y: m[1] * x + m[3] * y + m[5],
  };
}

/**
 * Checks whether a resume string contains raw PDF binary structure, replacement
 * characters (\uFFFD), null bytes, binary stream noise, or severe per-character spacing.
 */
export function isCorruptOrBinaryResume(text: string | null | undefined): boolean {
  if (!text || typeof text !== "string") return true;
  const trimmed = text.trim();
  if (!trimmed) return true;

  if (trimmed.startsWith("%PDF-") || /^%PDF-\d\.\d/.test(trimmed)) return true;
  if (trimmed.includes("\u0000")) return true;

  const replacementCount = (trimmed.match(/\uFFFD/g) || []).length;
  if (replacementCount >= 3 || replacementCount / trimmed.length > 0.01) return true;

  const pdfMarkers = ["/FlateDecode", "/Type /Page", "endobj", "endstream", "/ToUnicode", "xref"];
  let markerHits = 0;
  for (const m of pdfMarkers) {
    if (trimmed.includes(m)) markerHits++;
  }
  if (markerHits >= 2) return true;

  // Reject excessive control characters / unreadable symbols
  const printableChars = trimmed.replace(/[^\x20-\x7E\n\r\t\u00A0-\u024F\u2010-\u2027]/g, "").length;
  if (printableChars / trimmed.length < 0.75) return true;

  // Detect severe single-character spacing corruption (e.g., "H a r s h Y a d a v")
  const tokens = trimmed.slice(0, 600).split(/\s+/).filter(Boolean);
  if (tokens.length >= 16) {
    const singleCharLetters = tokens.filter((t) => /^[a-zA-Z]$/.test(t)).length;
    if (singleCharLetters / tokens.length > 0.55) return true;
  }

  return false;
}

function decodeHexToUtf16OrAscii(hex: string): string {
  const clean = hex.replace(/\s+/g, "");
  if (!clean) return "";
  if (clean.length === 4) {
    const code = parseInt(clean, 16);
    if (code > 0) return String.fromCharCode(code);
  }
  let out = "";
  const step = clean.length % 4 === 0 ? 4 : 2;
  for (let i = 0; i < clean.length; i += step) {
    const code = parseInt(clean.slice(i, i + step), 16);
    if (!Number.isNaN(code) && code >= 0x20) {
      out += String.fromCharCode(code);
    }
  }
  return out;
}

function parseToUnicodeCMap(cmapText: string): CMap {
  const single = new Map<string, string>();
  const ranges: Array<{ start: number; end: number; destStart: number; bytes: number }> = [];

  const bfcharRegex = /beginbfchar\s*([\s\S]*?)endbfchar/g;
  let m: RegExpExecArray | null;
  while ((m = bfcharRegex.exec(cmapText)) !== null) {
    const pairRegex = /<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g;
    let pm: RegExpExecArray | null;
    while ((pm = pairRegex.exec(m[1])) !== null) {
      const src = pm[1].toUpperCase();
      const dst = decodeHexToUtf16OrAscii(pm[2]);
      if (dst) single.set(src, dst);
    }
  }

  const bfrangeRegex = /beginbfrange\s*([\s\S]*?)endbfrange/g;
  while ((m = bfrangeRegex.exec(cmapText)) !== null) {
    const lines = m[1].split(/\r?\n/);
    for (const line of lines) {
      const simpleRange = line.match(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/);
      if (simpleRange) {
        const start = parseInt(simpleRange[1], 16);
        const end = parseInt(simpleRange[2], 16);
        const destStart = parseInt(simpleRange[3], 16);
        const hexLen = simpleRange[1].length;
        if (!Number.isNaN(start) && !Number.isNaN(end) && end >= start && end - start < 4096) {
          ranges.push({ start, end, destStart, bytes: hexLen });
        }
        continue;
      }
      const arrayRange = line.match(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*\[(.*?)\]/);
      if (arrayRange) {
        const start = parseInt(arrayRange[1], 16);
        const hexLen = arrayRange[1].length;
        const targets = arrayRange[3].match(/<([0-9a-fA-F]+)>/g) || [];
        targets.forEach((t, idx) => {
          const codeHex = (start + idx).toString(16).toUpperCase().padStart(hexLen, "0");
          single.set(codeHex, decodeHexToUtf16OrAscii(t.slice(1, -1)));
        });
      }
    }
  }

  return { single, ranges };
}

function decodeHexWithCMaps(hex: string, cmaps: CMap[]): string {
  const clean = hex.replace(/\s+/g, "").toUpperCase();
  if (!clean) return "";

  for (const step of [4, 2]) {
    if (clean.length % step !== 0) continue;
    let decoded = "";
    let matchedCount = 0;

    for (let i = 0; i < clean.length; i += step) {
      const chunk = clean.slice(i, i + step);
      let charOut: string | null = null;

      for (const cmap of cmaps) {
        if (cmap.single.has(chunk)) {
          charOut = cmap.single.get(chunk)!;
          break;
        }
        const val = parseInt(chunk, 16);
        for (const r of cmap.ranges) {
          if (r.bytes === step && val >= r.start && val <= r.end) {
            charOut = String.fromCharCode(r.destStart + (val - r.start));
            break;
          }
        }
        if (charOut !== null) break;
      }

      if (charOut !== null) {
        decoded += charOut;
        matchedCount++;
      } else {
        const code = parseInt(chunk, 16);
        if (code >= 0x20 && code <= 0x7e) {
          decoded += String.fromCharCode(code);
        }
      }
    }

    if (matchedCount > 0) {
      return decoded;
    }
  }

  let ascii = "";
  for (let i = 0; i + 1 < clean.length; i += 2) {
    const code = parseInt(clean.slice(i, i + 2), 16);
    if (code >= 0x20 && code <= 0x7e) ascii += String.fromCharCode(code);
  }
  return ascii;
}

function unescapePdfLiteral(str: string): string {
  let out = "";
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (ch === "\\" && i + 1 < str.length) {
      const next = str[++i];
      if (next === "n") out += "\n";
      else if (next === "r") out += "\r";
      else if (next === "t") out += "\t";
      else if (next === "b") out += "\b";
      else if (next === "f") out += "\f";
      else if (next === "(" || next === ")" || next === "\\") out += next;
      else if (/[0-7]/.test(next)) {
        const octMatch = str.slice(i, i + 3).match(/^[0-7]{1,3}/);
        if (octMatch) {
          out += String.fromCharCode(parseInt(octMatch[0], 8));
          i += octMatch[0].length - 1;
        }
      } else {
        out += next;
      }
    } else {
      out += ch;
    }
  }
  return out;
}

interface TextChunk {
  x: number;
  endX: number;
  y: number;
  fontSize: number;
  text: string;
}

function normalizeUnicodeLigatures(s: string): string {
  return s
    .replace(/\uFB00/g, "ff")
    .replace(/\uFB01/g, "fi")
    .replace(/\uFB02/g, "fl")
    .replace(/\uFB03/g, "ffi")
    .replace(/\uFB04/g, "ffl")
    .replace(/\u00A0/g, " ");
}

/**
 * Estimates horizontal advance width of a drawn string in glyph-width fractions
 * of fontSize so proportional fonts (Skia / FlowCV / Chrome) don't inject
 * false spaces after wide glyphs ('H', 'M', 'W', 'm', 'w') when positioned glyph-by-glyph.
 */
function estimateTextWidthFactor(text: string): number {
  let sum = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === " ") {
      sum += 0.28;
    } else if ("WM@%&".includes(ch)) {
      sum += 0.88;
    } else if ("mw".includes(ch) || (ch >= "A" && ch <= "Z" && ch !== "I")) {
      sum += 0.68;
    } else if ("fijltI.,:;|!/'\"()-".includes(ch)) {
      sum += 0.30;
    } else {
      sum += 0.54;
    }
  }
  return sum;
}

function extractChunksFromContentStream(streamText: string, cmaps: CMap[]): TextChunk[] {
  const chunks: TextChunk[] = [];
  const ctmStack: Matrix6[] = [];
  let ctm: Matrix6 = [1, 0, 0, 1, 0, 0];
  let tm: Matrix6 = [1, 0, 0, 1, 0, 0];
  let tlm: Matrix6 = [1, 0, 0, 1, 0, 0];
  let inText = false;
  let fontSize = 11;
  let leading = 14;

  // Tokenize PDF graphics & text operators chronologically across the page stream
  const opRegex =
    /(\[(?:[^()\[\]\\]|\((?:\\[\s\S]|[^()\\]|\((?:\\[\s\S]|[^()\\])*\))*\)|\\[\s\S])*?\]\s*TJ|\((?:\\[\s\S]|[^()\\]|\((?:\\[\s\S]|[^()\\])*\))*\)\s*(?:Tj|')|<[0-9a-fA-F\s]+>\s*(?:Tj|')|(?:[-+]?\d*\.?\d+\s+){6}(?:cm|Tm)\b|(?:[-+]?\d*\.?\d+\s+){2}(?:Td|TD)\b|[-+]?\d*\.?\d+\s+TL\b|\/[^\s/<>\[\]()]+(?:\s+[-+]?\d*\.?\d+)\s+Tf\b|\b(?:q|Q|BT|ET|T\*)\b)/g;

  let m: RegExpExecArray | null;
  while ((m = opRegex.exec(streamText)) !== null) {
    const op = m[1].trim();

    if (op === "q") {
      ctmStack.push([...ctm]);
      continue;
    }
    if (op === "Q") {
      const prev = ctmStack.pop();
      if (prev) ctm = prev;
      continue;
    }
    if (op === "BT") {
      inText = true;
      tm = [1, 0, 0, 1, 0, 0];
      tlm = [1, 0, 0, 1, 0, 0];
      continue;
    }
    if (op === "ET") {
      inText = false;
      continue;
    }
    if (op.endsWith(" cm")) {
      const nums = op.slice(0, -3).trim().split(/\s+/).map(Number);
      if (nums.length === 6 && nums.every((n) => !Number.isNaN(n))) {
        ctm = mulMatrix(nums as Matrix6, ctm);
      }
      continue;
    }
    if (op.endsWith(" Tf")) {
      const parts = op.split(/\s+/);
      const sz = parseFloat(parts[parts.length - 2] || "11");
      if (!Number.isNaN(sz) && sz > 0) fontSize = sz;
      continue;
    }
    if (op.endsWith(" TL")) {
      const ld = parseFloat(op);
      if (!Number.isNaN(ld)) leading = ld;
      continue;
    }
    if (!inText) continue;

    if (op.endsWith(" Tm")) {
      const nums = op.slice(0, -3).trim().split(/\s+/).map(Number);
      if (nums.length === 6 && nums.every((n) => !Number.isNaN(n))) {
        tm = nums as Matrix6;
        tlm = [...tm];
      }
      continue;
    }

    if (op.endsWith(" Td") || op.endsWith(" TD")) {
      const parts = op.slice(0, -3).trim().split(/\s+/).map(Number);
      if (parts.length === 2 && !Number.isNaN(parts[0]) && !Number.isNaN(parts[1])) {
        if (op.endsWith(" TD")) leading = -parts[1];
        tlm = mulMatrix([1, 0, 0, 1, parts[0], parts[1]], tlm);
        tm = [...tlm];
      }
      continue;
    }

    if (op === "T*") {
      tlm = mulMatrix([1, 0, 0, 1, 0, -leading], tlm);
      tm = [...tlm];
      continue;
    }

    // Text drawing operators: TJ, Tj, '
    let drawn = "";
    let kerningWidthUnits = 0;

    if (op.endsWith("TJ")) {
      const inner = op.slice(1, op.lastIndexOf("]"));
      const partRegex = /(\((?:\\[\s\S]|[^()\\]|\((?:\\[\s\S]|[^()\\])*\))*\)|<[0-9a-fA-F\s]+>|[-+]?\d*\.?\d+)/g;
      let pm: RegExpExecArray | null;
      while ((pm = partRegex.exec(inner)) !== null) {
        const item = pm[1];
        if (item.startsWith("(")) {
          drawn += unescapePdfLiteral(item.slice(1, -1));
        } else if (item.startsWith("<")) {
          drawn += decodeHexWithCMaps(item.slice(1, -1), cmaps);
        } else {
          const kern = parseFloat(item);
          if (!Number.isNaN(kern)) {
            if (kern <= -200 && drawn && !drawn.endsWith(" ")) {
              drawn += " ";
            }
            kerningWidthUnits += -kern / 1000;
          }
        }
      }
    } else {
      if (op.endsWith("'")) {
        tlm = mulMatrix([1, 0, 0, 1, 0, -leading], tlm);
        tm = [...tlm];
      }
      if (op.startsWith("(")) {
        drawn = unescapePdfLiteral(op.slice(1, op.lastIndexOf(")")));
      } else if (op.startsWith("<")) {
        drawn = decodeHexWithCMaps(op.slice(1, op.lastIndexOf(">")), cmaps);
      }
    }

    drawn = normalizeUnicodeLigatures(drawn);
    if (!drawn) continue;

    // Effective scale in page space (note: CTM * Tm gives page coordinates)
    const composed = mulMatrix(tm, ctm);
    const origin = applyPoint(composed, 0, 0);
    const scaleX = Math.hypot(composed[0], composed[1]) || 1;
    const scaleY = Math.hypot(composed[2], composed[3]) || 1;
    const effFontSize = Math.max(4, fontSize * Math.max(scaleX, scaleY));

    // Estimate rendered horizontal width in page units using glyph-class factors
    const widthFactor = estimateTextWidthFactor(drawn);
    const estimatedWidth = widthFactor * effFontSize + kerningWidthUnits * effFontSize;
    chunks.push({
      x: origin.x,
      endX: origin.x + estimatedWidth,
      y: origin.y,
      fontSize: effFontSize,
      text: drawn,
    });

    // Advance virtual Tm cursor along text axis for chained inline Tj calls without Td
    const localAdvance = (widthFactor * fontSize + kerningWidthUnits * fontSize) || 0;
    tm = mulMatrix([1, 0, 0, 1, localAdvance, 0], tm);
  }

  return chunks;
}

function reconstructLinesFromChunks(chunks: TextChunk[]): string[] {
  if (chunks.length === 0) return [];

  // PDF coordinates run bottom-to-top (higher Y = higher on page)
  const sorted = [...chunks].sort((a, b) => {
    const tol = Math.max(2.5, Math.min(a.fontSize, b.fontSize) * 0.42);
    if (Math.abs(a.y - b.y) > tol) return b.y - a.y;
    return a.x - b.x;
  });

  const rows: TextChunk[][] = [];
  for (const chunk of sorted) {
    const lastRow = rows[rows.length - 1];
    if (!lastRow) {
      rows.push([chunk]);
      continue;
    }
    const rowY = lastRow[0].y;
    const tol = Math.max(2.5, Math.min(lastRow[0].fontSize, chunk.fontSize) * 0.45);
    if (Math.abs(chunk.y - rowY) <= tol) {
      lastRow.push(chunk);
    } else {
      rows.push([chunk]);
    }
  }

  const lines: string[] = [];
  for (const row of rows) {
    row.sort((a, b) => a.x - b.x);
    let line = "";
    let prev: TextChunk | null = null;

    for (const item of row) {
      if (!item.text) continue;
      if (prev) {
        const gap = item.x - prev.endX;
        const spaceThreshold = Math.max(2.0, Math.min(prev.fontSize, item.fontSize) * 0.24);
        if (
          gap > spaceThreshold &&
          !line.endsWith(" ") &&
          !item.text.startsWith(" ")
        ) {
          line += " ";
        }
      }
      line += item.text;
      prev = item;
    }

    const cleaned = line.replace(/\s+/g, " ").trim();
    if (cleaned) lines.push(cleaned);
  }

  return lines;
}

/**
 * Extracts readable UTF-8 text from a raw PDF Buffer.
 */
export function extractTextFromPdfBuffer(buffer: Buffer): string {
  const raw = buffer.toString("latin1");
  const decompressedStreams: string[] = [];

  const streamMarkerRegex = /(?:^|[\s>])stream(?:\r\n|\n|\r)/g;
  const endMarkerRegex = /endstream(?=\s|$|endobj)/g;
  let streamMatch: RegExpExecArray | null;
  let minSearchPos = 0;
  while ((streamMatch = streamMarkerRegex.exec(raw)) !== null) {
    if (streamMatch.index < minSearchPos) continue;
    const dataStart = streamMatch.index + streamMatch[0].length;
    endMarkerRegex.lastIndex = dataStart;
    const endMatch = endMarkerRegex.exec(raw);
    if (!endMatch) break;
    const endIdx = endMatch.index;

    let dataEnd = endIdx;
    while (dataEnd > dataStart && (raw[dataEnd - 1] === "\n" || raw[dataEnd - 1] === "\r")) {
      dataEnd--;
    }

    const sliceBuf = buffer.subarray(dataStart, dataEnd);
    const MAX_PDF_STREAM_BYTES = 10 * 1024 * 1024;
    let textStream = "";
    try {
      textStream = zlib.inflateSync(sliceBuf, { maxOutputLength: MAX_PDF_STREAM_BYTES }).toString("latin1");
    } catch {
      try {
        textStream = zlib.inflateRawSync(sliceBuf, { maxOutputLength: MAX_PDF_STREAM_BYTES }).toString("latin1");
      } catch {
        textStream = sliceBuf.toString("latin1");
      }
    }

    if (textStream) {
      decompressedStreams.push(textStream);
    }

    minSearchPos = endIdx + 9;
  }

  if (decompressedStreams.length === 0 && raw.includes("BT")) {
    decompressedStreams.push(raw);
  }

  const cmaps: CMap[] = [];
  for (const s of decompressedStreams) {
    if (s.includes("beginbfchar") || s.includes("beginbfrange")) {
      cmaps.push(parseToUnicodeCMap(s));
    }
  }

  const extractedLines: string[] = [];
  for (const s of decompressedStreams) {
    if (s.includes("BT") && s.includes("ET")) {
      const chunks = extractChunksFromContentStream(s, cmaps);
      const pageLines = reconstructLinesFromChunks(chunks);
      extractedLines.push(...pageLines);
    }
  }

  return extractedLines
    .filter(Boolean)
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
