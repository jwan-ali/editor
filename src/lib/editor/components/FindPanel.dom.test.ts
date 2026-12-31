/**
 */
import { describe, expect, it, vi } from "vitest";
import { mount, unmount, tick } from "svelte";
import FindPanel from "./FindPanel.svelte";
import { createTestFindState } from "../testing/find-state";
import { createPanelState } from "../state/panel.svelte";

// Match navigation (prev/next/close) is mode-agnostic; only the replace
// fold is edit-only. These tests pin that split with editor-less stores.

async function mountPanelWithStore(readonly: boolean) {
  const panel = createPanelState({ getReadonly: () => readonly });
  const find = createTestFindState({
    getEditor: () => null,
    getContainerEl: () => null,
    getReadonly: () => readonly,
    panel,
  });
  const instance = mount(FindPanel, {
    target: document.body,
    props: { panel, find, readonly },
  });
  await tick();
  return { instance, find, panel };
}

async function mountPanel(readonly: boolean) {
  return (await mountPanelWithStore(readonly)).instance;
}

describe("FindPanel mode split", () => {
  it("shows match navigation in readonly, without the replace toggle", async () => {
    const instance = await mountPanel(true);
    try {
      expect(document.body.querySelector('button[aria-label="Next match"]')).not.toBe(null);
      expect(document.body.querySelector('button[aria-label="Previous match"]')).not.toBe(null);
      expect(document.body.querySelector('button[aria-label="Close find and replace"]')).not.toBe(
        null,
      );
      expect(document.body.querySelector('button[aria-label="Toggle replace"]')).toBe(null);
    } finally {
      await unmount(instance);
      document.body.replaceChildren();
    }
  });

  it("shows navigation plus the replace toggle while editing", async () => {
    const instance = await mountPanel(false);
    try {
      expect(document.body.querySelector('button[aria-label="Next match"]')).not.toBe(null);
      expect(document.body.querySelector('button[aria-label="Toggle replace"]')).not.toBe(null);
    } finally {
      await unmount(instance);
      document.body.replaceChildren();
    }
  });
});

describe("FindPanel keyboard reachability", () => {
  it("keeps the bar open when Tab moves focus through its controls", async () => {
    // The panel's keydown dismisses on Tab, so `find` is a dialog (`PANEL_TRAITS`) and the input
    // handler owns only Enter and Escape.
    const { instance, panel } = await mountPanelWithStore(false);
    try {
      panel.toggleMenu("find", document.createElement("button"));
      await tick();
      const input = document.body.querySelector<HTMLInputElement>("input");
      expect(input).not.toBe(null);
      const tab = new KeyboardEvent("keydown", {
        key: "Tab",
        bubbles: true,
        cancelable: true,
      });
      input!.dispatchEvent(tab);
      expect(panel.openMenu).toBe("find");
      expect(tab.defaultPrevented).toBe(false);
    } finally {
      await unmount(instance);
      document.body.replaceChildren();
    }
  });
});

describe("FindPanel count honesty", () => {
  it("blanks the counter while the box holds a term no result set describes", async () => {
    // THE MUTATION: deriving `countState` from `find.total` alone. That count belongs to the last
    // committed term, so during the debounce the counter would show it for a query that has not
    // run.
    const { instance, find } = await mountPanelWithStore(false);
    try {
      const countText = () => document.body.querySelector(".ed-count")?.textContent ?? "";
      expect(countText(), "nothing typed, nothing to say").toBe("");
      find.term = "needle";
      find.applyTermDebounced();
      await tick();
      expect(countText(), "a pending term has no count").toBe("");
    } finally {
      await unmount(instance);
      document.body.replaceChildren();
    }
  });
});

describe("FindPanel count announcement", () => {
  it("shows 1/3 and says 1 of 3", async () => {
    const panel = createPanelState({ getReadonly: () => false });
    const find = {
      ...createTestFindState({
        getEditor: () => null,
        getContainerEl: () => null,
        getReadonly: () => false,
        panel,
      }),
      countState: "hits",
      countLabel: "1/3",
      position: { index: 1, total: 3 },
    };
    const instance = mount(FindPanel, {
      target: document.body,
      props: { panel, find: find as never, readonly: false },
    });
    try {
      await tick();
      const shown = document.body.querySelector(".ed-count")!;
      expect(shown.textContent).toBe("1/3");
      expect(shown.getAttribute("aria-hidden")).toBe("true");
      expect(document.body.querySelector("[aria-live]")!.textContent).toBe("1 of 3");
    } finally {
      await unmount(instance);
      document.body.replaceChildren();
    }
  });
});

