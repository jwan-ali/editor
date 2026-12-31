/**
 * Every control with an `icon` prop renders an actual `<svg>`, checked on the OUTPUT: a lowercase
 * binding for the glyph compiles to an empty unknown element while every input looks right. See
 * docs/details/editor-testing.md.
 */
import { describe, expect, it, beforeEach, vi } from "vitest";
import { flushSync, mount, unmount } from "svelte";
import IconToggle from "./IconToggle.svelte";
import BubbleButton from "./BubbleButton.svelte";
import Toolbar from "./Toolbar.svelte";
import FindPanel from "./FindPanel.svelte";
import { createPanelState } from "../state/panel.svelte";
import { markPlatformKnown, resetPlatformMemo } from "../shortcuts";
import { createToolbarState } from "../state/toolbar.svelte";
import { createTestFindState } from "../testing/find-state";
import { Bold, Undo2 } from "@lucide/svelte";

const GLYPH = "svg";

/** The control inside a `[data-tip]` wrapper — a button, or the proxy span. */
function controlFor(wrapper: Element): HTMLElement {
  const el = wrapper as HTMLElement;
  return (el.querySelector("button") ?? el) as HTMLElement;
}

beforeEach(() => {
  document.body.replaceChildren();
  resetPlatformMemo();
  markPlatformKnown();
});

describe("a component passed in an `icon` prop reaches the DOM", () => {
  it("IconToggle renders the glyph, not an empty element", () => {
    const instance = mount(IconToggle, {
      target: document.body,
      props: {
        class: "ed-tbb",
        label: "Bold",
        // A real component, the shape every caller passes.
        icon: Bold as never,
        onclick: () => {},
      },
    });
    flushSync();
    const button = document.querySelector("button")!;
    expect(
      button.querySelector(GLYPH),
      `an <svg> is rendered — got: ${button.innerHTML}`,
    ).toBeTruthy();
    unmount(instance);
  });

  it("IconToggle renders the glyph while DISABLED, through the proxy", () => {
    // The state every toolbar button starts in, and the one a reader meets
    // first: Undo and Redo are disabled until there is something to undo.
    const instance = mount(IconToggle, {
      target: document.body,
      props: {
        class: "ed-tbb",
        label: "Undo",
        icon: Undo2 as never,
        disabled: true,
        onclick: () => {},
      },
    });
    flushSync();
    const inner = document.querySelector(".ed-tbc-inner button")!;
    expect(
      inner.querySelector(GLYPH),
      `an <svg> is rendered — got: ${inner.innerHTML}`,
    ).toBeTruthy();
    unmount(instance);
  });

  it("IconToggle renders no glyph element without an icon", () => {
    const instance = mount(IconToggle, {
      target: document.body,
      props: {
        class: "ed-tbb",
        label: "Undo",
        icon: undefined,
        onclick: () => {},
      },
    });
    flushSync();
    expect(document.querySelector(GLYPH)).toBe(null);
    unmount(instance);
  });

  it("BubbleButton renders the glyph from `icon` and `action.icon`", () => {
    const cases: [string, Record<string, unknown>][] = [
      ["the icon prop", { icon: Bold }],
      ["action.icon", { action: { id: "b", label: "B", icon: Bold } }],
    ];
    for (const [name, extra] of cases) {
      const instance = mount(BubbleButton, {
        target: document.body,
        props: {
          class: "ed-cmb",
          label: "B",
          action: { id: "b", label: "B" },
          onclick: () => {},
          ...extra,
        } as never,
      });
      flushSync();
      const button = document.querySelector("button")!;
      expect(
        button.querySelector(GLYPH),
        `${name} renders an <svg> — got: ${button.innerHTML}`,
      ).toBeTruthy();
      unmount(instance);
      document.body.replaceChildren();
    }
  });

  it("EVERY toolbar control that names a glyph renders it", () => {
    // Asserted as a SET: the defect would reach every control that names a glyph.
    const instance = mount(Toolbar, {
      target: document.body,
      props: {
        panel: createPanelState({ getReadonly: () => false }),
        toolbar: createToolbarState(() => null),
        withEditor: () => false,
        pickImage: vi.fn(),
        imageUploading: false,
        ready: true,
      } as never,
    });
    flushSync();

    const blank: string[] = [];
    const checked: string[] = [];
    for (const wrapper of document.querySelectorAll(".ed-tb [data-tip]")) {
      const control = controlFor(wrapper);
      const name = wrapper.getAttribute("data-tip") ?? control.getAttribute("aria-label") ?? "?";
      checked.push(name);
      if (!control.querySelector(GLYPH)) blank.push(name);
    }

    // Non-vacuity first: the sweep is worthless if it matched nothing.
    expect(
      checked.length,
      "the toolbar exposes controls to check — a shrinking sweep is the failure this guards",
    ).toBeGreaterThanOrEqual(15);

    // A control with no `data-tip` and no glyph would be a DIVIDER or the
    // labelled dropdowns; the dropdowns pass an `Icon` through `children`.
    expect(blank, `controls rendering an empty glyph: ${blank.join(", ")}`).toEqual([]);
    unmount(instance);
  });

  it("every find-bar control that names a glyph renders it", () => {
    // `FindPanel`'s steppers and toggles go through `IconToggle` too.
    const panel = createPanelState({ getReadonly: () => false });
    const find = createTestFindState({
      getEditor: () => null,
      getContainerEl: () => null,
      getReadonly: () => false,
      panel,
    });
    const instance = mount(FindPanel, {
      target: document.body,
      props: { panel, find, readonly: false },
    });
    flushSync();

    const blank: string[] = [];
    const checked: string[] = [];
    for (const wrapper of document.querySelectorAll("[data-tip]")) {
      const control = controlFor(wrapper);
      const name = wrapper.getAttribute("data-tip") ?? control.getAttribute("aria-label") ?? "?";
      checked.push(name);
      if (!control.querySelector(GLYPH)) blank.push(name);
    }
    expect(checked.length, "the find bar exposes controls to check").toBeGreaterThanOrEqual(5);
    expect(blank, `find controls rendering an empty glyph: ${blank.join(", ")}`).toEqual([]);
    unmount(instance);
  });
});
