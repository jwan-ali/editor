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

let managerPromise: Promise<MarkdownManager> | null = null;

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
 * Convert imported markdown to the stored JSON document. Empty documents
 * serialize to '' to match the editor's `getJSON()` convention.
 */
export async function markdownToPageContent(markdown: string): Promise<string> {
	const manager = await getManager();
	const doc = manager.parse(markdown);
	return doc.content && doc.content.length > 0 ? JSON.stringify(doc) : '';
}
