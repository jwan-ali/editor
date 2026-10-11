import { Link, isAllowedUri } from '@tiptap/extension-link';
import type {
	JSONContent,
	MarkdownParseHelpers,
	MarkdownRendererHelpers,
	MarkdownToken
} from '@tiptap/core';
import { FILE_PROTOCOL } from './constants';
import { isSafeHref, markdownDestination, markdownTitle, safeHrefOrNull } from './link-url';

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
		const href = String(attrs.href ?? '');
		const text = helpers.renderChildren(node);
		if (!isSafeHref(href)) return text;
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
