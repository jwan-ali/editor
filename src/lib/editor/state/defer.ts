// One home for the module's "run this later, once" idiom — the TIMEOUT
// counterpart to `raf-coalesce.ts`.
//
// A timeout site REPLACES rather than collapses, so this is deliberately a
// HANDLE and not a coalescer: the only invariants worth having are that a
// `clear()` on an already-fired or never-armed timer is a no-op rather than a
// throw, and that `destroy()` is idempotent. `raf-coalesce.ts` carries a
// pending flag and a `destroyed` latch because "at most once per frame" is a
// claim that has to be enforced; this one has neither to enforce.
//
// Each site owns its own handle — they are unrelated timers with unrelated
// lifetimes. What they share is the clearing discipline, which is what this
// type expresses.

import { DEV } from "esm-env";

type TimeoutHandle = {
  /** Arm `fn` after `ms`, replacing and clearing any pending call. */
  set: (fn: () => void, ms: number) => void;
  /** Drop the pending call. Safe when nothing is armed, and after firing. */
  clear: () => void;
  /** `clear()` + refuse all future arming. Idempotent — the teardown verb. */
  destroy: () => void;
  /** Whether a call is currently armed (test seam). */
  readonly pending: boolean;
};

export function createTimeout(): TimeoutHandle {
  let handle: ReturnType<typeof setTimeout> | undefined;
  let destroyed = false;
  // The clearing discipline, ONCE: `clear` and `destroy` are the same two
  // statements plus a latch, so a teardown that gained a line would have to
  // be written twice, and the copy is the one that rots.
  const clear = () => {
    if (handle !== undefined) clearTimeout(handle);
    handle = undefined;
  };
  return {
    set(fn, ms) {
      if (destroyed) return;
      // Replace, never stack: an arming site that forgot to clear first
      // would end up running its callback N times, and for the hover
      // tracker that means a forced layout plus a fresh bubble identity
      // per `showDelay` for as long as the pointer rested there.
      clear();
      handle = setTimeout(() => {
        // Cleared here, not only by `clear()`: a fired timer is no
        // longer pending, and leaving the handle set would make the next
        // `set()` clear an already-fired id and report `pending` true.
        handle = undefined;
        if (destroyed) return;
        fn();
      }, ms);
    },
    clear,
    destroy() {
      destroyed = true;
      clear();
    },
    get pending() {
      return handle !== undefined;
    },
  };
}

/**
 * Run `fn` once after `ms`, with NO handle — the sanctioned spelling for a
 * timer nobody can meaningfully cancel.
 *
 * `createTimeout` is the wrong shape for that site, and the difference is worth
 * naming rather than open-coding a `setTimeout`: a handle exists to REPLACE a
 * pending call, and replacing a pending object-URL revocation would revoke the
 * wrong URL later or cancel a revocation the browser still needs. What such a
 * site shares with the rest of the family is only the rule that a timer lives
 * in this file rather than as a raw global call at the site — which is why
 * `export-markdown.ts`'s deferred revoke calls THIS, and is the module's only
 * `setTimeout` outside this file (`state/defer.dom.test.ts` fences that).
 */
export function deferOnce(ms: number, fn: () => void): void {
  setTimeout(fn, ms);
}

/**
 * Start a promise nobody is waiting on, and make sure it cannot become an
 * unhandled rejection.
 *
 * The contract is carried in the type: there is no way to spell "fire this and
 * move on" without the handler, so the `void` and the `.catch` cannot drift
 * apart the way two independent halves of a pair can.
 *
 * The failure is DROPPED: every caller is the documented RECOVERABLE-BY-DESIGN
 * kind, and anything that needs REPORTING belongs in a status row. PRODUCTION
 * stays silent; DEV warns, because a rejection here is also how a BROKEN
 * continuation (a throw inside `pickImage`) shows up once. Deliberately not
 * `reportDegradation`: that channel reaches the host's `onerror` in production.
 *
 * See docs/editor.md §"Repairs and degradation".
 */
export function fireAndForget(promise: Promise<unknown>): void {
  promise.catch((error: unknown) => {
    if (!DEV) return;
    console.warn("Editor: a fire-and-forget task rejected.", error);
  });
}

/**
 * The module's ONE logging policy: DEV-only on the CONSOLE, and only for a
 * failure that DEGRADES SILENTLY AND FOREVER — not for the
 * RECOVERABLE-BY-DESIGN kind, which is reported through a surface the user can
 * see. A host can subscribe to the same events in production through
 * {@link installDegradationSink}.
 *
 * DEV-only on the console because a failure on a hot path is a failure per
 * keystroke: `callHostCallback` wraps `onchange`, which runs on every commit, so
 * a throwing host handler would emit one unguarded `console.error` per keystroke
 * in production — console spam that trains every reader to ignore the console
 * and buries the first occurrence of the config mistake that caused it.
 *
 * The host channel is what keeps the DEV-only console from meaning "no
 * breadcrumb anywhere": a production user gets `ACTION_FAILED_MESSAGE` in a
 * live region and a developer gets nothing at all, so the class of failure this
 * seam exists for was invisible after deploy. The sink is OPT-IN and silent by
 * default, so the console policy above is unchanged.
 *
 * See docs/details/editor-shell.md §The one logging policy.
 */
