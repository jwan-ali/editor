/**
 * What a paste or a keystroke puts in the document must be storable, or the host
 * cannot save it.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { Editor, type JSONContent } from "@tiptap/core";
import { createClientExtensions } from "./extensions";
import { repairPastedSlice } from "./paste-guard";
import { hasSafeContentAttributes } from "./safe-content";

vi.mock("@ja/ui", () => ({ claimEscape: () => {} }));

// The first load of the extension graph is a transform-cache cost, not a test's.
beforeAll(async () => {
  await createClientExtensions();
}, 120_000);

async function mount(content: JSONContent | string = ""): Promise<Editor> {
  return new Editor({
    element: document.createElement("div"),
    extensions: await createClientExtensions(),
    editorProps: { transformPasted: repairPastedSlice },
    content,
  });
}

const table = (attrs: Record<string, unknown>): JSONContent => ({
  type: "doc",
  content: [
    {
      type: "table",
      content: [
        {
          type: "tableRow",
          content: [{ type: "tableCell", attrs, content: [{ type: "paragraph" }] }],
        },
      ],
    },
  ],
});

describe("repairPastedSlice", () => {
  it.each([
    [{ colspan: 1_000 }, { colspan: 256 }],
    [{ colspan: 0 }, { colspan: 1 }],
    [{ rowspan: "7" }, { rowspan: 1 }],
    [{ colwidth: ["0;position:fixed"] }, { colwidth: null }],
  ])("repairs a cell carrying %j", async (bad, good) => {
    const editor = await mount(table(bad));
    const slice = repairPastedSlice(editor.state.doc.slice(0, editor.state.doc.content.size));
    const cell = slice.content.firstChild!.firstChild!.firstChild!;
    expect(cell.attrs).toMatchObject(good);
    editor.destroy();
  });

  it("returns a sound slice untouched", async () => {
    const editor = await mount(table({ colspan: 2, colwidth: [120, 0] }));
    const slice = editor.state.doc.slice(0, editor.state.doc.content.size);
    expect(repairPastedSlice(slice)).toBe(slice);
    editor.destroy();
  });
});

describe("a forged data-pm-slice", () => {
  const forged = (context: unknown[]) =>
    `<span data-pm-slice="0 0 ${JSON.stringify(context).replaceAll('"', "&quot;")}">x</span>`;
  const list = (attrs: object) => ["orderedList", attrs, "listItem", null, "paragraph", null];

  it.each([
    [["heading", { textAlign: "x;position:fixed" }], { textAlign: null }],
    [["heading", { level: "1 onclick=x" }], { level: 1 }],
    [["heading", { level: 7 }], { level: 1 }],
    [list({ start: '1" x="' }), { start: 1 }],
    [list({ type: "<script>" }), { type: null }],
  ])("is repaired: %j", async (context, kept) => {
    const editor = await mount();
    editor.view.pasteHTML(forged(context));
    const json = editor.getJSON();
    expect(json.content?.[0]?.type).toBe(context[0]);
    expect(json.content?.[0]?.attrs).toMatchObject(kept);
    expect(hasSafeContentAttributes(json)).toBe(true);
    editor.destroy();
  });

  it.each([
    ["<x>", false],
    ["false", false],
    ["true", true],
    [1, false],
    [true, true],
  ])("stores a task item's checked %j as %j", async (checked, kept) => {
    const editor = await mount();
    editor.view.pasteHTML(forged(["taskList", null, "taskItem", { checked }, "paragraph", null]));
    expect(editor.state.doc.firstChild?.firstChild?.attrs).toEqual({ checked: kept });
    editor.destroy();
  });

  it.each([
    ['<h3 style="text-align: center">x</h3>', { level: 3, textAlign: "center" }],
    ['<ol start="4" type="a"><li>x</li></ol>', { start: 4, type: "a" }],
  ])("leaves ordinary markup alone: %s", async (html, kept) => {
    const editor = await mount();
    editor.view.pasteHTML(html);
    expect(editor.getJSON().content?.[0]?.attrs).toMatchObject(kept);
    editor.destroy();
  });
});

describe("pasted link attributes", () => {
  it.each([
    'class="btn btn-primary"',
    'target="win" rel="opener"',
    'target="_blank" rel="nofollow"',
    'rel="a b c d e f g h i j"',
  ])("leave the document storable: %s", async (attributes) => {
    const editor = await mount();
    editor.view.pasteHTML(`<p><a href="https://e.example/" ${attributes}>x</a></p>`);
    expect(editor.getHTML()).toContain("https://e.example/");
    expect(hasSafeContentAttributes(editor.getJSON())).toBe(true);
    editor.destroy();
  });

  it("keep a `target` and `rel` that are safe", async () => {
    const editor = await mount();
    editor.view.pasteHTML('<p><a href="/a" target="_self" rel="nofollow">x</a></p>');
    expect(editor.getHTML()).toContain('target="_self" rel="nofollow"');
    editor.destroy();
  });
});

describe("typed image syntax", () => {
  async function type(markdown: string): Promise<JSONContent> {
    const editor = await mount();
    editor.commands.insertContent(markdown.slice(0, -1));
    const { from } = editor.state.selection;
    editor.view.someProp("handleTextInput", (handle) =>
      handle(editor.view, from, from, markdown.slice(-1), () => editor.state.tr),
    );
    const json = editor.getJSON();
    editor.destroy();
    return json;
  }

  it.each(["//e.example/a.png", "javascript:x", "data:image/svg+xml,x"])(
    "makes no image from %s",
    async (src) => {
      const json = await type(`![a](${src})`);
      expect(JSON.stringify(json)).not.toContain('"image"');
      expect(hasSafeContentAttributes(json)).toBe(true);
    },
  );

  it("still makes an image from a storable source", async () => {
    expect(JSON.stringify(await type("![a](/uploads/a.png)"))).toContain('"image"');
  });
});

describe("pasted code language", () => {
  const language = (editor: Editor) => editor.getJSON().content?.[0]?.attrs?.language;

  it.each([
    ["{r}", null],
    ["a".repeat(65), null],
    ["js", "js"],
  ])("from HTML: %s", async (pasted, kept) => {
    const editor = await mount();
    editor.view.pasteHTML(`<pre><code class="language-${pasted}">x</code></pre>`);
    expect(language(editor)).toBe(kept);
    expect(hasSafeContentAttributes(editor.getJSON())).toBe(true);
    editor.destroy();
  });

  it.each([
    ["x ed-panel", "plaintext"],
    ["typescript", "typescript"],
  ])("from VS Code: %s", async (mode, kept) => {
    const editor = await mount();
    const data: Record<string, string> = {
      "text/plain": "x",
      "vscode-editor-data": JSON.stringify({ mode }),
    };
    const event = { clipboardData: { getData: (type: string) => data[type] ?? "" } };
    editor.view.someProp("handlePaste", (handle) =>
      handle(editor.view, event as never, editor.state.doc.slice(0, 0)),
    );
    expect(language(editor)).toBe(kept);
    editor.destroy();
  });

  it("from a slice no parser saw", async () => {
    const editor = await mount({
      type: "doc",
      content: [
        { type: "codeBlock", attrs: { language: "{r}" }, content: [{ type: "text", text: "x" }] },
      ],
    });
    const slice = repairPastedSlice(editor.state.doc.slice(0, editor.state.doc.content.size));
    expect(slice.content.firstChild!.attrs.language).toBeNull();
    editor.destroy();
  });
});
