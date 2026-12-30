import { on } from "svelte/events";
import { isDetached } from "./menu-dom";
import { fireAndForget } from "./state/defer";

const LEAVING = "ed-leaving";

/**
 * Fades a closing panel or bubble out, as an attachment on its root.
 *
 * The surface itself is gone at once and an inert COPY does the fading. An `out:` transition would
 * keep the real one mounted, and with it the focus latch, `aria-controls` and every "is it still
 * open" answer. See docs/details/editor-styling-motion.md §Closing.
 */
export function fadeOnClose(node: HTMLElement): () => void {
  // Read now: by the cleanup the node has left the document, and its scroll offsets with it.
  const parent = node.parentNode;
  const family = node.matches(".ed-bubble") ? ".ed-bubble" : ".ed-panel";
  const relatives = (leaving: boolean) =>
    [...(parent?.children ?? [])].filter(
      (el) => el !== node && el.matches(family) && el.classList.contains(LEAVING) === leaving,
    );
  // One that opens ends the fade of the one before it.
  for (const copy of relatives(true)) copy.remove();

  const scrolled = new Map<EventTarget | null, number>();
  const stop = on(node, "scroll", (e) => scrolled.set(e.target, (e.target as Element).scrollTop), {
    capture: true,
    passive: true,
  });

  return () => {
    stop();
    const copy = node.cloneNode(true) as HTMLElement;
    const parts = [copy, ...copy.querySelectorAll<HTMLElement>("*")];
    for (const part of parts) {
      part.removeAttribute("id");
      // The copy may sit in the host's `<form>`, which would submit its fields.
      part.removeAttribute("name");
    }
    copy.classList.add(LEAVING);
    copy.inert = true;
    copy.setAttribute("aria-hidden", "true");

    // After the flush and before the paint: only then is it known whether another surface took
    // this one's place, and two must not show.
    queueMicrotask(() => {
      if (!parent || isDetached(parent) || relatives(false).length > 0) return;
      parent.append(copy);
      [node, ...node.querySelectorAll("*")].forEach((el, i) => {
        const top = scrolled.get(el);
        if (top) parts[i]!.scrollTop = top;
      });
      const fades = copy.getAnimations?.() ?? [];
      if (fades.length === 0) return copy.remove();
      // Settled, not resolved: a cancelled fade rejects, and its copy goes too.
      fireAndForget(
        Promise.allSettled(fades.map((fade) => fade.finished)).then(() => copy.remove()),
      );
    });
  };
}
