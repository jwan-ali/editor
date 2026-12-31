/**
 */
import { resolve } from "node:path";
import { describe, expect, it, vi, type Mock } from "vitest";
import { blankSourceComments, moduleSources as walkModule } from "./testing/fence-blank";
import {
  BUBBLE_ROVE_SELECTOR,
  ROVE_BUTTON_SELECTOR,
  CONTENTEDITABLE_SELECTOR,
  TEXT_FIELD_SELECTOR,
  wrapIndex,
  roveFocus,
  focusEdge,
  arrowAxis,
  handleEscape,
  handleMenuKeys,
  handleBubbleKeys,
  handleDismissKeys,
  isNavKey,
  isRovingNavKey,
  isTypingTarget,
  bubbleFocusLatch,
  bubbleFocusIn,
} from "./roving";
import { composedActiveElement } from "./menu-dom";
import { readSource } from "./testing/read-source";

// The shared walker (`fence-blank.ts`) — see its header for why the `server/`
// policy is stated there rather than re-derived per fence. This fence reads the
// client tree AND `server/`, because the Word importer walks the same DOM
// helpers and a selector spelled there is just as much a second spelling.
const moduleSources = (ext: string) => walkModule(ext, { includeServer: true });

describe("the editable-selector lists are the only spelling of them", () => {
  // Nobody hand-writes a list of editable elements: `isTypingTarget` answers, and its two selector
  // lists are exported for a caller that cannot use it. A drift shows nowhere, since the bare
  // attribute also matches `[contenteditable="false"]`.
  //
  // The pattern accepts backticks, quotes inside the selector, and a call that is wrapped over
  // several lines.
  const SELECTOR_CALL =
    /\b(?:closest|querySelector|querySelectorAll|matches)\s*(?:<[^>]*>)?\??\.??\s*\(\s*(['"`])((?:(?!\1)[^])*)\1/g;
  const INTERPOLATED_PART = /^\$\{(?:CONTENTEDITABLE|TEXT_FIELD)_SELECTOR\}$/;
  const INTERPOLATES = new RegExp(INTERPOLATED_PART.source.slice(1, -1));
  /** The editable family, by element or attribute name. */
  const FAMILY = /\b(?:contenteditable|input|textarea|select)\b/;
  /**
   * What a selector built from the exported lists may add: ONLY `a`. Not the lists' own tokens, or
   * a hand-written copy of them would pass.
   */
  const ALLOWED_EXTRA = new Set(["a"]);

  /**
   * Selectors that look an element UP rather than ask whether it is a typing target. As whole
   * strings, so that an entry stops matching when it is edited.
   */
  const STRUCTURAL = new Map<string, string>([
    [
      'ul[data-type="taskList"] input[type="checkbox"]',
      "mount-task-boxes.ts disables task-list checkboxes in readonly so they are not tab stops; it is looking for a specific element, not testing a press",
    ],
  ]);

  function selectorOffense(selector: string): boolean {
    if (STRUCTURAL.has(selector)) return false;
    const parts = selector
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean);
    // A selector built FROM an exported list may add only non-editable
    // tokens; a selector that builds its own must not name the family at all.
    if (INTERPOLATES.test(selector)) {
      return parts
        .filter((part) => !INTERPOLATED_PART.test(part))
        .some((part) => !ALLOWED_EXTRA.has(part));
    }
    return FAMILY.test(selector);
  }

  /**
   * The source without comments, by STATEMENT: a call and its selector can be on different lines.
   */
  function statements(source: string): string[] {
    const out: string[] = [];
    let pending = "";
    const flush = () => {
      if (pending) out.push(pending);
      pending = "";
    };
    for (const raw of source.split("\n")) {
      const line = raw.trim();
      if (!line) {
        flush();
        continue;
      }
      if (line.startsWith("//") || line.startsWith("*") || line.startsWith("<!--")) continue;
      pending = pending ? `${pending} ${line}` : line;
      // Complete only when the statement is CLOSED. A line ending in `(` is
      // the wrapped-call case, and flushing there would put the call and its
      // argument in different statements — which is the blindness being fixed.
      if (/[;)}]\s*$/.test(pending)) flush();
    }
    flush();
    return out;
  }

  it("no file outside roving.ts spells an editable selector inline", () => {
    const offenders: string[] = [];
    let compared = 0;
    for (const { base, source } of [...moduleSources(".ts"), ...moduleSources(".svelte")]) {
      if (base === "roving.ts") continue;
      for (const statement of statements(source)) {
        for (const [, , selector] of statement.matchAll(SELECTOR_CALL)) {
          compared++;
          if (selectorOffense(selector!)) offenders.push(`${base}: '${selector}'`);
        }
      }
    }
    expect(offenders).toEqual([]);
    // Non-vacuity: the fence has to be SEEING selectors, or every rule above
    // is decoration. It is also the assertion that would fail if the
    // extraction stopped matching Svelte's real syntax.
    expect(compared).toBeGreaterThan(20);
  });

  it("sees a quoted-attribute selector and a wrapped call", () => {
    // The two shapes the pattern above is built for, asserted directly so a
    // future edit to the regex cannot quietly narrow it back.
    const probe = [
      `const a = el.matches('[contenteditable="false"]');`,
      `const b = el.closest(`,
      `	'input, textarea'`,
      `);`,
      `const c = document.querySelectorAll('ul[data-type="taskList"] input');`,
    ].join("\n");
    const seen = statements(probe).flatMap((s) => [...s.matchAll(SELECTOR_CALL)].map((m) => m[2]!));
    expect(seen).toEqual([
      '[contenteditable="false"]',
      "input, textarea",
      'ul[data-type="taskList"] input',
    ]);
    // …and each of them is a violation this fence exists to catch, so the
    // assertion above is not just seeing them.
    expect(seen.map(selectorOffense)).toEqual([true, true, true]);
  });

  it("the exported lists still cover every flavor the guard claims", () => {
    // The other direction: a fence that only bans hand-written lists would
    // still pass if someone trimmed the list itself.
    for (const flavor of ["true", "", "plaintext-only"]) {
      expect(CONTENTEDITABLE_SELECTOR).toContain(`[contenteditable="${flavor}"]`);
    }
    for (const field of ["input", "textarea"]) {
      expect(TEXT_FIELD_SELECTOR).toContain(field);
    }
    // `[contenteditable="false"]` must NOT be in the list — a non-editable
    // surface is not a typing target.
    expect(CONTENTEDITABLE_SELECTOR).not.toContain("false");
    expect(isTypingTarget(document.createElement("div"))).toBe(false);
    const notEditable = document.createElement("div");
    notEditable.setAttribute("contenteditable", "false");
    expect(isTypingTarget(notEditable)).toBe(false);
  });
});

