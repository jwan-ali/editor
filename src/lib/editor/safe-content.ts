// The stored-content audit: the align allowlists, the inline-image formats, and the
// depth-capped tree walk that applies them. Shared by the markdown importer
// (`server/to-json.ts`), the KB save validator (`$lib/server/kb/content.ts`) and the
// DOCX exporter (`server/word/export.ts`).
//
// Tiptap-free by design: only a type-only import of `JSONContent`, so this module is
// safe to pull from a server `load`, a form action, or the editor's client extension
// set alike. The protocol/colour predicates come from `./link-url` and `./constants`.
//
// See docs/details/editor-safe-content.md for the allowlist/sink table, the two ends
// of the link pipe, the span work bound, the type gate and the depth cap.

import type { JSONContent } from "@tiptap/core";
import { isSafeCssColor } from "./constants.js";
import { isFetchableImageUrl, isSafeHref } from "./link-url.js";

/** Cell `align` values a table cell may carry. */
export const TABLE_ALIGNMENTS: ReadonlySet<string> = new Set(["left", "center", "right"]);

/** `textAlign` values a heading/paragraph may carry (cells cannot justify).
 *
 * Exported because the RENDER path needs it as much as the audit does:
 * `@tiptap/extension-text-align` interpolates the stored value into a live `style`
 * string and consults no allowlist, so this walk is the only check between a stored
 * document and that attribute. */
export const TEXT_ALIGNMENTS: ReadonlySet<string> = new Set(["left", "center", "right", "justify"]);

/** A `codeBlock` language that may reach `renderHTML` as a class suffix.
 *
 * An allowlist of SHAPE, not of catalog entries: a page saved with a language this
 * build does not bundle must still load. No space (it splits a class list), no
 * newline (it closes a markdown fence), `*`-anchored because the value arrives
 * through `JSON.parse`. */
