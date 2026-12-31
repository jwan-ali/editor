import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Editor, Extension, type JSONContent } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { EditorState, Plugin } from "@tiptap/pm/state";
import type { DecorationSet } from "@tiptap/pm/view";
import { CODE_REDETECT_DELAY_MS, codeBlockHighlightPlugin } from "./code-block-decorations";
import { CodeBlockHighlight } from "./code-block-highlight";
import { lowlight, refreshCodeBlockDecorations } from "./code-grammars";
import { createStoredDocument } from "./stored-document";

// See docs/details/editor-code-blocks.md §Highlighting.

const JS = 'const total = items.reduce((sum, item) => sum + item.price, 0); // "note"';
const PY = 'def total(items):\n    return sum(i.price for i in items)  # "note"';

const code = (text: string, language: string | null = null): JSONContent => ({
  type: "codeBlock",
  attrs: { language },
  content: text ? [{ type: "text", text }] : [],
});
const para = (text: string): JSONContent => ({
  type: "paragraph",
  content: [{ type: "text", text }],
});

let editor: Editor;

function mount(...content: JSONContent[]) {
  editor = new Editor({
    element: document.body.appendChild(document.createElement("div")),
    extensions: [
      StarterKit.configure({ codeBlock: false, trailingNode: false }),
      CodeBlockHighlight,
    ],
    content: { type: "doc", content },
  });
  return editor;
}

const show = (set: DecorationSet) =>
  set
    .find()
    .map((d) => {
      const { attrs } = (d as unknown as { type: { attrs: { class: string } } }).type;
      return `${d.from}-${d.to} ${attrs.class}`;
    })
    .sort();

function setOf(state: EditorState): DecorationSet {
  const plugin = state.plugins.find((p) =>
    (p as unknown as { key: string }).key.startsWith("edCodeHighlight"),
  )!;
  return plugin.getState(state).decorations;
}

const painted = () => show(setOf(editor.state));

/** What the same document looks like highlighted from nothing. */
const fromScratch = () =>
  show(
    setOf(
      EditorState.create({
        doc: editor.state.doc,
        plugins: [codeBlockHighlightPlugin("codeBlock", lowlight)],
      }),
    ),
  );

/** The position of the n-th code block. */
function blockAt(n: number): number {
  const found: number[] = [];
  editor.state.doc.descendants((node, pos) => {
    if (node.type.name === "codeBlock") found.push(pos);
  });
  return found[n]!;
}

const type = (at: number, text: string) =>
  editor.view.dispatch(editor.state.tr.insertText(text, at));

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  editor?.destroy();
  document.body.innerHTML = "";
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("incremental highlighting matches a highlight from scratch", () => {
  const edits: [string, () => void][] = [
    ["typing in a block", () => type(blockAt(0) + 1, "let x = 1;\n")],
    ["typing in the last block", () => type(blockAt(1) + 1, "x = 2\n")],
    ["typing in a paragraph", () => type(2, "words")],
    [
      "deleting inside a block",
      () => editor.view.dispatch(editor.state.tr.delete(blockAt(0) + 1, blockAt(0) + 7)),
    ],
    [
      "a block becoming a paragraph",
      () => editor.commands.setTextSelection(blockAt(0) + 2) && editor.commands.setParagraph(),
    ],
    [
      "a paragraph becoming a block",
      () =>
        editor.commands.setTextSelection(2) &&
        editor.commands.setCodeBlock({ language: "javascript" }),
    ],
    [
      "a language change",
      () =>
        editor.view.dispatch(
          editor.state.tr.setNodeMarkup(blockAt(0), undefined, { language: "python" }),
        ),
    ],
    [
      "a single-attribute step",
      () =>
        editor.view.dispatch(editor.state.tr.setNodeAttribute(blockAt(0), "language", "python")),
    ],
    ["inserting a block", () => editor.commands.insertContentAt(0, code(PY, "python"))],
    [
      "deleting a whole block",
      () =>
        editor.view.dispatch(
          editor.state.tr.delete(
            blockAt(0),
            blockAt(0) + editor.state.doc.nodeAt(blockAt(0))!.nodeSize,
          ),
        ),
    ],
    [
      "replacing the document",
      () =>
        editor.commands.setContent({ type: "doc", content: [code(PY, "python"), para("after")] }),
    ],
    [
      "wrapping a block in a quote",
      () => editor.commands.setTextSelection(blockAt(0) + 2) && editor.commands.setBlockquote(),
    ],
    [
      "two steps in one transaction",
      () =>
        editor.view.dispatch(
          editor.state.tr.insertText("var y;\n", blockAt(1) + 1).insertText("more ", 2),
        ),
    ],
  ];

  it.each(edits)("%s, then undone and redone", (_name, edit) => {
    mount(para("before"), code(JS, "javascript"), para("between"), code(PY, "python"), para("end"));
    edit();
    expect(painted()).toEqual(fromScratch());
    editor.commands.undo();
    expect(painted()).toEqual(fromScratch());
    editor.commands.redo();
    expect(painted()).toEqual(fromScratch());
  });

  it("colours something, so the comparisons above are not between two empties", () => {
    mount(code(JS, "javascript"));
    expect(painted().some((d) => d.endsWith("hljs-keyword"))).toBe(true);
  });
});

