// ---------------------------------------------------------------------------
// Slash ("/") command extension for the KB Tiptap editor.
//
// A custom Tiptap extension built on the `@tiptap/suggestion` utility: typing
// "/" at the start of a block opens a filtered command palette (arrow keys +
// Enter to pick, Esc to dismiss, click to run). The popup itself is a Svelte
// component mounted imperatively via `mount()` from 'svelte'; the suggestion
// plugin manages its floating position through `SuggestionProps.mount`.
//
// The reactive popup state is a `$state` object (this is a `.svelte.ts` module
// on purpose — plain `.ts` files do not get the runes transform), and the
// `SlashCommandList.svelte` component reads it as a prop, so every keystroke
// filters the list without re-mounting the popup.
//
// The extension is imported dynamically (with the rest of the editor) so the
// TipTap graph never enters the initial or SSR bundle.
// ---------------------------------------------------------------------------

import { Extension, type Editor, type Range } from '@tiptap/core';
import { PluginKey } from '@tiptap/pm/state';
import Suggestion, { type SuggestionProps } from '@tiptap/suggestion';
import { mount, unmount, type Component } from 'svelte';
import { toast } from 'svelte-sonner';
import {
	Heading1,
	Heading2,
	Heading3,
	Image as ImageIcon,
	List,
	ListChecks,
	ListOrdered,
	Minus,
	Quote,
	SquareCode,
	Table2,
	Text
} from '@lucide/svelte';
import SlashCommandList from './SlashCommandList.svelte';

/**
 * Images picked from the slash palette take the same path as the toolbar,
 * paste and drop: upload to `/api/kb/images`, insert the returned `/uploads/…`
 * URL. The palette previously embedded a base64 data URL straight into the
 * stored document — the exact behaviour the other paths were migrated away
 * from, since a single screenshot permanently ballooned `kb_page.content`.
 * The 5 MB cap mirrors `MAX_IMAGE_BYTES` on the endpoint and in Editor.svelte;
 * failures surface through the app-wide sonner Toaster, which this module has
 * no other way to reach.
 */
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

async function uploadAndInsert(editor: Editor, file: File): Promise<void> {
	if (!file.type.startsWith('image/')) return;
	if (file.size > MAX_IMAGE_BYTES) {
		toast.error('Image too large. Maximum 5 MB.');
		return;
	}
	try {
		const fd = new FormData();
		fd.set('image', file);
		const res = await fetch('/api/kb/images', { method: 'POST', body: fd });
		if (!res.ok) {
			const body = (await res.json().catch(() => null)) as { message?: string } | null;
			toast.error(body?.message ?? 'Image upload failed.');
			return;
		}
		const { url } = (await res.json()) as { url: string };
		editor.chain().focus().setImage({ src: url, alt: file.name }).run();
	} catch {
		toast.error('Image upload failed.');
	}
}

export type SlashCommandItem = {
	title: string;
	description: string;
	keywords?: string[];
	icon?: Component;
	command: (props: { editor: Editor; range: Range }) => void;
};

export const slashCommandKey = new PluginKey('slashCommand');

export const slashCommands: SlashCommandItem[] = [
	{
		title: 'Paragraph',
		description: 'Plain text block',
		keywords: ['text', 'normal', 'body'],
		icon: Text,
		command: ({ editor, range }) => editor.chain().focus().deleteRange(range).setParagraph().run()
	},
	{
		title: 'Heading 1',
		description: 'Large section heading',
		keywords: ['h1', 'title'],
		icon: Heading1,
		command: ({ editor, range }) =>
			editor.chain().focus().deleteRange(range).toggleHeading({ level: 1 }).run()
	},
	{
		title: 'Heading 2',
		description: 'Section heading',
		keywords: ['h2', 'subtitle'],
		icon: Heading2,
		command: ({ editor, range }) =>
			editor.chain().focus().deleteRange(range).toggleHeading({ level: 2 }).run()
	},
	{
		title: 'Heading 3',
		description: 'Subsection heading',
		keywords: ['h3'],
		icon: Heading3,
		command: ({ editor, range }) =>
			editor.chain().focus().deleteRange(range).toggleHeading({ level: 3 }).run()
	},
	{
		title: 'Bullet list',
		description: 'Unordered list',
		keywords: ['ul', 'list', 'unordered'],
		icon: List,
		command: ({ editor, range }) =>
			editor.chain().focus().deleteRange(range).toggleBulletList().run()
	},
	{
		title: 'Numbered list',
		description: 'Ordered list',
		keywords: ['ol', 'list', 'ordered'],
		icon: ListOrdered,
		command: ({ editor, range }) =>
			editor.chain().focus().deleteRange(range).toggleOrderedList().run()
	},
	{
		title: 'Task list',
		description: 'Checklist with checkboxes',
		keywords: ['todo', 'checklist'],
		icon: ListChecks,
		command: ({ editor, range }) => editor.chain().focus().deleteRange(range).toggleTaskList().run()
	},
	{
		title: 'Blockquote',
		description: 'Quote or callout',
		keywords: ['quote'],
		icon: Quote,
		command: ({ editor, range }) =>
			editor.chain().focus().deleteRange(range).toggleBlockquote().run()
	},
	{
		title: 'Code block',
		description: 'Monospace code block',
		keywords: ['pre', 'fenced', 'snippet'],
		icon: SquareCode,
		command: ({ editor, range }) =>
			editor.chain().focus().deleteRange(range).toggleCodeBlock().run()
	},
	{
		title: 'Table',
		description: 'Insert a 3×3 table',
		keywords: ['grid', 'cells'],
		icon: Table2,
		command: ({ editor, range }) =>
			editor
				.chain()
				.focus()
				.deleteRange(range)
				.insertTable({ rows: 3, cols: 3, withHeaderRow: true })
				.run()
	},
	{
		title: 'Image',
		description: 'Insert an image from your device',
		keywords: ['picture', 'photo', 'upload', 'img'],
		icon: ImageIcon,
		command: ({ editor, range }) => {
			// Close the palette and drop the typed "/" text first, then open a
			// native file picker.
			editor.chain().focus().deleteRange(range).run();
			const input = document.createElement('input');
			input.type = 'file';
			input.accept = 'image/*';
			input.style.display = 'none';
			input.addEventListener('change', () => {
				// Remove the node on EVERY outcome — it was only cleaned up on
				// `cancel`, so every successful pick leaked one hidden input onto
				// `<body>` for the life of the page.
				input.remove();
				const file = input.files?.[0];
				if (!file) return;
				uploadAndInsert(editor, file);
			});
			input.addEventListener('cancel', () => input.remove());
			document.body.appendChild(input);
			input.click();
		}
	},
	{
		title: 'Divider',
		description: 'Horizontal rule',
		keywords: ['hr', 'line', 'separator'],
		icon: Minus,
		command: ({ editor, range }) =>
			editor.chain().focus().deleteRange(range).setHorizontalRule().run()
	}
];

