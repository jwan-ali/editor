/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHoverTracker } from "./hover";
import type { OpenBubble } from "./bubble-geometry";
import { editorMenus } from "../menu-config";
import { HOVER_CLOSE_GRACE_MS } from "../placement";

// The hover timing: arming after `showDelay`, suppression during a drag or a link form, and the
// grace close of an open link or image bubble.

function anchorEl(kind: "link" | "img"): HTMLAnchorElement | HTMLImageElement {
  const el = document.createElement(kind === "link" ? "a" : "img");
  if (kind === "link") el.setAttribute("href", "https://example.com");
  else el.setAttribute("src", "/x.png");
  document.body.appendChild(el);
  return el;
}

function makeTracker(overrides: Record<string, unknown> = {}) {
  const opened: Array<{ type: "link" | "image"; el: HTMLElement }> = [];
  let menu: OpenBubble | null = null;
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
 * A pointermove dispatched inside a shadow root, handled by a window listener DURING the dispatch:
 * there `target` is retargeted to the host and `composedPath()` exists only then. `pointerMove`
 * above hand-sets `target`, which a browser does only in the light DOM.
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
 * A hand-stepped rAF queue: the grace close's hit test is frame-coalesced, and rAF never fires
 * under fake timers. See docs/details/editor-testing.md.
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

/** Fake timers that leave `requestAnimationFrame` alone, so the queue above keeps working. */
function useFakeTimers() {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"],
  });
}

/** Runs every queued frame except cancelled ones, which is what the leak cases look for. */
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
    // After a fire the target is kept, or a resting pointer would re-open the bubble every
    // `showDelay`.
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
    // A fire that is refused gives the target back, or that link could never be hovered again.
    // Reachable through `isFormOpen`.
    useFakeTimers();
    let formOpen = false;
    const { t, opened } = makeTracker({ isFormOpen: () => formOpen });
    const link = anchorEl("link");
    // The form opens DURING the delay: one already open would never arm a timer.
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
    // A detached anchor and a failed hit test release the target too.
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
    // Inside a shadow root the hit test must use that root, or it returns the host and suppresses
    // the hover.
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
    // A gate on `e.target` would fail for every in-editor move inside a shadow root, where a window
    // listener sees the host.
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
    // The premise: jsdom retargets.
    expect(seen.target).toBe(host);
    expect(container.contains(seen.target as Node)).toBe(false);
    vi.advanceTimersByTime(editorMenus.showDelay);
    expect(opened).toEqual([{ type: "link", el: link }]);
    vi.useRealTimers();
  });

  it("the cheap container gate still arms the grace close", () => {
    // The container gate must not skip the CLOSE path: a move off the card is the clearest "not on
    // it".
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
    // And a pointer that left must not let a pending open fire.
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
    // The probe runs a frame later, when `composedPath()` is empty and `e.target` is the shadow
    // host, so the path is read at dispatch. Here there is no layout, so the path is the only arm.
    useFakeTimers();
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = host.attachShadow({ mode: "open" });
    const container = document.createElement("div");
    const link = document.createElement("a");
    link.setAttribute("href", "https://example.com");
    container.appendChild(link);
    root.appendChild(container);

    delete (document as unknown as { elementFromPoint?: unknown }).elementFromPoint;

    const { t, closeMenu } = makeTracker({ getContainerEl: () => container });
    // A real dispatch, for a populated path and a retargeted target.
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
    const menu: OpenBubble = {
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
    // `onWindowPointerMove` stays reachable after teardown, so it is latched.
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
 * At most one hit test per frame: it forces layout, and the pointer resting on a link is when a
 * bubble is open.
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
      // On the anchor the composed element already answers, with no layout read.
      for (let i = 0; i < 40; i++) t.onWindowPointerMove(pointerMove(link, i, i));
      flushFrames();
      expect(probes(), "the composed element answered, so no layout read").toBe(0);
      // Off the anchor the hit test answers, once per burst.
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
    // `reschedule` is latest-wins: a probe of an earlier position could close the bubble with the
    // pointer resting on it.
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
    // A probe queued before a close must not arm a new grace timer.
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