describe("what an edit costs", () => {
  it("a caret move highlights nothing and keeps the same set", () => {
    mount(para("before"), code(JS, "javascript"), code(PY));
    const highlight = vi.spyOn(lowlight, "highlight");
    const auto = vi.spyOn(lowlight, "highlightAuto");
    const set = setOf(editor.state);
    editor.commands.setTextSelection(blockAt(0) + 3);
    editor.commands.setTextSelection(2);
    expect(setOf(editor.state)).toBe(set);
    expect(highlight).not.toHaveBeenCalled();
    expect(auto).not.toHaveBeenCalled();
  });

  it("typing in a paragraph highlights nothing", () => {
    mount(para("before"), code(JS, "javascript"), code(PY));
    const highlight = vi.spyOn(lowlight, "highlight");
    const auto = vi.spyOn(lowlight, "highlightAuto");
    type(2, "a");
    expect(highlight).not.toHaveBeenCalled();
    expect(auto).not.toHaveBeenCalled();
  });

  it("a block that only moved is not highlighted again", () => {
    mount(para("before"), code(JS, "javascript"), code(PY));
    const highlight = vi.spyOn(lowlight, "highlight");
    const auto = vi.spyOn(lowlight, "highlightAuto");
    editor.commands.insertContentAt(0, para("new first"));
    editor.commands.insertContentAt(blockAt(0), para("right above"));
    expect(highlight).not.toHaveBeenCalled();
    expect(auto).not.toHaveBeenCalled();
    expect(painted()).toEqual(fromScratch());
  });

  it("typing in one block highlights that block only", () => {
    mount(code(JS, "javascript"), para("between"), code(PY, "python"), code(JS, "javascript"));
    const highlight = vi.spyOn(lowlight, "highlight");
    type(blockAt(1) + 1, "x");
    expect(highlight.mock.calls).toEqual([["python", `x${PY}`]]);
  });
});

