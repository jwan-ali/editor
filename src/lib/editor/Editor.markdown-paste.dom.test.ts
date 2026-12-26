// The Markdown paste offer, on the real editor.
import type { Editor as TiptapEditor, JSONContent } from "@tiptap/core";
import { readFileSync } from "node:fs";
import { flushSync, mount, unmount } from "svelte";
import { afterEach, describe, expect, it, vi } from "vitest";
import ModeHost from "./testing/ModeHost.svelte";
import type { EditorHandle, EditorProps } from "./types";

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

const paragraph = (...text: string[]) => ({
  type: "paragraph",
  content: text.map((t) => ({ type: "text", text: t })),
});
const docOf = (...content: object[]) => JSON.stringify({ type: "doc", content });

async function open(initial: EditorProps = {}) {
  let handle: EditorHandle | undefined;
  const target = document.createElement("div");
  document.body.appendChild(target);
  const host = mount(ModeHost, {
    target,
    props: { initial: { ...initial, onready: (ready: EditorHandle) => (handle = ready) } },
  });
  await vi.waitFor(() => expect(handle).toBeDefined(), { timeout: 20_000 });
  flushSync();
  closers.push(async () => {
    await unmount(host);
    target.remove();
  });
  const surface = target.querySelector(".tiptap") as HTMLElement & { editor: TiptapEditor };
  const editor = surface.editor;
  const offer = () => target.querySelector<HTMLElement>(".ed-mdoffer");
  const buttons = () => [...(offer()?.querySelectorAll("button") ?? [])];
  return {
    handle: handle!,
    target,
    surface,
    editor,
    offer,
    set(patch: EditorProps) {
      host.set(patch);
      flushSync();
    },
    paste(text: string, data: Record<string, string> = {}) {
      const all: Record<string, string> = { "text/plain": text, ...data };
      const clipboardData = {
        types: Object.keys(all),
        files: [],
        items: [],
        getData: (type: string) => all[type] ?? "",
      };
      editor.view.pasteText(text, { clipboardData, preventDefault() {} } as never);
      flushSync();
    },
    press(element: Element, key: string, init: KeyboardEventInit = {}) {
      const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
      element.dispatchEvent(event);
      flushSync();
      return event;
    },
    convert() {
      buttons()[0]!.click();
      flushSync();
    },
    dismiss() {
      buttons()[1]!.click();
      flushSync();
    },
    announced: () =>
      [...target.querySelectorAll('[aria-live="polite"]')].map((el) => el.textContent).join(""),
    doc: () => editor.getJSON().content!,
  };
}

/** Every node type and mark type in the document, in order. */
function kinds(nodes: JSONContent[]): string[] {
  return nodes.flatMap((node) => [
    node.type!,
    ...(node.marks ?? []).map((mark) => mark.type),
    ...kinds(node.content ?? []),
  ]);
}

const NOTES = "# Title\n\nSome **bold** and a [link](https://example.com).\n\n- one\n- two";

