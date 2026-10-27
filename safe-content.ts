// One home for the stored-content safety audit: the align allowlists, the
// inline-image formats, and the depth-capped tree walk that applies them.
//
// Shared by the markdown importer (`server/to-json.ts`), the KB save validator
// (`$lib/server/kb/content.ts`) and the DOCX exporter (`server/word/export.ts`).
//
// Tiptap-free by design: only a type-only import of `JSONContent`, so this
// module is safe to pull from a server `load`, a form action, or the editor's
// client extension set alike. The protocol/colour predicates come from the
// existing tiptap-free homes (`./link-url`, `./constants`).
//
// See docs/details/editor-safe-content.md.

import type { JSONContent } from '@tiptap/core';
import { isSafeCssColor } from './constants';
import { isFetchableImageUrl, isSafeHref } from './link-url';

/** Cell `align` values a table cell may carry. */
export const TABLE_ALIGNMENTS: ReadonlySet<string> = new Set(['left', 'center', 'right']);

/**
 * `textAlign` values a heading/paragraph may carry (cells cannot justify).
 *
 * Exported because the RENDER path needs it as much as the audit does:
 * `@tiptap/extension-text-align` interpolates the stored value into a live
 * `style` string and consults no allowlist, so the depth-capped walk is the
 * only check between a stored document and that attribute.
 *
 * See docs/details/editor-safe-content.md.
 */
export const TEXT_ALIGNMENTS: ReadonlySet<string> = new Set(['left', 'center', 'right', 'justify']);

/**
 * A `codeBlock` language that may reach `renderHTML` as a class suffix.
 *
 * **An allowlist of SHAPE, not of catalog entries.** A page saved with a
 * language a given build does not bundle must still load, so the class is what
 * a lowlight grammar id is allowed to be — letters, digits, and the
 * punctuation real ids carry (`c++`, `f#`, `objective-c`). No space (it splits
 * a class list), no newline (it closes a markdown fence). `*`-anchored: the
 * value reaches the walk through `JSON.parse`, so an unanchored shape test
 * would accept a valid id inside a hostile string.
 *
 * See docs/details/editor-safe-content.md.
 */
