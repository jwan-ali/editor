// The measured size of an open bubble, which both kinds of bubble need to stay on screen.

import { clampCenter } from "../placement";
import { followSize, type LayoutSize } from "./follow-size";
import { track } from "./track";
import { createViewportWatch } from "./viewport-watch.svelte";

/** Registers an effect, so it is created while a component initializes. */
export function createBubbleSize(opts: {
  getEl: () => HTMLElement | null;
  isOpen: () => boolean;
  /** What the size depends on: other buttons can change it without a resize being reported in time. */
  contentKey: () => unknown;
}) {
  const viewport = createViewportWatch();
  // Derived, so that a bubble that only moves is not measured again.
  const open = $derived(opts.isOpen());
  const contentKey = $derived(opts.contentKey());
  let size = $state.raw<LayoutSize | null>(null);

  $effect(() => {
    if (!open) {
      size = null;
      return;
    }
    track(contentKey);
    const el = opts.getEl();
    if (el) return followSize(el, (next) => (size = next));
  });

  return {
    /** `false` until the first frame it is on screen. */
    get measured() {
      return size !== null;
    },
    /** 0 while unmeasured. */
    get height() {
      return size?.height ?? 0;
    },
    get viewportHeight() {
      return viewport.height;
    },
    /** `x` for a bubble centred on it, moved so that both edges stay on screen. */
    centre: (x: number) => (size?.width ? clampCenter(x, size.width, viewport.width) : x),
    destroy: () => viewport.destroy(),
  };
}
