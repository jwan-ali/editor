// The floating bubble over a link, an image or the selected text: which one is open, and what
// opens, moves and closes it. The hover timing is `hover.ts`, a button press is
// `bubble-dispatch.ts`, and what the bubble shows is `bubble-view.svelte.ts`.
// See docs/details/editor-bubbles.md.

import { tick } from "svelte";
import type { Editor } from "@tiptap/core";
import { composedElementFromEvent, isDetached } from "../menu-dom";
import { menuActionIds, type ActiveMenus, type BubbleTargetType } from "../menu-config";
import { bubbleRowActions } from "../menu-resolve";
import { isNodeActive } from "../node-active";
import { liveEditor, refocusIfSlotFree } from "../panel-focus";
import { anchorVisibleInContainer } from "../placement";
import { BUBBLE_ROVE_SELECTOR, focusEdge } from "../roving";
import { isCellSelection, mergeOrSplitEnabled } from "../table-commands";
import { createBubbleDispatch } from "./bubble-dispatch";
import {
  hasMoved,
  placeAt,
  readSelectionGeometry,
  sameBubble,
  sameTarget,
  type OpenBubble,
} from "./bubble-geometry";
import type { CaretTickStore } from "./caret-tick.svelte";
import { createLatch } from "./defer";
import { createHoverTracker } from "./hover";
import { createImageAltFormState } from "./image-alt-form.svelte";
import { createLinkFormState } from "./link-form.svelte";
import { createLiveMessage } from "./live-message.svelte";