export const SAFE_CODE_LANGUAGE_RE = /^[A-Za-z0-9][A-Za-z0-9+#._-]{0,63}$/;

/**
 * `value` as a `codeBlock` language, or `''` when it is not one.
 *
 * **The RENDER-side re-gate for the sinks {@link SAFE_CODE_LANGUAGE_RE}
 * exists for.** A rejected value becomes `''`, which is what "no language"
 * already means to every one of those sinks — so the degradation is a code
 * block without a grammar label, never a mangled one.
 *
 * See docs/details/editor-safe-content.md.
 */
export function safeCodeLanguage(value: unknown): string {
	return typeof value === 'string' && SAFE_CODE_LANGUAGE_RE.test(value) ? value : '';
}

// The link mark declares FIVE attributes — `href`, `target`, `rel`, `class`,
// `title` — and NONE of them declares `validate`. So `computeAttrs`
// substitutes nothing and, with no per-attribute `renderHTML` to call, every
// one of the five reaches the rendered `<a>` VERBATIM. `class` is not
// cosmetic: `.ed-panel` is a bare, unscoped `position: fixed; z-index: 70`
// selector in `editor-floating.css`, so a stored `{"class":"ed-panel"}` plants
// a full-screen overlay inside the document.
//
// The predicates below are the ONE definition of each rule: the walk in
// `hasSafeContentAttributes` rejects a bad STORED value and `safe-link.ts`'s
// per-attribute `renderHTML` re-gates the RENDERED one. They live here rather
// than in `safe-link.ts` because this file is tiptap-free (type-only
// `JSONContent` import) and is therefore free for the server set to pull.
//
// See docs/details/editor-safe-content.md.

/** The only link `target` that may be stored or rendered.
 *
 * `_blank` is tiptap's own default. `_self` is what "no target" already means,
 * and it is the one value that cannot be combined with an attacker-chosen
 * `rel` — a new browsing context is the only case where `window.opener` and
 * reverse-tabnabbing are in play at all. */
const SAFE_LINK_TARGETS: ReadonlySet<string> = new Set(['_blank', '_self']);

/**
 * The `target` a link carries when the DOCUMENT names none.
 *
 * `@tiptap/extension-link` declares `target` with
 * `default: this.options.HTMLAttributes.target`, which is `_blank` — so a
 * stored document that names no target renders, and is audited, as a `_blank`
 * link. This constant is the module's own copy of that default, and it is why
 * {@link effectiveLinkTarget} exists: the store gate reads the RAW stored
 * attributes (an absent `target` is `undefined`) and the render gate reads the
 * COMPUTED ones, and the two must not answer different questions.
 *
 * See docs/details/editor-safe-content.md.
 */
// NOT exported: `effectiveLinkTarget` is the seam, and it is the only reader.
const DEFAULT_LINK_TARGET = '_blank';

/**
 * The `rel` a link carries when the document's own is not acceptable.
 *
 * The module's own safe list, and the same string tiptap's `HTMLAttributes.rel`
 * default carries — so on the common path (a document that names no `rel`) the
 * repair is a no-op.
 *
 * It is a constant here rather than a read of `this.options.HTMLAttributes.rel`
 * because the RENDER gate must not be weakenable by a host's configuration:
 * this is the value that severs `window.opener`, so a host that configured
 * `rel: 'opener'` must not have that configuration become the repair for a
 * hostile stored value.
 */
export const SAFE_LINK_REL = 'noopener noreferrer nofollow';

/** A link `class` may only be a single well-shaped token.
 *
 * **A SHAPE test, and deliberately not the render gate.** `'ed-panel'` PASSES
 * this regex — it is letters and a hyphen — and it is precisely the class
 * that makes the difference, because `.ed-panel` is a bare, unscoped
 * `position: fixed; z-index: 70` selector in `editor-floating.css`. Any shape
 * test that admits `ed-panel` admits every one of the module's own utility
 * class names.
 *
 * So the two ends of the pipe answer different questions: this rejects a
 * `class` that is not even well-formed, and `safe-link.ts` drops a well-formed
 * one at render because a well-formed one can still name module CSS.
 *
 * `*`-anchored, because the value reaches the walk through `JSON.parse`.
 */
// NOT exported: the store gate below is the only reader, and a host that needs
// the rule takes it as `safeLinkClass`'s answer rather than as its regex.
const SAFE_LINK_CLASS_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** A `rel` token list, or `null`. Bounded and whitespace-separated; the empty
 * list is `null` because "no `rel`" and "a `rel` that grants nothing" render
 * identically and only the first is worth storing. */
const SAFE_LINK_REL_RE = /^[A-Za-z][A-Za-z0-9-]{0,31}(?: [A-Za-z][A-Za-z0-9-]{0,31}){0,7}$/;

/** The RENDER-side answer for a stored link `class`: `null`, always.
 *
 * Always, and not because of a shape test — see {@link SAFE_LINK_CLASS_RE} for
 * why a shape test cannot be the gate. `null` is what ProseMirror's DOM
 * serializer needs in order to DROP the attribute rather than emit
 * `class=""`, and it is the same idiom `code-block-language.ts` uses.
 *
 * **What is deliberately NOT lost.** `mergeAttributes` gives
 * `options.HTMLAttributes` priority over a falsy stored value, so a host that
 * configured `Link.configure({ HTMLAttributes: { class: 'kb-link' } })` still
 * gets its class on every anchor. What is lost is only the STORED one — and
 * `class` on the Link mark is a HOST-CONFIGURED attribute, so a `class` in the
 * document is either an artefact of an import or something a caller handed the
 * editor directly. A host chooses its own CSS; a document chooses nothing.
 */
export function safeLinkClass(): null {
	return null;
}

/** A link `target` as `null` or the value itself, from {@link SAFE_LINK_TARGETS}. */
export function safeLinkTarget(value: unknown): string | null {
	return typeof value === 'string' && SAFE_LINK_TARGETS.has(value) ? value : null;
}

/**
 * The target a link ACTUALLY opens in, given the STORED one.
 *
 * The two ends of the pipe see different values for the same attribute, and
 * this resolves the question once for both:
 *
 *  - The STORE gate reads the raw stored attributes, where an absent `target`
 *    is `undefined`.
 *  - The RENDER gate reads the COMPUTED attributes, where tiptap has already
 *    applied its `default: this.options.HTMLAttributes.target` — `_blank`.
 *
 * So a stored `{href: '/ok', rel: 'opener'}` is a `_blank` link at render time
 * and an "untargeted" link at store time. An absent target means
 * {@link DEFAULT_LINK_TARGET}, and an absent-or-unknown target means the same
 * thing — the one value both gates then agree on.
 *
 * See docs/details/editor-safe-content.md.
 */
export function effectiveLinkTarget(storedTarget: unknown): string {
	if (storedTarget == null) return DEFAULT_LINK_TARGET;
	// A target outside the allowlist is not a target at all: the render gate
	// drops it (a link with no `target` attribute navigates in the same tab, so
	// there is no opener to sever) and the store gate rejects the document.
	// Answering "_self" here is the same-tab reading, which is what such a
	// link actually does.
	return safeLinkTarget(storedTarget) ?? '_self';
}

/**
 * A link `rel` as `null` or the value itself, and the `target`-coupled half of
 * the gate that makes `rel` safe to store at all.
 *
 * `rel` is not cosmetic the way `target` is, because the values are NOT
 * equal: `rel="noopener noreferrer nofollow"` severs `window.opener`, and
 * `rel="opener"` is the single spelling that explicitly re-enables it.
 * `mergeAttributes` gives the STORED attribute priority over
 * `options.HTMLAttributes`, so a stored `rel` wins.
 *
 * So `target` and `rel` are validated TOGETHER, which is the only way either
 * is checkable: a `_blank` link with a `rel` that does not name `noopener` is
 * not a `rel` this module will pass on. `noopener` is implied by every current
 * browser for `_blank`, which is exactly why a stored `rel="opener"` still
 * defeats it — the value is an instruction to NOT imply it.
 *
 * **`target` is the EFFECTIVE target, from {@link effectiveLinkTarget}.** The
 * render gate must call this with the computed target and the store gate with
 * {@link effectiveLinkTarget}'s answer, and the two must be the same number.
 *
 * `null` for `rel` is returned rather than a default, so the render-side gate
 * leaves `this.options.HTMLAttributes` (which carries tiptap's safe default)
 * to supply the value, and the store-side gate accepts the absence rather than
 * inventing a policy the document never asked for.
 */
export function safeLinkRel(value: unknown, target: unknown): string | null {
	if (value == null) return null;
	if (typeof value !== 'string' || !SAFE_LINK_REL_RE.test(value)) return null;
	// A `_self` link navigates the same tab, so there is no opener to sever and
	// no `rel` worth auditing beyond its own shape.
	if (safeLinkTarget(target) !== '_blank') return value;
	return /(^| )noopener( |$)/.test(value) ? value : null;
}

/**
 * The largest `colspan` / `rowspan` a table cell may carry.
 *
 * NOT a style preference — a work bound. `@tiptap/extension-table`'s
 * `TableView.updateColumns` runs `for (let j = 0; j < colspan; j++) { … createElement('col') }`
 * once per spanned column, reading `node.attrs.colspan` DIRECTLY rather than
 * the rendered attributes — and `TableView` is installed on every render,
 * because `resizable` defaults to `false`. The DOCX exporter's `createColGroup`
 * runs the same loop.
 *
 * 256 is well past any table a person edits by hand and far below anything the
 * loop can be made to do. Exported because the ceiling is a shared answer, not
 * a literal: the stored-content walk rejects above it, {@link clampTableSpans}
 * degrades to it, and `extensions.ts` clamps on the way out.
 *
 * See docs/details/editor-safe-content.md.
 */
export const MAX_TABLE_SPAN = 256;

/** Whether a `colspan` / `rowspan` value is in range and of the right type —
 * `true` means the caller keeps the stored value. Deliberately NOT a coercion:
 * a string `"4"` that reaches `updateColumns` as `"4"` is looped `j < "4"` (JS
 * coerces, so it happens to work) but `parseInt` is nowhere in that loop, so the
 * only safe reader is one that refuses the value rather than reinterprets it. */
export function isSafeTableSpan(value: unknown): boolean {
	return (
		typeof value === 'number' &&
		Number.isSafeInteger(value) &&
		value >= 1 &&
		value <= MAX_TABLE_SPAN
	);
}

/**
 * Clamp every out-of-range `colspan` / `rowspan` in a document tree to
 * {@link MAX_TABLE_SPAN}, in place, and report whether anything changed.
 *
 * **The repair, deliberately not the rejection.** {@link hasSafeContentAttributes}
 * rejects a bad span at the STORE gate, so nothing new can be written — this is
 * for the documents that got there anyway: saved before the arm existed, handed
 * to the editor by an `internals` host, or nested one level past
 * `MAX_CONTENT_WALK_DEPTH`, which the walk accepts UNINSPECTED by design.
 *
 * Rejecting the whole document would throw away a page's every other paragraph
 * over one cell's span. Clamping costs that cell its absurd span and nothing
 * else, which is the same degradation `safeCodeLanguage` makes.
 *
 * Tiptap-free and side-effecting on its argument, because the caller needs the
 * corrected tree: the render side is where this runs, since the walk that
 * stores the document cannot reach `TableView.updateColumns` — it reads node
 * attrs, and no `renderHTML` sits on that path.
 *
 * **The return value is the whole question.** It answers `true` only when
 * something was actually clamped, so a caller that re-runs the clamp (a retry,
 * a second ingest point) cannot believe it repaired something it did not.
 * `false` past {@link MAX_CONTENT_WALK_DEPTH} is the one honest `false` the
 * function can give: nothing below was reached, so nothing below was written.
 * Every child contributes, so a clamp anywhere in the tree reports `true` from
 * the root.
 */
export function clampTableSpans(node: unknown, depth = 0): boolean {
	if (depth > MAX_CONTENT_WALK_DEPTH) return false;
	if (!isRecord(node)) return false;
	const attrs = node.attrs;
	// Written, not "found": a span that is already in range is deliberately NOT a
	// change, so reporting one would make a caller that re-runs the clamp (a retry,
	// a second ingest point) believe it repaired something it did not.
	let changed = false;
	if (isRecord(attrs) && (node.type === 'tableCell' || node.type === 'tableHeader')) {
		for (const key of ['colspan', 'rowspan'] as const) {
			const value = attrs[key];
			if (value == null) continue;
			if (isSafeTableSpan(value)) continue;
			// A non-numeric span reaches `updateColumns` as `j < value`, which
			// is `false` for NaN and `0` and `true` only for a number that
			// compares — so a hostile string that coerces to a big number is
			// the live case, and the safe answer for either shape is `1`.
			attrs[key] = typeof value === 'number' ? MAX_TABLE_SPAN : 1;
			changed = true;
		}
	}
	const content = node.content;
	if (Array.isArray(content)) {
		// The recursive answer is OR-ed in rather than discarded — the discarded one
		// is what made a clamp inside a table cell invisible to the caller holding
		// the document root, which is where both in-repo callers call in from.
		for (const child of content) {
			if (clampTableSpans(child, depth + 1)) changed = true;
		}
	}
	return changed;
}

// The raster formats the WebLARS pipeline serves and embeds. One spelling, so
// the `data:` URL gate and the MIME gate cannot accept different sets. Mirrors
// `ACCEPTED_IMAGE_MIMES` in `$lib/server/image-type` (the magic-byte sniffer,
// which is the ground truth at runtime); `content.test.ts` pins the two against
// each other.
const RASTER_FORMATS = 'png|jpe?g|webp';

/** An inert inline image: `data:` cannot reach the network, so rendering one
 * is safe. Distinct from the upload/insert gate, which requires http(s) or
 * root-relative — see `isHttpOrRootRelativeUrl` in `./link-url`. */
export const SAFE_DATA_IMAGE_RE = new RegExp(`^data:image/(?:${RASTER_FORMATS});`, 'i');

/** A plain `image/<format>` MIME type for one of the raster formats. */
export const SAFE_IMAGE_MIME_RE = new RegExp(`^image/(?:${RASTER_FORMATS})$`, 'i');

/**
 * The RENDER gate: an image `src` that may reach `renderHTML` as a live
 * `<img>`. `isFetchableImageUrl` plus an inert `data:` image, which makes no
 * network request and is what the DOCX embedding path needs.
 *
 * Both gates route through `isFetchableImageUrl` so the two cannot disagree
 * about the anchor — a disagreement is silent in the direction that lets the
 * fetch through.
 */
export function isSafeImageSource(value: string | null | undefined): boolean {
	if (!value) return false;
	return isFetchableImageUrl(value) || SAFE_DATA_IMAGE_RE.test(value);
}

/**
 * The STORE gate: the same shapes, MINUS `data:` — inline base64 is never
 * persisted. This is the stricter of the two, and it is what the stored-content
 * audit and the `parseHTML` side (content arriving from a paste or an import)
 * both use.
 *
 * **Two gates, not one.** A single call reading `isSafeHref` means the audit
 * rejects `data:` while the render side accepts it — a split nobody has to
 * write down.
 *
 * Both build on `isHttpOrRootRelativeUrl`, NOT on `isSafeHref`. `isSafeHref`
 * allows protocol-relative `//host/…` for LINKS, deliberately: a navigation the
 * user can see and back out of. An `<img src>` is a silent subresource fetch,
 * so a protocol-relative one hands the reader's IP and Referer to a third party
 * with no visible destination. See docs/details/editor-urls-and-content.md.
 */
export function isStorableImageSource(value: string | null | undefined): boolean {
	// `isFetchableImageUrl`, not `isHttpOrRootRelativeUrl`: the two differ by
	// exactly the same-page anchor, and an anchor is a LINK shape. `<img src="#x">`
	// re-requests the current page as an image, which `extensions.ts` documents for
	// the empty-`src` case — so this is the stricter of the two gates, dropping
	// the shape the other one exists to keep.
	return isFetchableImageUrl(value);
}

/**
 * Hard cap on tree depth for {@link hasSafeContentAttributes}. A real document
 * is a few levels deep; a pathologically nested one (tens of thousands of
 * stacked blockquotes, still inside the 10 MB content budget) would overflow
 * the call stack. Past the cap the subtree is accepted without inspection.
 *
 * **What "uninspected" costs.** It weakens the whole ATTRIBUTE audit — every
 * URL, colour and alignment below the cap, not the URL/colour subset. It does
 * NOT weaken the SHAPE check, and that is an ORDERING requirement: the cap's
 * answer is "accept uninspected", so it has to be evaluated AFTER
 * `isContentShape`.
 *
 * The render-time gates are what carry the safety, so the cap is not the only
 * boundary — except for `href`, whose render gate (`isAllowedUri`) is a VALUE
 * gate: it ends in `uri.replace(...)` and throws on a non-string href. The Link
 * mark declares `href` with no attribute type, so `computeAttrs` runs no
 * `validate` and nothing coerces it — hence `isSafeStringAttr` in the walk and
 * a `typeof` test in `SafeLink`.
 *
 * Single-sourced: the DOCX exporter imports this number for a deliberately
 * different past-cap policy (truncate rather than accept), and every walker
 * compares `depth > cap` so "deeper than the cap" means one thing.
 *
 * See docs/details/editor-safe-content.md.
 */
export const MAX_CONTENT_WALK_DEPTH = 100;

/**
 * Gate an attribute that is written into the rendered output, TYPE FIRST.
 *
 * The type is part of the contract rather than a detail of the check: every
 * one of these values has a consumer that assumes a string. `String(value)`
 * before the gate audits a DIFFERENT value than the renderer receives — a
 * number, a boolean, an array or an object all coerce to something
 * `isSafeHref` is happy with — so the audit passed, the row stored, and
 * tiptap's `Link.renderHTML` → `isAllowedUri` then did `uri.replace(...)` on
 * the raw value and threw a `TypeError`. That throw is not the
 * `[tiptap error]: Invalid content` the mount path recognises, so it surfaced
 * as the permanent "The editor failed to load." panel, and the DOCX export
 * swallowed the same throw and returned an empty document with a 200.
 *
 * Coercing was load-bearing for exactly one case — a link mark with no `href`
 * at all, which `String(undefined ?? '')` turns into `''` and `isSafeHref('')`
 * rejects anyway.
 *
 * See docs/details/editor-safe-content.md.
 */
function isSafeStringAttr(value: unknown, isSafe: (candidate: string) => boolean): boolean {
	return typeof value === 'string' && isSafe(value);
}

/**
 * Whether every link destination, image source, authored colour and table
 * alignment in a document tree is safe to store.
 *
 * Shared by the markdown importer and the KB save validator, which audit the
 * same attributes on the same trees: near-identical walkers over one input are
 * one divergence waiting.
 *
 * The SHAPE guard is not optional, and the DOCX exporter's `isContentNode` —
 * its sibling, walking the same trees — is the reason to believe it. Two
 * walkers over the same JSON must not disagree about the same malformed
 * input: without the guard, `{"type":"doc","content":"x"}` threw an uncaught
 * `TypeError` out of `(node.content ?? []).every(...)`, and
 * `{"type":"doc","content":[null]}` threw from the recursion. Both in-app
 * callers happen to be safe but INCIDENTALLY, and `internals.ts` exports this
 * function as the supported seam for a host with a custom image path, which is
 * exactly where it will be pointed at `JSON.parse(hostJson)`. There it must
 * return `false`, not throw.
 *
 * The parameter is `unknown` for that reason: it is the honest type for the
 * seam's stated contract, and `isContentShape` is the type gate — everything
 * after it is narrowing.
 *
 * See docs/details/editor-safe-content.md.
 */
export function hasSafeContentAttributes(node: unknown, depth = 0): boolean {
	// The SHAPE guard FIRST, and the ordering is load-bearing: the depth cap below
	// is an "accept uninspected" answer, so anything it skips is skipped ENTIRELY —
	// shape included. With the cap first, a malformed tree at depth 101 returned
	// `true`, which is the opposite of what this function's own docstring claims.
	// `isContentShape` is a shallow property test, not a walk, so it is O(1) at any
	// depth — and past the cap this function returns `true` without touching the
	// tree anyway.
	if (!isContentShape(node)) return false;
	if (depth > MAX_CONTENT_WALK_DEPTH) return true;
	const attrs = isRecord(node.attrs) ? node.attrs : {};
	// `isSafeStringAttr`, not `String(...)` and the predicate — see its docstring.
	// The image src goes through the same helper so the next audited attribute
	// cannot pick the coercing form up by copying its neighbour.
	if (node.type === 'image' && !isSafeStringAttr(attrs.src, isStorableImageSource)) return false;
	// `isSafeCssColor` already type-guards internally (`value: unknown` → a type
	// predicate), so the colour arms need no wrapper.
	if (
		(node.type === 'textStyle' || node.type === 'highlight') &&
		attrs.color != null &&
		!isSafeCssColor(attrs.color)
	)
		return false;
	// A non-string `align` has no allowlist entry to coerce into one, and
	// `safeTableCell` re-derives the rendered value from the allowlist anyway —
	// but the audit should say what it means rather than rely on that.
	if (
		(node.type === 'tableCell' || node.type === 'tableHeader') &&
		attrs.align != null &&
		!(typeof attrs.align === 'string' && TABLE_ALIGNMENTS.has(attrs.align))
	)
		return false;
	// The span arms, which are a WORK bound and not a style one — see
	// {@link MAX_TABLE_SPAN}. `!= null` because an ABSENT span is the
	// extension's own `default: 1` and is not a malformed one, while a PRESENT
	// value of any other shape is an unbounded loop on `TableView.updateColumns`.
	if (
		(node.type === 'tableCell' || node.type === 'tableHeader') &&
		(attrs.colspan != null || attrs.rowspan != null) &&
		!(isSafeTableSpan(attrs.colspan ?? 1) && isSafeTableSpan(attrs.rowspan ?? 1))
	)
		return false;
	// The alignment attribute, audited on BOTH sides. The render-time backstop
	// is `extensions.ts#safeTextAlign`, which re-implements
	// `addGlobalAttributes` for `@tiptap/extension-text-align` and fails
	// CLOSED to "no alignment" for any value outside `TEXT_ALIGNMENTS` — so
	// the extension no longer interpolates `text-align: ${attributes.textAlign}`
	// into a `style` attribute verbatim. This walk is the INGEST-side half of
	// that pair; the depth cap below skips this line for a subtree past it.
	if (
		(node.type === 'heading' || node.type === 'paragraph') &&
		attrs.textAlign != null &&
		!(typeof attrs.textAlign === 'string' && TEXT_ALIGNMENTS.has(attrs.textAlign))
	)
		return false;
	// `codeBlock.language` reaches a `class` ATTRIBUTE and a markdown fence
	// delimiter, so it is audited like one. `@tiptap/extension-code-block`
	// declares it with `default: null` and NO `validate`, so `computeAttrs` runs
	// nothing and `createNodeFromContent(…, { errorOnInvalidContent: true })`
	// accepts any string. A space splits the class list (and `.ed-panel` is a
	// bare, unscoped `position: fixed` selector); a newline closes the fence.
	if (node.type === 'codeBlock' && attrs.language != null && !safeCodeLanguage(attrs.language))
		return false;
	for (const mark of Array.isArray(node.marks) ? node.marks : []) {
		if (!isRecord(mark)) return false;
		const markAttrs = isRecord(mark.attrs) ? mark.attrs : undefined;
		// `!= null` first: an ABSENT href is not a malformed one.
		// `@tiptap/extension-link` declares `href: { default: null }` and with no
		// attribute type, so `computeAttrs` runs no `validate` and materialises
		// `href: null` on any link mark whose href was never set — `setLink({})`,
		// a bare `toggleLink()`, or host JSON on the `internals` seam. Routing that
		// through `isSafeStringAttr` failed `isValidPageContent` for the WHOLE
		// document over one inert mark.
		//
		// Accepting absence is not a loosening, and both ends of the pipe are the
		// reason: `SafeLink#isAllowedUri` type-checks and renders tiptap's own
		// rejected branch (`<a href="">`, inert); and `SafeLink#renderMarkdown`
		// returns the bare text — one `safeHrefOrNull` call, the SAME gate
		// `parseMarkdown` runs. Every PRESENT value, string or not, still goes
		// through the type test and the scheme allowlist below.
		if (
			mark.type === 'link' &&
			markAttrs?.href != null &&
			!isSafeStringAttr(markAttrs.href, isSafeHref)
		)
			return false;
		// The other four link attributes, audited because none of the five
		// declares a `validate` and therefore none is coerced on the way in. The
		// `class` arm is the one with teeth: its sink is a bare, unscoped
		// `.ed-panel` selector, so a stored class plants a `position: fixed`
		// overlay. `rel` and `target` are checked TOGETHER because a `_blank`
		// target with a `rel` that omits `noopener` is the reverse-tabnabbing
		// spelling, and neither half means anything checked alone. `title` needs
		// only the type test — `renderMarkdown` already coerces it with `String()`
		// and `setAttribute` stringifies it, so a non-string is inert.
		if (mark.type === 'link' && markAttrs) {
			// `typeof` first, for the reason every other arm in this file states:
			// `String(x)` before the predicate would accept the stringification of a
			// value the predicate was written to refuse.
			if (
				markAttrs.class != null &&
				!(typeof markAttrs.class === 'string' && SAFE_LINK_CLASS_RE.test(markAttrs.class))
			)
				return false;
			if (markAttrs.target != null && safeLinkTarget(markAttrs.target) === null) return false;
			// **The EFFECTIVE target, not the stored one.** This is the store half
			// of the disagreement the render gate's `rel` arm had with it: the
			// store read the RAW stored attributes (an absent `target` is
			// `undefined`) and the render read the COMPUTED ones (tiptap's default
			// has already made it `_blank`), so a stored `{href: '/ok', rel:
			// 'opener'}` passed here and was then ERASED at render, which took
			// tiptap's safe default with it. `effectiveLinkTarget` is the one
			// resolution of "what target does this link open in", and the render
			// gate calls the same function, so the two ends cannot answer
			// different questions about the same attribute in the same document.
			if (
				markAttrs.rel != null &&
				safeLinkRel(markAttrs.rel, effectiveLinkTarget(markAttrs.target)) === null
			)
				return false;
			if (markAttrs.title != null && typeof markAttrs.title !== 'string') return false;
		}
		if (
			(mark.type === 'textStyle' || mark.type === 'highlight') &&
			markAttrs?.color != null &&
			!isSafeCssColor(markAttrs.color)
		)
			return false;
	}
	return (node.content ?? []).every((child) => hasSafeContentAttributes(child, depth + 1));
}

/** A plain object — not an array, not null. The one shape predicate every
 * walker in this module family uses, exported so the DOCX exporter's
 * `isContentNode` shares it instead of keeping a second copy that can drift.
 *
 * The exporter's own copy was
 * `Boolean(value && typeof value === 'object' && …)`, which agrees with this on
 * every value `JSON.parse` can produce and so never showed the drift it was
 * hiding. */
export function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The structural minimum a `JSONContent` node must have for the audit to walk
 * it. A record with a string `type`, an array-or-absent `content`, a
 * record-or-absent `attrs`, and an array-or-absent `marks` whose entries are
 * records.
 *
 * **SHALLOW, and one predicate for every walker that dereferences.** It answers
 * about `node` and nothing below it — the walk applies it per node, which is why
 * the depth cap's "accept uninspected" answer can never skip it. It is exported
 * because the markdown importer (`server/to-json.ts`) has a walker of its own
 * that runs `for (const raw of node.content)` on a third-party parse result, and
 * the DOCX exporter's `isContentNode` had its own copy that omitted the `marks`
 * line — so one check now answers for three walkers.
 *
 * **The `marks` ENTRIES, not just the array.** A `null` or a string in the
 * array is a malformed mark, and every consumer of `marks` — the audit, the
 * importer's repair, and ProseMirror's own `Mark.fromJSON` — assumes a record.
 * The cost is O(marks) per node rather than O(1), bounded by the document size
 * and the per-node mark count, and it replaces three separate walks that each
 * had to make the same judgement.
 *
 * See docs/details/editor-safe-content.md.
 */
export function isContentShape(node: unknown): node is JSONContent {
	if (!isRecord(node) || typeof node.type !== 'string') return false;
	if (node.content !== undefined && !Array.isArray(node.content)) return false;
	if (node.attrs !== undefined && !isRecord(node.attrs)) return false;
	if (node.marks !== undefined) {
		if (!Array.isArray(node.marks)) return false;
		// The ENTRIES. A `null` or a string in the array is a malformed mark, and
		// every consumer of `marks` — the audit, the importer's repair, and
		// ProseMirror's own `Mark.fromJSON` — assumes a record.
		for (const mark of node.marks) {
			if (!isRecord(mark)) return false;
		}
	}
	return true;
}

/**
 * A fresh, empty document — the fallback for content the schema cannot load.
 *
 * A FACTORY, not a shared const: the object is handed to tiptap's `setContent`
 * and to the DOCX exporter, neither of which promises non-mutation, so every
 * caller must get its own. This module is the tiptap-free home both can reach.
 */
export function emptyDoc(): JSONContent {
	return { type: 'doc', content: [] };
}
