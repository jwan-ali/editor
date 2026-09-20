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

// Platform sniff, evaluated once at module load (not per format call):
// shortcut labels render on every rAF-coalesced toolbar refresh. Prefers
// `userAgentData.platform` where available (`navigator.platform` is
// deprecated but still the fallback — jsdom and older browsers lack the
// newer API).
const IS_MAC = (() => {
	if (typeof navigator === 'undefined') return false;
	const userAgentData = (navigator as Navigator & { userAgentData?: { platform?: string } })
		.userAgentData;
	return /Mac|iPhone|iPad/.test(userAgentData?.platform ?? navigator.platform ?? '');
})();

// Default platform-aware formatter (synchronous, reads the cached sniff).
function defaultShortcutFormatter(keys: string[]): string {
	return IS_MAC
		? '⌘' + keys.map((k) => (k === 'Shift' ? '⇧' : k === 'Alt' ? '⌥' : k)).join('')
		: 'Ctrl+' + keys.join('+');
}

export type ShortcutFormatter = (keys: string[]) => string;

/** Format a shortcut list as a platform-aware label (tooltips, menus).
 * The `formatter` parameter is the override/test seam — the default reads
 * the module-load platform sniff, so repeated calls stay cheap. */
export function kbShortcut(
	keys: string[],
	formatter: ShortcutFormatter = defaultShortcutFormatter
): string {
	return formatter(keys);
}

// Paragraph + H1–H4 only (not H5/H6): the schema still parses deeper
// headings from imports, but the toolbar treats them as paragraph-active
// (HEADING_PROBES below) rather than growing a six-deep picker. The slash
// palette mirrors this (H1–H3 + paragraph).
export const BLOCK_TYPES = [
	{
		key: 'paragraph' as const,
		label: 'Paragraph',
		icon: Type as Component,
		// Evaluated once at module load; kbShortcut's `formatter` param is
		// the override/test seam.
		shortcut: kbShortcut(['Alt', '0']),
		action: (e: Editor) => e.chain().focus().setParagraph().run()
	},
	{
		key: 'heading1' as const,
		label: 'Heading 1',
		icon: Heading1 as Component,
		shortcut: kbShortcut(['Alt', '1']),
		action: (e: Editor) => e.chain().focus().toggleHeading({ level: 1 }).run()
	},
	{
		key: 'heading2' as const,
		label: 'Heading 2',
		icon: Heading2 as Component,
		shortcut: kbShortcut(['Alt', '2']),
		action: (e: Editor) => e.chain().focus().toggleHeading({ level: 2 }).run()
	},
	{
		key: 'heading3' as const,
		label: 'Heading 3',
		icon: Heading3 as Component,
		shortcut: kbShortcut(['Alt', '3']),
		action: (e: Editor) => e.chain().focus().toggleHeading({ level: 3 }).run()
	},
	{
		key: 'heading4' as const,
		label: 'Heading 4',
		icon: Heading4 as Component,
		shortcut: kbShortcut(['Alt', '4']),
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

// Heading level probes for readToolbar — invariant, hoisted out of the
// rAF-coalesced refresh path.
const HEADING_PROBES = [
	['heading1', 1],
	['heading2', 2],
	['heading3', 3],
	['heading4', 4]
] as const;

// Align probe order (justify → left): hoisted so the per-frame refresh does
// not allocate.
const ALIGN_PROBE_ORDER: AlignKey[] = ['justify', 'right', 'center', 'left'];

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
	let raf: ReturnType<typeof requestAnimationFrame> | undefined;
	let destroyed = false;

	function readToolbar() {
		const editor = getEditor();
		if (!editor) return;
		// Direct probes (no focus chain): the full can().chain().focus() machinery
		// ran on every keystroke's refresh for the same answer.
		tb.undo = editor.can().undo();
		tb.redo = editor.can().redo();
		tb.bold = editor.isActive('bold');
		tb.italic = editor.isActive('italic');
		tb.strike = editor.isActive('strike');
		tb.code = editor.isActive('code');
		tb.link = editor.isActive('link');
		tb.blockType =
			HEADING_PROBES.find(([, level]) => editor.isActive('heading', { level }))?.[0] ?? 'paragraph';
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
		tb.align = ALIGN_PROBE_ORDER.find((a) => editor.isActive({ textAlign: a })) ?? 'left';
	}

	/** Immediate — for blur/selectionUpdate and tests. */
	function refreshToolbar() {
		if (destroyed) return;
		readToolbar();
	}

	/** Coalesced to next frame — for `transaction` (fires on every keystroke). */
	function refreshToolbarDeferred() {
		if (destroyed || pending) return;
		pending = true;
		raf = requestAnimationFrame(() => {
			pending = false;
			raf = undefined;
			if (destroyed) return;
			readToolbar();
		});
	}

	/**
	 * Cancel a pending deferred refresh without tearing down the state.
	 * `destroy()` calls this and then blocks future refreshes; callers that
	 * only need to drop one frame use this.
	 */
	function cancelDeferred() {
		if (raf !== undefined) cancelAnimationFrame(raf);
		raf = undefined;
		pending = false;
	}

	function destroy() {
		destroyed = true;
		cancelDeferred();
	}

	return {
		get tb() {
			return tb;
		},
		refreshToolbar,
		refreshToolbarDeferred,
		cancelDeferred,
		destroy,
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
