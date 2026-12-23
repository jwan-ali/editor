/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHoverTracker } from "./hover";
import type { ContextMenuTarget } from "./context-menu.svelte";
import { editorMenus } from "../editor-menus";
import { HOVER_CLOSE_GRACE_MS } from "../placement";

// Hover choreography extracted from context-menu.svelte.ts: arm-on-hover
// (config showDelay), drag/link-form suppression, and the grace close for an
// open link/image bubble. These tests pin the timing contract; the bubble
// geometry itself stays covered by context-menu.dom.test.ts.

function anchorEl(kind: "link" | "img"): HTMLAnchorElement | HTMLImageElement {
  const el = document.createElement(kind === "link" ? "a" : "img");
  if (kind === "link") el.setAttribute("href", "https://example.com");
  else el.setAttribute("src", "/x.png");
  document.body.appendChild(el);
  return el;
}

function makeTracker(overrides: Record<string, unknown> = {}) {
  const opened: Array<{ type: "link" | "image"; el: HTMLElement }> = [];
  let menu: ContextMenuTarget | null = null;
  const closeMenu = vi.fn(() => (menu = null));
  const t = createHoverTracker({
    getMenus: () => editorMenus,
    getContainerEl: () => document.body,
    isFormOpen: () => false,
    getMenu: () => menu,
    getMenuEl: () => null,
    openMenu: (type, el) => {
      opened.push({ type, el });
      // Mirror what context-menu's funnel does: opening the bubble
      // gives the tracker a menu to grace-close against.
      menu = { type, x: 0, y: 0, below: true, el };
    },
    closeMenu,
    refresh: vi.fn(),
    ...overrides,
  });
  return { t, opened, closeMenu };
}

function pointerMove(target: Element, x = 0, y = 0, buttons = 0): PointerEvent {
  const e = new Event("pointermove", { bubbles: true }) as PointerEvent;
  Object.defineProperty(e, "target", { value: target });
  Object.defineProperty(e, "clientX", { value: x });
  Object.defineProperty(e, "clientY", { value: y });
  Object.defineProperty(e, "buttons", { value: buttons });
  return e;
}

/**
 * Runs `handle` on a pointermove exactly the way production does: dispatched on
 * a node inside a shadow root, observed by a WINDOW listener, and handled DURING
 * dispatch.
 *
 * `pointerMove` above hand-defines `target` to whatever the test names, which is
 * how every case in this file has been written — and it is a value the browser
 * only ever delivers in a light DOM. Inside a shadow root the event is
 * RETARGETED: a `window` listener sees the shadow HOST, because `target` is
 * resolved against the tree the listener is attached to. And `composedPath()` is
 * only populated while the event is being dispatched, so handling it after the
 * fact would fail a second way and hide the first. Neither is reproducible with
 * a synthetic `target`.
 */
function dispatchPointerMove(node: Node, handle: (e: PointerEvent) => void, x = 0, y = 0) {
  const capture = (e: Event) => handle(e as PointerEvent);
  window.addEventListener("pointermove", capture, { once: true });
  const e = new Event("pointermove", { bubbles: true, composed: true }) as PointerEvent;
  Object.defineProperty(e, "clientX", { value: x });
  Object.defineProperty(e, "clientY", { value: y });
  Object.defineProperty(e, "buttons", { value: 0 });
  node.dispatchEvent(e);
  window.removeEventListener("pointermove", capture);
}

/**
 * Deterministic rAF harness, the same shape `find.dom.test.ts` uses and for the same
 * reason. The grace-close's hit test is coalesced through `createRafCoalescer`,
 * so those cases need a frame to run before they can assert anything — and jsdom's
 * REAL `requestAnimationFrame` never fires under `vi.useFakeTimers()`, so the
 * frame was silently pending and the assertions measured the wrong thing.
 * See docs/details/editor-testing.md.
 */
let frames: Array<{ cb: FrameRequestCallback; id: number }> = [];
let cancelledFrames: number[] = [];
let nextFrameId = 1;

beforeEach(() => {
  frames = [];
  cancelledFrames = [];
  nextFrameId = 1;
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    frames.push({ cb, id: nextFrameId++ });
    return nextFrameId - 1;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => {
    cancelledFrames.push(id);
  });
});

