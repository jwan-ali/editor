/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { getSchema, type JSONContent } from "@tiptap/core";
import { createClientExtensions, createImportExtensions } from "./extensions";
import { wireEditorInstance } from "./mount-editor";
import { markdownToPageContent } from "./server/to-json";
import { schemaFault } from "./stored-document";
import type { EditorHandle } from "./types";

// A real editor through the real mount: what a host saves after it loads.

const teardowns: (() => void)[] = [];
beforeAll(async () => {
  await createClientExtensions({ withSlash: true });
}, 200_000);
afterEach(() => {
  for (const teardown of teardowns.splice(0)) teardown();
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

async function mount(initialValue = "", readonly = false) {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  const containerEl = document.createElement("div");
  document.body.appendChild(containerEl);
  const noop = () => {};
  const quiet = () => new Proxy({}, { get: () => noop }) as never;
  const onContentError = vi.fn<(message: string) => void>();
  const onUpdate = vi.fn<(markdown: string) => void>();
  const onLockChange = vi.fn<(locked: boolean) => void>();
  let fns!: EditorHandle;
  const instance = await wireEditorInstance({
    initialValue,
    getSurface: () => ({}),
    getReadonly: () => readonly,
    getDisabled: () => false,
    getMenus: () => ({ enabled: false }) as never,
    containerEl,
    wrapEl: containerEl,
    panel: quiet(),
    bubble: quiet(),
    toolbar: quiet(),
    find: quiet(),
    onImageFiles: noop,
    isAlive: () => true,
    getOnChange: () => () => onUpdate(fns.getMarkdown()),
    getOnContentError: () => onContentError,
    onLockChange,
    onReady: (ready) => (fns = ready),
    showImageStatus: noop,
  });
  teardowns.push(instance!.teardown);
  return { editor: instance!.editor, fns, onContentError, onUpdate, onLockChange };
}

const text = (value: string, ...marks: object[]) => ({
  type: "text",
  text: value,
  ...(marks.length ? { marks } : {}),
});
const para = (...content: object[]) => ({
  type: "paragraph",
  ...(content.length ? { content } : {}),
});
const doc = (...content: object[]) => JSON.stringify({ type: "doc", content });
const item = (type: string, attrs?: object) => ({ type, attrs, content: [para()] });
const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve));

describe("what saves as ''", () => {
  it.each(["", "   ", doc(para()), '{"type":"doc"}', '{"type":"doc","content":[]}'])(
    "an empty document: %j",
    async (stored) => {
      const { fns, onContentError } = await mount(stored);
      expect(fns.getValue()).toBe("");
      expect(onContentError).not.toHaveBeenCalled();
    },
  );

  const cell = item("tableCell");
  it.each<[string, object[]]>([
    ["table", [{ type: "table", content: [{ type: "tableRow", content: [cell, cell] }] }]],
    ["heading", [{ type: "heading", attrs: { level: 2 } }]],
    ["bullet list", [{ type: "bulletList", content: [item("listItem")] }]],
    ["checked task", [{ type: "taskList", content: [item("taskItem", { checked: true })] }]],
    ["code block", [{ type: "codeBlock", attrs: { language: "js" } }]],
    ["quote", [{ type: "blockquote", content: [para()] }]],
    ["centred paragraph", [{ type: "paragraph", attrs: { textAlign: "center" } }]],
    ["two blank lines", [para(), para()]],
  ])("but not an empty %s, which survives save and reload", async (_, content) => {
    const { fns } = await mount(doc(...content));
    const saved = fns.getValue();
    expect(saved).not.toBe("");
    expect((await mount(saved)).fns.getValue()).toBe(saved);
  });
});

// Every node, mark and attribute. The editor's own output must never lock it.
const marks = [
  { type: "bold" },
  { type: "italic" },
  { type: "strike" },
  { type: "underline" },
  { type: "code" },
  { type: "textStyle", attrs: { color: "#ff0000" } },
  { type: "highlight", attrs: { color: "#00ff00" } },
  { type: "link", attrs: { href: "https://x.test/a", title: "t", target: "_self" } },
];
const tableCell = (type: string, attrs: object) => ({ type, attrs, content: [para(text("c"))] });
const EVERYTHING = doc(
  { type: "heading", attrs: { level: 3, textAlign: "right" }, content: [text("h")] },
  para(...marks.map((mark) => text("m ", mark)), { type: "hardBreak" }, text("end")),
  { type: "image", attrs: { src: "/i.png", alt: "a", title: "t", width: 100, height: 50 } },
  { type: "blockquote", content: [para(text("q"))] },
  { type: "bulletList", content: [item("listItem")] },
  { type: "orderedList", attrs: { start: 5, type: "a" }, content: [item("listItem")] },
  { type: "taskList", content: [item("taskItem", { checked: true })] },
  { type: "codeBlock", attrs: { language: "js" }, content: [text("x\n\ny")] },
  { type: "horizontalRule" },
  {
    type: "table",
    content: [
      {
        type: "tableRow",
        content: [tableCell("tableHeader", { colspan: 2, colwidth: [120, 80], align: "center" })],
      },
      {
        type: "tableRow",
        // The header's widths: `setValue` copies a column's width to every row.
        content: [
          tableCell("tableCell", { colwidth: [120] }),
          tableCell("tableCell", { colwidth: [80] }),
        ],
      },
    ],
  },
);

