/**
 */
import { afterEach, describe, expect, it } from "vitest";
import { mount, unmount, tick } from "svelte";
import { resolve } from "node:path";
import FindPanel from "./FindPanel.svelte";
import { createTestFindState } from "../testing/find-state";
import { createPanelState } from "../state/panel.svelte";
import { readSource } from "../testing/read-source";

/**
 * `TipWrap` swaps a disabled control for a focusable proxy with its name and state, and the two
 * must not both reach the accessibility tree (`disabled` hides nothing). Driven through the real
 * `FindPanel`. See docs/details/editor-names-and-tips.md.
 */
afterEach(() => {
  document.body.innerHTML = "";
});

/** Mount the find bar with the shipped mock editor. */
async function mountFindPanel() {
  const storage = {
    results: [] as Array<{ from: number; to: number }>,
    currentIndex: -1,
    caseSensitive: false,
    wholeWord: true,
    useRegex: false,
  };
  const cmds = {
    setSearchTerm: () => {},
    setReplaceTerm: () => {},
    setCaseSensitive: () => {},
    setWholeWord: () => {},
    // These write storage, as the real extension does: `find.sync` re-reads it after every command.
    setUseRegex: (v: boolean) => {
      storage.useRegex = v;
    },
    goToNextResult: () => {},
    goToPreviousResult: () => {},
    replace: () => {},
    replaceAll: () => {},
    clearSearch: () => {},
  };
  const ed = {
    storage: { findAndReplace: storage },
    commands: cmds,
    state: { doc: { content: { size: 50 } } },
    view: { coordsAtPos: () => ({ top: 10, bottom: 26, left: 0, right: 0 }) },
    isDestroyed: false,
  } as unknown as import("@tiptap/core").Editor;
  const panel = createPanelState({ getReadonly: () => false });
  const find = createTestFindState({
    getEditor: () => ed,
    getContainerEl: () => null,
    getReadonly: () => false,
  });
  panel.setPanelHooks(find.panelHooks);
  const target = document.createElement("div");
  document.body.appendChild(target);
  const instance = mount(FindPanel, {
    target,
    props: { panel, find, ids: { uid: "u", errorId: "e", replaceId: "r" } } as never,
  });
  await tick();
  return { instance, target, find };
}

