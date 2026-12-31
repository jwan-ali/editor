/**
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRafCoalescer } from "./raf-coalesce";

// The shared frame coalescer (`raf-coalesce.ts`).

/** Drive rAF deterministically: collect callbacks and flush on demand. */
let queue: FrameRequestCallback[] = [];
const realRaf = globalThis.requestAnimationFrame;
const realCancel = globalThis.cancelAnimationFrame;

beforeEach(() => {
  queue = [];
  globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
    queue.push(cb);
    return queue.length;
  }) as typeof requestAnimationFrame;
  globalThis.cancelAnimationFrame = ((handle: number) => {
    queue[handle - 1] = () => {};
  }) as typeof cancelAnimationFrame;
});

afterEach(() => {
  globalThis.requestAnimationFrame = realRaf;
  globalThis.cancelAnimationFrame = realCancel;
  vi.useRealTimers();
});

function flush() {
  const pending = queue;
  queue = [];
  for (const cb of pending) cb(0);
}

describe("createRafCoalescer", () => {
  it("collapses a burst into a single trailing call", () => {
    const c = createRafCoalescer();
    const fn = vi.fn();
    c.schedule(fn);
    c.schedule(fn);
    c.schedule(fn);
    expect(c.pending).toBe(true);
    expect(fn).not.toHaveBeenCalled();
    flush();
    expect(fn).toHaveBeenCalledTimes(1);
    expect(c.pending).toBe(false);
  });

  it("re-arms after a flush", () => {
    const c = createRafCoalescer();
    const fn = vi.fn();
    c.schedule(fn);
    flush();
    c.schedule(fn);
    flush();
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it("cancel drops the pending frame without tearing down", () => {
    const c = createRafCoalescer();
    const fn = vi.fn();
    c.schedule(fn);
    c.cancel();
    flush();
    expect(fn).not.toHaveBeenCalled();
    expect(c.pending).toBe(false);
    // Still usable afterwards — that is the difference from destroy().
    c.schedule(fn);
    flush();
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("destroy cancels the pending frame and refuses future schedules", () => {
    const c = createRafCoalescer();
    const fn = vi.fn();
    c.schedule(fn);
    c.destroy();
    flush();
    expect(fn).not.toHaveBeenCalled();
    c.schedule(fn);
    flush();
    expect(fn).not.toHaveBeenCalled();
    expect(c.pending).toBe(false);
  });

  it("destroy is idempotent", () => {
    const c = createRafCoalescer();
    c.destroy();
    expect(() => c.destroy()).not.toThrow();
  });

  it("a frame already queued when destroy lands does not run", () => {
    // The teardown-races-the-frame case: the callback is captured before
    // destroy, so the `destroyed` latch inside it is what stops the work.
    const c = createRafCoalescer();
    const fn = vi.fn();
    c.schedule(fn);
    const captured = queue;
    c.destroy();
    for (const cb of captured) cb(0);
    expect(fn).not.toHaveBeenCalled();
  });
});

describe("no frame scheduler", () => {
  // Without `requestAnimationFrame` the work runs inline: dropping it would leave the toolbar or a
  // bubble stale.
  let realRaf: typeof globalThis.requestAnimationFrame;
  let realCancel: typeof globalThis.cancelAnimationFrame;

  function withoutRaf<T>(fn: () => T): T {
    realRaf = globalThis.requestAnimationFrame;
    realCancel = globalThis.cancelAnimationFrame;
    // @ts-expect-error — deliberately removing the global to model an old
    // webview / a test environment that never provided it.
    delete globalThis.requestAnimationFrame;
    try {
      return fn();
    } finally {
      globalThis.requestAnimationFrame = realRaf;
      globalThis.cancelAnimationFrame = realCancel;
    }
  }

  it("runs the work inline rather than dropping it", () => {
    withoutRaf(() => {
      const c = createRafCoalescer();
      const run = vi.fn();
      c.schedule(run);
      expect(run).toHaveBeenCalledTimes(1);
      // Nothing was queued, so there is nothing to cancel.
      expect(c.pending).toBe(false);
      c.destroy();
    });
  });

  it("cancel() and destroy() are safe with no scheduler", () => {
    withoutRaf(() => {
      const c = createRafCoalescer();
      expect(() => c.cancel()).not.toThrow();
      expect(() => c.destroy()).not.toThrow();
    });
  });

  it("resolves the globals at CALL time, so a late stub is honoured", () => {
    // The globals are read at call time, so a late polyfill works.
    const frames: FrameRequestCallback[] = [];
    const realRaf = globalThis.requestAnimationFrame;
    const realCaf = globalThis.cancelAnimationFrame;
    globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
      frames.push(cb);
      return frames.length;
    }) as typeof requestAnimationFrame;
    globalThis.cancelAnimationFrame = (() => {}) as typeof cancelAnimationFrame;
    try {
      const c = createRafCoalescer();
      const run = vi.fn();
      c.schedule(run);
      // Queued, not run inline.
      expect(run).not.toHaveBeenCalled();
      expect(frames).toHaveLength(1);
      frames[0]?.(0);
      expect(run).toHaveBeenCalledTimes(1);
      c.destroy();
    } finally {
      globalThis.requestAnimationFrame = realRaf;
      globalThis.cancelAnimationFrame = realCaf;
    }
  });

  it("degrades to an inline run when only requestAnimationFrame is present", () => {
    // `rafAvailable` probes both globals: with only one, `cancel` could not remove a scheduled
    // frame.
    const frames: FrameRequestCallback[] = [];
    const realRaf = globalThis.requestAnimationFrame;
    const realCaf = globalThis.cancelAnimationFrame;
    globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
      frames.push(cb);
      return frames.length;
    }) as typeof requestAnimationFrame;
    globalThis.cancelAnimationFrame = undefined as unknown as typeof cancelAnimationFrame;
    try {
      const c = createRafCoalescer();
      const run = vi.fn();
      c.schedule(run);
      // Inline, because a queue it could not later clear is not a queue.
      expect(run).toHaveBeenCalledTimes(1);
      expect(frames).toHaveLength(0);
      expect(c.pending).toBe(false);
      // A second schedule is not coalesced away into a stale frame, and a
      // cancel cannot leave one behind.
      c.schedule(run);
      expect(run).toHaveBeenCalledTimes(2);
      c.cancel();
      expect(frames).toHaveLength(0);
      c.destroy();
    } finally {
      globalThis.requestAnimationFrame = realRaf;
      globalThis.cancelAnimationFrame = realCaf;
    }
  });
});

