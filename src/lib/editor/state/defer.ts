// Timers, floated promises and contained host calls: the one home of each. `raf-coalesce.ts` is the
// counterpart for work per frame.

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
  const clear = () => {
    if (handle !== undefined) clearTimeout(handle);
    handle = undefined;
  };
  return {
    set(fn, ms) {
      if (destroyed) return;
      // Replaces, never stacks.
      clear();
      handle = setTimeout(() => {
        // A timer that has fired is no longer pending.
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
 * Run `fn` once after `ms`, for a timer nobody may cancel, such as revoking an object URL. The
 * module's only other timer is `createTimeout`; `state/defer.dom.test.ts` keeps it that way.
 */
export function deferOnce(ms: number, fn: () => void): void {
  setTimeout(fn, ms);
}

/**
 * Start a promise nobody waits for. Its rejection is dropped: it cannot be repaired here, and what
 * has to be REPORTED belongs where the user can see it. DEV warns, because this is also how a
 * broken continuation shows. See docs/editor.md §"Repairs and degradation".
 */
export function fireAndForget(promise: Promise<unknown>): void {
  promise.catch((error: unknown) => {
    if (!DEV) return;
    console.warn("Editor: a fire-and-forget task rejected.", error);
  });
}

/**
 * Report a failure that nobody would notice otherwise. On the console in DEV only, because one on a
 * hot path is one per keystroke. A host hears them in production through {@link onEditorError}. See
 * docs/details/editor-shell-lifecycle.md §The one logging policy.
 */
export function reportDegradation(label: string, error?: unknown): void {
  // The HOST channel first, and therefore before the DEV gate: the ordering
  // is what makes it the production breadcrumb rather than a DEV-only echo.
  reportToHost(label, error);
  if (!DEV) return;
  if (error === undefined) console.error(`Editor: ${label}`);
  else console.error(`Editor: ${label}`, error);
}

/** What {@link onEditorError} calls. `message` has no prefix; `error` is what was caught. */
type ErrorHandler = (message: string, error?: unknown) => void;

/**
 * Page-wide, because many failures come from modules that do not know their editor. One record per
 * call, so that a release removes only its own.
 */
const subscriptions = new Set<{ handler: ErrorHandler }>();

/**
 * Hear the failures the editor contains: a throwing host callback or menu action, a detached
 * anchor, a failed load. They come from any editor on the page, and each is delivered once per
 * handler. Returns the unsubscribe function.
 *
 * A throw from a handler is swallowed.
 */
export function onEditorError(handler: ErrorHandler): () => void {
  const subscription = { handler };
  subscriptions.add(subscription);
  return () => {
    subscriptions.delete(subscription);
  };
}

function reportToHost(label: string, error?: unknown): void {
  for (const handler of new Set([...subscriptions].map((entry) => entry.handler))) {
    try {
      handler(label, error);
    } catch {
      // Intentionally empty: see `onEditorError`.
    }
  }
}

/**
 * Call a HOST callback. A throw from it is reported under `label` and does not take the editor
 * down.
 */
export function callHostCallback(label: string, callback: () => void): void {
  try {
    callback();
  } catch (error) {
    reportDegradation(`${label} failed.`, error);
  }
}

/**
 * Read a VALUE from a host callback, or `fallback` when it throws. These run during RENDER, where a
 * throw would take the frame down.
 *
 * Reported once per fault: a cell's label is read a hundred times per open. A read that succeeds
 * arms it again.
 */
const containedHostReads = new WeakMap<object, Set<string>>();
/** For a caller that passes no source. With one, two editors with the same label are two faults. */
const unanchoredHostReads = new Set<string>();

/** A host in plain JS can pass a primitive, and `WeakMap#set` throws on it. */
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
 * Whether a store has been torn down. `close()` answers whether it was the first to do it, so that
 * a second `destroy()` releases nothing twice. When to close is the store's: before what must be
 * refused, after what must still run. Not reactive, because nothing renders it.
 */
type Latch = {
  /** Whether teardown has happened. Read inside entry points and callbacks. */
  readonly closed: boolean;
  /** May the caller go on? `if (!latch.guard()) return;` */
  guard(): boolean;
  /** Tear down. Idempotent; returns `true` only for the call that closed it. */
  close(): boolean;
  /** `fn` for a store's public side: once closed it does nothing, and answers `refused`. */
  whileOpen<A extends unknown[]>(fn: (...args: A) => void): (...args: A) => void;
  whileOpen<A extends unknown[], R>(fn: (...args: A) => R, refused: R): (...args: A) => R;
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
    whileOpen<A extends unknown[], R>(fn: (...args: A) => R, refused?: R) {
      return (...args: A) => (closed ? (refused as R) : fn(...args));
    },
  };
}