describe("a disabled TipWrap proxy does not double-expose its control", () => {
  it("the inner wrapper is aria-hidden, the proxy is not, and it keeps the name and state", async () => {
    const { instance, target, find } = await mountFindPanel();
    // The default config's own reachable case: regex on ⇒ Whole word off.
    find.toggleOption("regex");
    find.term = "";
    find.applyTerm();
    await tick();

    const proxies = [...target.querySelectorAll<HTMLElement>('.ed-tbc[role="button"]')];
    expect(proxies.length, "at least one disabled proxy is on screen").toBeGreaterThan(0);
    let checked = 0;

    // The whole word toggle: the one control that is BOTH a proxy and a
    // toggle, so it is the case where a duplicated `aria-pressed` can be
    // reported out of step.
    const proxy = proxies.find((p) => p.getAttribute("aria-label") === "Whole word")!;
    expect(proxy, "the Whole word proxy").toBeTruthy();
    expect(proxy.getAttribute("aria-disabled")).toBe("true");
    expect(proxy.getAttribute("aria-pressed")).toBe("true");
    // The reason is a static description too: the tip's own `aria-describedby` exists only while
    // the tooltip shows.
    expect(proxy.getAttribute("aria-description")).toBe("Whole word (unavailable with regex)");

    // The proxy is the control, so nothing may hide it; the inner wrapper hides the child. Checked
    // on both, because `closest` cannot tell them apart.
    for (const p of proxies) {
      expect(
        p.getAttribute("aria-hidden"),
        `the "${p.getAttribute("aria-label")}" proxy must stay in the a11y tree`,
      ).toBeNull();
      const inner = p.querySelector(".ed-tbc-inner");
      expect(inner, `the "${p.getAttribute("aria-label")}" proxy wraps .ed-tbc-inner`).toBeTruthy();
      expect(
        inner!.getAttribute("aria-hidden"),
        `the inner wrapper of "${p.getAttribute("aria-label")}" must be aria-hidden`,
      ).toBe("true");
      for (const btn of p.querySelectorAll("button")) {
        // …and the control really is inside THAT wrapper, so the two
        // assertions above are about this button and not a sibling.
        expect(inner!.contains(btn), "the wrapped control is inside the hidden wrapper").toBe(true);
        // Still disabled: the roving filter keys off `hasAttribute('disabled')`,
        // and hiding it must not have replaced that.
        expect(btn.hasAttribute("disabled")).toBe(true);
        checked++;
      }
    }
    // Non-vacuity: the loop above is a no-op on a proxy with no wrapped
    // control, which is the shape a future refactor to a snippet would take.
    expect(checked, "the proxies wrap real controls").toBeGreaterThan(0);
    await unmount(instance);
  });

  it("an ENABLED control is never hidden — there the inner button IS the control", async () => {
    const { instance, target, find } = await mountFindPanel();
    // Regex OFF ⇒ Whole word is available, so it renders as a real button
    // with no proxy at all.
    find.applyTerm();
    await tick();
    const btn = [...target.querySelectorAll("button")].find(
      (b) => b.getAttribute("aria-label") === "Whole word",
    );
    expect(btn, "Whole word is a real button when enabled").toBeTruthy();
    expect(btn!.closest('[aria-hidden="true"]')).toBeNull();
    await unmount(instance);
  });

  it("the wrapper the fix introduces is display:contents, so it adds no box", () => {
    // Without `display: contents` the hidden wrapper would be a box inside the proxy. Read from the
    // stylesheet, as there is no layout here.
    const css = readSource(resolve(import.meta.dirname, "../editor-chrome.css"));
    // Comments stripped first: the rule's own comment legitimately names the
    // property, so a substring test would match the comment alone.
    const body = css.replace(/\/\*[\s\S]*?\*\//g, "");
    const rule = body.match(/\.ed-tbc-inner\s*\{([^}]*)\}/);
    expect(rule, "a .ed-tbc-inner rule must exist").not.toBeNull();
    expect(rule![1]!.replace(/\s+/g, " ")).toContain("display: contents");
  });
});

/**
 * Flipping `disabled` must not drop a focused control's focus to `<body>`. Driven through the real
 * `FindPanel`, by writing `storage.results` and calling `find.sync()` as the extension does.
 */
