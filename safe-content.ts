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
		// `SafeLink#renderMarkdown` coerces to `''` and returns the bare text
		// (`safe-link.ts:109-111`). An absent href is already handled safely at
		// every consumer, so the audit has nothing to add — and every PRESENT
		// value, string or not, still goes through the type test and the scheme
		// allowlist below it.
		if (
			mark.type === 'link' &&
			markAttrs?.href != null &&
			!isSafeStringAttr(markAttrs.href, isSafeHref)
		)
			return false;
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
 * it. Mirrors the DOCX exporter's `isContentNode`: a record with a string `type`,
 * an array-or-absent `content`, and a record-or-absent `attrs`. */
function isContentShape(node: unknown): node is JSONContent {
	if (!isRecord(node) || typeof node.type !== 'string') return false;
	if (node.content !== undefined && !Array.isArray(node.content)) return false;
	if (node.attrs !== undefined && !isRecord(node.attrs)) return false;
	if (node.marks !== undefined && !Array.isArray(node.marks)) return false;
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
