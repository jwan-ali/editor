import type { Component } from 'svelte';
import type { Editor } from '@tiptap/core';
import { mergeOrSplit } from './table-handles';
import {
	ArrowUpRight,
	Bold,
	ChevronDown,
	ChevronLeft,
	ChevronRight,
	ChevronUp,
	Code,
	Copy,
	Eraser,
	Italic,
	Link as LinkIcon,
	PanelLeft,
	PanelTop,
	Pencil,
	TableCellsMerge,
	Strikethrough,
	Table2,
	Trash2,
	Unlink
} from '@lucide/svelte';

// Global configuration for the editor's context menus. Each target type
// (what the pointer/caret is over) maps to a trigger event and the action
// set per mode — edit menus get mutating actions, readonly menus only
// consuming ones (open/copy). Tweak this file, and every editor instance
// follows. See docs/details/editor-context-menus.md.
export type EditorMenusConfig = typeof editorMenus;

export const editorMenus = {
	enabled: true,
	/** Hover trigger delay, ms — hover is the default link/image trigger. */
	showDelay: 350,
	link: {
		event: 'hover',
		edit: ['open', 'copy', 'editLink', 'removeLink'],
		readonly: ['open', 'copy']
	},
	image: {
		event: 'hover',
		edit: ['open', 'copy', 'removeImage'],
		readonly: ['open', 'copy']
	},
	table: {
		// `handle`: the Notion-style row/column handles (TableHandles.svelte)
		// own the table UX — no caret-triggered bubble. When a handle selects
		// a band, the bubble shows that band's actions from `edit` below,
		// filtered by row/column (see ContextBubble).
		event: 'handle',
		edit: [
			'addRowBefore',
			'addRowAfter',
			'toggleHeaderRow',
			'deleteRow',
			'addColumnBefore',
			'addColumnAfter',
			'toggleHeaderColumn',
			'deleteColumn',
			'mergeOrSplit',
			'deleteTable'
		],
		readonly: []
	},
	text: {
		// `selection`: the bubble menu over a non-empty text selection. The
		// readonly view has no toolbar, so its bubble carries just Copy — the
		// only action that makes sense over a read-only selection.
		event: 'selection',
		edit: [
			'bold',
			'italic',
			'strike',
			'code',
			'bubbleLink',
			'color',
			'highlight',
			'clear',
			'copyText'
		],
		readonly: ['copyText']
	}
} as const;

// Prevent host mutation (`editorMenus.enabled = false`) leaking across instances.
Object.freeze(editorMenus);
Object.freeze(editorMenus.link);
Object.freeze(editorMenus.image);
Object.freeze(editorMenus.table);
Object.freeze(editorMenus.text);

export type MenuTargetType = 'link' | 'image' | 'table' | 'text';

// An action either runs itself against the editor (`run`), needs component
// state to act (`hook` — implemented by the editor component), or renders as
// a swatch palette (`palette`) instead of a button.
// `run` gets the menu target only when the menu has a real anchor element
// (hovered link/image, text selection). Caret-driven dispatches — the table
// handle bubble's header toggles and delete-table — act through the editor
// alone, so `el`/`href`/`src` are optional.
export type ContextMenuActionCtx = {
	editor: Editor;
	type: MenuTargetType;
	el?: HTMLElement;
	href?: string;
	src?: string;
};

export type ContextMenuAction = {
	id: string;
	label: string;
	icon?: Component;
	run?: (ctx: ContextMenuActionCtx) => void;
	hook?: 'editLink' | 'bubbleLink';
	palette?: 'color' | 'highlight';
};

const openInNewTab = (url?: string) => {
	if (!url) return;
	const a = document.createElement('a');
	a.href = url;
	a.target = '_blank';
	a.rel = 'noopener';
	a.click();
};

// Same async Clipboard API + execCommand fallback the markdown copy button
// uses (older WebKitGTK has no async clipboard).
const copyText = async (text?: string) => {
	if (!text) return;
	try {
		await navigator.clipboard.writeText(text);
	} catch {
		const ta = document.createElement('textarea');
		ta.value = text;
		document.body.appendChild(ta);
		ta.select();
		document.execCommand('copy');
		ta.remove();
	}
};

// The link/image actions act on the hovered element, not the caret — the
// caret is wherever the user last clicked, so place it on the element first.
// posAtDOM(el, 0) lands at the element's start; for a link that is the mark
// boundary, which `marksAt` includes, so extending the mark range covers it.
const selectElement = (editor: Editor, el: HTMLElement) => {
	const pos = editor.view.posAtDOM(el, 0);
	if (typeof pos === 'number') editor.chain().focus().setTextSelection(pos).run();
	return pos;
};

// Deletes the image node at `el`. Named for what it does to the document —
// the caret is placed on the node first (leaf nodes report their position one
// step after their start, hence the +1 retry), then the selection is removed.
const deleteImageAtElement = (editor: Editor, el: HTMLElement) => {
	let pos = editor.view.posAtDOM(el, 0);
	if (typeof pos !== 'number') return;
	let node = editor.state.doc.nodeAt(pos);
	if (!node || node.type.name !== 'image') {
		// Leaf nodes report their position one step after their start.
		pos += 1;
		node = editor.state.doc.nodeAt(pos);
		if (!node || node.type.name !== 'image') return;
	}
	editor.chain().focus().setNodeSelection(pos).deleteSelection().run();
};

