// Floating panel state — the single-slot anchor system that drives all
// toolbar and context palettes. One `openMenu` slot: opening one closes any
// other. Panels render at the component root (fixed-position) so they escape
// the toolbar scroller and editor card clip; `positionPanel` anchors them to
// their trigger. See Editor.svelte for lifecycle wiring.

import { claimEscape } from "@ja/ui";
import type { Action } from "svelte/action";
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

/**
 * The palette subset of the panel vocabulary, as the single SOURCE rather than
 * a second list to keep in step: `MenuId` and `PaletteId` are both derived from
 * it, so adding a palette is a one-line change that every record keyed by
 * `MenuId` or `PaletteId` then fails to compile until it is handled.
 *
 * This has to be the source rather than `Extract<MenuId, 'color' | …>` plus a
 * hand-written `isPaletteMenu` body: `Extract` silently excludes a newly added
 * palette and the predicate body still type-checks while returning `false` for
 * it, so a fifth palette would compile and then never render, with no test
 * failure.
 */
// Re-exported, not declared: `editor-menus.ts` types a built-in's
// `palette` with the same four names, and importing a
// `.svelte.ts` from there would put runes in a module that has none. The tuple
// lives in `constants.ts`; this is the same binding, so the two files cannot
// disagree and `internals.ts` needs no change.
import { CTX_PALETTE_IDS, PALETTE_IDS, type PaletteId } from "../constants";
import { callHostCallback, createLatch } from "./defer";
import { createLiveMessage } from "./live-message.svelte";
export { PALETTE_IDS, type PaletteId };

// ('link' anchors the toolbar-opened LinkForm at its trigger — same chrome
// as find/align; the bubble's Edit renders the same shared form anchored at
// the link itself, via ContextBubble.) The palette members are spread from
// `PALETTE_IDS` rather than listed, so the two cannot disagree.
export type MenuId = "blockType" | "align" | "link" | "find" | "table" | PaletteId;

/** Narrow `openMenu` to the palette subset when used as a palette key. */
export function isPaletteMenu(id: MenuId | null): id is PaletteId {
  return id != null && (PALETTE_IDS as readonly string[]).includes(id);
}

/**
 * The ARIA role a command-list panel renders for a given item count, and the
 * SINGLE source for both the panel's own `role` and the trigger's
 * `aria-haspopup` — one fact, with the ITEM COUNT as its input: a name list
 * cannot know one, and rots the moment a host filters a catalog.
 *
 * Here rather than in `MenuPanel.svelte` because `Toolbar` needs it too, and a
 * runtime import of a `.svelte` file's exports is not a supported Svelte 5
 * shape. See docs/details/editor-accessibility.md.
 */
export function menuPanelRole(itemCount: number): "dialog" | "menu" {
  return itemCount === 0 ? "dialog" : "menu";
}

/**
 * The `aria-haspopup` a trigger must promise for a panel of this size — the SAME
 * answer as {@link menuPanelRole}, under the name the trigger site reads it by.
 *
 * `ARIA_HASPOPUP` is the ARIA ATTRIBUTE TOKEN itself, so the site that writes
 * `aria-haspopup={…}` reads it by that name and the relationship is stated once,
 * here, rather than restated per call site. It is on the `internals` seam, so a
 * host could call either name — hence one implementation behind both.
 */
export const ARIA_HASPOPUP = menuPanelRole;

/**
 * Whether `id` is a palette subordinate to the selection bubble.
 *
 * Read from the DECLARED tuple in `constants.ts`, not from the spelling of the id. A prefix
 * filter made every future `ctx*` id bubble-owned by accident — the defect this docstring used
 * to describe while the code did the opposite — and it accepted a host-added id with no
 * `PaletteConfig` behind it.
 */
export function isCtxPaletteMenu(id: MenuId | null | undefined): boolean {
  return id != null && (CTX_PALETTE_IDS as readonly string[]).includes(id);
}

