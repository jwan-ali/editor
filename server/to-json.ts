// ---------------------------------------------------------------------------
// Markdown → ProseMirror JSON, server-side (Word and WordPress imports).
//
// The import pipeline converts source HTML to markdown (turndown), then must
// produce the JSON document the KB stores (see docs/frontend-conventions.md).
// The editor's own markdown parser (`@tiptap/markdown`'s MarkdownManager) runs
// headless — no DOM, no editor instance — so the conversion here uses the SAME
// extensions as the editor to guarantee the produced node types and attrs
// match the editor's schema. Everything is dynamically imported so the ~200 KB
// of tiptap packages only load when an import actually runs, not at startup.
//
// The Markdown/Placeholder/SlashCommand/CodeBlockHighlight extensions are
// intentionally absent: Markdown is the editor wiring (the manager is
// constructed directly), the other two are UI-only, and CodeBlockHighlight
// would pull lowlight into the server — the plain CodeBlock node type (same
// name, same `language` attr) is what the schema needs.
// ---------------------------------------------------------------------------

import type { MarkdownManager } from '@tiptap/markdown';
import { SafeLink } from '../safe-link';

let managerPromise: Promise<MarkdownManager> | null = null;

async function getManager(): Promise<MarkdownManager> {
	managerPromise ??= (async () => {
		const [
			{ MarkdownManager },
			{ StarterKit },
			{ Image },
			{ CodeBlock },
			{ TableKit },
			{ TaskList },
			{ TaskItem }
		] = await Promise.all([
			import('@tiptap/markdown'),
			import('@tiptap/starter-kit'),
			import('@tiptap/extension-image'),
			import('@tiptap/extension-code-block'),
			import('@tiptap/extension-table'),
			import('@tiptap/extension-task-list'),
			import('@tiptap/extension-task-item')
		]);
		return new MarkdownManager({
			extensions: [
				StarterKit.configure({ link: false, codeBlock: false }),
				SafeLink,
				Image,
				CodeBlock,
				TableKit,
				TaskList,
				TaskItem.configure({ nested: true })
			]
		});
	})();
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