describe("FindPanel replace availability", () => {
  it("stays pressable while a term is pending, even though the count is zero", async () => {
    // THE MUTATION: gating replace on `find.total === 0` alone, which would disable both buttons
    // for a new term until the debounce ran. The press flushes the term first.
    const { instance, find } = await mountPanelWithStore(false);
    try {
      document.body.querySelector<HTMLButtonElement>('[aria-label="Toggle replace"]')!.click();
      await tick();
      const replaceOne = () =>
        document.body.querySelector<HTMLButtonElement>(
          'button[aria-label="Replace current match"]',
        )!;
      const replaceAll = () =>
        document.body.querySelector<HTMLButtonElement>('button[aria-label="Replace all matches"]')!;

      // Non-vacuity: an honest zero still disables them.
      expect(replaceOne().disabled, "nothing typed, nothing to replace").toBe(true);

      find.term = "needle";
      await tick();
      expect(find.pending, "the box is ahead of the result set").toBe(true);
      expect(replaceOne().disabled, "a pending term is not a reason to refuse the press").toBe(
        false,
      );
      expect(replaceAll().disabled).toBe(false);
    } finally {
      await unmount(instance);
      document.body.replaceChildren();
    }
  });
});

describe("FindPanel option group", () => {
  it("names the three option toggles as one group", async () => {
    // Unnamed, the three `aria-pressed` toggles are unrelated siblings inside
    // the dialog: nothing says they are one set of search options.
    const instance = await mountPanel(true);
    try {
      const group = document.body.querySelector('[role="group"]');
      expect(group, "the option toggles are grouped").toBeTruthy();
      expect(group!.classList.contains("ed-findopts")).toBe(true);
      expect(group!.getAttribute("aria-label")).toBe("Search options");
      expect(group!.querySelectorAll("button").length, "all three toggles").toBe(3);
    } finally {
      await unmount(instance);
      document.body.replaceChildren();
    }
  });
});

describe("FindPanel field labelling", () => {
  // A field named by `aria-label` alone has no `<label>`.

  it("gives both inputs a real <label for> pair", async () => {
    const instance = await mountPanel(true);
    try {
      const inputs = [...document.body.querySelectorAll("input")];
      // Selected by placeholder: the accessible name comes from the `<label>`.
      const findInput = inputs.find((el) => el.getAttribute("placeholder") === "Find…");
      expect(findInput, "the find field renders").toBeTruthy();
      expect(findInput!.getAttribute("id"), "the field has an id after mount").toBeTruthy();

      const label = document.body.querySelector<HTMLLabelElement>(
        `label[for="${findInput!.getAttribute("id")}"]`,
      );
      expect(label, "a label element points at it").toBeTruthy();
      expect(label!.textContent?.trim()).toBe("Find");
      // `ed-sr-only` — present for AT, not laid out.
      expect(label!.className).toContain("ed-sr-only");
    } finally {
      await unmount(instance);
      document.body.replaceChildren();
    }
  });

  it("the two fields have DIFFERENT ids, so each label binds its own field", async () => {
    // One id for both fields would bind both labels to the first input and still pass the test
    // above.
    const instance = await mountPanel(false);
    try {
      document.body.querySelector<HTMLButtonElement>('[aria-label="Toggle replace"]')!.click();
      await tick();

      const inputs = [...document.body.querySelectorAll("input")];
      const ids = inputs.map((el) => el.getAttribute("id"));
      expect(ids.length, "both fields are present").toBeGreaterThanOrEqual(2);
      expect(new Set(ids).size, "no two fields share an id").toBe(ids.length);
      for (const id of ids) {
        expect(id, "every id is non-empty").toBeTruthy();
        expect(
          document.body.querySelector(`label[for="${id}"]`),
          `a label binds #${id}`,
        ).toBeTruthy();
      }
    } finally {
      await unmount(instance);
      document.body.replaceChildren();
    }
  });
});

/**
 * Enter on the Replace button must NOT cancel the keydown: a button's activation is the keydown's
 * default action. Asserted on the event, because `.click()` bypasses the keydown. See
 * docs/details/editor-keyboard.md.
 */
