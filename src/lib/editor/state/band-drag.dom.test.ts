/**
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Editor } from "@tiptap/core";
import { createBandDrag } from "./band-drag.svelte";
import { onEditorError } from "./defer";
import { ACTION_FAILED_MESSAGE, bandEdgeMessage, bandMovedMessage } from "../constants";
import { DEFAULT_MESSAGES } from "../messages";
import type { HandlePosition } from "../table-handles";

// The reorder gesture, driven without a component. `TableHandles.dom.test.ts` covers
// it through the DOM (the drag, a second pointer, a scroll mid-drag, the keyboard
// move); this pins the rules a mounted surface cannot reach cheaply — the click
// that follows a drop, a move superseded while it settles, and the move's two
// failure arms — against the geometry stubbed out, since none of them is about it.

const tables = vi.hoisted(() => ({
  moveBandTo: vi.fn(),
  dropTargetIndex: vi.fn(),
  bandCount: vi.fn(),
}));

vi.mock("../table-handles", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../table-handles")>()),
  dropTargetIndex: tables.dropTargetIndex,
  bandCount: tables.bandCount,
  targetBandRect: () => ({ x: 0, y: 0, w: 1, h: 1 }),
}));

vi.mock("../table-commands", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../table-commands")>()),
  moveBandTo: tables.moveBandTo,
}));

const editor = {} as Editor;
const handle = (index: number, side: "row" | "column" = "row") =>
  ({ side, index, x: 0, y: 0 }) as HandlePosition;
// Past DRAG_THRESHOLD_PX (4) from a press at the origin.
const FAR = 200;
const ev = (o: { pointerId?: number; clientX?: number; button?: number } = {}) =>
  ({ button: 0, pointerId: 1, clientX: 0, clientY: 0, currentTarget: null, ...o }) as PointerEvent;
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function setup() {
  const life = { alive: true };
  // One table for the whole gesture: `getTableEl` must answer the same element.
  const table = document.createElement("table");
  const deps = {
    getEditor: () => editor,
    getTableEl: () => table,
    messages: DEFAULT_MESSAGES,
    closeBubble: vi.fn(),
    setPreview: vi.fn(),
    announce: vi.fn(),
    alive: { guard: () => life.alive },
    dropHandles: vi.fn(),
    focusDocument: vi.fn(),
    resumeBand: vi.fn(async () => {}),
    markStale: vi.fn(),
  };
  return { drag: createBandDrag(deps), deps, life };
}

/** A press on row 1 that crossed the threshold, ready to release. */
function liveDrag(s: ReturnType<typeof setup>, pointerId = 1) {
  s.drag.arm(ev({ pointerId }), handle(1));
  s.drag.move(ev({ pointerId, clientX: FAR }));
}

afterEach(() => {
  vi.restoreAllMocks();
  tables.moveBandTo.mockReset();
  tables.dropTargetIndex.mockReset();
  tables.bandCount.mockReset();
});

describe("the click that follows a drop", () => {
  it("is swallowed once, for the dragged handle only", async () => {
    const s = setup();
    tables.dropTargetIndex.mockReturnValue(2);
    tables.moveBandTo.mockResolvedValue(true);
    liveDrag(s);
    s.drag.release(ev({ clientX: FAR }));
    await settle();
    expect(s.drag.swallowsClick(handle(2)), "another handle is not swallowed").toBe(false);
    expect(s.drag.swallowsClick(handle(1)), "the released handle is").toBe(true);
    expect(s.drag.swallowsClick(handle(1)), "and only once").toBe(false);
  });

  it("is not armed by a press that never crossed the threshold", () => {
    const s = setup();
    s.drag.arm(ev(), handle(1));
    s.drag.release(ev());
    expect(s.drag.swallowsClick(handle(1))).toBe(false);
  });

  it("is cleared by the next press, so a drag released off the button cannot eat a later click", async () => {
    const s = setup();
    tables.dropTargetIndex.mockReturnValue(2);
    tables.moveBandTo.mockResolvedValue(true);
    liveDrag(s);
    s.drag.release(ev({ clientX: FAR }));
    await settle();
    s.drag.arm(ev(), handle(1));
    expect(s.drag.swallowsClick(handle(1))).toBe(false);
  });
});

