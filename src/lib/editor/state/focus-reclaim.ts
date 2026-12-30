// Puts the caret back after the upload row's buttons and after Retry, which has to wait for the
// mount it started. See docs/details/editor-focus.md §The editor-level reclaim.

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
   * Wait for the next frame, or for `MOUNT_WAIT_SLICE_MS`: a hidden tab has no frames. The one that
   * loses is cancelled.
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
      // The editor loads late, so wait for it, but not forever. It ends as soon as the load has
      // failed, or when the epoch shows that the component is gone.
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