/** Rove selector for panel keydown: every focusable control a panel can host.
 * This is the ONLY arrow/Home/End handler a panel's contents need — a nested
 * component adding its own would double-step, because the event still bubbles
 * to here after the inner handler moved focus once.
 *
 * Two kinds, one per panel shape: `.ed-item` (MenuPanel's rows) plus `.ed-sw` /
 * `.ed-clear` (the palettes' menuitemradios, which are not `.ed-item`), and
 * `ROVE_BUTTON_SELECTOR` — the form panels' controls and the `TipWrap` proxy
 * span a disabled control leaves behind. COMPOSED from that constant rather than
 * re-spelled: a hand-copied token set reports "handled" while moving no focus.
 * `button` is in the list rather than left to `handleMenuKeys`' empty-set guard,
 * which is deliberately narrow: `link` and `find` are empty PERMANENTLY without
 * it, so every arrow key there was consumed having moved nothing. */
const PANEL_ROVE_SELECTOR = `.ed-item, .ed-sw, .ed-clear, ${ROVE_BUTTON_SELECTOR}`;

/** The CHECKED row or radio inside any panel, by the attribute both panel kinds
 * already write (`aria-checked`, from `role="menuitemradio"` in `MenuPanel` and
 * `role="radio"` in `Swatches`) rather than by a class.
 *
 * Focus-on-open aims here, and the two panels had answered "where is the current
 * row?" two ways — a class in `MenuPanel`, an attribute in `PalettePanel` — so a
 * change to either's styling silently moved one panel's focus target. The
 * attribute is the one both write, and it is the value the roving tab stop
 * already follows. The fallbacks live below, one per panel KIND: they are
 * per-surface facts, but facts about a kind rather than about one component. */
const PANEL_CHECKED_SELECTOR = '[aria-checked="true"]';

/** A LIST panel's focus-on-open target: the checked row when one exists, else the
 * first row, else the empty state. ONE home — the two list panels each derived
 * this triad in their own shape for one policy. An unknown active key gets the
 * FIRST row rather than nothing: the panel's keydown lives on the panel element,
 * so focusing nothing leaves the trigger outside it and every key lost. */
const PANEL_FIRST_ITEM_SELECTOR = ".ed-item";
const PANEL_EMPTY_ITEM_SELECTOR = ".ed-item--empty";
export function listPanelFocusSelector(hasActive: boolean, itemCount: number): string {
  if (hasActive) return PANEL_CHECKED_SELECTOR;
  return itemCount > 0 ? PANEL_FIRST_ITEM_SELECTOR : PANEL_EMPTY_ITEM_SELECTOR;
}

/** The palette panel's target: the checked swatch, else the roving tab stop
 * `Swatches` guarantees (`.ed-sw` / `.ed-clear`), which is what a retired colour
 * falls back to. */
export const PALETTE_PANEL_FOCUS_SELECTOR = `${PANEL_CHECKED_SELECTOR}, .ed-sw[tabindex="0"], .ed-clear[tabindex="0"]`;

/** The panel's focus-on-open IDENTITY: slot + label, joined with a NUL so a host
 * label containing the delimiter cannot forge another panel's key. One format,
 * two consumers (`MenuPanel`, `PalettePanel`) — a third panel reads this instead
 * of re-deriving a key it cannot check. */
export function panelFocusKey(id: MenuId | null | undefined, label: string): string {
  return `${id ?? ""}\u0000${label}`;
}

/** A panel's two layout/focus facts. `readonly` because ONE trait object is
 * shared by seven entries: a mutable one would move every default panel at once. */
type PanelTrait = {
  /** `'end'` hangs the panel leftward from the trigger's right edge (the find
   * bar); `'start'` left-aligns it and clamps on-screen. */
  readonly align: "start" | "end";
  /** A DIALOG: Tab walks its own controls, focus LEAVING closes it (the shell
   * owns that half), and it returns focus in its own close hook so Escape must
   * not pull it back to the trigger. One flag because the three must agree. */
  readonly dialog: boolean;
};

/** The trait a panel gets unless its entry below says otherwise. FROZEN, and
 * shared by seven entries: see `PanelTrait`. */
const DEFAULT_PANEL_TRAIT: PanelTrait = Object.freeze({ align: "start", dialog: false });

