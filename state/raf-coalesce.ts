// One home for the module's "run this at most once per frame" idiom.
//
// Four surfaces need it — the toolbar refresh, the bubble refresh,
// `doc-listeners`' scroll/resize bundle, and the code-block language menu —
// and they all want the same three behaviors: collapse a burst of events into
// a single trailing call, drop the pending frame on teardown, and refuse to
// schedule anything after teardown. Hand-rolling that per site is how the
// `destroyed` latch and the `pending` flag drift out of sync with the cancel.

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
