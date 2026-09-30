// Shared focus-on-open for floating panels — one home for the conditional
// contract triplicated across MenuPanel / PalettePanel / TableGrid:
// focus the given selector on open only when focus is already inside the
// panel (re-render) or the opener was keyboard-driven (trigger matches
// :focus-visible). A mouse open keeps focus on the trigger instead of
// yanking it. Returns whether focus moved. `matches()` can throw in jsdom —
// the mouse-open path keeps focus there. The target is any focusable
// (buttons today; the type stays wide so input-anchored panels can reuse it).

import type { Editor } from '@tiptap/core';
import { composedActiveElement, focusedChain, isDetached } from './menu-dom';

export function focusPanelOnOpen(
	rootEl: HTMLElement | null,
	triggerEl: HTMLElement | null,
	selector: string
): boolean {
	if (!rootEl || typeof document === 'undefined') return false;
	let target: HTMLElement | null;
	try {
		target = rootEl.querySelector<HTMLElement>(selector);
	} catch (error) {
		// The ONE catch in this file with no benign cause. `matches()` below can
		// throw in jsdom, but `querySelector` with a syntactically invalid
		// selector throws in EVERY engine — so this means a typo, or a class
		// renamed in a component without the state module following. Either way
		// the symptom is a panel that never receives focus and never says so: a
		// silent no-op for the rest of the process's life. `selector` is
		// caller-supplied on an `internals` seam, so log it in DEV.
		if (import.meta.env.DEV) {
			console.warn('Editor: panel focus selector is invalid — no focus moved.', selector, error);
		}
		return false;
	}
	if (!target) return false;
	if (target.hasAttribute('disabled')) {
		// Prefer the first enabled match when the preferred row is disabled.
		//
		// No `try`, and the one this had was unreachable: `querySelectorAll(selector)`
		// cannot throw when `querySelector(selector)` on the same element and the
		// same selector has already returned (line above, itself guarded), because
		// both parse the selector the same way. So the `catch` could only ever fire
		// from a host that made one of the two throw and not the other — a test
		// double stubbing one method. It was this file's SECOND unnamed swallowed
		// catch, in the one file whose own header explains in six lines why the
		// first one has to name its cause.
		const fallback = [...rootEl.querySelectorAll<HTMLElement>(selector)].find(
			(el) => !el.hasAttribute('disabled')
		);
		if (!fallback) return false;
		target = fallback;
	}
	if (isDetached(target)) return false;
	// `composedActiveElement`, not `document.activeElement`: inside a shadow
	// root the ambient read is the shadow HOST, so `contains` is false for
	// both tests below and a keyboard-opened panel never receives focus.
	const active = composedActiveElement();
	if (active && rootEl.contains(active)) {
		target.focus();
		return true;
	}
	try {
		if (triggerEl && triggerEl === active && triggerEl.matches(':focus-visible')) {
			target.focus();
			return true;
		}
	} catch {
		// Mouse-open path keeps focus.
	}
	return false;
}

/**
 * Reclaim the caret NOW, without moving the viewport.
 *
 * The synchronous half of {@link deferDocumentRefocus}, and the one every
 * keyboard path has to use. The deferred half cannot cover a close whose
 * surface still holds focus: it checks on the microtask, and Svelte unmounts
 * asynchronously, so the check runs while the button that was pressed is
 * still connected and the reclaim self-suppresses — the caret then lands on
 * `<body>` when the surface does unmount, which is the case it exists to
 * prevent. So the timing has to be synchronous.
 *
 * `scrollIntoView: false` is the other half and it is a POLICY, not a
 * default: tiptap's `focus` command defaults to `true`, so a bare
 * `chain().focus()` scrolls the caret back into view on every Escape and every
 * dispatched table action. Returning the caret is not the same request as
 * showing the user where it is, and the rest of the module (every panel and
 * find-bar close) refocuses without scrolling.
 *
 * Returns whether focus was actually reclaimed.
 */
export function focusEditor(editor: Editor | null | undefined): boolean {
	const target = liveEditor(editor);
	if (!target) return false;
	try {
		// `focusedChain(target, false)`: the reclaim is the ONE place in the module
		// that must not scroll the caret back into view, and the seam is what makes
		// that greppable — every other call site says `focusedChain(editor)`, so a
		// reader can see this one differs without having to know that tiptap's
		// default is `true`.
		focusedChain(target, false).run();
		return true;
	} catch {
		// Destroyed between the check and the call — nothing to do.
		return false;
	}
}

