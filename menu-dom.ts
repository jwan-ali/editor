// DOM→caret helpers for the context-menu registry actions — extracted from
// editor-menus.ts so the config/registry file stays data-only (same split as
// table-handles.ts: logic beside its Svelte renderer).
//
// The link/image actions act on the hovered element, not the caret — the
// caret is wherever the user last clicked, so place it on the element first.
// posAtDOM(el, 0) lands at the element's start; for a link that is the mark
// boundary, which `marksAt` includes, so extending the mark range covers it.

import type { Editor } from '@tiptap/core';

/** Anchor → document position, or null when detached. Shared by both helpers
 * so the posAtDOM try/catch lives once. Any throw maps to null: ProseMirror
 * surfaces detached-anchor failures as RangeError today, but other error
 * types from a stale anchor must degrade to the same silent no-op (the call
 * sites already DEV-warn) rather than crash the click. */
function posOfElement(editor: Editor, el: HTMLElement): number | null {
	try {
		return editor.view.posAtDOM(el, 0);
	} catch {
		return null;
	}
}

/** Shadow-root-safe mount for transient nodes owned by a plain element
 * (LinkForm's open-link anchor, which owns no editor accessor by design):
 * the editor's `.tiptap-wrap` when present, else the shadow root, else body.
 * Single home so element-owned mounts share the rule with `editorMount`
 * below instead of hand-mirroring it. Null on the server. */
export function mountFromElement(
	el: Element | null | undefined
): HTMLElement | DocumentFragment | null {
	if (!el || typeof document === 'undefined') return null;
	try {
		const wrap = (el as HTMLElement).closest?.('.tiptap-wrap') as HTMLElement | null;
		if (wrap) return wrap;
		const rootNode = el.getRootNode?.() as ShadowRoot | Document | null;
		if (rootNode instanceof ShadowRoot) return rootNode;
	} catch {
		// Detached element — fall through to body.
	}
	return document.body;
}

/** Shadow-root-safe mount for transient nodes (clipboard textarea, picker
 * input, new-tab anchor): the editor's `.tiptap-wrap` when present, else the
 * shadow root, else body. Single home so `editor-menus.ts` and
 * `slash-command.svelte.ts` cannot drift. Null on the server. */
export function editorMount(editor: Editor): HTMLElement | DocumentFragment | null {
	if (typeof document === 'undefined') return null;
	try {
		const viewDom = editor.view.dom as HTMLElement | undefined;
		return mountFromElement(viewDom) ?? document.body;
	} catch {
		// Detached view — fall through to body.
		return document.body;
	}
}

export function composedElementFromEvent(event: Event): Element | null {
	const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
	for (const item of path) {
		if (typeof Element !== 'undefined' && item instanceof Element) return item;
	}
	const target = event.target;
	if (typeof Element !== 'undefined' && target instanceof Element) return target;
	return typeof Node !== 'undefined' && target instanceof Node ? target.parentElement : null;
}

/** Shadow-root-safe `elementFromPoint`. `container` narrows the root the
 * lookup runs against (a link in a shadow root must be hit-tested through that
 * root, not the outer document); omit or pass null to use the ambient document.
 * `null` is also the answer when there is no layout at all (SSR/jsdom) — every
 * caller must have a null-tolerant branch, which both current ones do. */
export function elementFromPointFor(
	container: Element | null | undefined,
	clientX: number,
	clientY: number
): Element | null {
	if (typeof document === 'undefined') return null;
	try {
		const root = container?.getRootNode?.() as Document | ShadowRoot | null | undefined;
		const fromPoint =
			root &&
			typeof (root as Document & { elementFromPoint?: typeof document.elementFromPoint })
				.elementFromPoint === 'function'
				? (
						root as Document & { elementFromPoint: typeof document.elementFromPoint }
					).elementFromPoint.bind(root)
				: typeof document.elementFromPoint === 'function'
					? document.elementFromPoint.bind(document)
					: null;
		return fromPoint?.(clientX, clientY) ?? null;
	} catch {
		return null;
	}
}

/** Whether `el` is no longer in the document. One home for the check: two
 * sites spelled it `typeof el.isConnected === 'boolean' && !el.isConnected`
 * and two others the bare `!el.isConnected`, so the defensive form was not
 * uniform. Treat a missing property as "attached" — the safe default, since
 * every caller uses this to *skip* work. */
export function isDetached(el: { isConnected?: boolean } | null | undefined): boolean {
	return typeof el?.isConnected === 'boolean' && !el.isConnected;
}

/** Per-instance dark theme for body-portalled surfaces (slash popup,
 * code-language menu): they mount on `document.body`, outside the
 * `.tiptap-wrap[data-ed-theme='dark']` subtree, so copy the attribute onto
 * the portal itself (tokens.css themes `.sc-pop[data-ed-theme='dark']` /
 * `.code-lang-menu[data-ed-theme='dark']` directly). `html.dark` needs no
 * copy (ancestor selector covers it). No-op on the server. */
export function syncPortalTheme(
	sourceEl: Element | null | undefined,
	portalEl: HTMLElement | null | undefined
): void {
	if (!sourceEl || !portalEl || typeof document === 'undefined') return;
	try {
		const themed = sourceEl.closest?.('[data-ed-theme]') as HTMLElement | null;
		const value = themed?.dataset.edTheme ?? null;
		if (value) portalEl.setAttribute('data-ed-theme', value);
		else portalEl.removeAttribute('data-ed-theme');
	} catch {
		// Detached source — leave the portal unthemed (light).
	}
}

export const selectElement = (editor: Editor, el: HTMLElement): boolean => {
	// The bubble's anchor can detach between open and click (scroll-away,
	// re-render): posAtDOM throws on detached nodes, so a stale anchor is a
	// no-op rather than a crash (DEV-warned so a broken anchor is findable).
	// Returns whether the caret moved — callers must not act on a stale anchor.
	const pos = posOfElement(editor, el);
	if (pos === null) {
		if (import.meta.env.DEV) console.warn('Editor: context-menu anchor detached — action skipped.');
		return false;
	}
	try {
		const size = (editor.state.doc as { content?: { size?: number } }).content?.size;
		if (typeof size === 'number' && (pos < 0 || pos > size)) return false;
	} catch {
		return false;
	}
	try {
		return editor.chain().focus().setTextSelection(pos).run() !== false;
	} catch {
		return false;
	}
};

export const selectImageElement = (editor: Editor, el: HTMLElement): boolean => {
	const pos0 = posOfElement(editor, el);
	if (pos0 === null) return false;
	try {
		let pos = pos0;
		let node = editor.state.doc.nodeAt(pos);
		if (!node || node.type.name !== 'image') {
			pos += 1;
			node = editor.state.doc.nodeAt(pos);
		}
		if (!node || node.type.name !== 'image') return false;
		const size = (editor.state.doc as { content?: { size?: number } }).content?.size;
		if (typeof size === 'number' && (pos < 0 || pos > size)) return false;
		return editor.chain().focus().setNodeSelection(pos).run() !== false;
	} catch {
		return false;
	}
};

// Deletes the image node at `el`. Named for what it does to the document —
// the caret is placed on the node first (leaf nodes report their position one
// step after their start, hence the +1 retry), then the selection is removed.
// Returns whether a node was deleted — stale anchors no-op.
export const deleteImageAtElement = (editor: Editor, el: HTMLElement): boolean => {
	if (!selectImageElement(editor, el)) {
		if (import.meta.env.DEV) console.warn('Editor: image anchor unavailable — action skipped.');
		return false;
	}
	try {
		return editor.chain().deleteSelection().run() !== false;
	} catch {
		return false;
	}
};
