// One home for the stored-content safety audit: the align allowlists, the
// inline-image formats, and the tree walk that applies them.
//
// Three callers needed this and each had grown its own copy: the markdown
// importer (`server/to-json.ts`), the KB save validator
// (`$lib/server/kb/content.ts`) and the DOCX exporter (`server/word/export.ts`
// for its image-src allowlist). The copies had already drifted — the save
// validator's copy had no depth cap, so it was the one shape that could
// overflow the stack — and the align allowlists existed in two spellings
// (`includes` on an array vs a `Set`) across four literals.
//
// Tiptap-free by design: only a type-only import of `JSONContent`, so this
// module is safe to pull from a server `load`, a form action, or the editor's
// client extension set alike. The protocol/colour predicates come from the
// existing tiptap-free homes (`./link-url`, `./constants`).

import type { JSONContent } from '@tiptap/core';
import { isSafeCssColor } from './constants';
import { isFetchableImageUrl, isSafeHref } from './link-url';

// --- Allowlists -------------------------------------------------------------

/** Cell `align` values a table cell may carry. */
export const TABLE_ALIGNMENTS: ReadonlySet<string> = new Set(['left', 'center', 'right']);

/**
 * `textAlign` values a heading/paragraph may carry (cells cannot justify).
 *
 * Exported because the RENDER path needs it as much as the audit does: keeping
 * it module-private would imply a symmetry with the genuinely-shared
 * `TABLE_ALIGNMENTS` that does not exist, and the attribute is
 * configured bare on `TextAlign` (`extensions.ts`), so
 * `@tiptap/extension-text-align` interpolated whatever the node carried straight
 * into a `style` attribute, and the depth-capped walk in this file was the only
 * check between a stored document and that attribute. `extensions.ts` now
 * re-derives from this set the same way `safeTableCell` re-derives
 * `TABLE_ALIGNMENTS`, which is what makes the cap's "the render re-gates
 * everything" claim true rather than aspirational.
 */
export const TEXT_ALIGNMENTS: ReadonlySet<string> = new Set(['left', 'center', 'right', 'justify']);

/**
 * A `codeBlock` language that may reach `renderHTML` as a class suffix.
 *
 * **An allowlist of SHAPE, not of catalog entries.** `code-languages.ts` is the
 * menu; it is not the gate, because a page saved with a language a given build
 * does not bundle must still load and still round-trip. What must not survive is
 * a value that changes the DOCUMENT rather than naming a grammar: a space splits
 * a class list, and a newline closes a markdown fence.
 *
 * So the class is what a lowlight grammar id is allowed to be — letters, digits,
 * and the punctuation real grammar ids carry (`c++`, `f#`, `objective-c`,
 * `c#`, `.net`, `sh`+`ell` variants). No space, no newline, no quote, no `:` or
 * `/` that could start a URL. Bounded at 64 so the value cannot be a megabyte
 * of class text, and `*` anchors it — the regex is applied to an attribute that
 * reached the walk through `JSON.parse`, so an unanchored shape test would accept
 * a valid id anywhere inside a hostile string.
 */