describe("a plain-text paste that looks like Markdown", () => {
  it("stays as typed and is offered a conversion", async () => {
    const m = await open();
    m.paste(NOTES);
    expect(m.editor.getText()).toContain("# Title");
    expect(m.editor.getText()).toContain("**bold**");
    expect(m.offer()!.textContent).toContain("Looks like Markdown");
    await vi.waitFor(() => expect(m.announced()).toContain("Shift+F10"));
  });

  it("converts to what it says, as one undo step", async () => {
    const m = await open();
    m.paste(NOTES);
    const literal = m.doc();
    m.convert();
    expect(m.offer()).toBeNull();
    const converted = kinds(m.doc());
    expect(converted).toEqual(
      expect.arrayContaining(["heading", "bold", "link", "bulletList", "listItem"]),
    );
    expect(m.editor.getText()).not.toContain("**");
    await vi.waitFor(() => expect(m.announced()).toContain("Converted"));

    m.editor.commands.undo();
    expect(m.doc()).toEqual(literal);
    m.editor.commands.undo();
    expect(m.editor.getText().trim()).toBe("");
  });

  it("joins a single line into the sentence it was pasted into", async () => {
    const m = await open({ initialValue: docOf(paragraph("Say  now")) });
    m.editor.commands.setTextSelection(5);
    m.paste("**this**");
    m.convert();
    expect(m.handle.getMarkdown()).toBe("Say **this** now");
  });

  it("replaces only the paste among other blocks", async () => {
    const m = await open({ initialValue: docOf(paragraph("before"), paragraph("after")) });
    m.editor.commands.setTextSelection(m.editor.state.doc.child(0).nodeSize - 1);
    m.paste("\n## Mid\n\ntext");
    m.convert();
    expect(m.handle.getMarkdown()).toMatch(/^before[\s\S]*## Mid\n\ntext\n\nafter$/);
  });

  it("keeps lines the paste showed as lines", async () => {
    const m = await open();
    m.paste("**a**\nb");
    m.convert();
    expect(kinds(m.doc())).toContain("hardBreak");
  });

  it("converts inside a list item without breaking the document", async () => {
    const list = {
      type: "bulletList",
      content: [{ type: "listItem", content: [paragraph("item ")] }],
    };
    const m = await open({ initialValue: docOf(list) });
    m.editor.commands.setTextSelection(8);
    m.paste("- a\n- b");
    m.convert();
    expect(() => m.editor.state.doc.check()).not.toThrow();
    expect(m.editor.getText()).toContain("item");
    expect(m.editor.getText()).not.toContain("- a");
  });

  it("replaces a code block that came from a Markdown file in VS Code", async () => {
    const m = await open();
    m.paste(NOTES, {
      "text/html": "<div>x</div>",
      "vscode-editor-data": JSON.stringify({ mode: "markdown" }),
    });
    expect(kinds(m.doc())).toContain("codeBlock");
    m.convert();
    expect(kinds(m.doc())).toContain("heading");
    expect(kinds(m.doc())).not.toContain("codeBlock");
  });

  it("applies the same checks as a paste to what it builds", async () => {
    const m = await open();
    m.paste(
      [
        "# h",
        "[a](javascript:alert(1)) [b](&#106;avascript:alert(1)) [c](data:text/html,x)",
        "![d](data:image/png;base64,AAAA) ![e](javascript:alert(1))",
        "<img src=x onerror=alert(1)><script>alert(1)</script>",
        '<table><tr><td colspan="999999">t</td></tr></table>',
        "",
        '```"><img src=x>',
        "code",
        "```",
        ">",
        "1. ",
      ].join("\n"),
    );
    m.convert();
    expect(() => m.editor.state.doc.check()).not.toThrow();
    const json = JSON.stringify(m.doc());
    expect(json).not.toMatch(/"(href|src)":"(javascript|data):/i);
    expect(json).not.toContain("999999");
    expect(json).not.toContain('"language":"\\"');
    expect(kinds(m.doc())).toContain("heading");
  });

  it("keeps the cells a row has beyond its header", async () => {
    const m = await open();
    m.paste("| a |\n|---|\n| one | two |");
    m.convert();
    expect(() => m.editor.state.doc.check()).not.toThrow();
    expect(m.editor.getText()).toContain("two");
    expect(kinds(m.doc()).filter((kind) => kind === "tableHeader")).toHaveLength(2);
  });

  // The schema takes neither as the parser hands them over.
  it.each([
    ["bold around code", "**`x`**", "x"],
    ["italic and strikethrough around code", "*see `x`* ~~`y`~~", "see x y"],
    ["code in a heading", "# The `x` prop", "The x prop"],
  ])("converts %s", async (_name, text, shown) => {
    const m = await open();
    m.paste(`${text}\n\n**end**`);
    m.convert();
    expect(() => m.editor.state.doc.check()).not.toThrow();
    expect(m.editor.getText()).toContain(shown);
    expect(m.editor.getText()).not.toContain("`");
    expect(kinds(m.doc())).toContain("code");
  });

  it("keeps a link over the code style it cannot share text with", async () => {
    const m = await open();
    m.paste("see [`x`](https://example.com) and **[`y`](https://example.org)**");
    m.convert();
    const [, x, , y] = m.doc()[0]!.content as JSONContent[];
    const marks = (node: JSONContent) => node.marks!.map((mark) => mark.type).sort();
    expect([x!.text, marks(x!), x!.marks![0]!.attrs!.href]).toEqual([
      "x",
      ["link"],
      "https://example.com",
    ]);
    expect([y!.text, marks(y!)]).toEqual(["y", ["bold", "link"]]);
  });

  it.each([
    ["in a sentence", "see ![b](https://e.com/b.png) here"],
    ["in a heading", "# ![b](https://e.com/b.png) Title"],
    ["in a table", "| a |\n|---|\n| ![b](https://e.com/b.png) |"],
    ["as a linked badge", "[![b](https://e.com/b.png)](https://e.com)"],
    ["alone in a list item", "- ![b](https://e.com/b.png)\n- two"],
  ])("converts an image %s", async (_name, text) => {
    const m = await open();
    m.paste(`${text}\n\n**end**`);
    m.convert();
    expect(() => m.editor.state.doc.check()).not.toThrow();
    expect(kinds(m.doc())).toContain("image");
    expect(m.editor.getText()).not.toContain("![");
  });

  // Real files: each one mixes the constructs above.
  it.each(["README.md", "docs/editor.md", "docs/details/editor-keyboard.md"])(
    "converts this repo's %s",
    async (file) => {
      const m = await open();
      m.paste(readFileSync(file, "utf8"));
      m.convert();
      expect(() => m.editor.state.doc.check()).not.toThrow();
      expect(kinds(m.doc())).toEqual(expect.arrayContaining(["heading", "table", "link"]));
      expect(m.offer()).toBeNull();
    },
  );

  it("says so in the box when it cannot, and leaves the text", async () => {
    const m = await open();
    m.paste(NOTES);
    const literal = m.doc();
    vi.spyOn(m.editor.markdown!, "parse").mockImplementation(() => {
      throw new Error("boom");
    });
    m.convert();
    expect(m.doc()).toEqual(literal);
    expect(m.offer()!.textContent).toContain("could not be converted");
    expect(m.offer()!.querySelectorAll("button")).toHaveLength(1);
    m.offer()!.querySelector("button")!.click();
    flushSync();
    expect(m.offer()).toBeNull();
  });

  it("keeps tags it does not know as text", async () => {
    const m = await open();
    m.paste("**x** List<String> and <T>");
    m.convert();
    expect(m.editor.getText()).toBe("x List<String> and <T>");
  });
});

describe("the offer goes away", () => {
  it("once the person types", async () => {
    const m = await open();
    m.paste(NOTES);
    m.editor.commands.insertContent("x");
    flushSync();
    expect(m.offer()).toBeNull();
  });

  it("once the caret moves", async () => {
    const m = await open();
    m.paste(NOTES);
    m.editor.commands.setTextSelection(1);
    flushSync();
    expect(m.offer()).toBeNull();
  });

  it("on a press or a focus move elsewhere", async () => {
    const m = await open();
    m.paste(NOTES);
    document.body.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    flushSync();
    expect(m.offer()).toBeNull();

    m.paste(NOTES);
    const outside = document.body.appendChild(document.createElement("button"));
    outside.focus();
    flushSync();
    expect(m.offer()).toBeNull();
    outside.remove();
  });

  it("when dismissed, leaving the text", async () => {
    const m = await open();
    m.paste(NOTES);
    const literal = m.doc();
    m.dismiss();
    expect(m.offer()).toBeNull();
    expect(m.doc()).toEqual(literal);
  });

  it("when the document is replaced or locked", async () => {
    const m = await open();
    m.paste(NOTES);
    m.handle.setValue(docOf(paragraph("other")));
    flushSync();
    expect(m.offer()).toBeNull();

    m.paste(NOTES);
    m.set({ readonly: true });
    expect(m.offer()).toBeNull();
  });
});

describe("no offer", () => {
  it.each([
    ["ordinary text", "just a sentence with 2 * 3 * 4 and __init__", {}],
    ["a paste with a formatted version", "**bold**", { "text/html": "<b>bold</b>" }],
    ["code from VS Code", "# comment", { "vscode-editor-data": '{"mode":"python"}' }],
  ])("for %s", async (_name, text, data) => {
    const m = await open();
    m.paste(text, data);
    expect(m.offer()).toBeNull();
  });

  it("for a paste into a code block or inline code", async () => {
    const code = { type: "codeBlock", content: [{ type: "text", text: "x" }] };
    const inline = {
      type: "paragraph",
      content: [{ type: "text", text: "code", marks: [{ type: "code" }] }],
    };
    const m = await open({ initialValue: docOf(code, inline) });
    m.editor.commands.setTextSelection(2);
    m.paste("**bold**");
    expect(m.offer()).toBeNull();
    m.editor.commands.setTextSelection(6);
    m.paste("**bold**");
    expect(m.offer()).toBeNull();
  });
});

describe("the keyboard", () => {
  it("reaches Convert with Shift+F10 and converts", async () => {
    const m = await open();
    m.editor.commands.focus();
    m.paste(NOTES);
    const event = m.press(m.surface, "F10", { shiftKey: true });
    expect(event.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(m.offer()!.querySelector("button"));
  });

  it("dismisses with Escape from the text, keeping the press from a dialog", async () => {
    const m = await open();
    m.paste(NOTES);
    const event = m.press(m.surface, "Escape");
    expect(event.defaultPrevented).toBe(true);
    expect(m.offer()).toBeNull();
  });
});

describe("placement", () => {
  // happy-dom lays nothing out, so the rects are given.
  async function docked(editorRect: DOMRect, toolbarBottom = 50) {
    const m = await open();
    const host = m.surface.parentElement!;
    const rect = vi.spyOn(host, "getBoundingClientRect").mockReturnValue(editorRect);
    const toolbar = m.target.querySelector<HTMLElement>('[role="toolbar"]')!;
    vi.spyOn(toolbar, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, toolbarBottom - 40, 600, 40),
    );
    m.paste(NOTES);
    const at = () => [m.offer()!.style.left, m.offer()!.style.top];
    const hidden = () => m.offer()!.classList.contains("ed-bubble--unmeasured");
    return { m, host, rect, at, hidden };
  }

  it("docks at the top right of the text, under the toolbar", async () => {
    const { at, hidden } = await docked(new DOMRect(0, 50, 600, 400));
    expect(hidden()).toBe(false);
    expect(at()).toEqual(["592px", "54px"]);
  });

  it("stays under the toolbar on a page scrolled past the top of the text", async () => {
    const { at } = await docked(new DOMRect(0, -300, 600, 900), 90);
    expect(at()).toEqual(["592px", "94px"]);
  });

  it("drops its label in a narrow editor, unless it has a failure to report", async () => {
    const { m } = await docked(new DOMRect(0, 50, 354, 400));
    expect(m.offer()!.hasAttribute("data-narrow")).toBe(true);
    expect(m.offer()!.getAttribute("aria-label")).toBe("Looks like Markdown");
    expect(m.offer()!.hasAttribute("data-failed")).toBe(false);
    vi.spyOn(m.editor.markdown!, "parse").mockImplementation(() => {
      throw new Error("boom");
    });
    m.convert();
    expect(m.offer()!.hasAttribute("data-failed")).toBe(true);
  });

  it("keeps its label in a wide one", async () => {
    const { m } = await docked(new DOMRect(0, 50, 600, 400));
    expect(m.offer()!.hasAttribute("data-narrow")).toBe(false);
  });

  it("leaves the scrollbar free, and hides with the editor", async () => {
    const { host, rect, at, hidden } = await docked(new DOMRect(0, 50, 600, 400));
    Object.defineProperty(host, "clientWidth", { value: 585, configurable: true });
    window.dispatchEvent(new Event("resize"));
    await vi.waitFor(() => expect(at()[0]).toBe("577px"));
    rect.mockReturnValue(new DOMRect(0, -900, 600, 400));
    window.dispatchEvent(new Event("resize"));
    await vi.waitFor(() => expect(hidden()).toBe(true));
  });
});

describe("scrolling to look over the paste", () => {
  function press(target: Element, init: Record<string, unknown>) {
    const event = new PointerEvent("pointerdown", { bubbles: true, pointerType: "mouse" });
    for (const [key, value] of Object.entries(init)) {
      Object.defineProperty(event, key, { value });
    }
    target.dispatchEvent(event);
    flushSync();
  }

  it("keeps the offer through a swipe and a scrollbar drag, not a tap or a press", async () => {
    const m = await open();
    m.paste(NOTES);
    const scroller = m.surface.parentElement!;
    Object.defineProperties(scroller, {
      clientWidth: { value: 585, configurable: true },
      clientHeight: { value: 400, configurable: true },
      scrollHeight: { value: 900, configurable: true },
    });
    press(m.surface, { pointerType: "touch" });
    press(scroller, { offsetX: 590, offsetY: 20 });
    // Chromium then focuses the wrapper.
    m.target.querySelector<HTMLElement>(".tiptap-wrap")!.focus();
    flushSync();
    expect(m.offer()).not.toBeNull();
    press(scroller, { offsetX: 100, offsetY: 20 });
    expect(m.offer()).toBeNull();

    m.paste(NOTES);
    document.body.click();
    flushSync();
    expect(m.offer()).toBeNull();
  });
});

describe("labels", () => {
  it("replaces the offer's words", async () => {
    const m = await open({ labels: { markdownOffer: { message: "Markdown?", convert: "Ja" } } });
    m.paste(NOTES);
    expect(m.offer()!.textContent).toContain("Markdown?");
    expect(m.offer()!.querySelector("button")!.textContent!.trim()).toBe("Ja");
  });
});
