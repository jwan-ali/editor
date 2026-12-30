import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { followAnchor } from "./follow-anchor";

const nextFrame = () => new Promise((resolve) => requestAnimationFrame(() => resolve(null)));

describe("followAnchor", () => {
  let release: () => void = () => {};
  let scroller: HTMLElement;
  beforeEach(() => {
    scroller = document.createElement("div");
    document.body.append(scroller);
  });
  afterEach(() => {
    release();
    document.body.replaceChildren();
  });

  it("places once a frame, however many scrolls and resizes arrive", async () => {
    const place = vi.fn();
    release = followAnchor(place);
    // Not bubbling, as a real one: only a capturing listener hears it.
    scroller.dispatchEvent(new Event("scroll"));
    scroller.dispatchEvent(new Event("scroll"));
    window.dispatchEvent(new Event("resize"));
    expect(place).not.toHaveBeenCalled();
    await nextFrame();
    expect(place).toHaveBeenCalledTimes(1);
  });

  it("ignores the surface's own scrolling", async () => {
    const place = vi.fn();
    const list = scroller.appendChild(document.createElement("ul"));
    release = followAnchor(place, { getOwnEl: () => scroller });
    list.dispatchEvent(new Event("scroll"));
    await nextFrame();
    expect(place).not.toHaveBeenCalled();
    document.dispatchEvent(new Event("scroll"));
    await nextFrame();
    expect(place).toHaveBeenCalledTimes(1);
  });

  it("the release drops the listeners and a queued frame", async () => {
    const place = vi.fn();
    release = followAnchor(place);
    window.dispatchEvent(new Event("resize"));
    release();
    window.dispatchEvent(new Event("resize"));
    await nextFrame();
    expect(place).not.toHaveBeenCalled();
  });

  it("reads the size alone when asked to ignore scrolling", async () => {
    const place = vi.fn();
    release = followAnchor(place, { scroll: false });
    document.dispatchEvent(new Event("scroll"));
    await nextFrame();
    expect(place).not.toHaveBeenCalled();
    window.dispatchEvent(new Event("resize"));
    await nextFrame();
    expect(place).toHaveBeenCalledTimes(1);
  });

  describe("the visual viewport", () => {
    const original = Object.getOwnPropertyDescriptor(window, "visualViewport");
    const setViewport = (value: unknown) =>
      Object.defineProperty(window, "visualViewport", { value, configurable: true });
    afterEach(() => {
      if (original) Object.defineProperty(window, "visualViewport", original);
      else Reflect.deleteProperty(window, "visualViewport");
    });

    it.each(["resize", "scroll"])("follows its %s", async (type) => {
      const viewport = new EventTarget();
      setViewport(viewport);
      const place = vi.fn();
      release = followAnchor(place);
      viewport.dispatchEvent(new Event(type));
      await nextFrame();
      expect(place).toHaveBeenCalledTimes(1);
    });

    it("lets go of the object it listened to, though the browser has replaced it since", async () => {
      const first = new EventTarget();
      const second = new EventTarget();
      setViewport(first);
      const place = vi.fn();
      release = followAnchor(place);
      setViewport(second);
      release();
      for (const viewport of [first, second]) {
        viewport.dispatchEvent(new Event("resize"));
        viewport.dispatchEvent(new Event("scroll"));
      }
      await nextFrame();
      expect(place).not.toHaveBeenCalled();
    });

    it("works without one, and can be released twice", () => {
      setViewport(undefined);
      release = followAnchor(() => {});
      release();
      expect(release).not.toThrow();
    });
  });
});
