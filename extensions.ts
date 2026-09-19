// Single source of truth for Tiptap extension sets — previously duplicated
// across Editor.svelte, server/to-json.ts and server/word/export.ts.
// Each factory dynamically imports only the extensions it needs so the
// ~200 KB tiptap graph never loads at startup.
//
// All three sets are the SAME base (StarterKit with Link/CodeBlock disabled +
// SafeLink + Image + a code block + TableKit + task list) plus per-surface
// deltas. The base lives in `baseExtensions()` so a node-registration change
// can no longer drift between the editor, the import parser and the exporter.

import type { Extensions } from '@tiptap/core';

type Extension = Extensions[number];

// ---------------------------------------------------------------------------
// Shared base
// ---------------------------------------------------------------------------

/**
 * The node/mark set every surface shares. StarterKit bundles Link + CodeBlock
 * — both disabled to avoid duplicate-name ProseMirror plugin crashes
 * (SafeLink / the caller's code block provide the real implementations).
 * TrailingNode is disabled too: it appends an empty paragraph after any
 * trailing non-paragraph block on the first transaction, so opening a page
 * that ends with a heading/image/table and clicking once lit the host's
 * dirty indicator with no visible change. Escaping a trailing node stays
 * possible through the GapCursor StarterKit still registers.
 */
function baseExtensions(
	parts: {
		StarterKit: {
			configure: (opts: { link: false; codeBlock: false; trailingNode: false }) => Extension;
		};
		SafeLink: Extension;
		Image: Extension;
		TableKit: Extension;
		TaskList: Extension;
		TaskItem: { configure: (opts: { nested: boolean }) => Extension };
	},
	codeBlock: Extension
): Extensions {
	return [
		parts.StarterKit.configure({ link: false, codeBlock: false, trailingNode: false }),
		parts.SafeLink,
		// Stock Image config: pasted web content keeps its remote `src`
		// verbatim (no stripping, no re-hosting) — deliberate policy, not an
		// oversight. Revisit if tracking/offline-view concerns change.
		parts.Image,
		codeBlock,
		parts.TableKit,
		parts.TaskList,
		parts.TaskItem.configure({ nested: true })
	];
}

/** The six shared dynamic imports (Tiptap nodes/marks, no surface-specifics). */
async function loadSharedParts() {
	const [{ StarterKit }, { SafeLink }, { Image }, { TableKit }, { TaskList }, { TaskItem }] =
		await Promise.all([
			import('@tiptap/starter-kit'),
			import('./safe-link'),
			import('@tiptap/extension-image'),
			import('@tiptap/extension-table'),
			import('@tiptap/extension-task-list'),
			import('@tiptap/extension-task-item')
		]);
	return { StarterKit, SafeLink, Image, TableKit, TaskList, TaskItem };
}

/** JSON-only text styling (color / highlight / align) as an ordered delta. */
function stylingExtensions(parts: {
	TextStyle: Extension;
	Color: Extension;
	Highlight: { configure: (opts: { multicolor: boolean }) => Extension };
	TextAlign: { configure: (opts: { types: string[] }) => Extension };
}): Extensions {
	return [
		parts.TextStyle,
		parts.Color,
		parts.Highlight.configure({ multicolor: true }),
		parts.TextAlign.configure({ types: ['heading', 'paragraph'] })
	];
}

// ---------------------------------------------------------------------------
// Client (Editor.svelte)
// ---------------------------------------------------------------------------

/** Options for the client extension factory. */
export type ClientExtensionOpts = {
	/** Include / slash palette (edit mode only). */
	withSlash?: boolean;
};

export async function createClientExtensions(opts: ClientExtensionOpts = {}): Promise<Extensions> {
	const { withSlash = false } = opts;

	const [
		shared,
		{ Markdown },
		{ Placeholder },
		{ TextAlign },
		{ TextStyle },
		{ Color },
		{ Highlight },
		{ FindAndReplace },
		{ CodeBlockHighlight, ensureExtraGrammars },
		slashMod
	] = await Promise.all([
		loadSharedParts(),
		import('@tiptap/markdown'),
		import('@tiptap/extension-placeholder'),
		import('@tiptap/extension-text-align'),
		import('@tiptap/extension-text-style'),
		import('@tiptap/extension-color'),
		import('@tiptap/extension-highlight'),
		import('@tiptap/extension-find-and-replace'),
		import('./code-block-highlight'),
		withSlash ? import('./slash-command.svelte') : Promise.resolve(null)
	]);

	// The non-`common` grammars (powershell/dockerfile/nginx) must land before
	// the editor is created: lowlight decorations compute once at first render
	// and an unregistered language falls back to auto-detect (see
	// code-block-highlight.ts). Still chunk-split — just awaited here instead
	// of on first language-menu open.
	await ensureExtraGrammars();

	const extensions: Extensions = [
		...baseExtensions(shared, CodeBlockHighlight),
		// Markdown stays registered for `getMarkdown()` only — the form's
		// markdown tab is a read-only source view, see frontend-conventions.
		Markdown,
		Placeholder.configure({ placeholder: "Type '/' for commands…" }),
		// JSON-only formatting — stored inline, dropped from markdown export.
		// TextStyle must be registered or Color's setColor throws.
		...stylingExtensions({ TextStyle, Color, Highlight, TextAlign }),
		FindAndReplace.configure({ searchDebounceMs: 0, injectCSS: false })
	];

	if (withSlash && slashMod) {
		extensions.push(slashMod.SlashCommand);
	}

	return extensions;
}

// ---------------------------------------------------------------------------
// Server: markdown → JSON (WordPress / Word import)
// ---------------------------------------------------------------------------

export async function createImportExtensions(): Promise<Extensions> {
	const [shared, { CodeBlock }, { TextAlign }, { TextStyle }, { Color }, { Highlight }] =
		await Promise.all([
			loadSharedParts(),
			import('@tiptap/extension-code-block'),
			import('@tiptap/extension-text-align'),
			import('@tiptap/extension-text-style'),
			import('@tiptap/extension-color'),
			import('@tiptap/extension-highlight')
		]);

	// Styling included (not stripped): an import that drops color/highlight/
	// align would silently lose formatting the editor can represent — the
	// import set mirrors the client schema minus interactive-only nodes.
	return [
		...baseExtensions(shared, CodeBlock),
		...stylingExtensions({ TextStyle, Color, Highlight, TextAlign })
	];
}

// ---------------------------------------------------------------------------
// Server: JSON → HTML → .docx (Word export)
// ---------------------------------------------------------------------------
// Plain `CodeBlock` (not the client's `CodeBlockHighlight`): the lowlight
// plugin is render-only — the stored `language` attr is identical, so code
// blocks round-trip with their language intact without paying for grammars
// server-side.

export async function createExportExtensions(): Promise<Extensions> {
	const [shared, { CodeBlock }, { TextAlign }, { TextStyle }, { Color }, { Highlight }] =
		await Promise.all([
			loadSharedParts(),
			import('@tiptap/extension-code-block'),
			import('@tiptap/extension-text-align'),
			import('@tiptap/extension-text-style'),
			import('@tiptap/extension-color'),
			import('@tiptap/extension-highlight')
		]);

	return [
		...baseExtensions(shared, CodeBlock),
		...stylingExtensions({ TextStyle, Color, Highlight, TextAlign })
	];
}
