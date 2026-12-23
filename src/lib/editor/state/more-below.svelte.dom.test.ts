/**
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushSync } from "svelte";
import { createMoreBelow } from "./more-below.svelte";

// The "more content below the fold" hint, driven without a mounted editor.
// `Editor.mount.dom.test.ts` cannot reach these rules: jsdom reports every dimension
// as 0, so a mounted editor never shows the hint, and the rules worth pinning are
// about WHEN a layout read happens, not what it answers.

// A frame queue the test steps by hand, so "at most one measure per frame" and
// "a cancelled frame never runs" are assertions and not timing.
let queue = new Map<number, () => void>();
let nextId = 1;
const frames = () => queue.size;
const runFrames = () => {
  const pending = [...queue.values()];
  queue.clear();
  for (const run of pending) run();
};

beforeEach(() => {
  queue = new Map();
  nextId = 1;
  vi.stubGlobal("requestAnimationFrame", (cb: () => void) => {
    const id = nextId++;
    queue.set(id, cb);
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => {
    queue.delete(id);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** A scroller whose layout reads are counted, so "did it measure" is observable. */
function scroller(dims: { scrollHeight: number; clientHeight: number; scrollTop: number }) {
  const el = document.createElement("div");
  let reads = 0;
  Object.defineProperty(el, "scrollHeight", {
    get() {
      reads += 1;
      return dims.scrollHeight;
    },
  });
  Object.defineProperty(el, "clientHeight", { get: () => dims.clientHeight });
  Object.defineProperty(el, "scrollTop", { get: () => dims.scrollTop });
  return { el, reads: () => reads, dims };
}

const OVERFLOWING = { scrollHeight: 500, clientHeight: 200, scrollTop: 0 };
const FITS = { scrollHeight: 200, clientHeight: 200, scrollTop: 0 };

function setup(init: { container?: HTMLElement; ready?: boolean; readonly?: boolean } = {}) {
  // Every input the store reads is its own signal, the way the component's are.
  const s = $state({
    container: init.container as HTMLElement | undefined,
    ready: init.ready ?? true,
    readonly: init.readonly ?? false,
    cap: undefined as string | null | undefined,
    tick: 0,
    doc: { id: "a" } as unknown,
    docThrows: false,
  });
  let store!: ReturnType<typeof createMoreBelow>;
  const stop = $effect.root(() => {
    store = createMoreBelow({
      getContainer: () => s.container,
      isReady: () => s.ready,
      isReadonly: () => s.readonly,
      getCap: () => s.cap,
      getTick: () => s.tick,
      getDoc: () => {
        if (s.docThrows) throw new Error("view destroyed");
        return s.doc;
      },
    });
  });
  flushSync();
  return {
    s,
    store,
    stop,
    /** A content change: a new doc node, then the tick that announces it. */
    edit() {
      s.doc = { id: Math.random() };
      s.tick += 1;
      flushSync();
    },
    /** A selection-only transaction: the tick moves, the doc node does not. */
    moveCaret() {
      s.tick += 1;
      flushSync();
    },
  };
}

describe("createMoreBelow", () => {
  it("shows the hint once a frame measures content below the fold, and hides it when it fits", () => {
    const { el, dims } = scroller({ ...OVERFLOWING });
    const t = setup({ container: el });
    runFrames();
    expect(t.store.visible).toBe(true);
    Object.assign(dims, FITS);
    t.edit();
    runFrames();
    expect(t.store.visible).toBe(false);
    t.stop();
  });

  it("does not measure for a selection-only tick, and does for a changed document", () => {
    const { el, reads } = scroller({ ...OVERFLOWING });
    const t = setup({ container: el });
    runFrames();
    const afterFirst = reads();
    // A held arrow key bumps the tick every frame with the same doc node.
    t.moveCaret();
    t.moveCaret();
    expect(frames(), "no frame is queued for a caret move").toBe(0);
    runFrames();
    expect(reads(), "and no layout is read").toBe(afterFirst);
    t.edit();
    expect(frames()).toBe(1);
    runFrames();
    expect(reads()).toBeGreaterThan(afterFirst);
    t.stop();
  });

  it("collapses a burst into one measure per frame", () => {
    const { el, reads } = scroller({ ...OVERFLOWING });
    const t = setup({ container: el });
    runFrames();
    const base = reads();
    t.edit();
    t.edit();
    t.edit();
    el.dispatchEvent(new Event("scroll"));
    expect(frames()).toBe(1);
    runFrames();
    expect(reads() - base).toBe(1);
    t.stop();
  });

  it("measures when the document cannot be read, rather than skipping", () => {
    const { el, reads } = scroller({ ...OVERFLOWING });
    const t = setup({ container: el });
    runFrames();
    const base = reads();
    t.s.docThrows = true;
    t.moveCaret();
    expect(frames(), "an unreadable doc is the safe direction: measure").toBe(1);
    runFrames();
    expect(reads()).toBeGreaterThan(base);
    t.stop();
  });

  it("arms nothing in view mode, so the hottest edge costs no work", () => {
    const { el, reads } = scroller({ ...OVERFLOWING });
    const t = setup({ container: el, readonly: true });
    t.edit();
    el.dispatchEvent(new Event("scroll"));
    expect(frames()).toBe(0);
    expect(reads()).toBe(0);
    expect(t.store.visible).toBe(false);
    t.stop();
  });

  it("arms nothing for an uncapped scroller (a null cap), and clears a hint already shown", () => {
    const { el } = scroller({ ...OVERFLOWING });
    const t = setup({ container: el });
    runFrames();
    expect(t.store.visible).toBe(true);
    t.s.cap = null;
    flushSync();
    expect(t.store.visible).toBe(false);
    el.dispatchEvent(new Event("scroll"));
    expect(frames(), "the scroll listener is gone with the cap").toBe(0);
    t.stop();
  });

  it("drops a queued frame when readiness falls, so a retry cannot flash a stale hint", () => {
    // No container: the observer effect is not armed, so the content-edge effect's own
    // clear is the only thing that can cancel the frame its tick queued.
    const t = setup({ ready: true });
    t.edit();
    expect(frames()).toBe(1);
    t.s.ready = false;
    flushSync();
    expect(frames(), "the queued frame is cancelled with the readiness").toBe(0);
    expect(t.store.visible).toBe(false);
    t.stop();
  });

  it("re-arms on a new container and cancels the old one’s pending measure", () => {
    const a = scroller({ ...OVERFLOWING });
    const b = scroller({ ...FITS });
    const t = setup({ container: a.el });
    runFrames();
    a.el.dispatchEvent(new Event("scroll"));
    expect(frames()).toBe(1);
    t.s.container = b.el;
    flushSync();
    expect(frames(), "a frame queued for the previous container is dropped").toBe(0);
    a.el.dispatchEvent(new Event("scroll"));
    expect(frames(), "the old container no longer schedules").toBe(0);
    b.el.dispatchEvent(new Event("scroll"));
    expect(frames(), "the new one does").toBe(1);
    runFrames();
    expect(t.store.visible).toBe(false);
    t.stop();
  });

  it("refuses to schedule after destroy()", () => {
    const { el } = scroller({ ...OVERFLOWING });
    const t = setup({ container: el });
    runFrames();
    t.store.destroy();
    t.edit();
    el.dispatchEvent(new Event("scroll"));
    expect(frames()).toBe(0);
    t.stop();
  });
});
