// The transaction counter the floating surfaces depend on.
//
// WHY IT EXISTS. Two `$derived`s in `ContextBubble.svelte` read the EDITOR — not
// Svelte state: `tableActions` asks `editor.isActive('table')`, and `rowStates`
// asks `editor.isActive` for every mark toggle in the row (and walks the
// selection for merge/split). Neither is a reactive read, and nothing in
// Svelte's graph changes when the caret does, so neither recomputes when the
// caret moves.
//
// It is a COUNTER rather than a version object or a re-read of the editor
// because none of these consumers need the value — they need to be INVALIDATED,
// and a `$state` number read inside a `$derived` is exactly that with no
// per-consumer re-derivation logic.
//
// It is bumped from the editor's own rAF-coalesced per-transaction refresh
// (`mount-editor.ts`'s `scheduleUiRefresh`), which is the same frame in which the
// toolbar and the bubble re-read the document. So a consumer that depends on this
// cannot be showing a frame the rest of the chrome has already passed.
//
// See docs/details/editor-bubbles.md §The caret tick.

import { createLatch } from './defer';

/** How many times the editor's caret-affecting state has been re-read.
 *
 * NOT exported: `CaretTickStore` (the factory's return type, below) is what a
 * host names, and the counter's own width is an implementation detail of this
 * file. */
type CaretTick = number;

export function createCaretTick() {
	let tick: CaretTick = $state(0);
	// The family's own latch, so `destroy()` refuses later bumps rather than
	// relying on every caller to check. It deliberately does NOT reset `tick`,
	// and the reason is that this store reports NOTHING: a zero and a stale count
	// are the same answer ("nothing is reading this any more"), so a teardown
	// write would be state for nobody.
	//
	// That is a different question from the stores that DO reset what they
	// report — `toolbar.destroy()` resets its seventeen fields, `find.destroy()`
	// its session fields, `upload.destroy()` its row — because a host holding one
	// of those after teardown reads them. The family rule is therefore "a
	// teardown resets what the store REPORTS", not "teardown must not write".
	// See `state/defer.ts#createLatch`.
	const latch = createLatch();

	return {
		get tick(): CaretTick {
			return tick;
		},
		/**
		 * Record that the editor moved. Cheap and unconditional: the alternative —
		 * a compare against the previous selection — is a second copy of the change
		 * detection `refreshContextMenu` and `readToolbar` already perform, and a
		 * missed bump is a stale bubble, which is the failure this exists to remove.
		 */
		bump(): void {
			if (!latch.guard()) return;
			tick++;
		},
		/** Teardown. Nothing to release — there is no timer or observer behind the
		 * counter — but the latch is the whole teardown: after it, `bump()` is a
		 * no-op and no state is written. Idempotent, like every `destroy()` in the
		 * family. */
		destroy(): void {
			latch.close();
		}
	};
}

/** The counter and its writer, as the store the shell owns and hands out. */
export type CaretTickStore = ReturnType<typeof createCaretTick>;