describe("reschedule — the latest-wins verb", () => {
  beforeEach(() => {
    queue = [];
    globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
      queue.push(cb);
      return queue.length;
    }) as typeof requestAnimationFrame;
    globalThis.cancelAnimationFrame = ((handle: number) => {
      queue[handle - 1] = () => {};
    }) as typeof cancelAnimationFrame;
  });

  afterEach(() => {
    globalThis.requestAnimationFrame = realRaf;
    globalThis.cancelAnimationFrame = realCancel;
  });

  // The latest-wins verb, so that the order of cancel and schedule is not left to a call site.
  it("replaces a pending frame rather than dropping the second call", () => {
    const c = createRafCoalescer();
    const ran: string[] = [];
    c.schedule(() => ran.push("first"));
    expect(c.pending).toBe(true);
    // A plain `schedule` here is a no-op while a frame is pending — which is
    // the whole reason the site needed a second verb.
    c.schedule(() => ran.push("coalesced-away"));
    c.reschedule(() => ran.push("second"));
    expect(ran, "nothing ran synchronously").toEqual([]);
    flush();
    expect(ran, "the FIRST call was replaced, not coalesced").toEqual(["second"]);
    expect(c.pending).toBe(false);
  });

  it("is a no-op after destroy()", () => {
    const c = createRafCoalescer();
    const ran = vi.fn();
    c.destroy();
    c.reschedule(ran);
    expect(c.pending).toBe(false);
    expect(ran).not.toHaveBeenCalled();
  });

  it("schedules normally when nothing is pending", () => {
    const c = createRafCoalescer();
    const ran = vi.fn();
    c.reschedule(ran);
    expect(c.pending).toBe(true);
    flush();
    expect(ran).toHaveBeenCalledTimes(1);
  });

  /** Both verbs work destructured: neither needs `this`. */
  it("survives being destructured off the handle", () => {
    const { reschedule, schedule } = createRafCoalescer();
    const ran = vi.fn();
    reschedule(ran);
    expect(ran, "still nothing runs synchronously").not.toHaveBeenCalled();
    flush();
    expect(ran, "the queued frame ran").toHaveBeenCalledTimes(1);
    // And the other verb off the same destructuring, for the same reason.
    const second = vi.fn();
    schedule(second);
    flush();
    expect(second).toHaveBeenCalledTimes(1);
  });
});
