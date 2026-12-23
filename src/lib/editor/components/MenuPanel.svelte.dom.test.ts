/**
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { mount, unmount, tick } from "svelte";
import { Bold } from "@lucide/svelte";
import MenuPanel from "./MenuPanel.svelte";
import {
  ARIA_HASPOPUP,
  createPanelState,
  menuPanelRole,
  type PanelState,
} from "../state/panel.svelte";
import type { WithEditor } from "../actions";

// `.svelte.test.ts` (not `.test.ts`) so this file can use `$state` — the slot
// swap is a PROP change, and Svelte 5 has no `$set` for a runes component.
// See docs/details/editor-testing.md.
//
// MenuPanel carries no logic beyond the panel's shared contract, so this pins
// the three things it DOES own that nothing else can:
//
//  1. The roving tabindex. A `role="menu"` is a single tab stop, so the rows
//     cannot each be one — the panel's keydown (`panelKeys` → `handleMenuKeys`)
//     dismisses on Tab without `preventDefault`, so a container full of tab
//     stops is one the browser is computing a Tab-out of while Svelte tears it
//     down in the same keydown. Both sibling list surfaces already rove.
//  2. Refocus across the slot SWAP. The panel element persists while the slot
//     swaps blockType ↔ align, so the focus has to be re-driven. An `onMount`
//     cannot re-run at all, and PalettePanel's colour ↔
//     highlight swap re-drives focus from an `$effect` — the same event, two
//     mechanisms, one of which cannot fire twice.
//  3. `aria-controls` on the trigger, wired centrally by `panel.panelAction`.

// Rows carry NO shortcut data: this panel advertises no binding it does not
// have (see the component's `MenuItem`), so there is no second shape to render.
interface MenuItem {
  key: string;
  label: string;
  icon: typeof Bold;
  action: () => void;
}

const ITEMS: MenuItem[] = [
  { key: "paragraph", label: "Paragraph", icon: Bold, action: () => {} },
  { key: "h1", label: "Heading 1", icon: Bold, action: () => {} },
  { key: "h2", label: "Heading 2", icon: Bold, action: () => {} },
];

afterEach(() => {
  document.body.innerHTML = "";
});

function mountMenu(activeKey = "h1", items: MenuItem[] = ITEMS, existing?: PanelState) {
  const panel = existing ?? createPanelState({ getReadonly: () => false });
  // Open the slot BEFORE mounting: `setSlot` clears `openPanelEl` whenever the
  // id changes, assuming the shell re-renders the panel inside an
  // `{#if panel.openMenu === …}` (which re-runs `use:panel.panelAction`).
  const trigger = document.createElement("button");
  document.body.appendChild(trigger);
  panel.toggleMenu("blockType", trigger);
  const props = $state({
    items,
    activeKey,
    label: "Block type",
  });
  const instance = mount(MenuPanel, {
    target: document.body,
    props: {
      panel,
      menuId: "blockType",
      get items() {
        return props.items;
      },
      get activeKey() {
        return props.activeKey;
      },
      get label() {
        return props.label;
      },
      withEditor: ((fn: (e: unknown) => void) => fn) as WithEditor,
    },
  });
  return {
    panel,
    instance,
    props,
    trigger,
    root: document.body.querySelector(".ed-panel") as HTMLElement,
  };
}

function rows(): HTMLButtonElement[] {
  return [...document.body.querySelectorAll<HTMLButtonElement>(".ed-item")];
}

describe("MenuPanel.svelte", () => {
  it("roves the tab stop onto the active row instead of every row", async () => {
    const m = mountMenu("h1");
    await tick();
    const tabstops = rows().filter((r) => r.getAttribute("tabindex") === "0");
    expect(tabstops).toHaveLength(1);
    expect(tabstops[0]!.getAttribute("aria-checked")).toBe("true");
    expect(rows().map((r) => r.getAttribute("tabindex"))).toEqual(["-1", "0", "-1"]);
    await unmount(m.instance);
  });

  it("refocuses the active row when the slot swaps the panel identity", async () => {
    const m = mountMenu("h1");
    await tick();
    // Focus inside the panel is the "re-render" branch of the shared
    // `focusPanelOnOpen` contract — the case a slot swap actually hits.
    rows()[0]!.focus();
    expect(document.activeElement).toBe(rows()[0]);
    // The slot swaps: same component, different menu + label. The panel
    // element persists, so an `onMount` focus could not follow it.
    m.props.label = "Alignment";
    m.props.activeKey = "h2";
    await tick();
    expect(document.activeElement).toBe(rows()[2]);
    await unmount(m.instance);
  });

  it("focuses the first row when the activeKey is not in the list", async () => {
    // An unknown key used to mean NO focus, which left a keyboard-opened menu
    // with focus still on the trigger — outside the element whose keydown
    // handles the arrows, Escape and Tab. The first row is where focus starts,
    // not a claim about which row is current: no row is checked or is a tab
    // stop.
    const m = mountMenu("not-in-the-list");
    await tick();
    expect(rows().every((r) => r.getAttribute("tabindex") === "-1")).toBe(true);
    expect(rows().every((r) => r.getAttribute("aria-checked") === "false")).toBe(true);

    // The keyboard-open path: focus on the trigger, and the trigger answering
    // `:focus-visible` (jsdom has no heuristic, so the one call is stubbed).
    m.trigger.matches = ((s: string) => s === ":focus-visible") as never;
    m.trigger.focus();
    // Re-drive the focus effect the way a slot swap does.
    m.props.label = "Alignment";
    await tick();
    expect(document.activeElement).toBe(rows()[0]);
    await unmount(m.instance);
  });

  it("points the trigger at the panel with aria-controls", async () => {
    const m = mountMenu();
    await tick();
    expect(m.root.id).toBeTruthy();
    expect(m.trigger.getAttribute("aria-controls")).toBe(m.root.id);
    await unmount(m.instance);
  });

  it("does not clear the shell channel on a POPULATED mount", async () => {
    // `panel.announce('')` is not a no-op: it clears `liveMessage` and cancels
    // the pending repaint BEFORE it early-returns. The empty-state effect used
    // to announce `''` for a populated list, so every populated mount wiped an
    // announcement the panel family had just queued.
    const panel = createPanelState({ getReadonly: () => false });
    const announce = vi.spyOn(panel, "announce");
    const m = mountMenu("h1", ITEMS, panel);
    await tick();
    expect(announce).not.toHaveBeenCalled();
    await unmount(m.instance);
  });

  it("announces the empty state through the SHELL channel, and keeps the menu legal", async () => {
    // The announcement is `panel.announce`'s now, not a region this panel
    // renders: a region that mounts with the panel cannot announce a panel
    // that OPENED empty, and `Editor.svelte` already owns an always-mounted
    // one. What this file still owns is that the populated panel contains
    // ONLY menuitems — a menu may not hold a live region — and that the
    // visible empty state is readable content in its own right.
    const m = mountMenu();
    await tick();
    expect(
      [...m.root.children].every((c) => c.getAttribute("role") === "menuitemradio"),
      "every child of role=menu is a menuitem",
    ).toBe(true);
    expect(
      m.root.querySelector("[aria-live]"),
      "the panel renders no region of its own",
    ).toBeNull();

    const announced = vi.spyOn(m.panel, "announce");
    m.props.items = [];
    await tick();
    expect(m.root.getAttribute("role")).toBe("dialog");
    const empty = m.root.querySelector(".ed-item--empty");
    expect(empty?.textContent?.trim()).toBe("No options");
    expect(empty?.getAttribute("role")).toBeNull();
    expect(announced).toHaveBeenCalledWith("No options");
    await unmount(m.instance);
  });

  it("retires its queued empty-state sentence when the catalog fills first", async () => {
    // `announce` blanks and then writes on a `0`-tick repaint, and a re-run of
    // the empty-state effect does NOT cancel it. So a catalog that fills inside
    // that window used to speak "No options" over a menu that is no longer
    // empty — the effect is gated on the slot and on `items.length`, and neither
    // gate can reach backwards into an armed timer. The effect's own cleanup
    // retires the sentence instead.
    const m = mountMenu("h1", []);
    await tick();
    expect(m.root.querySelector(".ed-item--empty")).toBeTruthy();
    m.props.items = ITEMS;
    await tick();
    // Past the repaint's macrotask: it must have arrived silent.
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(m.panel.liveMessage).toBe("");
    await unmount(m.instance);
  });

  it("opens an ALREADY-empty catalog with readable content, not an empty dialog", async () => {
    // The live region covers the populated → empty SWAP; it cannot cover a
    // panel that is empty from the start, because the region and its text
    // enter the tree in the same frame and announce nothing. The empty
    // state therefore has to be readable content in its own right — hiding
    // it left a labelled `role="dialog"` with nothing in it.
    const m = mountMenu("h1", []);
    await tick();
    const empty = m.root.querySelector(".ed-item--empty");
    expect(empty?.textContent?.trim()).toBe("No options");
    expect(empty?.getAttribute("aria-hidden"), "the empty state is readable").toBeNull();
    expect(m.root.getAttribute("role")).toBe("dialog");
    await unmount(m.instance);
  });

  it("moves focus INTO an empty panel on a keyboard open", async () => {
    // `focusSelector` used to be `.ed-item`, which the empty state cannot
    // match — so `focusPanelOnOpen` returned having moved nothing, focus stayed
    // on the trigger (outside the element whose keydown handles arrows, Escape
    // and Tab), and the panel was unreachable from the keyboard.
    const m = mountMenu("h1", []);
    await tick();
    const empty = m.root.querySelector<HTMLElement>(".ed-item--empty");
    expect(empty?.getAttribute("tabindex")).toBe("-1");
    m.trigger.matches = ((s: string) => s === ":focus-visible") as never;
    m.trigger.focus();
    // Re-drive the focus effect the way a slot swap does.
    m.props.label = "Alignment";
    await tick();
    expect(document.activeElement).toBe(empty);
    await unmount(m.instance);
  });

  it("the role and the trigger's aria-haspopup come from ONE function", () => {
    // The fence for a pair that could be two functions in two files: the point
    // is that a populated and an empty list each answer the same on both
    // sides, and that a future third case cannot be added to one side only.
    // They are the same reference rather than two functions that agreed by
    // hand, so this loop is non-vacuous about the ALIASING and would fail on
    // a re-split.
    expect(menuPanelRole(ITEMS.length)).toBe("menu");
    expect(ARIA_HASPOPUP(ITEMS.length)).toBe("menu");
    expect(menuPanelRole(0)).toBe("dialog");
    expect(ARIA_HASPOPUP(0)).toBe("dialog");
    // ONE function, two names: the trigger site and the container site must
    // not be able to answer differently for the same input. They are the same
    // reference now rather than two functions that agreed by hand — so this
    // loop is non-vacuous about the ALIASING, and would fail on a re-split.
    expect(ARIA_HASPOPUP).toBe(menuPanelRole);
    for (const n of [0, 1, ITEMS.length, 99]) {
      expect(ARIA_HASPOPUP(n)).toBe(menuPanelRole(n));
    }
  });

  it("the panel renders the role its own trigger promises", async () => {
    // The behavioural half, so the two functions above are not just mutually
    // consistent: the mounted panel's real `role` and the value a trigger
    // would advertise have to agree in both states.
    const m = mountMenu();
    await tick();
    expect(m.root.getAttribute("role")).toBe(ARIA_HASPOPUP(ITEMS.length));
    m.props.items = [];
    await tick();
    expect(m.root.getAttribute("role")).toBe(ARIA_HASPOPUP(0));
    await unmount(m.instance);
  });
});
