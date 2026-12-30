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
    release = followAnchor(place, () => scroller);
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
});
