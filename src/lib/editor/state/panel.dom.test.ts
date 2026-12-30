/**
 */
import { describe, expect, it, vi } from "vitest";
import { flushSync } from "svelte";
import { createPanelState, isCtxPaletteMenu, isPaletteMenu, PALETTE_IDS } from "./panel.svelte";
import { moduleSources } from "../testing/fence-blank";
import type { MenuId } from "./panel.svelte";

// The complement of `PALETTE_IDS`, written out so the partition it forms with
// `PALETTE_IDS` is type-checked rather than assumed.
const NON_PALETTE_MENU_IDS = [
  "blockType",
  "align",
  "link",
  "find",
  "table",
] as const satisfies readonly MenuId[];

function makePanel(opts?: { readonly?: boolean; headerHeight?: number }) {
  return createPanelState({
    getReadonly: () => opts?.readonly ?? false,
    headerHeight: opts?.headerHeight,
  });
}

describe("panel state", () => {
  it("toggle / close cycle", () => {
    const p = makePanel();
    const el = document.createElement("button");
    p.toggleMenu("color", el);
    expect(p.openMenu).toBe("color");
    expect(p.openTriggerEl).toBe(el);
    p.toggleMenu("color", el);
    expect(p.openMenu).toBe(null);
  });

  it("opening one closes the other", () => {
    const p = makePanel();
    const a = document.createElement("button");
    const b = document.createElement("button");
    p.toggleMenu("color", a);
    p.toggleMenu("highlight", b);
    expect(p.openMenu).toBe("highlight");
    expect(p.openTriggerEl).toBe(b);
  });

  it("closeMenu clears trigger and panel", () => {
    const p = makePanel();
    const el = document.createElement("button");
    p.toggleMenu("color", el);
    // Same write the attachment performs when a panel renders.
    p.panelAttachment(document.createElement("div") as unknown as HTMLDivElement);
    p.closeMenu();
    expect(p.openMenu).toBe(null);
    expect(p.openTriggerEl).toBe(null);
    expect(p.openPanelEl).toBe(null);
  });

  it("triggerAttachment remembers the find trigger for keyboard open (others are never read)", () => {
    const p = makePanel();
    const el = document.createElement("button");
    document.body.appendChild(el);
    try {
      p.triggerAttachment("find")(el);
      expect(p.getTrigger("find")).toBe(el);
    } finally {
      el.remove();
    }
  });

  it("remembers non-find triggers for keyboard shortcuts", () => {
    const p = makePanel();
    const el = document.createElement("button");
    document.body.append(el);
    p.triggerAttachment("link")(el);
    expect(p.getTrigger("link")).toBe(el);
    el.remove();
  });

  it("getTrigger drops a detached anchor instead of positioning off a dead rect", () => {
    const p = makePanel();
    const el = document.createElement("button");
    document.body.appendChild(el);
    p.triggerAttachment("find")(el);
    expect(p.getTrigger("find")).toBe(el);
    el.remove();
    expect(p.getTrigger("find")).toBe(null);
  });

  it("panelKeys: Escape closes and refocuses trigger", () => {
    const p = makePanel();
    const trg = document.createElement("button");
    const focus = vi.spyOn(trg, "focus");
    p.toggleMenu("color", trg);
    p.panelKeys(new KeyboardEvent("keydown", { key: "Escape" }) as unknown as KeyboardEvent);
    expect(p.openMenu).toBe(null);
    expect(focus).toHaveBeenCalled();
  });

  // The menu sits elsewhere in the DOM, so a Tab left on its row moves on from there.
  it("panelKeys: Tab on a menu returns to the trigger and leaves the key to the browser", () => {
    const p = makePanel();
    const trg = document.createElement("button");
    const focus = vi.spyOn(trg, "focus");
    p.toggleMenu("color", trg);
    const e = new KeyboardEvent("keydown", { key: "Tab", cancelable: true });
    p.panelKeys(e as unknown as KeyboardEvent);
    expect(p.openMenu).toBe(null);
    expect(focus).toHaveBeenCalled();
    expect(e.defaultPrevented).toBe(false);
  });

  it("panelKeys: Escape preventDefaults so the mount handler skips its double-close", () => {
    const p = makePanel();
    p.toggleMenu("color", document.createElement("button"));
    const e = new KeyboardEvent("keydown", {
      key: "Escape",
      cancelable: true,
    }) as unknown as KeyboardEvent;
    p.panelKeys(e);
    expect(e.defaultPrevented).toBe(true);
  });

  it("panelKeys: Escape on find/link skips the trigger refocus (their close hooks own focus)", () => {
    for (const id of ["find", "link"] as const) {
      const p = makePanel();
      const trg = document.createElement("button");
      const focus = vi.spyOn(trg, "focus");
      p.toggleMenu(id, trg);
      p.panelKeys(new KeyboardEvent("keydown", { key: "Escape" }) as unknown as KeyboardEvent);
      expect(p.openMenu).toBe(null);
      expect(focus).not.toHaveBeenCalled();
    }
  });

  it("panelKeys: roves among the LINK panel’s own controls", () => {
    // The `link` and `find` panels carry no `.ed-item` / `.ed-sw` / `.ed-clear`
    // at all — their controls are `.ed-btn` / `.ed-in` / `.ed-ftgl`. A roving
    // selector that listed only the first two families matched zero items while
    // `handleMenuKeys` still preventDefault'ed and reported the key handled, so
    // every arrow key in two of the six panels was a dead key.
    const p = makePanel();
    const trg = document.createElement("button");
    p.toggleMenu("link", trg);
    const panel = document.createElement("div");
    const apply = document.createElement("button");
    apply.className = "ed-btn ed-btn--sm";
    const clear = document.createElement("button");
    clear.className = "ed-btn ed-btn--icon";
    panel.append(apply, clear);
    document.body.append(panel);
    // `panelAttachment` is the only writer of `openPanelEl`, so bind through what
    // a mounted panel runs.
    p.panelAttachment(panel as unknown as HTMLDivElement);

    // The keydown originates on the focused control and bubbles, which is
    // how a mounted panel's wrapper handler sees it.
    const press = (key: string, from: HTMLElement) => {
      const e = new KeyboardEvent("keydown", { key, cancelable: true, bubbles: true });
      from.dispatchEvent(e);
      p.panelKeys(e);
      return e;
    };

    apply.focus();
    expect(press("ArrowDown", apply).defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(clear);
    // Home jumps to the first rovable control from anywhere in the panel.
    press("Home", clear);
    expect(document.activeElement).toBe(apply);
    panel.remove();
  });

  it("panelKeys: still ignores INPUT targets for arrows, but Escape still closes", () => {
    const p = makePanel();
    const trg = document.createElement("button");
    p.toggleMenu("color", trg);
    const input = document.createElement("input");
    const e = new KeyboardEvent("keydown", { key: "Escape" }) as unknown as KeyboardEvent;
    Object.defineProperty(e, "target", { value: input });
    p.panelKeys(e);
    // Escape is the fallback close for every panel input (the find bar's
    // own inputs stopPropagation first, so this path covers the rest).
    expect(p.openMenu).toBe(null);
  });

  it("panelKeys: Tab from an INPUT inside the panel DISMISSES it", () => {
    // Tab from an INPUT inside the panel DISMISSES it: `isTypingTarget` must
    // not sit above the dismissal handling, or tabbing out of the panel-slot
    // LINK form (URL / display text) leaves focus somewhere unknown with the
    // panel still open.
    const p = makePanel();
    const trg = document.createElement("button");
    p.toggleMenu("color", trg);
    const input = document.createElement("input");
    const e = new KeyboardEvent("keydown", {
      key: "Tab",
      cancelable: true,
    }) as unknown as KeyboardEvent;
    Object.defineProperty(e, "target", { value: input });
    p.panelKeys(e);
    expect(p.openMenu).toBe(null);
    // NOT preventDefault'd and NOT refocusing the trigger: the browser is
    // already moving focus forward, and pulling it back to the toolbar button
    // would undo the Tab the user just pressed.
    expect(e.defaultPrevented).toBe(false);
    expect(document.activeElement).not.toBe(trg);
  });

  it("panelKeys: Tab inside a DIALOG panel stays open so its controls stay reachable", () => {
    // `find` and `link` declare `tab: 'native'`. Dismissing on Tab made every
    // control after the first field pointer-only — the find bar's option
    // toggles, steppers and replace row, the link form's second field.
    for (const id of ["find", "link"] as const) {
      const p = makePanel();
      p.toggleMenu(id, document.createElement("button"));
      const input = document.createElement("input");
      const e = new KeyboardEvent("keydown", {
        key: "Tab",
        cancelable: true,
      }) as unknown as KeyboardEvent;
      Object.defineProperty(e, "target", { value: input });
      p.panelKeys(e);
      expect(p.openMenu, id).toBe(id);
      expect(e.defaultPrevented, id).toBe(false);
    }
  });

  it("panelKeys: Tab during an IME composition does not dismiss a menu", () => {
    // The shared policy exempts composition (Tab cycles IME candidates); the
    // panel's own arm used to re-spell the policy without that guard.
    const p = makePanel();
    p.toggleMenu("color", document.createElement("button"));
    const e = new KeyboardEvent("keydown", {
      key: "Tab",
      isComposing: true,
      cancelable: true,
    }) as unknown as KeyboardEvent;
    p.panelKeys(e);
    expect(p.openMenu).toBe("color");
  });

  it("panelKeys: Tab closes only the panel that HELD the slot", () => {
    // A keydown can arrive a frame after the slot changed hands (Svelte unmounts
    // the displaced panel asynchronously), so the close is scoped to the owner
    // captured at press time rather than whatever owns the slot by then.
    const p = makePanel();
    p.toggleMenu("color", document.createElement("button"));
    expect(p.openMenu).toBe("color");
    p.panelKeys(new KeyboardEvent("keydown", { key: "Tab" }) as unknown as KeyboardEvent);
    expect(p.openMenu).toBe(null);
  });

  it("panelKeys: still ignores INPUT targets for ARROWS after the Tab fix", () => {
    // The guard's actual job. If this regresses the dismissal fix is taking
    // roving out of the panel's text fields too.
    const p = makePanel();
    p.toggleMenu("color", document.createElement("button"));
    const input = document.createElement("input");
    const e = new KeyboardEvent("keydown", {
      key: "ArrowDown",
      cancelable: true,
    }) as unknown as KeyboardEvent;
    Object.defineProperty(e, "target", { value: input });
    p.panelKeys(e);
    expect(p.openMenu).toBe("color");
    expect(e.defaultPrevented).toBe(false);
  });

  it("headerHeight param is accepted", () => {
    const p = makePanel({ headerHeight: 80, readonly: true });
    expect(p.openMenu).toBe(null);
  });

  it("setPanelHooks: onOpen fires on open, not on toggle-close or close of empty slot", () => {
    const p = makePanel();
    const onOpen = vi.fn();
    const onClose = vi.fn();
    p.setPanelHooks({ onOpen, onClose });
    const el = document.createElement("button");

    p.toggleMenu("color", el);
    expect(onOpen).toHaveBeenCalledWith("color");
    expect(onClose).not.toHaveBeenCalled();

    onOpen.mockClear();
    p.toggleMenu("color", el); // toggle-close
    expect(onOpen).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledWith("color");

    onClose.mockClear();
    p.closeMenu(); // nothing open: silent no-op
    expect(onClose).not.toHaveBeenCalled();
  });

  it("displacing an open panel fires onClose for the displaced menu, then onOpen for the new", () => {
    const p = makePanel();
    const order: string[] = [];
    p.setPanelHooks({
      onOpen: (id) => order.push(`open:${id}`),
      onClose: (id) => order.push(`close:${id}`),
    });
    const el = document.createElement("button");
    p.toggleMenu("color", el);
    p.toggleMenu("find", el);
    expect(order).toEqual(["open:color", "close:color", "open:find"]);
  });

  it("openMenuForced force-opens and always fires onOpen (keyboard re-open)", () => {
    const p = makePanel();
    const onOpen = vi.fn();
    p.setPanelHooks({ onOpen });
    const el = document.createElement("button");

    p.openMenuForced("find", null);
    expect(p.openMenu).toBe("find");
    expect(onOpen).toHaveBeenCalledTimes(1);

    p.openMenuForced("find", el); // already open: re-fires, keeps slot, moves anchor
    expect(p.openMenu).toBe("find");
    expect(p.openTriggerEl).toBe(el);
    expect(onOpen).toHaveBeenCalledTimes(2);
  });

  it("openMenuForced keeps the mounted panel reference on a same-panel reopen", () => {
    const p = makePanel();
    const trigger = document.createElement("button");
    p.openMenuForced("find", trigger);
    const panel = document.createElement("div");
    p.panelAttachment(panel);
    p.openMenuForced("find", trigger);
    expect(p.openPanelEl).toBe(panel);
  });

  it("panelAttachment re-registers an element a slot change left mounted", () => {
    // `blockType` → `align` keeps the same `MenuPanel` node, so the
    // attachment re-runs on the slot. Without that the store holds no element —
    // the panel is never re-positioned and its arrow keys rove nowhere.
    const p = makePanel();
    const trigger = document.createElement("button");
    p.toggleMenu("blockType", trigger);
    const panel = document.createElement("div");
    p.panelAttachment(panel);
    p.toggleMenu("align", trigger);
    expect(p.openPanelEl, "the slot change drops the reference").toBe(null);
    p.panelAttachment(panel);
    expect(p.openPanelEl, "the surviving node is handed back").toBe(panel);
  });

  it("openMenuForced displaces another panel with onClose for it", () => {
    const p = makePanel();
    const closed: string[] = [];
    p.setPanelHooks({ onClose: (id) => closed.push(id) });
    const el = document.createElement("button");
    p.toggleMenu("color", el);
    p.openMenuForced("find", null);
    expect(p.openMenu).toBe("find");
    expect(closed).toEqual(["color"]);
  });

  it("setPanelHooks accumulates: multiple registrations all fire", () => {
    const p = makePanel();
    const seen: string[] = [];
    p.setPanelHooks({ onOpen: (id) => seen.push(`a:${id}`) });
    p.setPanelHooks({ onOpen: (id) => seen.push(`b:${id}`) });
    p.toggleMenu("find", document.createElement("button"));
    expect(seen).toEqual(["a:find", "b:find"]);
  });

  it("closeIfMenu closes only the id that owns the slot", () => {
    const p = makePanel();
    const onClose = vi.fn();
    p.setPanelHooks({ onClose });
    const el = document.createElement("button");
    p.toggleMenu("ctxColor", el);
    expect(p.closeIfMenu("ctxHighlight")).toBe(false); // wrong id: no-op
    expect(p.openMenu).toBe("ctxColor");
    expect(onClose).not.toHaveBeenCalled();
    expect(p.closeIfMenu("ctxColor")).toBe(true);
    expect(p.openMenu).toBe(null);
    expect(onClose).toHaveBeenCalledWith("ctxColor");
    expect(p.closeIfMenu("ctxColor")).toBe(false); // already closed
  });

  it("closeIfOpen refuses a continuation whose menu was reopened since", () => {
    // The id alone cannot tell a stale continuation from a live one when the
    // SAME menu is reopened while an async action settles; the open ticket
    // can. `announceIfOpen` has always compared it — this is the close half.
    const p = makePanel();
    const onClose = vi.fn();
    p.setPanelHooks({ onClose });
    const el = document.createElement("button");
    p.toggleMenu("blockType", el);
    const epoch = p.openEpoch;
    p.closeMenu();
    p.toggleMenu("blockType", el);
    onClose.mockClear();
    expect(p.closeIfOpen(epoch, "blockType")).toBe(false);
    expect(p.openMenu).toBe("blockType");
    expect(onClose).not.toHaveBeenCalled();
    // The ticket taken with the open that IS on screen closes it.
    expect(p.closeIfOpen(p.openEpoch, "blockType")).toBe(true);
    expect(p.openMenu).toBe(null);
  });

  it("a panel keydown reports the id it captured, not whatever owns the slot after", () => {
    // Svelte unmounts a displaced panel asynchronously, so a keydown can
    // land in the frame AFTER the slot changed hands. Both the Escape path
    // and the roving path capture the owner and close only that one
    // (`closeIfMenu`), instead of calling an unscoped `closeMenu()` that
    // would shut whatever panel owns the slot.
    const p = makePanel();
    const onClose = vi.fn();
    p.setPanelHooks({ onClose });
    p.toggleMenu("color", document.createElement("button"));
    p.panelKeys(new KeyboardEvent("keydown", { key: "Escape" }) as unknown as KeyboardEvent);
    expect(onClose).toHaveBeenCalledWith("color");
    expect(p.openMenu).toBe(null);
    // A stale id is a silent no-op, so a late keydown cannot close a
    // panel it never owned.
    p.toggleMenu("align", document.createElement("button"));
    onClose.mockClear();
    expect(p.closeIfMenu("color")).toBe(false);
    expect(p.openMenu).toBe("align");
    expect(onClose).not.toHaveBeenCalled();
  });

  it("isCtxPaletteMenu reads the DECLARED bubble tuple, not the id spelling", () => {
    expect(isCtxPaletteMenu("ctxColor")).toBe(true);
    expect(isCtxPaletteMenu("ctxHighlight")).toBe(true);
    expect(isCtxPaletteMenu("color")).toBe(false);
    expect(isCtxPaletteMenu("link")).toBe(false);
    expect(isCtxPaletteMenu(null)).toBe(false);
    expect(isCtxPaletteMenu(undefined)).toBe(false);
  });

  it("isPaletteMenu agrees with PALETTE_IDS, and MenuId with both", () => {
    // The invariant the derived union exists to hold: `isPaletteMenu` must
    // agree with `PALETTE_IDS`, or a new palette compiles, never renders, and
    // fails no test. Asserting the predicate against the tuple is the cheap
    // half; the compiler enforces the other half via the derived `MenuId`.
    for (const id of PALETTE_IDS) expect(isPaletteMenu(id), id).toBe(true);
    for (const id of NON_PALETTE_MENU_IDS) expect(isPaletteMenu(id), id).toBe(false);
    expect(isPaletteMenu(null)).toBe(false);
    // Every non-palette MenuId is a real MenuId (compile-time), so the two
    // partitions cannot overlap or leave a gap.
    const all: MenuId[] = [...PALETTE_IDS, ...NON_PALETTE_MENU_IDS];
    expect(new Set(all).size).toBe(all.length);
  });

  describe("destroy", () => {
    it("drops the trigger map and both hook registries", () => {
      // Nothing leaks today (getTrigger prunes disconnected triggers
      // lazily, and the shell collects all five disposers), but a
      // registration that forgets its disposer must be observable rather
      // than silent.
      const panel = createPanelState({ getReadonly: () => false });
      let opened = 0;
      let closed = 0;
      panel.setPanelHooks({
        onOpen: () => {
          opened++;
        },
        onClose: () => {
          closed++;
        },
      });
      const trigger = document.createElement("button");
      document.body.appendChild(trigger);
      panel.triggerAttachment("find")(trigger);
      expect(panel.getTrigger("find")).toBe(trigger);
      panel.toggleMenu("find", trigger);
      expect(opened).toBe(1);

      panel.closeMenu();
      expect(closed).toBe(1);
      panel.openMenuForced("find", trigger);
      panel.destroy();

      // Slot and trigger map are empty…
      expect(panel.openMenu).toBe(null);
      expect(panel.openTriggerEl).toBe(null);
      expect(panel.getTrigger("find")).toBe(null);
      // …and a DESTROYED state refuses to be re-opened at all. Without a
      // teardown flag `openMenu` is plain state that opens regardless, so a
      // rewiring host calling `destroy()` and then driving a trigger can
      // repopulate the slot fields — with the hook registries empty, so
      // find's `afterClosed`, the bubble's link-form reset and the host's
      // mirror all stop firing SILENTLY, and a real `HTMLDivElement` is
      // retained by a torn-down store.
      panel.toggleMenu("find", trigger);
      expect(panel.openMenu, "a destroyed slot stays shut").toBe(null);
      panel.openMenuForced("color", trigger);
      expect(panel.openMenu, "and cannot be force-opened either").toBe(null);
      trigger.remove();
    });

    it("a destroyed panel refuses to re-adopt a panel element", async () => {
      // The retained-DOM-node half, which is the part that outlives the
      // component: `panelAttachment` sets `openPanelEl` to the element it is
      // applied to and installs a ResizeObserver. Applied after `destroy()`,
      // nothing will ever release that observer, because `destroy()` has
      // already run.
      const panel = createPanelState({ getReadonly: () => false });
      panel.destroy();
      const el = document.createElement("div");
      document.body.append(el);
      const release = panel.panelAttachment(el);
      expect(panel.openPanelEl, "a torn-down store adopts no panel element").toBe(null);
      // Releasing is still the caller's job; the point is that nothing was
      // retained to begin with.
      release?.();
      el.remove();
    });

    // The reason `destroy()` routes through `closeMenu()` rather than resetting
    // the three fields itself: emptying `closeHooks` FIRST and then nulling the
    // fields by hand skips the close choreography entirely, and the shipped path
    // is safe only because `state/shell.ts` happens to call `closeMenu()`
    // before `destroy()` — an ordering enforced by prose across two files.
    // `createPanelState` is on `internals`, so a rewiring host got no `onClose`
    // at all: nothing threw and nothing failed.
    it("fires the close choreography for a slot it is tearing down open", () => {
      const panel = createPanelState({ getReadonly: () => false });
      let closed: string | null = null;
      panel.setPanelHooks({ onClose: (id) => (closed = id) });
      const trigger = document.createElement("button");
      document.body.appendChild(trigger);
      panel.triggerAttachment("find")(trigger);
      panel.toggleMenu("find", trigger);
      expect(panel.openMenu).toBe("find");

      // No prior `closeMenu()` — the host's teardown path.
      panel.destroy();

      expect(closed).toBe("find");
      expect(panel.openMenu).toBe(null);
      expect(panel.openTriggerEl).toBe(null);
      expect(panel.openPanelEl).toBe(null);
    });

    it("is idempotent, and closing an already-closed slot stays a no-op", () => {
      const panel = createPanelState({ getReadonly: () => false });
      let closed = 0;
      panel.setPanelHooks({ onClose: () => closed++ });
      const trigger = document.createElement("button");
      document.body.appendChild(trigger);
      panel.triggerAttachment("find")(trigger);
      panel.toggleMenu("find", trigger);
      panel.destroy();
      expect(closed).toBe(1);
      // The second `destroy()` re-enters `closeMenu`, whose `if (!openMenu)
      // return` makes it a no-op rather than a second dispatch.
      expect(() => panel.destroy()).not.toThrow();
      expect(closed).toBe(1);
    });

    it("is idempotent", () => {
      const panel = createPanelState({ getReadonly: () => false });
      panel.destroy();
      expect(() => panel.destroy()).not.toThrow();
    });
  });
});

/**
 * The panel's roving selector is COMPOSED from `roving.ts`'s, not re-spelled.
 *
 * Hand-copying the tokens while citing the shared constant as their source is
 * the silent failure mode this module keeps hitting: the panel's arrow keys
 * keep a token set that no longer exists, `handleMenuKeys` preventDefaults and
 * reports the key handled, and focus does not move.
 */
describe("PANEL_ROVE_SELECTOR stays composed from ROVE_BUTTON_SELECTOR", () => {
  it("includes every token of the shared selector", () => {
    // Read from source, because `PANEL_ROVE_SELECTOR` is module-private —
    // and the thing being fenced is the SHAPE of the constant, which no
    // behavioural test can see.
    const file = moduleSources(".ts", { includeServer: false }).find(
      (f) => f.rel === "state/panel.svelte.ts",
    );
    expect(file, "state/panel.svelte.ts is walked").toBeTruthy();
    const decl = /const PANEL_ROVE_SELECTOR = `([^`]*)`/.exec(file!.source);
    expect(decl, "the constant is a template literal composing the shared set").toBeTruthy();
    const value = decl![1]!;
    // Interpolated, not spelled: the composition is the fence.
    expect(value).toContain("${ROVE_BUTTON_SELECTOR}");
    // And it must not ALSO hand-copy the tokens, or the composition is
    // decorative and the copy is what still governs.
    expect(value).not.toMatch(/\bbutton\b/);
    expect(value).not.toContain(".ed-tbc");
  });
});

describe("setPanelHooks owns its disposers", () => {
  // The claim `state/shell.ts` cannot keep: "a registration that forgets
  // its disposer fails loudly" is false when the disposer is an anonymous arrow —
  // dropping it on the floor then fails SILENTLY.
  it("teardown releases a registration whose disposer was never kept", () => {
    // The hooks ARE still released, because `destroy()` empties both registries
    // directly — so this test pins what is actually true rather than what a
    // second mechanism would also have satisfied.
    const panel = makePanel();
    const onOpen = vi.fn();
    const onClose = vi.fn();
    // Deliberately NOT keeping the returned disposer.
    panel.setPanelHooks({ onOpen, onClose });

    panel.openMenuForced("find", null);
    flushSync();
    expect(onOpen).toHaveBeenCalledWith("find");
    panel.closeMenu();
    expect(onClose).toHaveBeenCalledWith("find");

    panel.destroy();
    // Reopening after teardown is refused by the latch, so the hooks cannot be
    // observed firing again even if the registries somehow survived.
    panel.openMenuForced("link", null);
    flushSync();
    expect(onOpen, "nothing dispatched after teardown").toHaveBeenCalledTimes(1);
    expect(onClose, "nor closed").toHaveBeenCalledTimes(1);
  });

  it("an early dispose still detaches, and is idempotent", () => {
    const panel = makePanel();
    const onOpen = vi.fn();
    const dispose = panel.setPanelHooks({ onOpen });
    dispose();
    expect(() => dispose()).not.toThrow();
    panel.openMenuForced("find", null);
    flushSync();
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("a registration made after destroy() is refused, not silently dead", () => {
    // The rewiring-host shape: a surface that registers a hook after the
    // panel has torn down otherwise pushes into registries nothing dispatches,
    // and its disposer splices from a dead array.
    const panel = makePanel();
    panel.destroy();
    const onOpen = vi.fn();
    const dispose = panel.setPanelHooks({ onOpen });
    expect(typeof dispose).toBe("function");
    expect(() => dispose()).not.toThrow();
    panel.openMenuForced("find", null);
    flushSync();
    expect(onOpen, "a refused registration dispatches nothing").not.toHaveBeenCalled();
  });
});
