// Client-side markdown export for KB pages. The document is stored as
// ProseMirror JSON; markdown is a one-way serialization (`editor.getMarkdown()`),
// so exporting is a pure download — nothing round-trips back through markdown.

import { safeFilenameBase, stripOwnExtension } from './filename';
import { clickTransientAnchor } from './menu-dom';

/** How long the blob URL lives before revocation (Firefox/mobile need a tick). */
export const REVOKE_OBJECT_URL_MS = 1000;

/**
 * Turns a page title into a safe download filename. The extension policy is
 * `filename.ts`'s `stripOwnExtension` — the same one the `.docx` endpoint uses —
 * so `notes.md` does not become `notes.md.md` from one route and
 * `Report.docx.docx` from the other. `.txt` is intentionally NOT stripped (a
 * `.txt` title is not a markdown stem — `notes.txt` downloads as `notes-txt.md`
 * via the stem sanitizer). Nullish titles become `'untitled'` (same as
 * `safeFilenameBase` — a route handing `undefined` must not throw).
 */
export function markdownFilename(title: string | null | undefined): string {
	return `${safeFilenameBase(stripOwnExtension((title ?? '').trim()))}.md`;
}

/**
 * Triggers a browser download of `markdown` as a .md file.
 *
 * **Returns whether the download was actually STARTED**, and every early exit is
 * `false`. This used to return `void` and discard `clickTransientAnchor`'s own
 * boolean, so three genuinely different failures were indistinguishable from
 * success: a CSP that blocks the synthetic click, a missing `document.body` to
 * mount the anchor on, and a browser that refuses the download. The production
 * caller had no way to tell, so "Export markdown" silently did nothing.
 *
 * `false` is a legitimate answer on the server — a barrel-exported helper an SSR
 * `load` may call — which is why it is a boolean rather than a throw.
 *
 * The first parameter is a TITLE, not a filename, and it was called `filename`
 * while being handed straight to {@link markdownFilename}, whose parameter is
 * `title`. Nothing in the body can tell the difference — the two names are the
 * only place the distinction exists — so a host reading this signature and
 * passing an actual filename got `notes.txt` → `notes-txt.md`, because
 * `markdownFilename` strips only this module's own extensions. The one
 * production caller already passed a title, with a comment saying so, which is
 * how the contract was carried by a caller instead of by the signature.
 *
 * `container` is where the transient anchor mounts — pass the host's container
 * when the page runs inside a shadow root (defaults to body, same seam as
 * `pickImageFile`).
 */
export function downloadMarkdownFile(
	title: string,
	markdown: string,
	container?: HTMLElement | DocumentFragment
): boolean {
	if (typeof document === 'undefined' || typeof URL === 'undefined') return false;
	const a = document.createElement('a');
	const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' });
	const url = URL.createObjectURL(blob);
	try {
		a.href = url;
		// Sanitize: the download attribute flows into the filesystem.
		// (`markdownFilename` strips this module's own trailing extension — pass the
		// raw title.)
		a.download = markdownFilename(title);
		// The shared transient-anchor seam, same as `openInNewTab`: attached for
		// the click (older WebKit ignores clicks on detached nodes) and removed
		// in a `finally`, so a throwing click cannot strand it in the DOM.
		return clickTransientAnchor(a, container);
	} finally {
		// Deferred: revoking synchronously can pull the URL before the browser
		// has taken its own reference for the download (notably Firefox/mobile).
		// In `finally` so a CSP-blocked click cannot leak the object URL.
		setTimeout(() => URL.revokeObjectURL(url), REVOKE_OBJECT_URL_MS);
	}
}
