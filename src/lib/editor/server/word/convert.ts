// A .docx file to the editor's stored JSON, on the server: `mammoth` makes HTML, and that goes the
// way of every HTML import, through Markdown to the document. Images are inside the file and are
// written to `uploadsDir`.
//
// A host may replace three steps through `helpers`. See docs/details/editor-docx.md.

import JSZip from "jszip";
import { randomBytes } from "node:crypto";
import { mkdir, unlink, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { markdownToPageContent } from "../to-json.js";
import { decodeEntities } from "./html-entities.js";
import { sniffImage } from "./image-type.js";
import { restoreMergedCells } from "./table-merges.js";

import { MAX_IMAGE_BYTES, MAX_IMPORT_CONTENT_BYTES, oversizeMessage } from "../../constants.js";
import { SAFE_IMAGE_MIME_RE } from "../../safe-content.js";
import { DEFAULT_UPLOADS_BASE, DEFAULT_UPLOADS_DIR, uploadsPrefix } from "./uploads.js";

/** Cap on the file itself, which is copied in memory. */
export const MAX_DOCX_BYTES = 50 * 1024 * 1024;
export const MAX_DOCX_IMAGES = 100;
export const MAX_DOCX_IMAGE_BYTES = 50 * 1024 * 1024;
export const MAX_DOCX_CONTENT_BYTES = MAX_IMPORT_CONTENT_BYTES;
export const MAX_DOCX_HTML_BYTES = 20 * 1024 * 1024;
/**
 * The limits and the two archive checks below are exported for the import route and for
 * `convert.test.ts`, which tests their edges.
 */
export const MAX_DOCX_ENTRIES = 10_000;
export const MAX_DOCX_UNCOMPRESSED_BYTES = 200 * 1024 * 1024;

/** Exported for its test: metadata that cannot be read must count as too large. */
export function sumDocxUncompressedBytes(entries: readonly unknown[]): number {
  return entries.reduce<number>((total, entry) => {
    if ((entry as { dir?: unknown } | null)?.dir === true) return total;
    const size = (entry as { _data?: { uncompressedSize?: unknown } } | null)?._data
      ?.uncompressedSize;
    if (typeof size !== "number" || !Number.isFinite(size) || size < 0) {
      throw new Error("Word document contains invalid ZIP size metadata.");
    }
    return total + size;
  }, 0);
}

type ZipEntryStream = {
  on: (event: string, callback: (value?: unknown) => void) => ZipEntryStream;
  resume: () => ZipEntryStream;
  pause: () => ZipEntryStream;
};

type ZipEntryWithStream = {
  dir?: unknown;
  internalStream?: (type: "nodebuffer") => ZipEntryStream;
};

function countStreamedEntry(entry: unknown, maxBytes: number): Promise<number> {
  const candidate = entry as ZipEntryWithStream | null;
  if (!candidate || typeof candidate.internalStream !== "function") {
    return Promise.reject(new Error("Word document contains an unreadable ZIP entry."));
  }
  const stream = candidate.internalStream("nodebuffer");
  return new Promise<number>((resolve, reject) => {
    let bytes = 0;
    let settled = false;
    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      try {
        stream.pause();
      } catch {
        // `stream.pause()` on an already-ended JSZip stream — the
        // rejection below is the answer either way.
        reject(error instanceof Error ? error : new Error(String(error)));
        return;
      }
      reject(error instanceof Error ? error : new Error(String(error)));
    };
    stream.on("data", (value) => {
      if (settled) return;
      if (!(value instanceof Uint8Array)) {
        fail(new Error("Word document contains an invalid ZIP entry."));
        return;
      }
      bytes += value.byteLength;
      if (bytes > maxBytes) {
        fail(new Error("Word document expands beyond the allowed size."));
      }
    });
    stream.on("error", fail);
    stream.on("end", () => {
      if (settled) return;
      settled = true;
      resolve(bytes);
    });
    try {
      stream.resume();
    } catch (error) {
      fail(error);
    }
  });
}

