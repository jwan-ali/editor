/**
 */
import { describe, expect, it, vi } from "vitest";
import { createTooltipState } from "./tooltip.svelte";

function tipEl(label: string, kbd?: string): HTMLButtonElement {
  const el = document.createElement("button");
  el.dataset.tip = label;
  if (kbd) el.dataset.kbd = kbd;
  document.body.appendChild(el);
  return el;
}

describe("tooltip state", () => {
  it("show/hide cycle", () => {
    const t = createTooltipState();
    const el = tipEl("Hello", "⌘K");
    vi.useFakeTimers();
    t.showTipFor(el);
    expect(t.tip).toBe(null);
    vi.advanceTimersByTime(500);
    expect(t.tip?.label).toBe("Hello");
    expect(t.tip?.kbd).toBe("⌘K");
    t.hideTip();
    expect(t.tip).toBe(null);
    vi.useRealTimers();
    el.remove();
  });

  it("destroy clears pending timer without throwing", () => {
    const t = createTooltipState();
    const el = tipEl("x");
    vi.useFakeTimers();
    t.showTipFor(el);
    t.destroy();
    vi.advanceTimersByTime(1000);
    expect(t.tip).toBe(null);
    vi.useRealTimers();
    el.remove();
  });

  it("pointerover on new tip replaces previous", () => {
    const t = createTooltipState();
    vi.useFakeTimers();
    const a = tipEl("A");
    const b = tipEl("B");
    t.showTipFor(a);
    t.onDocPointerOver({ target: b } as unknown as PointerEvent);
    vi.advanceTimersByTime(500);
    expect(t.tip?.label).toBe("B");
    vi.useRealTimers();
    a.remove();
    b.remove();
  });

  it("Escape hides the visible tip and neither prevents nor stops the key", () => {
    const t = createTooltipState();
    const el = tipEl("Hello");
    t.showTipFor(el, 0);
    expect(t.tip?.label).toBe("Hello");
    // `cancelable` so a `preventDefault` would be observable: the tip is not a
    // modal, so Escape must still reach the panel or menu behind it.
    const escape = new KeyboardEvent("keydown", { key: "Escape", cancelable: true });
    t.onDocKeyDown(escape);
    expect(t.tip).toBe(null);
    expect(escape.defaultPrevented).toBe(false);
    expect(el.getAttribute("aria-describedby")).toBe(null);

    // Any other key leaves the tip alone, or the handler would be an
    // unconditional hide wearing an Escape check.
    t.showTipFor(el, 0);
    t.onDocKeyDown(new KeyboardEvent("keydown", { key: "a" }));
    expect(t.tip?.label).toBe("Hello");

    t.destroy();
    el.remove();
  });

  it("direct target switch unlinks the previous aria-describedby", () => {
    const t = createTooltipState();
    const a = tipEl("A");
    const b = tipEl("B");
    t.showTipFor(a, 0);
    expect(a.getAttribute("aria-describedby")).toBe(t.tipId);
    t.showTipFor(b, 0);
    expect(a.getAttribute("aria-describedby")).toBe(null);
    expect(b.getAttribute("aria-describedby")).toBe(t.tipId);
    t.destroy();
    a.remove();
    b.remove();
  });

  it("preserves host aria-describedby tokens", () => {
    const t = createTooltipState();
    const el = tipEl("Existing");
    el.setAttribute("aria-describedby", "host-help");
    t.showTipFor(el, 0);
    expect(el.getAttribute("aria-describedby")).toBe(`host-help ${t.tipId}`);
    t.hideTip();
    expect(el.getAttribute("aria-describedby")).toBe("host-help");
    el.remove();
  });

  it("does NOT describe an element whose tip IS its accessible name", () => {
    // THE MUTATION THIS GUARDS: deleting the `label === tip` early return in
    // `setDescribedBy` makes `describedBy` become the tip id here.
    //
    // WCAG 2.5.3 requires a description to AT LEAST INCLUDE the visible label; a
    // description identical to the accessible name adds nothing and costs a
    // screen-reader user a second reading of the same words.
    const t = createTooltipState();
    const el = tipEl("Undo");
    el.setAttribute("aria-label", "Undo");
    t.showTipFor(el, 0);
    expect(el.getAttribute("aria-describedby")).toBe(null);
    // The VISUAL tip still fires — the label is still the best thing to show
    // on hover for an icon-only button, and suppressing it would trade an a11y
    // win for a UX loss. Only the DESCRIPTION link is dropped.
    expect(t.tip?.label).toBe("Undo");

    // …and the additive case still links, or the guard would be "never
    // describe anything". This is the `reason` shape: a NAME and a distinct
    // DESCRIPTION, which is what the rule actually asks for.
    const described = tipEl("Open link — unavailable until the URL is valid");
    described.setAttribute("aria-label", "Open link");
    t.showTipFor(described, 0);
    expect(described.getAttribute("aria-describedby")).toBe(t.tipId);

    t.destroy();
    el.remove();
    described.remove();
  });

  it("does NOT describe a control whose name EQUALS the tip, when they are DIFFERENT elements", () => {
    // The case the single-element test above cannot see, and it is the common
    // one: `TipWrap` SPLITS the pair. The tip lives on the `.ed-tbc` wrapper
    // (because `disabled` suppresses pointer events on the button) and the
    // accessible NAME lives on the inner `<button>`.
    //
    // The guard compares each element's OWN `aria-label` with its OWN
    // `data-tip`, and the inner button has no `data-tip` of its own — so the
    // comparison never fires for it.
    const t = createTooltipState();
    const wrapper = document.createElement("span");
    wrapper.dataset.tip = "Bold";
    const button = document.createElement("button");
    button.setAttribute("aria-label", "Bold");
    wrapper.appendChild(button);
    document.body.appendChild(wrapper);

    t.showTipFor(wrapper, 0);

    expect(button.getAttribute("aria-describedby")).toBe(null);
    // The VISUAL tip still fires — the label is the right thing to show on
    // hover for an icon-only button.
    expect(t.tip?.label).toBe("Bold");

    // …and a tip that DIFFERS from the name still describes the button. The
    // guard has to be "restates the name", not "never describes".
    const other = document.createElement("span");
    other.dataset.tip = "Bold (Ctrl+B)";
    const otherButton = document.createElement("button");
    otherButton.setAttribute("aria-label", "Bold");
    other.appendChild(otherButton);
    document.body.appendChild(other);
    t.showTipFor(other, 0);
    expect(otherButton.getAttribute("aria-describedby")).toBe(t.tipId);

    t.destroy();
    wrapper.remove();
    other.remove();
  });

  it("describes a control that carries a `kbd` chip even when the label matches", () => {
    // The tip renders the label AND the shortcut, so a tip whose LABEL
    // matches the name still carries information the name does not — the
    // binding. Describing it is the point, so the guard has to look at the
    // whole tip and not at the label alone.
    const t = createTooltipState();
    const wrapper = document.createElement("span");
    wrapper.dataset.tip = "Bold";
    wrapper.dataset.kbd = "Ctrl+B";
    const button = document.createElement("button");
    button.setAttribute("aria-label", "Bold");
    wrapper.appendChild(button);
    document.body.appendChild(wrapper);

    t.showTipFor(wrapper, 0);
    expect(button.getAttribute("aria-describedby")).toBe(t.tipId);

    t.destroy();
    wrapper.remove();
  });

  it("does not describe an element that is not in the accessibility tree", () => {
    // `role="none"` and `aria-hidden="true"` both exclude an element, and a
    // global `aria-*` on either is at best inert. On a `role="none"` element
    // it is actively harmful: the presentational-role conflict resolution
    // makes the browser expose the element with its implicit role — the
    // `generic` box `TipWrap` uses the role to remove.
    const t = createTooltipState();
    const wrapper = document.createElement("span");
    wrapper.dataset.tip = "Bold (Ctrl+B)";
    wrapper.setAttribute("role", "none");
    const button = document.createElement("button");
    button.setAttribute("aria-label", "Bold");
    wrapper.appendChild(button);
    document.body.appendChild(wrapper);

    t.showTipFor(wrapper, 0);
    // The wrapper is not in the tree, so it carries no description…
    expect(wrapper.getAttribute("aria-describedby")).toBe(null);
    // …and the CONTROL inside it still does, which is where the
    // announcement is wanted.
    expect(button.getAttribute("aria-describedby")).toBe(t.tipId);

    // The `aria-hidden` arm is an ANCESTOR test, because `aria-hidden`
    // removes the whole SUBTREE — which is what `TipWrap`'s disabled state
    // does to the button it wraps. The tip is on the button itself so the
    // tip path is reached at all.
    const hidden = document.createElement("span");
    hidden.setAttribute("aria-hidden", "true");
    const hiddenButton = document.createElement("button");
    hiddenButton.dataset.tip = "Bold (Ctrl+B)";
    hiddenButton.setAttribute("aria-label", "Bold");
    hidden.appendChild(hiddenButton);
    document.body.appendChild(hidden);
    t.showTipFor(hiddenButton, 0);
    expect(hiddenButton.getAttribute("aria-describedby")).toBe(null);

    t.destroy();
    wrapper.remove();
    hidden.remove();
  });
  it("touch pointerover never schedules a tip; touch-tap focus stays silent", () => {
    const t = createTooltipState();
    vi.useFakeTimers();
    const el = tipEl("Touch");
    t.onDocPointerOver({ target: el, pointerType: "touch" } as unknown as PointerEvent);
    vi.advanceTimersByTime(1000);
    expect(t.tip).toBe(null);
    t.onDocPointerDown({ pointerType: "touch" } as unknown as PointerEvent);
    t.onDocFocusIn({ target: el } as unknown as FocusEvent);
    vi.advanceTimersByTime(1000);
    expect(t.tip).toBe(null);
    vi.useRealTimers();
    el.remove();
  });

  it("pointerover on a non-tip target hides the open tip", () => {
    const t = createTooltipState();
    vi.useFakeTimers();
    const el = tipEl("A");
    const plain = document.createElement("div");
    document.body.appendChild(plain);
    t.showTipFor(el);
    vi.advanceTimersByTime(500);
    expect(t.tip?.label).toBe("A");
    t.onDocPointerOver({ target: plain } as unknown as PointerEvent);
    expect(t.tip).toBe(null);
    vi.useRealTimers();
    el.remove();
    plain.remove();
  });

  it("focusin shows the tip (keyboard users), focusout hides it", async () => {
    const t = createTooltipState();
    vi.useFakeTimers();
    const el = tipEl("Focus tip");
    t.onDocFocusIn({ target: el } as unknown as FocusEvent);
    vi.advanceTimersByTime(500);
    expect(t.tip?.label).toBe("Focus tip");
    t.onDocFocusOut({ target: el } as unknown as FocusEvent);
    // Never inside the event itself: Chrome fires it while Svelte is removing
    // the focused control, where a state write throws.
    expect(t.tip?.label).toBe("Focus tip");
    await Promise.resolve();
    expect(t.tip).toBe(null);
    vi.useRealTimers();
    el.remove();
  });

  it("focusout INSIDE the tip target keeps it up (the target cannot answer this)", async () => {
    // The handler is on `document`, so a focusout that reaches it always
    // bubbles from a descendant of the thing losing focus — a test on
    // `e.target` hides the tip for every event that can arrive. Only
    // `relatedTarget` distinguishes roving within the control from leaving it.
    const t = createTooltipState();
    vi.useFakeTimers();
    const wrapper = document.createElement("span");
    wrapper.dataset.tip = "Wrapper tip";
    const first = document.createElement("button");
    const second = document.createElement("button");
    wrapper.append(first, second);
    document.body.appendChild(wrapper);
    t.onDocFocusIn({ target: first } as unknown as FocusEvent);
    vi.advanceTimersByTime(500);
    expect(t.tip?.label).toBe("Wrapper tip");
    t.onDocFocusOut({ target: first, relatedTarget: second } as unknown as FocusEvent);
    await Promise.resolve();
    expect(t.tip?.label).toBe("Wrapper tip");
    // …and a real departure still clears it.
    t.onDocFocusOut({ target: second, relatedTarget: document.body } as unknown as FocusEvent);
    await Promise.resolve();
    expect(t.tip).toBe(null);
    vi.useRealTimers();
    wrapper.remove();
  });

  it("a focusout with no readable target or relatedTarget does not throw", async () => {
    // `composedElementFromEvent` can answer null, and `contains(null)` is a
    // TypeError thrown out of a document-level handler. The read is guarded.
    const t = createTooltipState();
    vi.useFakeTimers();
    const el = tipEl("Guarded");
    t.onDocFocusIn({ target: el } as unknown as FocusEvent);
    vi.advanceTimersByTime(500);
    expect(t.tip?.label).toBe("Guarded");
    expect(() =>
      t.onDocFocusOut({ target: null, relatedTarget: null } as unknown as FocusEvent),
    ).not.toThrow();
    await Promise.resolve();
    expect(t.tip).toBe(null);
    vi.useRealTimers();
    el.remove();
  });

  it("tip is not shown for a target removed before the timer fires", () => {
    const t = createTooltipState();
    vi.useFakeTimers();
    const el = tipEl("Gone");
    t.showTipFor(el);
    el.remove();
    vi.advanceTimersByTime(500);
    expect(t.tip).toBe(null);
    vi.useRealTimers();
  });

  it("skips elements with an empty tip instead of showing an empty bubble", () => {
    const t = createTooltipState();
    vi.useFakeTimers();
    const el = tipEl("");
    t.showTipFor(el);
    vi.advanceTimersByTime(1000);
    expect(t.tip).toBe(null);
    vi.useRealTimers();
    el.remove();
  });

  it("pointerover on an empty-tip element hides the open tip", () => {
    const t = createTooltipState();
    vi.useFakeTimers();
    const el = tipEl("A");
    const empty = tipEl("");
    t.showTipFor(el);
    vi.advanceTimersByTime(500);
    expect(t.tip?.label).toBe("A");
    t.onDocPointerOver({ target: empty } as unknown as PointerEvent);
    vi.advanceTimersByTime(1000);
    expect(t.tip).toBe(null);
    vi.useRealTimers();
    el.remove();
    empty.remove();
  });

  it("reclampTip corrects the center from the measured width, no-ops otherwise", () => {
    const t = createTooltipState();
    const el = tipEl("Hello", "⌘K");
    vi.spyOn(el, "getBoundingClientRect").mockReturnValue({
      left: 10,
      width: 40,
      top: 200,
      bottom: 220,
      right: 50,
      height: 20,
      x: 10,
      y: 200,
      toJSON: () => ({}),
    } as DOMRect);
    t.showTipFor(el, 0);
    const before = t.tip!.x;
    // A wider-than-estimated pill shifts the clamped center.
    t.reclampTip(300);
    expect(t.tip!.x).not.toBe(before);
    const settled = t.tip!.x;
    t.reclampTip(300);
    expect(t.tip!.x).toBe(settled);
    // Garbage measurements never move the tip.
    t.reclampTip(NaN);
    t.reclampTip(0);
    expect(t.tip!.x).toBe(settled);
    el.remove();
  });

  it("a tip target with no readable attributes does not throw out of the handler", () => {
    // THE MUTATION THIS GUARDS: dropping the guarded `dataset` read in
    // `placeTip` — or in `showTipFor`'s empty-label gate, which is the line
    // ABOVE it on the same handler path — makes this fail with a `TypeError`.
    //
    // `tipTargetFrom` CASTS its `closest('[data-tip]')` result to `HTMLElement`,
    // and a match need not be one: a `math` element carries `data-tip` and has
    // no `dataset` at all, and neither does any `Element` reached from another
    // realm. So an unguarded read is a throw out of a `pointerover`/`focusin`
    // handler — no status row, no log.
    //
    // jsdom gives every `Element` a real `dataset`, so the shape is simulated
    // with a throwing accessor: what the guard reads is "the attribute pair is
    // unavailable", not which element produced it.
    //
    // `setAttribute` rather than `el.dataset.tip = …` to arm the selector match
    // — the attribute does not go through `dataset`, which is the whole point.
    const t = createTooltipState();
    const el = document.createElement("div");
    el.setAttribute("data-tip", "Unreadable");
    document.body.append(el);
    Object.defineProperty(el, "dataset", {
      configurable: true,
      get() {
        throw new TypeError("dataset is not available on this element");
      },
    });
    vi.useFakeTimers();
    try {
      expect(() =>
        t.onDocPointerOver({ target: el, pointerType: "mouse" } as unknown as PointerEvent),
      ).not.toThrow();
      expect(() => t.onDocFocusIn({ target: el } as unknown as FocusEvent)).not.toThrow();
      vi.advanceTimersByTime(1000);
      expect(t.tip, "and no tip is placed for a target with no readable label").toBe(null);
      expect(el.getAttribute("aria-describedby"), "nor is the describedby link attached").toBe(
        null,
      );
    } finally {
      vi.useRealTimers();
      el.remove();
      t.destroy();
    }

    // The non-vacuity half: a readable `[data-tip]` target on the very same
    // handler DOES place a tip, so the guard above cannot be satisfied by
    // refusing every element with a `data-tip`.
    const ok = createTooltipState();
    const tipTarget = tipEl("Readable");
    vi.useFakeTimers();
    try {
      ok.onDocPointerOver({ target: tipTarget, pointerType: "mouse" } as unknown as PointerEvent);
      vi.advanceTimersByTime(1000);
      expect(ok.tip?.label).toBe("Readable");
    } finally {
      vi.useRealTimers();
      tipTarget.remove();
      ok.destroy();
    }
  });

  it("refuses to show a tip after destroy", () => {
    // `createTooltipState` is an `internals` rewire seam, where teardown
    // order is the host's problem. Without the latch a late `showTipFor`
    // would re-arm the timer and re-attach `aria-describedby` to a dead
    // component.
    vi.useFakeTimers();
    try {
      const t = createTooltipState();
      const el = tipEl("Hello");
      t.destroy();
      t.showTipFor(el);
      vi.advanceTimersByTime(1000);
      expect(t.tip).toBe(null);
      expect(el.getAttribute("aria-describedby")).toBe(null);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("the pointer on the tip", () => {
  it("keeps it up, and leaving it for anywhere without a tip hides it", () => {
    const t = createTooltipState();
    const el = tipEl("Hello");
    const tip = document.createElement("div");
    tip.id = t.tipId;
    document.body.appendChild(tip);
    t.showTipFor(el, 0);

    t.onDocPointerOver({ target: tip } as unknown as PointerEvent);
    expect(t.tip?.label).toBe("Hello");

    t.onDocPointerOver({ target: document.body } as unknown as PointerEvent);
    expect(t.tip).toBe(null);

    t.destroy();
    el.remove();
    tip.remove();
  });
});
