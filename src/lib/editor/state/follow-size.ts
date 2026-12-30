import { observeSize } from "../menu-dom";
import { createRafCoalescer } from "./raf-coalesce";

/** Reports `el`'s size now, because the first paint needs it, and then once a frame while it
 * changes. Returns the stop, for an effect to give back. */
export function followSize(el: Element, onSize: (rect: DOMRect) => void): () => void {
  const measure = () => onSize(el.getBoundingClientRect());
  const frame = createRafCoalescer();
  measure();
  const release = observeSize(el, () => frame.schedule(measure));
  return () => {
    release();
    frame.destroy();
  };
}
