/**
 */
import { describe, expect, it, afterEach } from "vitest";
import { flushSync, mount, unmount } from "svelte";
import PanelSwitch from "./PanelSwitch.svelte";
import { createEditorShellState } from "../state/shell";
import { DEFAULT_MESSAGES } from "../messages";

/**
 * `PanelSwitch` is the single-slot dispatcher for every non-palette panel, so
 * nothing else renders its four entries and nothing else checks that each
 * supplies the props its component declares.
 *
 * The type layer catches a renamed or missing prop, but a WELL-TYPED wrong
 * VALUE — `blockTypeItems` handed to the align panel, both being
 * `{key,label,icon,action}[]` — is invisible to the type system by
 * construction. That class of mistake is what this file exists for.
 */

function makeShell() {
  return createEditorShellState({
    messages: DEFAULT_MESSAGES,
    getEditor: () => null,
    getReadonly: () => false,
    getMenus: () => ({ enabled: true }) as never,
    getHeaderHeight: () => 0,
    getContainerEl: () => null,
    getWrapEl: () => null,
    getLabels: () => undefined,
  });
}

let instances: unknown[] = [];

afterEach(() => {
  for (const instance of instances) unmount(instance as never);
  instances = [];
  document.body.innerHTML = "";
});

function mountSwitch(shell: ReturnType<typeof makeShell>) {
  const instance = mount(PanelSwitch, {
    target: document.body,
    props: {
      panel: shell.panel,
      toolbar: shell.toolbar,
      find: shell.find,
      tableGrid: shell.tableGrid,
      bubble: shell.bubble,
      palettes: shell.palettes,
      withEditor: shell.actions.withEditor,
      readonly: false,
    } as never,
  });
  instances.push(instance);
  flushSync();
  return shell;
}

/** Force the slot open and let the derived re-resolve before the assertion. */
function openMenu(
  shell: ReturnType<typeof makeShell>,
  id: Parameters<typeof shell.panel.openMenuForced>[0],
) {
  shell.panel.openMenuForced(id, document.createElement("button"));
  flushSync();
}

const items = () =>
  [...document.querySelectorAll('[role="menuitemradio"]')].map((n) => n.textContent?.trim());

describe("PanelSwitch", () => {
  it("renders the find bar with its state wired", () => {
    // `find.findTerm` is what the panel's input binds, so a missing `find` prop
    // is a throw on the first read rather than a missing feature — and this is
    // the only place `FindPanel` is rendered.
    const shell = mountSwitch(makeShell());
    openMenu(shell, "find");
    const input = document.querySelector(".ed-panel input");
    expect(input).not.toBeNull();
    expect((input as HTMLInputElement).value).toBe(shell.find.findTerm);
  });

  it("renders the block-type and align menus with their OWN items", () => {
    // The well-typed wrong value: both menus take the same item shape, so
    // swapping them satisfies every type in the file and renders a menu whose
    // rows say the wrong thing.
    const shell = mountSwitch(makeShell());

    openMenu(shell, "blockType");
    const blockLabels = items();
    expect(blockLabels.length).toBeGreaterThan(0);
    expect(blockLabels).toContain("Heading 1");
    expect(blockLabels).not.toContain("Align left");

    openMenu(shell, "align");
    const alignLabels = items();
    expect(alignLabels).toContain("Align left");
    expect(alignLabels).not.toContain("Heading 1");
  });

  it("names each menu, because the label is its accessible name", () => {
    // `MenuPanel`'s `label` is required and is what a screen reader announces;
    // both entries supply one and they differ.
    const shell = mountSwitch(makeShell());
    // The SAME defaults `Toolbar` composes into its trigger names, so the
    // trigger that owns a panel and the panel itself cannot diverge.
    for (const [id, label] of [
      ["blockType", "Block type"],
      ["align", "Align text"],
    ] as const) {
      openMenu(shell, id);
      expect(document.querySelector('[role="menu"]')?.getAttribute("aria-label")).toBe(label);
    }
  });

  it("renders the table grid from its state", () => {
    const shell = mountSwitch(makeShell());
    openMenu(shell, "table");
    expect(document.querySelector(".ed-tgrid")).not.toBeNull();
  });

  it("renders nothing when the slot is closed", () => {
    mountSwitch(makeShell());
    expect(document.querySelector(".ed-panel")).toBeNull();
  });

  it("re-registers the panel when the slot swaps to the SAME component", () => {
    // `blockType` → `align` keeps the `MenuPanel` node mounted, so
    // the attachment has to re-run on the slot. A null `openPanelEl` here means
    // the panel is never re-anchored and its roving container is gone.
    const shell = mountSwitch(makeShell());
    openMenu(shell, "blockType");
    const el = document.querySelector(".ed-panel");
    expect(shell.panel.openPanelEl).toBe(el);

    openMenu(shell, "align");
    expect(document.querySelector(".ed-panel"), "the node survives the swap").toBe(el);
    expect(shell.panel.openPanelEl, "and is handed back to the store").toBe(el);
    expect(el?.getAttribute("aria-label")).toBe("Align text");
  });
});