describe("auto-detected blocks", () => {
  it("keep their language while typed in, and are detected once after the pause", () => {
    mount(code(JS), code(PY));
    const language = lowlight.highlightAuto(JS).data!.language!;
    const auto = vi.spyOn(lowlight, "highlightAuto");
    const highlight = vi.spyOn(lowlight, "highlight");

    type(blockAt(0) + 1, "a");
    vi.advanceTimersByTime(CODE_REDETECT_DELAY_MS - 1);
    type(blockAt(0) + 1, "b");
    vi.advanceTimersByTime(CODE_REDETECT_DELAY_MS - 1);
    expect(auto).not.toHaveBeenCalled();
    expect(highlight.mock.calls.at(-1)).toEqual([language, `ba${JS}`]);

    vi.advanceTimersByTime(1);
    expect(auto.mock.calls).toEqual([[`ba${JS}`]]);
    vi.advanceTimersByTime(CODE_REDETECT_DELAY_MS * 4);
    expect(auto).toHaveBeenCalledTimes(1);
    expect(painted()).toEqual(fromScratch());
  });

  it("take on the new language once the pause ends", () => {
    mount(code(JS));
    editor.view.dispatch(editor.state.tr.insertText(PY, 1, 1 + JS.length));
    vi.advanceTimersByTime(CODE_REDETECT_DELAY_MS);
    expect(painted()).toEqual(fromScratch());
  });

  it("are still detected after typing moves on to a paragraph", () => {
    mount(code(JS), para("after"));
    const auto = vi.spyOn(lowlight, "highlightAuto");
    type(1, "a");
    type(editor.state.doc.content.size - 1, "z");
    vi.advanceTimersByTime(CODE_REDETECT_DELAY_MS);
    expect(auto.mock.calls).toEqual([[`a${JS}`]]);
  });

  it("are detected at once when they are new: a replaced document", () => {
    mount(para("before"));
    editor.commands.setContent({ type: "doc", content: [code(PY)] });
    expect(painted()).toEqual(fromScratch());
    expect(painted().length).toBeGreaterThan(0);
  });

  it("are not detected after they stop being code", () => {
    mount(code(JS));
    type(1, "a");
    const auto = vi.spyOn(lowlight, "highlightAuto");
    editor.commands.setTextSelection(2);
    editor.commands.setParagraph();
    vi.advanceTimersByTime(CODE_REDETECT_DELAY_MS);
    expect(auto).not.toHaveBeenCalled();
    expect(painted()).toEqual([]);
  });

  it("are recoloured without marking the document changed or adding an undo step", () => {
    mount(code(JS));
    type(1, "a");
    const updates = vi.fn();
    editor.on("update", updates);
    const doc = editor.state.doc;
    vi.advanceTimersByTime(CODE_REDETECT_DELAY_MS);
    expect(updates).not.toHaveBeenCalled();
    expect(editor.state.doc).toBe(doc);
    editor.commands.undo();
    expect(editor.state.doc.textContent).toBe(JS);
  });

  it("wait while an IME composition is running", () => {
    mount(code(JS));
    let composing = true;
    Object.defineProperty(editor.view, "composing", { get: () => composing });
    type(1, "a");
    const auto = vi.spyOn(lowlight, "highlightAuto");
    vi.advanceTimersByTime(CODE_REDETECT_DELAY_MS * 3);
    expect(auto).not.toHaveBeenCalled();
    composing = false;
    vi.advanceTimersByTime(CODE_REDETECT_DELAY_MS);
    expect(auto).toHaveBeenCalledTimes(1);
  });

  it("leave no timer behind a destroyed editor", () => {
    mount(code(JS));
    type(1, "a");
    const auto = vi.spyOn(lowlight, "highlightAuto");
    editor.destroy();
    vi.advanceTimersByTime(CODE_REDETECT_DELAY_MS * 2);
    expect(auto).not.toHaveBeenCalled();
  });
});

describe("a grammar that arrives late", () => {
  const grammar = () => ({ name: "edshout", contains: [{ className: "keyword", begin: "shout" }] });

  it("colours every block waiting for it once the editor is repainted", () => {
    mount(code("shout hello", "edshout"), para("between"), code("shout again", "edshout"));
    lowlight.register({ edshout: grammar });
    refreshCodeBlockDecorations(editor);
    expect(painted()).toEqual(["1-6 hljs-keyword", "23-28 hljs-keyword"]);
  });

  it("repaints without reporting an update, moving the caret or costing an undo", () => {
    mount(code("shout hello", "edshout"));
    type(12, "!");
    editor.commands.setTextSelection(4);
    const updates = vi.fn();
    editor.on("update", updates);
    const doc = editor.state.doc;
    lowlight.register({ edshout: grammar });
    refreshCodeBlockDecorations(editor);
    expect(updates).not.toHaveBeenCalled();
    expect(editor.state.doc.eq(doc)).toBe(true);
    expect(editor.state.selection.from).toBe(4);
    editor.commands.undo();
    expect(editor.state.doc.textContent).toBe("shout hello");
  });

  it("repaints a readonly editor, whose document lock refuses every change", () => {
    const stored = createStoredDocument({
      editable: () => false,
      onRefused: () => {},
      onLockChange: () => {},
    });
    editor = new Editor({
      element: document.body.appendChild(document.createElement("div")),
      editable: false,
      extensions: [
        StarterKit.configure({ codeBlock: false, trailingNode: false }),
        CodeBlockHighlight,
        stored.lockExtension(Extension, Plugin),
      ],
      ...stored.options(JSON.stringify({ type: "doc", content: [code("murmur hello", "edlate")] })),
    });
    // Another grammar may colour it by detection until then.
    expect(painted()).not.toContain("1-7 hljs-keyword");
    lowlight.register({
      edlate: () => ({ name: "edlate", contains: [{ className: "keyword", begin: "murmur" }] }),
    });
    refreshCodeBlockDecorations(editor);
    expect(painted()).toEqual(["1-7 hljs-keyword"]);
  });
});
