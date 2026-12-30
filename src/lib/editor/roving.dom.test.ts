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
  // `isTypingTarget` is documented as the single home for "did this press land
  // in an editable?", and its two selector lists are exported so a caller that
  // CANNOT use the predicate (the mount path, which exempts the editor's own
  // document) can at least share the FLAVORS. That only works while nobody
  // hand-writes a list. A fence rather than a convention, because the drift is
  // invisible: the bare attribute is a SUPERSET of the flavor list, so it
  // throws nothing, fails no type check, and quietly matches
  // `[contenteditable="false"]` too.
  //
  // THREE things the pattern below had to get right, and all three make it
  // blind to the drift it exists for:
  //  - The quote class must include the BACKTICK. Svelte templates hold their
  //    interpolated selectors in a template literal, so `['"]` alone captures
  //    none of them.
  //  - The selector body may not be `[^'"`]*`: any selector containing a
  //    QUOTED attribute value is then uncapturable — and
  //    `[contenteditable="false"]` is precisely the form to catch.
  //  - The call is not on one line. Prettier wraps at 100 columns, and a
  //    wrapped `closest(` puts the selector on the next line with no call on
  //    it — so the fence has to read a joined statement, not a line.
  const SELECTOR_CALL =
    /\b(?:closest|querySelector|querySelectorAll|matches)\s*(?:<[^>]*>)?\??\.??\s*\(\s*(['"`])((?:(?!\1)[^])*)\1/g;
  const INTERPOLATED_PART = /^\$\{(?:CONTENTEDITABLE|TEXT_FIELD)_SELECTOR\}$/;
  const INTERPOLATES = new RegExp(INTERPOLATED_PART.source.slice(1, -1));
  /** The editable family, by element or attribute name. */
  const FAMILY = /\b(?:contenteditable|input|textarea|select)\b/;
  /** What a selector built FROM the exported lists may still add. ONLY `a` —
   * the bubble's pointerdown keeps native behavior for a press on a link.
   *
   * It is NOT `['a', ...TEXT_FIELD_SELECTOR.split(','), ...CONTENTEDITABLE_SELECTOR.split(',')]`
   * — "plus any token the lists themselves already contain" — because that
   * allowance makes this fence blind to a real violation:
   * `ContextBubble`'s `a, input, textarea, ${CONTENTEDITABLE_SELECTOR}`
   * interpolates the contenteditable list, so it took the interpolating
   * branch, and its hand-written `input, textarea` were then "allowed extra"
   * because the lists happen to contain those same tokens. The drift the
   * fence was written for — a hand-written list that stops tracking the
   * exported one — passes by construction. If a list GAINS a flavor, a site
   * that spells the set inline is exactly the thing that must fail, so
   * the editable tokens cannot be in the allowance at all. */
  const ALLOWED_EXTRA = new Set(["a"]);

  /**
   * Selectors that name an editable element for a STRUCTURAL reason — to find
   * that element, not to ask "is this a typing target?".
   *
   * An exact-string allowance rather than a token class, on the lesson the
   * `ALLOWED_EXTRA` history records: an allowance derived from a set that
   * OVERLAPS the violation is blind to it. A whole-selector entry cannot
   * blanket-allow a hand-written list, because the entry stops matching the
   * moment the list is edited — which is the drift this fence exists to catch.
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
   * Strip comments and template-literal prose, then hand the fence one
   * STATEMENT at a time rather than one line.
   *
   * Lines were the wrong unit: prettier wraps a selector onto the line after
   * `closest(`, so the call and its argument were in different lines and
   * neither matched. Comments are excluded by content (a `//` line, a `*` line,
   * an HTML comment) because several files legitimately NAME these attributes
   * in prose.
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
  // `arrowAxis` is the shared answer to "which way does this key rove, for the
  // axis THIS surface declares?", and it exists because the axis a surface
  // CONSUMES and the axis it DECLARES had drifted apart in both directions:
  //
  //  - `Toolbar.svelte` declared `aria-orientation="horizontal"`, consumed all
  //    four arrows, and stepped ±1 in DOM order — so Up/Down moved horizontally
  //    and, being `preventDefault`ed, took page scrolling away from a keyboard
  //    user with focus in the bar.
  //  - `Swatches.svelte` is a `menu` on a `flex-wrap` ROW (so horizontal
  //    by layout) but inherited the `'vertical'` default, so Left/Right were
  //    neither consumed nor acted on.
  //
  // The fence is the SURFACE side, because that is where the declaration and
  // the consumption can be compared: `aria-orientation` is in the markup and
  // the `arrows` argument is in the source, and neither can see the other from
  // inside its own file. See docs/details/editor-keyboard.md.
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

  // `isRovingNavKey` is documented as the single answer to "is this a
  // navigation key we own?", but only the MODIFIER half was shared: two of its
  // three consumers pre-guarded with the key test and then called the
  // predicate, and the slash palette enumerated four keys by hand. A new
  // navigation key reached the toolbar (no pre-guard) and was silently dropped
  // by the others.
  //
  // The fence is the PREFIX FORM, not "no `Home`/`End` anywhere": a consumer
  // legitimately has to tell Home from End once it passes the guard (pick
  // first vs last), so a per-key `===` after the gate is dispatch, not a
  // second spelling of the set. `startsWith('Arrow')` has no such use — it
  // exists only to say "any arrow", which is set membership, so it is the one
  // spelling that must not be re-derived.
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
    // The other half of the same single-answer claim: only the MODIFIER half
    // of `isRovingNavKey` was shared, so a local modifier test on a
    // NAVIGATION key is the drift this fence exists for. Unlike the arrow
    // prefix above it has no legitimate re-spelling — a caller that wants the
    // key set with different modifier handling calls `isNavKey` directly.
    //
    // **The offence is the PAIR, and the fence requires both halves.** A bare
    // `ctrlKey || metaKey` scan is not this rule: `mount-editor.ts`'s modifier
    // COMBO branches (Ctrl+F, Ctrl+K, the portal bridge) and the palette's own
    // `modified` binding for Tab/Enter read the same way and answer a
    // genuinely different question — "is this a modified shortcut?", not "is
    // this a modified navigation key?". Deriving the allowance from a set that
    // OVERLAPS the violation is how the editable-selector fence once went
    // blind, so both halves are required here and the non-vacuity assertion
    // below proves the extractor still sees both.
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
    // The sibling probes in this file resolve the same question in the
    // opposite direction, and for `isInert` the fail-open answer is the
    // dangerous one: it makes the filter do exactly what it exists to
    // prevent. `focus()` on an inert element is a silent no-op, so returning
    // `false` from the catch admits the item, the arrow "moves" focus, and
    // focus stays exactly where it was — stuck focus, the symptom this filter
    // was written for. `isTipProxy` returns `false` with the safe meaning
    // (it is "may I rove onto this proxy?", so no means skip); `isInert` is
    // "is this unfocusable?", so no must mean skip too.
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
  // The bubble's rove selector is used by THREE call sites (the bubble
  // keydown, the state module's focus-on-open, and the table-handle bubble).
  // Re-typing it verbatim in the state module means adding a class
  // to the bubble makes arrows find it while initial focus does not.
  // Pin that it is a valid selector and that it covers every rovable bubble
  // class the components render.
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
    // Escape and Tab still close (above, in the tests that use a null
    // container for them), but a roving key has nothing to rove: both
    // `focusEdge` and `roveFocus` early-return on a null container, so the
    // arrow/Home/End branches that `preventDefault()` and report `true`
    // having moved no focus at all are the defect. That swallows a keystroke
    // the browser still needed — the panel slot can name a menu whose
    // `openPanelEl` is not bound (or has just been released by a displaced
    // panel's unmount) while its keydown is still being dispatched. Reporting
    // the truth (`false`, untouched) lets the caller fall through.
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
    // The guard is about whether there is anything to ROVE TO, not about
    // whether a container object exists. A null container was the obvious
    // case and got a guard; a live container whose rows all filter out is
    // the same defect one render away, and it was still consuming.
    //
    // Two shapes, both real: a mounted panel whose rows have not rendered
    // yet, and — the one that bites — a menu whose rows are all MOMENTARILY
    // disabled (a find-family panel mid-upload, the `Whole word` state that
    // disables its neighbours, a host whose `menus` config resolves to no
    // actions). `preventDefault()` plus a `true` there swallowed the
    // keystroke from the page AND the editor: focus did not move, and the
    // browser's own document jump on Home/End never ran either. A dead key
    // is strictly worse than an unhandled one, which still lets the host or
    // the browser act on it. See docs/details/editor-keyboard.md § "Consuming
    // a key means moving something".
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
  /** The two states the latch must be able to reach. The handler is bound ON
   * the container (as both bubbles do), so every `focusout` that reaches it
   * bubbles from a DESCENDANT — which is why the event's own target cannot
   * answer the question, and why a test written against `e.target` passes
   * while the clear branch is unreachable. */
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
 * The roving ORIGIN, across a shadow boundary.
 *
 * `handleMenuKeys` (and `Toolbar.toolbarKeys`, byte-identical) resolved where to
 * rove from with `(e.target as Element | null) ?? composedActiveElement()`, and
 * the comment above it said the composed read "is the fallback for a host that
 * binds at a shadow boundary". That is backwards for exactly the case it names:
 * at a shadow boundary `e.target` is RETARGETED to the shadow host, which is
 * non-null — so `??` never reaches the composed read, the host is not one of
 * `items`, `idx` is -1, and every arrow press lands on the FIRST (or last)
 * rovable item instead of advancing.
 *
 * The fix is not to swap the operator: both candidates are wrong in general
 * (`e.target` is wrong at a boundary, the composed read is wrong when focus is
 * elsewhere entirely). The answer is to pick the candidate that is actually one
 * of the items. See docs/details/editor-keyboard.md § "The origin rule".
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
 * The bubble focus latch has TWO halves, and both are shared.
 *
 * `bubbleFocusLatch` — the focus-OUT half, which carries the real logic — was
 * already shared by both bubbles. The focus-IN half was hand-written at each
 * site (`onfocus={() => (bubble.focused = true)}`,
 * `onfocus={() => (bubbleFocused = true)}`), so a latch with one half shared and
 * one half duplicated is the module's recurring shape: the copy is the half that
 * cannot fail on its own, so a rename reaches one surface and not the other.
 * See docs/details/editor-keyboard.md § "`bubbleFocusLatch`".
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

    // Two COMPOSERS, one call each, not two halves composed by hand. The
    // composition was the duplicated part — `getContainer` was spelled two ways
    // and nothing stopped a third surface writing the inline form this
    // replaced. The table surfaces take the pair from the shared controller, so
    // the controller is their one composer.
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
 * Dismissal is not a typing-target question.
 *
 * `handleBubbleKeys` and the panel slot both open with `isTypingTarget`, because
 * arrows must not be hijacked inside a text field. That guard sat ABOVE the
 * Escape/Tab handling too, so it swallowed both keys — which is fine for Escape
 * (the bubble's own forms handle it) and wrong for Tab, whose entire contract is
 * "dismiss and let the browser move focus on". The concrete failure: open the
 * link form on a bubble, Tab out of the URL field, and focus lands somewhere
 * unknown on the page with the `role="dialog"` still mounted — the blur-close is
 * exempted while the form is open, so nothing closed it and nothing reclaimed the
 * caret. See docs/details/editor-keyboard.md § "Escape and Tab are NOT the same
 * callback".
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
  // Escape cancels the candidate window in most input methods and Tab cycles
  // candidates in several, so during a composition neither key means "close
  // this". Every surface in the module closes on one or both, and every
  // control `escapeToClose` is bound to is a real `<input>`.
  //
  // ProseMirror is no net here — its `editHandlers.keydown` opens with
  // `inOrNearComposition(view)`, which is why the slash palette was always
  // safe — so these are raw DOM listeners with the module's own guard. See
  // docs/details/editor-keyboard.md § "An IME owns Escape and Tab while it is
  // composing".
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
 * Every `focusout` handler in the module is one of the SHARED handlers, and a
 * shared handler reads `relatedTarget`.
 *
 * The rule itself is documented three times over (`bubbleFocusLatch`,
 * `ImageStatusRow.onStatusFocusOut`, `tooltip.onDocFocusOut`): a `focusout`
 * fires on the node being LEFT and bubbles, so on any ancestor-bound handler the
 * event's own `target` is inside the container for EVERY event that can arrive —
 * a test on it is true by construction. `relatedTarget` is where focus moved TO,
 * and it is the only read that can tell "roving between two of my controls" from
 * "focus left".
 *
 * It had been re-derived by hand at each site, and the tooltip's copy got it
 * WRONG in exactly the way the prose warns about (`contains(target)` on a
 * `document` binding) while the comment above it claimed the opposite. Three
 * behavioural tests now exist, but a behavioural test only covers the sites
 * written today: the next focus-within surface is a surface free to re-spell the
 * read. So the shape is fenced rather than each instance.
 *
 * Two halves, because either alone is hollow:
 *   - the binding must be a NAMED handler. An inline arrow is where the read is
 *     re-derived, and a name is what makes the second half checkable.
 *   - that handler's own file must mention `relatedTarget` — the handler may be
 *     a method (`tooltip.onDocFocusOut`) or come from the shared pair
 *     (`bubbleFocusLatchPair`), so the test resolves the name to its definition
 *     and falls back to the factory it is required to come from.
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
        // No definition of its own: it must come from the shared pair, which
        // is the one place the read is written for every bubble. Two routes
        // reach it — composing the pair in the file, or taking it from the
        // table surfaces' shared controller, which composes it. The second
        // route is a PAIR of facts (this file creates the controller AND the
        // controller composes the pair), because either alone is satisfied by
        // a surface that merely mentions the controller.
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
      ).toContain("relatedTarget");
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
