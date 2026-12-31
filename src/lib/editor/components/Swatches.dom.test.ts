/**
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { mount, unmount } from "svelte";
import Swatches from "./Swatches.svelte";

async function mountSwatches(
  current: string | null,
  colors: string[] = ["#ef4444"],
): Promise<ReturnType<typeof mount>> {
  const instance = mount(Swatches, {
    target: document.body,
    props: { colors, current, pick: vi.fn(), groupLabel: "Text colour" },
  });
  await Promise.resolve();
  return instance;
}

function swatchLabels(): (string | null)[] {
  return [...document.body.querySelectorAll(".ed-sw")].map((el) => el.getAttribute("aria-label"));
}

afterEach(() => {
  document.body.replaceChildren();
});

describe("Swatches.svelte", () => {
  it("names a palette colour", async () => {
    const instance = await mountSwatches("#ef4444");
    expect(swatchLabels()).toContain("Red");
    await unmount(instance);
  });

  it("never answers a colour name from the object prototype", async () => {
    // `isSafeCssColor` passes a value such as `constructor`, which a plain-object lookup would
    // answer from `Object.prototype`.
    const instance = await mountSwatches("constructor");
    expect(swatchLabels()).toContain("Custom colour (constructor)");
    expect(swatchLabels().join(" ")).not.toContain("native code");
    await unmount(instance);
  });
});
