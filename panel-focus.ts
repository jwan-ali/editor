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
import { isComposing } from './roving';
import { fireAndForget } from './state/defer';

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
 * document is reclaimed. Focusing synchronously on every close yanks focus off
 * a host field the user just clicked, and the browser's default focus then has
 * to fight it back — with a scroll jump.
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
 * `focusPanelOnOpen`'s — and it has to WRAP the whole body, not just the "leave
 * focus where it is"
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
	// failed focus reclaim. `fireAndForget` (`state/defer.ts`) is what makes the
	// handler unrepresentable rather than merely conventional — it is the promise
	// counterpart to `createTimeout`, and it is what the other nine such sites in
	// the module now call.
	fireAndForget(
		Promise.resolve().then(() => {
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
			// the panel that closed belonged to a document that is gone, and yanking the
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
	);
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
		// Escape is the IME's cancel-candidate key, and every control this is
		// bound to is a real `<input>`. Closing the form mid-composition throws
		// away the word being typed — see `isComposing`.
		if (isComposing(e)) return;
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
 * running it would otherwise read or focus a stale instance.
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
 * that decides it. A prose claim about a copy is not a seam: a stated rule plus
 * a silent second implementation of it is the shape this module keeps finding.
 *
 * ## Why the `editor` prop is not redundant with the getter
 *
 * The prop is a real input and the getter is the fallback, and they answer
 * different questions — but the reason is NOT the one this docstring used to give.
 * It claimed that "`getEditor` is a plain closure over the shell's `$state.raw`
 * instance, and a `$derived` that reads through a plain function does not track the
 * value behind it." **That is false, and it was verified rather than assumed:** a
 * `$derived` that calls a plain function which reads a `$state` DOES register the
 * dependency, so `getEditor()` was always an edge. (Measured directly: a `$derived`
 * returning `getState()?.n ?? -1` recomputed from `-1` to `7` on nothing but a
 * write to the `$state.raw` behind the getter.)
 *
 * What the prop actually buys is narrower, and it is about ORDERING rather than
 * tracking. `Editor.svelte` binds `editor` on mount and again on the load-failure
 * retry, so a surface that read `getEditor()` only would depend on the shell's
 * `instance`; reading the prop makes the surface itself re-evaluate. Both are real
 * edges, so a host passing neither still works — which is why the getter stays as
 * the fallback rather than becoming an error.
 *
 * ## What this seam does NOT solve
 *
 * Neither input tracks the CARET. `editor.isActive('table')` and friends read
 * ProseMirror, not Svelte, so no amount of prop plumbing makes a `$derived`
 * containing one re-run when the selection changes. That gap is closed by
 * `state/caret-tick.svelte.ts`, which `ContextBubble` reads in exactly the two
 * deriveds that need it. An earlier version of this file implied the prop closed
 * it, and a reader who believed that left a bubble whose `aria-pressed` described a
 * row the caret had left.
 */
export function resolveActiveEditor(
	editor: Editor | null | undefined,
	getEditor: () => Editor | null
): Editor | null {
	return liveEditor(editor ?? getEditor());
}

/**
 * "Return the caret to the document from this surface" — the composition of
 * {@link resolveActiveEditor} and {@link focusEditor}, as one callable.
 *
 * Both floating surfaces wrote it out, byte-identical, under comments in each
 * arguing they could not drift. Extracting the BODY left two call sites, which is
 * the one place a two-line composition can still drift: it is where someone
 * re-derives "the editor this surface was given".
 *
 * It was not a live defect (both spellings were correct); it is here because the
 * whole argument of the module's duplication passes is that a correct copy is
 * still a copy waiting for the one edit that only reaches one of them. Two lines
 * is not much, but it is not zero, and this makes `focusDocument` greppable as
 * ONE symbol rather than two bodies.
 */
export function makeFocusDocument(getEditor: () => Editor | null): () => void {
	return () => focusEditor(getEditor());
}

/**
 * The whole editor SEAM a floating surface needs, in one call.
 *
 * `ContextBubble` and `TableHandles` each built the same two bindings — an
 * `activeEditor()` accessor from the `editor`-prop-or-getter pair, and the
 * `focusDocument` reclaim built on it — and both files carried a comment saying
 * that pair was the shared seam. This is the composition, so it is the one place
 * a pair cannot drift: it is where someone re-derives "the editor THIS surface was
 * given" and can resolve the `editor ?? getEditor()` precedence the wrong way for
 * one surface.
 *
 * Returned as a record rather than a tuple because both names are meaningful at
 * every call site and a `const [activeEditor, focusDocument]` would trade the
 * question for a positional read.
 *
 * **The prop arrives as a GETTER, and that is load-bearing rather than a style
 * preference.** Passing `editor` by value would capture it once, at the moment
 * the seam was built — and every later read through `activeEditor()` would answer
 * for the instance that existed at mount. The inline version this replaces read
 * the prop inside a component closure, which re-reads it on every call, so the
 * seam has to be told to do the same. Svelte's `state_referenced_locally`
 * diagnostic is what says so; the alternative is a bubble that keeps addressing
 * a replaced editor.
 *
 * BOTH arguments are getters, for the same reason and not one of them by
 * accident: `editor` and `getEditor` are PROPS on both surfaces, and a prop read
 * eagerly is the value at mount. `Editor.svelte` re-binds `editor` on mount and
 * again on a retry, so a value-captured seam would leave a bubble addressing the
 * instance it was built with.
 *
 * `getEditorProp` is optional because a host on the `internals` seam may pass
 * neither — in which case the getter alone is the answer, and
 * `resolveActiveEditor`'s docstring already covers why that is a real fallback
 * rather than a degraded one.
 */
export function makeEditorSeam(
	getEditor: () => Editor | null,
	getEditorProp?: () => Editor | null | undefined
): { activeEditor: () => Editor | null; focusDocument: () => void } {
	const activeEditor = (): Editor | null => resolveActiveEditor(getEditorProp?.(), getEditor);
	return { activeEditor, focusDocument: makeFocusDocument(activeEditor) };
}

/**
 * Hand the caret back, unless something else already took the surface.
 *
 * The four reclaim sites each asked two questions before calling
 * {@link deferDocumentRefocus}: "is another panel / bubble open?", and only then
 * "reclaim". All four asked the FIRST question the same way — an
 * `if (getOpenMenu()) return;` on the line above the call — and each supplied
 * its own probe: the panel slot for the find bar and the toolbar link form, the
 * bubble's own slot for the two bubble closes.
 *
 * That is one predicate with one parameter, and it is here because a site that
 * has to re-derive "am I meant to cancel" is a site that can answer wrongly. The
 * bubble's comment names the trap explicitly — the PANEL slot must not cancel a
 * bubble's reclaim, and a bubble re-open must — and that distinction belongs in
 * the CALLER's probe, which is why the probe stays a parameter rather than being
 * guessed from a menu id.
 *
 * The probe is passed to `deferDocumentRefocus` as its own `getOpenMenu`, so the
 * microtask re-checks the same slot the caller did: a close that is followed by
 * an open in the SAME turn is cancelled once, not twice by two mechanisms.
 */
export function refocusIfSlotFree(opts: {
	getEditor: () => Editor | null;
	/** The slot this reclaim's surface competes with. Null or empty means the
	 * caller has no slot to check and the reclaim always runs. */
	getOccupied: () => string | null | undefined;
}): void {
	const getOccupied = opts.getOccupied;
	if (getOccupied()) return;
	// `?? null` at the boundary: the probe is allowed to answer `undefined`
	// (an absent optional getter is exactly that) and `deferDocumentRefocus`
	// types its slot probe as `string | null`. Normalising here rather than
	// widening that signature keeps "no probe" one type at the call sites.
	deferDocumentRefocus({
		getEditor: opts.getEditor,
		getOpenMenu: () => getOccupied() ?? null
	});
}