const SAFE_CODE_LANGUAGE_RE = /^[A-Za-z0-9][A-Za-z0-9+#._-]{0,63}$/;

/** `value` as a `codeBlock` language, or `''` when it is not one — the render-side
 * re-gate. `''` is what "no language" already means to every sink, so a rejected
 * value degrades to a code block without a grammar label. */
export function safeCodeLanguage(value: unknown): string {
  return typeof value === "string" && SAFE_CODE_LANGUAGE_RE.test(value) ? value : "";
}

/** The only link `target` that may be stored or rendered. `_self` is what "no
 * target" already means, and it is the one value no `rel` can weaken. */
// NOT exported: `safeLinkTarget` is the seam.
const SAFE_LINK_TARGETS: ReadonlySet<string> = new Set(["_blank", "_self"]);

/** The `target` a link carries when the DOCUMENT names none — tiptap's own
 * `HTMLAttributes.target` default. `effectiveLinkTarget` is why it exists: the store
 * gate reads RAW attributes (absent is `undefined`) and the render gate the COMPUTED
 * ones (tiptap has already applied this default). */
// NOT exported: `effectiveLinkTarget` is the seam, and it is the only reader.
const DEFAULT_LINK_TARGET = "_blank";

/** The `rel` a link carries when the document's own is not acceptable — the module's
 * safe list, and what tiptap's default carries, so the common path is a no-op.
 *
 * A constant rather than a read of `this.options.HTMLAttributes.rel`: this is the
 * value that severs `window.opener`, so a host's configuration must not be able to
 * become the repair for a hostile stored value. */
export const SAFE_LINK_REL = "noopener noreferrer nofollow";

/** A link `class` may only be a single well-shaped token.
 *
 * A SHAPE test, and deliberately not the render gate: `'ed-panel'` PASSES it, and
 * `.ed-panel` is a bare, unscoped `position: fixed; z-index: 70` selector in
 * `editor-floating.css`. So the walk rejects what is not even well-formed and
 * `safe-link.ts` drops a well-formed one at render. */
// NOT exported: the store gate below is the only reader, and a host that needs the
// rule takes it as `safeLinkClass`'s answer rather than as its regex.
const SAFE_LINK_CLASS_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** A `rel` token list, or `null`. Bounded and whitespace-separated; the empty list
 * is `null` because "no `rel`" and "a `rel` that grants nothing" render identically
 * and only the first is worth storing. */
const SAFE_LINK_REL_RE = /^[A-Za-z][A-Za-z0-9-]{0,31}(?: [A-Za-z][A-Za-z0-9-]{0,31}){0,7}$/;

/** The RENDER-side answer for a stored link `class`: `null`, always — see
 * {@link SAFE_LINK_CLASS_RE} for why a shape test cannot be the gate. `null` is what
 * ProseMirror needs to DROP the attribute rather than emit `class=""`.
 *
 * What is deliberately NOT lost: `mergeAttributes` gives `options.HTMLAttributes`
 * priority over a falsy stored value, so a host's configured class survives. */
export function safeLinkClass(): null {
  return null;
}

/** A link `target` as `null` or the value itself, from {@link SAFE_LINK_TARGETS}. */
export function safeLinkTarget(value: unknown): string | null {
  return typeof value === "string" && SAFE_LINK_TARGETS.has(value) ? value : null;
}

/** The target a link ACTUALLY opens in, given the STORED one — the one resolution
 * both ends of the pipe call, so they cannot answer differently. An absent target is
 * {@link DEFAULT_LINK_TARGET}; an absent-or-unknown one is the same-tab reading,
 * which is what such a link really does. */
export function effectiveLinkTarget(storedTarget: unknown): string {
  if (storedTarget == null) return DEFAULT_LINK_TARGET;
  // Out of the allowlist is not a target at all: the render gate drops it (same-tab
  // navigation, so there is no opener to sever) and the store gate rejects the
  // document.
  return safeLinkTarget(storedTarget) ?? "_self";
}

/** A link `rel` as `null` or the value itself, and the `target`-coupled half of the
 * gate that makes `rel` safe to store at all: a `_blank` link whose `rel` does not
 * name `noopener` is the reverse-tabnabbing spelling, and neither half is checkable
 * alone.
 *
 * `null` rather than a default, so the render side leaves `this.options.HTMLAttributes`
 * (tiptap's safe default) to supply the value. `target` is the EFFECTIVE target. */
export function safeLinkRel(value: unknown, target: unknown): string | null {
  if (value == null) return null;
  if (typeof value !== "string" || !SAFE_LINK_REL_RE.test(value)) return null;
  // A `_self` link navigates the same tab, so there is no opener to sever and no
  // `rel` worth auditing beyond its own shape.
  if (safeLinkTarget(target) !== "_blank") return value;
  return /(^| )noopener( |$)/.test(value) ? value : null;
}

/** Hard cap on tree depth for {@link hasSafeContentAttributes}. Past the cap the
 * tree is REJECTED: what the walk cannot inspect it cannot vouch for.
 *
 * Single-sourced: the DOCX exporter imports this number for a deliberately
 * different past-cap policy, and every walker compares `depth > cap`.
 *
 * Declared above its walkers, so the bound reads once. */
export const MAX_CONTENT_WALK_DEPTH = 100;

/** The largest `colspan` / `rowspan` a table cell may carry — NOT a style
 * preference but a work bound: `TableView.updateColumns` runs
 * `for (let j = 0; j < colspan; j++)` reading `node.attrs.colspan` directly, on every
 * render; in the DOCX export a span becomes grid columns.
 *
 * Exported because the ceiling is a shared answer: the walk rejects above it,
 * {@link clampTableSpans} degrades to it, and `extensions.ts` clamps on the way out. */
export const MAX_TABLE_SPAN = 256;

/** The most cells a table may cover when an import or the Word export lays out its grid. */
export const MAX_TABLE_GRID_CELLS = 50_000;

/** Whether a `colspan` / `rowspan` value is in range and of the right type — `true`
 * means the caller keeps the stored value. Deliberately NOT a coercion: that loop has
 * no `parseInt`, so the only safe reader refuses a value rather than reinterprets it. */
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

/** Repair a tree in place with {@link cellAttrRepairs}. `true` only when something
 * was written.
 *
 * NOT depth-capped, unlike the audit: the client mount never runs the audit, so a
 * skipped cell would reach `updateColumns`'s loop. Hence the explicit stack. */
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

// The raster formats the WebLARS pipeline serves and embeds. One spelling, so the
// `data:` URL gate and the MIME gate cannot accept different sets. Mirrors
// `ACCEPTED_IMAGE_MIMES` in `$lib/server/image-type`; `content.test.ts` pins the two
// against each other.
const RASTER_FORMATS = "png|jpe?g|webp";

/** An inert inline image: `data:` cannot reach the network, so rendering one is
 * safe. Distinct from the upload/insert gate — see `isFetchableImageUrl`. */
export const SAFE_DATA_IMAGE_RE = new RegExp(`^data:image/(?:${RASTER_FORMATS});`, "i");

/** A plain `image/<format>` MIME type for one of the raster formats. */
export const SAFE_IMAGE_MIME_RE = new RegExp(`^image/(?:${RASTER_FORMATS})$`, "i");

/** The RENDER gate: an image `src` that may reach `renderHTML` as a live `<img>` —
 * `isFetchableImageUrl` plus an inert `data:` image, which is what the DOCX embedding
 * path needs. Both gates route through `isFetchableImageUrl` so they cannot disagree
 * about the anchor, where a disagreement is silent in the letting-through direction. */
export function isSafeImageSource(value: string | null | undefined): boolean {
  if (!value) return false;
  return isFetchableImageUrl(value) || SAFE_DATA_IMAGE_RE.test(value);
}

/** The STORE gate: the same shapes, MINUS `data:` — inline base64 is never persisted.
 * The stricter of the two, and what the audit and the `parseHTML` side (a paste or an
 * import) both use.
 *
 * Built on `isFetchableImageUrl`, NOT `isSafeHref`: an `<img src>` is a silent
 * subresource fetch, so the protocol-relative form `isSafeHref` allows for links
 * would hand the reader's IP and Referer to a third party unannounced. */
export function isStorableImageSource(value: string | null | undefined): boolean {
  // Also drops the same-page anchor: `<img src="#x">` re-requests the current page
  // as an image, which `extensions.ts` documents for the empty-`src` case.
  return isFetchableImageUrl(value);
}

/** Gate an attribute that is written into the rendered output, TYPE FIRST: every one
 * of these values has a consumer that assumes a string, and `String(value)` before
 * the gate audits a different value than the renderer receives. */
function isSafeStringAttr(value: unknown, isSafe: (candidate: string) => boolean): boolean {
  return typeof value === "string" && isSafe(value);
}

/** Whether every link destination, image source, authored colour and table
 * alignment in a document tree is safe to store. Shared by the markdown importer and
 * the KB save validator: near-identical walkers over one input are one divergence
 * waiting.
 *
 * The SHAPE guard is not optional — {@link isContentShape} is a shallow property test,
 * O(1) at any depth. The parameter is `unknown` because `@ja/editor/content`
 * exports this, where it will be
 * pointed at `JSON.parse(hostJson)`: it must return `false`, not throw. */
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
  // A non-string `align` has no allowlist entry to coerce into one, and
  // `safeTableCell` re-derives the rendered value anyway — but the audit should say
  // what it means rather than rely on that.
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
  // The alignment attribute, audited on BOTH sides: `extensions.ts#safeTextAlign`
  // re-implements `addGlobalAttributes` and fails CLOSED for any value outside
  // `TEXT_ALIGNMENTS`, so the extension no longer interpolates the stored value
  // into a `style` attribute verbatim.
  if (
    (node.type === "heading" || node.type === "paragraph") &&
    attrs.textAlign != null &&
    !(typeof attrs.textAlign === "string" && TEXT_ALIGNMENTS.has(attrs.textAlign))
  )
    return false;
  // `codeBlock.language` reaches a `class` ATTRIBUTE and a markdown fence
  // delimiter, and declares no `validate`, so it is audited like one. A space
  // splits the class list; a newline closes the fence.
  if (node.type === "codeBlock" && attrs.language != null && !safeCodeLanguage(attrs.language))
    return false;
  for (const mark of Array.isArray(node.marks) ? node.marks : []) {
    if (!isRecord(mark)) return false;
    const markAttrs = isRecord(mark.attrs) ? mark.attrs : undefined;
    // `!= null` first: an ABSENT href is not a malformed one, and tiptap
    // materialises `href: null` on any link mark created without one (a bare
    // `toggleLink()`), which every consumer already handles safely. Every PRESENT
    // value still goes through the type test and the scheme allowlist.
    if (
      mark.type === "link" &&
      markAttrs?.href != null &&
      !isSafeStringAttr(markAttrs.href, isSafeHref)
    )
      return false;
    // The other four link attributes, because none of the five declares a
    // `validate` and therefore none is coerced. `rel` and `target` are checked
    // TOGETHER — neither half means anything alone. `title` needs only the type
    // test: `renderMarkdown` coerces it and `setAttribute` stringifies it.
    if (mark.type === "link" && markAttrs) {
      if (
        markAttrs.class != null &&
        !(typeof markAttrs.class === "string" && SAFE_LINK_CLASS_RE.test(markAttrs.class))
      )
        return false;
      if (markAttrs.target != null && safeLinkTarget(markAttrs.target) === null) return false;
      // The EFFECTIVE target, not the stored one: the render gate reads the
      // COMPUTED attributes, and `effectiveLinkTarget` is the one resolution of
      // "what target does this link open in".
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

/** A plain object — not an array, not null. The one shape predicate every walker in
 * this module family uses, exported so the DOCX exporter's `isContentNode` shares it
 * instead of keeping a second copy that can drift. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The structural minimum a `JSONContent` node must have for a walker to
 * dereference it: a string `type`, an array-or-absent `content`, a record-or-absent
 * `attrs`, and an array-or-absent `marks` whose ENTRIES are records.
 *
 * **SHALLOW**, and one predicate for every walker — the walk applies it per node,
 * which is why the depth cap's "accept uninspected" answer can never skip it. The
 * mark entries are part of it because every consumer of `marks` assumes a record, and
 * the exporter's copy that omitted that line threw a `RangeError` inside
 * `Mark.fromJSON`. */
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

/** A fresh, empty document. The paragraph is required: `doc` holds `block+`.
 *
 * A FACTORY, not a shared const: the object is handed to tiptap's `setContent` and to
 * the DOCX exporter, neither of which promises non-mutation. */
export function emptyDoc(): JSONContent {
  return { type: "doc", content: [{ type: "paragraph" }] };
}
