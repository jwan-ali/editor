// Escape, then Tab, leaves a code block or a table, on the real editor in the kit's Dialog.
import type { Editor as TiptapEditor } from "@tiptap/core";
import { flushSync, mount, unmount } from "svelte";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import DialogHost from "./testing/DialogHost.svelte";

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
  document.body.innerHTML = "";
});

// happy-dom cannot run the kit's transitions, so ask for reduced motion, which skips them.
beforeAll(() => {
  const real = window.matchMedia.bind(window);
  vi.stubGlobal("matchMedia", (query: string) => {
    const list = real(query);
    if (!query.includes("prefers-reduced-motion")) return list;
    Object.defineProperty(list, "matches", { get: () => true });
    return list;
  });
});

const paragraph = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });
const docOf = (node: object) =>
  JSON.stringify({ type: "doc", content: [node, paragraph("after")] });
const codeBlock = docOf({ type: "codeBlock", content: [{ type: "text", text: "a = 1" }] });
const table = docOf({
  type: "table",
  content: [{ type: "tableRow", content: [{ type: "tableCell", content: [paragraph("a")] }] }],
});

async function open(initialValue: string) {
  let ready = false;
  const onclose = vi.fn();
  const host = mount(DialogHost, {
    target: document.body,
    props: { initialValue, onready: () => (ready = true), onclose },
  });
  closers.push(() => unmount(host));
  await vi.waitFor(() => expect(ready).toBe(true), { timeout: 20_000 });
  const editor = (document.querySelector(".tiptap") as HTMLElement & { editor: TiptapEditor })
    .editor;
  editor.view.focus();
  // Inside the first block: the code block's text, or the table's only cell.
  editor.commands.setTextSelection(editor.state.doc.firstChild!.type.name === "table" ? 4 : 1);
  flushSync();
  return {
    editor,
    onclose,
    /** Returns whether the editor kept the key from the browser. */
    press(key: string, init: KeyboardEventInit = {}) {
      const event = new KeyboardEvent("keydown", {
        key,
        bubbles: true,
        cancelable: true,
        ...init,
      });
      editor.view.dom.dispatchEvent(event);
      flushSync();
      return event.defaultPrevented;
    },
  };
}

describe.each([
  ["a code block", codeBlock],
  ["a table", table],
])("Tab in %s", (_name, initialValue) => {
  it("belongs to the editor until Escape hands the next one to the browser", async () => {
    const m = await open(initialValue);
    expect(m.press("Tab")).toBe(true);

    m.press("Escape");
    const before = m.editor.getJSON();
    expect(m.press("Tab")).toBe(false);
    expect(m.editor.getJSON()).toEqual(before);
    // For one press only.
    expect(m.press("Tab")).toBe(true);
  });

  it("takes Shift+Tab the same way", async () => {
    const m = await open(initialValue);
    m.press("Escape");
    m.press("Shift", { shiftKey: true });
    expect(m.press("Tab", { shiftKey: true })).toBe(false);
  });

  it("is the editor's again after any other key, a press or a blur", async () => {
    const m = await open(initialValue);
    m.press("Escape");
    m.press("a");
    expect(m.press("Tab")).toBe(true);

    m.press("Escape");
    m.editor.view.dom.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    expect(m.press("Tab")).toBe(true);

    m.press("Escape");
    m.editor.view.dom.dispatchEvent(new FocusEvent("blur"));
    expect(m.press("Tab")).toBe(true);
  });

  it("keeps a dialog around the editor open for one Escape, not two", async () => {
    const m = await open(initialValue);
    m.press("Escape");
    expect(m.onclose).not.toHaveBeenCalled();
    m.press("Escape");
    await vi.waitFor(() => expect(m.onclose).toHaveBeenCalled());
  });
});

// The highlighting code supplies Tab indentation and the language menu, and a block can be
// typed into any document, so what the document holds at mount must not decide it.
describe("the visible hint", () => {
  const hint = (editor: TiptapEditor) => {
    const id = editor.view.dom.getAttribute("aria-describedby")!.split(" ").at(-1)!;
    return document.getElementById(id)!;
  };

  it.each([
    ["a code block", codeBlock],
    ["a table", table],
  ])("shows once %s has kept a Tab, and goes on Escape", async (_, stored) => {
    const m = await open(stored);
    m.editor.commands.focus("start");
    expect(hint(m.editor).hidden).toBe(true);
    m.press("Tab");
    await vi.waitFor(() => expect(hint(m.editor).hidden).toBe(false));
    m.press("Escape");
    await vi.waitFor(() => expect(hint(m.editor).hidden).toBe(true));
  });

  it("stays hidden where Tab already leaves", async () => {
    const m = await open(codeBlock);
    m.editor.commands.focus("end");
    m.press("Tab");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(hint(m.editor).hidden).toBe(true);
  });
});

describe("a code block added to a short document that had none", () => {
  it("indents on Tab and has its language menu", async () => {
    const short = JSON.stringify({
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: "x" }] }],
    });
    const m = await open(short);
    m.editor.chain().focus().setCodeBlock().run();
    await vi.waitFor(() =>
      expect(m.editor.view.dom.querySelector(".code-lang-btn")).not.toBeNull(),
    );
    const before = m.editor.state.doc.textContent.length;
    m.press("Tab");
    expect(m.editor.state.doc.textContent.length).toBeGreaterThan(before);
  });
});

// The browser's next stop after the text can be a frame inside it, where the caret has not moved.
describe("Tab on a code block's frame", () => {
  it("leaves the document alone, with the caret in a table", async () => {
    const both = JSON.parse(table) as { content: object[] };
    both.content.push((JSON.parse(codeBlock) as { content: object[] }).content[0]!);
    const m = await open(JSON.stringify(both));
    const frame = await vi.waitFor(() => {
      const pre = m.editor.view.dom.querySelector('pre[tabindex="0"]');
      expect(pre).not.toBeNull();
      return pre!;
    });
    const before = m.editor.getJSON();
    const event = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
    frame.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
    expect(m.editor.getJSON()).toEqual(before);
  });
});

describe("outside a code block or a table", () => {
  it("leaves Escape to the dialog at once", async () => {
    const m = await open(docOf(paragraph("plain")));
    m.press("Escape");
    await vi.waitFor(() => expect(m.onclose).toHaveBeenCalled());
  });
});
