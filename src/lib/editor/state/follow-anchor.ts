import { asNode, listenOnVisualViewport } from "../menu-dom";
import { createRafCoalescer } from "./raf-coalesce";

/**
 * Keeps a fixed-position surface on what it hangs from: `place` runs at most once a frame while
 * anything scrolls, or the window or the visual viewport changes. The first placement is the
 * caller's. Scrolling inside `getOwnEl` is the surface's own and moves nothing.
 *
 * Returns the release, which also drops a queued frame.
 */
export function followAnchor(
  place: () => void,
  getOwnEl?: () => Element | null | undefined,
): () => void {
  const frame = createRafCoalescer();
  const listeners = new AbortController();
  const { signal } = listeners;
  function follow(event: Event) {
    const target = asNode(event.target);
    if (target && getOwnEl?.()?.contains(target)) return;
    frame.schedule(place);
  }
  // Capture: `scroll` does not bubble, and any scroller around the anchor moves it.
  window.addEventListener("scroll", follow, { capture: true, passive: true, signal });
  window.addEventListener("resize", follow, { signal });
  listenOnVisualViewport(follow, undefined, signal);
  return () => {
    listeners.abort();
    frame.destroy();
  };
}
