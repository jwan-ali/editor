// What a stored document may contain: the allowed values, and the walk that checks a whole tree.
// For the importers, a host's save check, the exporters and the editor itself, so tiptap is types
// only here. See docs/details/editor-safe-content.md.

import type { JSONContent } from "@tiptap/core";
import { isSafeCssColor } from "./constants.js";
import { isFetchableImageUrl, isSafeHref } from "./link-url.js";

/** Cell `align` values a table cell may carry. */
export const TABLE_ALIGNMENTS: ReadonlySet<string> = new Set(["left", "center", "right"]);

/**
 * Alignments of a heading or a paragraph. The render path checks them too: tiptap writes the stored
 * value into a `style`.
 */
export const TEXT_ALIGNMENTS: ReadonlySet<string> = new Set(["left", "center", "right", "justify"]);

/**
 * A code block's language, which becomes part of a class name. By SHAPE, so that a language this
 * build does not know still loads. No space, which would split the class, and no newline, which
 * would close a Markdown fence.
 */
const SAFE_CODE_LANGUAGE_RE = /^[A-Za-z0-9][A-Za-z0-9+#._-]{0,63}$/;

/** `value` as a language, or `''`, which is a code block without one. */
export function safeCodeLanguage(value: unknown): string {
  return typeof value === "string" && SAFE_CODE_LANGUAGE_RE.test(value) ? value : "";
}

/** The only link `target` that may be stored or rendered. `_self` is what "no
 * target" already means, and it is the one value no `rel` can weaken. */
// NOT exported: `safeLinkTarget` is the seam.
const SAFE_LINK_TARGETS: ReadonlySet<string> = new Set(["_blank", "_self"]);

/**
 * Where a link opens when the DOCUMENT does not say: tiptap's own default. See
 * `effectiveLinkTarget`.
 */
// NOT exported: `effectiveLinkTarget` is the seam, and it is the only reader.
const DEFAULT_LINK_TARGET = "_blank";

/**
 * The `rel` of a link whose own is not acceptable. A constant and not the host's setting, because
 * it is what cuts off `window.opener`.
 */
export const SAFE_LINK_REL = "noopener noreferrer nofollow";

/**
 * A link's `class`: one well-formed word. Only its SHAPE: `ed-panel` passes, and `safe-link.ts`
 * drops every class at render.
 */
// NOT exported: the store gate below is the only reader, and a host that needs the
// rule takes it as `safeLinkClass`'s answer rather than as its regex.
const SAFE_LINK_CLASS_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** A list of `rel` words, or `null` for an empty one. */
const SAFE_LINK_REL_RE = /^[A-Za-z][A-Za-z0-9-]{0,31}(?: [A-Za-z][A-Za-z0-9-]{0,31}){0,7}$/;

/**
 * The class a stored link renders with: none. See {@link SAFE_LINK_CLASS_RE}. The host's configured
 * class still applies.
 */
export function safeLinkClass(): null {
  return null;
}

/** A link `target` as `null` or the value itself, from {@link SAFE_LINK_TARGETS}. */
export function safeLinkTarget(value: unknown): string | null {
  return typeof value === "string" && SAFE_LINK_TARGETS.has(value) ? value : null;
}

/** Where a link REALLY opens. Storing and rendering both ask here, so that they agree. */
export function effectiveLinkTarget(storedTarget: unknown): string {
  if (storedTarget == null) return DEFAULT_LINK_TARGET;
  // The render gate drops an unknown target, so the link opens in the same tab.
  return safeLinkTarget(storedTarget) ?? "_self";
}

/**
 * A link's `rel`, or `null` when it is not acceptable. `_blank` without `noopener` gives the other
 * page a handle on this one, so it takes the EFFECTIVE `target` to judge.
 */
export function safeLinkRel(value: unknown, target: unknown): string | null {
  if (value == null) return null;
  if (typeof value !== "string" || !SAFE_LINK_REL_RE.test(value)) return null;
  // A `_self` link navigates the same tab, so there is no opener to sever and no
  // `rel` worth auditing beyond its own shape.
  if (safeLinkTarget(target) !== "_blank") return value;
  return /(^| )noopener( |$)/.test(value) ? value : null;
}

/** How deep a document may nest. What the walk cannot look at it REFUSES. */
export const MAX_CONTENT_WALK_DEPTH = 100;

/**
 * The largest `colspan` and `rowspan`: the table view loops over them on every render, and the DOCX
 * export makes columns of them.
 */
export const MAX_TABLE_SPAN = 256;

/** The most cells a table may cover when an import or the Word export lays out its grid. */
export const MAX_TABLE_GRID_CELLS = 50_000;

/** May this span stay? No coercion: the loop that reads it does none. */
export function isSafeTableSpan(value: unknown): boolean {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 1 &&
    value <= MAX_TABLE_SPAN
  );
}

