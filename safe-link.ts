import { Link } from '@tiptap/extension-link';
import type { MarkdownParseHelpers, MarkdownToken } from '@tiptap/core';
import { FILE_PROTOCOL, SAFE_PROTOCOLS } from './constants';

// The @tiptap/markdown parser copies markdown link destinations into the
// `link` mark without the protocol filter the Link extension applies to
// pasted/typed URLs, so stored content like `[x](javascript:…)` would
// otherwise render as a live executable href. Extend the mark's
// `parseMarkdown` with the same allowlist; a rejected link keeps its text but
// loses the link.
//
// Used wherever markdown becomes a document: the editor no longer parses
// markdown (its markdown tab is read-only), but WordPress imports still do
// server-side, and the Link extension itself guards pasted/typed URLs in the
// visual editor.
// Mirror of the tiptap Link extension's default `protocols` list lives in
// `constants.ts` (tiptap-free) so `link-url.ts` can align without importing
// this module's `@tiptap/extension-link` runtime. Re-exported here so existing
// `safe-link` importers keep working; re-check on every tiptap upgrade: if
// upstream adds a protocol, markdown links using it will be stripped here
// until the list matches. Exported so link-url normalisation stays aligned —
// a URL accepted by normalizeUrl must not be stripped here.
export { SAFE_PROTOCOLS, FILE_PROTOCOL } from './constants';

/**
 * `SafeLink` guards markdown-parse only (WordPress/Word imports server-side):
 * a rejected link keeps its text but loses the mark. Pasted/typed URLs in the
 * visual editor are guarded upstream by the Link extension itself. Hosts must
 * not `register()` extra protocols directly — keep `SAFE_PROTOCOLS` and
 * `link-url.ts` aligned instead.
 *
 * `file:` is allowed here (not executable) so a typed `file:` link
 * round-trips through markdown export → import instead of silently losing
 * its mark; see link-url.ts.
 */
export const SafeLink = Link.configure({
	// Clicking a link while editing must select it, not navigate away and
	// lose unsaved edits. `whenNotEditable` keeps the readonly click-to-open
	// behavior (the readonly bubble intercepts first anyway) while edit-mode
	// clicks stay in the document.
	openOnClick: 'whenNotEditable'
}).extend({
	parseMarkdown: (token: MarkdownToken, helpers: MarkdownParseHelpers) => {
		const href = String(token.href ?? '');
		const candidate = href
			.trim()
			// eslint-disable-next-line no-control-regex
			.replace(/^[\x00-\x20]+/, '')
			// eslint-disable-next-line no-control-regex
			.replace(/[\x00-\x1F\x7F\s]/g, '');
		// Schemeless loopback (localhost/127.x/[::1], optional port/path):
		// same allowlist as link-url.ts `isSafeHref` — without this
		// `[dev](localhost:3000/x)` loses its mark on import while the typed
		// equivalent normalizes to http://. Stored normalized, like
		// `normalizeUrl`, so typed and imported agree.
		let normalized = candidate;
		const isLoopback = /^(localhost|127(?:\.\d{1,3}){3}|\[::1\])(:\d+)?([/?#].*)?$/i.test(
			candidate
		);
		if (isLoopback) normalized = `http://${candidate}`;
		const hasProtocol = /^[a-z][a-z0-9+.-]*:/i.test(candidate);
		const lower = candidate.toLowerCase();
		const allowed =
			isLoopback ||
			SAFE_PROTOCOLS.some((p) => lower.startsWith(`${p}:`)) ||
			lower.startsWith(`${FILE_PROTOCOL}:`);
		if (hasProtocol && !allowed) {
			return helpers.parseInline(token.tokens || []);
		}
		if (!candidate) {
			// Whitespace/control-only destination: no usable href — keep the
			// text, drop the mark instead of persisting a `"   "` href.
			return helpers.parseInline(token.tokens || []);
		}
		// Store the normalized candidate (not the verbatim href): leading /
		// obfuscated whitespace is stripped, so ` https://…` round-trips
		// cleanly instead of persisting the raw variant.
		return helpers.applyMark('link', helpers.parseInline(token.tokens || []), {
			href: normalized,
			title: token.title || null
		});
	}
});
