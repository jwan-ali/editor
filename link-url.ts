// Link URL normalization shared by every link apply path (toolbar panel,
// hover-bubble edit form). Keeps the page's own relative URLs intact while
// making bare domains usable.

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
	if (/^(https?|mailto|tel|ftp|file):/i.test(value)) return value;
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
