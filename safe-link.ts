import { Link } from '@tiptap/extension-link';
import type { MarkdownParseHelpers, MarkdownToken } from '@tiptap/core';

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
// Mirror of the tiptap Link extension's default `protocols` list — copied
// by hand because the extension does not export it. Re-check on every tiptap
// upgrade: if upstream adds a protocol, markdown links using it will be
// stripped here until this list matches. Exported so link-url normalisation
// stays aligned — a URL accepted by normalizeUrl must not be stripped here.
export const SAFE_PROTOCOLS = [
	'http',
	'https',
	'ftp',
	'ftps',
	'mailto',
	'tel',
	'callto',
	'sms',
	'cid',
	'xmpp'
] as const;

/**
 * Extra non-executable protocol allowed alongside `SAFE_PROTOCOLS`.
 * Kept out of the upstream-mirrored list on purpose (it is not a tiptap
 * default): `file:` links round-trip through markdown export → import
 * instead of silently losing their mark. `link-url.ts` builds its
 * allowlist from both, so a URL accepted there is never stripped here.
 */
export const FILE_PROTOCOL = 'file';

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
export const SafeLink = Link.extend({
	parseMarkdown: (token: MarkdownToken, helpers: MarkdownParseHelpers) => {
		const href = String(token.href ?? '');
		const candidate = href
			.trim()
			// eslint-disable-next-line no-control-regex
			.replace(/^[\x00-\x20]+/, '')
			// eslint-disable-next-line no-control-regex
			.replace(/[\x00-\x1F\x7F\s]/g, '');
		const hasProtocol = /^[a-z][a-z0-9+.-]*:/i.test(candidate);
		const lower = candidate.toLowerCase();
		const allowed =
			SAFE_PROTOCOLS.some((p) => lower.startsWith(`${p}:`)) ||
			lower.startsWith(`${FILE_PROTOCOL}:`);
		if (hasProtocol && !allowed) {
			return helpers.parseInline(token.tokens || []);
		}
		// Store the normalized candidate (not the verbatim href): leading /
		// obfuscated whitespace is stripped, so ` https://…` round-trips
		// cleanly instead of persisting the raw variant.
		return helpers.applyMark('link', helpers.parseInline(token.tokens || []), {
			href: candidate || href,
			title: token.title || null
		});
	}
});
