// The warnings for props that would otherwise fail in silence.
//
// A change of a prop the editor reads ONCE, at mount, is a silent no-op; this says so once per prop, on
// the DEV console and through `reportDegradation` (a production host has no console
// channel). ONE row per prop owns its snapshot, live getter and message, so a row
// is the whole story about one prop. The read is UNCONDITIONAL: a read inside a DEV
// guard leaves the caller's effect with no sources, and it would run once and never
// again. See docs/details/editor-shell.md §Mount-only props.

import { DEV } from "esm-env";
import { reportDegradation } from "./defer";

/** One mount-read prop: its snapshot, its live value, and its message. */
type MountOnlyProp<V> = {
  /** The value read at mount. */
  snapshot: V;
  /** The LIVE value, read at check time: a getter, because this read is what
   * registers the caller's effect's dependency on the prop. */
  live: () => V;
  /** The DEV message, naming what to do instead. */
  message: string;
};

type MountOnlyGuard = {
  /** Report every prop that has drifted since mount, once each — reading them is
   * the dependency registration. */
  check: () => void;
};

/** The guard over a set of mount-read props. `props` is a record so the KEY is the
 * prop's name and the VALUE is the whole story about it; the value type is per prop. */
export function createMountOnlyGuard<T extends Record<string, unknown>>(props: {
  [K in keyof T]: MountOnlyProp<T[K]>;
}): MountOnlyGuard {
  // The once-only latch, per prop. A `Set` rather than a record of booleans
  // because the key set is the prop set: there is no second list to keep in
  // step with this one.
  const warned = new Set<keyof T>();
  return {
    check() {
      for (const key of Object.keys(props) as (keyof T & string)[]) {
        const prop = props[key];
        // THE READ, unconditional — see the header.
        const drifted = prop.live() !== prop.snapshot;
        if (!drifted || warned.has(key)) continue;
        warned.add(key);
        reportDegradation(prop.message);
      }
    },
  };
}

/** Warns of a `contentMaxHeight` the browser would drop. A fixed value that breaks again warns
 * again; one that stays invalid warns once. The argument is a getter's result, so the caller's
 * effect follows it in production too. */
export function createSizeCapGuard(): (invalid: boolean, value: unknown) => void {
  let warned = false;
  return (invalid, value) => {
    if (DEV && invalid && !warned) {
      reportDegradation(
        `contentMaxHeight ("${value}") is not a usable size cap — the editor keeps its default scroll clamp.`,
      );
    }
    warned = invalid;
  };
}
