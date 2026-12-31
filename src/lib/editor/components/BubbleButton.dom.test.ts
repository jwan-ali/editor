/**
 * `BubbleButton` is the button both floating surfaces share, so its pairing of `aria-pressed` with
 * `is-on` is pinned here. The icon chain runs through `TableHandles.dom.test.ts`. See
 * docs/details/editor-testing.md.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { mount, unmount } from "svelte";
import BubbleButton from "./BubbleButton.svelte";

type Props = {
  action: { id: string; label: string; danger?: boolean };
  label: string;
  pressed?: boolean;
  disabled?: boolean;
  iconClass?: string;
  dataTip?: string;
  onclick: () => void;
};

// `mount` returns no container, so each render gets its own target and a test can mount several
// variants.
const mounted: { instance: ReturnType<typeof mount>; target: HTMLElement }[] = [];
afterEach(async () => {
  while (mounted.length) {
    const { instance, target } = mounted.pop()!;
    await unmount(instance);
    target.remove();
  }
});

function render(overrides: Partial<Props> = {}) {
  const props: Props = {
    action: { id: "bold", label: "Bold" },
    label: "Bold",
    onclick: vi.fn(),
    ...overrides,
  };
  const target = document.createElement("div");
  document.body.appendChild(target);
  mounted.push({ instance: mount(BubbleButton, { target, props }), target });
  const el = target.querySelector("button");
  if (!el) throw new Error("no button rendered");
  return { el, props };
}

describe("BubbleButton", () => {
  it("renders the toggle chrome and fires the handler", () => {
    const { el, props } = render();
    expect(el.className).toContain("ed-cmb");
    expect(el.getAttribute("aria-label")).toBe("Bold");
    el.click();
    expect(props.onclick).toHaveBeenCalledTimes(1);
  });

  it("mirrors `pressed` onto `is-on` — the half the stylesheet actually reads", () => {
    // No stylesheet keys off `aria-pressed`, so a missing `is-on` would announce "pressed" and look
    // like every other button.
    expect(render({ pressed: true }).el.classList.contains("is-on")).toBe(true);
    expect(render({ pressed: false }).el.classList.contains("is-on")).toBe(false);
    // `undefined` is "not a toggle": no `is-on`, and no `aria-pressed` either.
    const plain = render({ pressed: undefined }).el;
    expect(plain.classList.contains("is-on")).toBe(false);
    expect(plain.hasAttribute("aria-pressed")).toBe(false);
    const on = render({ pressed: true }).el;
    expect(on.getAttribute("aria-pressed")).toBe("true");
    expect(on.classList.contains("is-on")).toBe(true);
  });

  it("keeps the accessible name and the tip as separate channels", () => {
    // `TableHandles` owns its tip (no wrapper) and `ContextBubble` delegates
    // to its `TipWrap` — both spellings must render without the other, or
    // the tooltip shows twice.
    const owns = render({ dataTip: "Bold" }).el;
    expect(owns.getAttribute("data-tip")).toBe("Bold");
    expect(owns.getAttribute("aria-label")).toBe("Bold");
    expect(render({ dataTip: undefined }).el.hasAttribute("data-tip")).toBe(false);
  });

  it("applies the danger modifier and a real `disabled` attribute", () => {
    expect(
      render({ action: { id: "x", label: "X", danger: true } }).el.classList.contains("ed-danger"),
    ).toBe(true);
    expect(render().el.classList.contains("ed-danger")).toBe(false);
    expect(render({ disabled: true }).el.hasAttribute("disabled")).toBe(true);
    expect(render({ disabled: false }).el.hasAttribute("disabled")).toBe(false);
  });
});
