/**
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mount, tick, unmount } from "svelte";
import type { Editor } from "@tiptap/core";
import TableCellHandle from "./TableCellHandle.svelte";
import { editorMenus } from "../editor-menus";

// The merge/split handle is on demand: a small button anchored to the cell range
// the action acts on, whose click opens a one-button bubble. The probe and the
// geometry are pinned in table-handles.dom.test.ts; this pins the wiring — when the
// button exists, what it is called, what a click dispatches, and that the
// selection (not a hover) wins.

const BOX = { left: 100, top: 40, right: 300, bottom: 90, width: 200, height: 50 } as DOMRect;

/** A merged cell in a real table, with the caret in it (the split arm). */
function mergedCellEditor(opts: { merged?: boolean } = {}) {
  const table = document.createElement("table");
  const cell = table.insertRow().insertCell();
  cell.colSpan = opts.merged === false ? 1 : 2;
  cell.getBoundingClientRect = () => BOX;
  document.body.append(table);
  const listeners = new Map<string, () => void>();
  const editor = {
    isActive: () => true,
    state: {
      selection: {
        $from: {
          depth: 1,
          node: (d: number) => ({ type: { name: d === 1 ? "tableCell" : "doc" } }),
          before: () => 0,
        },
      },
    },
    view: { nodeDOM: () => cell, posAtDOM: vi.fn(() => 3) },
    chain: () => {
      const chain: Record<string, unknown> = {};
      for (const n of ["focus", "setTextSelection"]) chain[n] = vi.fn(() => chain);
      chain.run = vi.fn(() => true);
      return chain;
    },
    on: (name: string, fn: () => void) => listeners.set(name, fn),
    off: (name: string) => listeners.delete(name),
  };
  return {
    editor: editor as unknown as Editor,
    cell,
    table,
    fire: (name: string) => listeners.get(name)?.(),
  };
}

async function mountHandle(editor: Editor | null, menus = editorMenus) {
  const runAction = vi.fn(() => true);
  const announce = vi.fn();
  const instance = mount(TableCellHandle, {
    target: document.body,
    props: { editor, runAction, announce, menus, getContainerEl: () => document.body },
  });
  await tick();
  return { runAction, announce, unmount: () => unmount(instance) };
}

const handleEl = () => document.querySelector<HTMLButtonElement>(".tbl-handle--cell");

describe("TableCellHandle", () => {
  beforeEach(() => {
    document.body.replaceChildren();
  });
  afterEach(() => {
    document.body.replaceChildren();
    vi.restoreAllMocks();
  });

  it("shows nothing until there is something to merge or split", async () => {
    const { editor } = mergedCellEditor({ merged: false });
    const m = await mountHandle(editor);
    expect(handleEl()).toBeNull();
    await m.unmount();
  });

  it("anchors a named handle to the top-right corner of a merged cell", async () => {
    const { editor } = mergedCellEditor();
    const m = await mountHandle(editor);
    const el = handleEl();
    expect(el, "the handle exists for a caret in a merged cell").not.toBeNull();
    expect(el!.getAttribute("aria-label")).toBe("Merged cell actions");
    expect(el!.style.left).toBe("300px");
    expect(el!.style.top).toBe("40px");
    expect(el!.getAttribute("aria-expanded")).toBe("false");
    await m.unmount();
  });

  it("opens a bubble naming the arm on click, and dispatches the registry action", async () => {
    const { editor } = mergedCellEditor();
    const m = await mountHandle(editor);
    handleEl()!.click();
    await tick();
    expect(handleEl()!.getAttribute("aria-expanded")).toBe("true");
    const button = document.querySelector<HTMLButtonElement>(".tbl-bubble button");
    expect(button?.getAttribute("aria-label")).toBe("Split cell");
    button!.click();
    await tick();
    await Promise.resolve();
    expect(m.runAction).toHaveBeenCalledWith("mergeOrSplit");
    // The bubble closed, and the outcome was announced.
    expect(document.querySelector(".tbl-bubble")).toBeNull();
    expect(m.announce).toHaveBeenCalled();
    await m.unmount();
  });

  it("announces a failure when the action declines", async () => {
    const { editor } = mergedCellEditor();
    const m = await mountHandle(editor);
    m.runAction.mockReturnValue(false);
    handleEl()!.click();
    await tick();
    document.querySelector<HTMLButtonElement>(".tbl-bubble button")!.click();
    await tick();
    await Promise.resolve();
    expect(m.announce).toHaveBeenCalledWith("Action could not be completed");
    await m.unmount();
  });

  it("Escape on the handle closes the bubble and claims the press; elsewhere it is left", async () => {
    const { editor } = mergedCellEditor();
    const m = await mountHandle(editor);
    const press = () => {
      const e = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
      handleEl()!.dispatchEvent(e);
      return e;
    };
    expect(press().defaultPrevented, "nothing open: the page's press").toBe(false);
    handleEl()!.click();
    await tick();
    expect(press().defaultPrevented).toBe(true);
    await tick();
    expect(document.querySelector(".tbl-bubble")).toBeNull();
    await m.unmount();
  });

  it("marks the handle as no place for a host drawer to start a swipe", async () => {
    const { editor } = mergedCellEditor();
    const m = await mountHandle(editor);
    expect(handleEl()!.hasAttribute("data-no-swipe")).toBe(true);
    await m.unmount();
  });

  it("a press outside closes the bubble", async () => {
    const { editor } = mergedCellEditor();
    const m = await mountHandle(editor);
    handleEl()!.click();
    await tick();
    expect(document.querySelector(".tbl-bubble")).not.toBeNull();
    document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    await tick();
    expect(document.querySelector(".tbl-bubble")).toBeNull();
    await m.unmount();
  });

  it("hovering a merged cell shows the handle with no selection, and a plain cell does not", async () => {
    // The pointer's source: no caret in a table at all.
    const table = document.createElement("table");
    const row = table.insertRow();
    const merged = row.insertCell();
    merged.rowSpan = 2;
    merged.getBoundingClientRect = () => BOX;
    const plain = row.insertCell();
    document.body.append(table);
    const editor = {
      isActive: () => false,
      state: { selection: { from: 0, to: 0 } },
      on: vi.fn(),
      off: vi.fn(),
    } as unknown as Editor;
    const m = await mountHandle(editor);
    expect(handleEl()).toBeNull();
    merged.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, pointerType: "mouse" }));
    await tick();
    expect(handleEl()?.getAttribute("aria-label")).toBe("Merged cell actions");
    plain.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, pointerType: "mouse" }));
    await tick();
    expect(handleEl()).toBeNull();
    await m.unmount();
  });

  it("renders nothing when the host configured no table action", async () => {
    const { editor } = mergedCellEditor();
    const menus = {
      ...editorMenus,
      table: { ...editorMenus.table, edit: ["addRowBefore"] },
    } as typeof editorMenus;
    const m = await mountHandle(editor, menus);
    expect(handleEl()).toBeNull();
    await m.unmount();
  });

  it("re-reads the target on selectionUpdate", async () => {
    const ctx = mergedCellEditor();
    const m = await mountHandle(ctx.editor);
    expect(handleEl()).not.toBeNull();
    ctx.cell.colSpan = 1;
    ctx.fire("selectionUpdate");
    await tick();
    expect(handleEl()).toBeNull();
    await m.unmount();
  });
});
