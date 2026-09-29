// One home for the module's "run this later, once" idiom — the TIMEOUT
// counterpart to `raf-coalesce.ts`.
//
// `raf-coalesce.ts` owns frames; nothing owned timeouts, so roughly eight sites
// hand-rolled the same two lines — `if (timer !== undefined) clearTimeout(timer)`
// then reassign — and a few of them came in byte-identical PAIRS inside one
// file (the hover tracker's open and grace timers, the tooltip's delay, the
// find bar's debounce, the image picker's fallback/ceiling/focus-grace trio,
// `upload.ts`'s two fetch/ceiling timeouts). The pairs are the part worth
// removing: they are the same code written twice in the same scope, so a fix to
// one is a silent miss on the other.
//
// (`ContextBubble`'s measure and viewport passes are NOT in that list — they are
// FRAMES, and `raf-coalesce.ts` enumerates them as its own. The upload state's
// status fade is ONE timer that re-arms itself from its own callback, not a
// pair. Both were wrong here, and an audit following the pointer would have
// gone looking for timeouts that do not exist.)
//
// This is deliberately a HANDLE, not a coalescer. A timeout site does not
// collapse a burst — it replaces — so there is nothing to coalesce, and the
// only invariant worth having is that a `clear()` on an already-fired or
// never-armed timer is a no-op rather than a throw, and that `destroy()` is
// idempotent. That is also the structural difference from `raf-coalesce.ts`:
// that one carries a pending flag and a `destroyed` latch, because "at most
// once per frame" is a claim that has to be enforced, and this one has neither
// to enforce.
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
	// The clearing discipline, ONCE. `clear` and `destroy` are the same two
	// statements plus a latch, and the file's own header calls a byte-identical
	// pair inside one scope "the part worth removing" — which it then
	// reproduced here, one level down. A teardown that gained an extra line
	// (a second handle, a condition) would have to be written twice, and the
	// copy is the one that rots.
	const clear = () => {
		if (handle !== undefined) clearTimeout(handle);
		handle = undefined;
	};
	return {
		set(fn, ms) {
			if (destroyed) return;
			// Replace, never stack: an arming site that forgot to clear first
			// would end up running its callback N times, and for the hover
			// tracker that means a forced layout plus a fresh bubble identity
			// per `showDelay` for as long as the pointer rested there.
			clear();
			handle = setTimeout(() => {
				// Cleared here, not only by `clear()`: a fired timer is no
				// longer pending, and leaving the handle set would make the next
				// `set()` clear an already-fired id and report `pending` true.
				handle = undefined;
				if (destroyed) return;
				fn();
			}, ms);
		},
		clear,
		destroy() {
			destroyed = true;
			clear();
		},
		get pending() {
			return handle !== undefined;
		}
	};
}
