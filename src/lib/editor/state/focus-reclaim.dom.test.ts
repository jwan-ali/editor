/**
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Editor } from "@tiptap/core";
import { createFocusReclaim } from "./focus-reclaim";
import { MOUNT_WAIT_FRAMES, MOUNT_WAIT_SLICE_MS } from "../placement";

// The caret reclaim, driven without a component. `Editor.mount.dom.test.ts` says in so
// many words that it cannot reach this (the reclaim is only wired to the upload row
// and the Retry button), and the rules here are about WAITING, which a mounted
// editor cannot observe: the spin's three exits, its budget, and the ticket that
// stops N Retry presses becoming N spins.

const seam = vi.hoisted(() => ({ focusEditor: vi.fn() }));
vi.mock("../panel-focus", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../panel-focus")>()),
  focusEditor: seam.focusEditor,
}));

const editor = {} as Editor;

function setup(initial: "loading" | "ready" | "failed" = "loading") {
  const s = { mountState: initial, epoch: 0, editor: editor as Editor | null };
  const reclaim = createFocusReclaim({
    getMountState: () => s.mountState,
    getEpoch: () => s.epoch,
    getEditor: () => s.editor,
  });
  return { s, reclaim };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  seam.focusEditor.mockReset();
  vi.restoreAllMocks();
});

describe("createFocusReclaim", () => {
  it("focuses through the seam with the live editor, after a tick", async () => {
    const { reclaim } = setup("ready");
    await reclaim.focus();
    expect(seam.focusEditor).toHaveBeenCalledTimes(1);
    expect(seam.focusEditor).toHaveBeenCalledWith(editor);
  });

  it("waits for a loading mount, and focuses once it lands", async () => {
    const { s, reclaim } = setup("loading");
    const done = reclaim.focus(true);
    await vi.advanceTimersByTimeAsync(MOUNT_WAIT_SLICE_MS * 3);
    expect(seam.focusEditor, "still loading: nothing to focus yet").not.toHaveBeenCalled();
    s.mountState = "ready";
    await vi.advanceTimersByTimeAsync(MOUNT_WAIT_SLICE_MS);
    await done;
    expect(seam.focusEditor).toHaveBeenCalledTimes(1);
  });

  it("hands focus back at once when the mount failed, without spinning", async () => {
    const { reclaim } = setup("failed");
    const done = reclaim.focus(true);
    // No timer advance: a spin would still be waiting for a frame.
    await done;
    expect(seam.focusEditor).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("gives up after its budget rather than spinning forever", async () => {
    const { reclaim } = setup("loading");
    const done = reclaim.focus(true);
    await vi.advanceTimersByTimeAsync(MOUNT_WAIT_FRAMES * MOUNT_WAIT_SLICE_MS + 100);
    await done;
    expect(seam.focusEditor, "one attempt at the end of the budget").toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount(), "and no iteration left a timer behind").toBe(0);
  });

  it("leaves only the current iteration’s frame and slice armed, however long it spins", async () => {
    // A frame that wins must cancel its slice (and the reverse), or each iteration
    // strands a timer: up to MOUNT_WAIT_FRAMES closures that resolve nothing. They
    // fire harmlessly later, so the proof has to look MID-spin, not after it.
    const { reclaim } = setup("loading");
    void reclaim.focus(true);
    await vi.advanceTimersByTimeAsync(MOUNT_WAIT_SLICE_MS * 4);
    expect(vi.getTimerCount()).toBeLessThanOrEqual(2);
  });

  it("drops out when the mount is torn down mid-spin, and stops spinning", async () => {
    const { s, reclaim } = setup("loading");
    const done = reclaim.focus(true);
    await vi.advanceTimersByTimeAsync(MOUNT_WAIT_SLICE_MS);
    s.epoch += 1;
    await vi.advanceTimersByTimeAsync(MOUNT_WAIT_SLICE_MS);
    await done;
    expect(seam.focusEditor, "never focuses a destroyed component").not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("drops out when torn down while it awaits the tick", async () => {
    const { s, reclaim } = setup("ready");
    const done = reclaim.focus();
    // Synchronously, before `tick()` has resolved.
    s.epoch += 1;
    await done;
    expect(seam.focusEditor).not.toHaveBeenCalled();
  });

  it("lets the latest call win, so N Retry presses are one focus rather than N", async () => {
    const { s, reclaim } = setup("loading");
    const first = reclaim.focus(true);
    const second = reclaim.focus(true);
    const third = reclaim.focus(true);
    await vi.advanceTimersByTimeAsync(MOUNT_WAIT_SLICE_MS * 2);
    s.mountState = "ready";
    await vi.advanceTimersByTimeAsync(MOUNT_WAIT_SLICE_MS);
    await Promise.all([first, second, third]);
    expect(seam.focusEditor).toHaveBeenCalledTimes(1);
  });

  it("swallows a reclaim that throws, as a DEV warning rather than an unhandled rejection", async () => {
    const { reclaim } = setup("ready");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    seam.focusEditor.mockImplementation(() => {
      throw new Error("view destroyed");
    });
    reclaim.reclaim();
    await vi.advanceTimersByTimeAsync(0);
    // An unhandled rejection would fail the run on its own; the warning is the
    // one trace `fireAndForget` leaves (and only in DEV — see `defer.ts`).
    expect(warn).toHaveBeenCalledTimes(1);
  });
});
