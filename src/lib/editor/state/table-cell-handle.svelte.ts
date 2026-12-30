// The merge/split handle: which cells it is for, its bubble, and the pointer, focus and scroll
// rules between them. See docs/details/editor-tables.md §Merge and split.

import type { Editor } from "@tiptap/core";
import { untrack } from "svelte";
import { runSettled } from "../actions";
import {
  menusEnableTableHandles,
  resolveSelectionTableActions,
  type EditorMenusConfig,
} from "../editor-menus";
import {
  asElement,
  composedElementFromEvent,
  eventInsideContainer,
  isDetached,
  scrollMovesContainer,
  selectElement,
} from "../menu-dom";
import type { EditorMessages } from "../messages";
import { cellActionTarget, spanningCellTarget, type CellActionTarget } from "../table-commands";
import { createLatch, reportDegradation } from "./defer";
import { createRafCoalescer } from "./raf-coalesce";
import { createTableBubble } from "./table-bubble.svelte";

// The handle, and a tooltip: a press on a bubble button's tip is not a press elsewhere.
const HANDLE_SELECTOR = ".tbl-handle--cell, .ed-tip";

function sameTarget(a: CellActionTarget | null, b: CellActionTarget | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.arm === b.arm &&
    a.box.left === b.box.left &&
    a.box.top === b.box.top &&
    a.box.right === b.box.right &&
    a.box.bottom === b.box.bottom
  );
}

export function createTableCellHandle(opts: {
  /** The bubble's DOM id, from the component's `$props.id()`. */
  bubbleId: string;
  getMenus: () => EditorMenusConfig;
  messages: Readonly<EditorMessages>;
  activeEditor: () => Editor | null;
  focusDocument: () => void;
  runAction: (id: string) => void | boolean | Promise<boolean>;
  getContainerEl: () => HTMLElement | null | undefined;
  announce: (message: string) => void;
}) {
  const { activeEditor, focusDocument, runAction, getContainerEl, announce, messages } = opts;
  const menus = $derived(opts.getMenus());
  const actions = $derived(resolveSelectionTableActions(menus));
  const enabled = $derived(menusEnableTableHandles(menus) && actions.length > 0);

  const bubble = createTableBubble({ id: opts.bubbleId, getEditor: activeEditor });
  const refreshFrame = createRafCoalescer();
  const latch = createLatch();

  let target = $state.raw<CellActionTarget | null>(null);

  // The pointer's source of a target; the selection's is read fresh and wins.
  let hoverCell: HTMLTableCellElement | null = null;
  let hoverTarget: CellActionTarget | null = null;

  // Focus latch: a replacement that would unmount the focused button waits (`stale`).
  let handleFocused = false;
  let stale = false;

  function isOwnChrome(el: Element | null | undefined): boolean {
    return Boolean(el?.closest?.(HANDLE_SELECTOR) || (el && bubble.el?.contains(el)));
  }

  function setTarget(next: CellActionTarget | null) {
    // An open bubble freezes its handle.
    if (bubble.isOpen || sameTarget(target, next)) return;
    if (handleFocused && target) {
      stale = true;
      return;
    }
    stale = false;
    target = next;
  }

  function closeBubble() {
    if (bubble.isOpen) bubble.close();
  }

  function refresh() {
    if (!enabled) {
      setTarget(null);
      return;
    }
    const editor = activeEditor();
    setTarget((editor ? cellActionTarget(editor) : null) ?? hoverTarget);
  }

  $effect(() => {
    if (!enabled) {
      untrack(() => {
        closeBubble();
        setTarget(null);
      });
      return;
    }
    const editor = activeEditor();
    if (!editor || typeof editor.on !== "function" || typeof editor.off !== "function") return;
    const onSelection = () => {
      closeBubble();
      refresh();
    };
    // Coalesced: typing fires one per key.
    const onTransaction = () => {
      if (!bubble.isOpen) refreshFrame.reschedule(refresh);
    };
    editor.on("selectionUpdate", onSelection);
    editor.on("transaction", onTransaction);
    untrack(refresh);
    return () => {
      editor.off("selectionUpdate", onSelection);
      editor.off("transaction", onTransaction);
    };
  });

  return {
    bubble,
    get actions() {
      return actions;
    },
    get target() {
      return enabled ? target : null;
    },

    onPointerMove(e: PointerEvent) {
      // A finger is a scroll, not a hover; an open bubble freezes the surface.
      if (!enabled || bubble.isOpen || e.pointerType === "touch") return;
      const el = composedElementFromEvent(e);
      if (el?.closest?.(HANDLE_SELECTOR)) return;
      const container = getContainerEl();
      const inside = !container || eventInsideContainer(container, e);
      const cell = inside ? asElement(el)?.closest<HTMLTableCellElement>("td,th") : null;
      const next = cell ?? null;
      if (next === hoverCell) return;
      hoverCell = next;
      hoverTarget = next ? spanningCellTarget(next) : null;
      refresh();
    },

    onScrollOrResize(e: Event) {
      if (e.type === "scroll" && !scrollMovesContainer(e, getContainerEl())) return;
      closeBubble();
      refreshFrame.reschedule(() => {
        hoverTarget = hoverCell && !isDetached(hoverCell) ? spanningCellTarget(hoverCell) : null;
        refresh();
      });
    },

    onHandleFocus() {
      handleFocused = true;
    },

    onHandleFocusOut(e: FocusEvent) {
      handleFocused = false;
      if (isOwnChrome(asElement(e.relatedTarget))) return;
      if (stale && !bubble.isOpen) refresh();
    },

    onWindowBlur() {
      handleFocused = false;
    },

    onDocPointerDown(e: PointerEvent) {
      if (!isOwnChrome(composedElementFromEvent(e))) closeBubble();
    },

    onDocKeyDown(e: KeyboardEvent) {
      bubble.onDocKeyDown(e, getContainerEl(), bubble.close);
    },

    onHandleClick(e: MouseEvent) {
      e.stopPropagation();
      if (bubble.isOpen) {
        bubble.close();
        return;
      }
      if (!target || actions.length === 0) return;
      // `detail === 0` is a keyboard activation: focus the bubble next frame.
      bubble.open(e.currentTarget as HTMLElement, e.detail === 0);
    },

    /** A hover target is selected first, so the action splits THAT cell. */
    async act(id: string) {
      const editor = activeEditor();
      if (editor && !cellActionTarget(editor) && hoverCell && !isDetached(hoverCell)) {
        selectElement(editor, hoverCell, false);
      }
      const outcome = runSettled(id, () => runAction(id));
      bubble.close();
      const ok = await outcome;
      if (!latch.guard()) return;
      if (!ok) reportDegradation(`cell action "${id}" declined.`);
      announce(ok ? messages.tableUpdated : messages.actionFailed);
      focusDocument();
    },

    destroy() {
      latch.close();
      refreshFrame.destroy();
      bubble.destroy();
    },
  };
}
