// Reactive viewport tracking for the module's floating surfaces.
//
// Three surfaces need the viewport as REACTIVE state, because each derives a
// clamped coordinate from it and a `$derived` cannot track a plain function
// call. The subscription, the snapshot and the rAF-coalesced read are one
// piece of behaviour; the two surfaces that consume it DIVERGED on purpose —
// one clamps Y against a tracked height, the other tracks only a width and lets
// its flip correction own the vertical decision — and that divergence is a real
// UX difference, so it belongs at the surface.
//
// What this module deliberately does NOT own:
//
//   - **The measurement.** Each surface measures itself for a different reason
//     and on a different trigger: `ContextBubble` re-measures on a content key
//     (card ↔ form ↔ action row) and on a ResizeObserver, `TableHandles`
//     re-measures when a bubble opens, and the tooltip re-clamps from
//     `TooltipOverlay`'s own effect. A shared trigger would be a shared
//     decision, so `measure` is a primitive the callers drive.
//   - **The per-surface clamp arithmetic.** `clampCenter` is already shared
//     (`placement.ts`), and the vertical rules genuinely differ.
//
// So this owns exactly one thing: the subscription, the snapshot, and the
// rAF-coalesced read that keeps them in step. Everything a surface decides about
// what to DO with the viewport stays at the surface.

import { listenOnVisualViewport } from "../menu-dom";
import { getViewport } from "../placement";
import { createRafCoalescer } from "./raf-coalesce";

export function createViewportWatch() {
  // ONE snapshot per read, not two: `getViewport()` re-reads
  // `window.visualViewport` and re-rounds on every call, so reading `.width`
  // and `.height` separately could disagree mid keyboard-animation and hand a
  // surface a viewport no single moment had. Seeded eagerly so the first render
  // clamps against something finite — a `$derived` reading `0` would take the
  // "wider than the viewport" branch of every clamp and pin to the margin, and
  // the surface would jump once the first resize arrived.
  const initial = getViewport();
  let viewportWidth = $state(initial.width);
  let viewportHeight = $state(initial.height);

  // The ONE measure of this surface, and the ONE rAF for it.
  //
  // Coalesced because both inputs burst: a `resize` can fire several times in
  // a frame, and `visualViewport` fires again for every step of a mobile
  // keyboard animation. Both are re-reads of a viewport nobody can see change
  // twice within a frame, so the last one wins and the middle ones cost nothing.
  const coalescer = createRafCoalescer();

  function sync() {
    coalescer.schedule(() => {
      const vp = getViewport();
      viewportWidth = vp.width;
      viewportHeight = vp.height;
    });
  }

  // The subscription, opened at CONSTRUCTION and closed only by `destroy()`.
  // Do NOT move it into an `$effect.root` with a `flushSync()` to keep
  // "constructed ⇒ subscribed" true: a detached root does not fix the leak it
  // is aimed at (the root is still the caller's to `destroy()`), and
  // `flushSync()` inside the effect that is mounting the surface re-enters the
  // traversal the scheduler is already inside.
  // See docs/details/editor-audit-lessons.md §9.
  //
  // The visual-viewport half is `listenOnVisualViewport`, which owns the capture
  // AND the release from the same object — re-reading `window.visualViewport` at
  // teardown (minutes or navigations later) can target a different object and
  // the removals would silently miss. The controller joins the pair to a
  // `window.resize` listener, which needs no helper of its own.
  const listeners = new AbortController();
  const releaseViewport = listenOnVisualViewport(sync, undefined, listeners.signal);

  if (typeof window !== "undefined") {
    window.addEventListener("resize", sync, { signal: listeners.signal });
  }

  return {
    get width() {
      return viewportWidth;
    },
    get height() {
      return viewportHeight;
    },
    // Do NOT add a `readNow()` escape hatch — an exposed, unfenced entry
    // whose rationale cannot be checked is the shape this module has been
    // removing. The tooltip reads `getViewport()` directly at its own two
    // sites, so there is no consumer waiting for one.
    //
    // `viewport-watch.dom.test.ts` covers the subscription, the
    // one-snapshot-per-frame read, and the release.
    destroy() {
      // Order matters only in that the coalescer's latch has to be set
      // before anything can schedule a frame, and `abort()` is synchronous
      // — so it releases both halves: `abort()` drops the listener pair, and
      // the coalescer refuses anything already queued. `releaseViewport`
      // is then a no-op by its own idempotence rather than a second
      // mechanism.
      coalescer.destroy();
      listeners.abort();
      releaseViewport();
    },
  };
}

export type ViewportWatch = ReturnType<typeof createViewportWatch>;
