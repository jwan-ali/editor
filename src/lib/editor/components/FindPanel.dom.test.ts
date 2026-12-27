/**
 */
import { describe, expect, it, vi } from "vitest";
import { mount, unmount, tick } from "svelte";
import FindPanel from "./FindPanel.svelte";
import { createFindState } from "../state/find.svelte";
import { createPanelState } from "../state/panel.svelte";

// Match navigation (prev/next/close) is mode-agnostic; only the replace
// fold is edit-only. These tests pin that split with editor-less stores.

async function mountPanelWithStore(readonly: boolean) {
  const panel = createPanelState({ getReadonly: () => readonly });
  const find = createFindState({
    getEditor: () => null,
    getContainerEl: () => null,
    getReadonly: () => readonly,
    getPanel: () => panel,
  });
  const instance = mount(FindPanel, {
    target: document.body,
    props: { panel, find, readonly, closeFindBar: vi.fn() },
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
    // The panel's shared keydown dismisses on Tab, which made every control
    // after the search field pointer-only. `PANEL_TRAITS.find.dialog` is the
    // exception; the input handler owns only Enter and Escape.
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
    // THE MUTATION THIS GUARDS: deriving `countState` from `findTotal` alone.
    // That mirror belongs to the last COMMITTED term, so during the debounce the
    // counter rendered "1/12" for a query that had not run yet — the same
    // stale-verdict bug the pattern half already had fixed. The counter has no
    // flush to save it (the buttons do), so it declines to speak instead.
    const { instance, find } = await mountPanelWithStore(false);
    try {
      const countText = () => document.body.querySelector(".ed-count")?.textContent ?? "";
      expect(countText(), "nothing typed, nothing to say").toBe("");
      find.findTerm = "needle";
      find.applyFindTermDebounced();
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
      ...createFindState({
        getEditor: () => null,
        getContainerEl: () => null,
        getReadonly: () => false,
        getPanel: () => panel,
      }),
      findCountState: "hits",
      findCountLabel: "1/3",
      findPosition: { index: 1, total: 3 },
    };
    const instance = mount(FindPanel, {
      target: document.body,
      props: { panel, find: find as never, readonly: false, closeFindBar: vi.fn() },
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
    // THE MUTATION THIS GUARDS: gating on `findTotal === 0` alone. That count
    // belongs to the last COMMITTED term, so a box holding a new term after a
    // search with no hits showed two DEAD buttons for the whole debounce — for
    // a term that does match. The press flushes the term first, which is the
    // same argument the steppers already make for not gating on the count.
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

      find.findTerm = "needle";
      await tick();
      expect(find.findPending, "the box is ahead of the result set").toBe(true);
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
  // Hand-writing both inputs here — `{...PLAIN_TEXT_INPUT_ATTRS}` + `class="ed-in"`
  // with NO `<label for>` — names both fields by `aria-label` alone, which is
  // `TextField`'s PRE-MOUNT fallback (`createFormIds` allocates in `onMount`, so
  // the id does not exist before mount). The positive half therefore matters more
  // than the absence: "no aria-label" would also be satisfied by deleting the
  // field, so assert the LABEL elements exist and point at the inputs.

  it("gives both inputs a real <label for> pair, not only the pre-mount fallback", async () => {
    const instance = await mountPanel(true);
    try {
      const inputs = [...document.body.querySelectorAll("input")];
      // Selected by PLACEHOLDER rather than by `aria-label`: after mount the
      // name comes from the `<label>`, and `TextField` deliberately drops the
      // fallback once the id exists — so a field identified by its fallback
      // attribute is a field that has no label.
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
    // The non-vacuity half: a component that allocated one id for both fields
    // would render two labels and bind both to the first input, and the test
    // above would still pass.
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
 * Enter on the Replace button must NOT cancel the keydown.
 *
 * **The test asserts on the EVENT, not on a click.** A `.click()` test passes
 * with or without the handler — `click()` bypasses the keydown entirely — so
 * the assertion is `defaultPrevented`: Enter's activation of a `<button>` is the
 * default action of the keydown, and the default action runs only while the
 * keydown is uncancelled. See docs/details/editor-keyboard.md.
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
    // The non-vacuity half: `defaultPrevented === false` is also what a
    // handler-free keydown returns everywhere, so this pins that the panel
    // really does cancel Enter in the place that owns it — `findInputKeys`
    // steps/replaces and stops the event reaching a surrounding form.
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
    // `isComposing` is how the browser reports a keystroke that belongs to the
    // input method: Enter commits the candidate, so stepping the search on it
    // compares against a query the field does not contain yet, and Escape
    // cancels the candidate window rather than the bar. Both must pass
    // through untouched until the composition ends.
    //
    // Mounted here rather than through `mountPanel` because the assertion is
    // about the CLOSE callback, which that helper does not hand back.
    const panel = createPanelState({ getReadonly: () => false });
    const find = createFindState({
      getEditor: () => null,
      getContainerEl: () => null,
      getReadonly: () => false,
      getPanel: () => panel,
    });
    const closeFindBar = vi.fn();
    const instance = mount(FindPanel, {
      target: document.body,
      props: { panel, find, readonly: false, closeFindBar },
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
 * The replace fold is a DISCLOSURE, so it names the region it controls.
 *
 * Every other popup in the module wires the `aria-expanded` ↔ `aria-controls`
 * pair centrally through `PanelShell`/`setAriaControls`; this one is not a
 * panel slot, so the id comes from the panel's own `createFormIds` and the
 * pairing is written here. See docs/details/editor-accessibility.md.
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
      // A DISCLOSURE, not a toggle: `aria-pressed` is the other question,
      // and answering both leaves "is it on?" with two answers.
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
    // `aria-controls` is a reference to a real element, and half a disclosure
    // pairing is worse than none: the region is mounted either way, with the
    // ROW (and its fields) inside it — so the IDREF resolves, the id is stable
    // across the toggle, and the replace input is still not mounted while the
    // fold is closed.
    const instance = await mountPanel(false);
    try {
      const controls = toggle().getAttribute("aria-controls");
      expect(controls, "the fold names what it controls").toBeTruthy();
      const region = document.getElementById(controls!);
      expect(region, `aria-controls="${controls}" resolves while collapsed`).toBeTruthy();
      // …and the region is HIDDEN, so it is not announced and its contents
      // are not reachable.
      expect(region!.hasAttribute("hidden"), "the collapsed region is hidden").toBe(true);
      // The replace FIELD is not mounted while the fold is closed — a
      // mounted input is a SUBMITTED one, and the find bar lives inside the
      // host's own form.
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
    // The disclosure still has to LOOK open, which `IconToggle` guarantees by
    // taking the same `expanded` value for `aria-expanded` and `is-on`. A
    // control that announces "expanded" while painting as closed is the same
    // split the pressed mirror exists to prevent, one attribute over.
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
 * The way back from a replace-all, as the bar renders it.
 *
 * The state owns the promise (see `state/find.dom.test.ts`); what this pins is that
 * the button exists only while that promise holds, and that it is a SIBLING of
 * the outcome paragraph rather than a child of it. Inside it, the control would
 * live in a `role="status"` region — interactive content in a live region is
 * announced as part of the message — and the paragraph is a `flex-basis: 100%`
 * hint, so it would also have no room in the row.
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
    const find = createFindState({
      getEditor: () => editor,
      getContainerEl: () => null,
      getReadonly: () => false,
      getPanel: () => panel,
    });
    panel.setPanelHooks(find.panelHooks);
    find.replaceAll();
    await tick();

    const instance = mount(FindPanel, {
      target: document.body,
      props: { panel, find, readonly: false, closeFindBar: vi.fn() },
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
