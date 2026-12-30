// Run something at most once per frame.
//
// `cancel` drops the pending frame, and is right for an effect's cleanup. `destroy` is for good, so
// it belongs in a real teardown.

type RafCoalescer = {
  /** Queue `fn` for the next frame unless one is already queued. */
  schedule: (fn: () => void) => void;
  /** Queue `fn`, REPLACING what is queued. For a scroll to a match, where the last one counts. */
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
  // Asked at each call, so that a test's stub or a late polyfill counts. BOTH functions: a frame
  // that cannot be cancelled would run after a close, and beside a second one.
  const rafAvailable = () =>
    typeof requestAnimationFrame === "function" && typeof cancelAnimationFrame === "function";
  const cancel = () => {
    if (handle !== undefined && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(handle);
    }
    handle = undefined;
  };
  // A function and not a method, so that `reschedule` still works when it is destructured.
  const schedule = (fn: () => void) => {
    if (destroyed || handle !== undefined) return;
    if (!rafAvailable()) {
      // Without frames, at once: dropping the work would leave a toolbar stale.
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
    },
  };
}
