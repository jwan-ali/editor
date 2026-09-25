// Link URL normalization shared by every link apply path (toolbar panel,
// hover-bubble edit form). Keeps the page's own relative URLs intact while
// making bare domains usable.

import { FILE_PROTOCOL, SAFE_PROTOCOLS } from './constants';
import type { Editor, JSONContent } from '@tiptap/core';

// Single source of truth for "already has a usable protocol" — shares the
// `constants.ts` allowlist so a URL accepted here is never stripped by SafeLink.
function escapeRegExp(s: string): string {
	return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
const ALLOWED_URL_RE = new RegExp(
	`^(${[...SAFE_PROTOCOLS, FILE_PROTOCOL].map(escapeRegExp).join('|')}):`,
	'i'
);

// File-ish suffixes that share the bare-domain shape (`notes.md` vs
// `example.com`). Matched only when the value carries no path/query/fragment
// — `docs/report.pdf` never reaches the domain branch (it contains a slash).
const FILE_LIKE_EXTENSIONS = new Set([
	'md',
	'markdown',
	'txt',
	'pdf',
	'doc',
	'docx',
	'xls',
	'xlsx',
	'ppt',
	'pptx',
	'csv',
	'json',
	'xml',
	'yml',
	'yaml',
	'log',
	'png',
	'jpg',
	'jpeg',
	'gif',
	'svg',
	'webp',
	'avif',
	'ico',
	'bmp',
	'heic',
	'heif',
	'mp3',
	'mp4',
	'wav',
	'avi',
	'mov',
	'webm',
	'ogg',
	'zip',
	'tar',
	'gz',
	'tgz',
	'rar',
	'7z',
	'tex',
	'epub',
	'html',
	'htm',
	'css',
	'js',
	'mjs',
	'cjs',
	'ts',
	'map',
	'woff',
	'woff2',
	'ttf',
	'otf',
	'eot'
]);

/**
 * Normalize a user-typed URL for the `link` mark:
 * - trims whitespace
 * - prepends `https://` for bare domains (`weblars.com/x`, `www.x.com`)
 * - prepends `mailto:` for `user@host` shapes
 * - leaves anything already absolute (`https:`, `http:`, `mailto:`, `tel:`),
 *   anchors (`#x`), and site-relative paths (`/x`, `../x`) untouched
 * - empty/null returns '' so callers can treat it as "remove link"
 *
 * The scheme test runs against a C0/DEL/whitespace-stripped copy (the same
 * rule as `isSafeHref` — the URL parser drops those at click time, so
 * `https:\t//x` must normalize as https, not as a bare domain) and a
 * scheme-matched URL returns the stripped candidate, mirroring what
 * `SafeLink` stores.
 *
 * Internal spaces are preserved in the RETURNED value (a relative
 * `my notes/page` stays verbatim — the browser encodes it on click), while
 * the scheme TEST strips them everywhere so `java\tscript:` cannot hide an
 * executable protocol behind whitespace. Same split as `isSafeHref`, which
 * only ever tests (it returns a boolean, never a URL).
 */
export function normalizeUrl(raw: string | null | undefined): string {
	const value = raw?.trim() ?? '';
	if (!value) return '';
	// eslint-disable-next-line no-control-regex
	const stripped = value.replace(/[\x00-\x1F\x7F\s]/g, '');
	if (!stripped) return '';
	if (ALLOWED_URL_RE.test(stripped)) return stripped;
	if (
		value.startsWith('#') ||
		value.startsWith('/') ||
		value.startsWith('./') ||
		value.startsWith('../')
	) {
		return value;
	}
	// user@host → mailto (no scheme, contains @ before any slash).
	// Dotless hosts (`user@localhost`, `user@intranet`) count too — without
	// this they fall through as relative paths and resolve to a 404.
	if (/^[^\s/@]+@[^\s/@/]+(\.[^\s/@/]+)*$/.test(value) && value.includes('@'))
		return `mailto:${value}`;
	// Dev-server/loopback shapes without a scheme (`localhost:3000/x`,
	// `127.0.0.1:4000`, `[::1]:4000`): the bare-domain branch below needs a
	// dot, so without this they stay scheme-less and resolve as relative
	// paths (404) even though `isSafeHref` accepts them. Normalize to http.
	if (/^(localhost|127(?:\.\d{1,3}){3}|\[::1\])(:\d+)?([/?#].*)?$/i.test(stripped))
		return `http://${stripped}`;
	// bare domain: something-dot-something TLD-ish at the start, no spaces.
	// The `{2,}` floor rejects single-char suffixes (`a.b`, filenames like
	// `notes.c`) so only plausible TLDs gain `https://`. Filenames
	// (`notes.md`, `report.pdf`) match the same shape — when there
	// is no path/query/fragment and the suffix is a known file extension,
	// leave the value verbatim instead of pointing it at a bogus https host.
	// Custom-host ports (`intranet:3000`) intentionally fall through verbatim
	// here AND fail `isSafeHref` (unknown `intranet:` scheme): an unschemed
	// `host:port` is indistinguishable from an executable scheme, so the safe
	// default is reject — use `http://intranet:3000` explicitly. Loopback
	// (`localhost`, `127.x`, `[::1]`) is the deliberate exception, allowlisted
	// in both functions.
	if (/^[^\s/]+\.[^\s/]{2,}([/?#].*)?$/.test(value)) {
		const bare = /^([^\s/?#]+)$/.exec(value);
		if (bare) {
			const suffix = value.slice(value.lastIndexOf('.') + 1).toLowerCase();
			if (FILE_LIKE_EXTENSIONS.has(suffix)) return value;
		}
		return `https://${value}`;
	}
	return value;
}

/**
 * Whether `url` is safe to open/navigate to: an allowlisted absolute protocol
 * (`SAFE_PROTOCOLS` + explicit `file:`), a same-page anchor, a site-relative
 * path, or a protocol-less value (bare domain, relative file, and
 * protocol-relative `//host/…` — resolved by the browser without an
 * executable scheme, so allowed by intent) the browser resolves without a
 * scheme. Anything else (`javascript:`, `data:`, `vbscript:`, `blob:`, …) is
 * rejected. C0 controls / DEL / whitespace are stripped everywhere (not just
 * leading) before the scheme test — the URL parser drops them at click time,
 * so `java\tscript:` / `java\x00script:` must not pass as "relative"
 * (defense-in-depth alongside `SafeLink`).
 */
export function isSafeHref(raw: string | null | undefined): boolean {
	if (!raw) return false;
	// eslint-disable-next-line no-control-regex
	const value = raw.trim().replace(/^[\x00-\x20]+/, '');
	if (!value) return false;
	if (
		value.startsWith('#') ||
		value.startsWith('/') ||
		value.startsWith('./') ||
		value.startsWith('../')
	) {
		return true;
	}
	// Scheme test runs against a fully-stripped copy so interior obfuscation
	// cannot hide an executable protocol.
	// eslint-disable-next-line no-control-regex
	const test = value.replace(/[\x00-\x1F\x7F\s]/g, '');
	if (ALLOWED_URL_RE.test(test)) return true;
	// Dev-server/loopback shapes (`localhost`, `127.0.0.1`, `[::1]`, each
	// with optional port/path): no dot, so they never reach the bare-domain
	// branch — and the generic scheme test below would read `localhost:` as
	// an unknown scheme and reject them. Allowlisted explicitly: none can
	// execute script (the browser treats them as hostnames that simply fail
	// to resolve off-host), and blocking them breaks pasted dev links.
	if (/^(localhost|127(?:\.\d{1,3}){3}|\[::1\])(:\d+)?([/?#].*)?$/i.test(test)) return true;
	// No scheme at all → browser-resolved relative, never executable.
	if (!/^[a-z][a-z0-9+.-]*:/i.test(test)) return true;
	return false;
}

/** Open `url` in a new tab via a transient anchor (noopener+noreferrer). No-op when
 * `url` is empty or uses a non-allowlisted protocol (e.g. `javascript:` from
 * a typed draft or legacy stored content) — see `isSafeHref`. Shared by the
 * context-menu Open action and the link form's "open draft" button. `container`
 * is where the transient anchor mounts — pass the host's container when the
 * page runs inside a shadow root (defaults to body, same seam as
 * `pickImageFile`/`downloadMarkdownFile`). The
 * anchor is attached (not detached): older Safari/WebKit ignores clicks on
 * nodes outside the document. */
export function openInNewTab(
	url: string | null | undefined,
	container?: HTMLElement | DocumentFragment | null
): void {
	if (!url || !isSafeHref(url)) return;
	if (typeof document === 'undefined') return;
	const a = document.createElement('a');
	a.href = url;
	a.target = '_blank';
	a.rel = 'noopener noreferrer';
	const target = container ?? document.body;
	// Head-phase SSR/hydration can hand us a null body — nothing to mount to.
	if (!target) return;
	target.appendChild(a);
	a.click();
	a.remove();
}

/**
 * Collapse runs of whitespace (spaces, tabs, newlines from pasted
 * selections) so a display-text comparison is not defeated by layout
 * whitespace. Internal single spaces survive — only the comparison
 * normalizes, never the stored text.
 */
function collapseWS(s: string): string {
	return s.replace(/\s+/g, ' ').trim();
}

/**
 * Apply a link from the two-field (Text + URL) dialog. The single entry
 * point for the toolbar form and the bubble edit form, so both surfaces
 * share the collapsed-caret fix:
 *
 * - Empty URL → remove the link (`extendMarkRange` + `unsetLink`), matching
 *   the old single-field "clear to remove" behavior.
 * - Collapsed caret outside a link → INSERT a new linked text node at the
 *   caret (`display text || url`). Never `setLink` on a collapsed
 *   selection: that sets a stored mark, so everything typed afterwards
 *   stayed linked with no visible feedback (the bug this replaces).
 * - Range selection (or caret inside a link) with edited text → replace the
 *   target range with the new text carrying the link. The range is expanded
 *   with `extendMarkRange('link')` first so editing a collapsed link's text
 *   replaces the whole link, not just the caret.
 * - Otherwise (text unchanged / empty meaning "keep") → `extendMarkRange` +
 *   `setLink`, the historical selection path.
 */
export function applyLink(
	editor: Editor,
	rawUrl: string | null | undefined,
	rawText: string | null | undefined
): 'applied' | 'removed' | 'failed' {
	const url = normalizeUrl(rawUrl);
	if (!url) {
		return editor.chain().focus().extendMarkRange('link').unsetLink().run() === false
			? 'failed'
			: 'removed';
	}
	// `insertContent` with link marks bypasses tiptap's `setLink` protocol
	// filter — never insert an executable scheme verbatim. Unsafe input
	// removes the link instead of creating an `href="javascript:…"`.
	if (!isSafeHref(url)) {
		return editor.chain().focus().extendMarkRange('link').unsetLink().run() === false
			? 'failed'
			: 'removed';
	}
	const text = rawText?.trim() ?? '';
	const sel = editor.state.selection;
	const inLink = editor.isActive('link');
	// Fresh insert: no selection to attach to, so create the linked text.
	if (sel.empty && !inLink) {
		const display = text || url;
		return editor
			.chain()
			.focus()
			.insertContent({
				type: 'text',
				text: display,
				marks: [{ type: 'link', attrs: { href: url } }]
			})
			.run() === false
			? 'failed'
			: 'applied';
	}
	// Edited display text → replace the target range (expanded to the whole
	// link when the caret sits inside one). Compared whitespace-insensitively:
	// `textBetween` joins block gaps with spaces while the dialog holds raw
	// newlines, so an exact compare mis-detected unchanged multi-line text
	// as edited.
	if (text) {
		let current = '';
		if (!sel.empty) {
			try {
				current = editor.state.doc.textBetween(sel.from, sel.to, ' ');
			} catch {
				// Selection out of range after unmount/schema change — treat as empty.
				current = '';
			}
		}
		if (collapseWS(text) !== collapseWS(current)) {
			if (editor.chain().focus().extendMarkRange('link').run() === false) return 'failed';
			const { from, to } = editor.state.selection;
			const content: JSONContent = {
				type: 'text',
				text,
				marks: [{ type: 'link', attrs: { href: url } }]
			};
			const inserted =
				from === to
					? editor.chain().focus().insertContent(content).run()
					: editor.chain().focus().insertContentAt({ from, to }, content).run();
			return inserted === false ? 'failed' : 'applied';
		}
	}
	return editor.chain().focus().extendMarkRange('link').setLink({ href: url }).run() === false
		? 'failed'
		: 'applied';
}
