/**
 * @vitest-environment jsdom
 */
import { flushSync, mount, unmount } from "svelte";
import { CellSelection, TableMap } from "@tiptap/pm/tables";
import type { Editor } from "@tiptap/core";
import type { Node } from "@tiptap/pm/model";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import ModeHost from "./testing/ModeHost.svelte";
import { moveBandTo, tableHandleCommands } from "./table-commands";
import type { EditorHandle } from "./types";

const para = (value?: string) => ({
  type: "paragraph",
  content: value ? [{ type: "text", text: value }] : undefined,
});
const cell = (value: string, attrs?: object) => ({
  type: "tableCell",
  attrs,
  content: [para(value)],
});
const stored = (...rows: object[][]) =>
  JSON.stringify({
    type: "doc",
    content: [
      { type: "table", content: rows.map((content) => ({ type: "tableRow", content })) },
      para("after"),
    ],
  });

const OVERLAP = stored(
  [cell("a"), cell("b", { rowspan: 2 })],
  [cell("c", { colspan: 2, colwidth: [100, 200] })],
);
const SHORT = stored([cell("a"), cell("b", { rowspan: 2 }), cell("x")], [cell("c")]);

/** Each row's cells, `_` for an empty one, spans as `text:colspanxrowspan`. */
const grid = (doc: Node) => {
  const rows: string[] = [];
  doc.firstChild!.forEach((row) => {
    const cells: string[] = [];
    row.forEach(({ textContent, attrs: { colspan, rowspan } }) => {
      const span = colspan > 1 || rowspan > 1 ? `:${colspan}x${rowspan}` : "";
      cells.push((textContent || "_") + span);
    });
    rows.push(cells.join(" "));
  });
  return rows;
};
const problems = (editor: Editor) => TableMap.get(editor.state.doc.firstChild!).problems;
/** A position inside the first cell holding `text`. */
const at = (editor: Editor, text: string) => {
  let found = 0;
  editor.state.doc.descendants((node, pos) => {
    if (!found && node.isText && node.text!.startsWith(text)) found = pos;
  });
  return found;
};

beforeAll(() => {
  // `pasteHTML` builds one, and jsdom has none.
  vi.stubGlobal("ClipboardEvent", class extends Event {});
});

let teardown: (() => void) | undefined;
afterEach(() => teardown?.());

async function open(initialValue: string) {
  let handle: EditorHandle | undefined;
  const target = document.createElement("div");
  document.body.appendChild(target);
  const component = mount(ModeHost, {
    target,
    props: { initial: { initialValue, onready: (fns: EditorHandle) => (handle = fns) } },
  });
  teardown = () => {
    void unmount(component);
    target.remove();
  };
  await vi.waitFor(() => expect(handle).toBeDefined(), { timeout: 20_000 });
  flushSync();
  const editor = (target.querySelector(".ProseMirror") as HTMLElement & { editor: Editor }).editor;
  return { editor, handle: handle! };
}

