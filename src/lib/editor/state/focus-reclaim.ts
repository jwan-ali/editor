// Putting the caret back in the document, optionally WAITING for the async mount.
//
// `Editor.svelte` reaches it from two places: the upload row's three verbs (each
// ends by returning the caret to where the author left it) and the Retry button of
// the load-failure row, which has to wait for the mount it just restarted. The
// mount itself stays in the component; this takes only the three facts it needs to
// ask "is the attempt I started still the live one". See
// docs/details/editor-focus.md §The editor-level reclaim.

import { tick } from "svelte";
import { MOUNT_WAIT_FRAMES, MOUNT_WAIT_SLICE_MS } from "../placement";
import { focusEditor } from "../panel-focus";
import type { Editor } from "@tiptap/core";
import { createTimeout, fireAndForget } from "./defer";

export function createFocusReclaim(deps: {
  getMountState: () => "loading" | "ready" | "failed";
  /** The mount's liveness fact: every teardown bumps it and every retry takes a
   * new one, so a continuation from a superseded attempt sees it move and drops. */
  getEpoch: () => number;
  getEditor: () => Editor | null;
}) {
  // Every call takes a ticket and an earlier one still spinning (or awaiting `tick()`)
  // drops out. Without it N Retry presses left N concurrent spins of up to
  // `MOUNT_WAIT_FRAMES` iterations, and every one focused when the mount landed.
  let ticket = 0;

  /**
   * One iteration of the spin: the next frame, or `MOUNT_WAIT_SLICE_MS`, whichever
   * arrives first. A hidden tab parks `requestAnimationFrame`, so a frame-only wait
   * parks the continuation with it; the slice guarantees every iteration COMPLETES.
   *
   * BOTH halves are cancelled when one wins. The loser would otherwise stay armed
   * once per iteration, up to `MOUNT_WAIT_FRAMES` closures that resolve nothing.
   * `createTimeout`, NOT `deferOnce`, for the same reason.
   */
  function waitForFrameOrSlice(): Promise<void> {
    return new Promise((resolve) => {
      let settled = false;
      const timer = createTimeout();
      let frame: number | undefined;
      const done = () => {
        if (settled) return;
        settled = true;
        timer.clear();
        if (frame !== undefined && typeof cancelAnimationFrame === "function")
          cancelAnimationFrame(frame);
        resolve();
      };
      if (typeof requestAnimationFrame === "function") frame = requestAnimationFrame(done);
      timer.set(done, MOUNT_WAIT_SLICE_MS);
    });
  }

  async function focus(waitForMount = false) {
    // The LATEST call wins — see `ticket`.
    const mine = ++ticket;
    // Read once: a retry bumps the epoch and takes a new ticket, an unmount only
    // bumps the epoch.
    const epoch = deps.getEpoch();
    const superseded = () => epoch !== deps.getEpoch() || mine !== ticket;
    if (waitForMount) {
      // The mount is a deferred dynamic import, so the surface may not exist on the
      // frame the caller asks. Spin a bounded number of iterations and bail the
      // instant the mount leaves `loading` — a failed chunk load hands focus back
      // at once instead of burning the whole budget. The epoch is the third exit:
      // `mountState` only leaves `loading` on a path an unmount has already
      // abandoned, so without it an unmount kept the loop running for its full
      // budget and then focused a destroyed component.
      for (
        let frame = 0;
        frame < MOUNT_WAIT_FRAMES && deps.getMountState() === "loading" && !superseded();
        frame++
      ) {
        await waitForFrameOrSlice();
      }
      if (superseded()) return;
    }
    await tick();
    // `tick()` is the second suspension point: a Retry or an unmount that landed
    // while it resolved has already superseded this call.
    if (superseded()) return;
    // `focusEditor`, NOT a raw `.focus()`: the DOM default scrolls the caret back
    // into view, and `panel-focus.ts#focusEditor` makes `scrollIntoView: false` the
    // POLICY — the one place in the module that must not scroll. It also carries
    // the liveness check and the try/catch. See docs/details/editor-focus.md.
    focusEditor(deps.getEditor());
  }

  return {
    focus,
    /** Fire-and-forget. The handler is not redundant: `focus` awaits `tick()`, which
     * rejects when any `$effect` throws, and there is no status row to report a
     * failed reclaim. */
    reclaim() {
      fireAndForget(focus());
    },
  };
}
