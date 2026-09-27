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
import { isHttpOrRootRelativeUrl, isSafeHref } from './link-url';

// --- Allowlists -------------------------------------------------------------

/** Cell `align` values a table cell may carry. */
export const TABLE_ALIGNMENTS: ReadonlySet<string> = new Set(['left', 'center', 'right']);

/** `textAlign` values a heading/paragraph may carry (cells cannot justify). */
const TEXT_ALIGNMENTS: ReadonlySet<string> = new Set(['left', 'center', 'right', 'justify']);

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
 * `<img>`. `isHttpOrRootRelativeUrl` plus an inert `data:` image, which makes
 * no network request and is what the DOCX embedding path needs.
 */
export function isSafeImageSource(value: string | null | undefined): boolean {
	if (!value) return false;
	return isHttpOrRootRelativeUrl(value) || SAFE_DATA_IMAGE_RE.test(value);
}

/**
 * The STORE gate: the same shapes, MINUS `data:` — inline base64 is never
 * persisted. This is the stricter of the two, and it is what the stored-content
 * audit and the `parseHTML` side (content arriving from a paste or an import)
 * both use.
 *
 * The two were one call reading `isSafeHref`, which quietly meant the audit
 * rejected `data:` while the render side accepted it — a split nobody had
 * written down, and the KB save validator's rejection of inline base64 images
 * depends on it. Splitting them names the policy instead of leaving it to the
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
	if (!value) return false;
	return isHttpOrRootRelativeUrl(value);
}

// --- The walk ---------------------------------------------------------------

/**
 * Hard cap on tree depth for {@link hasSafeContentAttributes}. A real document
 * is a few levels deep; a pathologically nested one (tens of thousands of
 * stacked blockquotes, still inside the 10 MB content budget) would overflow
 * the call stack. Past the cap the subtree is accepted without inspection —
 * every caller schema-validates the document first, so this only weakens the
 * URL/colour audit, never the shape check.
 *
 * The DOCX exporter (`server/word/export.ts`) imports this same number for a
 * deliberately *different* past-cap policy — it truncates the subtree so the
 * export degrades instead of vanishing. The number is single-sourced and both
 * policies use the same `depth > cap` comparison, so "deeper than the cap" means
 * one thing across every walker in the module.
 */
export const MAX_CONTENT_WALK_DEPTH = 100;

/**
 * Whether every link destination, image source, authored colour and table
 * alignment in a document tree is safe to store.
 *
 * Shared by the markdown importer and the KB save validator, which audit the
 * same attributes on the same trees and used to carry near-identical walkers.
 */
export function hasSafeContentAttributes(node: JSONContent, depth = 0): boolean {
	if (depth > MAX_CONTENT_WALK_DEPTH) return true;
	const attrs = node.attrs ?? {};
	if (node.type === 'image' && !isStorableImageSource(String(attrs.src ?? ''))) return false;
	if (
		(node.type === 'textStyle' || node.type === 'highlight') &&
		attrs.color != null &&
		!isSafeCssColor(attrs.color)
	)
		return false;
	if (
		(node.type === 'tableCell' || node.type === 'tableHeader') &&
		attrs.align != null &&
		!TABLE_ALIGNMENTS.has(String(attrs.align))
	)
		return false;
	if (
		(node.type === 'heading' || node.type === 'paragraph') &&
		attrs.textAlign != null &&
		!TEXT_ALIGNMENTS.has(String(attrs.textAlign))
	)
		return false;
	for (const mark of node.marks ?? []) {
		if (mark.type === 'link' && !isSafeHref(String(mark.attrs?.href ?? ''))) return false;
		if (
			(mark.type === 'textStyle' || mark.type === 'highlight') &&
			mark.attrs?.color != null &&
			!isSafeCssColor(mark.attrs.color)
		)
			return false;
	}
	return (node.content ?? []).every((child) => hasSafeContentAttributes(child, depth + 1));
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
