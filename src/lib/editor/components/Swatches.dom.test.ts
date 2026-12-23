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
    // `isSafeCssColor` is a character allowlist, so a document value such as
    // `constructor` passes the gate. A plain-object lookup answered it from
    // `Object.prototype` and rendered `function Object() { [native code] }`
    // as the swatch's accessible name.
    const instance = await mountSwatches("constructor");
    expect(swatchLabels()).toContain("Custom colour (constructor)");
    expect(swatchLabels().join(" ")).not.toContain("native code");
    await unmount(instance);
  });
});