function filterCommands(items: SlashCommandItem[], query: string): SlashCommandItem[] {
	const q = query.trim().toLowerCase();
	if (!q) return items;
	return items.filter(
		(item) =>
			item.title.toLowerCase().includes(q) ||
			item.description.toLowerCase().includes(q) ||
			item.keywords?.some((k) => k.toLowerCase().includes(q))
	);
}

export type SlashCommandPopupState = {
	items: SlashCommandItem[];
	selectedIndex: number;
	onSelect: (index: number) => void;
};

export const SlashCommand = Extension.create<{ commands: SlashCommandItem[] }>({
	name: 'slashCommand',

	addOptions() {
		return { commands: slashCommands };
	},

	addProseMirrorPlugins() {
		return [
			Suggestion<SlashCommandItem>({
				editor: this.editor,
				pluginKey: slashCommandKey,
				char: '/',
				startOfLine: true,
				allowSpaces: true,
				command: ({ editor, range, props }) => {
					props.command({ editor, range });
				},
				items: ({ query }) => filterCommands(this.options.commands, query),
				render: () => {
					// Rendered once per editor; the object below runs per popup
					// open/close, so the popup element and props must reset in
					// onStart/onExit while the `$state` survives across opens.
					let props: SuggestionProps<SlashCommandItem> | undefined;
					let popup: HTMLElement | undefined;
					let component: ReturnType<typeof mount> | undefined;
					let removeFloating: (() => void) | undefined;

					const state = $state<SlashCommandPopupState>({
						items: [],
						selectedIndex: 0,
						onSelect: (index) => {
							const items = props?.items ?? [];
							if (index >= 0 && index < items.length) props?.command(items[index]);
						}
					});

					return {
						onStart: (suggestionProps) => {
							props = suggestionProps;
							state.items = suggestionProps.items;
							state.selectedIndex = 0;
							// The plugin appends `popup` to document.body and floats
							// it at the caret — mount the Svelte component after so
							// its effects run against a connected element.
							popup = document.createElement('div');
							// Styled inline (not a Tailwind class) so the popup keeps its
							// stacking order in hosts that don't ship the editor's CSS.
							popup.style.zIndex = '50';
							removeFloating = suggestionProps.mount(popup);
							component = mount(SlashCommandList, { target: popup, props: { state } });
						},
						onUpdate: (suggestionProps) => {
							props = suggestionProps;
							state.items = suggestionProps.items;
							if (state.selectedIndex >= state.items.length) state.selectedIndex = 0;
						},
						onExit: () => {
							removeFloating?.();
							removeFloating = undefined;
							if (component) {
								unmount(component);
								component = undefined;
							}
							popup = undefined;
							props = undefined;
						},
						onKeyDown: ({ event }) => {
							if (!state.items.length) return false;
							if (event.key === 'ArrowDown') {
								state.selectedIndex = (state.selectedIndex + 1) % state.items.length;
								return true;
							}
							if (event.key === 'ArrowUp') {
								state.selectedIndex =
									(state.selectedIndex - 1 + state.items.length) % state.items.length;
								return true;
							}
							if (event.key === 'Enter') {
								state.onSelect(state.selectedIndex);
								return true;
							}
							return false;
						}
					};
				}
			})
		];
	}
});