describe("an overlapping span", () => {
  it("is narrowed by an edit, and no cell moves", async () => {
    const { editor } = await open(OVERLAP);
    expect(grid(editor.state.doc)).toEqual(["a b:1x2", "c:2x1"]);
    editor.commands.insertContentAt(at(editor, "a"), "!");
    expect(grid(editor.state.doc)).toEqual(["!a b:1x2", "c"]);
    expect(editor.state.doc.firstChild!.child(1).child(0).attrs.colwidth).toEqual([100]);
  });

  it("is left alone by an edit elsewhere", async () => {
    const { editor } = await open(OVERLAP);
    editor.commands.insertContentAt(at(editor, "after"), "!");
    expect(grid(editor.state.doc)).toEqual(["a b:1x2", "c:2x1"]);
  });

  it("can be edited, undone and edited again", async () => {
    const { editor } = await open(OVERLAP);
    editor.commands.insertContentAt(at(editor, "a"), "!");
    editor.commands.undo();
    expect(grid(editor.state.doc)).toEqual(["a b:1x2", "c"]);
  });

  it.each([
    ["addRowBefore", ["_ _", "a b:1x2", "c"]],
    ["addRowAfter", ["a b:1x3", "_", "c"]],
    ["addColumnBefore", ["_ a b:1x2", "_ c"]],
    ["addColumnAfter", ["a _ b:1x2", "c _"]],
    ["deleteRow", ["c b"]],
    ["deleteColumn", ["b:1x2", ""]],
    ["toggleHeaderRow", ["a b:1x2", "c"]],
    ["toggleHeaderColumn", ["a b:1x2", "c"]],
    ["toggleHeaderCell", ["a b:1x2", "c"]],
  ] as const)("takes %s", async (command, expected) => {
    const { editor } = await open(OVERLAP);
    editor.commands.setTextSelection(at(editor, "a"));
    expect(editor.commands[command]()).toBe(true);
    expect(grid(editor.state.doc)).toEqual(expected);
    expect(problems(editor)).toBeNull();
  });

  it("merges the cells that were selected", async () => {
    const { editor } = await open(OVERLAP);
    const [anchorCell, headCell] = [at(editor, "a") - 2, at(editor, "b") - 2];
    editor.view.dispatch(
      editor.state.tr.setSelection(CellSelection.create(editor.state.doc, anchorCell, headCell)),
    );
    expect(editor.commands.mergeCells()).toBe(true);
    expect(problems(editor)).toBeNull();
    expect(editor.state.doc.firstChild!.textContent).toContain("c");
  });

  it("adds a row on Tab from the last cell", async () => {
    const { editor } = await open(OVERLAP);
    editor.commands.setTextSelection(at(editor, "c"));
    // A real key: tiptap's `keyboardShortcut` command replays a multi-step edit wrongly.
    editor.view.dom.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
    expect(grid(editor.state.doc)).toEqual(["a b:1x2", "c", "_ _"]);
  });

  it("is not repaired by a command that declines, or by asking", async () => {
    const { editor } = await open(OVERLAP);
    editor.commands.setTextSelection(at(editor, "a"));
    expect(editor.can().addRowBefore()).toBe(true);
    expect(editor.commands.mergeCells()).toBe(false);
    expect(grid(editor.state.doc)).toEqual(["a b:1x2", "c:2x1"]);
  });

  it("is repaired before a table handle's command", async () => {
    const { editor } = await open(OVERLAP);
    const table = editor.view.dom.querySelector("table")!;
    expect(tableHandleCommands.addRowBefore(editor, 1, table)).toBe(true);
    expect(grid(editor.state.doc)).toEqual(["_ _", "a b:1x2", "c"]);
  });

  it("is repaired before a column move", async () => {
    const { editor } = await open(OVERLAP);
    const table = editor.view.dom.querySelector("table")!;
    expect(await moveBandTo(editor, "column", 1, 2, table)).toBe(true);
    expect(grid(editor.state.doc)).toEqual(["b:1x2 a", "c"]);
  });
});

describe("a short row", () => {
  it("is filled at its end, so no cell changes column", async () => {
    const { editor } = await open(SHORT);
    editor.commands.insertContentAt(at(editor, "a"), "!");
    expect(grid(editor.state.doc)).toEqual(["!a b:1x2 x", "c _"]);
    expect(problems(editor)).toBeNull();
  });

  // These need the command's own transaction: an added cell shifts every later position.
  it.each([
    ["addColumnAfter", ["a _ b:1x2 x", "c _ _"]],
    ["addColumnBefore", ["_ a b:1x2 x", "_ c _"]],
  ] as const)("takes %s, which adds cells of its own", async (command, expected) => {
    const { editor } = await open(SHORT);
    editor.commands.setTextSelection(at(editor, "a"));
    expect(editor.commands[command]()).toBe(true);
    expect(grid(editor.state.doc)).toEqual(expected);
  });

  it("splits a cell, and undoes in one step", async () => {
    const { editor } = await open(SHORT);
    editor.commands.setTextSelection(at(editor, "b"));
    expect(editor.commands.splitCell()).toBe(true);
    expect(grid(editor.state.doc)).toEqual(["a b x", "c _ _"]);
    editor.commands.undo();
    expect(grid(editor.state.doc)).toEqual(["a b:1x2 x", "c _"]);
  });
});

describe("a pasted table", () => {
  const HTML =
    "<table><tr><td>a</td><td rowspan=2>b</td></tr><tr><td colspan=2>c</td></tr></table>";

  it("keeps its cells where they were", async () => {
    const { editor } = await open("");
    editor.view.pasteHTML(HTML);
    expect(grid(editor.state.doc)).toEqual(["a b:1x2", "c"]);
    editor.commands.setTextSelection(at(editor, "a"));
    expect(editor.commands.addRowBefore()).toBe(true);
  });

  it("can be pasted into an irregular table", async () => {
    const { editor } = await open(OVERLAP);
    editor.commands.setTextSelection(at(editor, "a"));
    editor.view.pasteHTML("<table><tr><td>p</td><td>q</td></tr></table>");
    // `b` was cut to one row by the paste, so the row below gets an empty cell.
    expect(grid(editor.state.doc)).toEqual(["p q", "c _"]);
    expect(problems(editor)).toBeNull();
  });
});
