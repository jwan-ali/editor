// Single source of truth for Tiptap extension sets — previously duplicated
// across Editor.svelte, server/to-json.ts and server/word/export.ts.
// Each factory dynamically imports only the extensions it needs so the
// ~200 KB tiptap graph never loads at startup.

import type { Extensions } from '@tiptap/core';

// ---------------------------------------------------------------------------
// Client (Editor.svelte)
// ---------------------------------------------------------------------------

/** Options for the client extension factory. */
export type ClientExtensionOpts = {
	/** Include / slash palette (edit mode only). */
	withSlash?: boolean;
};

export async function createClientExtensions(
	opts: ClientExtensionOpts = {}
): Promise<Extensions> {
	const { withSlash = false } = opts;

	const [
		{ StarterKit },
		{ SafeLink },
		{ Markdown },
		{ Placeholder },
		{ Image },
		{ TableKit },
		{ TaskList },
		{ TaskItem },
		{ CodeBlockHighlight },
		{ TextStyle },
		{ Color },
		{ Highlight },
		{ TextAlign },
		{ FindAndReplace }
	] = await Promise.all([
		import('@tiptap/starter-kit'),
		import('./safe-link'),
		import('@tiptap/markdown'),
		import('@tiptap/extension-placeholder'),
		import('@tiptap/extension-image'),
		import('@tiptap/extension-table'),
		import('@tiptap/extension-task-list'),
		import('@tiptap/extension-task-item'),
		import('./code-block-highlight'),
		import('@tiptap/extension-text-style'),
		import('@tiptap/extension-color'),
		import('@tiptap/extension-highlight'),
		import('@tiptap/extension-text-align'),
		import('@tiptap/extension-find-and-replace')
	]);

	const extensions: Extensions = [
		// StarterKit bundles Link + CodeBlock — both disabled to avoid
		// duplicate-name ProseMirror plugin crashes (SafeLink /
		// CodeBlockHighlight provide the real implementations).
		StarterKit.configure({ link: false, codeBlock: false }),
		SafeLink,
		// Markdown stays registered for `getMarkdown()` only — the form's
		// markdown tab is a read-only source view, see frontend-conventions.
		Markdown,
		Placeholder.configure({ placeholder: "Type '/' for commands…" }),
		Image,
		TableKit,
		TaskList,
		TaskItem.configure({ nested: true }),
		CodeBlockHighlight,
		// JSON-only formatting — stored inline, dropped from markdown export.
		// TextStyle must be registered or Color's setColor throws.
		TextStyle,
		Color,
		Highlight.configure({ multicolor: true }),
		TextAlign.configure({ types: ['heading', 'paragraph'] }),
		FindAndReplace.configure({ searchDebounceMs: 0, injectCSS: false })
	];

	if (withSlash) {
		const { SlashCommand } = await import('./slash-command.svelte.ts');
		extensions.push(SlashCommand);
	}

	return extensions;
}

// ---------------------------------------------------------------------------
// Server: markdown → JSON (WordPress / Word import)
// ---------------------------------------------------------------------------

export async function createImportExtensions(): Promise<Extensions> {
	const [
		{ StarterKit },
		{ SafeLink },
		{ Image },
		{ CodeBlock },
		{ TableKit },
		{ TaskList },
		{ TaskItem }
	] = await Promise.all([
		import('@tiptap/starter-kit'),
		import('./safe-link'),
		import('@tiptap/extension-image'),
		import('@tiptap/extension-code-block'),
		import('@tiptap/extension-table'),
		import('@tiptap/extension-task-list'),
		import('@tiptap/extension-task-item')
	]);

	return [
		StarterKit.configure({ link: false, codeBlock: false }),
		SafeLink,
		Image,
		CodeBlock,
		TableKit,
		TaskList,
		TaskItem.configure({ nested: true })
	];
}

// ---------------------------------------------------------------------------
// Server: JSON → HTML → .docx (Word export)
// ---------------------------------------------------------------------------

export async function createExportExtensions(): Promise<Extensions> {
	const [
		{ StarterKit },
		{ SafeLink },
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
		import('@tiptap/starter-kit'),
		import('./safe-link'),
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

	return [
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
	];
}
