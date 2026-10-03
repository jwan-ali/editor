// One home for the module's "run this at most once per frame" idiom.
//
// Eight sites need it — the toolbar refresh, the bubble refresh, the ctx
// bubble's measure and viewport passes, `doc-listeners`' scroll/resize bundle,
// the code-block language menu's reposition, `state/find.svelte.ts`'s match
// scroll, and `mount-editor.ts`'s shared keystroke refresh — and they all want
// the same three behaviors: collapse a burst of events into a single trailing
// call, drop the pending frame on teardown, and refuse to schedule anything
// after teardown. Hand-rolling that per site is how the `destroyed` latch and
// the `pending` flag drift out of sync with the cancel.
//
// The `cancel` vs `destroy` distinction is the part that bites: `destroy`
// latches PERMANENTLY, so it belongs on a real teardown (a component's
// `onDestroy`, a module's `destroy()`), never on an effect cleanup that will
// re-run. An `$effect` that re-initialises on every content swap wants
// `cancel()`.

type RafCoalescer = {
	/** Queue `fn` for the next frame unless one is already queued. */
	schedule: (fn: () => void) => void;
	/**
	 * Queue `fn` for the next frame, REPLACING whatever is already queued.
	 *
	 * The latest-wins counterpart to `schedule`, and it existed as a hand-written
	 * `cancel(); schedule(fn);` pair at the one site that needs it — the find
	 * bar's scroll-to-match, where a second call in the same frame must scroll to
	 * the NEW match and `schedule` alone is a no-op while a frame is pending. The
	 * pair is two statements with an ordering dependency between them, which is
	 * the same thing `state/defer.ts`'s header calls "the same code written twice
	 * in the same scope, so a fix to one is a silent miss on the other" — with the
	 * copy being two lines of the same file rather than two call sites.
	 */
	reschedule: (fn: () => void) => void;
	/** Drop the pending frame without tearing the coalescer down. */
	cancel: () => void;
	/** `cancel()` + refuse all future scheduling. Idempotent. */
	destroy: () => void;
	/** Whether a frame is currently queued (test seam). */
	readonly pending: boolean;
};

export function createRafCoalescer(): RafCoalescer {
	let handle: ReturnType<typeof requestAnimationFrame> | undefined;
	let destroyed = false;
	// `requestAnimationFrame` is the one DOM API this module calls WITHOUT a
	// `typeof` guard, while every other one it touches is guarded at each site
	// (`ResizeObserver`, `matchMedia`, `visualViewport`, `DOMParser`,
	// `MutationObserver`). No store schedules during SSR, so this cannot fire on
	// the server today — but the guard costs nothing and the inconsistency is
	// the kind of thing a reader auditing the module has to stop and re-check.
	// Same guard shape as `Editor.svelte`'s own `focusEditorSurface`.
	//
	// Resolved at CALL time, not captured in a const at construction: a captured
	// reference would bind before a test's stub (or a late polyfill) installs
	// itself, silently freezing the coalescer onto whatever was there at
	// creation. The `typeof` check is per call, which is what "guarded" has to
	// mean for a global that can appear or disappear.
	//
	// BOTH halves are probed, and they have to agree: `schedule` gates on this,
	// and `cancel` below used to gate on `cancelAnimationFrame` alone. A host
	// with `requestAnimationFrame` but no `cancelAnimationFrame` — exactly the
	// partial-polyfill case these guards exist for — therefore queued a frame
	// `cancel()` could not remove, then nulled `handle` anyway: `pending` reported
	// false while a frame was live, the next `schedule()` passed the
	// "already queued" guard and queued a SECOND one, and the module's headline
	// invariant (collapse a burst into a single trailing call) was broken. A bare
	// `cancel()` — `find`'s on bar close, where the bar can be reopened — also
	// still let the stale callback reach `fn`, which is a document scroll a frame
	// after the user closed the find bar.
	const rafAvailable = () =>
		typeof requestAnimationFrame === 'function' && typeof cancelAnimationFrame === 'function';
	// The clearing discipline, ONCE. `cancel` and `destroy` are the same three
	// statements plus a latch, and a pair written out twice in one scope is
	// exactly what this module's helpers exist to prevent — the timer
	// counterpart (`state/defer.ts`) hoists its own the same way. `set` also
	// goes through it, so "replace, never stack" and "drop the pending frame"
	// cannot drift apart either.
	const cancel = () => {
		if (handle !== undefined && typeof cancelAnimationFrame === 'function') {
			cancelAnimationFrame(handle);
		}
		handle = undefined;
	};
	// ALSO hoisted, for the same reason `cancel` is, and for one more: it was a
	// METHOD on the object literal below, so `reschedule` reached it as
	// `this.schedule`. That is the fragile spelling — the returned type carries
	// no `this` requirement, so `const { reschedule } = createRafCoalescer()`
	// type-checks and then throws `TypeError: Cannot read properties of
	// undefined (reading 'schedule')`. Nothing stopped that except the one
	// current caller happening to write `coalescer.reschedule(...)`. `schedule`
	// goes through `cancel`, so hoisting it changes no behaviour and the ORDER
	// the pair has to be composed in stays visible at the composition site.
	const schedule = (fn: () => void) => {
		if (destroyed || handle !== undefined) return;
		if (!rafAvailable()) {
			// No frame scheduler: run inline. A coalescer that silently
			// dropped its work would leave a toolbar stale forever; one
			// extra synchronous pass is the correct degradation. (A half-
			// present pair lands here too, which is why the probe checks
			// both — see `rafAvailable`.)
			fn();
			return;
		}
		handle = requestAnimationFrame(() => {
			handle = undefined;
			if (destroyed) return;
			fn();
		});
	};
	return {
		schedule,
		// Composed from the two verbs rather than open-coded, so the ORDER lives
		// here. Written the other way round (`schedule` then `cancel`) it would
		// silently drop the new work — and it would look correct.
		reschedule(fn) {
			if (destroyed) return;
			cancel();
			schedule(fn);
		},
		cancel,
		destroy() {
			destroyed = true;
			cancel();
		},
		get pending() {
			return handle !== undefined;
		}
	};
}
