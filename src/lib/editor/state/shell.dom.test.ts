/**
 */
import { describe, expect, it, vi } from "vitest";
import { createEditorShellState } from "./shell";
import { DEFAULT_MESSAGES } from "../messages";

function makeShell(overrides: Record<string, unknown> = {}) {
  return createEditorShellState({
    messages: DEFAULT_MESSAGES,
    getEditor: () => null,
    getReadonly: () => false,
    getMenus: () => ({ enabled: true }) as never,
    getHeaderHeight: () => 0,
    getContainerEl: () => null,
    getWrapEl: () => null,
    getLabels: () => undefined,
    ...overrides,
  });
}

describe("createEditorShellState", () => {
  it("wires find + bubble hooks and resets table hover on open", () => {
    const shell = makeShell();
    expect(shell.panel.openMenu).toBe(null);
    shell.tableGrid.tableHover = { rows: 3, cols: 3 };
    shell.panel.toggleMenu("table", document.createElement("button"));
    expect(shell.tableGrid.tableHover).toBe(null);
    shell.panel.closeMenu();
  });

  it("aliases color/ctxColor and highlight/ctxHighlight to one palette", () => {
    const shell = makeShell();
    expect(shell.palettes.ctxColor).toBe(shell.palettes.color);
    expect(shell.palettes.ctxHighlight).toBe(shell.palettes.highlight);
  });

  it("mirrors find transitions to onFindOpen only while readonly", () => {
    const onFindOpen = vi.fn();
    let readonly = true;
    const shell = makeShell({
      getReadonly: () => readonly,
      onFindOpen,
    });
    shell.panel.openMenuForced("find", null);
    expect(onFindOpen).toHaveBeenCalledWith(true);
    shell.panel.closeMenu();
    expect(onFindOpen).toHaveBeenCalledWith(false);
    onFindOpen.mockClear();
    readonly = false;
    shell.panel.openMenuForced("find", null);
    expect(onFindOpen).not.toHaveBeenCalled();
    shell.panel.closeMenu();
  });

  it("mirrors find as a TRANSITION, not once per open", () => {
    // `openMenuForced` re-enters `openHooks` for a slot that is already open —
    // that is its purpose — so without the latch the host saw `true` twice for
    // one open, and a host that toggles a flag on the callback (blurring its
    // surrounding chrome) blurred and then un-blurred.
    const onFindOpen = vi.fn();
    const shell = makeShell({ getReadonly: () => true, onFindOpen });
    shell.panel.openMenuForced("find", null);
    expect(onFindOpen.mock.calls).toEqual([[true]]);
    shell.panel.openMenuForced("find", null);
    expect(onFindOpen.mock.calls, "a re-open of the same slot is not a transition").toEqual([
      [true],
    ]);
    shell.panel.closeMenu();
    expect(onFindOpen.mock.calls).toEqual([[true], [false]]);
    // …and the latch RESETS, or the second open of the session would be lost.
    shell.panel.openMenuForced("find", null);
    expect(onFindOpen.mock.calls).toEqual([[true], [false], [true]]);
    shell.panel.closeMenu();
  });

  it("palette pick closes the slot before applying the color", () => {
    const shell = makeShell();
    const close = vi.spyOn(shell.panel, "closeMenu");
    shell.palettes.color.pick("#ef4444");
    expect(close).toHaveBeenCalled();
  });

  it("destroy detaches hooks and cancels deferred work", () => {
    const shell = makeShell();
    const toolbarDestroy = vi.spyOn(shell.toolbar, "destroy");
    const bubbleDestroy = vi.spyOn(shell.bubble, "destroy");
    shell.panel.openMenuForced("find", null);
    shell.destroy();
    // Hooks detached: reopening find must not reach dead state.
    expect(() => shell.panel.openMenuForced("find", null)).not.toThrow();
    expect(toolbarDestroy).toHaveBeenCalled();
    expect(bubbleDestroy).toHaveBeenCalled();
  });
});