describe("one pointer owns the gesture", () => {
  it("ignores a second pointer pressing while one is armed", () => {
    const s = setup();
    s.drag.arm(ev({ pointerId: 1 }), handle(1));
    s.drag.arm(ev({ pointerId: 2 }), handle(2));
    s.drag.move(ev({ pointerId: 1, clientX: FAR }));
    expect(s.drag.isCarried(handle(1))).toBe(true);
    expect(s.drag.isCarried(handle(2))).toBe(false);
  });

  it("cancels only for its own pointer, and says whether it did", () => {
    const s = setup();
    s.drag.arm(ev({ pointerId: 1 }), handle(1));
    expect(s.drag.cancel(ev({ pointerId: 2 }))).toBe(false);
    expect(s.drag.active, "a stranger cancelling leaves the gesture").toBe(true);
    expect(s.drag.cancel(ev({ pointerId: 1 }))).toBe(true);
    expect(s.drag.active).toBe(false);
    expect(s.drag.cancel(ev({ pointerId: 1 })), "nothing armed: not ours").toBe(false);
  });
});

describe("a committed move", () => {
  it("drops the set and reclaims the caret on success, and announces it", async () => {
    const s = setup();
    tables.dropTargetIndex.mockReturnValue(2);
    tables.moveBandTo.mockResolvedValue(true);
    liveDrag(s);
    s.drag.release(ev({ clientX: FAR }));
    await settle();
    expect(s.deps.dropHandles).toHaveBeenCalledTimes(1);
    expect(s.deps.focusDocument).toHaveBeenCalledTimes(1);
    expect(s.deps.announce).toHaveBeenLastCalledWith(bandMovedMessage("row"));
  });

  it("is superseded by a new drag that starts while it settles: stale, not torn down", async () => {
    const s = setup();
    tables.dropTargetIndex.mockReturnValue(2);
    let finish!: (ok: boolean) => void;
    tables.moveBandTo.mockReturnValue(new Promise<boolean>((resolve) => (finish = resolve)));
    liveDrag(s);
    s.drag.release(ev({ clientX: FAR }));
    // A second gesture arms before the first move resolves.
    s.drag.arm(ev({ pointerId: 3 }), handle(2));
    finish(true);
    await settle();
    expect(s.deps.markStale).toHaveBeenCalledTimes(1);
    expect(
      s.deps.dropHandles,
      "the new drag's band is not this call's to drop",
    ).not.toHaveBeenCalled();
    expect(s.deps.announce).not.toHaveBeenCalledWith(bandMovedMessage("row"));
  });

  it("says nothing after the surface is gone", async () => {
    const s = setup();
    tables.dropTargetIndex.mockReturnValue(2);
    let finish!: (ok: boolean) => void;
    tables.moveBandTo.mockReturnValue(new Promise<boolean>((resolve) => (finish = resolve)));
    liveDrag(s);
    s.drag.release(ev({ clientX: FAR }));
    s.life.alive = false;
    finish(true);
    await settle();
    expect(s.deps.dropHandles).not.toHaveBeenCalled();
    expect(s.deps.focusDocument).not.toHaveBeenCalled();
    expect(s.deps.announce).not.toHaveBeenCalledWith(bandMovedMessage("row"));
  });

  it("reports a failed chunk load, announces the failure, and leaves the band truthful", async () => {
    const s = setup();
    vi.spyOn(console, "error").mockImplementation(() => {});
    const sink = vi.fn();
    const release = onEditorError(sink);
    try {
      tables.dropTargetIndex.mockReturnValue(2);
      tables.moveBandTo.mockRejectedValue(new Error("chunk"));
      liveDrag(s);
      s.drag.release(ev({ clientX: FAR }));
      await settle();
      expect(sink).toHaveBeenCalledWith("table move failed.", expect.any(Error));
      expect(s.deps.announce).toHaveBeenLastCalledWith(ACTION_FAILED_MESSAGE);
      // No transaction applied, so unlike a supersession the band is not stale.
      expect(s.deps.markStale).not.toHaveBeenCalled();
    } finally {
      release();
    }
  });
});

describe("the keyboard move", () => {
  it("announces the edge instead of moving, so a refused key is not silent", async () => {
    const s = setup();
    tables.bandCount.mockReturnValue(3);
    await s.drag.moveByKeyboard(handle(1), -1);
    expect(tables.moveBandTo).not.toHaveBeenCalled();
    expect(s.deps.announce).toHaveBeenCalledWith(bandEdgeMessage("row", "start"));
    await s.drag.moveByKeyboard(handle(3), 1);
    expect(s.deps.announce).toHaveBeenLastCalledWith(bandEdgeMessage("row", "end"));
  });

  it("hands the band back instead of dropping it, so the key can be pressed again", async () => {
    const s = setup();
    tables.bandCount.mockReturnValue(3);
    tables.moveBandTo.mockResolvedValue(true);
    await s.drag.moveByKeyboard(handle(1), 1);
    expect(s.deps.resumeBand).toHaveBeenCalledWith(editor, "row");
    expect(s.deps.dropHandles).not.toHaveBeenCalled();
    expect(s.deps.announce).toHaveBeenLastCalledWith(bandMovedMessage("row"));
  });
});