/**
 * `vi.useFakeTimers()` with `requestAnimationFrame` left ALONE.
 *
 * The default `toFake` set includes rAF, and sinon's fake rAF never fires under
 * `advanceTimersByTime` — so it silently replaced the harness above with a queue
 * that stayed empty, and every grace-close assertion measured a probe that had
 * not run. Naming the faked globals is what keeps the harness and the timers
 * cooperating.
 */
function useFakeTimers() {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"],
  });
}

/**
 * Run every queued frame, including frames a frame schedules — EXCEPT the ones
 * `cancelAnimationFrame` was called for.
 *
 * The cancellation half is load-bearing, not bookkeeping: recording the id
 * without dropping the callback would make `flushFrames()` run work the
 * coalescer believes it cancelled, which is precisely the leak the
 * `clearTimers`/`destroy` cases below exist to catch.
 */
function flushFrames() {
  let guard = 0;
  while (frames.length > 0 && guard++ < 10) {
    const batch = frames;
    frames = [];
    for (const frame of batch) {
      if (!cancelledFrames.includes(frame.id)) frame.cb(0);
    }
  }
}

afterEach(() => {
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("hover tracker", () => {
  it("opens the link bubble after the config showDelay", () => {
    useFakeTimers();
    const { t, opened } = makeTracker();
    const link = anchorEl("link");
    t.onWindowPointerMove(pointerMove(link));
    vi.advanceTimersByTime(editorMenus.showDelay);
    expect(opened).toEqual([{ type: "link", el: link }]);
    vi.useRealTimers();
  });

  it("re-arming the same target does not restart the timer", () => {
    useFakeTimers();
    const { t, opened } = makeTracker();
    const link = anchorEl("link");
    t.onWindowPointerMove(pointerMove(link));
    vi.advanceTimersByTime(editorMenus.showDelay - 100);
    t.onWindowPointerMove(pointerMove(link)); // same target: timer keeps running
    vi.advanceTimersByTime(100);
    expect(opened).toHaveLength(1);
    vi.useRealTimers();
  });

  it("a pointer RESTING on a link does not re-fire openMenu", () => {
    // A timer callback that calls `clearHover()` also nulls
    // `hoverTargetEl` — so the next pointermove over the same link arms a
    // fresh timer and the bubble is re-opened (forced layout + a new setMenu
    // identity = a full bubble re-render) every showDelay for as long as the
    // pointer stayed put.
    useFakeTimers();
    const { t, opened } = makeTracker();
    const link = anchorEl("link");
    t.onWindowPointerMove(pointerMove(link));
    vi.advanceTimersByTime(editorMenus.showDelay);
    expect(opened).toHaveLength(1);
    for (let i = 0; i < 10; i++) {
      t.onWindowPointerMove(pointerMove(link));
      vi.advanceTimersByTime(editorMenus.showDelay);
    }
    expect(opened).toHaveLength(1);
    vi.useRealTimers();
  });

  it("an ABORTED fire re-arms, so the same link can still be hovered later", () => {
    // The `hoverTargetEl` rule above is deliberately narrow: a SUCCESSFUL fire
    // keeps the target so a resting pointer does not re-open the bubble every
    // showDelay. Every ARMED-BUT-REFUSED fire has to give it back — a `return`
    // that kept it would leave `hoverTargetEl` naming an element nothing would
    // ever act on again, and the next move over the SAME link would fail the
    // `hoverTargetEl !== el` test.
    //
    // The `isFormOpen` arm is the reachable one: press a link, close its
    // form, hover the same link again.
    useFakeTimers();
    let formOpen = false;
    const { t, opened } = makeTracker({ isFormOpen: () => formOpen });
    const link = anchorEl("link");
    // Armed with the form CLOSED — the gate at the top of the tracker runs
    // `isFormOpen()` before arming, so a form already open at this point
    // would `clearHover()` and never arm a timer at all. The form has to
    // open DURING the delay, which is what leaves an armed-then-refused
    // target behind.
    t.onWindowPointerMove(pointerMove(link));
    formOpen = true;
    vi.advanceTimersByTime(editorMenus.showDelay + 100);
    expect(opened).toHaveLength(0);
    // The form closes (Escape). The pointer never left the link.
    formOpen = false;
    t.onWindowPointerMove(pointerMove(link, 1, 1));
    vi.advanceTimersByTime(editorMenus.showDelay + 100);
    expect(opened).toHaveLength(1);
    vi.useRealTimers();
  });

  it("a detached anchor at fire time re-arms too", () => {
    // The other two refusal arms — a detached anchor, and a pointer the
    // fire-time hit test resolves elsewhere — release the target the same
    // way, so a link that was transiently unserviceable is not permanently
    // un-hoverable.
    useFakeTimers();
    const { t, opened } = makeTracker();
    const link = anchorEl("link");
    t.onWindowPointerMove(pointerMove(link));
    link.remove(); // detached before the delay elapses
    vi.advanceTimersByTime(editorMenus.showDelay + 100);
    expect(opened).toHaveLength(0);
    // Re-attach and move over it again: the tracker must still be armed.
    document.body.appendChild(link);
    t.onWindowPointerMove(pointerMove(link, 2, 2));
    vi.advanceTimersByTime(editorMenus.showDelay + 100);
    expect(opened).toHaveLength(1);
    vi.useRealTimers();
  });

  it("leaving the link and coming back re-arms the timer", () => {
    // The guard above must not pin the handle forever: a pointer that
    // leaves releases it via clearHover, so returning re-opens.
    useFakeTimers();
    const { t, opened } = makeTracker();
    const first = anchorEl("link");
    t.onWindowPointerMove(pointerMove(first));
    vi.advanceTimersByTime(editorMenus.showDelay);
    expect(opened).toHaveLength(1);
    // Pointer moves off the anchor onto plain text.
    t.onWindowPointerMove(pointerMove(document.createElement("p")));
    vi.advanceTimersByTime(editorMenus.showDelay);
    expect(opened).toHaveLength(1);
    t.onWindowPointerMove(pointerMove(first));
    vi.advanceTimersByTime(editorMenus.showDelay);
    expect(opened).toHaveLength(2);
    vi.useRealTimers();
  });

  it("hit-tests through the container shadow root, not the ambient document", () => {
    // A hard-coded `null` container in `hitTest` makes the
    // shadow-root seam unreachable: the ambient document's
    // `elementFromPoint` returns the shadow HOST, the host is not contained
    // by the link, and `under !== el && !el.contains(under)` suppressed the
    // hover-open entirely.
    useFakeTimers();
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = host.attachShadow({ mode: "open" });
    const container = document.createElement("div");
    const link = document.createElement("a");
    link.setAttribute("href", "https://example.com");
    container.appendChild(link);
    root.appendChild(container);

    const docProbe = host;
    (document as unknown as { elementFromPoint: () => Element | null }).elementFromPoint = () =>
      docProbe;
    (root as unknown as { elementFromPoint: () => Element | null }).elementFromPoint = () => link;

    try {
      const { t, opened } = makeTracker({ getContainerEl: () => container });
      t.onWindowPointerMove(pointerMove(link));
      vi.advanceTimersByTime(editorMenus.showDelay);
      expect(opened).toEqual([{ type: "link", el: link }]);
    } finally {
      Reflect.deleteProperty(document, "elementFromPoint");
    }
    vi.useRealTimers();
  });

  it("accepts an in-editor move whose target arrives RETARGETED to the shadow host", () => {
    // `e.target` is RETARGETED for a `window` listener: a composed pointermove
    // from inside a shadow root reaches `window` with the shadow HOST as its
    // target, and the container is inside that root — so a
    // `containerEl.contains(e.target)` gate fails for every in-editor move.
    // The stubbed `pointerMove` helper cannot see this: it defines `target` to
    // the in-shadow link, which the browser only delivers to a listener bound
    // INSIDE the tree.
    useFakeTimers();
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = host.attachShadow({ mode: "open" });
    const container = document.createElement("div");
    const link = document.createElement("a");
    link.setAttribute("href", "https://example.com");
    container.appendChild(link);
    root.appendChild(container);

    const { t, opened } = makeTracker({ getContainerEl: () => container });
    const seen: { target: EventTarget | null } = { target: null };
    dispatchPointerMove(link, (e) => {
      seen.target = e.target;
      t.onWindowPointerMove(e);
    });
    // The premise, asserted rather than assumed: jsdom retargets like a
    // browser does, so this test is really about the tracker and not about a
    // jsdom quirk.
    expect(seen.target).toBe(host);
    expect(container.contains(seen.target as Node)).toBe(false);
    vi.advanceTimersByTime(editorMenus.showDelay);
    expect(opened).toEqual([{ type: "link", el: link }]);
    vi.useRealTimers();
  });

  it("the cheap container gate still arms the grace close", () => {
    // The gate short-circuits `composedElementFromEvent` + `trackHoverTarget`
    // when the pointer is outside the editor container — and it must NOT
    // short-circuit the CLOSE path: a hover-opened bubble is open precisely
    // because the pointer is on the card, so a move off the card is the
    // clearest possible "not on it" signal.
    //
    // Every other case here passes `getContainerEl: () => document.body`, so
    // the gate never fires; this is the only case that gives the tracker a
    // real container it can reject.
    useFakeTimers();
    const container = document.createElement("div");
    const outside = document.createElement("div");
    document.body.append(container, outside);
    const link = document.createElement("a");
    link.setAttribute("href", "https://example.com");
    container.appendChild(link);

    const { t, closeMenu } = makeTracker({ getContainerEl: () => container });
    t.onWindowPointerMove(pointerMove(link));
    vi.advanceTimersByTime(editorMenus.showDelay);
    expect(closeMenu).not.toHaveBeenCalled();

    // Pointer leaves the container: the gate fires. The grace-close's hit
    // test is frame-coalesced, so the probe runs first…
    t.onWindowPointerMove(pointerMove(outside, 500, 500));
    flushFrames();
    vi.advanceTimersByTime(HOVER_CLOSE_GRACE_MS - 1);
    expect(closeMenu).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(closeMenu).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it("the container gate still drops the armed open timer for an abandoned target", () => {
    // The other half of the same gate: a pointer that left the container
    // must not let a pending open timer fire for a target it abandoned.
    useFakeTimers();
    const container = document.createElement("div");
    const outside = document.createElement("div");
    document.body.append(container, outside);
    const link = document.createElement("a");
    link.setAttribute("href", "https://example.com");
    container.appendChild(link);

    const { t, opened } = makeTracker({ getContainerEl: () => container });
    t.onWindowPointerMove(pointerMove(link));
    t.onWindowPointerMove(pointerMove(outside, 500, 500));
    vi.advanceTimersByTime(editorMenus.showDelay + 100);
    expect(opened).toHaveLength(0);
    vi.useRealTimers();
  });

  it("a drag (e.buttons) suppresses hover-open", () => {
    useFakeTimers();
    const { t, opened } = makeTracker();
    const link = anchorEl("link");
    t.onWindowPointerMove(pointerMove(link, 0, 0, 1));
    vi.advanceTimersByTime(editorMenus.showDelay + 100);
    expect(opened).toHaveLength(0);
    vi.useRealTimers();
  });

  it("a touch pointer never arms hover-open (no hover on touch)", () => {
    useFakeTimers();
    const { t, opened } = makeTracker();
    const link = anchorEl("link");
    const e = pointerMove(link);
    Object.defineProperty(e, "pointerType", { value: "touch" });
    t.onWindowPointerMove(e);
    vi.advanceTimersByTime(editorMenus.showDelay + 100);
    expect(opened).toHaveLength(0);
    vi.useRealTimers();
  });

  it("the open link form suppresses hover-open", () => {
    useFakeTimers();
    const { t, opened } = makeTracker({ isFormOpen: () => true });
    const link = anchorEl("link");
    t.onWindowPointerMove(pointerMove(link));
    vi.advanceTimersByTime(editorMenus.showDelay + 100);
    expect(opened).toHaveLength(0);
    vi.useRealTimers();
  });

  it("a pending timer is cancelled when the pointer moves off the anchor", () => {
    useFakeTimers();
    const { t, opened } = makeTracker();
    const link = anchorEl("link");
    t.onWindowPointerMove(pointerMove(link));
    t.onWindowPointerMove(pointerMove(document.createElement("div")));
    vi.advanceTimersByTime(editorMenus.showDelay + 100);
    expect(opened).toHaveLength(0);
    vi.useRealTimers();
  });

  it("does not grace-close a bubble in a shadow root the pointer is still on", () => {
    // The grace-close probe is frame-coalesced, so it reads the event ONE
    // FRAME LATER than it was dispatched — and `composedPath()` is only
    // populated while an event is IN FLIGHT. A captured event walked in the
    // frame therefore has an empty path and falls through to `e.target`, which
    // for a `window` listener inside a shadow root is the RETARGETED shadow
    // HOST.
    //
    // Here the fallback has to be the ONLY arm, which is also the SSR/jsdom
    // shape `composedElementFromEvent` exists to serve.
    useFakeTimers();
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = host.attachShadow({ mode: "open" });
    const container = document.createElement("div");
    const link = document.createElement("a");
    link.setAttribute("href", "https://example.com");
    container.appendChild(link);
    root.appendChild(container);

    // The premise, asserted rather than assumed: the fallback can only be
    // exercised with no layout to hit-test against.
    delete (document as unknown as { elementFromPoint?: unknown }).elementFromPoint;

    const { t, closeMenu } = makeTracker({ getContainerEl: () => container });
    // Real dispatch inside the root, so the event carries a populated
    // composedPath and a retargeted target — both browser behaviours the
    // hand-built `pointerMove` helper cannot produce.
    dispatchPointerMove(link, (e) => t.onWindowPointerMove(e));
    vi.advanceTimersByTime(editorMenus.showDelay);
    // The bubble is open, and the pointer is still on its anchor.
    dispatchPointerMove(link, (e) => t.onWindowPointerMove(e));
    flushFrames();
    vi.advanceTimersByTime(500);
    expect(closeMenu, "the bubble stayed open while the pointer was on it").not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it("grace-closes an open link bubble when the pointer leaves menu + anchor", () => {
    useFakeTimers();
    const { t, closeMenu } = makeTracker();
    const link = anchorEl("link");
    t.onWindowPointerMove(pointerMove(link));
    vi.advanceTimersByTime(editorMenus.showDelay);
    // jsdom has no elementFromPoint; the stub plays the hit-test: the
    // anchor first (pointer over it), then a far-off node.
    const far = document.createElement("div");
    document.body.appendChild(far);
    let hit: Element = link;
    (document as unknown as { elementFromPoint: () => Element | null }).elementFromPoint = () =>
      hit;
    try {
      // Pointer over the anchor: no close.
      t.onWindowPointerMove(pointerMove(link));
      flushFrames();
      expect(closeMenu).not.toHaveBeenCalled();
      // Pointer far away (elementFromPoint misses the anchor): grace timer arms.
      hit = far;
      t.onWindowPointerMove(pointerMove(far, 999, 999));
      flushFrames();
      vi.advanceTimersByTime(120 - 1); // HOVER_CLOSE_GRACE_MS - 1
      expect(closeMenu).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(closeMenu).toHaveBeenCalledTimes(1);
    } finally {
      delete (document as unknown as { elementFromPoint?: unknown }).elementFromPoint;
    }
    vi.useRealTimers();
  });

  it("does not grace-close a text-selection bubble", () => {
    useFakeTimers();
    const menu: ContextMenuTarget = {
      type: "text",
      x: 0,
      y: 0,
      below: true,
      el: document.body,
    };
    const closeMenu = vi.fn();
    const t = createHoverTracker({
      getMenus: () => editorMenus,
      getContainerEl: () => document.body,
      isFormOpen: () => false,
      getMenu: () => menu,
      getMenuEl: () => null,
      openMenu: vi.fn(),
      closeMenu,
      refresh: vi.fn(),
    });
    t.onWindowPointerMove(pointerMove(document.body, 999, 999));
    vi.advanceTimersByTime(1000);
    expect(closeMenu).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it("grace-closes via target containment when elementFromPoint is unavailable", () => {
    useFakeTimers();
    const { t, closeMenu } = makeTracker();
    const link = anchorEl("link");
    t.onWindowPointerMove(pointerMove(link));
    vi.advanceTimersByTime(editorMenus.showDelay);
    const had = (document as unknown as { elementFromPoint?: unknown }).elementFromPoint;
    delete (document as unknown as { elementFromPoint?: unknown }).elementFromPoint;
    try {
      // Pointer still over the anchor (target containment): no close.
      t.onWindowPointerMove(pointerMove(link));
      flushFrames();
      vi.advanceTimersByTime(1000);
      expect(closeMenu).not.toHaveBeenCalled();
      // Pointer far away: grace timer arms without layout.
      const far = document.createElement("div");
      document.body.appendChild(far);
      t.onWindowPointerMove(pointerMove(far, 999, 999));
      flushFrames();
      vi.advanceTimersByTime(120);
      expect(closeMenu).toHaveBeenCalledTimes(1);
    } finally {
      if (had !== undefined)
        (document as unknown as { elementFromPoint?: unknown }).elementFromPoint = had;
    }
    vi.useRealTimers();
  });

  it("stays quiet after destroy() — a later pointermove must not re-arm the timers", () => {
    useFakeTimers();
    const { t, opened } = makeTracker();
    const link = anchorEl("link");
    document.body.appendChild(link);
    t.destroy();
    // `onWindowPointerMove` stays reachable on the returned object, which is
    // exactly the hazard: without the teardown latch this re-arms the open
    // timer and then drives `openMenu` on an already-destroyed bubble store.
    t.onWindowPointerMove(pointerMove(link), null);
    vi.advanceTimersByTime(editorMenus.showDelay + 100);
    expect(opened).toHaveLength(0);
    vi.useRealTimers();
  });

  it("ignores pointer targets without element geometry instead of throwing", () => {
    useFakeTimers();
    const { t, opened } = makeTracker();
    const link = anchorEl("link");
    // Text-node target (no `closest`): must not throw, must clear pending.
    const text = document.createTextNode("hello");
    link.appendChild(text);
    const e = new Event("pointermove", { bubbles: true }) as PointerEvent;
    Object.defineProperty(e, "target", { value: text });
    Object.defineProperty(e, "buttons", { value: 0 });
    expect(() => t.onWindowPointerMove(e, null)).not.toThrow();
    // Null target (pointer left the document): also a silent no-op.
    const e2 = new Event("pointermove", { bubbles: true }) as PointerEvent;
    Object.defineProperty(e2, "target", { value: null });
    Object.defineProperty(e2, "buttons", { value: 0 });
    expect(() => t.onWindowPointerMove(e2, null)).not.toThrow();
    vi.advanceTimersByTime(editorMenus.showDelay + 100);
    expect(opened).toHaveLength(0);
    vi.useRealTimers();
  });
});

/**
 * The grace-close's hit test is coalesced to one probe per frame.
 *
 * The probe is a layout-flushing read, and the common state while the pointer
 * rests on a link is exactly the state a bubble is open. `doc-listeners.ts`
 * deliberately leaves the window pointermove uncoalesced on the stated grounds
 * that "their own guards already make them cheap"; this guard was the one that
 * was not.
 */
describe("the grace-close hit test is coalesced", () => {
  function openLinkBubble() {
    const link = anchorEl("link");
    const tracker = makeTracker();
    tracker.t.onWindowPointerMove(pointerMove(link));
    vi.advanceTimersByTime(editorMenus.showDelay);
    const far = document.createElement("div");
    document.body.append(far);
    let probes = 0;
    (document as unknown as { elementFromPoint: () => Element | null }).elementFromPoint = () => {
      probes++;
      return far;
    };
    return { ...tracker, far, link, probes: () => probes };
  }

  it("a burst of pointermoves costs ONE hit test at most — and NONE on the bubble", () => {
    useFakeTimers();
    try {
      const { t, far, link, probes } = openLinkBubble();
      // ON the anchor: the COMPOSED element already answers "inside", which is
      // the state a hover bubble spends its life in — so the frame finishes
      // without touching layout at all. Running the hit test first here was a
      // forced layout per frame to re-derive what the event had already said.
      for (let i = 0; i < 40; i++) t.onWindowPointerMove(pointerMove(link, i, i));
      flushFrames();
      expect(probes(), "the composed element answered, so no layout read").toBe(0);
      // OFF the anchor: the negative answer is the hit test's to give (z-order,
      // shadow retargeting), and a burst still costs ONE read because the probe
      // is coalesced per frame.
      for (let i = 0; i < 40; i++) t.onWindowPointerMove(pointerMove(far, i, i));
      // Nothing has run yet: the probe is queued, not inline.
      expect(probes()).toBe(0);
      flushFrames();
      expect(probes(), "40 moves, one layout read").toBe(1);
    } finally {
      delete (document as unknown as { elementFromPoint?: unknown }).elementFromPoint;
    }
  });

  it("still arms the grace close, and on the LAST pointer position", () => {
    useFakeTimers();
    try {
      const { t, closeMenu, far } = openLinkBubble();
      t.onWindowPointerMove(pointerMove(far, 999, 999));
      flushFrames();
      vi.advanceTimersByTime(HOVER_CLOSE_GRACE_MS - 1);
      expect(closeMenu).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(closeMenu).toHaveBeenCalledTimes(1);
    } finally {
      delete (document as unknown as { elementFromPoint?: unknown }).elementFromPoint;
    }
  });

  it("probes the LATEST coordinates of the frame, not the first", () => {
    // The coalescer has two verbs, and this is the difference between them:
    // `schedule` is FIRST-wins (every later pointermove in the frame is
    // dropped), `reschedule` is LATEST-wins. The probe is a pure function of
    // the coordinates, so a first-wins probe judges a position the pointer
    // has already LEFT.
    //
    // The failure is not academic: the pointer crosses onto the bubble
    // later in the same frame, the stale probe says "not inside", the grace
    // timer is armed, and the bubble closes 120 ms later WITH THE POINTER
    // STILL RESTING ON IT — the exact defect the module's own audit
    // lessons record for this file.
    useFakeTimers();
    try {
      const { t, closeMenu, far, link } = openLinkBubble();
      // The hit test answers "inside" only at the LAST position — the
      // bubble's own anchor — so a probe that used the first position
      // would judge "outside".
      const probed: number[] = [];
      (
        document as unknown as { elementFromPoint: (x: number, y: number) => Element | null }
      ).elementFromPoint = (x: number) => {
        probed.push(x);
        return x === 999 ? link : far;
      };
      // Two moves in ONE frame: the first is outside the bubble, the
      // second is on it.
      t.onWindowPointerMove(pointerMove(far, 1, 1));
      t.onWindowPointerMove(pointerMove(far, 999, 999));
      flushFrames();
      expect(probed, "the probe used the frame's last position").toEqual([999]);
      vi.advanceTimersByTime(HOVER_CLOSE_GRACE_MS + 10);
      expect(
        closeMenu,
        "the pointer is on the bubble, so it must not close",
      ).not.toHaveBeenCalled();
    } finally {
      delete (document as unknown as { elementFromPoint?: unknown }).elementFromPoint;
    }
  });

  it("clearTimers() cancels a queued probe, so a closing menu cannot re-arm", () => {
    // The ordering hazard the coalescer introduces, stated as a test: a probe
    // queued by a move that arrived BEFORE the close would otherwise arm a
    // fresh grace timer for a menu that is already gone, and
    // `closeMenu()` would then fire on a target nobody is looking at.
    useFakeTimers();
    try {
      const { t, closeMenu, far } = openLinkBubble();
      t.onWindowPointerMove(pointerMove(far, 999, 999));
      expect(frames.length, "a frame is queued").toBeGreaterThan(0);
      t.clearTimers();
      expect(cancelledFrames.length, "and clearTimers cancels it").toBeGreaterThan(0);
      flushFrames();
      vi.advanceTimersByTime(HOVER_CLOSE_GRACE_MS * 4);
      expect(closeMenu, "no close armed for a cleared menu").not.toHaveBeenCalled();
    } finally {
      delete (document as unknown as { elementFromPoint?: unknown }).elementFromPoint;
    }
  });

  it("destroy() drops a queued probe as well", () => {
    useFakeTimers();
    try {
      const { t, closeMenu, far } = openLinkBubble();
      t.onWindowPointerMove(pointerMove(far, 999, 999));
      t.destroy();
      flushFrames();
      vi.advanceTimersByTime(HOVER_CLOSE_GRACE_MS * 4);
      expect(closeMenu, "teardown leaves the tracker inert").not.toHaveBeenCalled();
    } finally {
      delete (document as unknown as { elementFromPoint?: unknown }).elementFromPoint;
    }
  });

  it("the per-frame decision is free when no link/image bubble is open", () => {
    // The cheap gate: a burst with no bubble open must not queue a frame at
    // all, so the coalescer costs nothing on the common idle path.
    useFakeTimers();
    try {
      const { t } = makeTracker();
      const link = anchorEl("link");
      for (let i = 0; i < 10; i++) t.onWindowPointerMove(pointerMove(link, i, i));
      expect(frames, "nothing queued with no bubble open").toHaveLength(0);
    } finally {
      delete (document as unknown as { elementFromPoint?: unknown }).elementFromPoint;
    }
  });
});
