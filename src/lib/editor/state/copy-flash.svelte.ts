import { COPY_FLASH_MS } from "../clipboard";
import { createLatch, createTimeout } from "./defer";

/**
 * A CONFIRMATION FLASH: a keyed payload shown for a fixed window, then retired.
 *
 * The store owns the WINDOW; the payload is the caller's, and the test for
 * whether the live flash still belongs to what the reader is looking at is
 * `valueFor(key, identity?)` — a copy confirmation on the wrong link is worse
 * than no confirmation, so the payload is the anchor identity.
 *
 * The envelope is `$state.raw`: replaced wholesale and never field-written.
 * `createTimeout` rather than a bare `setTimeout` is what lets `destroy`
 * LATCH permanently. See docs/details/editor-upload.md §The copy flash.
 */
export function createCopyFlash<T>() {
  /** The live flash's envelope, or `null`. Replaced wholesale, never field-written. */
  let live = $state.raw<{ key: string; value: T } | null>(null);
  const timer = createTimeout();
  /**
   * The store's OWN latch, because `createTimeout`'s is not enough on its own.
   * `timer.destroy()` refuses to arm again, but `flash()` writes `live` BEFORE
   * it calls `set()` — so a post-teardown flash left the store reporting a
   * confirmation with no window behind it, which is the "reported live, retired
   * forever" shape rather than a silent one. The latch is here so `destroy()`
   * closes the whole store, not just its timer.
   */
  const latch = createLatch();

  function flash(key: string, value: T) {
    if (!latch.guard()) return;
    // REPLACE, not coalesce: the second value's retirement is the one the user
    // waits out, so two independent windows would let the first expire and
    // retire the second — the confirmation vanishing early.
    timer.clear();
    live = { key, value };
    timer.set(() => {
      live = null;
    }, COPY_FLASH_MS);
  }

  function clear() {
    // Same guard as `flash()`, and for the same uniformity argument
    // `table-grid.svelte.ts` records: this write has no observable consequence
    // after teardown (`destroy()` already set `live` to `null`, and `$state.raw`
    // compares with `===`, so re-assigning `null` invalidates nothing) — which is
    // exactly why it would have survived without a behavioural test. Breaking
    // that uniformity here would mean one store in the family where the
    // post-destroy path is quietly different.
    if (!latch.guard()) return;
    timer.clear();
    live = null;
  }

  return {
    flash,
    clear,
    /** The live envelope, or `null`. Read the whole thing, then narrow. */
    get value() {
      return live;
    },
    /**
     * The live payload IF it still belongs to what the reader is looking at,
     * else `null`.
     *
     * This is the rule the module says is a CORRECTNESS rule, not a
     * convenience — "a copy confirmation on the wrong link is worse than no
     * confirmation" — and it is the one copy of it that cannot drift: the key
     * test and the null test live here once, and each caller contributes only
     * what only it knows (its anchor element and its own identity). A surface
     * with a single action and no anchor omits the callback — which is why it
     * is optional rather than a field every payload would have to carry.
     *
     * `T` is expected to be non-nullable: `null` is this method's own "no
     * live flash" answer, so a payload that could legitimately BE null could
     * not be told apart from "nothing is showing".
     */
    valueFor: (key: string, identity?: (value: T) => boolean): T | null => {
      if (live === null || live.key !== key) return null;
      if (identity && !identity(live.value)) return null;
      return live.value;
    },
    /**
     * Permanent. Not `cancel()`: this belongs on a real teardown, and the
     * difference is the module's "pick the verb, not just the helper" rule — a
     * `cancel()` here would let a later `flash()` re-arm a timer whose owning
     * component is gone.
     */
    destroy() {
      // `close()` IS the idempotence guard, and reports whether it was the
      // call that closed — so a second `destroy()` releases nothing.
      if (!latch.close()) return;
      timer.destroy();
      // The state goes too, not just the timer: a store reporting a live
      // confirmation with nothing left to retire it is the one shape a teardown
      // must not leave behind.
      live = null;
    },
  };
}
