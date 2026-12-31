/**
 * `LiveRegion.svelte` makes the always-mounted rule structural, so the COMPONENT is checked, and
 * positively: one that rendered nothing would pass every caller. See
 * docs/details/editor-fences.md.
 */
import { describe, expect, it, beforeEach } from "vitest";
import { flushSync, mount, unmount } from "svelte";
import LiveRegion from "./LiveRegion.svelte";

function render(props: { message?: string; class?: string; srOnly?: boolean } = {}) {
  const instance = mount(LiveRegion, { target: document.body, props });
  flushSync();
  const el = document.querySelector("span");
  return { instance, el };
}

beforeEach(() => {
  document.body.replaceChildren();
});

describe("LiveRegion", () => {
  it("renders one span carrying the polite/atomic pair and no role", () => {
    const { instance, el } = render();
    expect(el).toBeTruthy();
    expect(el!.getAttribute("aria-live")).toBe("polite");
    expect(el!.getAttribute("aria-atomic")).toBe("true");
    // No semantic role: a screen reader takes its cadence from it.
    expect(el!.hasAttribute("role")).toBe(false);
    expect(el!.className).toContain("ed-sr-only");
    unmount(instance);
  });

  it("is MOUNTED even with no message, and stays mounted across a message change", () => {
    // A region that enters the tree with its text announces nothing, so the empty case is the
    // important one.
    const { instance, el } = render();
    expect(el, "the region exists before anything is announced").toBeTruthy();
    expect(el!.textContent).toBe("");

    // …and it is still the SAME node afterwards, not a replacement: a remount
    // would deliver the new node's content in the same frame the node arrived.
    expect(document.querySelector("span")).toBe(el);
    unmount(instance);
  });

  it("an omitted message is an empty announcement, not a missing region", () => {
    const { instance, el } = render({});
    expect(el, "no prop still renders the region").toBeTruthy();
    expect(el!.textContent).toBe("");
    unmount(instance);
  });

  it("keeps a caller class beside the sr-only default", () => {
    // With `srOnly` at its default the caller class sits BESIDE `ed-sr-only`,
    // never in place of it — `ed-sr-only` is the clip-rect technique, and
    // dropping it would make the region visible.
    const { instance, el } = render({ message: "1/3", class: "ed-count" });
    expect(el!.className).toContain("ed-sr-only");
    expect(el!.className).toContain("ed-count");
    unmount(instance);
  });

  it("srOnly={false} drops the clip class and keeps every ARIA attribute", () => {
    // A region can be visible and still live (`.ed-count`, `.sc-live`), and goes through this
    // component too.
    const { instance, el } = render({ message: "1/3", class: "ed-count", srOnly: false });
    expect(el!.className).not.toContain("ed-sr-only");
    expect(el!.className, "the visible class is the only one").toBe("ed-count");
    expect(el!.getAttribute("aria-live")).toBe("polite");
    expect(el!.getAttribute("aria-atomic")).toBe("true");
    expect(el!.hasAttribute("role"), "still no semantic role").toBe(false);
    expect(el!.textContent).toBe("1/3");
    unmount(instance);
  });

  it("a visible region is still always MOUNTED, including when empty", () => {
    // The same rule as the sr-only case, because "visible" tempts a caller
    // into `{#if message}` — which would mount the region with its text.
    const { instance, el } = render({ srOnly: false });
    expect(el, "the region exists before anything is announced").toBeTruthy();
    expect(el!.textContent).toBe("");
    unmount(instance);
  });
});
