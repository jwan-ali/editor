// The DEV guard for the props the editor reads ONCE, at mount.
//
// `readonly`, `initialValue`, `ariaLabel` and `ariaLabelledby` are read once, so a
// post-mount change is a silent no-op; this says so once per prop, on the DEV
// console and through `reportDegradation` (a production host has no console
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

/** Type-level only: `names` must name every prop of `Props`. An annotation on the
 * destructure proves one direction of the props sync; passing the same names here
 * makes the other direction a call-site error. The empty body is deliberate — a real
 * argument expression is what makes the compiler check it. */
export function assertPropsCovered<Props>(names: Record<keyof Props, unknown>): void {
  void names;
}

/** The guard over a set of mount-read props. `props` is a record so the KEY is the
 * prop's name and the VALUE is the whole story about it; the value type is per prop,
 * since the four are a boolean, a string and two optional strings. */
/** Doc size (`nodeSize` units) past which the default `onUpdate` stops being free. */
const UPDATE_COST_SIZE = 2000;

/** The instance shape this guard reads — structural, so a seam stub works. */
type SizedInstance = { editor?: { state?: { doc?: { nodeSize?: unknown } } } } | null; /**
 * The DEV guardrail for the default `onUpdate` cost: presence of the handler makes
 * every document-change transaction serialize the whole document to markdown, so a
 * large document plus a synchronous handler is a full pass per keystroke with
 * nothing in the console. See `docs/details/editor-audit-lessons.md` §15.
 */
export function createUpdateCostGuard(opts: { hasOnUpdate: () => boolean }): {
  check: (inst: SizedInstance) => void;
} {
  /** A LATCH, not "the last size": a document over the line passes the test again on
   * every keystroke, so the size would report once per character. */
  let warned = false;
  return {
    check(inst) {
      if (!DEV || !inst || !opts.hasOnUpdate()) {
        warned = false;
        return;
      }
      // Contained: this runs from an `$effect`, so a throw here would take the
      // component down over a DEV warning — and the read is against a
      // host-shaped object (a stub on the seam, or an instance mid-teardown).
      // An unreadable size is "nothing to measure", not "over the line".
      let size: unknown;
      try {
        size = inst.editor?.state?.doc?.nodeSize;
      } catch {
        return;
      }
      if (typeof size !== "number") return;
      if (size <= UPDATE_COST_SIZE) {
        warned = false;
        return;
      }
      if (warned) return;
      warned = true;
      reportDegradation(
        `onUpdate is set on a large document (size ${size}), which serializes to markdown on every transaction. Pass onUpdateDebounceMs (e.g. 300), or omit onUpdate and read getJSON() at submit time.`,
      );
    },
  };
}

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
