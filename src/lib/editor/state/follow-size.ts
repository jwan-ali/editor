import { observeSize } from "../menu-dom";
import { createRafCoalescer } from "./raf-coalesce";

export type LayoutSize = { width: number; height: number };

/** The size `el` is laid out at. A rect shrinks with the scale of the entrance animation, and
 * nothing measures again when that ends. */
export function layoutSize(el: HTMLElement): LayoutSize {
  return { width: el.offsetWidth, height: el.offsetHeight };
}

/** Reports `el`'s size now, because the first paint needs it, and then once a frame while it
 * changes. Returns the stop, for an effect to give back. */
export function followSize(el: HTMLElement, onSize: (size: LayoutSize) => void): () => void {
  const measure = () => onSize(layoutSize(el));
  const frame = createRafCoalescer();
  measure();
  const release = observeSize(el, () => frame.schedule(measure));
  return () => {
    release();
    frame.destroy();
  };
}
