// The DEV guard for the props the editor reads ONCE, at mount.
//
// Four host props are read once — `readonly`, `initialValue`, `ariaLabel` and
// `ariaLabelledby` — and a post-mount change to any of them is a silent no-op.
// The editor says so, once per prop: on the DEV console AND on the host's
// `onError`, because in production the host is the only place the mistake can
// be seen at all.
//
// **ONE table, and the latch lives inside it.** The shape this replaces kept
// three parallel structures for one fact: a snapshot record, a `warned` record
// and a rows table. A fifth mount-read prop needed an entry in all three, and
// nothing checked that they agreed — a row that named a key the latch record
// did not have would warn on every change, and a latch key no row named would
// never fire. The snapshot and the latch are now fields of the row that owns
// them, so a row is the whole story about one prop.
//
// The read is UNCONDITIONAL, and that is load-bearing: `import.meta.env.DEV`
// folds to `false` in a production build, so a read inside a DEV guard would
// leave the caller's effect with no sources at all — it would run once and
// never again, which is exactly the shape the guard exists to detect.
//
// The report goes through `reportDegradation`, the module's ONE logging
// policy: a prop that drifted is a failure that degrades silently and forever,
// which is exactly the class the seam exists for. The seam's console half is
// DEV-only; its host channel is not, so a production host that wired `onError`
// hears about the no-op instead of discovering it in QA. (The seam adds the
// `Editor: ` prefix, so the messages do not carry one.)

import { reportDegradation } from './defer';

/** One mount-read prop: its snapshot, its live value, and its message. */
type MountOnlyProp<V> = {
	/** The value read at mount. */
	snapshot: V;
	/**
	 * The LIVE value, read at check time.
	 *
	 * A getter and not a value: this read is what registers the caller's
	 * effect's dependency on the prop, and a captured value would be a
	 * snapshot like any other — the guard would never see a change.
	 */
	live: () => V;
	/** The DEV message, naming what to do instead. */
	message: string;
};

type MountOnlyGuard = {
	/**
	 * Report every prop that has drifted since the mount, once each.
	 *
	 * Reads every prop — that is the dependency registration — and reports
	 * through `reportDegradation` (DEV console + the host's `onError`).
	 */
	check: () => void;
};

/**
 * Type-level only: `names` must name every prop of `Props`.
 *
 * An annotation on a component's destructure proves ONE direction of a
 * props-type sync (every destructured name exists on the type). Passing the same
 * NAMES object here makes the other direction a call-site error: `Record<keyof
 * Props, unknown>` has no room for a missing key, and the compiler names it —
 * where the hand-rolled conditional-type version needed a `MissingHostProp`
 * alias and a `void`ed `true` binding to report the same thing.
 *
 * The body is empty on purpose. Keeping the argument a real expression is what
 * makes the compiler check it; the alternative is a type assertion in the
 * component, which is the thing this helper exists to avoid.
 */
export function assertPropsCovered<Props>(names: Record<keyof Props, unknown>): void {
	void names;
}

/**
 * The guard for a set of mount-read props.
 *
 * `props` is a record so the KEY is the prop's name and the VALUE is the
 * whole story about it; a list would make the name a field of the row, and a
 * row whose name did not match its key is a second spelling of one fact.
 *
 * The value type is per prop — the four mount-read props are a boolean, a
 * string and two optional strings, and a single shared type would force them
 * all into one shape.
 */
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
		}
	};
}
