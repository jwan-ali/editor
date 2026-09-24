// ---------------------------------------------------------------------------
// Stored KB content → .docx, server-side (Word export only).
//
// The stored ProseMirror JSON document is serialized to HTML with the
// editor's own headless renderer (`@tiptap/html`'s `generateHTML`, over the
// same extensions as the editor — mirroring how the WordPress import parses
// markdown with the editor's own parser, see ../to-json.ts), then the
// HTML is converted to a .docx buffer by `html-to-docx`. Both are pure JS and
// dynamically imported so they only load when an export actually runs. See
// docs/details/kb-word-import-export.md.
// ---------------------------------------------------------------------------

import type { JSONContent } from '@tiptap/core';

/** Fresh fallback document for any content the schema cannot load. A
 * factory (not a shared const): the object is handed downstream, which
 * promises nothing about non-mutation, so each fallback gets its own. */
function emptyDoc(): JSONContent {
	return { type: 'doc', content: [] };
}

export function sanitizeExportImages(node: JSONContent): JSONContent {
	const attrs = { ...(node.attrs ?? {}) };
	if (node.type === 'image' && typeof attrs.src === 'string') {
		const src = attrs.src.trim();
		if (!(src.startsWith('/uploads/') || /^data:image\/(?:png|jpeg|jpg|gif|webp);/i.test(src)))
			attrs.src = '';
	}
	return {
		...node,
		...(Object.keys(attrs).length ? { attrs } : {}),
		content: node.content?.map(sanitizeExportImages)
	};
}

/** Parse stored content defensively: invalid JSON or a valid-JSON non-doc
 * (e.g. a persisted `{}`) falls back to an empty document instead of
 * throwing into a 500 — mirroring the editor's own `onContentError`
 * contract on the mount path (see `mount-editor.ts`). Uses console.warn as
 * the server breadcrumb (no app logger inside the portable module); callers
 * seeing repeated warnings should surface their own signal. */
function safeParseContent(content: string): JSONContent {
	if (!content) return emptyDoc();
	let parsed: unknown;
	try {
		parsed = JSON.parse(content);
	} catch {
		console.warn('Editor: stored content is not valid JSON — exporting an empty document.');
		return emptyDoc();
	}
	if (!parsed || typeof parsed !== 'object' || (parsed as { type?: unknown }).type !== 'doc') {
		console.warn('Editor: stored content is not a valid document — exporting an empty document.');
		return emptyDoc();
	}
	return parsed as JSONContent;
}

/**
 * Convert stored KB content (ProseMirror JSON, '' for empty) to a .docx
 * buffer. `title` becomes the document's core-properties title (truncated —
 * core-properties carries no length limit, but an uncapped heading would
 * bloat every export). Cap shared with the import path (`WORD_TITLE_MAX`,
 * UTF-16 chars).
 */
import { WORD_TITLE_MAX } from './convert';
export async function pageContentToDocx(content: string, title: string): Promise<Buffer> {
	const doc = sanitizeExportImages(safeParseContent(content));

	const html = await docToHtml(doc);
	const { default: htmlToDocx } = await import('html-to-docx');
	// html-to-docx's parser crashes on a completely empty body (no element to
	// convert); an empty KB page still exports as an empty paragraph. The
	// second arg is the library's header/footer slot (unused → null).
	const safeTitle = title.length > WORD_TITLE_MAX ? title.slice(0, WORD_TITLE_MAX) : title;
	const buf = await htmlToDocx(html || '<p></p>', null, { title: safeTitle });
	// Node returns a Buffer; the @types cover the browser path
	// (ArrayBuffer | Blob) — pass Buffers through unwrapped for version drift.
	if (typeof Buffer !== 'undefined' && Buffer.isBuffer(buf)) return buf;
	return Buffer.from(buf as ArrayBuffer);
}

async function docToHtml(doc: JSONContent): Promise<string> {
	try {
		const [{ generateHTML }, { createExportExtensions }] = await Promise.all([
			import('@tiptap/html'),
			import('../../extensions')
		]);
		return generateHTML(doc, await createExportExtensions());
	} catch (error) {
		console.warn('Editor: stored content could not be rendered for DOCX export.', error);
		return '<p></p>';
	}
}
