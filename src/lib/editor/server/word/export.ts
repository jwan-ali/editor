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

async function inlineLocalExportImages(
  node: JSONContent,
  uploadsDir: string,
  uploadPrefix: string,
  budget: ExportImageBudget,
): Promise<JSONContent> {
  // No depth cap of its own: `sanitizeExportImages` runs first and cuts the tree. A second caller
  // has to go through it too.
  const source = isRecord(node) ? node : emptyDoc();
  const attrs = isRecord(source.attrs) ? { ...source.attrs } : {};
  // Only what leads to a changed image is copied; the document can be 10 MB.
  let changed = false;
  if (
    source.type === "image" &&
    typeof attrs.src === "string" &&
    attrs.src.startsWith(uploadPrefix)
  ) {
    changed = true;
    const name = exportImageName(attrs.src, uploadPrefix);
    if (!name) {
      attrs.src = "";
    } else {
      // `undefined` is "not looked at", `null` is "looked at, and unusable".
      let cached = budget.cache.get(name);
      if (cached === undefined) {
        // Counts ATTEMPTS: with a wrong `uploadsDir` every image is missing, and a count of
        // successes would never stop. A name past the limit is not remembered either, or the cache
        // would grow without one.
        if (budget.probes >= MAX_DOCX_IMAGES || budget.bytes >= MAX_DOCX_IMAGE_BYTES) {
          cached = null;
        } else {
          budget.probes++;
          try {
            // The size before the content, which would be read into memory whole.
            const path = resolve(uploadsDir, name);
            const { size } = await stat(path);
            if (size > MAX_IMAGE_BYTES) {
              cached = null;
            } else if (budget.cacheBytes + size > MAX_DOCX_IMAGE_BYTES) {
              // The cache has a limit in BYTES, because what it holds need not be embedded.
              cached = null;
            } else {
              const bytes = await readFile(path);
              const actualMime = exportImageMime(name, bytes);
              cached =
                actualMime && bytes.length <= MAX_IMAGE_BYTES
                  ? {
                      src: `data:${actualMime};base64,${bytes.toString("base64")}`,
                      bytes: bytes.length,
                    }
                  : null;
              if (cached) budget.cacheBytes += cached.bytes;
            }
          } catch {
            // Missing or unreadable: the image is left out.
            cached = null;
          }
          budget.cache.set(name, cached);
        }
      }
      if (
        cached &&
        budget.count < MAX_DOCX_IMAGES &&
        budget.bytes + cached.bytes <= MAX_DOCX_IMAGE_BYTES
      ) {
        budget.count++;
        budget.bytes += cached.bytes;
        attrs.src = cached.src;
      } else {
        attrs.src = "";
      }
    }
  }
  const content: JSONContent[] = [];
  if (Array.isArray(source.content)) {
    for (const child of source.content) {
      const next = await inlineLocalExportImages(
        child as JSONContent,
        uploadsDir,
        uploadPrefix,
        budget,
      );
      if (next !== child) changed = true;
      content.push(next);
    }
  }
  if (!changed) return source as JSONContent;
  return {
    ...source,
    ...(Object.keys(attrs).length ? { attrs } : {}),
    ...(content.length ? { content } : {}),
  } as JSONContent;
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

/**
 * Convert stored content (JSON, `''` for empty) to a .docx file. `title` goes into its properties,
 * cut at `WORD_TITLE_MAX` code points.
 *
 * `uploadsDir` and `uploadsBase` must be the pair the IMPORT was given. With another base every
 * image is left out, and nothing says so.
 */
// Exported for `convert.test.ts`, which compares it with the import's limits.
export const MAX_DOCX_EXPORT_BYTES = 100 * 1024 * 1024;

type CachedExportImage = { src: string; bytes: number };

type ExportImageBudget = {
  /** By upload name, limited in entries and in bytes. */
  cache: Map<string, CachedExportImage | null>;
  /** Bytes of base64 held by `cache`, charged when an entry is added. */
  cacheBytes: number;
  /** Files tried, which limits the reads. `count` is what was embedded. */
  probes: number;
  count: number;
  bytes: number;
};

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
    uploadsDir,
    uploadPrefix,
    {
      cache: new Map(),
      cacheBytes: 0,
      probes: 0,
      count: 0,
      bytes: 0,
    },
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
