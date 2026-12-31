// Moving a row or a column: by a drag of its handle, or with Alt and an arrow key. It owns the
// gesture only; what touches the handles or the focus goes through the callbacks. See
// docs/details/editor-tables-moving.md §The gesture's transport.

import type { Editor } from "@tiptap/core";
import { DRAG_THRESHOLD_PX } from "../placement";
import { moveBandTo } from "../table-commands";
import {
  bandCount,
  dropTargetIndex,
  targetBandRect,
  type BandRect,
  type HandlePosition,
  type HandleSide,
} from "../table-handles";
import { fireAndForget, reportDegradation } from "./defer";
import type { EditorMessages } from "../messages";

type BandRef = { side: HandleSide; index: number };

export function createBandDrag(deps: {
  getEditor: () => Editor | null;
  /** The table the handle set belongs to; a drag with none is ended. */
  getTableEl: () => HTMLTableElement | null;
  /** Close the band bubble if one is open. A live drag must not leave its pill
   * painted over the band being dropped on. */
  closeBubble: () => void;
  setPreview: (band: BandRect | null) => void;
  announce: (message: string) => void;
  /** Liveness of the surface, for the two async continuations (the commit and the
   * move's exit): after unmount they must not announce or reclaim focus. */
  alive: { guard: () => boolean };
  messages: Readonly<EditorMessages>;
  /**
   * How a move ends: a drag drops the handles and puts the caret back, the keyboard gets its handle
   * again (`resumeBand`).
   */
  dropHandles: () => void;
  focusDocument: () => void;
  resumeBand: (ed: Editor, side: HandleSide) => Promise<void>;
  /** The mounted band describes the pre-move document: release it at next blur. */
  markStale: () => void;
}) {
  const { messages } = deps;
  // An armed or live drag. `$state.raw` because the template reads it through
  // `isCarried`, and it is replaced wholesale on press and never mutated.
  let drag: {
    side: HandleSide;
    index: number;
    startX: number;
    startY: number;
    /** WHICH pointer owns the gesture: without it a second finger's `pointermove`
     * steers the drop band and its `pointerup` commits it. */
    pointerId: number;
  } | null = $state.raw(null);
  // Where a release would drop it. Over a gap the previous one stays.
  let dragTarget: number | null = null;
  // Whether the press crossed the threshold — the gesture's one reactive edge,
  // painting the drop band and the carried handle. There is no second flag.
  let dragging = $state(false);
  // The click that a finished drag ends with. The next press clears it.
  let suppressedClick: BandRef | null = null;

  function end() {
    drag = null;
    dragTarget = null;
    dragging = false;
  }

  function abort() {
    if (drag && dragging) suppressedClick = { side: drag.side, index: drag.index };
    end();
  }

  /** Arm a drag on press. A plain click still reaches the handle's click handler,
   * which is why this records rather than prevents anything. */
  function arm(e: PointerEvent, handle: HandlePosition) {
    // Primary button only: a middle/right press is not a drag, and the press that
    // dismisses an open bubble is handled elsewhere.
    if (e.button !== 0) return;
    // A second finger does not take the drag over. The same pointer may start again, which is how a
    // lost release recovers.
    if (drag && drag.pointerId !== e.pointerId) return;
    suppressedClick = null;
    drag = {
      side: handle.side,
      index: handle.index,
      startX: e.clientX,
      startY: e.clientY,
      pointerId: e.pointerId,
    };
    // Capture keeps the moves coming once the pointer has left the handle.
    try {
      (e.currentTarget as HTMLElement | null)?.setPointerCapture?.(e.pointerId);
    } catch {
      // Harmless: a pointer that is gone cannot be captured, and the listeners on the window still
      // work.
    }
  }

  /** A move: past the threshold it is a drag, and shows where it would drop. */
  function move(e: PointerEvent) {
    const state = drag;
    if (!state) return;
    // Not this gesture's pointer: another finger's move must not steer the band
    // this one is holding.
    if (e.pointerId !== state.pointerId) return;
    const tableEl = deps.getTableEl();
    if (!tableEl) {
      end();
      return;
    }
    if (!dragging) {
      if (Math.hypot(e.clientX - state.startX, e.clientY - state.startY) < DRAG_THRESHOLD_PX)
        return;
      // A DRAG, not a click. The band bubble closes first: an open band FREEZES the
      // surface's pointer path, and its pill would sit over the band being dropped on.
      deps.closeBubble();
      dragging = true;
    }
    // One rect for the drag's target AND its preview band (see `dropTargetIndex`).
    const tableRect = tableEl.getBoundingClientRect();
    const target = dropTargetIndex(state.side, tableEl, e.clientX, e.clientY, tableRect);
    if (target === null) return;
    // Once per row or column crossed: a screen reader cannot see the band.
    if (target !== dragTarget) {
      dragTarget = target;
      deps.announce(messages.bandDropTarget(state.side, target));
    }
    deps.setPreview(targetBandRect({ side: state.side, index: target }, tableEl, tableRect));
  }

  /** Release: a live drag COMMITS its target, an unarmed press leaves the click to
   * the handle. Only the pointer that ARMED the drag can release it. */
  function release(e: PointerEvent) {
    const state = drag;
    if (!state) return;
    if (e.pointerId !== state.pointerId) return;
    const tableEl = deps.getTableEl();
    const target = dragTarget;
    const dropped = dragging;
    end();
    if (!dropped) return;
    suppressedClick = { side: state.side, index: state.index };
    const ed = deps.getEditor();
    if (!ed || !tableEl || target === null) {
      deps.dropHandles();
      deps.focusDocument();
      // A gap release is a cancel — nothing was attempted; a gone editor or table
      // is the failure this announces.
      if (!ed || !tableEl) deps.announce(messages.actionFailed);
      return;
    }
    fireAndForget(commitDrop(ed, state, target, tableEl));
  }

  /** The browser took the pointer (a scroll gesture, a lost capture). Returns whether
   * it was THIS gesture's, so the caller can release its own claims. */
  function cancel(e: PointerEvent): boolean {
    // THIS gesture's pointer only. The listener is on the WINDOW, so it sees every
    // cancelled pointer on the page, and nothing armed means the cancel is not ours.
    if (!drag || e.pointerId !== drag.pointerId) return false;
    end();
    return true;
  }

  /**
   * Do the move. Async, because its commands load with the first one. `keepBand` is for the
   * keyboard.
   */
  async function commitDrop(
    ed: Editor,
    state: BandRef,
    target: number,
    tableEl: HTMLTableElement,
    keepBand = false,
  ) {
    let ok: boolean;
    try {
      ok = await moveBandTo(ed, state.side, state.index, target, tableEl);
    } catch (error) {
      // The ONE rejection `moveBandTo` produces: its chunk failing to load (offline,
      // a stale deploy). Geometry refusals arrive as `false` instead.
      reportDegradation("table move failed.", error);
      // Nothing has moved, so the handles are still right.
      if (!deps.alive.guard() || drag) return;
      await releaseAfterMove(ed, state.side, keepBand);
      deps.announce(messages.actionFailed);
      return;
    }
    // A new drag owns the handles now, but they still describe the table before this move.
    if (!deps.alive.guard()) return;
    if (drag) {
      deps.markStale();
      return;
    }
    await releaseAfterMove(ed, state.side, keepBand);
    // Both outcomes are announced: neither can be seen by a screen reader.
    if (!ok) {
      reportDegradation(`table band move was declined (${state.side} ${state.index} → ${target}).`);
    }
    deps.announce(ok ? messages.bandMoved(state.side) : messages.actionFailed);
  }

  /**
   * The handles name the old places. A drag drops them; the keyboard gets them rebuilt, or its
   * focus would fall to the page.
   */
  async function releaseAfterMove(ed: Editor, side: HandleSide, keepBand: boolean) {
    if (keepBand) {
      await deps.resumeBand(ed, side);
      return;
    }
    deps.dropHandles();
    deps.focusDocument();
  }

  /** The drag's keyboard equivalent: Alt+Arrow moves the band one step through the
   * same `moveBandTo` and announces the drag's own sentences. */
  async function moveByKeyboard(handle: HandlePosition, delta: number) {
    const ed = deps.getEditor();
    const tableEl = deps.getTableEl();
    if (!ed || !tableEl) return;
    const target = handle.index + delta;
    // The edge is a no-op — see `bandCount` — but not a silent one: the band
    // preview is a painted div and there is no other feedback.
    if (target < 1 || target > bandCount(tableEl, handle.side)) {
      deps.announce(messages.bandEdge(handle.side, target < 1 ? "start" : "end"));
      return;
    }
    // The drag's commit, not a copy: `keepBand` is the ONE difference — the band
    // comes back and takes focus, so this key can be pressed again.
    await commitDrop(ed, { side: handle.side, index: handle.index }, target, tableEl, true);
  }

  return {
    /** A drag is armed or live. */
    get active() {
      return drag !== null;
    },
    /** The press crossed the threshold; the drop band paints from this. */
    get dragging() {
      return dragging;
    },
    /** Whether this handle is carried in a live drag. `dragging` FIRST: it is the
     * flag that flips at the moment the visual appears. */
    isCarried(handle: BandRef): boolean {
      return dragging && drag?.side === handle.side && drag?.index === handle.index;
    },
    /** Whether a click on `handle` is the release of a drag that just ended. Consumes
     * the suppression, so only the one click is swallowed. */
    swallowsClick(handle: BandRef): boolean {
      const hit =
        suppressedClick !== null &&
        suppressedClick.side === handle.side &&
        suppressedClick.index === handle.index;
      if (hit) suppressedClick = null;
      return hit;
    },
    arm,
    move,
    release,
    cancel,
    abort,
    end,
    moveByKeyboard,
  };
}
