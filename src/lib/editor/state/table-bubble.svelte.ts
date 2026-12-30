// The placement and focus lifecycle of a table surface's action bubble, shared by
// `TableHandles` (the row/column band) and `TableCellHandle` (merge/split).
//
// What it owns is the part both surfaces wrote out identically: the trigger's
// rect, the measured size and flip, the `aria-controls` wiring, the focus latch,
// the document-level Escape and the close-time refocus. `TableBubble.svelte` is
// its view. What stays in each component is whatever names its own target — the band's handle and table, the cell handle's cell range — and
// the buttons it renders. See docs/details/editor-tables.md §The shared bubble.

import type { Editor } from "@tiptap/core";
import {
  composedElementFromEvent,
  isDetached,
  observeSize,
  pressIsForEditor,
  setAriaControls,
} from "../menu-dom";
import { refocusIfSlotFree } from "../panel-focus";
import { BUBBLE_ROVE_SELECTOR, bubbleFocusLatchPair, focusEdge, handleEscape } from "../roving";
import { clampCenter, rectMidX, TABLE_BUBBLE_OFFSET_PX } from "../placement";
import { tableBubbleFlipsBelow } from "../table-handles";
import { layoutSize } from "./follow-size";
import { createRafCoalescer } from "./raf-coalesce";
import { track } from "./track";
import { createViewportWatch } from "./viewport-watch.svelte";

export type TableBubble = ReturnType<typeof createTableBubble>;

export function createTableBubble(opts: {
  /** The bubble's DOM id, from the component's `$props.id()`. */
  id: string;
  getEditor: () => Editor | null;
  /**
   * A value the bubble's measured size depends on, read inside the measure effect
   * so a change re-measures. The caller's button SET is the case: a host swapping
   * `menus` changes the pill's width and height without moving the anchor, which
   * no other dependency here can see.
   */
  contentKey?: () => unknown;
}) {
  const viewport = createViewportWatch();

  // `$state.raw`: replaced wholesale, never mutated field-wise.
  let rect = $state.raw<DOMRect | null>(null);
  let width = $state(0);
  // `null` until the first measurement settles; the placement falls back to the
  // constant flip for those frames.
  let measuredBelow = $state<boolean | null>(null);
  // A `bind:element` target, so it must be `$state`: on a plain `let` the binding's
  // write invalidates nothing and the measure effect would run once.
  let el = $state<HTMLDivElement | null>(null);

  let triggerEl: HTMLElement | null = null;
  let releaseTrigger: () => void = () => {};
  // Whether focus is parked inside the bubble, so `close` hands it back. Plain:
  // nothing renders from it.
  let focused = false;

  // The pending keyboard focus move for a freshly opened bubble. The first row
  // renders on the state flush, so the move is a next-frame read; `reschedule`
  // (latest wins) so a second open in the same frame moves focus to the new one.
  const focusFrame = createRafCoalescer();

  const latch = bubbleFocusLatchPair(
    () => el,
    (v) => (focused = v),
  );

  /**
   * Everything the template needs to place the bubble, or `null` while closed.
   *
   * `below` and `top` are ONE decision: `.ed-bubble` is `translate(-50%, -100%)`
   * (`top` names its BOTTOM edge) and `.ed-bubble.is-below` is
   * `translate(-50%, 0)` (`top` names its TOP edge), so above takes `rect.top`
   * and below takes `rect.bottom`. The constant flip is evaluated only until a
   * measurement exists.
   */
  const placement = $derived.by(() => {
    if (!rect) return null;
    const below = measuredBelow ?? tableBubbleFlipsBelow(rect);
    return {
      below,
      top: below ? rect.bottom + TABLE_BUBBLE_OFFSET_PX : rect.top - TABLE_BUBBLE_OFFSET_PX,
      // Unmeasured falls back to the raw centre, this surface's first-frame choice.
      left: width > 0 ? clampCenter(rectMidX(rect), width, viewport.width) : rectMidX(rect),
      unmeasured: measuredBelow === null,
    };
  });

  function measure(node: HTMLDivElement, anchor: DOMRect) {
    const box = layoutSize(node);
    width = box.width;
    // Zero height (jsdom, no layout): settle on the constant flip so the bubble
    // still renders instead of staying hidden.
    measuredBelow = tableBubbleFlipsBelow(anchor, box.height > 0 ? box.height : undefined);
  }

  $effect(() => {
    const node = el;
    const anchor = rect;
    if (!anchor || !node) {
      measuredBelow = null;
      return;
    }
    track(opts.contentKey?.());
    measure(node, anchor);
    // The observer as well as the dependency: a label or icon swap resizes the
    // pill without changing its ids. `rect` is read at CALL time, because the
    // observer outlives the frame that armed it and the anchor can move.
    return observeSize(node, () => {
      if (rect) measure(node, rect);
    });
  });

  function setTrigger(next: HTMLElement | null) {
    // Release the PREVIOUS token first: releasing only the latest strands the
    // earlier one on an id no longer in the DOM.
    releaseTrigger();
    triggerEl = next;
    releaseTrigger = setAriaControls(next, opts.id);
  }

  return {
    id: opts.id,
    get placement() {
      return placement;
    },
    /** Non-null exactly while the bubble is open. */
    get rect() {
      return rect;
    },
    get isOpen() {
      return rect !== null;
    },
    get el() {
      return el;
    },
    set el(node: HTMLDivElement | null) {
      el = node;
    },
    onFocusIn: latch.onFocusIn,
    onFocusOut: latch.onFocusOut,
    /** Anchor to `trigger`. `focusFirst` is a keyboard activation (`detail === 0`). */
    open(trigger: HTMLElement, focusFirst: boolean) {
      rect = trigger.getBoundingClientRect();
      setTrigger(trigger);
      if (focusFirst) {
        focusFrame.reschedule(() => focusEdge(el, BUBBLE_ROVE_SELECTOR, "first"));
      }
    },
    /** Re-read the trigger's rect after a layout shift no scroll/resize reported. */
    reanchor() {
      if (!rect || !triggerEl || isDetached(triggerEl)) return;
      rect = triggerEl.getBoundingClientRect();
    },
    /**
     * Close, and hand focus back only if the bubble held it. Read, then release:
     * the subtree unmounts and a removed focused node fires no `focusout`, so this
     * is the only release on this path — left set, every later close would take the
     * refocus branch, including one whose focus was never in the bubble.
     */
    close() {
      focusFrame.cancel();
      const refocus = focused;
      focused = false;
      rect = null;
      width = 0;
      measuredBelow = null;
      setTrigger(null);
      if (refocus) {
        refocusIfSlotFree({
          getEditor: opts.getEditor,
          // A re-open between here and the microtask (a click on another
          // trigger) keeps its own focus.
          getOccupied: () => (rect ? "tbl" : null),
        });
      }
    },
    /**
     * The document-level Escape: closes the open bubble while focus is elsewhere in
     * the editor. A press inside the bubble is `BubbleShell`'s, and one the editor
     * does not own is the host's. `closeSurface` is the caller's close, which clears
     * its own target first.
     */
    onDocKeyDown(
      e: KeyboardEvent,
      container: HTMLElement | null | undefined,
      closeSurface: () => void,
    ) {
      if (!rect) return;
      const target = composedElementFromEvent(e);
      if (el?.contains(target) || !pressIsForEditor(target, container)) return;
      handleEscape(e, closeSurface, null);
    },
    destroy() {
      focusFrame.destroy();
      viewport.destroy();
      setTrigger(null);
    },
  };
}
