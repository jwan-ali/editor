// The action bubble of a table handle: where it is, what holds the focus, and how it closes. Shared by
// the row and column handles and the cell handle, which own their target and their buttons.
// See docs/details/editor-tables.md §The shared bubble.

import type { Editor } from "@tiptap/core";
import { composedElementFromEvent, isDetached, setAriaControls } from "../dom";
import { pressIsForEditor } from "../editor-dom";
import { deferDocumentRefocus } from "../panel-focus";
import { rectMidX, TABLE_BUBBLE_OFFSET_PX } from "../placement";
import { BUBBLE_ROVE_SELECTOR, bubbleFocusLatchPair, focusEdge, handleEscape } from "../roving";
import { tableBubbleFlipsBelow } from "../table-handles";
import { createBubbleSize } from "./bubble-size.svelte";
import { createRafCoalescer } from "./raf-coalesce";

export type TableBubble = ReturnType<typeof createTableBubble>;

export function createTableBubble(opts: {
  /** The bubble's DOM id, which its trigger points at. */
  id: string;
  getEditor: () => Editor | null;
  /** The buttons, which decide its size. */
  contentKey?: () => unknown;
}) {
  /** The trigger's place, and with it whether the bubble is open. */
  let rect = $state.raw<DOMRect | null>(null);
  let el = $state<HTMLDivElement | null>(null);
  let triggerEl: HTMLElement | null = null;
  let releaseTrigger: () => void = () => {};
  let focused = false;

  const size = createBubbleSize({
    getEl: () => el,
    isOpen: () => rect !== null,
    contentKey: () => opts.contentKey?.(),
  });
  /** The first button exists a frame after the bubble is opened. */
  const focusFrame = createRafCoalescer();
  const latch = bubbleFocusLatchPair(
    () => el,
    (v) => (focused = v),
  );

  /** `top` is the bubble's lower edge above the trigger, and its upper edge below it. */
  const placement = $derived.by(() => {
    if (!rect) return null;
    // Without a height yet, by a typical one.
    const below = tableBubbleFlipsBelow(rect, size.height || undefined);
    return {
      below,
      top: below ? rect.bottom + TABLE_BUBBLE_OFFSET_PX : rect.top - TABLE_BUBBLE_OFFSET_PX,
      left: size.centre(rectMidX(rect)),
      unmeasured: !size.measured,
    };
  });

  function setTrigger(next: HTMLElement | null) {
    releaseTrigger();
    triggerEl = next;
    releaseTrigger = setAriaControls(next, opts.id);
  }

  return {
    id: opts.id,
    /** `null` while closed. */
    get placement() {
      return placement;
    },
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
    /** `focusFirst` for one opened from the keyboard. */
    open(trigger: HTMLElement, focusFirst: boolean) {
      rect = trigger.getBoundingClientRect();
      setTrigger(trigger);
      if (focusFirst) {
        focusFrame.reschedule(() => focusEdge(el, BUBBLE_ROVE_SELECTOR, "first"));
      }
    },
    /** After a layout shift that no scroll or resize reported. */
    reanchor() {
      if (!rect || !triggerEl || isDetached(triggerEl)) return;
      rect = triggerEl.getBoundingClientRect();
    },
    /** Hands the focus back only if the bubble had it. The flag is cleared here, because a focused
     * button that is removed reports no `focusout`. */
    close() {
      focusFrame.cancel();
      const refocus = focused;
      focused = false;
      rect = null;
      setTrigger(null);
      if (refocus) {
        deferDocumentRefocus({
          getEditor: opts.getEditor,
          // A press on another trigger may have opened it again by then.
          getOccupied: () => (rect ? "tbl" : null),
        });
      }
    },
    /** Escape while the focus is elsewhere in the editor: inside the bubble it is `BubbleShell`'s.
     * `closeSurface` clears the caller's target too. */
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
      size.destroy();
      setTrigger(null);
    },
  };
}
