// ---------------------------------------------------------------------------
// Stored KB content → .docx, server-side (Word export only).
//
// This file reads the stored JSON, gates image sources and inlines local uploads;
// `build-docx.ts` writes the Word document from that tree.
//
// See docs/details/editor-docx.md.
// ---------------------------------------------------------------------------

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

function exportImageMime(name: string, bytes: Buffer): string | null {
  const lower = name.toLowerCase();
  if (
    lower.endsWith(".png") &&
    bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  )
    return "image/png";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) {
    return bytes[0] === 0xff && bytes[1] === 0xd8 ? "image/jpeg" : null;
  }
  if (lower.endsWith(".gif") && bytes.subarray(0, 4).toString() === "GIF8") return "image/gif";
  if (
    lower.endsWith(".webp") &&
    bytes.subarray(0, 4).toString() === "RIFF" &&
    bytes.subarray(8, 12).toString() === "WEBP"
  )
    return "image/webp";
  return null;
}

async function inlineLocalExportImages(
  node: JSONContent,
  uploadsDir: string,
  uploadPrefix: string,
  budget: ExportImageBudget,
): Promise<JSONContent> {
  // **There is no depth cap in this function, and that is not an oversight.**
  // The cap that DOES hold is the caller's, and it holds under the shared
  // number rather than a second one: `sanitizeExportImages` is the outer walker
  // and it runs first at depth 0, so the tree handed over is at most
  // `MAX_CONTENT_WALK_DEPTH + 1` levels deep. That is why the `depth` parameter
  // is gone — carrying a counter whose only use would be an unreachable
  // comparison would be the second spelling of the same invariant. If a second
  // caller ever appears, it inherits this bound by composing after
  // `sanitizeExportImages`, and that is the requirement this records.
  const source = isRecord(node) ? node : emptyDoc();
  const attrs = isRecord(source.attrs) ? { ...source.attrs } : {};
  // Did anything about THIS node change? Only nodes on the spine to a
  // rewritten image need a fresh object — rebuilding the whole tree would
  // double peak memory on a 10 MB document and await once per node for no
  // reason.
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
      // `undefined` means "not looked at yet"; `null` is a CACHED negative
      // (missing, wrong magic bytes, or over the per-image cap). One `get`
      // distinguishes the two by identity — the `has()` + `get()` pair it
      // replaces could only ever agree.
      let cached = budget.cache.get(name);
      if (cached === undefined) {
        // The probe budget, NOT `budget.count`. `count` counts EMBEDDED
        // images, so it only advances on success: a document whose local
        // uploads are all missing — exactly the "host rewires `uploadsDir`"
        // case `uploads.ts` documents — advanced it zero times, and this
        // guard degenerated to one sequential `open()` per distinct name.
        // Against `MAX_PAGE_CONTENT_BYTES` that is ~125k syscalls for one
        // export, and `cache` grew one entry per name besides.
        //
        // Past the cap the name is not cached at all: caching a negative we
        // will never read is the unbounded half of the same bug, and a
        // second reference to the name re-takes this branch and returns
        // `null` without touching the disk.
        if (budget.probes >= MAX_DOCX_IMAGES || budget.bytes >= MAX_DOCX_IMAGE_BYTES) {
          cached = null;
        } else {
          budget.probes++;
          try {
            // `stat` BEFORE the read, for the same reason the probe
            // budget above counts ATTEMPTS rather than embeddings (§19:
            // when the property is "how much work did you do", count the
            // work). `readFile` buffers the WHOLE file, so a size check
            // after it means a multi-GB file in `static/uploads` — an
            // operator-planted one, or one left over from before the
            // upload endpoint capped writes — is fully resident before
            // it can be rejected. It also gives the CACHE its bound,
            // below.
            const path = resolve(uploadsDir, name);
            const { size } = await stat(path);
            if (size > MAX_IMAGE_BYTES) {
              cached = null;
            } else if (budget.cacheBytes + size > MAX_DOCX_IMAGE_BYTES) {
              // The cache is bounded in BYTES, not only in entries.
              // `budget.bytes` advances only when an image is
              // EMBEDDED, so it cannot bound what the cache HOLDS:
              // a document that references 100 distinct names embeds
              // at most 50 MB of them while all 100 stayed resident as
              // base64 — about 667 MB with the current constants, and
              // reachable from ~3 KB of JSON. Past the cap the name is
              // not cached, which is the "caching a negative we will
              // never read is the unbounded half" rule above applied
              // to the POSITIVE half.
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
            // `stat`/`readFile` failing — a missing upload, a permission
            // error, or a directory in place of a file. The image is
            // dropped and the export continues.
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
 * The walk-depth cap, shared with `safe-content.ts` (and so with the markdown
 * importer and the KB save validator). Single-sourced rather than redeclared so
 * the number cannot drift, even though the policies differ: these walkers
 * truncate so a pathological document renders instead of vanishing.
 *
 * Past the cap this returns TRUE — returning `false` is the whole bug, because
 * `safeParseContent` turns that into `emptyDoc()` and the truncation arms could
 * never run for the one case they exist for. The structural lines are the
 * SHARED shape check and this function CALLS `isContentShape`. See
 * docs/details/editor-docx.md.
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
    // Local uploads (embedded below) or an inert `data:` image. Narrower
    // than the render gate on purpose: a remote src is not fetched, it is
    // dropped, because this exporter can only inline bytes it can read.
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
 * The stored string as a tree, or a throw: a `.docx` made from something that could not be
 * read would be blank and look like a successful export. `''` is the blank document.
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
 * Convert stored KB content (ProseMirror JSON, '' for empty) to a .docx
 * buffer. `title` becomes the document's core-properties title (truncated —
 * core-properties carries no length limit, but an uncapped heading would
 * bloat every export). Cap shared with the import path (`WORD_TITLE_MAX`,
 * counted in UNICODE CODE POINTS — `Array.from(title).slice(0, max)`, as
 * `truncateWordTitle` in `convert.ts` documents. It is not UTF-16 length, and
 * the two disagree for any astral-plane title (an emoji in a heading is not
 * exotic), so a host budgeting a filename from the cap would be off by one
 * unit per surrogate pair).
 *
 * `uploadsDir` and `uploadsBase` default to the WebLARS mounts and must be the
 * pair the IMPORTER was given. A local `src` is matched against
 * `${uploadsBase}/` to decide what this function can open, so a mismatched base
 * yields a valid, 200-OK `.docx` with every image blanked and nothing thrown.
 */
// Exported for `convert.test.ts`, which cross-checks it against the IMPORT
// caps (the export ceiling must exceed the import HTML ceiling). `server/` has
// no barrel by design, so there is no rewiring seam behind the keyword — see
// the budget-block note in `convert.ts`.
export const MAX_DOCX_EXPORT_BYTES = 100 * 1024 * 1024;

type CachedExportImage = { src: string; bytes: number };

type ExportImageBudget = {
  /** Resolved or known-unavailable, keyed by upload name. Bounded TWICE — by
   * `MAX_DOCX_IMAGES` entries and by `MAX_DOCX_IMAGE_BYTES` of resident bytes.
   * The entry bound alone is not a bound: the values are base64 strings, so
   * 100 of them at the per-image ceiling is several times the export's own
   * byte budget, held for the whole export. `cacheBytes` is the second half,
   * because `bytes` counts only what was EMBEDDED. */
  cache: Map<string, CachedExportImage | null>;
  /** Bytes of base64 held by `cache`, charged when an entry is added. */
  cacheBytes: number;
  /** Distinct names READ from disk this export. Advances on ATTEMPT, which is
   * what bounds the I/O; `count` below advances on SUCCESS, which is what
   * bounds the embedded bytes. Two counters because those are two questions. */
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
  // `hasSafeContentAttributes`, the STORE gate, is deliberately not run: it refuses the
  // `data:` URLs this path makes itself. The writer gates links and colours where it
  // writes them. See docs/details/editor-docx.md.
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
