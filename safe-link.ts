import { Link, isAllowedUri } from '@tiptap/extension-link';
import type {
	JSONContent,
	MarkdownParseHelpers,
	MarkdownRendererHelpers,
	MarkdownToken
} from '@tiptap/core';
import { FILE_PROTOCOL } from './constants';
import { markdownDestination, markdownLinkText, markdownTitle, safeHrefOrNull } from './link-url';
import {
	effectiveLinkTarget,
	safeLinkClass,
	safeLinkRel,
	safeLinkTarget,
	SAFE_LINK_REL
} from './safe-content';

// The @tiptap/markdown parser copies markdown link destinations into the
// `link` mark without the protocol filter the Link extension applies to
// pasted/typed URLs, so stored content like `[x](javascript:…)` would
// otherwise render as a live executable href. Extend the mark's
// `parseMarkdown` with the same allowlist; a rejected link keeps its text but
// loses the link.
//
// Used wherever markdown becomes a document: the editor does not parse
// markdown (its markdown tab is read-only), but WordPress imports still do
// server-side, and the Link extension itself guards pasted/typed URLs in the
// visual editor.
// Mirror of the tiptap Link extension's default `protocols` list lives in
// `constants.ts` (tiptap-free) so `link-url.ts` can align without importing
// this module's `@tiptap/extension-link` runtime. Import `SAFE_PROTOCOLS` and
// `FILE_PROTOCOL` from `./constants` (or the public barrel) for new code —
// re-checking on every tiptap upgrade: if upstream adds a protocol, markdown
// links using it will be stripped here until the list matches. Exported so
// link-url normalisation stays aligned — a URL accepted by normalizeUrl must
// not be stripped here.

/**
 * The Link mark extension, with the RENDER-path href gate installed.
 *
 * "Guards markdown-parse only" was this header's claim until this rewrite, and
 * it was the more dangerous of the two things a reader could take from this
 * file — a security reviewer reading the header would conclude the visual
 * editor's hrefs are ungated. `isAllowedUri` two dozen lines below says the
 * opposite: "The href gate the RENDER path runs, and the one that has to
 * type-check." **Both were true only of different code.** `SafeLink` IS the Link
 * extension — `Link.configure(...)`, installed into the editor — so this is the
 * render-path boundary, and the version it replaced was tiptap's own
 * `isAllowedUri`, which does the same protocol allow-listing.
 *
 * So: this file gates what the READER is handed. `link-url.ts` gates what may be
 * STORED, and the two are deliberately one policy expressed at the two ends of
 * the pipe — they must be kept aligned, and `link-url.test.ts` asserts the store
 * gate is never narrower than the gate below.
 *
 * Hosts must not `register()` extra protocols directly — keep `SAFE_PROTOCOLS`
 * and `link-url.ts` aligned instead.
 *
 * `file:` is allowed here (not executable) so a typed `file:` link
 * round-trips through markdown export → import instead of silently losing
 * its mark; see link-url.ts.
 */
