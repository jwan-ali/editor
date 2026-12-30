// The one slot of the toolbar's panels: opening one closes the other. Panels render at the root of
// the component, so the toolbar's scroller cannot clip them, and are placed at their trigger. See
// docs/details/editor-shell.md.

import { claimEscape } from "@ja/ui";
import { untrack } from "svelte";
import type { Attachment } from "svelte/attachments";
import { composedElementFromEvent, isDetached, observeSize } from "../menu-dom";
import {
  handleDismissKeys,
  handleMenuKeys,
  isComposing,
  isTypingTarget,
  ROVE_BUTTON_SELECTOR,
} from "../roving";
import {
  attachBelowOrFlipAbove,
  chromeHeightPx,
  clampLeft,
  getViewport,
  PANEL_GAP_PX,
  PANEL_UNANCHORED_BREAKPOINT_PX,
  PANEL_UNANCHORED_MARGIN_NARROW_PX,
  PANEL_UNANCHORED_MARGIN_WIDE_PX,
  PANEL_UNANCHORED_TOP_OFFSET_PX,
  READONLY_FIND_GAP_PX,
  rectMidX,
} from "../placement";

// The tuple is in `constants.ts`, because its other readers have no runes.
import { CTX_PALETTE_IDS, PALETTE_IDS, type PaletteId } from "../constants";
import { callHostCallback, createLatch } from "./defer";
import { createLiveMessage } from "./live-message.svelte";
export { PALETTE_IDS, type PaletteId };

// `link` is the toolbar's form; the bubble shows the same form at the link itself.
export type MenuId = "blockType" | "align" | "link" | "find" | "table" | PaletteId;

/** Narrow `openMenu` to the palette subset when used as a palette key. */
export function isPaletteMenu(id: MenuId | null): id is PaletteId {
  return id != null && (PALETTE_IDS as readonly string[]).includes(id);
}

/**
 * A command list's role, for the panel and for its trigger's `aria-haspopup`. An empty list is no
 * menu. See docs/details/editor-accessibility.md.
 */
export function menuPanelRole(itemCount: number): "dialog" | "menu" {
  return itemCount === 0 ? "dialog" : "menu";
}

/** A palette of the text bubble's, by the declared list and not by how the id is spelled. */
export function isCtxPaletteMenu(id: MenuId | null | undefined): boolean {
  return id != null && (CTX_PALETTE_IDS as readonly string[]).includes(id);
}

/**
 * Everything the arrow keys can reach in any panel. This is the ONLY handler for them: a second one
 * inside a panel would step twice.
 */
const PANEL_ROVE_SELECTOR = `.ed-item, .ed-sw, .ed-clear, ${ROVE_BUTTON_SELECTOR}`;

/**
 * The current row or swatch. By the attribute, which both kinds of panel write, and not by a class.
 */
const PANEL_CHECKED_SELECTOR = '[aria-checked="true"]';

/**
 * A list focuses its current row, else its first, else its empty state. Focus must land inside: the
 * panel's keys live there.
 */
const PANEL_FIRST_ITEM_SELECTOR = ".ed-item";
const PANEL_EMPTY_ITEM_SELECTOR = ".ed-item--empty";
export function listPanelFocusSelector(hasActive: boolean, itemCount: number): string {
  if (hasActive) return PANEL_CHECKED_SELECTOR;
  return itemCount > 0 ? PANEL_FIRST_ITEM_SELECTOR : PANEL_EMPTY_ITEM_SELECTOR;
}

/** A palette focuses its current swatch, else the one in the tab order. */
export const PALETTE_PANEL_FOCUS_SELECTOR = `${PANEL_CHECKED_SELECTOR}, .ed-sw[tabindex="0"], .ed-clear[tabindex="0"]`;

/**
 * Which panel this is, for focus on open. Joined with NUL, so that no label can imitate another
 * panel.
 */
export function panelFocusKey(id: MenuId | null | undefined, label: string): string {
  return `${id ?? ""}\u0000${label}`;
}

/** A panel's two layout/focus facts. `readonly` because ONE trait object is
 * shared by seven entries: a mutable one would move every default panel at once. */
