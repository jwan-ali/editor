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

/**
 * Convert stored KB content (ProseMirror JSON, '' for empty) to a .docx
 * buffer. `title` becomes the document's core-properties title.
 */
export async function pageContentToDocx(content: string, title: string): Promise<Buffer> {
	const doc: JSONContent = content
		? (JSON.parse(content) as JSONContent)
		: { type: 'doc', content: [] };

	const html = await docToHtml(doc);
	const { default: htmlToDocx } = await import('html-to-docx');
	// html-to-docx's parser crashes on a completely empty body (no element to
	// convert); an empty KB page still exports as an empty paragraph.
	const buf = await htmlToDocx(html || '<p></p>', null, { title });
	// The @types declaration covers the browser path (ArrayBuffer | Blob); on
	// Node it is a Buffer, so wrap the ArrayBuffer view.
	return Buffer.from(buf as ArrayBuffer);
}

async function docToHtml(doc: JSONContent): Promise<string> {
	const [{ generateHTML }, { createExportExtensions }] = await Promise.all([
		import('@tiptap/html'),
		import('../../extensions')
	]);
	return generateHTML(doc, await createExportExtensions());
}