export function reportDegradation(label: string, error?: unknown): void {
  // The HOST channel first, and therefore before the DEV gate: the ordering
  // is what makes it the production breadcrumb rather than a DEV-only echo.
  reportToHost(label, error);
  if (!DEV) return;
  if (error === undefined) console.error(`Editor: ${label}`);
  else console.error(`Editor: ${label}`, error);
}

/** The host-facing half of {@link reportDegradation}. NOT exported: the only
 * name a host needs is `EditorProps.onerror`, and `dead-exports.test.ts` treats an
 * export nothing else references as dead weight. */
type DegradationSink = (label: string, error?: unknown) => void;

/**
 * The installed sinks — MODULE scope, because the failures they report are
 * raised from modules with no host reference at all (`menu-dom.ts`,
 * `bubble-actions.ts`, `table-handles.ts`).
 *
 * A REGISTRY, not a single pointer, and reports broadcast to every live entry.
 * "The most recently mounted editor owns it" was the earlier model and it made
 * two mounted editors lie about each other: a report raised from editor A was
 * delivered to B's `onerror` (the newest one), and B's unmount cleared the slot
 * outright — so A's own failures had no channel at all afterwards. Neither is
 * observable from a single-editor test, and both are reachable in this repo
 * (`KbPageForm` mounts the edit editor and then a readonly preview one).
 *
 * Broadcasting is the honest repair given that the reporting call sites have no
 * owner to name: every mounted host hears the failure, and unmounting one
 * removes exactly its own entry. The cost is a duplicate delivery when two
 * editors are given the SAME `onerror` — a host that wants one report per fault
 * should share one handler and dedupe by `label`.
 */
const degradationSinks: DegradationSink[] = [];

/**
 * Install the host's degradation channel and hand back the release.
 *
 * The release is OWNERSHIP-CHECKED, the same rule `setAriaControls` states for
 * `aria-controls`: a surface that tears down after its replacement installed a
 * sink must not remove the newer one — and, unlike the single-pointer version,
 * removing the NEWER sink leaves the older one live instead of silencing the
 * module. Idempotent, so a teardown path needs no guard of its own.
 *
 * Each sink is called inside its own `try` — a host callback is the one thing
 * this module calls out of its own control, a THROW from the error channel of
 * all places must not become the failure, and one broken sink must not starve
 * the rest (the same rule `dispatchHooks` follows for panel hooks).
 */
export function installDegradationSink(next: DegradationSink): () => void {
  if (!degradationSinks.includes(next)) degradationSinks.push(next);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const at = degradationSinks.indexOf(next);
    if (at !== -1) degradationSinks.splice(at, 1);
  };
}

function reportToHost(label: string, error?: unknown): void {
  for (const sink of [...degradationSinks]) {
    try {
      sink(label, error);
    } catch {
      // Intentionally empty: see `installDegradationSink`. Reporting a
      // broken error channel through the error channel is a loop, and the
      // console half above still fired.
    }
  }
}

/**
 * Call a HOST callback, containing whatever it throws.
 *
 * A host-supplied handler is the one place the module calls out of its own
 * control, and a throw from it must not take down the editor: `onchange` is
 * called on every commit, `oncontenterror` on every rejected document, and the
 * upload status writer on every refused or failed file.
 *
 * `EditorProps.onerror` is NOT in that list: it is the sink
 * {@link reportDegradation} calls, and a throw from it is swallowed at the
 * install seam, so a failed upload is reported to the console's production tier
 * (`uploadFailedMessage`) rather than through the host channel. The two are
 * different classes — see `types.ts#onerror`.
 *
 * So the containment lives here once, and each site names its own failure in
 * `label` — which is the part that genuinely differs, and the part a reader needs
 * to see in the log rather than infer.
 *
 * Not `fireAndForget`: that is for a PROMISE whose rejection is dropped, and its
 * contract is that the failure is never reported. This one reports — through
 * {@link reportDegradation}, so the module has ONE logging policy rather than a
 * per-site decision about `DEV`.
 */
export function callHostCallback(label: string, callback: () => void): void {
  try {
    callback();
  } catch (error) {
    reportDegradation(`${label} failed.`, error);
  }
}