export const contextMenuRegistry: Record<string, ContextMenuAction> = {
	open: {
		id: 'open',
		label: 'Open',
		icon: ArrowUpRight,
		run: ({ href, src }) => openInNewTab(href ?? src)
	},
	copy: {
		id: 'copy',
		label: 'Copy URL',
		icon: Copy,
		run: ({ href, src }) => void copyText(href ?? src)
	},
	copyText: {
		id: 'copyText',
		label: 'Copy',
		icon: Copy,
		run: ({ editor }) => {
			const { from, to, empty } = editor.state.selection;
			if (empty) return;
			void copyText(editor.state.doc.textBetween(from, to, ' '));
		}
	},
	editLink: { id: 'editLink', label: 'Edit', icon: Pencil, hook: 'editLink' },
	removeLink: {
		id: 'removeLink',
		label: 'Remove',
		icon: Unlink,
		run: ({ editor, el }) => {
			if (!el) return;
			const pos = selectElement(editor, el);
			if (typeof pos === 'number') {
				editor.chain().focus().extendMarkRange('link').unsetLink().run();
			}
		}
	},
	removeImage: {
		id: 'removeImage',
		label: 'Remove',
		icon: Trash2,
		run: ({ editor, el }) => {
			if (!el) return;
			deleteImageAtElement(editor, el);
		}
	},
	addRowBefore: {
		id: 'addRowBefore',
		label: 'Insert row above',
		icon: ChevronUp,
		run: ({ editor }) => editor.chain().focus().addRowBefore().run()
	},
	addRowAfter: {
		id: 'addRowAfter',
		label: 'Insert row below',
		icon: ChevronDown,
		run: ({ editor }) => editor.chain().focus().addRowAfter().run()
	},
	addColumnBefore: {
		id: 'addColumnBefore',
		label: 'Insert column left',
		icon: ChevronLeft,
		run: ({ editor }) => editor.chain().focus().addColumnBefore().run()
	},
	addColumnAfter: {
		id: 'addColumnAfter',
		label: 'Insert column right',
		icon: ChevronRight,
		run: ({ editor }) => editor.chain().focus().addColumnAfter().run()
	},
	deleteRow: {
		id: 'deleteRow',
		label: 'Delete row',
		icon: Trash2,
		run: ({ editor }) => editor.chain().focus().deleteRow().run()
	},
	deleteColumn: {
		id: 'deleteColumn',
		label: 'Delete column',
		icon: Trash2,
		run: ({ editor }) => editor.chain().focus().deleteColumn().run()
	},
	deleteTable: {
		id: 'deleteTable',
		label: 'Delete table',
		icon: Table2,
		run: ({ editor }) => editor.chain().focus().deleteTable().run()
	},
	toggleHeaderRow: {
		id: 'toggleHeaderRow',
		label: 'Header row',
		icon: PanelTop,
		run: ({ editor }) => editor.chain().focus().toggleHeaderRow().run()
	},
	toggleHeaderColumn: {
		id: 'toggleHeaderColumn',
		label: 'Header column',
		icon: PanelLeft,
		run: ({ editor }) => editor.chain().focus().toggleHeaderColumn().run()
	},
	// One smart action: merges when several cells are selected, splits a
	// merged cell otherwise (see mergeOrSplit in table-handles.ts).
	mergeOrSplit: {
		id: 'mergeOrSplit',
		label: 'Merge / split',
		icon: TableCellsMerge,
		run: ({ editor }) => void mergeOrSplit(editor)
	},
	bold: {
		id: 'bold',
		label: 'Bold',
		icon: Bold,
		run: ({ editor }) => editor.chain().focus().toggleBold().run()
	},
	italic: {
		id: 'italic',
		label: 'Italic',
		icon: Italic,
		run: ({ editor }) => editor.chain().focus().toggleItalic().run()
	},
	strike: {
		id: 'strike',
		label: 'Strikethrough',
		icon: Strikethrough,
		run: ({ editor }) => editor.chain().focus().toggleStrike().run()
	},
	code: {
		id: 'code',
		label: 'Inline code',
		icon: Code,
		run: ({ editor }) => editor.chain().focus().toggleCode().run()
	},
	bubbleLink: { id: 'bubbleLink', label: 'Link', icon: LinkIcon, hook: 'bubbleLink' },
	color: { id: 'color', label: 'Text color', palette: 'color' },
	highlight: { id: 'highlight', label: 'Highlight', palette: 'highlight' },
	clear: {
		id: 'clear',
		label: 'Clear formatting',
		icon: Eraser,
		run: ({ editor }) => editor.chain().focus().unsetAllMarks().run()
	}
};

export function resolveMenuActions(
	type: MenuTargetType,
	isReadonly: boolean,
	menus: EditorMenusConfig = editorMenus
): ContextMenuAction[] {
	return menus[type][isReadonly ? 'readonly' : 'edit']
		.map((id) => contextMenuRegistry[id])
		.filter((a): a is ContextMenuAction => Boolean(a));
}
