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
import { SafeLink } from '../../safe-link';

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

/**
 * Serialize the stored JSON document to HTML. The extension set mirrors the
 * editor minus the UI-only extensions (SlashCommand, Placeholder, find &
 * replace, CodeBlockHighlight — plain CodeBlock renders the `language` attr).
 * The JSON-only formatting marks (TextStyle/Color/Highlight/TextAlign) must be
 * registered or generateHTML would not know their marks.
 */
async function docToHtml(doc: JSONContent): Promise<string> {
	const [
		{ generateHTML },
		{ StarterKit },
		{ Image },
		{ CodeBlock },
		{ TableKit },
		{ TaskList },
		{ TaskItem },
		{ TextStyle },
		{ Color },
		{ Highlight },
		{ TextAlign }
	] = await Promise.all([
		import('@tiptap/html'),
		import('@tiptap/starter-kit'),
		import('@tiptap/extension-image'),
		import('@tiptap/extension-code-block'),
		import('@tiptap/extension-table'),
		import('@tiptap/extension-task-list'),
		import('@tiptap/extension-task-item'),
		import('@tiptap/extension-text-style'),
		import('@tiptap/extension-color'),
		import('@tiptap/extension-highlight'),
		import('@tiptap/extension-text-align')
	]);

	return generateHTML(doc, [
		StarterKit.configure({ link: false, codeBlock: false }),
		SafeLink,
		Image,
		CodeBlock,
		TableKit,
		TaskList,
		TaskItem.configure({ nested: true }),
		TextStyle,
		Color,
		Highlight.configure({ multicolor: true }),
		TextAlign.configure({ types: ['heading', 'paragraph'] })
	]);
}