describe("the navigation key set is spelled once", () => {
  // The keys a surface takes have to be those of the `aria-orientation` it declares. Compared here,
  // because one is in the markup and the other in the code. See docs/details/editor-keyboard.md.
  it("arrowAxis answers each axis, and refuses the keys outside it", () => {
    const key = (k: string) => ({ key: k }) as KeyboardEvent;
    // vertical (the default): Down/Up only.
    expect(arrowAxis(key("ArrowDown"))).toBe(1);
    expect(arrowAxis(key("ArrowUp"))).toBe(-1);
    expect(arrowAxis(key("ArrowRight"))).toBeNull();
    expect(arrowAxis(key("ArrowLeft"))).toBeNull();
    // horizontal: Left/Right only — the toolbar's rail.
    expect(arrowAxis(key("ArrowRight"), "horizontal")).toBe(1);
    expect(arrowAxis(key("ArrowLeft"), "horizontal")).toBe(-1);
    expect(arrowAxis(key("ArrowDown"), "horizontal")).toBeNull();
    expect(arrowAxis(key("ArrowUp"), "horizontal")).toBeNull();
    // both: the bubble / two-dimensional case, where Left/Right mirror Up/Down.
    expect(arrowAxis(key("ArrowDown"), "both")).toBe(1);
    expect(arrowAxis(key("ArrowUp"), "both")).toBe(-1);
    expect(arrowAxis(key("ArrowRight"), "both")).toBe(1);
    expect(arrowAxis(key("ArrowLeft"), "both")).toBe(-1);
    // A non-arrow is never a roving arrow on any axis, and never `0` — the
    // `null` return is what tells the caller not to consume it.
    for (const axis of ["vertical", "both", "horizontal"] as const) {
      expect(arrowAxis(key("Home"), axis)).toBeNull();
      expect(arrowAxis(key("Enter"), axis)).toBeNull();
    }
  });

  // Only `roving.ts` may say "any arrow" with `startsWith('Arrow')`. Telling Home from End after
  // the check is fine.
  it("derives the arrow prefix form only in roving.ts", () => {
    const offenders: string[] = [];
    for (const { base, source } of [...moduleSources(".ts"), ...moduleSources(".svelte")]) {
      if (base === "roving.ts") continue;
      for (const [i, raw] of source.split("\n").entries()) {
        const line = raw.trim();
        if (line.startsWith("//") || line.startsWith("*") || line.startsWith("<!--")) continue;
        if (line.includes("startsWith('Arrow')")) offenders.push(`${base}:${i + 1}: ${line}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("derives the MODIFIER exemption only in roving.ts", () => {
    // A navigation key TOGETHER with a modifier test is a second spelling of `isRovingNavKey`. Each
    // alone is legitimate, so the test asks for the pair.
    const NAV_SIGNAL =
      /isNavKey|isRovingNavKey|ArrowUp|ArrowDown|ArrowLeft|ArrowRight|['"]Home['"]|['"]End['"]/;
    const MODIFIER_TEST = /(ctrlKey|metaKey|altKey)\s*\|\|/;
    const offenders: string[] = [];
    let modifierTestsSeen = 0;
    for (const { base, source } of [...moduleSources(".ts"), ...moduleSources(".svelte")]) {
      if (base === "roving.ts") continue;
      for (const [i, raw] of source.split("\n").entries()) {
        const line = raw.trim();
        if (line.startsWith("//") || line.startsWith("*") || line.startsWith("<!--")) continue;
        if (!MODIFIER_TEST.test(line)) continue;
        modifierTestsSeen++;
        if (NAV_SIGNAL.test(line)) offenders.push(`${base}:${i + 1}: ${line}`);
      }
    }
    expect(offenders).toEqual([]);
    // Non-vacuity: the pattern must still match somewhere in the module, or a
    // rename would leave this fence permanently green and matching nothing.
    expect(modifierTestsSeen).toBeGreaterThan(0);
  });

  it("the two halves agree on every key, and the modifier exemption is the only difference", () => {
    const ev = (key: string, mods: Partial<KeyboardEventInit> = {}) =>
      new KeyboardEvent("keydown", { key, ...mods });
    for (const key of ["Home", "End", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"]) {
      expect(isNavKey(ev(key)), key).toBe(true);
      expect(isRovingNavKey(ev(key)), key).toBe(true);
      // …and the modifier exemption, which is the half callers otherwise
      // re-implement by pre-guarding on the key set.
      for (const mod of ["ctrlKey", "metaKey", "altKey", "shiftKey"] as const) {
        expect(isRovingNavKey(ev(key, { [mod]: true })), `${key}+${mod}`).toBe(false);
      }
    }
    for (const key of ["a", "Enter", "Escape", "Tab", "PageDown", "F10", " "]) {
      expect(isNavKey(ev(key)), key).toBe(false);
      expect(isRovingNavKey(ev(key)), key).toBe(false);
    }
  });
});

describe("wrapIndex", () => {
  it("wraps forward from last to first", () => expect(wrapIndex(4, 5, 1)).toBe(0));
  it("wraps backward from first to last", () => expect(wrapIndex(0, 5, -1)).toBe(4));
  it("steps within bounds", () => expect(wrapIndex(1, 5, 1)).toBe(2));
  it("handles large deltas via mod", () => expect(wrapIndex(0, 5, 6)).toBe(1));
  it("returns -1 for empty list (no valid index)", () => expect(wrapIndex(0, 0, 1)).toBe(-1));
  it("returns -1 for non-finite inputs", () => {
    expect(wrapIndex(NaN, 5, 1)).toBe(-1);
    expect(wrapIndex(0, NaN, 1)).toBe(-1);
    expect(wrapIndex(0, 5, NaN)).toBe(-1);
    expect(wrapIndex(0, -1, 1)).toBe(-1);
  });
  it("negative index wraps", () => expect(wrapIndex(-1, 5, 1)).toBe(0));
});

describe("roveFocus", () => {
  function row(count: number): HTMLElement {
    const container = document.createElement("div");
    for (let i = 0; i < count; i++) {
      const btn = document.createElement("button");
      btn.dataset.i = String(i);
      container.append(btn);
    }
    document.body.append(container);
    return container;
  }

  it("focuses the next matching element", () => {
    const container = row(3);
    const items = [...container.querySelectorAll("button")];
    roveFocus(container, "button", items[0]!, 1);
    expect(document.activeElement).toBe(items[1]);
  });

  it("wraps backward from the first element", () => {
    const container = row(3);
    const items = [...container.querySelectorAll("button")];
    roveFocus(container, "button", items[0]!, -1);
    expect(document.activeElement).toBe(items[2]);
  });

  it("treats an unfocused start as index -1 (wraps to last)", () => {
    const container = row(2);
    const items = [...container.querySelectorAll("button")];
    roveFocus(container, "button", null, 1);
    expect(document.activeElement).toBe(items[0]);
  });

  it("lands on the last item when roving up from nowhere", () => {
    const container = row(3);
    const items = [...container.querySelectorAll("button")];
    roveFocus(container, "button", null, -1);
    expect(document.activeElement).toBe(items[2]);
    container.remove();
  });

  it("does nothing with a null container", () => {
    expect(() => roveFocus(null, "button", null, 1)).not.toThrow();
  });

  it("skips disabled and hidden items", () => {
    const container = row(4);
    const items = [...container.querySelectorAll("button")];
    items[1]!.setAttribute("disabled", "");
    items[2]!.setAttribute("hidden", "");
    roveFocus(container, "button", items[0]!, 1);
    expect(document.activeElement).toBe(items[3]);
    container.remove();
  });

  it("skips aria-disabled items", () => {
    const container = row(3);
    const items = [...container.querySelectorAll("button")];
    items[1]!.setAttribute("aria-disabled", "true");
    roveFocus(container, "button", items[0]!, 1);
    expect(document.activeElement).toBe(items[2]);
    container.remove();
  });

  it("lands on TipWrap disabled proxies (focusable spans)", () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const b0 = document.createElement("button");
    const proxy = document.createElement("span");
    proxy.className = "ed-tbc";
    proxy.setAttribute("tabindex", "0");
    const inner = document.createElement("button");
    inner.setAttribute("disabled", "");
    proxy.appendChild(inner);
    const b2 = document.createElement("button");
    container.append(b0, proxy, b2);
    roveFocus(container, ROVE_BUTTON_SELECTOR, b0, 1);
    expect(document.activeElement).toBe(proxy);
    container.remove();
  });

  it("skips inert subtrees (measuring bubbles)", () => {
    const container = row(3);
    const items = [...container.querySelectorAll("button")];
    items[1]!.setAttribute("inert", "");
    roveFocus(container, "button", items[0]!, 1);
    expect(document.activeElement).toBe(items[2]);
    container.remove();
  });

  it("skips an item whose inert probe THROWS — the filter must fail closed", () => {
    // When the check throws, the item counts as inert: `focus()` on an inert element does nothing,
    // and the arrows would be stuck there.
    const container = row(3);
    const items = [...container.querySelectorAll("button")];
    items[1]!.closest = () => {
      throw new Error("probe unavailable");
    };
    roveFocus(container, "button", items[0]!, 1);
    expect(document.activeElement).toBe(items[2]);
    // And the surviving item still answers on the way back, so the flip did
    // not simply exclude everything.
    roveFocus(container, "button", items[2]!, -1);
    expect(document.activeElement).toBe(items[0]);
    container.remove();
  });
});

describe("focusEdge (Home/End)", () => {
  function row(count: number): HTMLElement {
    const container = document.createElement("div");
    for (let i = 0; i < count; i++) {
      const btn = document.createElement("button");
      container.append(btn);
    }
    document.body.append(container);
    return container;
  }

  it("jumps to the first and last rovable item", () => {
    // Reached through `handleMenuKeys` elsewhere, but Home/End is the
    // toolbar's and the palette menus' own path — pin it directly.
    const container = row(3);
    const items = [...container.querySelectorAll("button")];
    focusEdge(container, "button", "first");
    expect(document.activeElement).toBe(items[0]);
    focusEdge(container, "button", "last");
    expect(document.activeElement).toBe(items[2]);
  });

  it("skips disabled and hidden items", () => {
    const container = row(3);
    const items = [...container.querySelectorAll("button")];
    items[0]!.setAttribute("disabled", "");
    items[2]!.setAttribute("hidden", "");
    focusEdge(container, "button", "first");
    expect(document.activeElement).toBe(items[1]);
    focusEdge(container, "button", "last");
    expect(document.activeElement).toBe(items[1]);
  });

  it("is a no-op without a container or a match", () => {
    const container = row(1);
    expect(() => focusEdge(null, "button", "first")).not.toThrow();
    expect(() => focusEdge(container, ".nope", "first")).not.toThrow();
  });
});

describe("rove selectors", () => {
  // It has three users, so a class the bubble gains has to be in it.
  it("BUBBLE_ROVE_SELECTOR covers the bubble controls", () => {
    const bubble = document.createElement("div");
    bubble.innerHTML = `
			<button class="ed-cmb">action</button>
			<button class="ed-linkcard-act">preview action</button>
			<span class="ed-tbc" tabindex="0"><button class="ed-cmb" disabled>x</button></span>
		`;
    document.body.append(bubble);
    // Four raw matches: the two actions, the TipWrap proxy, and the
    // disabled button nested inside it (which `roveFocus` then skips).
    expect(bubble.querySelectorAll(BUBBLE_ROVE_SELECTOR).length).toBe(4);
    // Behaviourally: the proxy is reachable (it survives the disabled/hidden
    // filter) and the nested disabled button is not a stop.
    const items = [...bubble.querySelectorAll<HTMLElement>(BUBBLE_ROVE_SELECTOR)];
    // From the first action, Down must land on the link-card action — not
    // skip it, and not land on the disabled button inside the proxy.
    roveFocus(bubble, BUBBLE_ROVE_SELECTOR, items[0]!, 1);
    expect(document.activeElement).toBe(items[1]);
    // …and from the last action, the proxy itself.
    roveFocus(bubble, BUBBLE_ROVE_SELECTOR, items[1]!, 1);
    expect(document.activeElement).toBe(items[2]);
  });

  it("ROVE_BUTTON_SELECTOR includes the TipWrap disabled proxy", () => {
    // A disabled toolbar action leaves tab order, so its tip/label would be
    // unreachable without the proxy.
    const bar = document.createElement("div");
    bar.innerHTML = `<button>enabled</button><span class="ed-tbc" tabindex="0"><button disabled>x</button></span>`;
    document.body.append(bar);
    // Three raw matches; the inner disabled button is filtered out.
    expect(bar.querySelectorAll(ROVE_BUTTON_SELECTOR).length).toBe(3);
    // Land on the proxy, never on the disabled button inside it.
    roveFocus(bar, ROVE_BUTTON_SELECTOR, null, -1);
    expect(document.activeElement).toBe(bar.querySelector(".ed-tbc"));
  });
});

describe("handleEscape", () => {
  it("closes, refocuses the trigger and reports handled", () => {
    const trg = document.createElement("button");
    document.body.append(trg);
    const close = vi.fn();
    const e = new KeyboardEvent("keydown", { key: "Escape" });
    expect(handleEscape(e, close, trg)).toBe(true);
    expect(close).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(trg);
    trg.remove();
  });

  it("closes without a trigger and still reports handled", () => {
    const close = vi.fn();
    const e = new KeyboardEvent("keydown", { key: "Escape" });
    expect(handleEscape(e, close, null)).toBe(true);
    expect(close).toHaveBeenCalledOnce();
  });

  it("ignores other keys without closing", () => {
    const close = vi.fn();
    const e = new KeyboardEvent("keydown", { key: "ArrowDown" });
    expect(handleEscape(e, close, null)).toBe(false);
    expect(close).not.toHaveBeenCalled();
  });
});

describe("handleMenuKeys (shared floating-menu contract)", () => {
  function row(count: number): HTMLElement {
    const container = document.createElement("div");
    for (let i = 0; i < count; i++) container.append(document.createElement("button"));
    document.body.append(container);
    return container;
  }

  it("Escape closes, refocuses the trigger, and reports consumed", () => {
    const trg = document.createElement("button");
    document.body.append(trg);
    const close = vi.fn();
    const e = new KeyboardEvent("keydown", { key: "Escape" });
    expect(
      handleMenuKeys(e, { container: null, itemSelector: "button", close, trigger: trg }),
    ).toBe(true);
    expect(close).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(trg);
    trg.remove();
  });

  it("Tab closes without refocusing the trigger", () => {
    const close = vi.fn();
    const e = new KeyboardEvent("keydown", { key: "Tab" });
    expect(
      handleMenuKeys(e, { container: null, itemSelector: "button", close, trigger: null }),
    ).toBe(true);
    expect(close).toHaveBeenCalledOnce();
  });

  it("ArrowDown roves the items and reports consumed", () => {
    const container = row(2);
    const items = [...container.querySelectorAll("button")];
    items[0]!.focus();
    const e = new KeyboardEvent("keydown", { key: "ArrowDown", cancelable: true });
    expect(
      handleMenuKeys(e, {
        container,
        itemSelector: "button",
        close: vi.fn(),
        trigger: null,
      }),
    ).toBe(true);
    expect(e.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(items[1]);
    container.remove();
  });

  it("ArrowUp roves backward and reports consumed", () => {
    const container = row(2);
    const items = [...container.querySelectorAll("button")];
    items[1]!.focus();
    const e = new KeyboardEvent("keydown", { key: "ArrowUp", cancelable: true });
    expect(
      handleMenuKeys(e, {
        container,
        itemSelector: "button",
        close: vi.fn(),
        trigger: null,
      }),
    ).toBe(true);
    expect(e.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(items[0]);
    container.remove();
  });

  it("Tab closes and reports consumed without preventing default", () => {
    const close = vi.fn();
    const e = new KeyboardEvent("keydown", { key: "Tab", cancelable: true });
    expect(
      handleMenuKeys(e, { container: null, itemSelector: "button", close, trigger: null }),
    ).toBe(true);
    expect(close).toHaveBeenCalledOnce();
    expect(e.defaultPrevented).toBe(false);
  });

  it("leaves modified navigation keys to the browser and assistive tech", () => {
    const container = row(2);
    const items = [...container.querySelectorAll("button")];
    items[0]!.focus();
    const e = new KeyboardEvent("keydown", {
      key: "ArrowRight",
      ctrlKey: true,
      cancelable: true,
    });
    expect(
      handleMenuKeys(e, {
        container,
        itemSelector: "button",
        close: vi.fn(),
        trigger: null,
      }),
    ).toBe(false);
    expect(e.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(items[0]);
    container.remove();
  });

  it("other keys are not consumed", () => {
    const close = vi.fn();
    const e = new KeyboardEvent("keydown", { key: "x" });
    expect(
      handleMenuKeys(e, { container: null, itemSelector: "button", close, trigger: null }),
    ).toBe(false);
    expect(close).not.toHaveBeenCalled();
  });

  it("consumes NOTHING for a null container — no preventDefault, no focus move", () => {
    // With nothing to move to, the key is not consumed: `false`, and untouched.
    for (const key of ["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight", "Home", "End"]) {
      const close = vi.fn();
      const e = new KeyboardEvent("keydown", { key, cancelable: true });
      expect(
        handleMenuKeys(e, { container: null, itemSelector: "button", close, trigger: null }),
        key,
      ).toBe(false);
      expect(e.defaultPrevented, key).toBe(false);
      expect(close, key).not.toHaveBeenCalled();
    }
  });

  it("consumes NOTHING for a live container with nothing rovable in it", () => {
    // The same for a container whose rows are missing or all disabled. See
    // docs/details/editor-keyboard.md § "Consuming a key means moving something".
    for (const key of ["ArrowDown", "ArrowUp", "Home", "End"]) {
      // (a) a container with nothing matching the selector at all
      const empty = row(0);
      {
        const e = new KeyboardEvent("keydown", { key, cancelable: true });
        expect(
          handleMenuKeys(e, {
            container: empty,
            itemSelector: "button",
            close: vi.fn(),
            trigger: null,
          }),
          `empty / ${key}`,
        ).toBe(false);
        expect(e.defaultPrevented, `empty / ${key}`).toBe(false);
      }
      empty.remove();

      // (b) rows present, every one of them unlandable
      const disabled = row(0);
      for (const b of Array.from(disabled.querySelectorAll("button"))) {
        b.setAttribute("aria-disabled", "true");
      }
      {
        const e = new KeyboardEvent("keydown", { key, cancelable: true });
        expect(
          handleMenuKeys(e, {
            container: disabled,
            itemSelector: "button",
            close: vi.fn(),
            trigger: null,
          }),
          `disabled / ${key}`,
        ).toBe(false);
        expect(e.defaultPrevented, `disabled / ${key}`).toBe(false);
      }
      disabled.remove();
    }
  });

  it("still consumes the roving keys when there IS something to rove to", () => {
    // The other side of the guard above, so the fix cannot pass by simply
    // never consuming: a populated menu owns Home/End/arrows, and reporting
    // `false` there would let the browser scroll the page out from under an
    // open menu.
    const container = row(3);
    for (const key of ["Home", "End", "ArrowDown", "ArrowUp"]) {
      const e = new KeyboardEvent("keydown", { key, cancelable: true });
      expect(
        handleMenuKeys(e, {
          container,
          itemSelector: "button",
          close: vi.fn(),
          trigger: null,
        }),
        key,
      ).toBe(true);
      expect(e.defaultPrevented, key).toBe(true);
    }
    container.remove();
  });
});

describe("isTypingTarget (shared skip-while-typing guard)", () => {
  function el(html: string): Element {
    const wrap = document.createElement("div");
    wrap.innerHTML = html;
    document.body.appendChild(wrap);
    return wrap.firstElementChild!;
  }
  it("matches inputs, textareas and every contenteditable flavor", () => {
    for (const target of [
      el("<input>"),
      el("<textarea></textarea>"),
      el('<div contenteditable="true"></div>'),
      el('<div contenteditable=""></div>'),
      el('<div contenteditable="plaintext-only"></div>'),
    ]) {
      expect(isTypingTarget(target)).toBe(true);
      target.parentElement!.remove();
    }
  });
  it("rejects plain elements and null", () => {
    const plain = el("<button>hi</button>");
    expect(isTypingTarget(plain)).toBe(false);
    expect(isTypingTarget(null)).toBe(false);
    plain.parentElement!.remove();
  });
});

describe("bubbleFocusLatch", () => {
  /**
   * The handler sits ON the container, so every `focusout` comes from a DESCENDANT and its target
   * cannot answer the question.
   */
  function make(html: string): HTMLElement {
    const tpl = document.createElement("template");
    tpl.innerHTML = html;
    return tpl.content.firstElementChild as HTMLElement;
  }
  function setup() {
    const bubble = make('<div><button id="b1"></button><button id="b2"></button></div>');
    const outside = make("<input>");
    document.body.append(bubble, outside);
    let focused = false;
    const onFocusOut = bubbleFocusLatch(
      () => bubble,
      (v) => (focused = v),
    );
    bubble.addEventListener("focusin", () => (focused = true));
    bubble.addEventListener("focusout", onFocusOut as EventListener);
    const rove = (from: Element, to: Element | null) =>
      from.dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: to }));
    return {
      bubble,
      b1: bubble.querySelector("#b1")!,
      b2: bubble.querySelector("#b2")!,
      outside,
      rove,
      get focused() {
        return focused;
      },
    };
  }

  it("keeps the latch set while roving between the bubble’s own buttons", () => {
    const t = setup();
    t.b1.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    expect(t.focused).toBe(true);
    t.rove(t.b1, t.b2);
    expect(t.focused).toBe(true);
    t.rove(t.b2, t.b1);
    expect(t.focused).toBe(true);
  });

  it("clears once focus genuinely leaves the bubble", () => {
    const t = setup();
    t.b1.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    t.rove(t.b1, t.outside);
    expect(t.focused).toBe(false);
  });

  it("clears on a null relatedTarget — focus lost to <body> or a removed node", () => {
    const t = setup();
    t.b1.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    t.rove(t.b1, null);
    expect(t.focused).toBe(false);
  });
});

/**
 * Where the arrows start from inside a shadow root: `e.target` is the HOST there, so it is the
 * candidate that is one of the items. See docs/details/editor-keyboard.md § "The origin rule".
 */
describe("roving origin across a shadow boundary", () => {
  /** A row of `count` buttons inside a shadow root, focused on `index`. */
  function shadowRow(count: number, index: number) {
    const host = document.createElement("div");
    document.body.append(host);
    const root = host.attachShadow({ mode: "open" });
    const container = document.createElement("div");
    container.setAttribute("part", "row");
    for (let i = 0; i < count; i++) container.append(document.createElement("button"));
    root.append(container);
    const items = [...container.querySelectorAll("button")];
    items[index]!.focus();
    return { host, container, items };
  }

  /** A keydown whose `target` is the shadow HOST — what a boundary binding sees. */
  function retargetedKey(key: string, host: Element): KeyboardEvent {
    const e = new KeyboardEvent("keydown", { key, cancelable: true, bubbles: true });
    Object.defineProperty(e, "target", { value: host });
    return e;
  }

  it("advances from the focused item when the event target is a shadow host", () => {
    const t = shadowRow(3, 1);
    try {
      // `document.activeElement` is the HOST while focus is inside a shadow
      // root — which is exactly the read `composedActiveElement` exists to
      // fix, and the reason the ambient read cannot be used directly.
      expect(document.activeElement, "the ambient read is the host").toBe(t.host);
      expect(composedActiveElement(), "the composed read is the item").toBe(t.items[1]);
      // A binding at the shadow boundary sees the HOST as the event target.
      handleMenuKeys(retargetedKey("ArrowDown", t.host), {
        container: t.container,
        itemSelector: "button",
        close: vi.fn(),
        trigger: null,
      });
      // Must ADVANCE from item 1 to item 2, not restart at the first.
      expect(composedActiveElement(), "advanced past the host retarget").toBe(t.items[2]);
    } finally {
      t.host.remove();
    }
  });

  it("still roves from the target when the composed read is elsewhere", () => {
    // The converse, so the fix cannot be "always prefer composedActiveElement":
    // with focus OUTSIDE the container, the ambient read points at another
    // surface entirely and roving must fall back to the event's own target.
    const container = document.createElement("div");
    for (let i = 0; i < 3; i++) container.append(document.createElement("button"));
    document.body.append(container);
    const elsewhere = document.createElement("button");
    document.body.append(elsewhere);
    elsewhere.focus();
    const items = [...container.querySelectorAll("button")];
    const e = new KeyboardEvent("keydown", { key: "ArrowDown", cancelable: true });
    Object.defineProperty(e, "target", { value: items[0] });
    try {
      handleMenuKeys(e, {
        container,
        itemSelector: "button",
        close: vi.fn(),
        trigger: null,
      });
      expect(items[1]).toBe(document.activeElement);
    } finally {
      container.remove();
      elsewhere.remove();
    }
  });

  it("collects the rovable items ONCE per keypress", () => {
    // The items are collected once for the emptiness guard and once inside
    // the helper that acted on it. Every Home/End/arrow press built the array
    // twice.
    const container = document.createElement("div");
    for (let i = 0; i < 3; i++) container.append(document.createElement("button"));
    document.body.append(container);
    const spy = vi.spyOn(container, "querySelectorAll");
    // Resolved BEFORE the spy arms: the fixture's own lookup must not be
    // counted, or the test would measure itself.
    const first = container.querySelectorAll("button")[0];
    try {
      for (const key of ["ArrowDown", "Home", "End", "ArrowUp"]) {
        spy.mockClear();
        const e = new KeyboardEvent("keydown", { key, cancelable: true });
        Object.defineProperty(e, "target", { value: first });
        handleMenuKeys(e, {
          container,
          itemSelector: "button",
          close: vi.fn(),
          trigger: null,
        });
        expect(spy, `${key} queries the rovable set once`).toHaveBeenCalledTimes(1);
      }
    } finally {
      spy.mockRestore();
      container.remove();
    }
  });
});

/**
 * Both halves of the bubble's focus latch are shared. See docs/details/editor-keyboard.md §
 * "`bubbleFocusLatch`".
 */
describe("the bubble focus latch is shared in both directions", () => {
  it("neither bubble hand-writes the focus-in half", () => {
    const read = (rel: string) =>
      readSource(resolve(process.cwd(), rel))
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/<!--[\s\S]*?-->/g, "");
    const CONTEXT = "src/lib/editor/state/bubble-view.svelte.ts";
    const CONTEXT_VIEW = "src/lib/editor/components/ContextBubble.svelte";
    const TABLE_BUBBLE = "src/lib/editor/state/table-bubble.svelte.ts";
    const TABLE_VIEW = "src/lib/editor/components/TableBubble.svelte";
    const TABLE_SURFACES = [
      "src/lib/editor/components/TableHandles.svelte",
      "src/lib/editor/components/TableCellHandle.svelte",
    ];

    // One call that composes both. The table's surfaces take theirs from the shared controller.
    for (const rel of [CONTEXT, TABLE_BUBBLE]) {
      const code = read(rel);
      expect(code, `${rel} composes the latch once`).toMatch(/bubbleFocusLatchPair\(/);
      expect(code, `${rel} does not compose it by hand`).not.toMatch(
        /bubbleFocusIn\([\s\S]{0,120}bubbleFocusLatch\(/,
      );
    }
    // …and every BINDER wires both halves, never assigning the flag itself.
    for (const rel of [CONTEXT, CONTEXT_VIEW, TABLE_VIEW, ...TABLE_SURFACES, TABLE_BUBBLE]) {
      expect(read(rel), `${rel} does not assign the latch by hand`).not.toMatch(
        /\b(?:bubbleFocused|bubble\.focused)\s*=\s*true/,
      );
    }
    expect(read(CONTEXT_VIEW)).toMatch(/onfocus=\{view\.onFocusIn\}/);
    expect(read(CONTEXT_VIEW)).toMatch(/onfocusout=\{view\.onFocusOut\}/);
    // The table surfaces share one binder, `TableBubble`, and both render it.
    expect(read(TABLE_VIEW)).toMatch(/onfocus=\{bubble\.onFocusIn\}/);
    expect(read(TABLE_VIEW)).toMatch(/onfocusout=\{bubble\.onFocusOut\}/);
    for (const rel of TABLE_SURFACES) {
      expect(read(rel), `${rel} renders the shared bubble`).toMatch(/<TableBubble\s/);
      expect(read(rel), `${rel} does not wire a shell of its own`).not.toMatch(/<BubbleShell\s/);
    }
    // A view composing its own pair would be a second composer.
    for (const rel of [CONTEXT_VIEW, TABLE_VIEW, ...TABLE_SURFACES]) {
      expect(read(rel), `${rel} takes the pair from the controller`).not.toMatch(
        /bubbleFocusLatchPair\(/,
      );
    }
  });

  it("bubbleFocusIn sets the flag and takes nothing else", () => {
    // The unit, so the helper is not just a name that happens to appear in two
    // files: it has to actually call through.
    const set = vi.fn();
    bubbleFocusIn(set)();
    expect(set).toHaveBeenCalledWith(true);
  });
});

/**
 * The typing guard must not swallow Tab in a bubble's form: the form would stay open behind the
 * focus. See docs/details/editor-keyboard.md § "Escape and Tab are NOT the same callback".
 */
describe("handleDismissKeys / handleBubbleKeys ignore the typing guard for DISMISSAL", () => {
  function bubbleWithField(): {
    container: HTMLElement;
    field: HTMLInputElement;
    close: Mock<() => void>;
    focusDocument: Mock<() => void>;
  } {
    const container = document.createElement("div");
    const field = document.createElement("input");
    container.append(field, document.createElement("button"));
    document.body.append(container);
    field.focus();
    return {
      container,
      field,
      close: vi.fn<() => void>(),
      focusDocument: vi.fn<() => void>(),
    };
  }

  it("Tab from a text field inside the bubble dismisses it", () => {
    const { container, field, close } = bubbleWithField();
    // Precondition, stated rather than assumed: the guard under test only bites
    // when the key genuinely came from a typing target.
    expect(isTypingTarget(field)).toBe(true);
    const e = new KeyboardEvent("keydown", { key: "Tab", cancelable: true });
    expect(handleBubbleKeys(e, { container, close, focusDocument: vi.fn<() => void>() })).toBe(
      true,
    );
    expect(close).toHaveBeenCalledOnce();
    // Not preventDefault'd: the browser is already moving focus, and trapping
    // it would break the keyboard flow the contract exists to protect.
    expect(e.defaultPrevented).toBe(false);
    container.remove();
  });

  it("Shift+Tab from a text field inside the bubble dismisses it too", () => {
    const { container, close } = bubbleWithField();
    const e = new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, cancelable: true });
    expect(handleBubbleKeys(e, { container, close, focusDocument: vi.fn<() => void>() })).toBe(
      true,
    );
    expect(close).toHaveBeenCalledOnce();
    container.remove();
  });

  it("Escape from a text field dismisses AND reclaims the caret", () => {
    const { container, close, focusDocument } = bubbleWithField();
    const e = new KeyboardEvent("keydown", { key: "Escape", cancelable: true });
    expect(handleBubbleKeys(e, { container, close, focusDocument })).toBe(true);
    expect(close).toHaveBeenCalledOnce();
    // A bubble has no trigger, so the document reclaim is the only thing that
    // returns the user to where they were.
    expect(focusDocument).toHaveBeenCalledOnce();
    container.remove();
  });

  it("still does NOT rove arrows inside a text field", () => {
    // The guard's actual job, and the reason it exists at all. If this fails the
    // dismissal fix swallowed more than it should.
    const { container, close } = bubbleWithField();
    const e = new KeyboardEvent("keydown", { key: "ArrowDown", cancelable: true });
    expect(handleBubbleKeys(e, { container, close, focusDocument: vi.fn<() => void>() })).toBe(
      false,
    );
    expect(close).not.toHaveBeenCalled();
    expect(e.defaultPrevented).toBe(false);
    container.remove();
  });

  it("handleDismissKeys reports the three non-dismiss keys as not consumed", () => {
    const close = vi.fn();
    for (const key of ["ArrowDown", "Enter", "a", "Shift"]) {
      expect(handleDismissKeys(new KeyboardEvent("keydown", { key }), close)).toBe(false);
    }
    expect(close).not.toHaveBeenCalled();
  });
});

describe("IME composition owns the dismissal keys", () => {
  // During a composition Escape and Tab belong to the input method, and these are raw listeners
  // that ProseMirror does not guard. See docs/details/editor-keyboard.md § "An IME owns Escape and
  // Tab while it is composing".
  function composing(key: string) {
    return new KeyboardEvent("keydown", { key, cancelable: true, isComposing: true });
  }

  it("handleEscape declines and does not preventDefault", () => {
    const close = vi.fn();
    const trigger = document.createElement("button");
    const e = composing("Escape");
    expect(handleEscape(e, close, trigger)).toBe(false);
    expect(close).not.toHaveBeenCalled();
    expect(e.defaultPrevented).toBe(false);
  });

  it("handleDismissKeys declines Escape AND Tab mid-composition", () => {
    const close = vi.fn();
    for (const key of ["Escape", "Tab"]) {
      expect(handleDismissKeys(composing(key), close)).toBe(false);
    }
    expect(close).not.toHaveBeenCalled();
  });

  it("the same keys still dismiss outside a composition", () => {
    // The accept direction, or the guard could be "never dismiss" — audit
    // lesson §3: a gate needs a test that a SAFE value PASSES.
    const close = vi.fn();
    expect(handleDismissKeys(new KeyboardEvent("keydown", { key: "Escape" }), close)).toBe(true);
    expect(handleDismissKeys(new KeyboardEvent("keydown", { key: "Tab" }), close)).toBe(true);
    expect(close).toHaveBeenCalledTimes(2);
  });

  it("handleMenuKeys declines Tab mid-composition", () => {
    const close = vi.fn();
    const opts = { close, container: null, trigger: null };
    expect(handleMenuKeys(composing("Tab"), opts as never)).toBe(false);
    expect(close).not.toHaveBeenCalled();
  });
});

/**
 * A `focusout` bubbles from the element being LEFT, so its `target` is always inside.
 * `relatedTarget`, where the focus went, is the read that answers; `focusStaysWithin` reads it.
 *
 * - The binding is a NAMED handler, or this test could not follow it.
 * - The file that defines it reads `relatedTarget` or asks `focusStaysWithin`, or takes it from the shared pair.
 */
describe("a focusout handler reads relatedTarget, never the event target", () => {
  const sources = [...moduleSources(".ts"), ...moduleSources(".svelte")].map((m) => ({
    ...m,
    // Svelte comments are blanked too: the rule is explained in prose at
    // several sites, and prose that quotes `onfocusout={…}` is not a binding.
    code: blankSourceComments(m.source).replace(/<!--[\s\S]*?-->/g, ""),
  }));

  /** Every `onfocusout={NAME}` and `addEventListener('focusout', NAME` in the module. */
  const registrations = sources.flatMap(({ rel, code: src }) => [
    ...[...src.matchAll(/onfocusout=\{([^}]*)\}/g)].map((m) => ({ rel, expr: m[1]!.trim() })),
    ...[...src.matchAll(/addEventListener\(\s*'focusout'\s*,\s*([^,)]+)/g)].map((m) => ({
      rel,
      expr: m[1]!.trim(),
    })),
  ]);

  it("finds the bindings at all", () => {
    // A fence whose reader silently matches nothing passes forever. The
    // per-file list is derived, so this is the one assertion that the walk is
    // looking at the module rather than at an empty set.
    expect(registrations.length).toBeGreaterThan(0);
  });

  it("binds a named handler, never an inline one", () => {
    for (const { rel, expr } of registrations) {
      expect(expr, `${rel} binds ${expr} inline`).toMatch(
        /^[A-Za-z_$][\w$]*(\.[A-Za-z_$][\w$]*)*$/,
      );
    }
  });

  it("the handler it names reads relatedTarget where it is defined", () => {
    for (const { rel, expr } of registrations) {
      const name = expr.split(".").pop()!;
      const definition = sources.find((m) =>
        new RegExp(`function\\s+${name}\\b|\\b(?:const|let)\\s+${name}\\b`).test(m.code),
      );
      if (!definition) {
        // Not defined here, so it comes from the shared pair: composed in this file, or through the
        // table surfaces' controller, which then has to compose it.
        const binding = sources.find((m) => m.rel === rel);
        const controller = sources.find((m) => m.rel === "state/table-bubble.svelte.ts");
        expect(controller, "the table bubble controller is walked").toBeTruthy();
        const composesItself = (binding?.code ?? "").includes("bubbleFocusLatchPair(");
        const takesFromController =
          /\bcreateTableBubble\(/.test(binding?.code ?? "") &&
          controller!.code.includes("bubbleFocusLatchPair(");
        expect(
          composesItself || takesFromController,
          `${rel} binds ${name}, which has no definition and does not come from bubbleFocusLatchPair`,
        ).toBe(true);
        continue;
      }
      expect(
        definition.code,
        `${definition.rel} defines ${name} without reading relatedTarget`,
      ).toMatch(/\brelatedTarget\b|\bfocusStaysWithin\(/);
    }
  });

  it("feeding containment the event TARGET is the defect, and no site does it", () => {
    // The exact shape the tooltip had: a `document`/container binding testing
    // `contains(e.target)`, which is true for every event that can reach it.
    for (const { rel, code: src } of sources) {
      expect(src, rel).not.toMatch(
        /contains\(\s*(?:composedElementFromEvent|asNode)?\(?\s*e\.target\b/,
      );
    }
  });
});
