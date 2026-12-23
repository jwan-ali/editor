// The one pending `onUpdate` call. See docs/details/editor-public-surface.md.

import { createTimeout } from "./defer";
import { createRafCoalescer } from "./raf-coalesce";

export function createUpdateDelivery() {
  const frame = createRafCoalescer();
  const quiet = createTimeout();
  let pending: (() => void) | null = null;
  let destroyed = false;
  const run = () => {
    const deliver = pending;
    pending = null;
    deliver?.();
  };

  return {
    queue(deliver: () => void, quietMs: number): void {
      if (destroyed) return;
      pending = deliver;
      // A hidden page gets no frames, so a timer carries the call there.
      if (quietMs > 0 || document.visibilityState === "hidden") {
        frame.cancel();
        quiet.set(run, quietMs);
      } else {
        quiet.clear();
        frame.schedule(run);
      }
    },
    flush(): void {
      frame.cancel();
      quiet.clear();
      run();
    },
    destroy(): void {
      destroyed = true;
      pending = null;
      frame.destroy();
      quiet.destroy();
    },
  };
}
