/**
 */
import { describe, expect, it, afterEach, vi } from "vitest";
import { flushSync, mount, unmount } from "svelte";
import BubbleShell from "./BubbleShell.svelte";

/**
 * The bubble CONTAINER that `ContextBubble` and `TableHandles` share: the behaviours a caller could
 * opt out of by passing a prop, and the `role` and `aria-orientation` pairing.
 */

let instances: unknown[] = [];

afterEach(() => {
  for (const instance of instances) unmount(instance as never);
  instances = [];
  document.body.innerHTML = "";
});

function render(props: Record<string, unknown>) {
  // One surface at a time: a test that renders two and then queries `document`
  // gets the FIRST one, so the helper tears down the previous mount first.
  for (const instance of instances) unmount(instance as never);
  instances = [];
  document.body.innerHTML = "";
  const instance = mount(BubbleShell, {
    target: document.body,
    props: {
      label: "Editor actions",
      left: 10,
      top: 20,
      keys: { container: null, close: vi.fn(), focusDocument: vi.fn() },
      ...props,
    } as never,
  });
  instances.push(instance);
  flushSync();
  return {
    el: document.querySelector(".ed-bubble") as HTMLElement,
    instance,
  };
}

describe("BubbleShell", () => {
  it("positions and names itself from the props", () => {
    const { el } = render({ label: "Table actions", left: 12, top: 34, below: true });
    expect(el.style.left).toBe("12px");
    expect(el.style.top).toBe("34px");
    expect(el.classList.contains("is-below")).toBe(true);
    expect(el.getAttribute("aria-label")).toBe("Table actions");
    // The extra class rides alongside `ed-bubble` rather than replacing it.
    const extra = render({ extraClass: "tbl-bubble" });
    expect(extra.el.classList.contains("tbl-bubble")).toBe(true);
    const card = render({ extraClass: "ed-bubble--card" });
    expect(card.el.classList.contains("ed-bubble--card")).toBe(true);
  });

  it("paints a form surface as a dialog with NO orientation", () => {
    // `aria-orientation` is meaningless on a dialog, and a screen reader
    // announcing "horizontal" for one is a false claim about the widget.
    const toolbar = render({ role: "toolbar" }).el;
    expect(toolbar.getAttribute("role")).toBe("toolbar");
    expect(toolbar.getAttribute("aria-orientation")).toBe("horizontal");

    const dialog = render({ role: "dialog" }).el;
    expect(dialog.getAttribute("role")).toBe("dialog");
    expect(dialog.hasAttribute("aria-orientation")).toBe(false);
  });

  it("consumes only the axis it DECLARES", () => {
    // The axis a surface CONSUMES is the axis it DECLARES. Asserted on the mounted shell, because
    // neither the markup nor the handler can see the other.
    const press = (el: HTMLElement, key: string) => {
      const e = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
      el.dispatchEvent(e);
      return e.defaultPrevented;
    };

    // A rovable set the shell can move focus into. The buttons are mounted in a live wrapper,
    // because a detached button cannot take focus, and `keys` are fixed at mount.
    const withButtons = (props: Record<string, unknown>) => {
      for (const instance of instances) unmount(instance as never);
      instances = [];
      document.body.innerHTML = "";

      const container = document.createElement("div");
      for (let i = 0; i < 3; i++) {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "ed-cmb";
        container.appendChild(b);
      }
      document.body.append(container);

      const instance = mount(BubbleShell, {
        target: container,
        props: {
          label: "Editor actions",
          left: 10,
          top: 20,
          ...props,
          keys: {
            container,
            close: vi.fn(),
            focusDocument: vi.fn(),
            ...(props.keys as object),
          },
        } as never,
      });
      instances.push(instance);
      flushSync();
      return container.querySelector(".ed-bubble") as HTMLElement;
    };

    const horizontal = withButtons({ role: "toolbar" });
    expect(horizontal.getAttribute("aria-orientation")).toBe("horizontal");
    expect(press(horizontal, "ArrowRight"), "ArrowRight is the pill axis").toBe(true);
    expect(press(horizontal, "ArrowLeft"), "ArrowLeft is the pill axis").toBe(true);
    expect(press(horizontal, "ArrowDown"), "ArrowDown belongs to the page").toBe(false);
    expect(press(horizontal, "ArrowUp"), "ArrowUp belongs to the page").toBe(false);
    // Home/End are axis-independent and stay ours.
    expect(press(horizontal, "Home")).toBe(true);
    expect(press(horizontal, "End")).toBe(true);

    // A form stacks its controls, so a dialog takes all four arrows.
    const dialog = withButtons({ role: "dialog" });
    expect(dialog.hasAttribute("aria-orientation")).toBe(false);
    expect(press(dialog, "ArrowDown")).toBe(true);
    expect(press(dialog, "ArrowUp")).toBe(true);

    // An explicit `arrows` wins: the link card stacks a URL above a row of actions while its shell
    // still declares `horizontal`.
    const card = withButtons({
      role: "toolbar",
      keys: { arrows: "both" },
    });
    expect(press(card, "ArrowDown"), "the card states its own axis").toBe(true);
    expect(press(card, "ArrowRight"), "the card states its own axis").toBe(true);
  });

  it("hides an unmeasured surface from focus AND from assistive tech", () => {
    // `inert`, `aria-hidden` and the hiding class come together, or the unmeasured table bubble is
    // focusable before it has a width to clamp against.
    const el = render({ unmeasured: true }).el;
    // Read as a PROPERTY: Svelte writes the property, and `hasAttribute` would let `inert=''`,
    // which does nothing, pass.
    expect((el as unknown as { inert?: boolean }).inert).toBe(true);
    expect(el.getAttribute("aria-hidden")).toBe("true");
    // A CLASS and not an inline style, so that `a11y.dom.test.ts` can check that the module styles
    // it.
    expect(el.classList.contains("ed-bubble--unmeasured")).toBe(true);
    expect(el.style.visibility).toBe("");

    const measured = render({ unmeasured: false }).el;
    expect((measured as unknown as { inert?: boolean }).inert).toBeFalsy();
    expect(measured.hasAttribute("aria-hidden")).toBe(false);
    expect(measured.classList.contains("ed-bubble--unmeasured")).toBe(false);
    expect(measured.style.visibility).toBe("");
  });

  it("keeps editor focus on a control press, except on editable targets", () => {
    // `pointer="prevent"`: buttons must not move focus out of the document, but
    // links, inputs and the editable surface keep native behaviour (drag,
    // selection, AT focus).
    const el = render({ pointer: "prevent" }).el;
    const button = document.createElement("button");
    button.type = "button";
    el.appendChild(button);
    const onButton = new MouseEvent("pointerdown", { bubbles: true, cancelable: true });
    button.dispatchEvent(onButton);
    expect(onButton.defaultPrevented).toBe(true);

    const input = document.createElement("input");
    el.appendChild(input);
    const onInput = new MouseEvent("pointerdown", { bubbles: true, cancelable: true });
    input.dispatchEvent(onInput);
    expect(onInput.defaultPrevented).toBe(false);
  });

  it("leaves the press un-prevented in `stop` mode, and keeps it off `window`", () => {
    // The table bubble's mode: it stops propagation and leaves the default alone. Asserted on
    // `window`, because Svelte delegates `pointerdown`: the event has already reached
    // `document.body` and only `document` and `window` are spared. The module's window-level
    // pointer gates are what matter.
    const el = render({ pointer: "stop" }).el;
    const button = document.createElement("button");
    button.type = "button";
    el.appendChild(button);
    const atWindow: string[] = [];
    const onWindow = () => atWindow.push("window");
    window.addEventListener("pointerdown", onWindow);
    try {
      const e = new MouseEvent("pointerdown", { bubbles: true, cancelable: true });
      button.dispatchEvent(e);
      expect(e.defaultPrevented).toBe(false);
      expect(atWindow).toEqual([]);
    } finally {
      window.removeEventListener("pointerdown", onWindow);
    }
  });

  it("hands focusout to the caller's latch and does not swallow focusin", () => {
    // The latch is a pair: the shell writes `focused` on `focusin` and hands `focusout` to the
    // caller. Only the second half is asserted here, because `mount` returns no prop accessors;
    // `TableHandles.dom.test.ts` covers the write.
    const onfocusout = vi.fn();
    const { el } = render({ focused: false, onfocusout });

    el.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    flushSync();
    // Not swallowed: the shell writes its prop and nothing else.
    expect(onfocusout).not.toHaveBeenCalled();

    el.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    flushSync();
    expect(onfocusout).toHaveBeenCalled();
  });

  it("routes Escape through the shared contract and hands focus back", () => {
    // The shell is what calls `handleBubbleKeys`.
    const close = vi.fn();
    const focusDocument = vi.fn();
    // The container is the element the shell renders, so it is read through a getter, as both
    // surfaces do.
    let container: HTMLElement | null = null;
    const { el } = render({
      keys: {
        get container() {
          return container;
        },
        close,
        focusDocument,
      },
    });
    container = el;
    flushSync();

    el.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
    expect(close).toHaveBeenCalled();
    expect(focusDocument).toHaveBeenCalled();
  });
});

