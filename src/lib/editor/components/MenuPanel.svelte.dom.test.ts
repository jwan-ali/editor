/**
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { mount, unmount, tick } from "svelte";
import { Bold } from "@lucide/svelte";
import MenuPanel from "./MenuPanel.svelte";
import { createPanelState, menuPanelRole, type PanelState } from "../state/panel.svelte";
import type { WithEditor } from "../actions";

// `.svelte.test.ts`, so that the file can use `$state`: the slot swap is a prop change.
//
// What `MenuPanel` owns:
//
// 1. Roving tabindex: a `role="menu"` is one tab stop.
//
// 2. Refocus across the slot swap: the element persists while the slot swaps block type and align.
//
// 3. `aria-controls` on the trigger, wired by `panel.panelAttachment`.

// No shortcut data: the panel advertises no binding.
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
  // `{#if panel.openMenu === …}` (which re-runs `panel.panelAttachment`).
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
    // An unknown key must still move focus into the panel, whose keydown handles the arrows, Escape
    // and Tab.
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
    // `panel.announce('')` clears the region and cancels a pending repaint, so a populated menu
    // must not call it.
    const panel = createPanelState({ getReadonly: () => false });
    const announce = vi.spyOn(panel, "announce");
    const m = mountMenu("h1", ITEMS, panel);
    await tick();
    expect(announce).not.toHaveBeenCalled();
    await unmount(m.instance);
  });

  it("announces the empty state through the SHELL channel, and keeps the menu legal", async () => {
    // The populated panel contains only menuitems (a menu may not hold a live region); the
    // announcement is `panel.announce`'s, through a region that is always mounted.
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
    // `announce` writes on a timer that re-running the empty-state effect does not cancel, so the
    // effect's cleanup takes the sentence back: rows that fill in time must not be announced as "No
    // options".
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
    // A panel empty from the start announces nothing through a region, so the empty state has to be
    // readable content.
    const m = mountMenu("h1", []);
    await tick();
    const empty = m.root.querySelector(".ed-item--empty");
    expect(empty?.textContent?.trim()).toBe("No options");
    expect(empty?.getAttribute("aria-hidden"), "the empty state is readable").toBeNull();
    expect(m.root.getAttribute("role")).toBe("dialog");
    await unmount(m.instance);
  });

  it("moves focus INTO an empty panel on a keyboard open", async () => {
    // The empty state has to be focusable by the panel's selector, or a keyboard user cannot reach
    // the panel.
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

  it("answers menu for a populated list and dialog for an empty one", () => {
    expect(menuPanelRole(ITEMS.length)).toBe("menu");
    expect(menuPanelRole(0)).toBe("dialog");
  });

  it("the panel renders the role its own trigger promises", async () => {
    // The behavioural half, so the two functions above are not just mutually
    // consistent: the mounted panel's real `role` and the value a trigger
    // would advertise have to agree in both states.
    const m = mountMenu();
    await tick();
    expect(m.root.getAttribute("role")).toBe(menuPanelRole(ITEMS.length));
    m.props.items = [];
    await tick();
    expect(m.root.getAttribute("role")).toBe(menuPanelRole(0));
    await unmount(m.instance);
  });
});
