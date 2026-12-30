// Hover tracking for the editor's context bubble — extracted from
// context-menu.svelte.ts so the bubble state owns bubble geometry while this
// module owns the pointer choreography: arming the hover-open timer for the
// link/image under the pointer, and the grace close once a hover menu is
// open. Same injected-getter idiom as the runes states (testable without a
// mounted editor); plain `.ts` semantics — NO runes, so this file is
// deliberately named `hover.ts` and not `hover.svelte.ts`.
//
// On the extension itself: `.svelte.ts` is what the Svelte compiler processes,
// so a file that USES runes must carry it, and one without runes does not.
// `shell.ts` is plain for the same reason.
//
// See docs/details/editor-bubbles.md §The hover tracker.

import type { EditorMenusConfig } from "../editor-menus";
import { hoverShowDelayMs, sectionOpensOnHover } from "../editor-menus";
import {
  composedElementFromEvent,
  elementFromPointFor,
  eventInsideContainer,
  isDetached,
  resolveBubbleTarget,
} from "../menu-dom";
import { HOVER_CLOSE_GRACE_MS } from "../placement";
import { createLatch, createTimeout } from "./defer";
import { createRafCoalescer } from "./raf-coalesce";
import type { ContextMenuTarget } from "./context-menu.svelte";

export function createHoverTracker(opts: {
  /** Resolved menu config (never undefined). */
  getMenus: () => EditorMenusConfig;
  getContainerEl: () => HTMLElement | null | undefined;
  isFormOpen?: () => boolean;
  /** Current bubble, if any — grace-close applies to link/image menus only. */
  getMenu: () => ContextMenuTarget | null;
  /** The bubble's DOM element (a pointer over the menu counts as "on it"). */
  getMenuEl: () => HTMLDivElement | null;
  /** Open the bubble for a link/image (after the config's showDelay). */
  openMenu: (type: "link" | "image", el: HTMLElement) => void;
  closeMenu: () => void;
  /** Re-evaluate the bubble after a grace close (a selection may still own it). */
  refresh: () => void;
}) {
  // `createTimeout`, not a bare id, for the reason its module states: the
  // handle owns the teardown verb (`clear` vs `destroy`), so a raw
  // "clearTimeout(id); id = undefined" pair at a call site is the second
  // spelling of the clearing discipline. Each of the two below is cleared
  // from `clearHover`, `closableMenu` and `clearTimers`, and those
  // are the only callers of `.clear()` in the file.
  const hoverTimer = createTimeout();
  const closeGraceTimer = createTimeout();
  /** Collapses the grace-close's layout-flushing hit test to one per frame. The
   * window pointermove is deliberately uncoalesced (`doc-listeners.ts`), and this
   * is the probe that made that a per-frame layout read. Cancelled by
   * `clearTimers` and by `destroy`, so a deferred probe cannot arm a timer
   * against a menu that has already closed. */
  const graceProbe = createRafCoalescer();
  /** The element the open timer is armed against. OUTLIVES the timer on
   * purpose — see the comment at the arming site. */
  let hoverTargetEl: HTMLElement | null = null;
  let lastPointer = { x: 0, y: 0 };
  // Teardown latch: `onWindowPointerMove` stays reachable on the
  // returned object after `destroy()` — without the latch, one more move
  // re-arms both timers and the hover-open callback then drives
  // `openContextMenu`/`closeMenu` on a destroyed bubble store.
  const latch = createLatch();

  /**
   * What is under the pointer at the tracked position, or `null` when there
   * is no layout to test with. `null` is a real answer here, not a failure:
   * the open path falls through it (a null hit must still open, so jsdom can
   * drive the timers) while the close path treats it as "not on the menu".
   *
   * The container is threaded through rather than hard-coded to `null`: a
   * link inside a shadow root is only hit-testable through that root, and
   * with the ambient document `under` comes back as the shadow HOST — which
   * is not contained by the link, so `el.contains(under)` is false and both
   * callers invert their decision (hover-open suppressed, grace close armed
   * on a bubble the pointer is sitting on).
   */
  function hitTest(x: number, y: number): Element | null {
    return elementFromPointFor(opts.getContainerEl(), x, y);
  }

  function isFormOpen(): boolean {
    return Boolean(opts.isFormOpen?.() ?? false);
  }

  /** Drops the armed open AND releases its element: a kept one fails the `hoverTargetEl !== el`
   * test, so the hover-open would stay dead until the pointer left the link. */
  function clearHover() {
    hoverTimer.clear();
    hoverTargetEl = null;
  }

  // Hover tracking: arm the open timer for the link/image under the pointer.
  // Skipped while a drag is in progress (e.buttons), while the link form is
  // open, or when the pointer is outside the editor container. The target
  // is guarded: pointer events over text nodes (or outside the document)
  // carry targets without `closest` or `contains` operands.
  function trackHoverTarget(
    t: Element | null | undefined,
    containerEl: HTMLElement | null | undefined,
    e: PointerEvent,
  ) {
    // Touch has no hover: a tap scroll can otherwise arm the open timer
    // and flash the bubble after the gesture. Taps still reach the
    // selection bubble / readonly click fallback, which are the touch paths.
    if (e.pointerType === "touch") {
      clearHover();
      return;
    }
    if (!t || isFormOpen() || !containerEl?.contains(t) || e.buttons !== 0) {
      clearHover();
      return;
    }
    // Recorded only for pointers that pass the guards: the fire-time
    // `elementFromPoint(lastPointer)` check must see the tracked
    // position, never a stale drag/outside coordinate.
    lastPointer = { x: e.clientX, y: e.clientY };
    // Same resolver as the press paths in mount-editor.ts, and the same
    // containment scope: a pointer over page chrome must not arm this
    // editor's bubble for the chrome's own links.
    const target = resolveBubbleTarget(t, containerEl);
    const menus = opts.getMenus();
    if (target && menus.enabled && sectionOpensOnHover(menus[target.type])) {
      const { el } = target;
      if (hoverTargetEl !== el) {
        clearHover();
        hoverTargetEl = el;
        // Normalized, not read raw: a non-finite/hostile `showDelay` reaches
        // `setTimeout` as 0, which opens the bubble on contact.
        const showDelay = hoverShowDelayMs(menus);
        hoverTimer.set(() => {
          // A SUCCESSFUL fire keeps `hoverTargetEl`: released, the next pointermove over this
          // link would re-arm and open the bubble again, every `showDelay`. An ABORTED one
          // releases it: kept, the link could not be hovered open until the pointer left it.
          if (isFormOpen()) return clearHover();
          const currentMenus = opts.getMenus();
          if (!currentMenus.enabled || !sectionOpensOnHover(currentMenus[target.type]))
            return clearHover();
          if (typeof document !== "undefined" && isDetached(el)) return clearHover();
          // Pointer demonstrably elsewhere — suppress the flash.
          // (Containment counts as "on it". jsdom has no
          // layout — fall through to open on throw/null.)
          const under = hitTest(lastPointer.x, lastPointer.y);
          if (under && under !== el && !el.contains(under)) return clearHover();
          opts.openMenu(target.type, el);
        }, showDelay);
      }
    } else {
      clearHover();
    }
  }

  /** The open link/image menu a grace close may act on, or `null`. An open form calls the close
   * off: a pending timer would otherwise take the newborn form down with the menu. */
  function closableMenu() {
    const menu = opts.getMenu();
    if (!menu || (menu.type !== "link" && menu.type !== "image")) return null;
    if (isFormOpen()) {
      closeGraceTimer.clear();
      return null;
    }
    return menu;
  }

  // Grace close: an open link/image hover menu stays open only while the
  // pointer is over the menu, its anchor or an open panel — with a grace
  // period for the gap between them.
  function graceCloseHoverMenu(
    e: PointerEvent,
    openPanelEl: HTMLDivElement | null,
    under?: Element | null,
  ) {
    // The cheap questions first: this runs on every pointermove of the page, and `hitTest` below
    // flushes layout.
    if (!closableMenu()) return;
    const menus = opts.getMenus();
    if (!menus.enabled) {
      closeGraceTimer.clear();
      opts.closeMenu();
      return;
    }
    // The composed element is resolved HERE, because `composedPath()` is only populated while the
    // event is in flight: a frame later it falls back to a target retargeted to the shadow HOST,
    // and the bubble would close under a resting pointer. Only the layout probe is deferred, and
    // `clearTimers` and `destroy` cancel it.
    const eventUnder = under === undefined ? composedElementFromEvent(e) : under;
    // `reschedule`, so the probe judges the frame's LAST coordinates: with the first, a pointer
    // that crossed onto the bubble within the frame would still close it.
    graceProbe.reschedule(() => probeGraceClose(e.clientX, e.clientY, eventUnder, openPanelEl));
  }

  function probeGraceClose(
    x: number,
    y: number,
    eventUnder: Element | null,
    openPanelEl: HTMLDivElement | null,
  ) {
    if (!latch.guard()) return;
    // Re-read the menu: the frame may have landed after it closed, and this
    // arm must not call `closeMenu` for a bubble that is already gone.
    const menu = closableMenu();
    if (!menu) return;
    const menuEl = opts.getMenuEl();
    // The 3-way containment check, written once and asked twice below.
    const inside = (node: Element | null) =>
      Boolean(
        node && (menuEl?.contains(node) || menu.el.contains(node) || openPanelEl?.contains(node)),
      );
    closeGraceTimer.clear();
    // **The composed element first, because it is free**: it answers "on the
    // card" for the state this probe lives in, and `hitTest` flushes layout —
    // running it first paid a forced layout per frame for a known answer.
    if (inside(eventUnder)) return;
    // The hit test keeps the NEGATIVE answer, where it is the authority.
    if (inside(hitTest(x, y))) return;
    closeGraceTimer.set(() => {
      opts.closeMenu();
      opts.refresh();
    }, HOVER_CLOSE_GRACE_MS);
  }

  function onWindowPointerMove(e: PointerEvent, openPanelEl?: HTMLDivElement | null) {
    // Teardown latch — `destroy()` below stays reachable on the returned
    // object, and one more pointermove would otherwise re-arm both timers
    // and drive `openContextMenu`/`closeMenu` on a destroyed bubble store.
    if (!latch.guard()) return;
    // The cheap gate FIRST: this sees every pointermove of the page, and the composed read
    // allocates a path. `eventInsideContainer`, not `contains(e.target)`, because a window
    // listener's target is retargeted inside a shadow root. It gates the OPEN path only: a move
    // off the card is what CLOSES a hover bubble.
    const containerEl = opts.getContainerEl();
    if (containerEl && !eventInsideContainer(containerEl, e)) {
      // A pointer that LEFT the container must drop its armed open timer,
      // or a bubble opens for a target the pointer abandoned.
      clearHover();
      graceCloseHoverMenu(e, openPanelEl ?? null);
      return;
    }
    // ONE composed read for the two consumers below.
    const under = composedElementFromEvent(e);
    trackHoverTarget(under, containerEl, e);
    graceCloseHoverMenu(e, openPanelEl ?? null, under);
  }

  /** Drop both pending timers but stay usable: the tracker's normal
   * "stop arming for now" verb, used whenever a menu closes or its target
   * is replaced. */
  function clearTimers() {
    clearHover();
    closeGraceTimer.clear();
    // A probe queued by a pointermove that arrived before the close would
    // otherwise arm a fresh grace timer for a menu that is already gone.
    graceProbe.cancel();
  }

  /**
   * The element the ARMED open is for, or `null` when nothing is armed.
   *
   * `null` while the tracker's own timer is FIRING: `createTimeout` drops
   * the handle before it calls the callback, so a pending open that is
   * already executing does not read as pending. That is what lets the
   * caller tell "the hover is about to open this" from "the hover already
   * opened this".
   */
  function pendingTarget(): HTMLElement | null {
    return hoverTimer.pending ? hoverTargetEl : null;
  }

  // A teardown entry point like every other factory here: it owns two timers. Latches
  // as well as clearing, matching `tooltip.destroy()`. Idempotent.
  function destroy() {
    // `close()` before the releases, not after: the releases are what make
    // this a teardown, and a guard set afterwards would leave the window in
    // which a queued pointermove could re-arm the timers this call is
    // clearing. (The inverse order is `panel.svelte.ts`'s — there the latch
    // is deliberately LAST, because `closeMenu()` dispatches hooks that must
    // still run. Order follows what has to happen, not what the latch wants.)
    latch.close();
    // `destroy`, not `clear`, and NOT `clearTimers()` first: `clearTimers` is
    // both `clear()`s, and both timers' `destroy()` already
    // clears them. `destroy` rather than `clear` because these latch
    // independently, so a callback already queued when teardown ran cannot
    // fire either.
    hoverTimer.destroy();
    closeGraceTimer.destroy();
    graceProbe.destroy();
    // The anchor element, released. It OUTLIVES the timer on purpose (see
    // the declaration), but it must not outlive the TRACKER: the anchor is a
    // DOM node in the editor, and the context-menu store owns this tracker —
    // so a retained anchor keeps that node — and its subtree — alive for the
    // host's lifetime. The sibling stores release their `bind:this` nodes on
    // teardown for exactly this reason.
    hoverTargetEl = null;
  }

  return {
    onWindowPointerMove,
    clearTimers,
    pendingTarget,
    /** Drop the ARMED open alone, for a menu that opened for something ELSE and would be replaced
     * when it fired. Not `clearTimers`, which also drops the grace timer and the queued probe of
     * a menu that is still open. */
    cancelPendingOpen: clearHover,
    destroy,
  };
}