/**
 * Refocus the document after a floating panel closes, without stealing focus
 * the user already moved elsewhere. Deferred one microtask so an outside
 * pointerdown's default focus (and Tab moves) land first. If focus ended up
 * on a live element, it stays exactly where it is; if it is about to be lost
 * to nowhere (body, or the just-unmounted panel's detached node), the
 * document is reclaimed. Previously every close path focused synchronously,
 * which yanked focus off a host field the user had just clicked (the
 * browser's default focus then had to fight it back, with a scroll jump).
 *
 * The reclaim itself is {@link focusEditor}, so both halves share one policy
 * — in particular the same `scrollIntoView: false`. What this adds over it is
 * the DEFER and the self-suppression, and those are why it is the right half
 * for a close that walks away from live focus (a wheel scroll, a scrollbar
 * drag, an outside press that landed on nothing focusable). A close that is
 * driven from inside the surface has to reclaim through `focusEditor`
 * directly — see its note on why the deferral would miss it.
 *
 * Guards: skips when another panel owns the slot by run time, when the
 * editor was torn down or swapped meanwhile, and (SSR) when no document
 * exists.
 *
 * The SSR guard is a real early return at the top of the body, matching
 * `focusPanelOnOpen`'s. It used to be described as one and not implemented as
 * one: the `typeof document` test wrapped only the "leave focus where it is"
 * block below, so with no document control fell straight through to
 * `focusEditor` and attempted the reclaim anyway. That is harmless in the
 * shipped host — `focusEditor` try/catches, and a real `Editor` has no view
 * without a document — but this is an `internals` seam whose contract is
 * "nothing happens with no document", and the sibling focus seam in this same
 * file does it the way the docstring claims. A false guard list on a seam is
 * the thing a host rewiring against is most likely to trust.
 */
export function deferDocumentRefocus(opts: {
	getEditor: () => Editor | null;
	getOpenMenu?: () => string | null;
}): void {
	// Ahead of the editor read, so a server-side call costs nothing and never
	// builds a microtask for work it cannot do.
	if (typeof document === 'undefined') return;
	const target = opts.getEditor();
	if (!target) return;
	// The trailing `.catch` is not redundant with the `void`. The body is
	// host-injected getters plus `focusEditor` (itself try/caught), so the
	// realistic throw is a `getEditor`/`getOpenMenu` a rewiring host supplies —
	// and this is an `internals` seam, so that host is exactly the audience. An
	// unhandled rejection here would surface as a console error on a close path
	// that otherwise has nowhere to report: there is no status row for a
	// failed focus reclaim. Matches the module's own `void p().catch(() => {})`
	// convention (`mount-editor.ts`'s two bubble focus calls, `Editor.svelte`'s
	// upload).
	void Promise.resolve()
		.then(() => {
			// Reopened meanwhile, or torn down / swapped: never focus a stale target.
			if (opts.getOpenMenu?.()) return;
			// `isSameLiveEditor` against the instance captured at SCHEDULE time,
			// not against a fresh read of the same getter — the identity half is
			// `getEditor() === e`, so passing a value read on the line above made
			// it a tautology that could only fire for an impure getter, and the
			// captured `target` was bound, null-checked and then never read
			// again. So the "swapped" guard this docstring and the comment above
			// both claimed had nothing behind it: a remount (the load-failure
			// Retry builds a new Editor) between the close and the tick read the
			// NEW instance and focused it. That is the wrong answer twice over —
			// the panel that closed belonged to the old document, and yanking the
			// caret into a document the user is still looking at is a request
			// nobody made. Skipping leaves focus wherever the tick finds it, which
			// is where a user who just rebuilt the editor expects it to be.
			if (!isSameLiveEditor(opts.getEditor, target)) return;
			// `composedActiveElement`, not `document.activeElement`: inside a
			// shadow root the ambient read is the connected shadow HOST, so
			// `isConnected` is true and this early-returned unconditionally —
			// the document was never reclaimed, which is precisely the case the
			// function exists for. The `typeof document` re-test is redundant
			// after the guard at the top and is NOT repeated.
			const active = composedActiveElement() as HTMLElement | null;
			// A connected, non-body activeElement means focus is parked
			// somewhere real. Whether that is a host control (an outside
			// click's default focus, a Tab move) or the editor's own surface,
			// the answer is the same: the user moved focus deliberately, so
			// leave it. Reclaiming would either steal from a host control or
			// re-focus a surface that already has focus.
			//
			// The case this function EXISTS for is the one below: a detached
			// activeElement (the panel that had focus just unmounted) or plain
			// body (keyboard/✕ close) — focus is about to be lost to nowhere,
			// so the document is reclaimed.
			if (active && active !== document.body && active.isConnected) return;
			focusEditor(target);
		})
		.catch(() => {});
}

