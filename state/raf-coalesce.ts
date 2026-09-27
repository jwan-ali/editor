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

export type RafCoalescer = {
	/** Queue `fn` for the next frame unless one is already queued. */
	schedule: (fn: () => void) => void;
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
	return {
		schedule(fn) {
			if (destroyed || handle !== undefined) return;
			handle = requestAnimationFrame(() => {
				handle = undefined;
				if (destroyed) return;
				fn();
			});
		},
		cancel() {
			if (handle !== undefined) cancelAnimationFrame(handle);
			handle = undefined;
		},
		destroy() {
			destroyed = true;
			if (handle !== undefined) cancelAnimationFrame(handle);
			handle = undefined;
		},
		get pending() {
			return handle !== undefined;
		}
	};
}
