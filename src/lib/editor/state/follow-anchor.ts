import { asNode } from "../menu-dom";
import { createRafCoalescer } from "./raf-coalesce";

/**
 * The one listener for "what is on screen has moved": `place` runs at most once a frame while
 * anything scrolls, or the window or the visual viewport changes. The first placement is the
 * caller's.
 *
 * `getOwnEl` names a surface that scrolls by itself, which moves nothing. `scroll: false` is for a
 * reader of the viewport's size alone.
 *
 * Returns the release, which also drops a queued frame.
 */
export function followAnchor(
  place: () => void,
  { getOwnEl, scroll = true }: { getOwnEl?: () => Element | undefined; scroll?: boolean } = {},
): () => void {
  if (typeof window === "undefined") return () => {};
  const frame = createRafCoalescer();
  const listeners = new AbortController();
  const { signal } = listeners;
  function follow(event: Event) {
    const target = asNode(event.target);
    if (target && getOwnEl?.()?.contains(target)) return;
    frame.schedule(place);
  }
  // Capture: `scroll` does not bubble, and any scroller around the anchor moves it.
  if (scroll) window.addEventListener("scroll", follow, { capture: true, passive: true, signal });
  window.addEventListener("resize", follow, { signal });
  // The signal removes these from this object. A phone replaces `visualViewport` when its keyboard
  // opens, so removing them from `window.visualViewport` later would miss.
  window.visualViewport?.addEventListener("resize", follow, { signal });
  window.visualViewport?.addEventListener("scroll", follow, { signal });
  return () => {
    listeners.abort();
    frame.destroy();
  };
}