/** The widest column, in pixels, a `colwidth` entry may name. */
const MAX_COLUMN_WIDTH = 10_000;

/** A bounded list of whole pixel widths, `0` or `null` meaning "unset". Upstream
 * writes each entry into a `style` string, so a string entry is free-form CSS. */
export function isSafeColwidth(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.length <= MAX_TABLE_SPAN &&
    value.every(
      (width) =>
        width === null || (Number.isSafeInteger(width) && width >= 0 && width <= MAX_COLUMN_WIDTH),
    )
  );
}

/** The values a cell's `attrs` need replacing, or `null` when they are sound. */
export function cellAttrRepairs(attrs: Record<string, unknown>): Record<string, unknown> | null {
  const repairs: Record<string, unknown> = {};
  for (const key of ["colspan", "rowspan"] as const) {
    const value = attrs[key];
    if (value == null || isSafeTableSpan(value)) continue;
    // Only an oversized NUMBER is clamped: `0`, a string or `NaN` becomes `1`.
    repairs[key] = typeof value === "number" && value > MAX_TABLE_SPAN ? MAX_TABLE_SPAN : 1;
  }
  if (attrs.colwidth != null && !isSafeColwidth(attrs.colwidth)) repairs.colwidth = null;
  return Object.keys(repairs).length > 0 ? repairs : null;
}

/**
 * Repair a tree in place with {@link cellAttrRepairs}. `true` when something changed. Without a
 * depth cap, because the editor renders whatever it skips; hence the explicit stack.
 */
export function clampTableSpans(root: unknown): boolean {
  let changed = false;
  const pending: unknown[] = [root];
  while (pending.length > 0) {
    const node = pending.pop();
    if (!isRecord(node)) continue;
    const attrs = node.attrs;
    if (isRecord(attrs) && (node.type === "tableCell" || node.type === "tableHeader")) {
      const repairs = cellAttrRepairs(attrs);
      if (repairs) {
        Object.assign(attrs, repairs);
        changed = true;
      }
    }
    const content = node.content;
    if (Array.isArray(content)) for (const child of content) pending.push(child);
  }
  return changed;
}

// For `data:` URLs and for MIME types alike.
const RASTER_FORMATS = "png|jpe?g|webp";

/** An inert inline image: `data:` cannot reach the network, so rendering one is
 * safe. Distinct from the upload/insert gate — see `isFetchableImageUrl`. */
export const SAFE_DATA_IMAGE_RE = new RegExp(`^data:image/(?:${RASTER_FORMATS});`, "i");

/** A plain `image/<format>` MIME type for one of the raster formats. */
export const SAFE_IMAGE_MIME_RE = new RegExp(`^image/(?:${RASTER_FORMATS})$`, "i");

/**
 * What may RENDER as an image: what can be fetched, and an inert `data:` image, which the DOCX
 * export embeds.
 */
export function isSafeImageSource(value: string | null | undefined): boolean {
  if (!value) return false;
  return isFetchableImageUrl(value) || SAFE_DATA_IMAGE_RE.test(value);
}

/**
 * What may be STORED as an image: the same without `data:`. Stricter than a link, because an image
 * is fetched without a click.
 */
export function isStorableImageSource(value: string | null | undefined): boolean {
  // Also drops the same-page anchor: `<img src="#x">` re-requests the current page
  // as an image, which `extensions.ts` documents for the empty-`src` case.
  return isFetchableImageUrl(value);
}

/** The type first: `String(value)` would check something the renderer never sees. */
function isSafeStringAttr(value: unknown, isSafe: (candidate: string) => boolean): boolean {
  return typeof value === "string" && isSafe(value);
}

/**
 * Is every link, image, colour and alignment in this tree safe to store? `false`, and never a
 * throw, for anything that is no document: it is pointed at `JSON.parse` of a stranger's text.
 */
