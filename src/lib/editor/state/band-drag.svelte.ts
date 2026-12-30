// The row/column band's reorder gesture: arm on press, cross a threshold, paint the
// drop band, commit on release — plus the keyboard equivalent (Alt+Arrow).
//
// It owns the GESTURE and none of the handle set. It touches the surface it lives
// in only through the callbacks below: it closes the band bubble, paints the
// preview, announces, and ends a move through the handle set's own exits
// (`dropHandles`, `resumeBand`, `focusDocument`), which stay with the component
// that owns the focus latch they have to respect. See
// docs/details/editor-tables.md §The gesture's transport.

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
import { DEFAULT_MESSAGES, type EditorMessages } from "../messages";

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
  messages?: Readonly<EditorMessages>;
  /** The handle set's own exits. A completed move renames the buttons, so the
   * pointer path drops the set and reclaims the caret while the keyboard path
   * hands the band back (`resumeBand`) so the key can be pressed again. */
  dropHandles: () => void;
  focusDocument: () => void;
  resumeBand: (ed: Editor, side: HandleSide) => Promise<void>;
  /** The mounted band describes the pre-move document: release it at next blur. */
  markStale: () => void;
}) {
  const messages = deps.messages ?? DEFAULT_MESSAGES;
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
  // The band under the pointer, the destination `moveBandTo` gets on release.
  // `null` from `dropTargetIndex` means "no cell under the pointer" (a column
  // gap), which keeps the previous target.
  let dragTarget: number | null = null;
  // Whether the press crossed the threshold — the gesture's one reactive edge,
  // painting the drop band and the carried handle. There is no second flag.
  let dragging = $state(false);
  // The click that follows a finished drag is its RELEASE, not an open. Cleared
  // by the next press, so a drag released off the button (which fires no click
  // there) cannot swallow a later click.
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
    // ONE pointer owns the gesture. A press from a DIFFERENT pointer while one is
    // armed is a second finger, and re-arming on it would re-point the drag at
    // that finger's handle while the first still paints the carried state. The
    // SAME pointer re-arming is allowed: it is how a press whose release was lost
    // recovers, rather than wedging the surface.
    if (drag && drag.pointerId !== e.pointerId) return;
    suppressedClick = null;
    drag = {
      side: handle.side,
      index: handle.index,
      startX: e.clientX,
      startY: e.clientY,
      pointerId: e.pointerId,
    };
    // The pointer leaves the 24px hit box on the first move of a drag, so capture
    // keeps every move and the release addressed to this button; the browser
    // releases it on up/cancel.
    try {
      (e.currentTarget as HTMLElement | null)?.setPointerCapture?.(e.pointerId);
    } catch {
      // Named benign cause: an inactive `pointerId` (a synthetic event, or a
      // button detached by a drop that re-rendered the band) cannot be
      // captured. The gesture still runs on the window-level transport.
    }
  }

  /** One pointer move while a drag is armed or live: cross the threshold, then paint
   * the band under the pointer through `setPreview` (one overlay owner, so the hover
   * and drop bands cannot both be painted). */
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
    // ANNOUNCED on every change of destination, not on every move: the drop preview
    // that says where the band will land is a painted div, so without this the
    // reorder was performable only by seeing it. Debounced by the compare rather
    // than a timer, so the region speaks once per band crossed.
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
   * Commit a move. Async because `moveBandTo` loads `@tiptap/pm/tables` on demand,
   * which is one `import()` on the first move and a settled promise after that.
   * `keepBand` is the KEYBOARD path's exit.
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
      // NOT marked stale, unlike the supersession below: no transaction was applied,
      // so the mounted band still describes the document truthfully. A `moveBandTo`
      // that can fail halfway would make this arm wrong — say so before adding one.
      if (!deps.alive.guard() || drag) return;
      await releaseAfterMove(ed, state.side, keepBand);
      deps.announce(messages.actionFailed);
      return;
    }
    // A new drag may have started while that promise settled: its band is not this
    // call's to tear down, but the mounted band still describes the pre-move
    // document, so it is marked stale for the blur path.
    if (!deps.alive.guard()) return;
    if (drag) {
      deps.markStale();
      return;
    }
    await releaseAfterMove(ed, state.side, keepBand);
    // BOTH outcomes are announced: "the row stopped being where it was" is not an
    // outcome a screen-reader user can perceive. A DECLINE is the documented
    // `false`, and the catch above is the only reported half, so this is the one
    // diagnostic for a refused move.
    if (!ok) {
      reportDegradation(`table band move was declined (${state.side} ${state.index} → ${target}).`);
    }
    deps.announce(ok ? messages.bandMoved(state.side) : messages.actionFailed);
  }

  /** The move's exit. The moved DOM invalidates the mounted band (its buttons name
   * the old indices), so the POINTER path drops it and reclaims the caret, while
   * the KEYBOARD path must keep it — unmounting the pressed button sends focus to
   * `<body>`, which made `Alt+Arrow` move a band exactly once. */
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