describe("a document that loads", () => {
  it("saves the same string it was saved as", async () => {
    const first = await mount(EVERYTHING);
    const saved = first.fns.getValue();
    const second = await mount(saved);
    expect(second.fns.getValue()).toBe(saved);
    second.fns.setValue(saved);
    expect(second.fns.getValue()).toBe(saved);
    expect(first.onContentError).not.toHaveBeenCalled();
    expect(second.onContentError).not.toHaveBeenCalled();
    expect(second.editor.isEditable).toBe(true);
  });

  it("includes what the markdown importer writes", async () => {
    const imported = await markdownToPageContent(
      [
        "# T",
        "**b** _i_ ~~s~~ `c` ==h== ++u++ [l](/a 't') ![i](/i.png 't')",
        "> q",
        "3. three",
        "- [x] done",
        "```js\nx\n```",
        "| a | b |\n|:-:|--:|\n| 1 |   |",
        "---",
      ].join("\n\n"),
    );
    const schema = getSchema(await createImportExtensions());
    expect(schemaFault(JSON.parse(imported) as JSONContent, schema)).toBeNull();
    const { fns, onContentError } = await mount(imported);
    expect(onContentError).not.toHaveBeenCalled();
    expect(fns.getValue()).not.toBe("");
  });

  it("is not refused for an unknown field that holds nothing", async () => {
    const { fns, onContentError } = await mount(
      doc({ type: "paragraph", attrs: { indent: null }, content: [text("x")] }),
    );
    expect(onContentError).not.toHaveBeenCalled();
    expect(fns.getValue()).toContain('"x"');
  });
});

const REFUSED: [string, string][] = [
  ["not JSON", "# Title"],
  ["not a document", "{}"],
  ["an unknown node", doc(para(text("keep")), { type: "callout", content: [para()] })],
  ["an unknown mark", doc(para(text("x", { type: "superscript" })))],
  ["an unknown node attribute", doc({ type: "paragraph", attrs: { indent: 3 } })],
  ["an unknown mark attribute", doc(para(text("x", { type: "bold", attrs: { weight: 900 } })))],
  ["an unknown top-level key", '{"type":"doc","version":2,"content":[{"type":"paragraph"}]}'],
  ["an unknown key on a bare document", '{"type":"doc","version":2}'],
  ["text on a block", doc({ type: "paragraph", text: "lost" })],
  ["a paragraph in a list", doc({ type: "bulletList", content: [para(text("loose"))] })],
  ["text in the document", doc(text("loose"))],
  ["an empty quote", doc({ type: "blockquote" })],
  ["content that is no list", '{"type":"doc","content":5}'],
];

describe.each(REFUSED)("a stored string with %s", (_, stored) => {
  it.each(["at mount", "through setValue"])("is kept and locks the editor %s", async (via) => {
    const atMount = via === "at mount";
    const { editor, fns, onContentError, onUpdate, onLockChange } = await mount(
      atMount ? stored : doc(para(text("PREVIOUS"))),
    );
    if (!atMount) fns.setValue(stored);

    expect(fns.getValue()).toBe(stored);
    expect(editor.getText()).toBe("");
    expect(editor.isEditable).toBe(false);
    expect(editor.view.dom.getAttribute("aria-readonly")).toBe("true");
    expect(onContentError).toHaveBeenCalledTimes(1);
    expect(onLockChange).toHaveBeenLastCalledWith(true);

    editor.commands.insertContent("typed");
    editor.commands.undo();
    await nextFrame();
    expect(editor.getText()).toBe("");
    expect(fns.getValue()).toBe(stored);
    expect(onUpdate).not.toHaveBeenCalled();
  });
});

describe("leaving the lock", () => {
  it.each(["", doc(para(text("next")))])("setValue(%j) unlocks", async (next) => {
    const { editor, fns, onLockChange } = await mount("# Title");
    fns.setValue(next);
    expect(editor.isEditable).toBe(true);
    expect(editor.view.dom.hasAttribute("aria-readonly")).toBe(false);
    expect(onLockChange).toHaveBeenLastCalledWith(false);
    editor.commands.insertContent("typed ");
    expect(fns.getValue()).toContain("typed");
  });

  it("leaves a readonly editor readonly", async () => {
    const { editor, fns } = await mount("# Title", true);
    expect(fns.getValue()).toBe("# Title");
    fns.setValue(doc(para(text("next"))));
    expect(editor.isEditable).toBe(false);
    expect(editor.view.dom.getAttribute("aria-readonly")).toBe("true");
  });

  it("cannot be undone back into the document the refusal replaced", async () => {
    const { editor, fns } = await mount(doc(para(text("first"))));
    editor.commands.insertContent("edit ");
    fns.setValue("# Title");
    fns.setValue(doc(para(text("next"))));
    editor.commands.undo();
    expect(editor.getText()).toBe("next");
  });
});
