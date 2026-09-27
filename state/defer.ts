// One home for the module's "run this later, once" idiom — the TIMEOUT
// counterpart to `raf-coalesce.ts`.
//
// `raf-coalesce.ts` owns frames; nothing owned timeouts, so roughly eight sites
// hand-rolled the same two lines — `if (timer !== undefined) clearTimeout(timer)`
// then reassign — and a few of them came in byte-identical PAIRS inside one
// file (the bubble's measure and viewport passes, the hover tracker's open and
// grace timers, the upload state's status and re-arm timers). The pairs are the
// part worth removing: they are the same code written twice in the same scope,
// so a fix to one is a silent miss on the other.
//
// This is deliberately a HANDLE, not a coalescer. A timeout site does not
// collapse a burst — it replaces — so there is nothing to coalesce, and the
// only invariant worth having is that a `clear()` on an already-fired or
// never-armed timer is a no-op rather than a throw, and that `destroy()` is
// idempotent. That is why this is ~40 lines and `raf-coalesce.ts` is 70.
//
// A single shared handle would be wrong here: the sites are unrelated timers
// with unrelated lifetimes, so they each own one. What they share is the
// clearing discipline, which is what this type expresses.

type TimeoutHandle = {
	/** Arm `fn` after `ms`, replacing and clearing any pending call. */
	set: (fn: () => void, ms: number) => void;
	/** Drop the pending call. Safe when nothing is armed, and after firing. */
	clear: () => void;
	/** `clear()` + refuse all future arming. Idempotent — the teardown verb. */
	destroy: () => void;
	/** Whether a call is currently armed (test seam). */
	readonly pending: boolean;
};

export function createTimeout(): TimeoutHandle {
	let handle: ReturnType<typeof setTimeout> | undefined;
	let destroyed = false;
	return {
		set(fn, ms) {
			if (destroyed) return;
			// Replace, never stack: an arming site that forgot to clear first
			// would end up running its callback N times, and for the hover
			// tracker that means a forced layout plus a fresh bubble identity
			// per `showDelay` for as long as the pointer rested there.
			if (handle !== undefined) clearTimeout(handle);
			handle = setTimeout(() => {
				// Cleared here, not only by `clear()`: a fired timer is no
				// longer pending, and leaving the handle set would make the next
				// `set()` clear an already-fired id and report `pending` true.
				handle = undefined;
				if (destroyed) return;
				fn();
			}, ms);
		},
		clear() {
			if (handle !== undefined) clearTimeout(handle);
			handle = undefined;
		},
		destroy() {
			destroyed = true;
			if (handle !== undefined) clearTimeout(handle);
			handle = undefined;
		},
		get pending() {
			return handle !== undefined;
		}
	};
}

/**
 * `clearTimeout` that also forgets the handle, in one expression.
 *
 * The shape half the sites above already used inline
 * (`if (t !== undefined) clearTimeout(t); t = undefined;`) — the `undefined`
 * write is what stops a stale id from being cleared again, and a site that
 * omits it keeps a dead id in a variable that reads as armed. Use this where
 * there is no other reason to want a handle object (a one-shot timer inside a
 * larger function); use {@link createTimeout} where the timer has a lifetime of
 * its own that `destroy()` should latch.
 */
export function clearTimer(handle: ReturnType<typeof setTimeout> | undefined): void {
	if (handle !== undefined) clearTimeout(handle);
}
