/**
 * `PanelTrigger` holds four things: `triggerAttachment`, `aria-expanded`, `toggleMenu` and
 * `aria-haspopup`. The last must be the role the panel really renders.
 */
import { describe, expect, it, beforeEach, vi } from "vitest";
import { createRawSnippet, flushSync, mount, unmount } from "svelte";
import PanelTrigger from "./PanelTrigger.svelte";
import { createPanelState } from "../state/panel.svelte";

/**
 * The trigger's glyph, as a raw snippet. A trigger with no content is not a real
 * shape — every caller supplies one — so the test supplies one rather than
 * making `children` optional to be easier to mount.
 */
const GLYPH = createRawSnippet(() => ({ render: () => '<svg class="ed-ic"></svg>' }));

function makePanel() {
  return createPanelState({ getReadonly: () => false, getHeaderHeight: () => 0 });
}

function render(panel: ReturnType<typeof makePanel>, props: Record<string, unknown> = {}) {
  const instance = mount(PanelTrigger, {
    target: document.body,
    props: {
      panel,
      menuId: "find",
      label: "Find",
      class: "ed-trig",
      children: GLYPH,
      ...props,
    },
  });
  flushSync();
  const el = document.querySelector("button")!;
  return { instance, el, panel };
}

beforeEach(() => {
  document.body.replaceChildren();
});

describe("PanelTrigger", () => {
  it("carries the whole four-part contract", () => {
    const { instance, el, panel } = render(makePanel());
    expect(el.getAttribute("aria-expanded")).toBe("false");
    expect(el.getAttribute("aria-label")).toBe("Find");
    expect(el.getAttribute("data-tip")).toBe("Find");
    expect(el.getAttribute("type")).toBe("button");

    el.click();
    flushSync();
    expect(panel.openMenu).toBe("find");
    expect(el.getAttribute("aria-expanded"), "expanded follows the slot").toBe("true");
    expect(el.classList.contains("is-on")).toBe(true);
    unmount(instance);
  });

  it("defaults aria-haspopup to dialog, and takes the role as a parameter", () => {
    // `dialog` is right for every popup but the `MenuPanel` ones, which state `menu`.
    const { instance, el } = render(makePanel());
    expect(el.getAttribute("aria-haspopup")).toBe("dialog");
    unmount(instance);

    const menu = render(makePanel(), { haspopup: "menu" });
    expect(menu.el.getAttribute("aria-haspopup")).toBe("menu");
    unmount(menu.instance);
  });

  it("the haspopup value is never inferred from the trigger", () => {
    // The role is a parameter, not derived from the panel id.
    const { instance, el } = render(makePanel(), { menuId: "blockType" });
    expect(el.getAttribute("aria-haspopup"), "a MenuPanel id does not imply a role").toBe("dialog");
    unmount(instance);
  });

  it("registers itself in the slot trigger map, so focus can return to it", () => {
    // `triggerAttachment` is the half nothing else can check: the trigger map is
    // what `focusPanelOnOpen` hands focus back to on Escape, and forgetting it
    // means Escape closes the panel and strands focus on `<body>`.
    const { instance, el, panel } = render(makePanel(), { menuId: "find" });
    el.click();
    flushSync();
    expect(panel.getTrigger("find"), "the element is the panel’s trigger").toBe(el);
    unmount(instance);
    // …and the map entry is released on unmount, not left pointing at a node
    // the document no longer has.
    expect(panel.getTrigger("find"), "released on teardown").toBe(null);
  });

  it("an accessibleLabel overrides the name while the tip keeps the visible label", () => {
    // The longer accessible name CONTAINS the visible one (WCAG 2.5.3).
    const { instance, el } = render(makePanel(), {
      label: "Text color",
      accessibleLabel: "Text color (active)",
    });
    expect(el.getAttribute("aria-label")).toBe("Text color (active)");
    expect(el.getAttribute("data-tip")).toBe("Text color");
    expect(el.getAttribute("data-tip")).toContain("Text color");
    unmount(instance);
  });

  it("takes the class as a parameter rather than borrowing one", () => {
    // `BUBBLE_ROVE_SELECTOR` keys the arrows on `.ed-cmb`, so the caller's class has to reach the
    // button.
    const { instance, el } = render(makePanel(), { class: "ed-cmb" });
    expect(el.classList.contains("ed-cmb")).toBe(true);
    expect(el.classList.contains("ed-trig"), "and does not add one of its own").toBe(false);
    unmount(instance);
  });

  it("an extra active state is independent of the expanded state", () => {
    // The toolbar's own look (a toggled-on bold) is a different question from
    // "the slot holds this id", and conflating them makes the button look
    // pressed when its panel is closed.
    const { instance, el } = render(makePanel(), { active: true });
    expect(el.classList.contains("is-on"), "active drives the class").toBe(true);
    expect(el.getAttribute("aria-expanded"), "but not the promise").toBe("false");
    unmount(instance);
  });

  it("forwards the shortcut pair for the tooltip and aria-keyshortcuts", () => {
    const { instance, el } = render(makePanel(), {
      shortcut: "find",
      keyshortcuts: "Control+F",
      dataKbd: "Ctrl+F",
    });
    expect(el.getAttribute("aria-keyshortcuts")).toBe("Control+F");
    expect(el.getAttribute("data-kbd")).toBe("Ctrl+F");
    unmount(instance);
  });

  it("passes the currentTarget to toggleMenu, not the event", () => {
    // `toggleMenu` anchors the panel to the trigger ELEMENT; handing it the
    // event would anchor the popup to whatever the browser decided, and the
    // unanchored branch renders it pinned to a viewport corner instead.
    const panel = makePanel();
    const spy = vi.spyOn(panel, "toggleMenu");
    const { instance, el } = render(panel);
    el.click();
    flushSync();
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]![1], "anchored to the button").toBe(el);
    unmount(instance);
  });
});