/**
 * Refuse an archive with too many entries from its TRAILER, before anything parses it: 50 MB can
 * hold a million entries, and `JSZip.loadAsync` allocates for each one.
 *
 * A count of `0xFFFF` means the real one is in the zip64 record, and without that record the file
 * is refused. The trailer can lie, so `assertDocxArchiveSize` counts again. See
 * docs/details/editor-docx.md.
 */

// 22 is the fixed EOCD size; a zip64 EOCD64 record sits BEFORE it, so a buffer
// with no room for both cannot be one we can reason about.
const EOCD_SIZE = 22;
const EOCD_SIGNATURE = 0x06054b50;
const ZIP64_LOCATOR_SIGNATURE = 0x07064b50;
const ZIP64_EOCD_SIGNATURE = 0x06064b50;
const COUNT_16_MAX = 0xffff;
/** The comment length field is the last two bytes of the fixed record. */
const EOCD_COMMENT_LENGTH_OFFSET = 20;
/** APPNOTE 4.3.16 caps the trailing archive comment at 65535 bytes. */
const MAX_EOCD_COMMENT_BYTES = 0xffff;

/**
 * Where the End-Of-Central-Directory record starts, or `-1`. Searched from the end, within the
 * longest comment it may have. Its signature also occurs in compressed data, so its comment length
 * has to account for exactly the rest of the file.
 */
function findEocdOffset(buffer: Buffer): number {
  const floor = Math.max(0, buffer.length - EOCD_SIZE - MAX_EOCD_COMMENT_BYTES);
  for (let at = buffer.length - EOCD_SIZE; at >= floor; at--) {
    if (buffer.readUInt32LE(at) !== EOCD_SIGNATURE) continue;
    const commentLength = buffer.readUInt16LE(at + EOCD_COMMENT_LENGTH_OFFSET);
    if (at + EOCD_SIZE + commentLength === buffer.length) return at;
  }
  return -1;
}

export function assertDocxEntryCountFromTrailer(
  buffer: Buffer,
  maxEntries = MAX_DOCX_ENTRIES,
): void {
  if (buffer.length < EOCD_SIZE) {
    throw new Error("Word document is not a readable ZIP archive.");
  }
  const eocd = findEocdOffset(buffer);
  if (eocd < 0) {
    // No trailer, no ZIP.
    throw new Error("Word document is not a readable ZIP archive.");
  }
  const count = buffer.readUInt16LE(eocd + 10);
  if (count < COUNT_16_MAX) {
    if (count > maxEntries) throw new Error("Word document contains too many entries.");
    return;
  }
  // Saturated (or genuinely 65535): the real count lives in the zip64 EOCD64.
  const locator = eocd - 20;
  if (locator < 0 || buffer.readUInt32LE(locator) !== ZIP64_LOCATOR_SIGNATURE) {
    // A full field without the zip64 record.
    throw new Error("Word document is not a readable ZIP archive.");
  }
  const zip64Offset = Number(buffer.readBigUInt64LE(locator + 8));
  if (
    !Number.isSafeInteger(zip64Offset) ||
    zip64Offset < 0 ||
    zip64Offset + 56 > buffer.length ||
    buffer.readUInt32LE(zip64Offset) !== ZIP64_EOCD_SIGNATURE
  ) {
    throw new Error("Word document is not a readable ZIP archive.");
  }
  // The 64-bit entry count is a BigInt: it can exceed Number.MAX_SAFE_INTEGER, and
  // a lossy read is precisely the sort of value this pass must not act on.
  const wide = buffer.readBigUInt64LE(zip64Offset + 32);
  if (wide > BigInt(maxEntries)) throw new Error("Word document contains too many entries.");
}

/** Exported for its test. */
export async function assertDocxArchiveSize(
  entries: readonly unknown[],
  maxBytes = MAX_DOCX_UNCOMPRESSED_BYTES,
  // Both limits as parameters, so the tests can reach them with small files.
  maxEntries = MAX_DOCX_ENTRIES,
): Promise<number> {
  if (entries.length > maxEntries) {
    throw new Error("Word document contains too many entries.");
  }
  if (sumDocxUncompressedBytes(entries) > maxBytes) {
    throw new Error("Word document expands beyond the allowed size.");
  }
  let actualBytes = 0;
  for (const entry of entries) {
    if ((entry as { dir?: unknown } | null)?.dir === true) continue;
    actualBytes += await countStreamedEntry(entry, maxBytes - actualBytes);
    if (actualBytes > maxBytes) {
      throw new Error("Word document expands beyond the allowed size.");
    }
  }
  return actualBytes;
}

