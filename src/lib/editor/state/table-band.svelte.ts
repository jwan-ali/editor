// The row and column handles of a table: which show, the open bubble, the preview, and the rules
// between pointer, focus and keyboard. `TableHandles.svelte` renders it. See
// docs/details/editor-tables.md.

import { tick, untrack } from "svelte";
import {
  asElement,
  composedElementFromEvent,
  isContainingShadowHost,
  observeSize,
} from "../menu-dom";
import { createBandDrag } from "./band-drag.svelte";
import { createTableSurface, type TableSurfaceOptions } from "./table-surface.svelte";
import { runSettled } from "../actions";
import { arrowAxis, handleEscape } from "../roving";
import { sameRectWithin } from "../placement";
import { fireAndForget, reportDegradation } from "./defer";
import { createRafCoalescer } from "./raf-coalesce";
import { bandCommandOf, headerAxisFor } from "../table-commands";
import {
  caretCellInfo,
  caretTableEl,
  computeHandles,
  handleFor,
  headerPressedState as headerState,
  pointerToCell,
  sameBandRect,
  targetBandRect,
  type BandRect,
  type HandlePosition,
  type HandleSide,
} from "../table-handles";
import { createTableHandleActions } from "../table-handle-actions";
import type { Editor } from "@tiptap/core";

export function handleKey(handle: Pick<HandlePosition, "side" | "index">): string {
  return `${handle.side}-${handle.index}`;
}

