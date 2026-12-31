// Opens the bubble for a link or an image the pointer rests on, and closes it a moment after the
// pointer has left. No runes here. See docs/details/editor-bubbles-hover.md §The hover tracker.

import type { ActiveMenus } from "../menu-config";
import { hoverShowDelayMs, sectionOpensOnHover } from "../menu-config";
import {
  composedElementFromEvent,
  elementFromPointFor,
  eventInsideContainer,
  isDetached,
} from "../dom";
import { resolveBubbleTarget } from "../editor-dom";
import { HOVER_CLOSE_GRACE_MS } from "../placement";
import { createLatch, createTimeout } from "./defer";
import { createRafCoalescer } from "./raf-coalesce";
import type { OpenBubble } from "./bubble-geometry";

export function createHoverTracker(opts: {
  /** Resolved menu config (never undefined). */
  getMenus: () => ActiveMenus;
  getContainerEl: () => HTMLElement | null | undefined;
  isFormOpen?: () => boolean;
  /** Current bubble, if any — grace-close applies to link/image menus only. */
  getMenu: () => OpenBubble | null;
  /** The bubble's DOM element (a pointer over the menu counts as "on it"). */
  getMenuEl: () => HTMLDivElement | null;
  /** Open the bubble for a link/image (after the config's showDelay). */
  openMenu: (type: "link" | "image", el: HTMLElement) => void;
  closeMenu: () => void;
  /** Re-evaluate the bubble after a grace close (a selection may still own it). */
  refresh: () => void;
}) {
  const hoverTimer = createTimeout();
  const closeGraceTimer = createTimeout();
  /** One hit test per frame, because it forces a layout. */
  const graceProbe = createRafCoalescer();
  /** The element the open timer is armed against. OUTLIVES the timer on
   * purpose — see the comment at the arming site. */
  let hoverTargetEl: HTMLElement | null = null;
  let lastPointer = { x: 0, y: 0 };
  const latch = createLatch();

  /**
   * What is under the pointer, or `null` without a layout: opening then goes ahead, and closing
   * counts it as "not on the menu". Through the container, because a link inside a shadow root is
   * found only from there.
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

  // Start the timer for the link or image under the pointer. Not during a drag, with a form open or
  // outside the editor.
  function trackHoverTarget(
    t: Element | null | undefined,
    containerEl: HTMLElement | null | undefined,
    e: PointerEvent,
  ) {
    // Touch has no hover, and a scroll would open the bubble. A tap has its own way.
    if (e.pointerType === "touch") {
      clearHover();
      return;
    }
    if (!t || isFormOpen() || !containerEl?.contains(t) || e.buttons !== 0) {
      clearHover();
      return;
    }
    // Only a position that passed the guards.
    lastPointer = { x: e.clientX, y: e.clientY };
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
          // An open that was stopped releases the target, or its link could not be hovered again.
          // One that SUCCEEDED keeps it, or it would open again and again.
          if (isFormOpen()) return clearHover();
          const currentMenus = opts.getMenus();
          if (!currentMenus.enabled || !sectionOpensOnHover(currentMenus[target.type]))
            return clearHover();
          if (typeof document !== "undefined" && isDetached(el)) return clearHover();
          // The pointer has gone elsewhere in the meantime.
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

  // Close, after a delay, once the pointer is off the menu, its anchor and an open panel. The delay
  // covers the gap between them.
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
    // Read now: the event has lost its path a frame later, and inside a shadow root only the HOST
    // would be left.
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
    // Free, and usually the answer. The hit test forces a layout.
    if (inside(eventUnder)) return;
    // The hit test keeps the NEGATIVE answer, where it is the authority.
    if (inside(hitTest(x, y))) return;
    closeGraceTimer.set(() => {
      opts.closeMenu();
      opts.refresh();
    }, HOVER_CLOSE_GRACE_MS);
  }

  function onWindowPointerMove(e: PointerEvent, openPanelEl?: HTMLDivElement | null) {
    if (!latch.guard()) return;
    // The cheap test first: this sees every move on the page. Only for opening, since a move OFF
    // the menu is what closes it.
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

  /** Stop both timers, and stay usable. */
  function clearTimers() {
    clearHover();
    closeGraceTimer.clear();
    // A probe queued by a pointermove that arrived before the close would
    // otherwise arm a fresh grace timer for a menu that is already gone.
    graceProbe.cancel();
  }

  /**
   * What a timer is about to open, or `null`. Also `null` while it fires, which tells "about to
   * open" from "opened".
   */
  function pendingTarget(): HTMLElement | null {
    return hoverTimer.pending ? hoverTargetEl : null;
  }

  // A teardown entry point like every other factory here: it owns two timers. Latches
  // as well as clearing, matching `tooltip.destroy()`. Idempotent.
  function destroy() {
    // Before the releases, so that a late move cannot start a timer again.
    latch.close();
    hoverTimer.destroy();
    closeGraceTimer.destroy();
    graceProbe.destroy();
    // Or the node would live as long as this tracker.
    hoverTargetEl = null;
  }

  return {
    onWindowPointerMove,
    clearTimers,
    pendingTarget,
    /**
     * Only the open that is coming: `clearTimers` would also stop the close of the menu that is
     * there.
     */
    cancelPendingOpen: clearHover,
    destroy,
  };
}