/**
 * Read a VALUE from a host callback, containing whatever it throws.
 *
 * The sibling of {@link callHostCallback} for the callbacks that RETURN
 * something: `labels.tableCell`, `labels.rowHandle`, `labels.columnHandle`. They
 * are host code read during RENDER (a `$derived`, a template `{@const}`), so an
 * unguarded throw takes the frame down with it — the containment rule the
 * module states for host callbacks does not stop at the void ones. `fallback` is
 * the module's own sentence, which is what the host would have got by omitting
 * the function.
 *
 * Reported once per FAULT — not once per call, and not once per process: a
 * cell-label function runs a hundred times per grid open, and
 * `reportDegradation` reaches the host channel in production too, so a broken
 * host label would otherwise deliver a hundred identical reports for one
 * fault. A read that SUCCEEDS re-arms the gate: without that, a host that
 * repairs its callback and later breaks it again is never reported a second
 * time for the rest of the session.
 */
const containedHostReads = new WeakMap<object, Set<string>>();
/** Keyed per SOURCE — the host callback, when the caller passes one — because a
 * label alone is not an identity: two mounted editors reading `labels.tableCell`
 * through two different functions are two faults, and a label-keyed latch
 * reported only the first until it healed. */
const unanchoredHostReads = new Set<string>();

/** Would this value work as a `WeakMap` key? `anchor` comes from a host callback
 * through plain JS, so a primitive is reachable despite the `object` type — and
 * `WeakMap#set` throws a TypeError on one, out of the very function that exists
 * to contain host faults, during RENDER. A non-key falls back to the unanchored
 * latch, which is the same latch a caller that passes no anchor gets. */
function isWeakKey(value: unknown): value is object {
  return (typeof value === "object" && value !== null) || typeof value === "function";
}
export function callHostValue<T>(
  label: string,
  read: () => T,
  fallback: T,
  /** The HOST callback this read goes through, when the caller has it. Used as
   * the latch's identity so one surface's fault cannot silence another's. */
  anchor?: object,
): T {
  // Allocated ONCE per source: the set is stored on creation, so the common
  // (successful) read does not build a throwaway one per call.
  const key = isWeakKey(anchor) ? anchor : null;
  let faults = key ? containedHostReads.get(key) : unanchoredHostReads;
  if (!faults) {
    faults = new Set<string>();
    if (key) containedHostReads.set(key, faults);
  }
  try {
    const value = read();
    // The fault is closed, so the next one is a new report. `delete` on a set
    // that does not hold the label is a no-op, which is the common path.
    faults.delete(label);
    return value;
  } catch (error) {
    if (!faults.has(label)) {
      faults.add(label);
      reportDegradation(`${label} failed; using the module default.`, error);
    }
    return fallback;
  }
}

/**
 * The teardown LATCH every store in `state/` that holds a resource owns, as a
 * handle rather than as a bare `let destroyed` it re-declares and re-checks.
 *
 * The handle is deliberately the SMALLEST thing that removes the differences the
 * bare flag let through:
 *
 *  - **idempotence.** A re-run `destroy()` body re-releases what the first call
 *    already released.
 *  - **presence.** A store whose latch is spelled some other way (`openEpoch`)
 *    gives a reader scanning the family for the rule nothing to check.
 *  - **naming.** `destroyed: true` set at the TOP of a teardown makes the
 *    releases below it no-ops, and `panel.svelte.ts` has a long comment on why
 *    its own order is the only one that works. That reasoning belongs beside the
 *    mechanism, not re-derived per store.
 *
 * It is not reactive: `destroyed` is read inside imperative entry points and
 * callbacks, never rendered, and making it `$state` would put a proxy behind
 * every one of those reads for no benefit. `close()` returns whether it actually
 * closed, so a caller that needs to release *conditionally* on being first can
 * say so instead of guessing.
 *
 * Order still belongs to the CALLER — see `panel.svelte.ts` for the case where
 * the latch has to be closed LAST, after a release that would otherwise be
 * refused. What this removes is the re-declaration, not the decision.
 *
 * NOT exported: the shape is `createLatch`'s return type, so a host that needs
 * to name it uses the module's own `ReturnType<typeof createLatch>` convention —
 * the same one `internals.ts` documents for the `XState` aliases.
 */
type Latch = {
  /** Whether teardown has happened. Read inside entry points and callbacks. */
  readonly closed: boolean;
  /**
   * Refuse if already torn down; otherwise report that the caller may proceed.
   *
   * `if (!latch.guard()) return;` is the whole entry-point discipline, and it
   * reads as the refusal it is rather than as a bare boolean test a reader has
   * to interpret.
   */
  guard(): boolean;
  /** Tear down. Idempotent; returns `true` only for the call that closed it. */
  close(): boolean;
};

export function createLatch(): Latch {
  let closed = false;
  return {
    get closed() {
      return closed;
    },
    guard() {
      return !closed;
    },
    close() {
      if (closed) return false;
      closed = true;
      return true;
    },
  };
}