export function createTableBand(options: TableSurfaceOptions) {
  // `contentKey` re-measures the bubble when a host swaps `menus` and the button SET changes.
  const surface = createTableSurface(options, () => bubbleButtons);
  const { messages } = options;
  const { activeEditor, focusDocument, getContainerEl, announce, bubble } = surface;
  const menus = $derived(surface.menus);

  // The handles that show. Empty hides the overlay.
  let handles = $state.raw<HandlePosition[]>([]);
  let openHandle = $state.raw<HandlePosition | null>(null);
  // The key of the handle that has the focus. While one has it, nothing may unmount it. Kept from
  // focus events, because `document.activeElement` is only the HOST inside a shadow root.
  let focusedHandleKey: string | null = null;
  const handleFocused = () => focusedHandleKey !== null;
  // A replacement was refused while a handle had the focus, so the band shows a row that is no
  // longer current. `onHandleFocusOut` drops it.
  let handlesStale = false;
  /** A rebuild is removing the focused handle. */
  let resuming = false;
  /** Reached by `Alt+Shift+T`, so Escape leads back to the text. */
  let returnOnEscape = false;

  /**
   * False once this surface is gone: a late continuation must not pull the caret into another
   * editor.
   */
  const { alive } = surface;

  /** Whether two handle sets render identically — the compare the hot writer
   * needs before replacing a `$state.raw` array (`computeHandles` allocates). */
  function sameHandleSet(a: HandlePosition[], b: HandlePosition[]): boolean {
    if (a === b) return true;
    if (a.length !== b.length) return false;
    return a.every((handle, i) => {
      const other = b[i]!;
      return (
        handle.side === other.side &&
        handle.index === other.index &&
        handle.x === other.x &&
        handle.y === other.y
      );
    });
  }

  /** The table's rect when the band was computed — the "did it move?" cache. */
  let handlesTableRect: DOMRect | null = null;
  // Whether the pointer keeps the band, which it does over a CELL, not merely over a table.
  let bandLiveForPointer = false;
  // Written by `setPreview` alone.
  let preview = $state.raw<BandRect | null>(null);
  /** The rendered handles, where `resumeBand` finds the one to focus. */
  let overlayEl: HTMLDivElement | null = $state(null);
  // The table the handles belong to: the pointer's, else the caret's.
  let handlesTableEl = $state.raw<HTMLTableElement | null>(null);
  // The table the POINTER is over — the band's owner while set, so the caret
  // path yields. `$state.raw` like `handlesTableEl`.
  let hoveredTableEl = $state.raw<HTMLTableElement | null>(null);
  // The table the open bubble acts on, from the moment of the click.
  let openTableEl = $state.raw<HTMLTableElement | null>(null);

  // `menus` through a getter: it is a live host prop.
  const { handlesEnabled, resolveBubbleButtons } = createTableHandleActions(() => menus);

  // Derived HERE, where `openHandle` lives: in another module, through a getter, it would go stale.
  // See docs/details/editor-tables.md.
  const bubbleButtons = $derived(resolveBubbleButtons(menus, openHandle));

  // The reorder gesture. What touches the handles or the focus stays here, behind these callbacks.
  const bandDrag = createBandDrag({
    messages,
    getEditor: activeEditor,
    getTableEl: () => handlesTableEl,
    closeBubble: () => {
      if (openHandle) closeBubble();
    },
    setPreview,
    announce,
    alive,
    dropHandles,
    focusDocument,
    resumeBand,
    markStale: () => {
      handlesStale = true;
    },
  });
  /** The band group's instruction node. */
  const bandHintId = `${bubble.id}-hint`;

  /** Unconditional teardown: valid only with the bubble CLOSED (it lives inside
   * `{#if handles.length > 0}`), so callers pair it with `closeBubble()`. */
  function dropHandles() {
    if (openHandle) closeBubble();
    // Guarded: a fresh `[]` is a fresh identity on `$state.raw` (hot pointer path).
    if (handles.length > 0) handles = [];
    setPreview(null);
    handlesTableEl = null;
    handlesTableRect = null;
    handlesStale = false;
    // The latch goes with the buttons it describes: `focusout` does not fire
    // for a removed element, so this is the only honest release on this path.
    focusedHandleKey = null;
  }

  /** The one writer of `preview`. No band CLEARS it. */
  function setPreview(band: BandRect | null) {
    if (sameBandRect(preview, band)) return;
    preview = band;
  }

  /** Transient clear — the hover/selection paths. The buttons are ordinary tab
   * stops, so unmounting the focused one drops focus to `<body>`. */
  function clearHandles() {
    if (handleFocused()) return;
    dropHandles();
  }

  /** Give up the pointer's hold on the band, then drop the handles unless one has the focus. */
  function releasePointerClaim() {
    hoveredTableEl = null;
    bandLiveForPointer = false;
    clearHandles();
  }

  function syncHandlesFromCaret(ed: Editor) {
    try {
      // The pointer owns the band while it is over a table; a caret move yields.
      if (hoveredTableEl) return;
      const info = caretCellInfo(ed);
      if (!info) {
        clearHandles();
        return;
      }
      // `info.cell` is index-matched; one table-rect read feeds both consumers.
      const tableRect = info.tableEl.getBoundingClientRect();
      showBand(
        info.tableEl,
        { row: info.row, col: info.col, rect: info.cell.getBoundingClientRect() },
        tableRect,
      );
    } catch {
      // Harmless: a transaction can move the caret out of the table between these reads. The next
      // `selectionUpdate` rebuilds the band.
      clearHandles();
    }
  }

  $effect(() => {
    // A `menus` swap that empties the band must not leave it open with nothing to show, which would
    // freeze the pointer path. The handles stay when only the bubble lost its buttons.
    if (!handlesEnabled()) {
      untrack(clearHandles);
      return;
    }
    if (openHandle && !bubbleButtons) untrack(closeBubble);
  });

  /**
   * An effect of its own, so that opening and closing the bubble does not renew the subscription.
   */
  $effect(() => {
    if (!handlesEnabled()) return;
    return surface.listen({
      selectionUpdate: () => {
        if (openHandle) closeBubble();
        const ed = activeEditor();
        if (ed) syncHandlesFromCaret(ed);
      },
    });
  });

  /** The handles and the band's bubble. Not the cell handle, which belongs to another surface. */
  const OVERLAY_CHROME_SELECTOR = ".tbl-handle:not(.tbl-handle--cell), .tbl-bubble, .ed-tip";

  /**
   * The one writer of `handles`. Returns false when it REFUSES: a replacement without the focused
   * handle would unmount it, and a removed element reports no `blur`. See
   * docs/details/editor-tables.md.
   */
  function replaceHandles(next: HandlePosition[], tableChanged: boolean): boolean {
    if (handleFocused()) {
      if (tableChanged || !next.some((h) => handleKey(h) === focusedHandleKey)) {
        handlesStale = true;
        return false;
      }
    }
    if (!sameHandleSet(handles, next)) handles = next;
    // The band is current again, so the next blur must not drop it.
    handlesStale = false;
    return true;
  }

  /** The band moves to `cell` of `tableEl`: the handles, the cached table and the row preview.
   * `tableRect` is the caller's one read per event. Frozen while a handle holds focus. */
  function showBand(
    tableEl: HTMLTableElement,
    cell: Parameters<typeof computeHandles>[1],
    tableRect: DOMRect,
  ) {
    // The existing set carries over unless the table changed: a fresh `[]` re-renders both
    // buttons for geometry that did not move, while another table's equal indices are not equal.
    const freshTable = handlesTableEl !== tableEl;
    const next = computeHandles(freshTable ? [] : handles, cell, tableRect);
    // The cache follows an ACCEPTED replacement only: a refused one keeps the frozen band.
    if (!replaceHandles(next, freshTable)) return;
    handlesTableEl = tableEl;
    handlesTableRect = tableRect;
    // Asked BY SIDE: this paints the ROW band.
    const rowBand = handleFor(handles, "row");
    setPreview(rowBand ? targetBandRect(rowBand, tableEl, tableRect) : null);
  }

  function isOverlayChrome(target: Element | null | undefined): boolean {
    return Boolean(target?.closest?.(OVERLAY_CHROME_SELECTOR));
  }

  /** The event form: cheap `e.target` first, composed read on a miss (a window
   * listener sees a retargeted target inside a shadow root). */
  function overOverlayChrome(e: Event): boolean {
    // Not `instanceof`, which fails for an element of another document.
    const raw = asElement(e.target);
    if (raw?.closest(OVERLAY_CHROME_SELECTOR)) return true;
    return isOverlayChrome(composedElementFromEvent(e));
  }

  /**
   * Rebuild the band where the moved row or column landed, and focus its handle. The focus latch
   * goes first, because a new index is a new key, and the button exists after `tick()`.
   */
  async function resumeBand(ed: Editor, side: HandleSide) {
    focusedHandleKey = null;
    handlesStale = false;
    releasePointerClaim();
    syncHandlesFromCaret(ed);
    const handle = handleFor(handles, side);
    if (!handle) {
      dropHandles();
      focusDocument();
      return;
    }
    // Chrome fires `focusout` on a button it REMOVES; honoured, that drops the new set.
    resuming = true;
    await tick();
    resuming = false;
    if (!alive.guard()) return;
    const button = overlayEl?.querySelector<HTMLButtonElement>(
      `[data-handle="${handleKey(handle)}"]`,
    );
    // Reported: the user is left without a handle, and it means `handleKey` and the markup
    // disagree.
    if (!button) {
      reportDegradation("table handle was not found to refocus.");
      return;
    }
    button.focus();
  }

  /** Alt+Arrow on a focused handle; `arrowAxis` is the module's ONE arrow→direction
   * mapping, so a row band moves vertically and a column band horizontally. */
  /** `Alt+Shift+T`: Tab in a table moves between cells, so no other key gets here. */
  function focusCaretHandle(): boolean {
    const ed = activeEditor();
    if (!ed || !handlesEnabled() || !caretCellInfo(ed)) return false;
    returnOnEscape = true;
    fireAndForget(resumeBand(ed, "row"));
    return true;
  }

  function onHandleKeyDown(e: KeyboardEvent, handle: HandlePosition) {
    // An idle Escape is the host's, and a prevented one has already closed something.
    if (returnOnEscape && !e.defaultPrevented && handleEscape(e, focusDocument, null)) return;
    if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const delta = arrowAxis(e, handle.side === "row" ? "vertical" : "horizontal");
    if (!delta) return;
    e.preventDefault();
    e.stopPropagation();
    fireAndForget(bandDrag.moveByKeyboard(handle, delta));
  }

  /** The end of a drag whose release happens outside the page and is never reported. */
  function onWindowBlur() {
    if (!bandDrag.active) return;
    // First, because `clearHandles` refuses while a handle has the focus, and the window has
    // already lost it.
    focusedHandleKey = null;
    bandDrag.end();
    clearHandles();
  }

  function onPointerCancel(e: PointerEvent) {
    // Nothing is moved. The pointer's hold goes too: after a cancelled touch no further move comes
    // to clear it.
    if (bandDrag.cancel(e)) releasePointerClaim();
  }

  function onPointerMove(e: PointerEvent) {
    // The drag paints its own band.
    if (bandDrag.active) {
      if (!handlesEnabled()) {
        bandDrag.end();
        clearHandles();
        return;
      }
      bandDrag.move(e);
      return;
    }
    // A FINGER on a table is a SCROLL, not a hover, and the scroll listener clears the band for
    // the same frame. A touch TAP is the caret path's. See docs/details/editor-tables.md.
    if (e.pointerType === "touch") return;
    if (!handlesEnabled()) {
      // `clearHandles`, not `dropHandles`: `menus.enabled` flipping to false with a handle focused
      // must not unmount the element holding the caret.
      clearHandles();
      return;
    }
    const ed = activeEditor();
    // An open bubble FREEZES the band; a missing editor clears it.
    if (!ed) {
      releasePointerClaim();
      return;
    }
    if (openHandle) return;
    // The cheap test first: this hears every move on the page. The overlay is a SIBLING of the
    // container, hence the second half.
    if (!surface.containsEvent(e) && !overOverlayChrome(e)) {
      releasePointerClaim();
      return;
    }
    const target = composedElementFromEvent(e);
    // Over the handles nothing changes.
    if (isOverlayChrome(target)) return;
    // The table under the pointer, else the caret's.
    const hovered = asElement(target)?.closest("table") as HTMLTableElement | null;
    // Written on EVERY move: a pointer that has left every table gives the band back to the caret.
    hoveredTableEl = hovered;
    // Asked BEFORE the cached table: "the caret has left" is what resets the handles, and a cache
    // cannot say it. It costs only the depth of the selection.
    const caretTable = hovered ? null : caretTableEl(ed);
    if (!hovered && !caretTable) {
      releasePointerClaim();
      return;
    }
    // The element itself can come from the last move that had one: it is the
    // same table, and the liveness check above is what makes the cache safe.
    const tableEl = hovered ?? handlesTableEl ?? caretTable;
    if (!tableEl) {
      releasePointerClaim();
      return;
    }
    // Read once and handed to both readers.
    const rect = tableEl.getBoundingClientRect();
    const info = pointerToCell(tableEl, e.clientX, e.clientY, rect);
    if (!info) return;
    // A HIT, not merely a table under the pointer: over a border or a caption there is no fresh
    // set, and a band kept there would stay after a keyboard user leaves it. Before
    // `replaceHandles`, because a refused write is still a hit.
    bandLiveForPointer = true;
    // Deliberately not rAF-coalesced (like the hover tracker in doc-listeners.ts, this path is
    // event-sequence-sensitive and the browser already coalesces pointermove per frame).
    showBand(tableEl, info, rect);
  }

  // No `pointerdown` here: a tap goes through the caret, and a mouse press is followed by moves.

  // (No pointerleave reset: handles persist while the caret is still inside
  // a table — the null-table branch in onPointerMove owns the reset.)

  // Moving between two handles leaves one and enters the next in the same frame, and only the last
  // counts. The preview under a moving pointer is not delayed: it would trail the cursor.
  const hoverPreview = createRafCoalescer();

  // Show the band of the handle that is hovered or focused; the move path only ever shows the
  // row's.
  function previewHandleBand(handle: HandlePosition) {
    // A drag owns the band preview for its duration (see `bandDrag.move`).
    if (bandDrag.active) return;
    hoverPreview.reschedule(() => {
      // A drag that began in this frame owns the preview.
      if (bandDrag.active) return;
      // Read at FRAME time, not when the event fired: the handles can have
      // been dropped (or re-derived against another table) in between.
      const tableEl = handlesTableEl;
      // The handles are on their way out, and `dropHandles` clears the preview.
      if (!tableEl) return;
      // No band clears it: the focused handle's row may just have been deleted.
      setPreview(targetBandRect(handle, tableEl, tableEl.getBoundingClientRect()));
    });
  }

  function resetHandlePreview() {
    // The pointer leaves its handle on every drag, and must not erase the drop band.
    if (openHandle || bandDrag.active) return;
    const row = handleFor(handles, "row");
    if (row) previewHandleBand(row);
  }

  function onHandleFocus(handle: HandlePosition) {
    focusedHandleKey = handleKey(handle);
    previewHandleBand(handle);
  }

  /**
   * Where the focus went, asked before anything is dropped: that would unmount the button about to
   * get it. From `focusout`, because `relatedTarget` is undefined on `blur` in WebKit.
   */
  function focusStaysInOverlay(e: FocusEvent): boolean {
    const next = asElement(e.relatedTarget);
    if (isOverlayChrome(next)) return true;
    // A retargeted `relatedTarget` is the HOST, so the chrome test missed it;
    // the event's own target is inside the overlay by construction.
    return isContainingShadowHost(next, asElement(e.target));
  }

  function onHandleFocusOut(e: FocusEvent) {
    focusedHandleKey = null;
    if (resuming) return;
    if (focusStaysInOverlay(e)) return;
    returnOnEscape = false;
    // It describes a row the user has left. The next move or selection builds the right one.
    if (handlesStale) {
      dropHandles();
      return;
    }
    resetHandlePreview();
    // Handles that came from the caret, with no pointer to remove them later.
    if (!openHandle && !bandLiveForPointer) dropHandles();
  }

  function onHandleClick(e: MouseEvent, handle: HandlePosition) {
    e.stopPropagation();
    // The click that ENDS a drag is its release, not a request for the band
    // bubble — but `detail === 0` is a keyboard/programmatic activation.
    if (bandDrag.swallowsClick(handle) && e.detail !== 0) return;
    if (e.detail !== 0) returnOnEscape = false;
    // No buttons, no bubble: nothing would render, and the pointer path would stay frozen. Asked
    // directly, because `bubbleButtons` still answers for the previous handle.
    if (!resolveBubbleButtons(menus, handle)) return;
    openHandle = handle;
    openTableEl = handlesTableEl;
    // Wires `aria-controls` too, and `detail === 0` (a keyboard activation) moves
    // focus into the bubble next frame, cancellably.
    bubble.open(e.currentTarget as HTMLElement, e.detail === 0);
    // On the bubble's own table, not the pointer's.
    const tableEl = openTableEl;
    setPreview(tableEl ? targetBandRect(handle, tableEl, tableEl.getBoundingClientRect()) : null);
  }

  /**
   * Close, and put the caret back in the document. `closeBubble` alone does that only when the
   * bubble had the focus.
   */
  function teardownBandBubble() {
    closeBubble();
    clearHandles();
    focusDocument();
  }

  /** Run a button of the open bubble. */
  async function act(id: string) {
    const handle = openHandle;
    const ed = activeEditor();
    const tableEl = openTableEl ?? (ed ? caretCellInfo(ed)?.tableEl : undefined);
    // On the handle's band, not the caret's. `false` is normal when the band is gone. See
    // docs/details/editor-tables.md §Band dispatch.
    const command = bandCommandOf(id);
    const outcome =
      command && ed && tableEl && handle
        ? runSettled(id, () => command(ed, handle.index, tableEl))
        : false;
    // Torn down before an async outcome settles: the band no longer matches.
    teardownBandBubble();
    // Not awaited when already known, so a synchronous action is announced at once.
    const ok = typeof outcome === "boolean" ? outcome : await outcome;
    if (!alive.guard()) return;
    surface.report(
      ok,
      `table band action "${id}" declined — the band is stale; the bubble was torn down.`,
    );
  }

  /**
   * `aria-pressed` of the two header toggles, for this handle's side only and computed once.
   * `undefined` leaves the attribute out.
   *
   * It reads the table's DOM and follows only `openHandle` and `openTableEl`, so an action that
   * changes the table must close the bubble, as every one does through `teardownBandBubble`.
   */
  const headerPressed = $derived.by(() => {
    const tableEl = openTableEl;
    const handle = openHandle;
    if (!tableEl || !handle) return {};
    // Only the side this handle owns: 0 for the other, which the helper
    // treats as "not addressable" and leaves off the result.
    return headerState(
      tableEl,
      handle.side === "row" ? handle.index : 0,
      handle.side === "column" ? handle.index : 0,
    );
  });

  function headerPressedFor(id: string): boolean | undefined {
    const axis = headerAxisFor(id);
    return axis ? headerPressed[axis] : undefined;
  }

  /**
   * The band's own state first. The shared bubble then gives the caret back if it had the focus.
   */
  function closeBubble() {
    openHandle = null;
    openTableEl = null;
    setPreview(null);
    bubble.close();
  }

  function onDocPointerDown(e: PointerEvent) {
    if (!openHandle) return;
    // Composed: from inside a shadow root `e.target` is the HOST, and a press on a handle would
    // close the bubble.
    const t = composedElementFromEvent(e);
    if (isOverlayChrome(t)) return;
    closeBubble();
  }

  function onDocKeyDown(e: KeyboardEvent) {
    if (bandDrag.dragging) {
      handleEscape(e, cancelDrag, null);
      return;
    }
    bubble.onDocKeyDown(e, getContainerEl(), closeBubble);
  }

  function cancelDrag() {
    bandDrag.abort();
    setPreview(null);
  }

  function onWindowScrollOrResize(e: Event) {
    if (surface.isForeignScroll(e)) return;
    // …but a resize that did not move the table is not this GESTURE's.
    if (e.type === "resize" && bandDrag.active && handlesTableEl && handlesTableRect) {
      if (sameRectWithin(handlesTableRect, handlesTableEl.getBoundingClientRect())) return;
    }
    // A refused teardown is RECORDED: `clearHandles` honours the focus latch, so
    // the stale mark is what lets `onHandleFocusOut` drop the band at next blur.
    handlesStale = true;
    // A scroll ends the drag: its measurements are gone, and a release would report a failure.
    bandDrag.end();
    closeBubble();
    clearHandles();
  }

  /**
   * After a layout shift that no scroll or resize reports, such as an image that loads above the
   * editor.
   */
  function reanchorOverlay() {
    const tableEl = handlesTableEl;
    if (!tableEl) return;
    const rect = tableEl.getBoundingClientRect();
    // `ResizeObserver` also reports when it starts, and when the table did not move.
    if (handlesTableRect && sameRectWithin(handlesTableRect, rect)) return;
    handlesTableRect = rect;
    const handle = openHandle;
    if (handle) {
      bubble.reanchor();
      setPreview(targetBandRect(handle, tableEl, rect));
      return;
    }
    // Same accounting as the scroll/resize arm: a band frozen by the latch keeps
    // coordinates this shift invalidated, so record the refusal for the blur path.
    handlesStale = true;
    clearHandles();
  }

  // Layout-shift edges: the table's box, the container's, and a captured `load`
  // (it does not bubble). Re-arms when the band moves to another table.
  $effect(() => {
    const tableEl = handlesTableEl;
    if (!tableEl) return;
    const containerEl = getContainerEl() ?? null;
    const listeners = new AbortController();
    const releaseTable = observeSize(tableEl, reanchorOverlay);
    const releaseContainer = observeSize(containerEl, reanchorOverlay);
    containerEl?.addEventListener("load", reanchorOverlay, {
      capture: true,
      signal: listeners.signal,
    });
    return () => {
      listeners.abort();
      releaseTable();
      releaseContainer();
    };
  });

  return {
    get handles() {
      return handles;
    },
    get openHandle() {
      return openHandle;
    },
    get preview() {
      return preview;
    },
    get bubbleButtons() {
      return bubbleButtons;
    },
    get overlayEl() {
      return overlayEl;
    },
    set overlayEl(el: HTMLDivElement | null) {
      if (!alive.guard()) return;
      overlayEl = el;
    },
    bubble,
    focusDocument,
    bandDrag,
    bandHintId,
    headerPressedFor,
    act,
    closeBubble,
    focusCaretHandle,
    onDocKeyDown,
    onDocPointerDown,
    onHandleClick,
    onHandleFocus,
    onHandleFocusOut,
    onHandleKeyDown,
    onPointerCancel,
    onPointerMove,
    onWindowBlur,
    onWindowScrollOrResize,
    previewHandleBand,
    resetHandlePreview,
    destroy() {
      surface.destroy();
      hoverPreview.destroy();
    },
  };
}