export const SAFE_CODE_LANGUAGE_RE = /^[A-Za-z0-9][A-Za-z0-9+#._-]{0,63}$/;

/**
 * `value` as a `codeBlock` language, or `''` when it is not one.
 *
 * **The RENDER-side re-gate for both of the sinks {@link SAFE_CODE_LANGUAGE_RE}
 * exists for, and it lives here so no sink can be left ungated.**
 *
 * The audit's own paragraph below names two of them — the `class` attribute and
 * the markdown fence delimiter — and the render-side re-gate covered ONE. It was
 * `languageClass()` in `code-block-highlight.ts`, whose only two call sites are
 * inside `createCodeBlockNodeView`, so it re-gated the node view's class and
 * nothing else:
 *
 *  - `renderMarkdown` is inherited from `@tiptap/extension-code-block`, which
 *    emits `` ```${language} `` raw. Neither it nor
 *    `@tiptap/extension-code-block-lowlight` overrides it, and `CodeBlockHighlight`
 *    extends only `onCreate` / `onTransaction` / `addNodeView`. So `getMarkdown()`
 *    — the read-only markdown tab and the `.md` download — wrote the stored string
 *    straight into a fence delimiter.
 *  - `renderHTML` is likewise inherited, and the DOCX export deliberately installs
 *    PLAIN `CodeBlock` (`createExportExtensions` → `createServerExtensions`), so
 *    that path has no node view at all and no re-gate anywhere.
 *
 * Reachable without a malformed host config: a `codeBlock` nested one level past
 * {@link MAX_CONTENT_WALK_DEPTH}, which the audit returns `true` for uninspected;
 * an `internals` host handing this editor hand-built JSON; or a document stored
 * before the audit arm existed.
 *
 * A rejected value becomes `''`, which is what "no language" already means to
 * every one of the three sinks — so the degradation is the code block without a
 * grammar label, never a mangled one.
 */
export function safeCodeLanguage(value: unknown): string {
	return typeof value === 'string' && SAFE_CODE_LANGUAGE_RE.test(value) ? value : '';
}

// --- Link mark attributes ---------------------------------------------------
//
// `@tiptap/extension-link` declares FIVE mark attributes — `href`, `target`,
// `rel`, `class`, `title` — and NONE of them declares `validate`. So
// `computeAttrs` substitutes nothing: an explicit stored string reaches
// `getRenderedAttributes`, which (because none of the five declares a
// per-attribute `renderHTML`) passes the value through VERBATIM into the
// rendered `<a>`. The audit below used to inspect `href` only, which made the
// other four ungated — and `class` is not cosmetic: `.ed-panel` is a bare,
// unscoped `position: fixed; z-index: 70` selector in `editor-floating.css`, so
// a stored `{"class":"ed-panel"}` plants a full-screen overlay inside the
// document. Same defect class `codeBlock.language` already paid for, on the
// sibling attribute of the same mark.
//
// The predicates below are the ONE definition of each rule; the walk in
// `hasSafeContentAttributes` rejects a bad STORED value and `safe-link.ts`'s
// per-attribute `renderHTML` re-gates the RENDERED one, which is the pair
// `code-block-language.ts` exists for. They live here rather than in
// `safe-link.ts` because this file is tiptap-free (type-only `JSONContent`
// import) and is therefore free for the server set to pull.

/** The only link `target` that may be stored or rendered.
 *
 * `_self` is what "no target" already means, and it is also the one value that
 * cannot be combined with an attacker-chosen `rel` — a new browsing context is
 * the only case where `window.opener` and reverse-tabnabbing are in play at
 * all. `_blank` is kept because it is tiptap's own default and every link the
 * module has ever written carries it. */
const SAFE_LINK_TARGETS: ReadonlySet<string> = new Set(['_blank', '_self']);

/**
 * The `target` a link carries when the DOCUMENT names none.
 *
 * `@tiptap/extension-link` declares `target` with
 * `default: this.options.HTMLAttributes.target`, which is `_blank`. So a
 * stored document that names no target renders — and is audited — as a
 * `_blank` link, and the two ends of the pipe have to agree about that.
 *
 * This constant is the module's own copy of that default, and it is why
 * {@link effectiveLinkTarget} exists: the store gate reads the RAW stored
 * attributes, where an absent `target` is `undefined`, and the render gate
 * reads the COMPUTED ones, where it is `_blank`. Answering the `rel` question
 * from the raw value at one end and the computed value at the other is how the
 * two came to disagree about the same attribute in the same document — the
 * store accepted `{rel: 'opener'}` (no target, so "no opener to sever") and
 * the renderer then computed `_blank` and DROPPED the `rel` entirely, taking
 * the safe default with it.
 *
 * A host that configures `HTMLAttributes.target` to something else moves the
 * RENDER end, not this one: the store gate is a strict allowlist and stays on
 * the conservative reading, which is the direction a rejection can be wrong in
 * safely.
 */
export const DEFAULT_LINK_TARGET = '_blank';

/**
 * The `rel` a link carries when the document's own is not acceptable.
 *
 * The module's own safe list, and the same string tiptap's `HTMLAttributes.rel`
 * default carries — so on the common path (a document that names no `rel`)
 * the repair is a no-op and the rendered attribute is unchanged.
 *
 * It is a constant here rather than a read of `this.options.HTMLAttributes.rel`
 * because this file is tiptap-free (a type-only `JSONContent` import), and
 * because the RENDER gate must not be able to be weakened by a host's
 * configuration: this is the value that severs `window.opener`, so a host that
 * configured `rel: 'opener'` must not have that configuration become the
 * repair for a hostile stored value.
 */
export const SAFE_LINK_REL = 'noopener noreferrer nofollow';

/** A link `class` may only be a single well-shaped token.
 *
 * **A SHAPE test, and deliberately not the render gate.** A shape test cannot do
 * the job the render gate has to do here: `'ed-panel'` PASSES
 * {@link SAFE_LINK_CLASS_RE} — it is letters and a hyphen — and it is precisely
 * the class that makes the difference, because `.ed-panel` is a bare, unscoped
 * `position: fixed; z-index: 70` selector in `editor-floating.css`. Any shape
 * test that admits `ed-panel` admits every one of the module's own utility class
 * names, and those are exactly the rules a stored attribute must not be able to
 * reach.
 *
 * So the two ends of the pipe answer different questions and say so:
 * {@link hasSafeContentAttributes} uses this to reject a `class` that is not even
 * well-formed (a megabyte of class text, a quote, a newline), and
 * `safe-link.ts` drops a well-formed one at render because a well-formed one can
 * still name module CSS.
 *
 * `*`-anchored, because the value reaches the walk through `JSON.parse`. */
export const SAFE_LINK_CLASS_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** A `rel` token list, or `null`. Bounded and whitespace-separated; the empty
 * list is `null` because "no `rel`" and "a `rel` that grants nothing" render
 * identically and only the first is worth storing. */
const SAFE_LINK_REL_RE = /^[A-Za-z][A-Za-z0-9-]{0,31}(?: [A-Za-z][A-Za-z0-9-]{0,31}){0,7}$/;

/** The RENDER-side answer for a stored link `class`: `null`, always.
 *
 * Always, and not because of a shape test — see {@link SAFE_LINK_CLASS_RE} for
 * why a shape test cannot be the gate. `null` is what ProseMirror's DOM
 * serializer needs in order to DROP the attribute rather than emit `class=""`,
 * and it is the same idiom `code-block-language.ts` uses.
 *
 * **What is deliberately NOT lost.** `mergeAttributes` gives
 * `options.HTMLAttributes` priority over a falsy stored value, so a host that
 * configured `Link.configure({ HTMLAttributes: { class: 'kb-link' } })` still
 * gets its class on every anchor. What is lost is only the STORED one — and a
 * stored class is never a legitimate value in this module: `class` on the Link
 * mark is a HOST-CONFIGURED attribute (tiptap's `setLink`/`toggleLink` write
 * `href` alone), so a `class` in the document is either an artefact of an import
 * or something a caller handed the editor directly, and neither is a reason to
 * let it name the module's own unscoped selectors.
 *
 * The asymmetry is the security property: a host chooses its own CSS, a document
 * chooses nothing.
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
 * that is the whole of the disagreement this function exists to end:
 *
 *  - The STORE gate reads the raw stored attributes, where an absent `target`
 *    is `undefined`.
 *  - The RENDER gate reads the COMPUTED attributes, where tiptap has already
 *    applied its `default: this.options.HTMLAttributes.target` — `_blank`.
 *
 * So a stored `{href: '/ok', rel: 'opener'}` is a `_blank` link at render time
 * and an "untargeted" link at store time, and the two gates answered different
 * questions about the same attribute in the same document. The store gate
 * accepted it (no `_blank`, so no opener to sever); the render gate then
 * computed `_blank` and DROPPED the `rel` — which, because `mergeAttributes`
 * OVERWRITES `rel` rather than merging it, took tiptap's safe default with it
 * and rendered `<a target="_blank">` with NO `rel` at all.
 *
 * This resolves the question once, for both ends: an absent target means
 * {@link DEFAULT_LINK_TARGET}, and an absent-or-unknown target means the same
 * thing. The one value both gates then agree on.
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
 * `rel` is not cosmetic the way `target` is, because the values are NOT equal:
 * `rel="noopener noreferrer nofollow"` severs `window.opener`, and
 * `rel="opener"` is the single spelling that explicitly re-enables it. tiptap's
 * default is the safe list, but `mergeAttributes` gives the STORED attribute
 * priority over `options.HTMLAttributes`, so a stored `rel` wins — and nothing
 * audited it.
 *
 * So `target` and `rel` are validated TOGETHER, which is the only way either is
 * checkable: a `_blank` link with a `rel` that does not name `noopener` is not a
 * `rel` we will pass on. `noopener` is implied by every current browser for
 * `_blank`, which is exactly why a stored `rel="opener"` still defeats it — the
 * value is an instruction to NOT imply it.
 *
 * **`target` is the EFFECTIVE target, from {@link effectiveLinkTarget}.** Passing
 * the raw stored value here is what let the two gates disagree; the render gate
 * must therefore call this with the computed target and the store gate with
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

// --- Table cell spans --------------------------------------------------------

/**
 * The largest `colspan` / `rowspan` a table cell may carry.
 *
 * NOT a style preference — a work bound. `@tiptap/extension-table`'s
 * `TableView.updateColumns` runs `for (let j = 0; j < colspan; j++) { … createElement('col') }`
 * once per spanned column, reading `node.attrs.colspan` DIRECTLY rather than the
 * rendered attributes. So a stored `colspan: 5000000` — about 10 kB of JSON,
 * comfortably inside the 10 MB `MAX_PAGE_CONTENT_BYTES` cap, on a
 * `tableCell` whose `content` is the schema-valid `block+` — allocates five
 * million `<col>` nodes on every reader's mount and on every DOCX export of the
 * page. The DOCX exporter's `createColGroup` runs the same loop.
 *
 * 256 is well past any table a person edits by hand (browsers themselves begin
 * degrading around a thousand columns) and far below anything the loop can be
 * made to do. Exported because the ceiling is a shared answer, not a literal:
 * the stored-content walk rejects above it, {@link clampTableSpans} degrades to
 * it, and `extensions.ts` clamps on the way out.
 */
export const MAX_TABLE_SPAN = 256;

/** A `colspan` / `rowspan` value, or `null`. `true` means "in range and the right
 * type" — the caller keeps the stored value. Deliberately NOT a coercion: a
 * string `"4"` that reaches `updateColumns` as `"4"` is looped `j < "4"` (JS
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
 * to the editor by an `internals` host, or (the real gap) nested one level past
 * `MAX_CONTENT_WALK_DEPTH`, which the walk accepts UNINSPECTED by design.
 *
 * Rejecting the whole document would throw away a page's every other paragraph
 * over one cell's span. Clamping costs that cell its absurd span and nothing
 * else, which is the same degradation `safeCodeLanguage` makes.
 *
 * Tiptap-free and side-effecting on its argument, because the caller needs the
 * corrected tree: the render side is where this runs, since the walk that stores
 * the document cannot reach `TableView.updateColumns` — it reads node attrs, and
 * no `renderHTML` sits on that path.
 *
 * **The return value is the whole question this docstring used to get wrong, so
 * it is spelled out.** It answered `true` unconditionally, which is the same
 * answer for a tree with nothing clamped and for one where every cell was, and
 * so was not an answer at all. `false` past {@link MAX_CONTENT_WALK_DEPTH} is the
 * one honest `false` the function can give: nothing below was reached, so nothing
 * below was written — a subtree the caller believes was inspected has not been.
 * Every child contributes, so a clamp anywhere in the tree reports `true` from the
 * root; the sibling walkers here all report the WHOLE tree for the same reason.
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

// The raster formats the WebLARS pipeline serves and embeds. Single spelling so
// the `data:` URL gate and the MIME gate cannot accept different sets — they
// were `/^data:image\/(?:png|jpeg|jpg|webp);/i` and `/^image\/(?:png|jpe?g|webp)$/i`
// respectively, i.e. the same formats written two ways. `jpe?g` covers the
// `jpg`/`jpeg` spellings of the same format. Mirrors `ACCEPTED_IMAGE_MIMES` in
// `$lib/server/image-type` (the magic-byte sniffer, which is the ground truth
// at runtime); `content.test.ts` pins the two against each other.
const RASTER_FORMATS = 'png|jpe?g|webp';

/** An inert inline image: `data:` cannot reach the network, so rendering one
 * is safe. Distinct from the upload/insert gate, which requires http(s) or
 * root-relative — see `isHttpOrRootRelativeUrl` in `./link-url`. */
export const SAFE_DATA_IMAGE_RE = new RegExp(`^data:image/(?:${RASTER_FORMATS});`, 'i');

/** A plain `image/<format>` MIME type for one of the raster formats. */
export const SAFE_IMAGE_MIME_RE = new RegExp(`^image/(?:${RASTER_FORMATS})$`, 'i');

/**
 * The RENDER gate: an image `src` that may reach `renderHTML` as a live
 * `<img>`. `isFetchableImageUrl` plus an inert `data:` image, which makes
 * no network request and is what the DOCX embedding path needs.
 *
 * The same `#anchor` exclusion as the store gate below, and this is the half that
 * MATTERS: this predicate is what stands between a stored `#x` and a live
 * `<img src="#x">` re-requesting the current page. Both gates route through
 * `isFetchableImageUrl` so the two cannot disagree about the anchor — a
 * disagreement is silent in the direction that lets the fetch through.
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
 * rejects `data:` while the render side accepts it — a split nobody has to write
 * down, and which the KB save validator's rejection of inline base64 images
 * depends on. Splitting them names the policy instead of leaving it to the
 * accident of which predicate a given call site happened to reach for.
 *
 * Both build on `isHttpOrRootRelativeUrl`, NOT on `isSafeHref`. `isSafeHref`
 * allows protocol-relative `//host/…` for LINKS, deliberately: a navigation the
 * user can see and back out of. An `<img src>` is a silent subresource fetch,
 * so a protocol-relative one hands the reader's IP and Referer to a third party
 * with no visible destination. Reachable end to end — the WordPress importer's
 * `safeRemoteUrl` does `new URL(src)` with no base, so a protocol-relative src
 * throws, the re-host rewrite never fires, and the `//host/…` markdown image
 * reaches a saved page untouched.
 */
export function isStorableImageSource(value: string | null | undefined): boolean {
	// `isFetchableImageUrl`, not `isHttpOrRootRelativeUrl`: the two differ by
	// exactly the same-page anchor, and an anchor is a LINK shape. `<img src="#x">`
	// re-requests the current page as an image, which `extensions.ts` documents for
	// the empty-`src` case — so the stricter of the two gates was admitting the shape
	// the other one exists to drop.
	return isFetchableImageUrl(value);
}

// --- The walk ---------------------------------------------------------------

/**
 * Hard cap on tree depth for {@link hasSafeContentAttributes}. A real document
 * is a few levels deep; a pathologically nested one (tens of thousands of
 * stacked blockquotes, still inside the 10 MB content budget) would overflow
 * the call stack. Past the cap the subtree is accepted without inspection.
 *
 * **What "uninspected" costs, stated exactly.** It weakens the whole ATTRIBUTE
 * audit — every URL, colour and alignment below the cap, not the URL/colour
 * subset. It does NOT weaken the SHAPE check, and that is an ORDERING
 * requirement rather than an accident: the cap's answer is "accept uninspected",
 * so it has to be evaluated AFTER `isContentShape` or it accepts the shape check
 * too. See the note at the guard.
 * But shape is not what carries the safety — the render-time gates below are —
 * and `isValidPageContent` schema-validates the document before calling in
 * regardless. The claim that
 * mattered was the unstated one — that an attribute which escapes the walk
 * cannot then escape the RENDER, and four of the five do not need it to. An
 * image `src` is re-gated by `isSafeImageSource` in `extensions.ts`, a colour
 * by `safeColor`, a cell `align` is re-derived from `TABLE_ALIGNMENTS`, and a
 * link `href` by tiptap's own `isAllowedUri`. `textAlign` had no
 * second gate, so for that one attribute the cap really was the whole
 * boundary; `extensions.ts` now re-derives it from the same allowlist, which is
 * what makes the weaker claim true.
 *
 * **The `href` row of that claim needed a second repair, and this is the record
 * of it.** `isAllowedUri` was named above as the render-time backstop for `href`,
 * but it is a VALUE gate and not a TYPE gate: it ends in
 * `uri.replace(UNICODE_WHITESPACE_REGEX_GLOBAL, "")`, so a non-string truthy
 * href throws `TypeError: uri.replace is not a function` rather than being
 * rejected. It only ever did not crash because ProseMirror normally guarantees
 * the type — and it does not here, since the Link mark declares `href` with no
 * attribute type, so `computeAttrs` runs no `validate` and nothing coerces it.
 * With the walk depth-capped, a non-string href past `MAX_CONTENT_WALK_DEPTH`
 * therefore survived `isValidPageContent` and then threw inside
 * `Link.renderHTML` on every reader's mount. Verified boundary at the module's
 * cap of 100: leaf depth 100 is REJECTED by the walk, leaf depth 101 is CAPPED
 * and accepted.
 *
 * The render path now type-checks — `SafeLink` configures `isAllowedUri` with a
 * `typeof url === 'string'` test in front of tiptap's own helper, so a
 * non-string href takes tiptap's "rejected" branch (`<a href="">`, inert)
 * instead of throwing. `isSafeStringAttr` below is therefore STILL load-bearing
 * for `href` rather than redundant with the render gate: the walk is the
 * cheaper, earlier rejection, and it is the only one that rejects rather than
 * neutralises.
 *
 * The DOCX exporter (`server/word/export.ts`) imports this same number for a
 * deliberately *different* past-cap policy — it truncates the subtree so the
 * export degrades instead of vanishing. The number is single-sourced and both
 * policies use the same `depth > cap` comparison, so "deeper than the cap" means
 * one thing across every walker in the module.
 */
export const MAX_CONTENT_WALK_DEPTH = 100;

/**
 * Gate an attribute that is written into the rendered output, TYPE FIRST.
 *
 * The type is part of the contract rather than a detail of the check, and the
 * difference is that every one of these values has a consumer that assumes a
 * string. `String(value)` before the gate audits a DIFFERENT value than the
 * renderer receives: a number, a boolean, an array or an object all coerce to
 * something `isSafeHref` is happy with, so the audit passed, the KB save
 * validator passed (`createNodeFromContent` does not type-check mark attrs), the
 * row stored — and then tiptap's `Link.renderHTML` → `isAllowedUri` did
 * `uri.replace(...)` on the raw value and threw a `TypeError`. That throw is not
 * the `[tiptap error]: Invalid content` the mount path recognises, so it
 * surfaced as the permanent "The editor failed to load." panel with a Retry that
 * re-ran the same failing mount; the DOCX export swallowed the same `TypeError`
 * and returned an empty document with a 200. Measured: `href: 12345`, `true`,
 * `{"a":1}` and `["//evil.com"]` all passed both gates and all four threw.
 *
 * Coercing was load-bearing for exactly one case — a link mark with no `href`
 * at all, which `String(undefined ?? '')` turns into `''` and `isSafeHref('')`
 * rejects anyway — so tightening the type rejects nothing that was passing for
 * a legitimate reason.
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
 * The SHAPE guard is not optional, and the DOCX exporter's `isContentNode` — its
 * sibling, walking the same trees — is the reason to believe it. Two walkers over
 * the same JSON must not disagree about the same malformed input: without the
 * three lines below, `{"type":"doc","content":"x"}` threw an uncaught
 * `TypeError` out of `(node.content ?? []).every(...)`, and
 * `{"type":"doc","content":[null]}` threw from the recursion. Both current
 * in-app callers happen to be safe — the KB validator wraps in a `try` that
 * fails closed to `false` by accident, and the importer only ever sees a
 * manager-produced document — but that safety is incidental, and
 * `internals.ts` exports this function as the supported seam for a host with a
 * custom image path, which is exactly where it will be pointed at
 * `JSON.parse(hostJson)`. There it must return `false`, not throw.
 *
 * The parameter is `unknown` for that reason, and that is not a loosening: it is
 * the honest type for the seam's stated contract. It was `JSONContent`, which
 * (a) was a claim the docstring immediately contradicted — a value from
 * `JSON.parse` is not a `JSONContent` — and (b) forced the only in-repo caller to
 * write an unchecked cast, since it holds an `unknown` from its own parse. The
 * cast was where a wrong-shape value could enter without the compiler seeing it.
 * `isContentShape` is the type gate; everything after it is narrowing.
 */
export function hasSafeContentAttributes(node: unknown, depth = 0): boolean {
	// The SHAPE guard FIRST, and the ordering is load-bearing: the depth cap below
	// is an "accept uninspected" answer, so anything it skips is skipped ENTIRELY —
	// shape included. With the cap first, `{"type":"doc","content":"x"}` at depth
	// 101 returned `true`, which is the opposite of what this function's own
	// docstring claims ("It does not weaken the SHAPE check, which is true").
	//
	// The claim survived only because `isValidPageContent` schema-validates before
	// calling in — the very dependency the same paragraph says is "not what carries
	// the safety". On the `internals.ts` seam, where a host hands this function
	// `JSON.parse(hostJson)` directly, there is no such caller, and the shape check
	// is the only thing standing between a malformed tree and the walk that
	// dereferences `node.content`.
	//
	// Cost of the reorder: none. `isContentShape` is a shallow property test, not a
	// walk, so it is O(1) at any depth — and past the cap this function returns
	// `true` without touching the tree anyway.
	if (!isContentShape(node)) return false;
	if (depth > MAX_CONTENT_WALK_DEPTH) return true;
	const attrs = isRecord(node.attrs) ? node.attrs : {};
	// `isSafeStringAttr`, not `String(...)` and the predicate — see its docstring
	// for what a coercion buys and what it costs. The image src is the one that
	// is merely WRONG rather than crashing today (a number cannot form a
	// storable URL, so it is rejected either way), and it goes through the same
	// helper so the next audited attribute cannot pick the coercing form up by
	// copying its neighbour.
	if (node.type === 'image' && !isSafeStringAttr(attrs.src, isStorableImageSource)) return false;
	// `isSafeCssColor` already type-guards internally (`value: unknown` → a type
	// predicate), so the colour arms need no wrapper.
	if (
		(node.type === 'textStyle' || node.type === 'highlight') &&
		attrs.color != null &&
		!isSafeCssColor(attrs.color)
	)
		return false;
	// `String(attrs.align)` is a no-op in both directions — a non-string align
	// has no allowlist entry to coerce into one, and the image extension re-derives
	// the rendered value from the allowlist anyway — but the audit should say what
	// it means rather than rely on that.
	if (
		(node.type === 'tableCell' || node.type === 'tableHeader') &&
		attrs.align != null &&
		!(typeof attrs.align === 'string' && TABLE_ALIGNMENTS.has(attrs.align))
	)
		return false;
	// The span arms, which are a WORK bound and not a style one — see
	// {@link MAX_TABLE_SPAN}. `!= null` for the same reason as every colour arm:
	// an ABSENT span is the extension's own `default: 1` and is not a malformed
	// one, while a PRESENT value of any other shape is either an unbounded loop
	// on `TableView.updateColumns` or a silently-ignored cell. The ceiling is low
	// enough that a real table never trips it.
	if (
		(node.type === 'tableCell' || node.type === 'tableHeader') &&
		(attrs.colspan != null || attrs.rowspan != null) &&
		!(isSafeTableSpan(attrs.colspan ?? 1) && isSafeTableSpan(attrs.rowspan ?? 1))
	)
		return false;
	// The one audited attribute with NO render-time backstop, and the reason this
	// walk is a security boundary rather than a convenience: `@tiptap/
	// extension-text-align` is configured bare and interpolates
	// `text-align: ${attributes.textAlign}` into a `style` attribute verbatim,
	// so this check is the only enforcement. The image src, the colours and the
	// cell align are each re-gated on the way out (`isSafeImageSource`,
	// `safeColor`, and a re-derivation from `TABLE_ALIGNMENTS`); alignment has
	// no such second gate, and the depth cap below skips this line for a subtree
	// past it. Both halves were load-bearing.
	if (
		(node.type === 'heading' || node.type === 'paragraph') &&
		attrs.textAlign != null &&
		!(typeof attrs.textAlign === 'string' && TEXT_ALIGNMENTS.has(attrs.textAlign))
	)
		return false;
	// `codeBlock.language` reaches a `class` ATTRIBUTE and a markdown fence
	// delimiter, so it is audited like one. `@tiptap/extension-code-block` declares
	// it with `default: null` and NO `validate`, so `computeAttrs` runs nothing and
	// `createNodeFromContent(…, { errorOnInvalidContent: true })` — which both
	// callers use — accepts any string.
	//
	// Two sinks, both live:
	//  - `code-block-highlight.ts` does ``code.className = `language-${language}` ``,
	//    and so does the extension's own `renderHTML` via `languageClassPrefix`. A
	//    stored `"x ed-panel"` renders `<code class="language-x ed-panel">`, and
	//    `.ed-panel` is a BARE, unscoped `position: fixed; z-index: 70` selector
	//    (`editor-floating.css`) — a fixed overlay planted inside the document.
	//  - `renderMarkdown` emits `````${language}`` ``, so a value containing a
	//    newline closes the fence in `getMarkdown()` output (the read-only markdown
	//    tab and the `.md` download).
	//
	// The character class is the lowlight grammar-id shape (`code-languages.ts`'s
	// catalog) — it is deliberately WIDER than that catalog, because a document
	// saved with a language this build does not bundle must still load. It is
	// `re`-based so an authored `c++`/`f#` keeps working.
	if (node.type === 'codeBlock' && attrs.language != null && !safeCodeLanguage(attrs.language))
		return false;
	for (const mark of Array.isArray(node.marks) ? node.marks : []) {
		if (!isRecord(mark)) return false;
		const markAttrs = isRecord(mark.attrs) ? mark.attrs : undefined;
		// `!= null` first, for the reason the two colour arms below state: an
		// ABSENT href is not a malformed one. `@tiptap/extension-link` declares
		// `href: { default: null }` and declares it with no attribute type, so
		// `computeAttrs` runs no `validate` and materialises `href: null` on any
		// link mark whose href was never set — `setLink({})`, a bare
		// `toggleLink()`, or host JSON on the `internals` seam. Routing that
		// through `isSafeStringAttr` tested `typeof null === 'object'` and so
		// failed `isValidPageContent` for the WHOLE document over one inert mark.
		//
		// Accepting absence is not a loosening, and both ends of the pipe are the
		// reason: `SafeLink#isAllowedUri` type-checks (`safe-link.ts:90`) and
		// renders tiptap's own rejected branch, `<a href="">`, inert; and
		// `SafeLink#renderMarkdown` returns the bare text — one `safeHrefOrNull`
		// call, the SAME gate `parseMarkdown` runs, so a link mark with no `href`
		// cannot be stored by one end of the pipe and exported as a destination by
		// the other. An absent href is already handled safely at
		// every consumer, so the audit has nothing to add — and every PRESENT
		// value, string or not, still goes through the type test and the scheme
		// allowlist below it.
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
		// and `setAttribute` stringifies it, so a non-string is inert rather than
		// dangerous, and the audit says so instead of implying otherwise.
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
			// of the disagreement the render gate's `rel` arm used to have with it:
			// the store read the RAW stored attributes (an absent `target` is
			// `undefined`) and the render read the COMPUTED ones (tiptap's default
			// has already made it `_blank`), so a stored `{href: '/ok', rel:
			// 'opener'}` passed here — "no `_blank`, so no opener to sever" — and
			// was then ERASED at render, which took tiptap's safe default with it
			// and left `<a target="_blank">` with no `rel` at all.
			//
			// `effectiveLinkTarget` is the one resolution of "what target does this
			// link open in", and the render gate calls the same function, so the
			// two ends cannot answer different questions about the same attribute
			// in the same document.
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
 * It really is exported, and the copy it replaced was not identical: the DOCX
 * exporter's own was `Boolean(value && typeof value === 'object' && …)`, which
 * agrees with this on every value `JSON.parse` can produce and so never showed
 * the drift — which is exactly the state this docstring used to assert while
 * the function sat unexported. `export.ts` already imports three names from this
 * module, so the sharing costs nothing. */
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
 * for the same reason {@link isRecord} is: the markdown importer
 * (`server/to-json.ts`) has a walker of its own that runs `for (const raw of
 * node.content)` on a third-party parse result, and before this was reachable it
 * did so EIGHT LINES BEFORE the audit that opens with `if (!isContentShape(node))`
 * — so a paragraph node whose `content` is the NUMBER 42 escaped as a raw
 * `TypeError: n.content is not iterable` from outside the `try` that exists to
 * convert third-party faults into the module's own dialect. A second spelling of
 * the structural minimum written there would be two answers to one question, and this
 * is the one the audit's own docstring points at when it explains why the shape
 * guard has to run first.
 *
 * **The `marks` ENTRIES, not just the array — and that is the third walker
 * this closes.** The array check was here and the entries were not, so a node
 * carrying `marks: [null]` passed every shape check in the module:
 *
 *  - The DOCX exporter's `isContentNode` RESTATED these three structural lines
 *    rather than calling this function, and its copy omitted the `marks` line
 *    altogether — so a stored document with a malformed mark passed the
 *    exporter's gate and then threw `RangeError: Invalid input for
 *    Mark.fromJSON` inside ProseMirror, uncaught, on a route whose own
 *    contract is "every degradation on this path is a repair".
 *  - The markdown importer's `normaliseMarks` dereferenced `m.type` on the
 *    assumption that a mark is a record — an assumption `isContentShape` did
 *    not carry, so the same input escaped as a raw `TypeError` from OUTSIDE
 *    the `try` that exists to convert third-party faults into the module's
 *    dialect.
 *  - The audit itself checked the entries (`isRecord(mark)`), so the two
 *    walkers disagreed about the same malformed input — which is the drift the
 *    shared gate was created to remove.
 *
 * One check, three answers. The cost is O(marks) per node rather than O(1),
 * which is bounded by the document size and by the per-node mark count, and it
 * replaces three separate walks that each had to make the same judgement.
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
 * caller must get its own. Two byte-identical copies of this (with two
 * near-identical rationale comments) lived in `mount-editor.ts` and
 * `server/word/export.ts`; this module is the tiptap-free home both can reach.
 */
export function emptyDoc(): JSONContent {
	return { type: 'doc', content: [] };
}
