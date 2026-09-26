// ---------------------------------------------------------------------------
// Markdown → ProseMirror JSON, server-side (Word and WordPress imports).
//
// The import pipeline converts source HTML to markdown (turndown), then must
// produce the JSON document the KB stores (see docs/frontend-conventions.md).
// The editor's own markdown parser (`@tiptap/markdown`'s MarkdownManager) runs
// headless — no DOM, no editor instance — so the conversion here uses the
// SAME extensions as the editor (via ../extensions.ts) to guarantee the
// produced node types and attrs match the editor's schema. Everything is
// dynamically imported so the ~200 KB of tiptap packages only load when an
// import actually runs, not at startup.
// ---------------------------------------------------------------------------

import type { MarkdownManager } from '@tiptap/markdown';
import { createNodeFromContent, getSchema, type JSONContent } from '@tiptap/core';
import type { Schema } from '@tiptap/pm/model';
import { isSafeCssColor } from '../constants';
import { isSafeHref } from '../link-url';

let managerPromise: Promise<MarkdownManager> | null = null;
let schemaPromise: Promise<Schema> | null = null;

async function getImportSchema(): Promise<Schema> {
	schemaPromise ??= (async () => {
		const { createImportExtensions } = await import('../extensions');
		return getSchema(await createImportExtensions());
	})().catch((err) => {
		schemaPromise = null;
		throw err;
	});
	return schemaPromise;
}

/**
 * Hard cap on tree depth for the attribute walk below. A parsed document
 * never nests anywhere near this legitimately; a pathological one (tens of
 * thousands of stacked blockquotes, still inside `MAX_MARKDOWN_BYTES`) would
 * otherwise overflow the call stack and surface as an opaque 500 instead of
 * the usual import-failure signal. Past the cap the subtree is accepted
 * without inspection — the import is already schema-validated above, so this
 * only weakens the URL/color audit, not the shape check.
 */
const MAX_IMPORT_DEPTH = 100;

function hasSafeImportedAttributes(node: JSONContent, depth = 0): boolean {
	if (depth > MAX_IMPORT_DEPTH) return true;
	const attrs = node.attrs ?? {};
	if (node.type === 'image' && !isSafeHref(String(attrs.src ?? ''))) return false;
	if (
		(node.type === 'textStyle' || node.type === 'highlight') &&
		attrs.color != null &&
		!isSafeCssColor(attrs.color)
	)
		return false;
	if (
		(node.type === 'tableCell' || node.type === 'tableHeader') &&
		attrs.align != null &&
		!['left', 'center', 'right'].includes(String(attrs.align))
	)
		return false;
	if (
		(node.type === 'heading' || node.type === 'paragraph') &&
		attrs.textAlign != null &&
		!['left', 'center', 'right', 'justify'].includes(String(attrs.textAlign))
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
	return (node.content ?? []).every((child) => hasSafeImportedAttributes(child, depth + 1));
}

async function getManager(): Promise<MarkdownManager> {
	managerPromise ??= (async () => {
		const [{ MarkdownManager }, { createImportExtensions }] = await Promise.all([
			import('@tiptap/markdown'),
			import('../extensions')
		]);
		return new MarkdownManager({ extensions: await createImportExtensions() });
	})().catch((err) => {
		// Transient failure (chunk load, cold start) must not poison every
		// later import until restart — same reset pattern as
		// code-block-highlight's extrasPromise.
		managerPromise = null;
		throw err;
	});
	return managerPromise;
}

/**
 * Cap for markdown imports (bytes): the .docx import rejects inputs over
 * 50 MB, and the markdown path needs the same backstop so a pathological
 * input cannot OOM the parse. 10 MB of markdown is orders of magnitude
 * beyond a real document. Deep-import from
 * `$lib/editor/server/to-json` — `server/` has no barrel by intent (server
 * code must never leak into the client barrel).
 */
export const MAX_MARKDOWN_BYTES = 10 * 1024 * 1024;

/**
 * Convert imported markdown to the stored JSON document. Empty documents
 * serialize to '' to match the editor's `getJSON()` convention.
 */
export async function markdownToPageContent(markdown: string): Promise<string> {
	const bytes =
		typeof Buffer !== 'undefined' ? Buffer.byteLength(markdown, 'utf8') : markdown.length * 3;
	if (bytes > MAX_MARKDOWN_BYTES) {
		throw new Error(
			`Import too large (${(bytes / 1024 / 1024).toFixed(1)} MB — maximum ${MAX_MARKDOWN_BYTES / 1024 / 1024} MB).`
		);
	}
	const manager = await getManager();
	const doc = manager.parse(markdown);
	if (doc.content && doc.content.length > 0) {
		try {
			createNodeFromContent(doc, await getImportSchema(), { errorOnInvalidContent: true });
		} catch (error) {
			throw new Error('Imported markdown produced invalid editor content.', { cause: error });
		}
	}
	if (!hasSafeImportedAttributes(doc)) {
		throw new Error('Imported markdown contained unsafe editor content.');
	}
	return doc.content && doc.content.length > 0 ? JSON.stringify(doc) : '';
}