export function createBubbleState(opts: {
  getEditor: () => Editor | null;
  getContainerEl: () => HTMLElement | null | undefined;
  getReadonly: () => boolean;
  getOpenMenu: () => string | null;
  getMenus: () => ActiveMenus;
  /** The editor-wide counter, which the shell owns and ends: see `caret-tick.svelte.ts`. */
  caretTick: CaretTickStore;
  /** Closes the bubble's palettes, which live only as long as it does. */
  closeOrphanPalettes: () => void;
}) {
  const { caretTick } = opts;
  const latch = createLatch();
  const live = createLiveMessage();

  /** Replaced whole, and only by `setCurrent`. */
  let current = $state.raw<OpenBubble | null>(null);
  let bubbleEl = $state<HTMLDivElement | null>(null);
  /** Why no text bubble opens right now: a drag in progress, or a press outside the editor. Each
   * is ended by its own event, so a caret move cannot end a drag.
   * See docs/details/editor-bubbles.md §"No selection menu right now". */
  let selectionBlock = $state<"pointer" | "outside" | null>(null);
  /** Whether it holds the focus, from `focusin`/`focusout`: inside a shadow root
   * `activeElement` is the host. */
  let focused = false;
  /** While `focus()` moves the focus in, the editor's blur must not close the bubble. */
  let keepOpenOnBlur = false;
  let focusEpoch = 0;

  /** The link form, which the toolbar's link panel shows too. */
  const link = createLinkFormState({
    getEditor: () => opts.getEditor(),
    getReadonly: () => opts.getReadonly(),
    getTarget: () => current,
    // One form behind two surfaces: both open would be two dialogs editing one URL.
    onBeforeOpen: () => {
      if (current) setCurrent(null);
    },
    onAfterClose: () =>
      refocusIfSlotFree({ getEditor: opts.getEditor, getOccupied: opts.getOpenMenu }),
  });
  const imageAlt = createImageAltFormState({ getReadonly: () => opts.getReadonly() });
  const formOpen = () => link.open || imageAlt.open;

  const hover = createHoverTracker({
    getMenus: opts.getMenus,
    getContainerEl: opts.getContainerEl,
    isFormOpen: formOpen,
    getMenu: () => current,
    getMenuEl: () => bubbleEl,
    openMenu: open,
    closeMenu: close,
    refresh,
  });

  /**
   * The one writer of `current`. What belongs to a bubble ends here with it: its palettes, its
   * forms, the link it mirrors and the focus it held.
   * See docs/details/editor-bubbles.md §The funnel.
   */
  function setCurrent(next: OpenBubble | null) {
    if (!latch.guard()) return;
    if (next === null) hover.clearTimers();
    else {
      // A hover that is still counting down must not replace what opened in the meantime.
      const pending = hover.pendingTarget();
      if (pending && pending !== next.el) hover.cancelPendingOpen();
    }
    const previous = current;
    // A form can be open without a bubble, in the toolbar's panel. It still has to be reset.
    if (!next && !previous && !formOpen()) return;
    const replaced = Boolean(next && previous && !sameTarget(next, previous));
    const takesOverForm = Boolean(next && !previous && formOpen());

    if (next && next.type !== "link") link.setMirrorHref("");
    if (replaced) hover.clearTimers();
    current = next;
    if (!next || replaced) {
      keepOpenOnBlur = false;
      opts.closeOrphanPalettes();
    }
    if (!next && focused) {
      focused = false;
      // Unless the focus has found a place, or another bubble has opened by then.
      refocusIfSlotFree({
        getEditor: opts.getEditor,
        getOccupied: () => (current ? "bubble" : null),
      });
    }
    // Not for the same target moved by a scroll, or a form would close while being typed in. Last,
    // so that a hook which opens the form above cannot leave it open.
    if (!next || replaced || takesOverForm) {
      link.closeSubordinateForms();
      imageAlt.close();
    }
  }

  function close() {
    setCurrent(null);
  }

  /** The document is being replaced: no surface or draft may outlive it. */
  function dropDocument() {
    close();
    link.forgetDraft();
  }

  /** The bubble of a link or an image. */
  function open(type: BubbleTargetType, el: HTMLElement) {
    const attribute = (name: string) => el.getAttribute(name) ?? undefined;
    setCurrent(
      placeAt(el.getBoundingClientRect(), {
        type,
        el,
        href: type === "link" ? attribute("href") : undefined,
        src: type === "image" ? attribute("src") : undefined,
      }),
    );
    if (type === "link") link.syncHrefFromAnchor(el, "");
  }

  /** The bubble of the current selection, or `null` when there is nothing to place it by. */
  function atSelection(editor: Editor): OpenBubble | null {
    const el = opts.getContainerEl();
    const geometry = el && readSelectionGeometry(editor);
    if (!geometry) return null;
    const { box, from, to } = geometry;
    return placeAt(box, { type: "text", el, selFrom: from, selTo: to });
  }

  function canMergeOrSplit(editor: Editor): boolean {
    try {
      return mergeOrSplitEnabled(editor);
    } catch {
      return false; // a torn-down editor has no cell to act on
    }
  }

  /** The table's own menu, asked for from the keyboard. Answers whether it opened. */
  function openTableMenu(): boolean {
    const menus = opts.getMenus();
    if (opts.getReadonly() || !menus.enabled || menus.table?.event !== "handle") return false;
    if (!menuActionIds(menus, "table", "edit")?.length) return false;
    if (!bubbleRowActions("text", menus, false, false, true).length) return false;
    const editor = liveEditor(opts.getEditor());
    if (!editor || !isNodeActive(editor, "table") || !canMergeOrSplit(editor)) return false;
    const placed = atSelection(editor);
    if (!placed) return false;
    setCurrent({ ...placed, tableMenu: true });
    return true;
  }

  function closeText() {
    if (current?.type === "text") close();
  }

  /** Opens, updates or closes the text bubble to match the selection. */
  function refresh() {
    const menus = opts.getMenus();
    const editor = liveEditor(opts.getEditor());
    if (!editor) return;
    if (!menus.enabled) {
      if (current) close();
      return;
    }
    if (formOpen() || opts.getOpenMenu() === "find") return;
    if (selectionBlock) {
      // The caret of a drag is about to be somewhere else.
      if (selectionBlock === "pointer") closeText();
      return;
    }
    const { from, to, empty, node } = editor.state.selection as Editor["state"]["selection"] & {
      node?: unknown;
    };
    const sameRange = current?.selFrom === from && current.selTo === to;
    if (current?.tableMenu && sameRange && canMergeOrSplit(editor)) return;
    // Focus moving into an image's bubble blurs the editor; the image is still selected.
    if (node && current?.type === "image" && editor.view.nodeDOM(from) === current.el) return;

    // Selected cells have their own handle: a drag across cells is not a text selection.
    const textSelected = !empty && !isCellSelection(editor);
    if (menus.text?.event !== "selection" || !textSelected) return closeText();
    const inCodeBlock = isNodeActive(editor, "codeBlock");
    if (!bubbleRowActions("text", menus, opts.getReadonly(), inCodeBlock).length)
      return closeText();
    // Before the layout is read: most calls are for a selection that has not changed.
    if (current?.type === "text" && sameRange) return;
    const next = atSelection(editor);
    if (next && !sameBubble(current, next)) setCurrent(next);
  }

  /** Whether the editor still shows this part of its content. A scroller around the content clips
   * it without moving it out of the window. */
  function inView(box: Parameters<typeof anchorVisibleInContainer>[0]): boolean {
    const container = opts.getContainerEl()?.getBoundingClientRect();
    return Boolean(container && anchorVisibleInContainer(box, container));
  }

  /** `bubble` where its anchor is now, or `null` when it has nothing left to point at. */
  function moved(bubble: OpenBubble): OpenBubble | null {
    if (bubble.type !== "text") {
      if (isDetached(bubble.el)) return null;
      const rect = bubble.el.getBoundingClientRect();
      if (!inView(rect)) return null;
      return { ...placeAt(rect, bubble), href: link.syncHrefFromAnchor(bubble.el, bubble.href) };
    }
    const editor = liveEditor(opts.getEditor());
    const geometry = editor && readSelectionGeometry(editor);
    if (!geometry || !inView(geometry.box)) return null;
    if (editor.state.selection.empty && !bubble.tableMenu) return null;
    return placeAt(geometry.box, { ...bubble, selFrom: geometry.from, selTo: geometry.to });
  }

  function reposition() {
    if (!current) return;
    const next = moved(current);
    if (!next) close();
    else if (hasMoved(current, next)) setCurrent(next);
  }

  /** Moves the focus to the bubble's first control, for a bubble opened from the keyboard. */
  async function focus() {
    if (!current || !latch.guard()) return;
    // Two opens can overlap. The later one owns `keepOpenOnBlur`.
    const epoch = ++focusEpoch;
    const superseded = () => epoch !== focusEpoch || !latch.guard();
    keepOpenOnBlur = true;
    try {
      await tick();
      if (!superseded() && current) focusEdge(bubbleEl, BUBBLE_ROVE_SELECTOR, "first");
    } finally {
      queueMicrotask(() => {
        if (!superseded()) keepOpenOnBlur = false;
      });
    }
  }

  /** A press that no panel has claimed. */
  function onDocPointerDown(e: PointerEvent) {
    const target = composedElementFromEvent(e);
    if (bubbleEl?.contains(target)) return;
    if (opts.getContainerEl()?.contains(target)) {
      selectionBlock = "pointer";
      if (current && current.type !== "text") close();
      return;
    }
    selectionBlock = "outside";
    close();
  }

  function onDocPointerUp() {
    // A press outside ends with the next caret move, not with the finger.
    if (selectionBlock !== "pointer") return;
    selectionBlock = null;
    refresh();
  }

  return {
    /** The open bubble, or `null`. */
    get current() {
      return current;
    },
    /** The two forms' own stores. This one decides when they close. */
    link,
    imageAlt,
    get el() {
      return bubbleEl;
    },
    set el(v: HTMLDivElement | null) {
      if (!latch.guard()) return;
      bubbleEl = v;
    },
    set focused(v: boolean) {
      if (!latch.guard()) return;
      focused = v;
    },
    get shouldKeepOpenOnBlur() {
      return keepOpenOnBlur;
    },
    get selectionBlocked() {
      return selectionBlock;
    },
    /** For the press outside, which `mount-editor.ts` ends at the next caret move. */
    blockSelectionMenu: latch.whileOpen((reason: "outside") => {
      selectionBlock = reason;
    }),
    clearSelectionBlock: latch.whileOpen((reason: "outside") => {
      if (selectionBlock === reason) selectionBlock = null;
    }),
    get liveMessage() {
      return live.message;
    },
    announce: live.announce,
    /** Read in a `$derived` to follow the caret: see `caret-tick.svelte.ts`. */
    get caretTick() {
      return caretTick.tick;
    },
    bumpCaretTick: latch.whileOpen(() => caretTick.bump()),
    open: latch.whileOpen(open),
    openTableMenu: latch.whileOpen(openTableMenu, false),
    focus,
    close,
    dropDocument,
    refresh: latch.whileOpen(refresh),
    reposition: latch.whileOpen(reposition),
    onWindowPointerMove: hover.onWindowPointerMove,
    onDocPointerDown: latch.whileOpen(onDocPointerDown),
    onDocPointerUp: latch.whileOpen(onDocPointerUp),
    runAction: createBubbleDispatch({
      getEditor: opts.getEditor,
      getReadonly: opts.getReadonly,
      getCurrent: () => current,
      close,
      cancelHover: hover.clearTimers,
      link,
      imageAlt,
    }),
    /** The latch last: closed earlier, it would refuse the final `close`. */
    destroy() {
      live.destroy();
      hover.destroy();
      focused = false;
      selectionBlock = null;
      keepOpenOnBlur = false;
      bubbleEl = null;
      close();
      link.destroy();
      imageAlt.destroy();
      latch.close();
    },
  };
}

export type BubbleState = ReturnType<typeof createBubbleState>;
