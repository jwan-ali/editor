/**

 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createViewportWatch } from "./viewport-watch.svelte";
import { join } from "node:path";
import { readSource } from "../testing/read-source";

// `createViewportWatch` owns a real resource: an `AbortController` joining a
// `window.resize` listener to a `visualViewport` pair, plus a
// `createRafCoalescer` whose frame has to be released. Its contract — one
// snapshot per frame, the coalescer's release ordering, and the two-verb
// discipline — is fenced here.
//
// It is reached only through `ContextBubble` and `TableHandles`, which exercise
// it incidentally rather than as a contract.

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
    // A `$derived` reading 0 would take the "wider than the viewport" branch
    // of every clamp and pin the surface to the margin, then jump once the
    // first resize arrived.
    const w = createViewportWatch();
    try {
      expect(w.width).toBe(1024);
      expect(w.height).toBe(768);
    } finally {
      w.destroy();
    }
  });

  it("reads ONE snapshot per frame however many resize events arrive", async () => {
    // The coalescing is the point: `resize` fires several times per frame and
    // `visualViewport` fires again for every step of a mobile keyboard
    // animation. Each read is a layout-forcing `getViewport()`.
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
    // The leak this seam exists for: a surface that forgets its teardown leaves
    // a `resize` listener and a `visualViewport` pair live, and they keep
    // writing state after the component is gone.
    //
    // Asserted by OBSERVATION rather than by spying on `removeEventListener`,
    // because the listener is registered with `{ signal }` — `abort()` is what
    // removes it. The question is "does a later resize still write?", and that
    // is what a post-destroy dispatch answers.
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
    // The coalescer half of the same contract: a `resize` in the frame
    // BEFORE teardown must not write after it.
    const w = createViewportWatch();
    stubViewport(320, 240);
    window.dispatchEvent(new Event("resize"));
    expect(w.width, "queued, not yet applied").toBe(1024);
    w.destroy();
    await nextFrame();
    expect(w.width, "and the queued frame did not survive teardown").toBe(1024);
  });

  it("the factory opens NO effect and calls NO flushSync", () => {
    // The fence that remains after the revert, and it is a SHAPE fence because
    // that is all the honest options are.
    //
    // Moving the subscription into an `$effect.root` and adding a `flushSync()`
    // to keep "constructed ⇒ subscribed" true looks equivalent. The
    // `flushSync()` **crashes the app on mount** — `RangeError: Maximum call
    // stack size exceeded` — because both surfaces construct this store during
    // RENDER, so the factory runs inside the effect mounting them and
    // `flushSync` re-enters the traversal the scheduler is already inside.
    //
    // The behavioural fence could not see it: a test that constructs the factory
    // at TOP LEVEL is never inside a flush. Asserting the SUBSTANCE is
    // possible even though the consequence is not — and the note in
    // `viewport-watch.svelte` is what carries the hazard against another route.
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
    expect(source, "the listeners are opened at construction").toMatch(
      /listenOnVisualViewport\(sync/,
    );
    expect(source, "and released by destroy()").toMatch(/listeners\.abort\(\)/);
  });

  it("a destroy() before any resize still releases both listeners", async () => {
    // The shape a rewiring host hits by tearing down without ever seeing a
    // resize, and the one the coalescer's latch has to cover on its own — there
    // is no effect cleanup to do it here.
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
