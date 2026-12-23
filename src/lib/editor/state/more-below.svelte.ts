// Does the document still have content BELOW the fold? The editor caps its own
// scroller to the space under the sticky chrome, so "the article stops here" is a
// real reading, and the `.ed-scrollmore` hint is the module's to own because the
// clamp is a prop it interprets. See docs/details/editor-placement.md (`The .ed-scrollmore hint`).
//
// `visible` is a `$state` boolean written from a rAF-coalesced measure, NOT a
// `$derived`: the three dimensions force a layout flush, and a derived is read
// DURING render — so that shape flushed layout mid-frame once per keystroke. The
// measure runs after the frame's writes settle, at most once per frame, and the
// template reads a plain boolean.

import { SCROLL_EDGE_EPSILON_PX } from "../placement";
import { observeSize } from "../menu-dom";
import { createRafCoalescer } from "./raf-coalesce";
import { track } from "./track";

export function createMoreBelow(deps: {
  /** The scroller. Read inside the observer effect, so a changed element re-arms it. */
  getContainer: () => HTMLElement | undefined;
  isReady: () => boolean;
  /** View mode has no scroller (the clamp is the stylesheet's), so it never shows. */
  isReadonly: () => boolean;
  /** The resolved `contentMaxHeight`; `null` uncaps the scroller, so nothing to hint. */
  getCap: () => string | null | undefined;
  /** The module's "the document or caret moved" counter (`caretTick`). */
  getTick: () => number;
  /** The editor's current doc node, or `null` before the instance exists. */
  getDoc: () => unknown;
}) {
  // jsdom reports every dimension as 0, which is why the guard is `> 1`.
  let visible = $state(false);
  const frame = createRafCoalescer();

  function measure() {
    const el = deps.getContainer();
    visible =
      !!el &&
      deps.isReady() &&
      el.scrollHeight - el.clientHeight - el.scrollTop > SCROLL_EDGE_EPSILON_PX;
  }
  const markStale = () => frame.schedule(measure);

  // The doc NODE the last measure was taken for. A content change always replaces
  // `state.doc`; a selection-only transaction keeps the node, and `caretTick`
  // cannot tell the two apart. Without this memo a held arrow key forced a layout
  // read every frame. Plain `let`: the effect's own memory, nothing renders from it.
  let measuredDoc: unknown = null;

  /** The ONE clear: drop a frame the tick already queued, then write. The `cancel`
   * is the load-bearing half — a frame queued before the mode or readiness changed
   * would otherwise run after this write and put the hint back for a frame. */
  function clear() {
    frame.cancel();
    visible = false;
    measuredDoc = null;
  }

  $effect(() => {
    const el = deps.getContainer();
    // Neither observer is worth arming where the answer is structurally `false`.
    if (!el || !deps.isReady() || deps.isReadonly() || deps.getCap() === null) return;
    // The signal rather than a mirrored `removeEventListener`: the module's rule,
    // fenced by `doc-listeners.dom.test.ts`.
    const listeners = new AbortController();
    // Every handler only SCHEDULES; none reads layout while the frame's writes are open.
    el.addEventListener("scroll", markStale, { passive: true, signal: listeners.signal });
    // Lazy media changes `scrollHeight` with no other edge; `load` does not bubble.
    el.addEventListener("load", markStale, { capture: true, signal: listeners.signal });
    // `childList` without `subtree`/`characterData` on purpose: a keystroke is a
    // transaction the tick already announces. This is for a node appended to the
    // container's own child list with no transaction behind it.
    const contentObserver =
      typeof MutationObserver === "function" ? new MutationObserver(markStale) : null;
    contentObserver?.observe(el, { childList: true });
    const releaseSize = observeSize(el, markStale);
    return () => {
      listeners.abort();
      contentObserver?.disconnect();
      releaseSize();
      // `cancel`, not `destroy`: this effect re-runs when the element or the
      // readiness changes, and a queued frame would measure the previous
      // container. The permanent latch belongs to `destroy()`.
      frame.cancel();
    };
  });

  // The content edge, apart from the observer effect: the tick moves on every
  // coalesced transaction, and re-arming three observers per keystroke would build
  // a fresh `MutationObserver` each time.
  $effect(() => {
    // Mode FIRST: it never changes after mount, so in view mode this runs once
    // instead of subscribing to the hottest edge in the component for no work.
    if (deps.isReadonly() || deps.getCap() === null) {
      clear();
      return;
    }
    track(deps.getTick());
    if (!deps.isReady()) {
      clear();
      return;
    }
    // A selection-only tick keeps `state.doc` identical, so the hint cannot have
    // moved. Contained: this runs from an effect against an instance that can be
    // mid-teardown, and an unreadable doc measures (the safe direction).
    let doc: unknown;
    try {
      doc = deps.getDoc() ?? null;
    } catch {
      // Named benign cause: a view that is mid-teardown has no readable `state.doc`.
      // `null` measures, which is the safe direction.
      doc = null;
    }
    if (doc !== null) {
      if (doc === measuredDoc) return;
      measuredDoc = doc;
    }
    markStale();
  });

  return {
    get visible() {
      return visible;
    },
    /** The permanent teardown. */
    destroy() {
      frame.destroy();
    },
  };
}