/** Refuse a string over a UTF-8 byte cap, with a message that names the cap. */
function assertByteLimit(value: string, maxBytes: number, label: string): void {
  const bytes = Buffer.byteLength(value, "utf8");
  if (bytes > maxBytes) throw new Error(oversizeMessage(label, bytes, maxBytes));
}

/** The replaceable steps. Each one left out uses this module's own. */
export interface DocxConversionHelpers {
  /** Magic-byte image sniffing (by default PNG/JPEG/GIF/WebP), `null` for anything else. */
  sniffImage: (buf: Buffer) => { mime: string; ext: string } | null;
  /** Mammoth's HTML as Markdown, one line per table row. The default needs `turndown`. */
  htmlToMarkdown: (html: string) => string;
  /** Named + numeric HTML entity decoder, for title extraction. */
  decodeEntities: (s: string) => string;
}

/** What a successful import returns. */
export interface DocxConversionResult {
  /** The stored ProseMirror JSON document ('' for an empty document). */
  content: string;
  /** Text of the first heading in the document, or null when it has none. */
  title: string | null;
  /** How many embedded images were written to `uploadsDir`. */
  imagesSaved: number;
  /** Absolute paths of images written during conversion, for failure cleanup. */
  writtenFiles: string[];
}

/**
 * Convert a .docx file. `uploadsDir` is where images go, `uploadsBase` the public URL of that
 * folder. An image that cannot be written or recognised is left out.
 */
export async function docxToPageContent(
  buffer: Buffer,
  helpers: Partial<DocxConversionHelpers> = {},
  uploadsDir: string = DEFAULT_UPLOADS_DIR,
  uploadsBase: string = DEFAULT_UPLOADS_BASE,
): Promise<DocxConversionResult> {
  if (buffer.length > MAX_DOCX_BYTES) {
    throw new Error(oversizeMessage("Word document", buffer.length, MAX_DOCX_BYTES));
  }
  // The size above is the COMPRESSED one.
  assertDocxEntryCountFromTrailer(buffer);
  const archive = await JSZip.loadAsync(buffer);
  const entries = Object.values(archive.files);
  await assertDocxArchiveSize(entries);
  // mammoth is a big pure-JS dependency used only by this import surface —
  // dynamically imported so it never loads at startup.
  const { convertToHtml, images } = await import("mammoth");
  const sniff = helpers.sniffImage ?? sniffImage;
  const decode = helpers.decodeEntities ?? decodeEntities;
  // Before any image is written, so a missing `turndown` leaves no files behind.
  const toMarkdown =
    helpers.htmlToMarkdown ?? (await import("./html-to-markdown.js")).htmlToMarkdown;

  let saved = 0;
  let imageBytes = 0;
  const writtenFiles: string[] = [];
  // An `unlink` that fails — the file is already gone, or the directory
  // vanished — must not mask the error that triggered the cleanup.
  const cleanupWritten = () =>
    Promise.all(writtenFiles.map((path) => unlink(path).catch(() => undefined)));
  // When this fails, every image is left out and the import goes on.
  await mkdir(uploadsDir, { recursive: true }).catch(() => {});
  try {
    const result = await convertToHtml(
      { buffer },
      {
        convertImage: images.imgElement(async (image) => {
          if (
            saved >= MAX_DOCX_IMAGES ||
            imageBytes >= MAX_DOCX_IMAGE_BYTES ||
            // GIF is kept from a document though the editor's upload refuses it.
            !(SAFE_IMAGE_MIME_RE.test(image.contentType) || image.contentType === "image/gif")
          ) {
            return { src: "" };
          }
          // `mammoth` reads the whole part before its size is known, so `MAX_IMAGE_BYTES` limits
          // what is KEPT, and `MAX_DOCX_UNCOMPRESSED_BYTES` the memory. `Buffer.from` of a `Buffer`
          // would copy it once more.
          const parts = await image.readAsBuffer();
          const raw = Buffer.isBuffer(parts) ? parts : Buffer.from(parts);
          if (raw.length > MAX_IMAGE_BYTES || imageBytes + raw.length > MAX_DOCX_IMAGE_BYTES) {
            return { src: "" };
          }
          const sniffed = sniff(raw);
          if (!sniffed || !/^[a-z0-9]+$/i.test(sniffed.ext)) return { src: "" };
          try {
            const name = docxImageFileName(sniffed.ext.toLowerCase());
            const path = resolve(uploadsDir, name);
            await writeFile(path, raw);
            saved++;
            imageBytes += raw.length;
            writtenFiles.push(path);
            return { src: `${uploadsPrefix(uploadsBase)}${name}` };
          } catch {
            // Not written, so left out.
            return { src: "" };
          }
        }),
      },
    );

    // BEFORE the Markdown conversion: this caps its input, and with it its memory. The two below
    // only cap results.
    assertByteLimit(result.value, MAX_DOCX_HTML_BYTES, "Converted Word document HTML");
    const markdown = toMarkdown(result.value);
    assertByteLimit(markdown, MAX_DOCX_CONTENT_BYTES, "Converted Word document");
    const imported = await markdownToPageContent(markdown);
    const content = restoreMergedCells(imported, result.value, decode);
    assertByteLimit(content, MAX_DOCX_CONTENT_BYTES, "Converted Word document");
    // Inside the `try`: it may call the host's `decodeEntities`, and a throw there must
    // still remove the images written above.
    const title = extractTitle(result.value, decode);
    return { content, title, imagesSaved: saved, writtenFiles };
  } catch (error) {
    await cleanupWritten();
    throw error;
  }
}

