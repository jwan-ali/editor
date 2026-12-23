// Hover tracking for the editor's context bubble — extracted from
// context-menu.svelte.ts so the bubble state owns bubble geometry while this
// module owns the pointer choreography: arming the hover-open timer for the
// link/image under the pointer, and the grace close once a hover menu is
// open. Same injected-getter idiom as the runes states (testable without a
// mounted editor); plain `.ts` semantics — NO runes, so this file is
// deliberately named `hover.ts` and not `hover.svelte.ts`.
//
// On the extension itself: `.svelte.ts` is what the Svelte compiler processes,
// so a file that USES runes must carry it. It is not a declaration that runes
// are present — `shell.svelte.ts` is also a plain module today and keeps the
// extension. The useful reading is the one-way version: no runes is fine either
// way, runes are fine only with it.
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
  // from exactly one place — `clearHover` and `clearGrace` — and those two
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
  // Teardown latch. `createHoverTracker` is a supported rewire seam
  // (`internals.ts`), and `onWindowPointerMove` stays reachable on the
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

  function clearHover() {
    hoverTimer.clear();
    hoverTargetEl = null;
  }

  function clearGrace() {
    closeGraceTimer.clear();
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
          // The TIMER drops itself on fire; `hoverTargetEl` is
          // deliberately NOT cleared on a SUCCESSFUL fire (as `clearHover`
          // does), or the very next pointermove over this same link re-arms
          // and re-fires `openMenu` — a forced layout plus a fresh `setMenu`
          // object identity, re-rendering the whole bubble — every
          // `showDelay` for as long as it stayed there. The target is
          // released by `clearHover` when the pointer leaves, by
          // `clearTimers` when the bubble closes, and when the target is
          // replaced.
          //
          // **Every ABORTED fire has to release it too, and that is the half
          // the rule above is easy to over-read as covering.** The timer is
          // gone once it fires, so a return below leaves `hoverTargetEl`
          // pointing at an element nothing will ever act on again: the next
          // pointermove over the SAME link fails the `hoverTargetEl !== el`
          // test, never re-arms, and the hover-open is dead until the
          // pointer leaves the link entirely. The `isFormOpen()` arm is the
          // easiest to hit — click a link, close its form with Escape, and
          // the link is un-hoverable from then on. One `abort()` on the way
          // out keeps every arm reading the same question.
          const abort = () => {
            clearHover();
            return;
          };
          if (isFormOpen()) return abort();
          const currentMenus = opts.getMenus();
          if (!currentMenus.enabled || !sectionOpensOnHover(currentMenus[target.type]))
            return abort();
          if (typeof document !== "undefined" && isDetached(el)) return abort();
          // Pointer demonstrably elsewhere — suppress the flash.
          // (Containment counts as "on it". jsdom has no
          // layout — fall through to open on throw/null.)
          const under = hitTest(lastPointer.x, lastPointer.y);
          if (under && under !== el && !el.contains(under)) return abort();
          opts.openMenu(target.type, el);
        }, showDelay);
      }
    } else {
      clearHover();
    }
  }

  // Grace close: an open link/image hover menu stays open only while the
  // pointer is over the menu, its anchor or an open panel — with a grace
  // period for the gap between them.
  function graceCloseHoverMenu(
    e: PointerEvent,
    openPanelEl: HTMLDivElement | null,
    under?: Element | null,
  ) {
    // The two cheap questions first, both answered WITHOUT touching layout.
    // `hitTest` below is a `document.elementFromPoint` — a layout-flushing
    // read — and this listener is on `window`, so it saw one per pointermove
    // anywhere on the page for as long as a link/image bubble was open (the
    // state you are in whenever the pointer is resting on a link, which is
    // exactly when this runs). `doc-listeners.ts` asserts the window
    // pointermove is deliberately uncoalesced because "their own guards
    // already make them cheap" — this guard was the one that was not.
    const menu = opts.getMenu();
    if (!menu || (menu.type !== "link" && menu.type !== "image")) return;
    // The link form opening cancels any pending grace-close: the timer
    // below would otherwise kill the newborn form via closeMenu.
    if (isFormOpen()) {
      clearGrace();
      return;
    }
    const menus = opts.getMenus();
    if (!menus.enabled) {
      clearGrace();
      opts.closeMenu();
      return;
    }
    // ONE decision per frame. `clearTimers` (called whenever a menu closes)
    // and the teardown both cancel the pending frame, so a deferred probe
    // cannot arm a timer against a closed or destroyed store.
    //
    // A frame of latency is free here: this decision exists to start a
    // `HOVER_CLOSE_GRACE_MS` (120 ms) timer, so moving the probe ~16 ms
    // later cannot outrun the thing it is protecting. What is NOT free is
    // the event, and `composedPath()` is the reason: it is only populated
    // while the event is IN FLIGHT, so a probe that captured `e` and walked
    // it a frame later got an empty path and fell through to `e.target` —
    // which a window-bound listener sees RETARGETED to the shadow HOST. On
    // the shadow-root topology `elementFromPointFor` above exists to
    // support, `menuEl.contains(host)` is false, and the bubble closed 120 ms
    // later with the pointer still resting on it. So the composed element is
    // RESOLVED HERE, while the event is still live, and only the coordinates
    // and the layout probe (the expensive half, and a pure function of the
    // coordinates) are deferred to the frame.
    // Resolved by the caller when it already has the answer: `onWindowPointerMove`
    // needs the same composed element for `trackHoverTarget`, and paying
    // `composedPath()` twice per pointermove for one answer was the
    // duplication. The fallback still resolves HERE, which is the only
    // correct moment — `composedPath()` is populated only while the event is
    // in flight.
    const eventUnder = under === undefined ? composedElementFromEvent(e) : under;
    // `reschedule`, not `schedule`: the probe must judge the FRAME's
    // coordinates, not the first pointermove's. `schedule` is first-wins —
    // every later pointermove in the frame is dropped — so the queued probe
    // would carry the frame's FIRST coordinates, and a pointer that crossed
    // onto the bubble later in the same frame would be judged "not inside",
    // arming the 120 ms grace timer, and the bubble would close 120 ms later
    // WITH THE POINTER STILL RESTING ON IT. The comment above says the
    // coordinates are deferred to the frame; `reschedule` is what makes that
    // true. `raf-coalesce.ts` documents it as the latest-wins counterpart,
    // and `find.svelte.ts` already uses it for the same reason.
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
    const menu = opts.getMenu();
    if (!menu || (menu.type !== "link" && menu.type !== "image")) return;
    if (isFormOpen()) {
      clearGrace();
      return;
    }
    const menuEl = opts.getMenuEl();
    // The 3-way containment check, written once and asked twice below.
    const inside = (node: Element | null) =>
      Boolean(
        node && (menuEl?.contains(node) || menu.el.contains(node) || openPanelEl?.contains(node)),
      );
    clearGrace();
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
    // The cheap gate FIRST, before `composedElementFromEvent`.
    //
    // This listener is on `window`, so it sees every pointermove on the page.
    // `composedElementFromEvent` allocates a `composedPath()` array and then
    // walks it with `closest` selectors, and `trackHoverTarget` rejects the
    // result with `containerEl.contains(t)` a few lines below — so without this
    // gate, moving the mouse anywhere outside the editor paid a path allocation
    // plus two `closest` walks per event, twice over (this tracker and
    // `TableHandles`' own window listener).
    //
    // `eventInsideContainer`, not a bare `contains(e.target)`: a window-bound
    // listener sees a RETARGETED target inside a shadow root, and the container
    // is in that root. See its docstring.
    //
    // Soundness — for the OPEN path only. Retargeting moves the target across a
    // shadow boundary and the composed read resolves it back, so nothing that
    // `trackHoverTarget` would have acted on is lost.
    //
    // The CLOSE half is a different question and the gate must NOT answer it,
    // which is why this falls through to `graceCloseHoverMenu` instead of
    // returning: a hover-opened bubble is open precisely because the pointer IS
    // on the card, so a move off the card is the clearest possible "not on it"
    // signal. Skipping it strands the bubble until a click, Escape or scroll.
    const containerEl = opts.getContainerEl();
    if (containerEl && !eventInsideContainer(containerEl, e)) {
      // A pointer that LEFT the container must drop its armed open timer,
      // or a bubble opens for a target the pointer abandoned.
      clearHover();
      graceCloseHoverMenu(e, openPanelEl ?? null);
      return;
    }
    // ONE composed read for the two consumers below. The event is still in
    // flight here, so this is the moment the path exists; resolving again
    // inside `graceCloseHoverMenu` was a second `composedPath()` allocation
    // and two more `closest` walks for the same element.
    const under = composedElementFromEvent(e);
    trackHoverTarget(under, containerEl, e);
    graceCloseHoverMenu(e, openPanelEl ?? null, under);
  }

  /** Drop both pending timers but stay usable: the tracker's normal
   * "stop arming for now" verb, used whenever a menu closes or its target
   * is replaced. */
  function clearTimers() {
    clearHover();
    clearGrace();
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

  /**
   * Cancel the ARMED open, and release the element it was armed for.
   *
   * `clearTimers` is the wrong verb here: it also drops the grace timer and
   * the queued probe, which belong to a menu that is still open. This one is
   * for the case where a menu opened for something ELSE — the armed open
   * would then REPLACE that menu when it fired, so it has to be dropped AND
   * its element released. Releasing the element matters: the next
   * pointermove over it fails the `hoverTargetEl !== el` test otherwise, and
   * the hover-open stays dead until the pointer leaves the element
   * entirely.
   */
  function cancelPendingOpen() {
    clearHover();
  }

  // `createHoverTracker` is a supported rewire seam (see `internals.ts`), so
  // it needs a teardown entry point like every other factory here — it owns
  // two timers and `clearTimers` alone reads as an internal detail. Latches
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
    // `clearHover()` + `clearGrace()`, and both timers' `destroy()` already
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

  return { onWindowPointerMove, clearTimers, pendingTarget, cancelPendingOpen, destroy };
}

export type HoverTracker = ReturnType<typeof createHoverTracker>;