/**
 * A keydown handler that closes a form on Escape and stops the key from
 * reaching the enclosing surface.
 *
 * Shared by the two form components, which had carried byte-identical bodies
 * (differing only in the parameter's name). `stopPropagation` is the
 * load-bearing half: the find bar and the link form both sit inside a panel
 * whose own keydown would otherwise also close the panel.
 *
 * Bound per control rather than once on the surrounding `<form>`: keydown
 * bubbles, so the behaviour is identical, but Svelte's a11y rule rejects a
 * keydown listener on a non-interactive element.
 *
 * `close` is a thunk, not the callback: call sites pass `() => prop()` so a
 * parent that swaps the callback between render and press is honoured.
 */
export function escapeToClose(close: () => void): (e: KeyboardEvent) => void {
	return (e) => {
		if (e.key !== 'Escape') return;
		e.stopPropagation();
		close();
	};
}

/**
 * "Is `e` still the editor the host is pointing at, and is it usable?"
 *
 * The whole value is in the exact three conditions, and the module had three
 * hand-written copies of it — `find.svelte.ts`, `context-menu.svelte.ts` and
 * `deferDocumentRefocus` above, two of them in a different operand order. The
 * identity check matters as much as the destroyed check: a remount (the
 * load-failure Retry builds a new Editor) between scheduling a read and
 * running it would otherwise read or focus the OLD instance.
 */
export function isSameLiveEditor(getEditor: () => Editor | null, e: Editor | null): boolean {
	return !!e && !e.isDestroyed && getEditor() === e;
}

/**
 * Read the current editor, or `null` when there is none to talk to.
 *
 * The presence half of `isSameLiveEditor` above, factored out because ten
 * sites across the state stores, the dispatch surface and `TableHandles`
 * hand-wrote `if (!editor || editor.isDestroyed) return` — a fifth and sixth
 * copy in the "live editor" vocabulary the module owns. Use this for a plain
 * "do I have an editor right now?" read; use `isSameLiveEditor` when the
 * identity matters too (a read scheduled against a specific instance).
 *
 * Deliberately NOT a wrapper around `isSameLiveEditor`: that one also
 * compares against a captured instance, which is meaningless for a read that
 * just wants whatever is current.
 */
export function liveEditor(editor: Editor | null | undefined): Editor | null {
	return editor && !editor.isDestroyed ? editor : null;
}

/**
 * The ONE reader for "which editor instance, if it is still alive", for the two
 * floating surfaces that take both shapes.
 *
 * ## Why it exists
 *
 * `ContextBubble` and `TableHandles` each carry this accessor, and it was
 * BYTE-IDENTICAL in both:
 *
 * ```ts
 * const activeEditor = (): Editor | null => liveEditor(editor ?? getEditor());
 * ```
 *
 * Both files' comments argue the shape is load-bearing and that the two
 * surfaces "cannot drift on the liveness half" — and then duplicate the code
 * that decides it. The prose was a claim about a copy, which is the module's
 * own recurring shape: the seventeenth pass's five contradictory pairs were all
 * a stated rule and a silent second implementation of it.
 *
 * ## Why the `editor` prop is not redundant with the getter
 *
 * The prop is the REACTIVE EDGE and the getter is the fallback, and they answer
 * different questions. `getEditor` is a plain closure over the shell's
 * `$state.raw` instance, and a `$derived` that reads through a plain function
 * does not track the value behind it — so a surface given only the getter
 * evaluates its deriveds against `null` on first render and only recomputes when
 * some other dependency moves. It self-heals in practice, but only because every
 * caret move that could change the answer also rewrites `contextMenu`: an
 * accident of the dependency set, and "it happens to work" is not a contract.
 *
 * So the prop is a real input, not a convenience, and this seam takes it first
 * and keeps the getter as the fallback for a host that passes neither.
 */
export function resolveActiveEditor(
	editor: Editor | null | undefined,
	getEditor: () => Editor | null
): Editor | null {
	return liveEditor(editor ?? getEditor());
}