/**
 * Every panel's trait, EXHAUSTIVE over `MenuId`: a sixth panel or fifth palette
 * fails to compile until it is declared here, which is the rule `PALETTE_IDS`
 * states for every `Record<MenuId, …>` in the module. `find` is the only
 * end-anchored panel; `find` and `link` are its two dialogs. The four palettes
 * are LISTED rather than spread on purpose: covering a new id silently is the
 * defect. See docs/details/editor-keyboard.md.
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
  // The function-or-number shape is RESOLVED once, here: `headerH` is called
  // twice per `positionPanel` pass, so a per-read branch is a `typeof` check and
  // a call twice per reposition frame to read one number. Resolving at
  // construction keeps each call site one call and still honours a GETTER —
  // `headerHeight` is a host prop, and a number captured here would freeze it.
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
   * How many OPENS have happened. A dispatch that settles asynchronously reads
   * this before it starts and compares after: only a NEW open can invalidate the
   * message it wants to announce, so a plain close-then-settle still speaks and a
   * surface that took the slot in the meantime does not. A plain counter, not
   * `$state` — nothing renders from it; it is a ticket, like `mountEpoch` in
   * `Editor.svelte`.
   */
  let openEpoch = 0;
  /** Every live `ResizeObserver` release, owned by the STORE as well as by the
   * action: an action's `destroy` covers an unmounting ELEMENT, `destroy()`
   * here covers a host on the `internals` seam tearing the store down while
   * elements are still mounted. A SET, not one slot — a slot held only the
   * panel applied LAST, so during a slot swap the older observer had no store
   * owner. Read only imperatively, so a plain `Set` (see `triggerEls`). */
  // eslint-disable-next-line svelte/prefer-svelte-reactivity
  const observerReleases = new Set<() => void>();

  // Teardown latch, the shared `createLatch` — every store in this family has
  // one. Without it, `destroy()` cleared the registries but left `setSlot` /
  // `toggleMenu` / `openMenuForced` / `panelAction` live, so a host on the
  // `internals` seam could drive a trigger post-teardown and repopulate the slot
  // with both hook arrays empty: find's `afterClosed`, the bubble's link-form
  // reset and the host's `onfindopenchange` mirror all stopped firing SILENTLY.
  const latch = createLatch();

  /** The panel family's announcement channel, read by ONE always-mounted region
   * in `Editor.svelte` — hoisted out of the panels because a region that mounts
   * with its panel announces nothing for a panel that opened in that state. The
   * `''`-then-message pair (through the shared `live-message` channel) lets the
   * same sentence speak twice, since a live region only speaks a text CHANGE. */
  // The blank-then-write channel is shared with the bubble
  // (`state/live-message.svelte.ts`); `announce` keeps its local name because
  // every panel surface calls it.
  const live = createLiveMessage();
  const announce = live.announce;

  // Open/close choreography hooks. `openMenu`/`closeMenu` stay the single
  // slot authority; the hooks let domain states (find, the bubble's link form)
  // react without Editor.svelte $effects watching `openMenu`. Registrations
  // accumulate (find, the bubble and the editor each own their concern); dispatch
  // iterates in registration order. Called AFTER the slot is set/cleared.
  // onOpen fires only for open transitions (not re-opens of the same
  // panel); onClose gets the id of the menu that was closed.
  const openHooks: ((id: MenuId) => void)[] = [];
  const closeHooks: ((id: MenuId) => void)[] = [];

  /** The one slot write: set id+trigger, drop the stale panel el, run the
   * displaced-close then open hooks in registration order. Both toggleMenu
   * and openMenuForced land here. */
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

  /**
   * Iterate a SNAPSHOT of the hook list, guarding each call — the contract
   * `docs/editor.md` states, in one place so a fourth dispatch site does not
   * re-type both halves.
   *
   * The snapshot is load-bearing: a hook that registers or disposes another
   * (`shell.ts`'s own teardown does) would otherwise mutate the array
   * mid-iteration and skip a hook. The guard is the other half: one hook
   * throwing must not starve the rest.
   */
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

  // Force-open for keyboard paths (Ctrl/Cmd+F → find) that must open — and
  // re-seed/re-focus — even when the panel is already open, unlike
  // toggleMenu's close-on-second-click. Always fires onOpen.
  function openMenuForced(id: MenuId, triggerEl: HTMLElement | null) {
    setSlot(id, triggerEl, openMenu === id ? null : openMenu);
  }

  function closeMenu() {
    // Latched like every other entry point. Post-teardown this is already a
    // no-op in practice (the slot is null and the hook registries are empty),
    // but the latch is the stated invariant, not the observations that happen
    // to hold — `destroy()` itself calls this BEFORE closing the latch, which
    // is why the guard does not strand its own final close. Deliberately not
    // guarded like `setSlot`: a close is safe to repeat, and a host's
    // teardown sequence must not depend on which close it called first.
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

  // Register choreography hooks. Multiple registrations accumulate — each
  // domain state owns its own reaction (find seeds/focuses, the bubble's link
  // form seeds/focuses, the editor mirrors host callbacks). Returns an
  // unsubscribe so a remounted host can cleanly detach without leaking.
  function setPanelHooks(hooks: { onOpen?: (id: MenuId) => void; onClose?: (id: MenuId) => void }) {
    // Refuse after teardown. This is the one registration a rewiring host can
    // make post-destroy (the shell wires its own during construction, but a host
    // rewiring a surface can add one later), and without this it pushed into
    // registries `destroy()` had just emptied: the hook was silently dead and
    // its disposer spliced from an array nothing dispatches.
    if (!latch.guard()) return () => {};
    if (hooks.onOpen) openHooks.push(hooks.onOpen);
    if (hooks.onClose) closeHooks.push(hooks.onClose);
    // The returned disposer is for a caller that wants to detach EARLY. There
    // is deliberately no second list of disposers here to make "forgetting it"
    // harmless: `destroy()` empties both registries directly, so a registration
    // whose disposer was dropped IS released by teardown.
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

  // use:trigger — remember trigger buttons for keyboard-opened panels.
  //
  // A PLAIN `Map`, deliberately not a `SvelteMap` (hence the disable): the rule
  // is right by default and wrong here. `getTrigger` is read from two imperative
  // keydown handlers in `mount-editor.ts`, never from a template, a `$derived`
  // or an effect — and `set` runs from a Svelte action body, outside any
  // tracking context — so a `SvelteMap` would build a source per key and fire
  // version notifications with nothing to invalidate. (Contrast
  // `state/upload.svelte.ts`, whose lease map IS read by a `$derived`.)
  // eslint-disable-next-line svelte/prefer-svelte-reactivity
  const triggerEls = new Map<MenuId, HTMLElement>();

  const triggerAction: Action<HTMLElement, MenuId> = (el, id) => {
    // Latched like `panelAction`: an action applied after `destroy()` would
    // otherwise re-populate the map `destroy()` just cleared, and the store
    // would hand back a node it believes it owns — `getTrigger` and
    // `getFindTrigger` would anchor a panel to an element nothing can reach.
    if (!latch.guard()) return;
    let currentId = id;
    triggerEls.set(currentId, el);
    return {
      update: (next: MenuId) => {
        // Latched like the setup above: an action's `update` runs when its
        // id prop changes, and a host on the `internals` seam can change it
        // after `destroy()` — which emptied this map and would otherwise get
        // a fresh entry, the exact repopulation the setup guard prevents.
        if (!latch.guard()) return;
        if (triggerEls.get(currentId) === el) triggerEls.delete(currentId);
        currentId = next;
        triggerEls.set(currentId, el);
      },
      destroy: () => {
        if (triggerEls.get(currentId) === el) triggerEls.delete(currentId);
      },
    };
  };

  function getTrigger(id: MenuId): HTMLElement | null {
    const el = triggerEls.get(id) ?? null;
    if (el && isDetached(el)) {
      triggerEls.delete(id);
      return null;
    }
    return el;
  }

  function getFindTrigger(): HTMLElement | null {
    return getTrigger("find");
  }

  // use:panel — position a freshly-rendered panel under its trigger. The
  // menu id is not needed: the slot (openMenu) already carries it.
  // Repositions on content-size change (palette swap, font load) via
  // ResizeObserver so the anchor never drifts.
  function panelAction(el: HTMLDivElement) {
    // Latched like `setSlot`: an action applied after `destroy()` would
    // otherwise adopt the element AND install the `ResizeObserver` below,
    // which nothing can release because teardown has already run.
    if (!latch.guard()) return;
    openPanelEl = el;
    positionPanel(el);
    // `observeSize` rather than an inline observer: the identity check and the
    // release are one binding, and an action's `destroy` is a separate statement
    // from its setup — the shape where an observer is left watching a node the
    // slot no longer points at.
    const release = observeSize(el, (observed) => {
      if (openPanelEl === observed) positionPanel(observed);
    });
    // …and the release is ALSO owned by the STORE: the action's `destroy` runs
    // when the ELEMENT unmounts, while a host on the `internals` seam can destroy
    // the store with the element still mounted, leaving the observer (and its
    // closure) outliving the store. One release, two owners — `observeSize`'s
    // release is already idempotent.
    observerReleases.add(release);
    return {
      destroy: () => {
        release();
        observerReleases.delete(release);
        if (openPanelEl === el) openPanelEl = null;
      },
    };
  }

  /** Re-adopt an element a slot change left mounted: `setSlot` drops it, but a
   * swap to the SAME component keeps the node (so `panelAction` does not
   * re-run), leaving the panel unpositioned and its roving container null. See
   * editor-shell.md §"Write protection". Position only; the observer is live. */
  function adoptPanelEl(el: HTMLDivElement) {
    if (!latch.guard()) return;
    openPanelEl = el;
    positionPanel(el);
  }

  function positionPanel(el: HTMLDivElement) {
    const anchor = openTriggerEl;
    const id = openMenu;
    // Unanchored open (openMenuForced('find', null)): pin to the
    // viewport default margin instead of rendering at the CSS top-left.
    if (!id) return;
    // ONE snapshot per pass. `getViewport()` re-reads window.visualViewport
    // and re-rounds every call, so three calls could disagree mid
    // keyboard-animation — a panel clamped against one width and placed
    // against another.
    const viewport = getViewport();
    if (!anchor) {
      el.style.left = `${viewport.width > PANEL_UNANCHORED_BREAKPOINT_PX ? PANEL_UNANCHORED_MARGIN_WIDE_PX : PANEL_UNANCHORED_MARGIN_NARROW_PX}px`;
      el.style.top = `${headerH() + PANEL_UNANCHORED_TOP_OFFSET_PX}px`;
      return;
    }
    // ONE layout read per pass, in ONE clean batch, and always BEFORE any
    // style write. Reading `offsetWidth`/`offsetHeight` after assigning
    // `style.left` is a write→read inversion: the browser must flush style
    // and layout synchronously to answer the read, so every scroll frame
    // and every ResizeObserver tick paid a forced layout of the panel —
    // immediately after the coalescer was added specifically to stop
    // redundant reposition work. `position: fixed` makes the box
    // position-independent, so a single clean read gives the same numbers.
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
    // Tab, above the typing guard for the same reason Escape is handled
    // separately: the guard is about ARROWS, not dismissal. The dismissal is
    // `handleDismissKeys` (so Tab also gets its IME exemption); no refocus and
    // no preventDefault, because the browser is already moving focus forward,
    // and the close stays scoped because a keydown can arrive a frame after
    // the slot changed hands.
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
    // Escape always closes (even from inputs — the find bar's own inputs
    // stopPropagation their own Escape first, so this is the fallback for
    // every other panel input). All other keys skip while typing.
    if (e.key === "Escape") {
      // Owned by floating surfaces first: preventDefault so the
      // wrapper/document handler in mount-editor skips its own
      // bubble.close + closeMenu instead of double-closing.
      e.preventDefault();
      // Dialogs refocus in their own close hooks; every other panel
      // follows the shared contract (close + refocus trigger).
      const trigger = openTriggerEl;
      const closing = openMenu;
      // Scoped, not a bare `closeMenu()`: a keydown can arrive in the
      // frame after the slot changed hands (Svelte unmounts the displaced
      // panel asynchronously), and an unscoped close would shut whatever
      // panel owns the slot.
      if (closing) {
        claimEscape(e);
        closeIfMenu(closing);
      }
      if (closing && !PANEL_TRAITS[closing].dialog) trigger?.focus();
      return;
    }
    // Skip while typing in editable fields — shared predicate with the
    // mount keydown (see `isTypingTarget` in roving.ts), so new
    // contenteditable flavors cannot drift between the two sites.
    //
    // COMPOSED: a delegated keydown sees the shadow HOST, so `isTypingTarget`
    // missed the panel's own field and the roving path ate its arrow keys.
    const t = composedElementFromEvent(e);
    if (isTypingTarget(t)) return;
    // Same scoping for the roving path: capture the owner now and only
    // close if it still holds the slot when the key resolves.
    const owner = openMenu;
    handleMenuKeys(e, {
      container: openPanelEl,
      itemSelector: PANEL_ROVE_SELECTOR,
      // The surface's own axis, declared next to its `role` in the markup
      // (`PanelShell`'s `arrows` prop) and threaded here. `'vertical'` is
      // right for a list-shaped panel; it is WRONG for the swatch palettes,
      // which are a `flex-wrap` ROW carrying `role="menu"` — so
      // ArrowLeft/ArrowRight were neither consumed nor acted on there while
      // ArrowUp/ArrowDown stepped along a horizontal strip, inverting the
      // spatial mapping ARIA expects. A menu must be navigable on all four
      // arrows in its orientation.
      arrows,
      close: () => {
        if (owner) closeIfMenu(owner);
      },
      trigger: openTriggerEl,
    });
  }

  /** Announce only if no panel has OPENED since `epoch` was taken — the
   * close-then-settle rule `MenuPanel` and the shell's palette pick both need
   * (the epoch moves on opens, not closes, so a plain close still speaks).
   * `ContextBubble`'s gate is anchor identity, a different question. */
  function announceIfOpen(epoch: number, message: string): void {
    if (openEpoch !== epoch) return;
    announce(message);
  }

  /** Close the slot only if `id` still owns it AND no panel has OPENED since
   * `epoch` was taken — the close half of {@link announceIfOpen}'s rule.
   *
   * `closeIfMenu(id)` alone is not enough for a continuation that outlives its
   * press: a host action settling across a reopen of the SAME menu passes the
   * id check and then shuts the panel the user has just opened. The epoch is
   * the ticket that says "this continuation's surface is still the one on
   * screen", and it moves on opens only — so a close followed by a settle
   * still closes, which is the normal path. */
  function closeIfOpen(epoch: number, id: MenuId): boolean {
    if (openEpoch !== epoch) return false;
    return closeIfMenu(id);
  }

  // Read-only slot access: every write goes through toggleMenu /
  // openMenuForced / closeMenu / closeIfMenu so the open/close hooks and
  // slot invariants can't be bypassed (openPanelEl is set by use:panel).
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
    getFindTrigger,
    getTrigger,
    toggleMenu,
    openMenuForced,
    closeMenu,
    closeIfMenu,
    setPanelHooks,
    triggerAction,
    panelAction,
    adoptPanelEl,
    repositionPanels,
    panelKeys,
    /** Idempotent teardown of the same resources every state in this family
     * holds, and it CLOSES the slot through `closeMenu()` on its way out, so a
     * host that tears down without a prior `closeMenu()` still gets its
     * `onClose` choreography. */
    destroy() {
      // Through `closeMenu`, not by hand: a hand-written reset cannot dispatch
      // `closeHooks` if the registry is emptied first, so the shipped path would
      // depend on `shell.ts` calling `closeMenu()` before teardown — an
      // ordering enforced by prose across two files, where skipping it fails
      // silently. The ORDER is the load-bearing half.
      closeMenu();
      openHooks.length = 0;
      closeHooks.length = 0;
      triggerEls.clear();
      // The observers the store installed. Each action's `destroy` releases its
      // own when the element unmounts, but the store can be destroyed while
      // elements are still mounted — and `observeSize`'s release is idempotent,
      // so the two owners can both call it.
      for (const release of observerReleases) release();
      observerReleases.clear();
      // Drops the queued repaint and blanks the region (`live-message`), so a
      // torn-down panel cannot leave a sentence armed against a region that
      // outlives it.
      live.destroy();
      // Last, so the `closeMenu()` above still dispatches.
      latch.close();
    },
  };
}

export type PanelState = ReturnType<typeof createPanelState>;