type PanelTrait = {
  /** `'end'` hangs the panel leftward from the trigger's right edge (the find
   * bar); `'start'` left-aligns it and clamps on-screen. */
  readonly align: "start" | "end";
  /**
   * Tab walks through its controls, leaving it closes it, and its own close hook returns the focus.
   */
  readonly dialog: boolean;
};

/** The trait a panel gets unless its entry below says otherwise. FROZEN, and
 * shared by seven entries: see `PanelTrait`. */
const DEFAULT_PANEL_TRAIT: PanelTrait = Object.freeze({ align: "start", dialog: false });

/**
 * Listed one by one on purpose: a new panel does not compile until it is decided here. See
 * docs/details/editor-keyboard.md.
 */
const PANEL_TRAITS: Record<MenuId, PanelTrait> = {
  blockType: DEFAULT_PANEL_TRAIT,
  align: DEFAULT_PANEL_TRAIT,
  table: DEFAULT_PANEL_TRAIT,
  color: DEFAULT_PANEL_TRAIT,
  highlight: DEFAULT_PANEL_TRAIT,
  ctxColor: DEFAULT_PANEL_TRAIT,
  ctxHighlight: DEFAULT_PANEL_TRAIT,
  link: { align: "start", dialog: true },
  find: { align: "end", dialog: true },
};

/** Does this panel keep Tab for its own controls? `PanelShell`'s focus-out
 * dismissal reads the same flag, so "Tab leaves" and "leaving closes" agree. */
export function panelIsDialog(id: MenuId | null | undefined): boolean {
  return !!id && PANEL_TRAITS[id].dialog;
}

