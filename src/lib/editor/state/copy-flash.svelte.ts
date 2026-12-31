import { COPY_FLASH_MS } from "../clipboard";
import { createLatch, createTimeout } from "./defer";

/**
 * A CONFIRMATION FLASH: a payload under a key, shown for a moment. Ask {@link valueFor} whether it
 * belongs to what is on screen, because a "Copied" on the wrong link is worse than none. See
 * docs/details/editor-bubbles-actions.md §The copy flash.
 */
export function createCopyFlash<T>() {
  /** The live flash's envelope, or `null`. Replaced wholesale, never field-written. */
  let live = $state.raw<{ key: string; value: T } | null>(null);
  const timer = createTimeout();
  /** The timer's own latch is not enough: `flash()` writes before it arms the timer. */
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
     * The payload when it is under `key` and, with `identity`, passes that test. `null` otherwise,
     * so a payload must not be null itself.
     */
    valueFor: (key: string, identity?: (value: T) => boolean): T | null => {
      if (live === null || live.key !== key) return null;
      if (identity && !identity(live.value)) return null;
      return live.value;
    },
    /** For good, so that a late `flash()` arms nothing. */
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
