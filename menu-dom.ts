// DOM→caret helpers for the context-menu registry actions — extracted from
// editor-menus.ts so the config/registry file stays data-only (same split as
// table-handles.ts: logic beside its Svelte renderer).
//
// The link/image actions act on the hovered element, not the caret — the
// caret is wherever the user last clicked, so place it on the element first.
// posAtDOM(el, 0) lands at the element's start; for a link that is the mark
// boundary, which `marksAt` includes, so extending the mark range covers it.

import type { Editor } from '@tiptap/core';

export const selectElement = (editor: Editor, el: HTMLElement): void => {
	// The bubble's anchor can detach between open and click (scroll-away,
	// re-render): posAtDOM throws on detached nodes, so a stale anchor is a
	// silent no-op rather than a crash.
	let pos: number;
	try {
		pos = editor.view.posAtDOM(el, 0);
	} catch {
		return;
	}
	if (typeof pos !== 'number') return;
	editor.chain().focus().setTextSelection(pos).run();
};

// Deletes the image node at `el`. Named for what it does to the document —
// the caret is placed on the node first (leaf nodes report their position one
// step after their start, hence the +1 retry), then the selection is removed.
export const deleteImageAtElement = (editor: Editor, el: HTMLElement) => {
	let pos: number;
	try {
		pos = editor.view.posAtDOM(el, 0);
	} catch {
		return;
	}
	let node = editor.state.doc.nodeAt(pos);
	if (!node || node.type.name !== 'image') {
		// Leaf nodes report their position one step after their start.
		pos += 1;
		node = editor.state.doc.nodeAt(pos);
		if (!node || node.type.name !== 'image') return;
	}
	editor.chain().focus().setNodeSelection(pos).deleteSelection().run();
};