export function createPanelState(opts: {
  getReadonly: () => boolean;
  /** App chrome height for the sticky offset + readonly find-bar clamp (default 0 — pass the stacked sticky sum, e.g. 112 for NavHeader 56 + form bar 56). Pass a getter to stay reactive to prop changes. */
  headerHeight?: number | (() => number);
}) {
  // A getter stays one: `headerHeight` is a live host prop.
  const headerHeightArg = opts.headerHeight;
  const headerHeight =
    typeof headerHeightArg === "function" ? headerHeightArg : () => headerHeightArg ?? 0;
  // `chromeHeightPx` owns the normalization, so this and the find scroller's
  // window fallback cannot clamp a host's NaN/negative height differently.
  const headerH = () => chromeHeightPx(headerHeight());
  let openMenu = $state<MenuId | null>(null);
  let openTriggerEl = $state<HTMLElement | null>(null);
  let openPanelEl = $state<HTMLDivElement | null>(null);
  /**
   * Counts the opens. A dispatch compares it when it settles: only a NEWER panel makes its message
   * or its close wrong.
   */
  let openEpoch = 0;
  /** Observers to release at teardown. A set, because a swap briefly has two. */
  // eslint-disable-next-line svelte/prefer-svelte-reactivity
  const observerReleases = new Set<() => void>();

  const latch = createLatch();

  /**
   * The panels' announcements, for one region that is always mounted: one that mounted with its
   * panel would say nothing.
   */
  const live = createLiveMessage();
  const announce = live.announce;

  // What reacts to an open or a close, in the order of registration and after the slot has changed.
  // `onOpen` also runs for a forced re-open.
  const openHooks: ((id: MenuId) => void)[] = [];
  const closeHooks: ((id: MenuId) => void)[] = [];

  /** The one write of the slot. */
  function setSlot(id: MenuId, triggerEl: HTMLElement | null, displaced: MenuId | null) {
    if (!latch.guard()) return;
    // Every open takes a new ticket; a CLOSE does not. See `openEpoch`.
    openEpoch++;
    const samePanel = openMenu === id;
    openMenu = id;
    openTriggerEl = triggerEl;
    if (!samePanel) openPanelEl = null;
    if (displaced) dispatchHooks(closeHooks, displaced);
    dispatchHooks(openHooks, id);
    if (samePanel && openPanelEl) positionPanel(openPanelEl);
  }

  /** Over a copy, because a hook may remove another. One that throws does not stop the rest. */
  function dispatchHooks(hooks: ((id: MenuId) => void)[], id: MenuId) {
    for (const h of [...hooks]) {
      callHostCallback("panel hook", () => h(id));
    }
  }

  function toggleMenu(id: MenuId, el: HTMLElement) {
    if (openMenu === id) {
      closeMenu();
      return;
    }
    setSlot(id, el, openMenu);
  }

  // Opens even what is already open, for Ctrl+F, which has to focus the field again.
  function openMenuForced(id: MenuId, triggerEl: HTMLElement | null) {
    setSlot(id, triggerEl, openMenu === id ? null : openMenu);
  }

  function closeMenu() {
    if (!latch.guard()) return;
    if (!openMenu) return;
    const closing = openMenu;
    openMenu = null;
    openTriggerEl = null;
    openPanelEl = null;
    dispatchHooks(closeHooks, closing);
  }

  /** Close the slot only if `id` owns it; silent no-op otherwise. */
  function closeIfMenu(id: MenuId): boolean {
    if (openMenu !== id) return false;
    closeMenu();
    return true;
  }

  // Register for opens and closes. Returns the release.
  function setPanelHooks(hooks: { onOpen?: (id: MenuId) => void; onClose?: (id: MenuId) => void }) {
    if (!latch.guard()) return () => {};
    if (hooks.onOpen) openHooks.push(hooks.onOpen);
    if (hooks.onClose) closeHooks.push(hooks.onClose);
    const dispose = () => {
      if (hooks.onOpen) {
        const i = openHooks.indexOf(hooks.onOpen);
        if (i !== -1) openHooks.splice(i, 1);
      }
      if (hooks.onClose) {
        const i = closeHooks.indexOf(hooks.onClose);
        if (i !== -1) closeHooks.splice(i, 1);
      }
    };
    return dispose;
  }

  // Triggers, for a panel opened from the keyboard.
  // eslint-disable-next-line svelte/prefer-svelte-reactivity
  const triggerEls = new Map<MenuId, HTMLElement>();

  /** Registers a trigger button under the panel it opens. */
  function triggerAttachment(id: MenuId): Attachment<HTMLElement> {
    return (el) => {
      if (!latch.guard()) return;
      triggerEls.set(id, el);
      return () => {
        if (triggerEls.get(id) === el) triggerEls.delete(id);
      };
    };
  }

  function getTrigger(id: MenuId): HTMLElement | null {
    const el = triggerEls.get(id) ?? null;
    if (el && isDetached(el)) {
      triggerEls.delete(id);
      return null;
    }
    return el;
  }

  /**
   * Takes the mounted panel, places it, and places it again when its content resizes. Reads
   * `openMenu`, so that it runs for a swap that keeps the element; the rest is untracked.
   */
  const panelAttachment: Attachment<HTMLDivElement> = (el) => {
    if (!latch.guard() || !openMenu) return;
    openPanelEl = el;
    untrack(() => positionPanel(el));
    const release = observeSize(el, (observed) => {
      if (openPanelEl === observed) positionPanel(observed);
    });
    observerReleases.add(release);
    return () => {
      release();
      observerReleases.delete(release);
      if (openPanelEl === el) openPanelEl = null;
    };
  };

  function positionPanel(el: HTMLDivElement) {
    const anchor = openTriggerEl;
    const id = openMenu;
    // Unanchored open (openMenuForced('find', null)): pin to the
    // viewport default margin instead of rendering at the CSS top-left.
    if (!id) return;
    // One reading per pass, so that both sides see the same viewport.
    const viewport = getViewport();
    if (!anchor) {
      el.style.left = `${viewport.width > PANEL_UNANCHORED_BREAKPOINT_PX ? PANEL_UNANCHORED_MARGIN_WIDE_PX : PANEL_UNANCHORED_MARGIN_NARROW_PX}px`;
      el.style.top = `${headerH() + PANEL_UNANCHORED_TOP_OFFSET_PX}px`;
      return;
    }
    // Read before anything is written: the other order forces a layout.
    const rect = anchor.getBoundingClientRect();
    const width = el.offsetWidth;
    const height = el.offsetHeight;
    if (opts.getReadonly() && id === "find") {
      const gap = READONLY_FIND_GAP_PX;
      const top = Math.max(headerH() + gap, rect.top - height - gap);
      let left: number;
      if (viewport.width - rect.right >= width + gap * 2) {
        left = Math.max(gap, rect.right + gap);
      } else {
        left = Math.max(gap, rectMidX(rect) - width / 2);
      }
      el.style.left = `${clampLeft(left, width, viewport.width)}px`;
      el.style.top = `${top}px`;
      return;
    }
    const left = clampLeft(
      PANEL_TRAITS[id].align === "end" ? rect.right - width : rect.left,
      width,
      viewport.width,
    );
    el.style.left = `${left}px`;
    // Flip above when the panel would spill past the viewport bottom
    // (same shared math as the code-language menu); otherwise attach below.
    el.style.top = `${attachBelowOrFlipAbove(rect, height, viewport.height, PANEL_GAP_PX)}px`;
  }

  function repositionPanels() {
    if (openMenu && openPanelEl) positionPanel(openPanelEl);
  }

  function panelKeys(e: KeyboardEvent, arrows: "vertical" | "both" | "horizontal" = "vertical") {
    // Above the typing guard, which is about arrows. The browser moves the focus on.
    if (e.key === "Tab") {
      const owner = openMenu;
      if (!owner) return;
      // A dialog keeps the key: see `PANEL_TRAITS.link` / `.find`.
      if (PANEL_TRAITS[owner].dialog) return;
      // From the trigger, so the browser's Tab moves on from where the menu was opened and
      // not from the panel's place in the DOM. The IME keeps a composing Tab.
      if (!isComposing(e)) openTriggerEl?.focus();
      handleDismissKeys(e, () => closeIfMenu(owner));
      return;
    }
    // Also from inside a field. The find bar handles its own first.
    if (e.key === "Escape") {
      // Tells the editor's own Escape handler that this one is taken.
      e.preventDefault();
      // Dialogs refocus in their own close hooks; every other panel
      // follows the shared contract (close + refocus trigger).
      const trigger = openTriggerEl;
      const closing = openMenu;
      // By id: a key can arrive a frame after another panel took the slot.
      if (closing) {
        claimEscape(e);
        closeIfMenu(closing);
      }
      if (closing && !PANEL_TRAITS[closing].dialog) trigger?.focus();
      return;
    }
    // Composed, because from inside a shadow root the target is the HOST.
    const t = composedElementFromEvent(e);
    if (isTypingTarget(t)) return;
    // Same scoping for the roving path: capture the owner now and only
    // close if it still holds the slot when the key resolves.
    const owner = openMenu;
    handleMenuKeys(e, {
      container: openPanelEl,
      itemSelector: PANEL_ROVE_SELECTOR,
      // The axis the panel declares: a palette is a row that wraps, and moves in both.
      arrows,
      close: () => {
        if (owner) closeIfMenu(owner);
      },
      trigger: openTriggerEl,
    });
  }

  /** Say `message`, unless a panel has opened since `epoch`. */
  function announceIfOpen(epoch: number, message: string): void {
    if (openEpoch !== epoch) return;
    announce(message);
  }

  /**
   * Close `id`, unless a panel has opened since `epoch`: the same menu may be open again, and that
   * one is the user's.
   */
  function closeIfOpen(epoch: number, id: MenuId): boolean {
    if (openEpoch !== epoch) return false;
    return closeIfMenu(id);
  }

  return {
    get liveMessage() {
      return live.message;
    },
    announce,
    announceIfOpen,
    closeIfOpen,
    get openMenu() {
      return openMenu;
    },
    get openTriggerEl() {
      return openTriggerEl;
    },
    get openPanelEl() {
      return openPanelEl;
    },
    /** The open ticket, for a continuation that announces on settle. */
    get openEpoch() {
      return openEpoch;
    },
    getTrigger,
    toggleMenu,
    openMenuForced,
    closeMenu,
    closeIfMenu,
    setPanelHooks,
    triggerAttachment,
    panelAttachment,
    repositionPanels,
    panelKeys,
    destroy() {
      // Through `closeMenu`, so that the close hooks still run.
      closeMenu();
      openHooks.length = 0;
      closeHooks.length = 0;
      triggerEls.clear();
      // `observeSize`'s release is idempotent, so the attachments may call it again.
      for (const release of observerReleases) release();
      observerReleases.clear();
      live.destroy();
      // Last, so the `closeMenu()` above still dispatches.
      latch.close();
    },
  };
}

export type PanelState = ReturnType<typeof createPanelState>;