describe("FindPanel Enter reaches the Replace button", () => {
  /** Open the replace fold and return the two controls it revealed. */
  async function openReplaceFold() {
    const instance = await mountPanel(false);
    const toggle = document.body.querySelector<HTMLButtonElement>('[aria-label="Toggle replace"]')!;
    toggle.click();
    await tick();
    return {
      instance,
      replace: document.body.querySelector<HTMLButtonElement>(
        'button[aria-label="Replace current match"]',
      )!,
      replaceField: document.body.querySelector<HTMLInputElement>('input[placeholder="Replace…"]')!,
    };
  }

  function press(el: Element, key: string, init: KeyboardEventInit = {}) {
    const event = new KeyboardEvent("keydown", {
      key,
      bubbles: true,
      cancelable: true,
      ...init,
    });
    el.dispatchEvent(event);
    return event.defaultPrevented;
  }

  it("does NOT cancel the Enter keydown, so the button can still be activated", async () => {
    const { instance, replace } = await openReplaceFold();
    try {
      expect(replace, "the Replace button rendered").toBeTruthy();
      expect(press(replace, "Enter"), "Enter on the button is left to the browser").toBe(false);
    } finally {
      await unmount(instance);
      document.body.replaceChildren();
    }
  });

  it("…while the FIELD beside it still consumes Enter, so the assertion is not vacuous", async () => {
    // The panel does cancel Enter in the field that owns it.
    const { instance, replaceField } = await openReplaceFold();
    try {
      expect(replaceField, "the replace field rendered").toBeTruthy();
      expect(press(replaceField, "Enter"), "the field consumes Enter").toBe(true);
    } finally {
      await unmount(instance);
      document.body.replaceChildren();
    }
  });

  it("leaves Enter and Escape to the IME while it is composing", async () => {
    // While an input method composes, Enter commits the candidate and Escape cancels it, so both
    // pass through. Mounted by hand to observe the close callback.
    const panel = createPanelState({ getReadonly: () => false });
    const find = createTestFindState({
      getEditor: () => null,
      getContainerEl: () => null,
      getReadonly: () => false,
      panel,
    });
    const closeFindBar = vi.spyOn(find, "close");
    const instance = mount(FindPanel, {
      target: document.body,
      props: { panel, find, readonly: false },
    });
    await tick();
    try {
      const field = document.body.querySelector<HTMLInputElement>('input[placeholder="Find…"]')!;
      expect(field, "the find field rendered").toBeTruthy();
      expect(
        press(field, "Enter", { isComposing: true }),
        "composition Enter is not consumed",
      ).toBe(false);
      press(field, "Escape", { isComposing: true });
      expect(closeFindBar, "composition Escape does not close the bar").not.toHaveBeenCalled();

      // Non-vacuity: the same field consumes both keys once composition ends.
      expect(press(field, "Enter"), "Enter steps once composing is over").toBe(true);
      press(field, "Escape");
      expect(closeFindBar).toHaveBeenCalledTimes(1);
    } finally {
      await unmount(instance);
      document.body.replaceChildren();
    }
  });
});

/**
 * The replace fold is a disclosure, so it names the region it controls. It is not a panel slot, so
 * the pairing is written here from `$props.id()`.
 */
