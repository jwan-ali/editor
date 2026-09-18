// Link URL normalization shared by every link apply path (toolbar panel,
// hover-bubble edit form). Keeps the page's own relative URLs intact while
// making bare domains usable.

import { SAFE_PROTOCOLS } from './safe-link';

// Single source of truth for "already has a usable protocol" — shares
// SafeLink's allowlist so a URL accepted here is never stripped there.
// `file:` is NOT in SafeLink (and stays stripped from markdown imports), but
// a user explicitly typing a file URL should still be kept verbatim.
const ALLOWED_URL_RE = new RegExp(`^(${[...SAFE_PROTOCOLS, 'file'].join('|')}):`, 'i');

/**
 * Normalize a user-typed URL for the `link` mark:
 * - trims whitespace
 * - prepends `https://` for bare domains (`weblars.com/x`, `www.x.com`)
 * - prepends `mailto:` for `user@host` shapes
 * - leaves anything already absolute (`https:`, `http:`, `mailto:`, `tel:`),
 *   anchors (`#x`), and site-relative paths (`/x`, `../x`) untouched
 * - empty/null returns '' so callers can treat it as "remove link"
 */
export function normalizeUrl(raw: string | null | undefined): string {
	const value = raw?.trim() ?? '';
	if (!value) return '';
	if (ALLOWED_URL_RE.test(value)) return value;
	if (
		value.startsWith('#') ||
		value.startsWith('/') ||
		value.startsWith('./') ||
		value.startsWith('../')
	) {
		return value;
	}
	// user@host → mailto (no scheme, contains @ before any slash)
	if (/^[^\s/]+@[^\s/]+\.[^\s/]+$/.test(value)) return `mailto:${value}`;
	// bare domain: something-dot-something TLD-ish at the start, no spaces
	if (/^[^\s/]+\.[^\s/]{2,}([/?#].*)?$/.test(value)) return `https://${value}`;
	return value;
}

/** Open `url` in a new tab via a transient anchor (noopener). No-op when
 * `url` is empty. Shared by the context-menu Open action and the link
 * form's "open draft" button. The anchor is attached (not detached): older
 * Safari/WebKit ignores clicks on nodes outside the document. */
export function openInNewTab(url: string | null | undefined): void {
	if (!url) return;
	const a = document.createElement('a');
	a.href = url;
	a.target = '_blank';
	a.rel = 'noopener';
	document.body.appendChild(a);
	a.click();
	a.remove();
}
