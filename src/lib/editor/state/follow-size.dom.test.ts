import { afterEach, expect, it, vi } from "vitest";
import { followSize } from "./follow-size";

afterEach(() => vi.unstubAllGlobals());

it("reports the size at once, then once a frame, and not after the stop", () => {
  let resized = () => {};
  const frames: (() => void)[] = [];
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: (entries: unknown[]) => void) {
        resized = () => callback([{ target: el }]);
      }
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => frames.push(run));
  vi.stubGlobal("cancelAnimationFrame", () => {});
  const el = document.createElement("div");
  let width = 10;
  el.getBoundingClientRect = () => ({ width }) as DOMRect;
  const sizes: number[] = [];

  const stop = followSize(el, (rect) => sizes.push(rect.width));
  expect(sizes).toEqual([10]);

  width = 20;
  resized();
  resized();
  expect(sizes, "nothing is read before the frame").toEqual([10]);
  frames.shift()!();
  expect(sizes).toEqual([10, 20]);
  expect(frames, "two resizes share a frame").toHaveLength(0);

  resized();
  stop();
  frames.shift()!();
  expect(sizes, "a frame already asked for does nothing").toEqual([10, 20]);
});