describe("BubbleShell Tab", () => {
  function withControls(role: "toolbar" | "dialog") {
    const close = vi.fn();
    const onfocusout = vi.fn();
    const { el } = render({
      role,
      onfocusout,
      keys: { container: null, close, focusDocument: vi.fn() },
    });
    const first = document.createElement("input");
    const last = document.createElement("button");
    const outside = document.createElement("button");
    el.append(first, last);
    document.body.append(outside);
    const key = (type: "keydown" | "keyup", name = "Tab") =>
      first.dispatchEvent(new KeyboardEvent(type, { key: name, bubbles: true, cancelable: true }));
    const leave = (to: Element | null) =>
      first.dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: to }));
    return { close, onfocusout, first, last, outside, key, leave };
  }

  it("a toolbar is dismissed by Tab", () => {
    const { close, key } = withControls("toolbar");
    key("keydown");
    expect(close).toHaveBeenCalledOnce();
  });

  it("a dialog keeps Tab between its controls", () => {
    const { close, last, key, leave } = withControls("dialog");
    key("keydown");
    leave(last);
    key("keyup");
    expect(close).not.toHaveBeenCalled();
  });

  it("a dialog closes when Tab takes focus out, after the caller's focusout", () => {
    const { close, onfocusout, outside, key, leave } = withControls("dialog");
    key("keydown");
    leave(outside);
    expect(close).toHaveBeenCalledOnce();
    expect(onfocusout.mock.invocationCallOrder[0]!).toBeLessThan(
      close.mock.invocationCallOrder[0]!,
    );
  });

  it("a dialog stays open when focus leaves without a Tab (Cancel, Apply, Escape)", () => {
    const { close, outside, key, leave } = withControls("dialog");
    leave(outside);
    // …and a finished Tab does not arm a later, programmatic departure.
    key("keydown");
    key("keyup");
    leave(outside);
    expect(close).not.toHaveBeenCalled();
  });
});