export const SafeLink = Link.configure({
	openOnClick: 'whenNotEditable',
	protocols: [FILE_PROTOCOL],
	/**
	 * The href gate the RENDER path runs, and the one that has to type-check.
	 *
	 * `@tiptap/extension-link`'s own `renderHTML` calls
	 * `this.options.isAllowedUri(HTMLAttributes.href, …)`, whose default is
	 * `isAllowedUri(url, ctx.protocols)` — and that helper ends in
	 * `uri.replace(UNICODE_WHITESPACE_REGEX_GLOBAL, "")`, which THROWS
	 * `TypeError: uri.replace is not a function` on a non-string truthy `href`.
	 * So tiptap's gate is a VALUE gate, not a TYPE gate, and the default is only
	 * safe because ProseMirror normally guarantees the type.
	 *
	 * It does not, here. The Link mark declares `href` with no attribute type, so
	 * `computeAttrs` runs no `validate` and nothing coerces it — and
	 * `hasSafeContentAttributes`'s `isSafeStringAttr` check is depth-capped: a
	 * document nested one level past `MAX_CONTENT_WALK_DEPTH` is accepted
	 * UNINSPECTED, so a non-string href survives validation and then throws inside
	 * `Link.renderHTML` on every reader's mount (the permanent "The editor failed
	 * to load." panel, whose Retry re-runs the same failing mount).
	 *
	 * Verified boundary, with the module's own cap of 100: leaf depth 100 is
	 * REJECTED by the walk, leaf depth 101 is CAPPED and accepted.
	 *
	 * So the type test belongs HERE, at the render gate, exactly as
	 * `renderMarkdown` below already treats `attrs.title` with `String()` for the
	 * same reason. A non-string href is not allowed, which is tiptap's own
	 * "rejected" branch — it renders `<a href="">`, inert — rather than a crash.
	 *
	 * tiptap's own `isAllowedUri` is called with `ctx.protocols` rather than
	 * reimplemented, so the protocol semantics are byte-identical to the default
	 * this replaces: the only difference is the `typeof` test in front of it.
	 */
	isAllowedUri: (url, ctx) => typeof url === 'string' && !!isAllowedUri(url, ctx.protocols)
}).extend({
	/**
	 * The RENDER-side re-gate for the link mark's other four attributes — the
	 * counterpart of the stored-content audit's `link` arm in `safe-content.ts`,
	 * and the reason this override exists at all.
	 *
	 * `@tiptap/extension-link` declares `href`, `target`, `rel`, `class` and
	 * `title` with NO `validate`, so nothing coerces a stored value on the way in,
	 * and none of the five declares a per-attribute `renderHTML` — which is what
	 * `getRenderedAttributes` (`@tiptap/core`) keys on, so every one of the five
	 * is copied into the rendered `<a>` VERBATIM. `href` was gated here already,
	 * at the node level, in `isAllowedUri`. The other four had no gate anywhere:
	 *
	 * - `class` is the one with teeth. Its sink is `editor-floating.css`'s bare,
	 *   unscoped `.ed-panel { position: fixed; z-index: … }`, so a stored
	 *   `{"class":"ed-panel"}` plants a fixed overlay inside the document, on the
	 *   client mount AND on the DOCX export (`pageContentToDocx` →
	 *   `generateHTML`, which never calls `hasSafeContentAttributes`).
	 * - `rel`/`target` are the reverse-tabnabbing pair: `mergeAttributes` gives
	 *   the stored attribute priority over `options.HTMLAttributes`, so a stored
	 *   `rel: "opener"` replaces tiptap's `noopener noreferrer nofollow` and
	 *   `window.opener` is live again. They are validated together because a
	 *   `_blank` target with a `rel` naming no `noopener` is the only dangerous
	 *   combination, and neither half is checkable alone.
	 *
	 * **Why a per-attribute `renderHTML` and not a node-level `renderHTML`
	 * override.** A node-level override replaces `Link.renderHTML` wholesale, and
	 * that function is where `isAllowedUri` — the href gate — runs. Re-implementing
	 * it here would be a second copy of a security decision on the file whose whole
	 * reason for existing is that it holds exactly one. A per-attribute
	 * `renderHTML` is upstream's own documented extension point and composes with
	 * it. Returning `null` for a rejected value is deliberate and is what
	 * `code-block-language.ts` does for the same case: ProseMirror's
	 * `renderSpec` skips `null` attributes, so a rejected value DROPS the
	 * attribute rather than rendering `class=""`.
	 *
	 * **…with ONE exception, and it is `rel`.** Dropping an attribute is a
	 * REPAIR only when the attribute's absence is safe, and for `rel` it is not:
	 * the attribute's ABSENCE is what re-enables `window.opener` on a `_blank`
	 * link. `mergeAttributes` MERGES `class` (so a `null` there leaves the
	 * host's configured class intact) but OVERWRITES `rel` — so a `null` for
	 * `rel` does not fall back to tiptap's `HTMLAttributes.rel` default, it
	 * REPLACES it, and the anchor rendered with no `rel` at all.
	 *
	 * That is not a hypothetical. Measured through this module's own extension
	 * set, a stored `{href: '/ok', target: '_blank', rel: 'opener'}` rendered as
	 * `<a target="_blank" href="/ok">x</a>` — no `rel` — while a link with no
	 * stored `rel` at all rendered `<a target="_blank" rel="noopener noreferrer
	 * nofollow" href="/ok">`. The module's own defence was ABSENT for exactly
	 * the links the gate was built to distrust, and `noreferrer` (Referer
	 * suppression) was lost with it. The repair below restores the safe list
	 * instead of erasing the attribute.
	 */
	addAttributes() {
		const parent = (this.parent?.() ?? {}) as Record<string, Record<string, unknown>>;
		const gate = (name: string, project: (attrs: Record<string, unknown>) => string | null) => ({
			...parent[name],
			// `parent[name]` is spread rather than replaced so `default`, `parseHTML`
			// and anything a future tiptap adds survive; only `renderHTML` is ours.
			renderHTML: (attrs: Record<string, unknown>) => ({ [name]: project(attrs) })
		});
		return {
			...parent,
			class: gate('class', () => safeLinkClass()),
			target: gate('target', (attrs) => safeLinkTarget(attrs.target)),
			// The `rel` gate REPAIRS rather than erases, and it reads the EFFECTIVE
			// target — the same number the store gate reads, so the two ends of the
			// pipe cannot answer different questions about the same attribute.
			//
			// `attrs.target` here is the COMPUTED attribute, so tiptap's default
			// (`_blank`) is already in it. `effectiveLinkTarget` is what the STORE
			// gate applies to the raw stored value, and the two agree because the
			// render side's computed value and the store side's resolved default
			// are the same number. Passing the raw stored value here instead — which
			// is what this line used to do — is how the store gate came to accept a
			// `rel: 'opener'` the render gate then erased.
			rel: gate('rel', (attrs) => {
				const rel = safeLinkRel(attrs.rel, effectiveLinkTarget(attrs.target));
				// `null` here means one of three things: the document named no
				// `rel` (leave it to tiptap's default), the shape is wrong, or the
				// value would re-enable the opener. Only the last two are the
				// gate's business — the first is the document's absence, and
				// erasing it would take the default with it.
				if (rel !== null) return rel;
				if (attrs.rel == null) return null;
				// A `rel` the gate refuses is REPLACED by the safe list, so the
				// anchor keeps `noopener` (and `noreferrer`) rather than losing
				// them. The module's own constant, not a read of
				// `this.options.HTMLAttributes.rel`: a host's configuration must
				// not be able to become the repair for a hostile stored value.
				return SAFE_LINK_REL;
			})
		};
	},
	parseMarkdown: (token: MarkdownToken, helpers: MarkdownParseHelpers) => {
		// Reject the scheme, then normalize — `safeHrefOrNull` is both steps,
		// shared with the image renderer in `extensions.ts` so the two markdown
		// parse gates cannot drift.
		const href = safeHrefOrNull(token.href);
		if (!href) return helpers.parseInline(token.tokens || []);
		return helpers.applyMark('link', helpers.parseInline(token.tokens || []), {
			href,
			title: token.title || null
		});
	},
	renderMarkdown: (node: JSONContent, helpers: MarkdownRendererHelpers) => {
		// ProseMirror attrs are untyped by design; the Link mark declares
		// `href`/`title` without attribute types. One localized cast beats
		// hand-typing the whole node param (which then forced an
		// `as never` on `renderChildren`, disabling its checking entirely).
		const attrs = (node.attrs ?? {}) as { href?: unknown; title?: unknown };
		// `safeHrefOrNull`, NOT `String(attrs.href ?? '')` in front of `isSafeHref`.
		// That coercion is the one `safeHrefOrNull`'s own docstring records as
		// removed, and it was still here: it audits a DIFFERENT value than the one
		// `parseMarkdown` accepts, so an exported `.md` could carry a destination
		// the importer would strip — `href: {evil:true}` became `"[object
		// Object]"`, `isSafeHref` read the scheme-less string as a
		// browser-resolved relative (the arm it deliberately allows) and the export
		// wrote `[text](<%5Bobject%20Object%5D>)`. Same reason as the RENDER gate's
		// `typeof` test, read from the other end of the pipe: a non-string href is
		// not a URL, and this is the ONE gate for it — `parseMarkdown` above and the
		// audit in `safe-content.ts` all reach it through the same function, so the
		// three cannot drift.
		const href = safeHrefOrNull(attrs.href);
		// `markdownLinkText`, not the raw `renderChildren` output: `@tiptap/markdown`
		// returns text RAW inside a `code` context, so an unescaped `]` in the link
		// text closes the span and the exported `.md` re-parses into a link the
		// editor never created. See `link-url.ts#markdownLinkText`.
		const text = markdownLinkText(helpers.renderChildren(node));
		// The bare text, for every reason `safeHrefOrNull` answers `null` — an
		// unsafe scheme, a non-string, or a value that normalizes to nothing. Same
		// degradation `parseMarkdown` applies at the other end of the round-trip.
		if (!href) return text;
		// `String()` is load-bearing: the Link mark declares `title` with no
		// attribute type, so ProseMirror does not coerce it, and the stored-
		// content validator only checks `href`. A numeric `title` would
		// otherwise reach `markdownTitle` and throw, breaking every markdown
		// render for the whole document.
		const title = String(attrs.title ?? '');
		const destination = markdownDestination(href);
		return title
			? `[${text}](${destination} "${markdownTitle(title)}")`
			: `[${text}](${destination})`;
	}
});
