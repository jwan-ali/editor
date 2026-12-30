// Window/document listener bundle for Editor.svelte — separate from onMount/
// onDestroy so the symmetric add/remove pairs live in one place instead of two
// mirrored blocks that have to be kept in sync by hand. Every handler delegates
// to the state stores; the factory takes the stores directly, same
// injected-getter idiom as the state modules, so tests can drive it without a
// mounted editor.

import type { BubbleState } from "./state/bubble.svelte";
import type { PanelState } from "./state/panel.svelte";
import type { TooltipState } from "./state/tooltip.svelte";
import { composedElementFromEvent, listenOnVisualViewport } from "./menu-dom";
import { createRafCoalescer } from "./state/raf-coalesce";

/** Everything the listener bundle needs from Editor.svelte's wiring. Not
 * exported: `attachDocListeners` infers it, and nothing names the shape. */
type DocListenerDeps = {
  panel: PanelState;
  /** The selection, link and image bubble. */
  bubble: BubbleState;
  tooltip: TooltipState;
};

/**
 * Wire the global window/document listeners and return their teardown. All
 * handlers close over the stores; `openPanelEl`/`openTriggerEl` are read at
 * event time so they always track the slot's current state. Call this in the
 * synchronous part of onMount (before the editor's dynamic imports resolve) —
 * the pointer handlers must be live even while the editor is still loading.
 *
 * The scroll/resize bundle (panel + bubble repositioning = rect reads and
 * style writes) is coalesced to one run per frame: capture-phase `scroll`
 * fires for every scroller on the page, and repositioning more than once per
 * frame is invisible anyway. Pointermove is NOT coalesced — the hover-open
 * timer and grace-close logic are event-sequence-sensitive.
 */
export function attachDocListeners({ panel, bubble, tooltip }: DocListenerDeps): () => void {
  // The tip floats outside the surface it describes: the pointer on it has left nothing.
  const onPointerMove = (e: PointerEvent) => {
    if (!tooltip.holds(e)) bubble.onWindowPointerMove(e, panel.openPanelEl);
  };
  const onPointerDown = (e: PointerEvent) => {
    if (tooltip.holds(e)) return;
    tooltip.onDocPointerDown(e);
    const { openPanelEl, openTriggerEl } = panel;
    if (openPanelEl) {
      // A press in the open panel, or on the button that toggles it, is the panel's own.
      const target = composedElementFromEvent(e);
      if (openPanelEl.contains(target) || openTriggerEl?.contains(target)) return;
      panel.closeMenu();
    }
    bubble.onDocPointerDown(e);
  };
  const onPointerUp = () => bubble.onDocPointerUp();
  const onScrollOrResize = () => {
    bubble.reposition();
    panel.repositionPanels();
    tooltip.hideTip();
  };

  // rAF coalescing: the trailing (post-scroll) frame decides the final
  // placement, so coalescing is purely a win. Detach cancels a pending run,
  // matching the module's "unmount = everything stops" contract (same as
  // find.destroy()'s rAF cancel).
  const coalescer = createRafCoalescer();
  const onScrollOrResizeCoalesced = () => coalescer.schedule(onScrollOrResize);

  // ONE `AbortController` for the whole bundle. The reason to prefer it is
  // not brevity — it is that a hand-written add/remove pair has nothing
  // stopping the two halves from disagreeing. The concrete hazard is the
  // OPTIONS: removal matches on `capture` only, so a `pointerdown` added
  // with `{ passive: true }` has to be removed with no options at all, while
  // `pointerup`/`pointercancel` have to repeat `{ capture: true }` in both
  // halves. With a signal, the two halves are the same statement and the
  // options are written once.
  //
  // `capture` is still passed where the listener needs the capture PHASE,
  // which is not the same thing as the abort wiring and does not merge with
  // it.
  const teardown = new AbortController();
  const { signal } = teardown;

  // The visual-viewport half is `listenOnVisualViewport`, which owns the
  // capture AND the release from the same object. Re-reading
  // `window.visualViewport` at teardown (minutes or navigations later) can
  // target a different object, and the removals would then silently miss —
  // leaking both listeners for the life of the page, so a retired editor kept
  // repositioning panels on every scroll. `releaseViewport` closes over the
  // captured object, so the two halves cannot drift; the signal joins it to the
  // rest of the bundle, and the early release is still there for a caller that
  // needs to stop this half before the surface unmounts.
  const releaseViewport = listenOnVisualViewport(onScrollOrResizeCoalesced, undefined, signal);

  window.addEventListener("scroll", onScrollOrResizeCoalesced, { capture: true, signal });
  window.addEventListener("resize", onScrollOrResizeCoalesced, { signal });
  window.addEventListener("pointermove", onPointerMove, { passive: true, signal });
  // Never `preventDefault`s — passive so it never blocks the scroll pipeline.
  document.addEventListener("pointerdown", onPointerDown, { passive: true, signal });
  document.addEventListener("pointerup", onPointerUp, { capture: true, signal });
  document.addEventListener("pointercancel", onPointerUp, { capture: true, signal });
  document.addEventListener("pointerover", tooltip.onDocPointerOver, { signal });
  // Captured, so the tip's claim on Escape is made before a kit dialog's own
  // `document` listener reads it, also one added before the editor mounted. The tip never prevents
  // a default or stops propagation, so a panel beneath it still closes on the
  // same press.
  document.addEventListener("keydown", tooltip.onDocKeyDown, { capture: true, signal });
  document.addEventListener("focusin", tooltip.onDocFocusIn, { signal });
  document.addEventListener("focusout", tooltip.onDocFocusOut, { signal });

  return () => {
    // Order matters only in that the coalescer's latch has to be set before
    // anything can schedule a frame, and `abort()` is synchronous — so it
    // releases all ten plus the viewport pair, and `releaseViewport` is then
    // a no-op by its own idempotence rather than a second mechanism.
    coalescer.destroy();
    teardown.abort();
    releaseViewport();
  };
}