/** The longest title of an import or an export, in code points. */
export const WORD_TITLE_MAX = 200;

export function truncateWordTitle(title: string, maxLength = WORD_TITLE_MAX): string {
  if (title.length <= maxLength) return title;
  return Array.from(title).slice(0, maxLength).join("");
}

/**
 * The first heading's text, or null. Found with `indexOf`, because a pattern for it is quadratic on
 * `<h1` repeated without an end.
 */
const TITLE_SEARCH_BYTES = 64 * 1024;

function extractTitle(html: string, decodeEntities: (s: string) => string): string | null {
  // In UTF-16 units, which is close enough.
  const window = html.length > TITLE_SEARCH_BYTES ? html.slice(0, TITLE_SEARCH_BYTES) : html;
  let open = -1;
  let tagEnd = -1;
  for (let i = 0; i < window.length - 2; i++) {
    if (window.charCodeAt(i) !== 60 /* < */) continue;
    const level = window.charCodeAt(i + 1);
    // `h` or `H`, then 1–6.
    if (level !== 104 && level !== 72) continue;
    const digit = window.charCodeAt(i + 2);
    if (digit < 49 || digit > 54) continue;
    open = i;
    const close = window.indexOf(">", i + 3);
    tagEnd = close < 0 ? -1 : close + 1;
    break;
  }
  if (open < 0 || tagEnd < 0) return null;
  const inner = window.slice(tagEnd);
  let closeStart = -1;
  for (let i = 0; i < inner.length - 3; i++) {
    if (inner.charCodeAt(i) !== 60 /* < */ || inner.charCodeAt(i + 1) !== 47 /* / */) continue;
    const level = inner.charCodeAt(i + 2);
    if (level !== 104 && level !== 72) continue;
    const digit = inner.charCodeAt(i + 3);
    if (digit < 49 || digit > 54) continue;
    closeStart = i;
    break;
  }
  if (closeStart < 0) return null;
  // Strip tags without breaking on `a > b`: only `<letter …>` looks like a tag.
  const text = decodeEntities(inner.slice(0, closeStart).replace(/<\/?[a-zA-Z][^>]*>/g, "")).trim();
  if (!text) return null;
  return truncateWordTitle(text);
}

/**
 * A file name for an extracted image: random, so that a second import does not overwrite the first.
 */
function docxImageFileName(ext: string): string {
  return `docx-${randomBytes(8).toString("hex")}.${ext}`;
}
