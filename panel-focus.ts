// Shared focus-on-open for floating panels — one home for the conditional
// contract triplicated across MenuPanel / PalettePanel / TableGrid:
// focus the given selector on open only when focus is already inside the
// panel (re-render) or the opener was keyboard-driven (trigger matches
// :focus-visible). A mouse open keeps focus on the trigger instead of
// yanking it. Returns whether focus moved. `matches()` can throw in jsdom —
// the mouse-open path keeps focus there. The target is any focusable
// (buttons today; the type stays wide so input-anchored panels can reuse it).

import type { Editor } from '@tiptap/core';

export function focusPanelOnOpen(
	rootEl: HTMLElement | null,
	triggerEl: HTMLElement | null,
	selector: string
): boolean {
	if (!rootEl || typeof document === 'undefined') return false;
	let target: HTMLElement | null;
	try {
		target = rootEl.querySelector<HTMLElement>(selector);
	} catch {
		return false;
	}
	if (!target) return false;
	if (target.hasAttribute('disabled')) {
		// Prefer the first enabled match when the preferred row is disabled.
		try {
			const fallback = [...rootEl.querySelectorAll<HTMLElement>(selector)].find(
				(el) => !el.hasAttribute('disabled')
			);
			if (!fallback) return false;
			target = fallback;
		} catch {
			return false;
		}
	}
	if (!target.isConnected) return false;
	if (rootEl.contains(document.activeElement)) {
		target.focus();
		return true;
	}
	try {
		if (triggerEl && triggerEl === document.activeElement && triggerEl.matches(':focus-visible')) {
			target.focus();
			return true;
		}
	} catch {
		// Mouse-open path keeps focus.
	}
	return false;
}

/**
 * Refocus the document after a floating panel closes, without stealing focus
 * the user already moved elsewhere. Deferred one microtask so an outside
 * pointerdown's default focus (and Tab moves) land first: when focus ends up
 * on a host control outside the editor, it stays there; when it ends up on
 * body (keyboard/✕ close of an unmounting panel) or inside the editor, the
 * document is reclaimed. Previously every close path focused synchronously,
 * which yanked focus off a host field the user had just clicked (the
 * browser's default focus then had to fight it back, with a scroll jump).
 *
 * Guards: skips when another panel owns the slot by run time, when the
 * editor was torn down or swapped meanwhile, and (SSR) when no document
 * exists — the immediate `chain().focus()` still runs for the reclaim case.
 */
export function deferDocumentRefocus(opts: {
	getEditor: () => Editor | null;
	getContainerEl?: () => HTMLElement | null | undefined;
	getOpenMenu?: () => string | null;
}): void {
	const target = opts.getEditor();
	if (!target || target.isDestroyed) return;
	void Promise.resolve().then(() => {
		// Reopened meanwhile, or torn down / swapped: never focus a stale target.
		if (opts.getOpenMenu?.()) return;
		const current = opts.getEditor();
		if (!current || current !== target || current.isDestroyed) return;
		if (typeof document !== 'undefined') {
			const active = document.activeElement as HTMLElement | null;
			const containerEl = opts.getContainerEl?.();
			// A detached active element (just-removed panel) is not a host
			// control — reclaim instead of abandoning focus to body.
			if (active && active !== document.body && active.isConnected) {
				if (!containerEl || !containerEl.contains(active)) {
					// Focus moved to a host control (outside click's default focus,
					// or a Tab move) — leave it there.
					return;
				}
				// Focus never left the document — reclaiming would only
				// touch the caret for no reason.
				return;
			}
		}
		try {
			current.chain().focus(undefined, { scrollIntoView: false }).run();
		} catch {
			// Destroyed between close and focus — nothing to do.
		}
	});
}
