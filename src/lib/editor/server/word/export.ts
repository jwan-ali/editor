// Stored content to a Word file, on the server. This file reads the JSON, checks its images and
// inlines the local ones; `build-docx.ts` writes the document. See docs/details/editor-docx.md.

import type { JSONContent } from "@tiptap/core";
import { readFile, stat } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { MAX_IMAGE_BYTES, oversizeMessage } from "../../constants.js";
import {
  MAX_CONTENT_WALK_DEPTH,
  SAFE_DATA_IMAGE_RE,
  clampTableSpans,
  emptyDoc,
  isContentShape,
  isRecord,
} from "../../safe-content.js";
import { MAX_DOCX_IMAGE_BYTES, MAX_DOCX_IMAGES, truncateWordTitle } from "./convert.js";
import { sniffImage } from "./image-type.js";
import {
  DEFAULT_UPLOADS_BASE,
  DEFAULT_UPLOADS_DIR,
  LOCAL_UPLOAD_PREFIX,
  uploadsPrefix,
} from "./uploads.js";

function exportImageName(src: string, uploadPrefix: string): string | null {
  if (!src.startsWith(uploadPrefix)) return null;
  const raw = src.slice(uploadPrefix.length).split(/[?#]/, 1)[0] ?? "";
  let name: string;
  try {
    name = decodeURIComponent(raw);
  } catch {
    // `decodeURIComponent` rejecting a malformed percent-escape. The src is
    // dropped rather than guessed at.
    return null;
  }
  return name && basename(name) === name && name !== "." && name !== ".." ? name : null;
}

/** The type of an uploaded file, or `null` when its name says another one. */
function exportImageMime(name: string, bytes: Buffer): string | null {
  const image = sniffImage(bytes);
  const extension = name.toLowerCase().split(".").at(-1);
  return image && image.ext === (extension === "jpeg" ? "jpg" : extension) ? image.mime : null;
}

type ExportImage = { src: string; bytes: number };

/**
 * Turns the `src` of an upload into a `data:` URL, or into `""` for one that is missing, not an
 * image, or past the limits of the export.
 */
function createImageEmbedder(uploadsDir: string, uploadPrefix: string) {
  // By name. `null` is an image that was looked at and cannot be used.
  const cache = new Map<string, ExportImage | null>();
  // In bytes, because what the cache holds need not be embedded.
  let cachedBytes = 0;
  // Attempts: with a wrong `uploadsDir` every image is missing, and a count of successes would
  // never stop.
  let probes = 0;
  let embedded = 0;
  let embeddedBytes = 0;

  async function read(name: string): Promise<ExportImage | null> {
    try {
      const path = resolve(uploadsDir, name);
      // The size before the content, which would be read into memory whole.
      const { size } = await stat(path);
      if (size > MAX_IMAGE_BYTES || cachedBytes + size > MAX_DOCX_IMAGE_BYTES) return null;
      const file = await readFile(path);
      const mime = exportImageMime(name, file);
      if (!mime || file.length > MAX_IMAGE_BYTES) return null;
      cachedBytes += file.length;
      return { src: `data:${mime};base64,${file.toString("base64")}`, bytes: file.length };
    } catch {
      // Missing or unreadable: the image is left out.
      return null;
    }
  }

  async function load(name: string): Promise<ExportImage | null> {
    const cached = cache.get(name);
    if (cached !== undefined) return cached;
    // Not remembered, or the cache would grow without a limit.
    if (probes >= MAX_DOCX_IMAGES || embeddedBytes >= MAX_DOCX_IMAGE_BYTES) return null;
    probes++;
    const image = await read(name);
    cache.set(name, image);
    return image;
  }

  return async function embed(src: string): Promise<string> {
    const name = exportImageName(src, uploadPrefix);
    const image = name ? await load(name) : null;
    if (
      !image ||
      embedded >= MAX_DOCX_IMAGES ||
      embeddedBytes + image.bytes > MAX_DOCX_IMAGE_BYTES
    ) {
      return "";
    }
    embedded++;
    embeddedBytes += image.bytes;
    return image.src;
  };
}

/**
 * The tree with its uploads embedded. Without a depth cap: `sanitizeExportImages` runs first and
 * cuts the tree. Only what leads to a changed image is copied, because a document can be 10 MB.
 */
async function inlineLocalExportImages(
  node: JSONContent,
  uploadPrefix: string,
  embed: (src: string) => Promise<string>,
): Promise<JSONContent> {
  const src: unknown = node.type === "image" ? node.attrs?.src : undefined;
  const isUpload = typeof src === "string" && src.startsWith(uploadPrefix);
  const attrs = isUpload ? { ...node.attrs, src: await embed(src) } : node.attrs;
  let changed = isUpload;
  const content: JSONContent[] = [];
  // One after the other: the limits count in document order.
  for (const child of node.content ?? []) {
    const next = await inlineLocalExportImages(child, uploadPrefix, embed);
    if (next !== child) changed = true;
    content.push(next);
  }
  if (!changed) return node;
  return { ...node, ...(attrs && { attrs }), ...(content.length > 0 && { content }) };
}

/**
 * Can this tree be exported? One that nests too deep counts as fine and is cut later: `false` would
 * export an empty document in its place. See docs/details/editor-docx.md.
 */
function isContentNode(value: unknown, depth = 0): value is JSONContent {
  if (depth > MAX_CONTENT_WALK_DEPTH) return true;
  if (!isContentShape(value)) return false;
  return (value.content ?? []).every((child) => isContentNode(child, depth + 1));
}

export function sanitizeExportImages(
  node: JSONContent,
  depth = 0,
  uploadPrefix = LOCAL_UPLOAD_PREFIX,
): JSONContent {
  const source = isRecord(node) ? node : emptyDoc();
  const attrs = isRecord(source.attrs) ? { ...source.attrs } : {};
  if (source.type === "image" && typeof attrs.src === "string") {
    const src = attrs.src.trim();
    attrs.src = src;
    // An upload of ours or inline data. Anything remote is left out: nothing is fetched here.
    if (!(src.startsWith(uploadPrefix) || SAFE_DATA_IMAGE_RE.test(src))) attrs.src = "";
  }
  if (depth > MAX_CONTENT_WALK_DEPTH) {
    // Too deep to inspect further: drop the subtree rather than recurse.
    const { content: _dropped, ...shallow } = source;
    return { ...shallow, ...(Object.keys(attrs).length ? { attrs } : {}) } as JSONContent;
  }
  const content = Array.isArray(source.content)
    ? source.content.map((child) =>
        sanitizeExportImages(child as JSONContent, depth + 1, uploadPrefix),
      )
    : undefined;
  return {
    ...source,
    ...(Object.keys(attrs).length ? { attrs } : {}),
    ...(content ? { content } : {}),
  } as JSONContent;
}

/**
 * The stored string as a tree. It throws for one that cannot be read: a blank Word file would look
 * like a success. `''` is the empty document.
 */
function parseContent(content: string): JSONContent {
  if (!content) return emptyDoc();
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch (error) {
    throw new Error("Cannot export to Word: the content is not valid JSON.", { cause: error });
  }
  if (!isContentNode(parsed) || parsed.type !== "doc") {
    throw new Error("Cannot export to Word: the content is not a valid document.");
  }
  return parsed;
}

// Exported for `convert.test.ts`, which compares it with the import's limits.
export const MAX_DOCX_EXPORT_BYTES = 100 * 1024 * 1024;

/**
 * Convert stored content (JSON, `''` for empty) to a .docx file. `title` goes into its properties,
 * cut at `WORD_TITLE_MAX` code points.
 *
 * `uploadsDir` and `uploadsBase` must be the pair the IMPORT was given. With another base every
 * image is left out, and nothing says so.
 */
export async function pageContentToDocx(
  content: string,
  title: string,
  uploadsDir = DEFAULT_UPLOADS_DIR,
  uploadsBase = DEFAULT_UPLOADS_BASE,
): Promise<Buffer> {
  // Not checked with `hasSafeContentAttributes`, which refuses the `data:` URLs made here. The
  // writer checks links and colours itself.
  const parsed = parseContent(content);
  clampTableSpans(parsed);
  // The SAME base the importer wrote with, or every local `src` fails the
  // prefix test and the export ships without images.
  const uploadPrefix = uploadsPrefix(uploadsBase);
  const doc = await inlineLocalExportImages(
    sanitizeExportImages(parsed, 0, uploadPrefix),
    uploadPrefix,
    createImageEmbedder(uploadsDir, uploadPrefix),
  );

  // Loaded here so `docx` is read only when an export runs.
  const { buildDocx } = await import("./build-docx.js");
  const buf = await buildDocx(doc, truncateWordTitle(title));
  if (buf.byteLength > MAX_DOCX_EXPORT_BYTES) {
    // Through the shared `oversizeMessage` builder like every other cap in
    // the module.
    throw new Error(
      oversizeMessage("Exported Word document", buf.byteLength, MAX_DOCX_EXPORT_BYTES),
    );
  }
  return buf;
}