describe("a control that merely disables keeps focus", () => {
  async function mountFind(matches: number) {
    const storage = {
      results: Array.from({ length: matches }, (_, i) => ({ from: i, to: i + 5 })),
      currentIndex: matches ? 0 : -1,
      caseSensitive: false,
      wholeWord: false,
      useRegex: false,
    };
    const noop = () => {};
    const ed = {
      storage: { findAndReplace: storage },
      commands: {
        setSearchTerm: noop,
        setReplaceTerm: noop,
        setCaseSensitive: noop,
        setWholeWord: noop,
        setUseRegex: noop,
        goToNextResult: noop,
        goToPreviousResult: noop,
        replace: noop,
        replaceAll: noop,
        clearSearch: noop,
      },
      state: { doc: { content: { size: 50 } } },
      view: { coordsAtPos: () => ({ top: 10, bottom: 26, left: 0, right: 0 }) },
      isDestroyed: false,
    } as unknown as import("@tiptap/core").Editor;
    const panel = createPanelState({ getReadonly: () => false });
    const find = createTestFindState({
      getEditor: () => ed,
      getContainerEl: () => null,
      getReadonly: () => false,
    });
    panel.setPanelHooks(find.panelHooks);
    find.open(document.createElement("button"));
    find.toggleReplaceRow();
    find.term = "alpha";
    // Commit the term: the bar reads `find.total` only while it describes the box's term.
    find.applyTerm();
    // `open` seeds from the editor before the storage above is published.
    find.sync();
    const target = document.createElement("div");
    document.body.appendChild(target);
    const inst = mount(FindPanel, {
      target,
      props: { panel, find, readonly: false } as never,
    });
    await tick();

    /** Drive the match count the way the extension does. */
    const setMatches = async (n: number) => {
      storage.results = Array.from({ length: n }, (_, i) => ({ from: i, to: i + 5 }));
      storage.currentIndex = n ? 0 : -1;
      find.sync();
      await tick();
    };
    const button = (label: string) =>
      [...target.querySelectorAll("button")].find((b) => b.getAttribute("aria-label") === label) as
        | HTMLButtonElement
        | undefined;
    const proxy = (label: string) =>
      [...target.querySelectorAll<HTMLElement>('.ed-tbc[role="button"]')].find(
        (p) => p.getAttribute("aria-label") === label,
      );
    return { find, target, inst, setMatches, button, proxy };
  }

  it("keeps the focused Replace-all button focused when the match count hits zero", async () => {
    const { find, inst, setMatches, button, proxy } = await mountFind(24);
    expect(find.total).toBe(24);

    const replaceAll = button("Replace all matches");
    expect(replaceAll, "the Replace all button renders live").toBeTruthy();
    replaceAll!.focus();
    expect(document.activeElement, "it holds focus").toBe(replaceAll);

    // The command ran: the extension's result set is empty.
    await setMatches(0);
    expect(find.total).toBe(0);
    expect(proxy("Replace all matches"), "the proxy took over").toBeTruthy();

    expect(
      document.activeElement,
      "focus must not land on <body> when the control only disables",
    ).not.toBe(document.body);
    expect(
      document.activeElement?.getAttribute("aria-label"),
      "focus is still on the control, now in its proxy form",
    ).toBe("Replace all matches");
    await unmount(inst);
  });

  it("keeps focus going the other way — proxy back to enabled", async () => {
    const { inst, setMatches, button, proxy } = await mountFind(0);
    const p = proxy("Replace all matches");
    expect(p, "a disabled proxy is on screen").toBeTruthy();
    p!.focus();
    expect(document.activeElement, "the proxy holds focus").toBe(p);

    await setMatches(1);

    expect(document.activeElement, "focus did not fall to <body>").not.toBe(document.body);
    // Focus stays on the wrapper span, which already had it; the point is that nothing unmounts.
    expect(
      document.activeElement?.closest(".ed-tbc"),
      "focus is still inside the wrapper",
    ).toBeTruthy();
    expect(button("Replace all matches"), "the button is back and enabled").toBeTruthy();
    expect(button("Replace all matches")!.hasAttribute("disabled")).toBe(false);
    await unmount(inst);
  });
});

/**
 * `busy` is tri-state and defaults to `undefined`: a merely unavailable control must not advertise
 * `aria-busy`.
 */
describe("aria-busy is opt-in, not a default", () => {
  async function toggleProxies() {
    const { find, target, instance } = await mountFindPanel();
    // Regex on ⇒ "Whole word" disables ⇒ an IconToggle proxy is on screen.
    find.toggleOption("regex");
    find.term = "";
    find.applyTerm();
    await tick();
    const proxies = [...target.querySelectorAll<HTMLElement>('.ed-tbc[role="button"]')];
    return { instance, proxies };
  }

  it("a proxy with no busy notion carries no aria-busy", async () => {
    const { instance, proxies } = await toggleProxies();
    expect(proxies.length, "a proxy is on screen").toBeGreaterThan(0);
    for (const p of proxies) {
      expect(
        p.hasAttribute("aria-busy"),
        `the "${p.getAttribute("aria-label")}" proxy has no busy state to state`,
      ).toBe(false);
    }
    await unmount(instance);
  });

  it("no component defaults busy to a value", async () => {
    // The shape half: a `busy = false` default would add the attribute to every proxy.
    const src = readSource(resolve(import.meta.dirname, "IconToggle.svelte"));
    const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/<!--[\s\S]*?-->/g, "");
    expect(code).toMatch(/\bbusy\s*=\s*undefined\b/);
    expect(code, "no `busy = false` default").not.toMatch(/\bbusy\s*=\s*false\b/);
  });
});
