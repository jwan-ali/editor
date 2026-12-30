/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { getSchema, type JSONContent } from "@tiptap/core";
import { Plugin } from "@tiptap/pm/state";
import { createClientExtensions, createImportExtensions } from "./extensions";
import { wireEditorInstance } from "./mount-editor";
import { markdownToPageContent } from "./server/to-json";
import { checkStoredContent } from "./content";
import { schemaFault } from "./load-check";
import type { EditorHandle } from "./types";
import { DEFAULT_MESSAGES } from "./messages";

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
    messages: DEFAULT_MESSAGES,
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
    onTabStuck: noop,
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

  it("is refused by checkStoredContent with the editor's message", async () => {
    const { onContentError } = await mount(stored);
    expect((await checkStoredContent(stored))?.message).toBe(onContentError.mock.calls[0]![0]);
  });
});

describe("checkStoredContent", () => {
  it.each([null, "", "  ", '{"type":"doc"}', '{"type":"doc","content":[]}'])(
    "passes the empty value %j",
    async (stored) => expect(await checkStoredContent(stored)).toBeNull(),
  );

  it("says what the schema refused", async () => {
    const refusal = await checkStoredContent(doc({ type: "callout" }));
    expect((refusal!.cause as Error).message).toMatch(/callout/);
  });

  it("loads a column width of null, which upstream's validator refuses", async () => {
    const attrs = { colspan: 2, colwidth: [120, null] };
    const cell = { type: "tableCell", attrs, content: [para()] };
    const table = { type: "table", content: [{ type: "tableRow", content: [cell] }] };
    expect(await checkStoredContent(doc(table))).toBeNull();
  });

  it("passes a table span the editor repairs on load", async () => {
    const cell = { type: "tableCell", attrs: { colspan: 5_000_000 }, content: [para()] };
    const table = { type: "table", content: [{ type: "tableRow", content: [cell] }] };
    expect(await checkStoredContent(doc(table))).toBeNull();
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

const table = (...rows: object[][]) => ({
  type: "table",
  content: rows.map((content) => ({ type: "tableRow", content })),
});
const cell = (value: string, attrs?: object) => ({
  type: "tableCell",
  attrs,
  content: [para(text(value))],
});
const bullet = (value: string) => ({ type: "listItem", content: [para(text(value))] });
const links = (json: string) => json.match(/"type":"link"/g)?.length ?? 0;

describe("plain text that looks like an address, through setValue", () => {
  it.each([
    ["a paragraph before another", doc(para(text("go to www.example.com")), para(text("b")))],
    ["a heading", doc({ type: "heading", content: [text("example.com")] }, para(text("b")))],
    ["a list", doc({ type: "bulletList", content: [bullet("www.a.com"), bullet("www.b.com")] })],
    ["a file name", doc(para(text("run install.sh")), para(text("b")))],
    ["a table with a row short", doc(table([cell("www.a.com"), cell("b")], [cell("www.c.com")]))],
    [
      "a table with a row span too long",
      doc(table([cell("www.a.com", { rowspan: 3 }), cell("www.b.com")], [cell("www.c.com")])),
    ],
    [
      "a table with uneven widths",
      doc(
        table([cell("www.a.com", { colwidth: [100] })], [cell("www.b.com", { colwidth: [300] })]),
      ),
    ],
  ])("stays text in %s", async (_, stored) => {
    const { fns } = await mount(doc(para(text("PREVIOUS"))));
    fns.setValue(stored);
    expect(links(fns.getValue())).toBe(0);
  });

  it("still becomes a link when typed afterwards", async () => {
    const { editor, fns } = await mount();
    fns.setValue(doc(para(text("a"))));
    editor.commands.focus("end");
    editor.commands.insertContent(" www.example.com ");
    expect(links(fns.getValue())).toBe(1);
  });
});

describe("an irregular table", () => {
  const shapes: [string, object][] = [
    ["a row short", table([cell("a"), cell("b")], [cell("c")])],
    ["a row span too long", table([cell("a", { rowspan: 5 }), cell("b")])],
    [
      "overlapping spans",
      table([cell("a"), cell("b", { rowspan: 2 })], [cell("c", { colspan: 2 })]),
    ],
    ["uneven widths", table([cell("a", { colwidth: [100] })], [cell("b", { colwidth: [300] })])],
    ["no cells", table([])],
  ];

  it.each(shapes)("with %s loads through setValue as it does at mount", async (_, shape) => {
    const stored = doc(shape);
    const atMount = (await mount(stored)).fns.getValue();
    const { fns } = await mount(doc(table([cell("previous")])));
    fns.setValue(stored);
    expect(fns.getValue()).toBe(atMount);
  });

  it("is still repaired once it is edited", async () => {
    const { editor, fns } = await mount();
    fns.setValue(doc(table([cell("a"), cell("b")], [cell("c")])));
    editor.commands.insertContentAt(4, "x");
    const rows = JSON.parse(fns.getValue()).content[0].content;
    expect(rows.map((row: { content: unknown[] }) => row.content.length)).toEqual([2, 2]);
  });
});

describe("a valid document that throws while setValue applies it", () => {
  const stored = doc(para(text("BOOM")));
  const boom = (textContent: string) => {
    if (textContent.includes("BOOM")) throw new Error("boom");
  };
  const failures: [string, Plugin][] = [
    [
      "before the editor takes it",
      new Plugin({ filterTransaction: (tr) => (boom(tr.doc.textContent), true) }),
    ],
    [
      "while it is drawn",
      new Plugin({ view: () => ({ update: (view) => boom(view.state.doc.textContent) }) }),
    ],
  ];

  it.each(failures)("is kept and locks the editor when it throws %s", async (_, plugin) => {
    const { editor, fns, onContentError, onUpdate } = await mount(doc(para(text("PREVIOUS"))));
    editor.registerPlugin(plugin);
    fns.setValue(stored);

    expect(fns.getValue()).toBe(stored);
    expect(editor.getText()).toBe("");
    expect(editor.isEditable).toBe(false);
    expect(onContentError).toHaveBeenCalledExactlyOnceWith(
      "Stored content could not be loaded — showing an empty, read-only document.",
    );
    editor.commands.undo();
    await nextFrame();
    expect(fns.getValue()).toBe(stored);
    expect(onUpdate).not.toHaveBeenCalled();

    fns.setValue(doc(para(text("next"))));
    expect(editor.isEditable).toBe(true);
    expect(editor.getText()).toBe("next");
  });

  // The highlighter reads `language` as a string, and the schema does not check the type.
  it("covers a code language that is not a string", async () => {
    const code = doc({ type: "codeBlock", attrs: { language: 5 }, content: [text("x")] });
    const { fns, onContentError } = await mount();
    fns.setValue(code);
    expect(fns.getValue()).toBe(code);
    expect(onContentError).toHaveBeenCalledTimes(1);
  });
});

describe("undo across setValue", () => {
  const A = doc(para(text("first of A")), para(text("middle of A")), para(text("last of A")));
  const B = doc(para(text("record B")));

  /** What the user did to A before the host opened B. */
  const before: [string, (editor: Awaited<ReturnType<typeof mount>>["editor"]) => void][] = [
    ["nothing", () => {}],
    ["typing", (editor) => editor.commands.insertContent("typed ")],
    ["deleting its first block", (editor) => editor.commands.deleteRange({ from: 0, to: 12 })],
    [
      "deleting its last block",
      (editor) => {
        const end = editor.state.doc.content.size;
        editor.commands.deleteRange({ from: end - 11, to: end });
      },
    ],
    [
      "an edit it then undid",
      (editor) => {
        editor.commands.insertContent("typed ");
        editor.commands.undo();
      },
    ],
  ];

  it.each(before)("cannot reach the previous document after %s", async (_, edit) => {
    const { editor, fns } = await mount(A);
    edit(editor);
    await nextFrame();
    fns.setValue(B);
    const loaded = fns.getValue();
    expect(editor.can().undo()).toBe(false);
    expect(editor.can().redo()).toBe(false);
    editor.commands.undo();
    editor.commands.redo();
    expect(fns.getValue()).toBe(loaded);
    expect(editor.getText()).toBe("record B");
  });

  it("still undoes what is typed after the load, and no further", async () => {
    const { editor, fns } = await mount(A);
    fns.setValue(B);
    editor.commands.focus("end");
    editor.commands.insertContent(" edited");
    editor.commands.undo();
    editor.commands.undo();
    expect(editor.getText()).toBe("record B");
    editor.commands.redo();
    expect(editor.getText()).toBe("record B edited");
  });

  it("keeps every plugin in its place", async () => {
    const { editor, fns } = await mount(A);
    const plugins = [...editor.state.plugins];
    fns.setValue(B);
    expect(editor.state.plugins).toEqual(plugins);
  });
});
