// Toolbar state — active-button styling that tracks the caret.
// Kept in a runes module so it can be tested independently of Editor.svelte.

import type { Editor } from '@tiptap/core';
import type { Component } from 'svelte';
import {
	AlignCenter,
	AlignJustify,
	AlignLeft,
	AlignRight,
	Heading1,
	Heading2,
	Heading3,
	Heading4,
	Type
} from '@lucide/svelte';

// Default platform-aware formatter (synchronous sniff, no lazy init).
function defaultShortcutFormatter(keys: string[]): string {
	return typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)
		? '⌘' + keys.map((k) => (k === 'Shift' ? '⇧' : k === 'Alt' ? '⌥' : k)).join('')
		: 'Ctrl+' + keys.join('+');
}

export type ShortcutFormatter = (keys: string[]) => string;

// Mutable default behind a test seam: tests can swap it and restore without
// polluting module state for sibling suites that race the load-time sniff.
let shortcutFormatter: ShortcutFormatter = defaultShortcutFormatter;

/** Replace the platform-aware default shortcut-label formatter. */
export function setShortcutFormatter(fn: ShortcutFormatter): void {
	shortcutFormatter = fn;
}

/** Reset to the platform-aware default (tests only). */
export function resetShortcutFormatter(): void {
	shortcutFormatter = defaultShortcutFormatter;
}

/** Format a shortcut list as a platform-aware label (tooltips, menus). */
export function kbShortcut(
	keys: string[],
	formatter: ShortcutFormatter = shortcutFormatter
): string {
	return formatter(keys);
}

export const BLOCK_TYPES = [
	{
		key: 'paragraph' as const,
		label: 'Paragraph',
		icon: Type as Component,
		// Getters, not precomputed strings: labels must evaluate at render
		// time so a host's setShortcutFormatter override (which may register
		// after this module loads) still wins.
		get shortcut() {
			return kbShortcut(['Alt', '0']);
		},
		action: (e: Editor) => e.chain().focus().setParagraph().run()
	},
	{
		key: 'heading1' as const,
		label: 'Heading 1',
		icon: Heading1 as Component,
		get shortcut() {
			return kbShortcut(['Alt', '1']);
		},
		action: (e: Editor) => e.chain().focus().toggleHeading({ level: 1 }).run()
	},
	{
		key: 'heading2' as const,
		label: 'Heading 2',
		icon: Heading2 as Component,
		get shortcut() {
			return kbShortcut(['Alt', '2']);
		},
		action: (e: Editor) => e.chain().focus().toggleHeading({ level: 2 }).run()
	},
	{
		key: 'heading3' as const,
		label: 'Heading 3',
		icon: Heading3 as Component,
		get shortcut() {
			return kbShortcut(['Alt', '3']);
		},
		action: (e: Editor) => e.chain().focus().toggleHeading({ level: 3 }).run()
	},
	{
		key: 'heading4' as const,
		label: 'Heading 4',
		icon: Heading4 as Component,
		get shortcut() {
			return kbShortcut(['Alt', '4']);
		},
		action: (e: Editor) => e.chain().focus().toggleHeading({ level: 4 }).run()
	}
] as const;

export const ALIGN_OPTIONS = [
	{
		key: 'left' as const,
		label: 'Align left',
		icon: AlignLeft as Component,
		action: (e: Editor) => e.chain().focus().setTextAlign('left').run()
	},
	{
		key: 'center' as const,
		label: 'Align center',
		icon: AlignCenter as Component,
		action: (e: Editor) => e.chain().focus().setTextAlign('center').run()
	},
	{
		key: 'right' as const,
		label: 'Align right',
		icon: AlignRight as Component,
		action: (e: Editor) => e.chain().focus().setTextAlign('right').run()
	},
	{
		key: 'justify' as const,
		label: 'Align justify',
		icon: AlignJustify as Component,
		action: (e: Editor) => e.chain().focus().setTextAlign('justify').run()
	}
] as const;

export type BlockTypeKey = (typeof BLOCK_TYPES)[number]['key'];
export type AlignKey = (typeof ALIGN_OPTIONS)[number]['key'];

export function createToolbarState(getEditor: () => Editor | null) {
	const tb = $state({
		undo: false,
		redo: false,
		bold: false,
		italic: false,
		strike: false,
		code: false,
		link: false,
		quote: false,
		codeBlock: false,
		bulletList: false,
		orderedList: false,
		taskList: false,
		image: false,
		color: null as string | null,
		highlight: null as string | null,
		blockType: 'paragraph' as BlockTypeKey,
		align: 'left' as AlignKey
	});

	let pending = false;

	function readToolbar() {
		const editor = getEditor();
		if (!editor) return;
		tb.undo = editor.can().chain().focus().undo().run();
		tb.redo = editor.can().chain().focus().redo().run();
		tb.bold = editor.isActive('bold');
		tb.italic = editor.isActive('italic');
		tb.strike = editor.isActive('strike');
		tb.code = editor.isActive('code');
		tb.link = editor.isActive('link');
		const headingLevels = [
			['heading1', 1],
			['heading2', 2],
			['heading3', 3],
			['heading4', 4]
		] as const;
		tb.blockType =
			headingLevels.find(([, level]) => editor.isActive('heading', { level }))?.[0] ?? 'paragraph';
		tb.quote = editor.isActive('blockquote');
		tb.codeBlock = editor.isActive('codeBlock');
		tb.bulletList = editor.isActive('bulletList');
		tb.orderedList = editor.isActive('orderedList');
		tb.taskList = editor.isActive('taskList');
		tb.image = editor.isActive('image');
		const textStyle = editor.getAttributes('textStyle');
		tb.color = typeof textStyle.color === 'string' && textStyle.color ? textStyle.color : null;
		const hl = editor.getAttributes('highlight');
		tb.highlight = typeof hl.color === 'string' && hl.color ? hl.color : null;
		const aligns: AlignKey[] = ['justify', 'right', 'center', 'left'];
		tb.align = aligns.find((a) => editor.isActive({ textAlign: a })) ?? 'left';
	}

	/** Immediate — for blur/selectionUpdate and tests. */
	function refreshToolbar() {
		readToolbar();
	}

	/** Coalesced to next frame — for `transaction` (fires on every keystroke). */
	function refreshToolbarDeferred() {
		if (pending) return;
		pending = true;
		requestAnimationFrame(() => {
			pending = false;
			readToolbar();
		});
	}

	return {
		get tb() {
			return tb;
		},
		refreshToolbar,
		refreshToolbarDeferred,
		get currentBlock() {
			return BLOCK_TYPES.find((b) => b.key === tb.blockType) ?? BLOCK_TYPES[0];
		},
		get currentAlign() {
			return ALIGN_OPTIONS.find((a) => a.key === tb.align) ?? ALIGN_OPTIONS[0];
		},
		get blockTypeItems() {
			return BLOCK_TYPES;
		},
		get alignItems() {
			return ALIGN_OPTIONS;
		}
	};
}

export type ToolbarState = ReturnType<typeof createToolbarState>;