export function hasSafeContentAttributes(node: unknown, depth = 0): boolean {
  if (!isContentShape(node)) return false;
  if (depth > MAX_CONTENT_WALK_DEPTH) return false;
  const attrs = isRecord(node.attrs) ? node.attrs : {};
  // The image src goes through the same helper so the next audited attribute cannot
  // pick the coercing form up by copying its neighbour.
  if (node.type === "image" && !isSafeStringAttr(attrs.src, isStorableImageSource)) return false;
  // `isSafeCssColor` type-guards internally, so the colour arms need no wrapper.
  if (
    (node.type === "textStyle" || node.type === "highlight") &&
    attrs.color != null &&
    !isSafeCssColor(attrs.color)
  )
    return false;
  if (
    (node.type === "tableCell" || node.type === "tableHeader") &&
    attrs.align != null &&
    !(typeof attrs.align === "string" && TABLE_ALIGNMENTS.has(attrs.align))
  )
    return false;
  // The span arms are a WORK bound, not a style one — see {@link MAX_TABLE_SPAN}.
  // `!= null` because an ABSENT span is the extension's own `default: 1`.
  if (
    (node.type === "tableCell" || node.type === "tableHeader") &&
    (attrs.colspan != null || attrs.rowspan != null) &&
    !(isSafeTableSpan(attrs.colspan ?? 1) && isSafeTableSpan(attrs.rowspan ?? 1))
  )
    return false;
  if (
    (node.type === "tableCell" || node.type === "tableHeader") &&
    attrs.colwidth != null &&
    !isSafeColwidth(attrs.colwidth)
  )
    return false;
  if (
    (node.type === "heading" || node.type === "paragraph") &&
    attrs.textAlign != null &&
    !(typeof attrs.textAlign === "string" && TEXT_ALIGNMENTS.has(attrs.textAlign))
  )
    return false;
  // It ends up in a class and in a Markdown fence.
  if (node.type === "codeBlock" && attrs.language != null && !safeCodeLanguage(attrs.language))
    return false;
  for (const mark of Array.isArray(node.marks) ? node.marks : []) {
    if (!isRecord(mark)) return false;
    const markAttrs = isRecord(mark.attrs) ? mark.attrs : undefined;
    // Absent is fine: tiptap writes `href: null` for a link made without one.
    if (
      mark.type === "link" &&
      markAttrs?.href != null &&
      !isSafeStringAttr(markAttrs.href, isSafeHref)
    )
      return false;
    // The other link attributes, which nothing else checks. `rel` and `target` only mean something
    // TOGETHER.
    if (mark.type === "link" && markAttrs) {
      if (
        markAttrs.class != null &&
        !(typeof markAttrs.class === "string" && SAFE_LINK_CLASS_RE.test(markAttrs.class))
      )
        return false;
      if (markAttrs.target != null && safeLinkTarget(markAttrs.target) === null) return false;
      if (
        markAttrs.rel != null &&
        safeLinkRel(markAttrs.rel, effectiveLinkTarget(markAttrs.target)) === null
      )
        return false;
      if (markAttrs.title != null && typeof markAttrs.title !== "string") return false;
    }
    if (
      (mark.type === "textStyle" || mark.type === "highlight") &&
      markAttrs?.color != null &&
      !isSafeCssColor(markAttrs.color)
    )
      return false;
  }
  return (node.content ?? []).every((child) => hasSafeContentAttributes(child, depth + 1));
}

/** A plain object: not an array, not null. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * What a walker relies on: a string `type`, `content` and `marks` that are arrays or absent,
 * `attrs` that is a record or absent, and marks that are records. SHALLOW, so each walker asks per
 * node.
 */
export function isContentShape(node: unknown): node is JSONContent {
  if (!isRecord(node) || typeof node.type !== "string") return false;
  if (node.content !== undefined && !Array.isArray(node.content)) return false;
  if (node.attrs !== undefined && !isRecord(node.attrs)) return false;
  if (node.marks !== undefined) {
    if (!Array.isArray(node.marks)) return false;
    for (const mark of node.marks) {
      if (!isRecord(mark)) return false;
    }
  }
  return true;
}

/** A new, empty document, since those who get it may change it. `doc` holds at least one block. */
export function emptyDoc(): JSONContent {
  return { type: "doc", content: [{ type: "paragraph" }] };
}
