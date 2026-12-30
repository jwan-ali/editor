/**
 * The on-request table menu (`Alt+Shift+T` / the ContextMenu key) against a real editor: it
 * opens at a bare caret, so the refresh that drops a text bubble with no selection must not
 * drop this one.
 */
import { createCaretTick } from "./caret-tick.svelte";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { Table, TableCell, TableHeader, TableRow } from "@tiptap/extension-table";
import { CellSelection } from "@tiptap/pm/tables";
import { createContextMenuState } from "./context-menu.svelte";
import { editorMenus } from "../editor-menus";

let editor: Editor | undefined;

afterEach(() => {
  editor?.destroy();
  editor = undefined;
  document.body.replaceChildren();
});

/** A paragraph, then a 2×2 table: a merged cell over two plain ones. */
function setup(menus = editorMenus) {
  const host = document.createElement("div");
  host.getBoundingClientRect = () => new DOMRect(0, 0, 500, 500);
  document.body.append(host);
  const cell = (text: string, colspan = 1) => `<td colspan="${colspan}"><p>${text}</p></td>`;
  editor = new Editor({
    element: host,
    extensions: [StarterKit, Table, TableRow, TableHeader, TableCell],
    content: `<p>intro</p><table><tbody><tr>${cell("merged", 2)}</tr><tr>${cell("one")}${cell("two")}</tr></tbody></table>`,
  });
  vi.spyOn(editor.view, "coordsAtPos").mockReturnValue({
    top: 100,
    bottom: 120,
    left: 100,
    right: 150,
  });
  const state = createContextMenuState({
    getEditor: () => editor!,
    getContainerEl: () => host,
    getReadonly: () => false,
    getOpenMenu: () => null,
    caretTick: createCaretTick(),
    closeOrphanPalettes: () => {},
    getMenus: () => menus,
  });
  const cells: number[] = [];
  editor.state.doc.descendants((node, pos) => {
    if (node.type.name === "tableCell") cells.push(pos);
  });
  const caretIn = (index: number) => editor!.commands.setTextSelection(cells[index]! + 2);
  const selectCells = (from: number, to: number) =>
    editor!.view.dispatch(
      editor!.state.tr.setSelection(
        CellSelection.create(editor!.state.doc, cells[from]!, cells[to]!),
      ),
    );
  return { editor, state, caretIn, selectCells };
}

describe("the on-request table menu", () => {
  it("stays open at a bare caret through the next refresh and a scroll", () => {
    const { state, caretIn } = setup();
    caretIn(0);
    expect(state.openTableMenu()).toBe(true);
    state.refreshContextMenu();
    expect(state.contextMenu?.tableMenu, "after a refresh").toBe(true);
    state.repositionContextMenu();
    expect(state.contextMenu?.tableMenu, "after a reposition").toBe(true);
  });

  it("stays open over a multi-cell selection", () => {
    const { state, selectCells } = setup();
    selectCells(1, 2);
    expect(state.openTableMenu()).toBe(true);
    state.refreshContextMenu();
    expect(state.contextMenu?.tableMenu).toBe(true);
  });

  it("closes when the caret moves", () => {
    const { state, caretIn } = setup();
    caretIn(0);
    state.openTableMenu();
    caretIn(1);
    state.refreshContextMenu();
    expect(state.contextMenu).toBeNull();
  });

  it("closes once there is nothing left to merge or split", () => {
    const { editor, state, caretIn } = setup();
    caretIn(0);
    state.openTableMenu();
    const { from } = editor.state.selection;
    editor.commands.splitCell();
    editor.commands.setTextSelection(from);
    state.refreshContextMenu();
    expect(state.contextMenu).toBeNull();
  });

  it("does not open in a plain cell, where its one action cannot run", () => {
    const { state, caretIn } = setup();
    caretIn(1);
    expect(state.openTableMenu()).toBe(false);
    expect(state.contextMenu).toBeNull();
  });

  it("does not open for a host config without the action it shows", () => {
    const { state, caretIn } = setup({
      ...editorMenus,
      table: { ...editorMenus.table!, edit: ["deleteTable"] },
    });
    caretIn(0);
    expect(state.openTableMenu()).toBe(false);
  });
});
