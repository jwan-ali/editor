// The transaction counter the floating surfaces depend on.
//
// `ContextBubble`'s `tableActions`/`rowStates` read the EDITOR, which is not
// Svelte state, so nothing recomputes when the caret moves. They need to be
// INVALIDATED, not handed a value — a `$state` number read inside a `$derived`
// is that, and it is bumped from the same rAF-coalesced per-transaction refresh
// (`mount-editor.ts`'s `scheduleUiRefresh`) the toolbar re-reads the document in.
// See docs/details/editor-bubbles.md §The caret tick.

import { createLatch } from "./defer";

/** How many times the editor's caret-affecting state has been re-read.
 *
 * NOT exported: `CaretTickStore` (the factory's return type, below) is what a
 * host names, and the counter's own width is an implementation detail of this
 * file. */
type CaretTick = number;

export function createCaretTick() {
  let tick: CaretTick = $state(0);
  // The family's own latch, so a late bump is refused rather than left to every
  // caller. It does NOT reset `tick`: this store reports nothing, so a zero and a
  // stale count are the same answer. The family rule is "a teardown resets what the
  // store REPORTS" — see `state/defer.ts#createLatch`.
  const latch = createLatch();

  return {
    get tick(): CaretTick {
      return tick;
    },
    /** Record that the editor moved. Unconditional: a compare here would be a
     * second copy of the change detection `readToolbar` already does, and a missed
     * bump is a stale bubble. */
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
    },
  };
}

/** The counter and its writer, as the store the shell owns and hands out. */
export type CaretTickStore = ReturnType<typeof createCaretTick>;
