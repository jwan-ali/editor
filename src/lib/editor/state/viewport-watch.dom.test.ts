/**

 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createViewportWatch } from "./viewport-watch.svelte";
import { join } from "node:path";
import { readSource } from "../testing/read-source";

// `createViewportWatch`'s contract: one snapshot per frame, released in order. It holds an
// `AbortController` over the resize listeners and a frame coalescer.

function stubViewport(width: number, height: number) {
  Object.defineProperty(window, "innerWidth", { value: width, configurable: true });
  Object.defineProperty(window, "innerHeight", { value: height, configurable: true });
}

const nextFrame = () => new Promise((r) => requestAnimationFrame(() => r(null)));

describe("createViewportWatch", () => {
  beforeEach(() => {
    stubViewport(1024, 768);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("seeds eagerly from one snapshot, so the first render clamps against a real size", () => {
    // A width of 0 would pin every surface to the margin until the first resize.
    const w = createViewportWatch();
    try {
      expect(w.width).toBe(1024);
      expect(w.height).toBe(768);
    } finally {
      w.destroy();
    }
  });

  it("reads ONE snapshot per frame however many resize events arrive", async () => {
    // `resize` and `visualViewport` fire many times per frame, and each read forces layout.
    const w = createViewportWatch();
    try {
      stubViewport(800, 600);
      window.dispatchEvent(new Event("resize"));
      window.dispatchEvent(new Event("resize"));
      window.dispatchEvent(new Event("resize"));
      expect(w.width, "not yet — the read is coalesced into the frame").toBe(1024);
      await nextFrame();
      expect(w.width).toBe(800);
      expect(w.height).toBe(600);
    } finally {
      w.destroy();
    }
  });

  it("the last event in a frame wins", async () => {
    const w = createViewportWatch();
    try {
      stubViewport(800, 600);
      window.dispatchEvent(new Event("resize"));
      stubViewport(640, 480);
      window.dispatchEvent(new Event("resize"));
      await nextFrame();
      expect(w.width).toBe(640);
      expect(w.height).toBe(480);
    } finally {
      w.destroy();
    }
  });

  it("destroy releases the frame AND both listeners", async () => {
    // After `destroy()` a resize writes nothing. Observed rather than spied, since `abort()`
    // removes the listener.
    const w = createViewportWatch();
    try {
      stubViewport(800, 600);
      window.dispatchEvent(new Event("resize"));
      await nextFrame();
      expect(w.width, "live: the resize landed").toBe(800);
    } finally {
      w.destroy();
    }
    stubViewport(320, 240);
    window.dispatchEvent(new Event("resize"));
    await nextFrame();
    expect(w.width, "destroyed: no listener wrote").toBe(800);
  });

  it("destroy drops a frame that was already queued", async () => {
    // Nor does a resize queued in the frame before.
    const w = createViewportWatch();
    stubViewport(320, 240);
    window.dispatchEvent(new Event("resize"));
    expect(w.width, "queued, not yet applied").toBe(1024);
    w.destroy();
    await nextFrame();
    expect(w.width, "and the queued frame did not survive teardown").toBe(1024);
  });

  it("the factory opens NO effect and calls NO flushSync", () => {
    // A SHAPE fence: the store is constructed during render, so an `$effect.root` with
    // `flushSync()` would overflow the stack on mount, which a top-level test cannot see.
    const source = readSource(join(process.cwd(), "src/lib/editor/state/viewport-watch.svelte.ts"))
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");
    expect(source, "no flushSync — it recurses when called during a flush").not.toMatch(
      /\bflushSync\s*\(/,
    );
    expect(
      source,
      "no effect root — a detached root does not fix the leak it was aimed at",
    ).not.toMatch(/\$effect\b/);
    // The positive half, so the fence cannot be satisfied by deleting the
    // subscription outright.
    expect(source, "it listens from construction").toMatch(/const release = followAnchor\(/);
    expect(source, "and is released by destroy()").toMatch(/destroy: release/);
  });

  it("a destroy() before any resize still releases both listeners", async () => {
    // Teardown without any resize, which only the coalescer's latch covers.
    const w = createViewportWatch();
    w.destroy();
    stubViewport(320, 240);
    window.dispatchEvent(new Event("resize"));
    await nextFrame();
    expect(w.width, "nothing subscribed to write").toBe(1024);
  });

  it("destroy is idempotent, and a post-destroy resize writes nothing", async () => {
    const w = createViewportWatch();
    w.destroy();
    expect(() => w.destroy()).not.toThrow();
    stubViewport(320, 240);
    window.dispatchEvent(new Event("resize"));
    await nextFrame();
    expect(w.width).toBe(1024);
  });

  it("two watches are independent", () => {
    // Each surface owns its own snapshot and its own subscription — sharing
    // one copy across surfaces lets them diverge inside it.
    const a = createViewportWatch();
    const b = createViewportWatch();
    try {
      expect(a.width).toBe(b.width);
      expect(a).not.toBe(b);
    } finally {
      a.destroy();
      b.destroy();
    }
  });
});