describe("FindPanel replace fold is a disclosure", () => {
  function toggle(): HTMLButtonElement {
    return document.body.querySelector<HTMLButtonElement>('[aria-label="Toggle replace"]')!;
  }

  it("answers `aria-expanded`, and points at the row that appears", async () => {
    const instance = await mountPanel(false);
    try {
      const fold = toggle();
      const controls = fold.getAttribute("aria-controls");
      expect(controls, "the fold names what it controls").toBeTruthy();
      expect(fold.getAttribute("aria-expanded"), "collapsed to begin with").toBe("false");
      // A disclosure, not a toggle: no `aria-pressed`.
      expect(fold.hasAttribute("aria-pressed"), "no pressed state on a fold").toBe(false);

      fold.click();
      await tick();
      expect(fold.getAttribute("aria-expanded"), "the promise follows the fold").toBe("true");
      const region = document.getElementById(controls!);
      expect(region, `aria-controls="${controls}" resolves to a region`).toBeTruthy();
      expect(
        region!.querySelector('input[placeholder="Replace…"]'),
        "and that region is the replace row",
      ).toBeTruthy();
    } finally {
      await unmount(instance);
      document.body.replaceChildren();
    }
  });

  it("its `aria-controls` resolves WHILE the fold is closed", async () => {
    // `aria-controls` must resolve whether the fold is open or not, so the region stays mounted and
    // only the row inside it is not.
    const instance = await mountPanel(false);
    try {
      const controls = toggle().getAttribute("aria-controls");
      expect(controls, "the fold names what it controls").toBeTruthy();
      const region = document.getElementById(controls!);
      expect(region, `aria-controls="${controls}" resolves while collapsed`).toBeTruthy();
      // …and the region is HIDDEN, so it is not announced and its contents
      // are not reachable.
      expect(region!.hasAttribute("hidden"), "the collapsed region is hidden").toBe(true);
      // A mounted input is a submitted one, and the find bar sits inside the host's form.
      expect(
        region!.querySelector('input[placeholder="Replace…"]'),
        "no replace field while collapsed",
      ).toBe(null);
    } finally {
      await unmount(instance);
      document.body.replaceChildren();
    }
  });

  it("keeps the pixel state and the promise as one value", async () => {
    // `IconToggle` takes one `expanded` value for `aria-expanded` and `is-on`.
    const instance = await mountPanel(false);
    try {
      const fold = toggle();
      expect(fold.classList.contains("is-on"), "closed: no active chrome").toBe(false);
      fold.click();
      await tick();
      expect(fold.classList.contains("is-on"), "open: the active chrome follows").toBe(true);
    } finally {
      await unmount(instance);
      document.body.replaceChildren();
    }
  });
});

/**
 * The undo button of a replace-all exists only while it can undo (`state/find.dom.test.ts`), and is
 * a sibling of the outcome paragraph: inside that `role="status"` region it would be read as part
 * of the message.
 */
describe("FindPanel replace-all undo", () => {
  it("offers Undo beside the outcome, outside the status region, and clicking it reverts", async () => {
    const panel = createPanelState({ getReadonly: () => false });
    const storage = {
      results: [{}, {}],
      currentIndex: 0,
      searchTerm: "cat",
      replaceTerm: "dog",
      caseSensitive: false,
      wholeWord: false,
      useRegex: false,
    };
    const state = { doc: { content: { size: 50 } } };
    const undo = vi.fn(() => {
      storage.results = [{}, {}];
      state.doc = { content: { size: 50 } };
    });
    const editor = {
      storage: { findAndReplace: storage },
      commands: {
        setSearchTerm: vi.fn(),
        setReplaceTerm: vi.fn(),
        setCaseSensitive: vi.fn(),
        setWholeWord: vi.fn(),
        setUseRegex: vi.fn(),
        goToNextResult: vi.fn(),
        goToPreviousResult: vi.fn(),
        replace: vi.fn(),
        replaceAll: vi.fn(() => {
          storage.results = [];
          state.doc = { content: { size: 42 } };
          return true;
        }),
        undo,
        clearSearch: vi.fn(),
      },
      get state() {
        return state;
      },
      view: { coordsAtPos: () => ({ top: 10, bottom: 26, left: 0, right: 0 }) },
      isDestroyed: false,
    } as never;
    const find = createTestFindState({
      getEditor: () => editor,
      getContainerEl: () => null,
      getReadonly: () => false,
      panel,
    });
    panel.setPanelHooks(find.panelHooks);
    find.replaceAll();
    await tick();

    const instance = mount(FindPanel, {
      target: document.body,
      props: { panel, find, readonly: false },
    });
    await tick();
    try {
      const outcome = document.body.querySelector('.ed-findoutcome[role="status"]');
      expect(outcome?.textContent?.trim()).toBe("Replaced 2 matches.");
      const undoButton = [...document.body.querySelectorAll("button")].find(
        (b) => b.textContent?.trim() === "Undo",
      );
      expect(undoButton, "the offer is rendered").toBeTruthy();
      // The nesting is the a11y half: a button inside a status region joins the
      // message it is meant to answer.
      expect(outcome?.contains(undoButton!)).toBe(false);

      undoButton!.click();
      await tick();

      expect(undo).toHaveBeenCalledTimes(1);
      expect(document.body.querySelector(".ed-findoutcome"), "the sentence is gone").toBe(null);
    } finally {
      await unmount(instance);
      document.body.replaceChildren();
    }
  });
});
