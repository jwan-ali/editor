// A host's own actions on the real, mounted editor.
import type { Editor as TiptapEditor } from "@tiptap/core";
import { flushSync, mount, unmount } from "svelte";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ContextMenuAction } from "./editor-menus";
import ModeHost from "./testing/ModeHost.svelte";
import type { EditorProps } from "./types";

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

const hello = JSON.stringify({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "hello world" }] }],
});

async function open(initial: EditorProps) {
  let ready = false;
  const target = document.createElement("div");
  document.body.appendChild(target);
  const host = mount(ModeHost, {
    target,
    props: {
      initial: { initialValue: hello, ...initial, onready: () => (ready = true) },
    },
  });
  await vi.waitFor(() => expect(ready).toBe(true), { timeout: 20_000 });
  flushSync();
  closers.push(async () => {
    await unmount(host);
    target.remove();
  });
  const editor = (target.querySelector(".tiptap") as HTMLElement & { editor: TiptapEditor }).editor;
  return {
    editor,
    /** Selects "hello", which opens the text bubble. */
    select() {
      editor.commands.focus();
      editor.commands.setTextSelection({ from: 1, to: 6 });
      flushSync();
    },
    button: (name: string) =>
      document.querySelector<HTMLButtonElement>(`.ed-bubble button[aria-label="${name}"]`),
    set(patch: EditorProps) {
      host.set(patch);
      flushSync();
    },
  };
}

const translate = (over: Partial<ContextMenuAction> = {}): ContextMenuAction => ({
  id: "translate",
  label: "Translate",
  menu: "text",
  run: () => true,
  ...over,
});

describe("the `actions` prop", () => {
  it("puts a button on this editor's bubble and runs it with the editor", async () => {
    const run = vi.fn(() => false);
    const m = await open({ actions: [translate({ run })] });
    m.select();
    await vi.waitFor(() => expect(m.button("Translate")).not.toBeNull());
    m.button("Translate")!.click();
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1));
    expect(run).toHaveBeenCalledWith(expect.objectContaining({ editor: m.editor, type: "text" }));
  });

  it("shows the label of an action without an icon", async () => {
    const m = await open({ actions: [translate()] });
    m.select();
    await vi.waitFor(() => expect(m.button("Translate")?.textContent?.trim()).toBe("Translate"));
    expect(m.button("Bold")!.textContent?.trim()).toBe("");
  });

  it("does not reach another editor", async () => {
    await open({ actions: [translate()] });
    const other = await open({});
    other.select();
    await vi.waitFor(() => expect(other.button("Bold")).not.toBeNull());
    expect(other.button("Translate")).toBeNull();
  });

  it("follows a new array while the bubble is open", async () => {
    const m = await open({});
    m.select();
    await vi.waitFor(() => expect(m.button("Bold")).not.toBeNull());
    expect(m.button("Translate")).toBeNull();
    m.set({ actions: [translate({ pressed: () => true })] });
    await vi.waitFor(() =>
      expect(m.button("Translate")?.getAttribute("aria-pressed")).toBe("true"),
    );
    m.set({ actions: [] });
    await vi.waitFor(() => expect(m.button("Translate")).toBeNull());
  });
});

describe("the other options", () => {
  it("shows the host's `placeholder`, and the translated hint in readonly", async () => {
    const m = await open({
      initialValue: "",
      placeholder: "Write a summary",
      labels: { emptyDocument: "Leer" },
    });
    const hint = () => m.editor.view.dom.querySelector("p")!.getAttribute("data-placeholder");
    expect(hint()).toBe("Write a summary");
    m.set({ placeholder: "Write a note" });
    await vi.waitFor(() => expect(hint()).toBe("Write a note"));
    m.set({ readonly: true });
    await vi.waitFor(() => expect(hint()).toBe("Leer"));
  });

  it("refuses an image over `maxImageBytes`, naming that limit", async () => {
    const uploadImage = vi.fn(async () => ({ url: "/never.png" }));
    const m = await open({ uploadImage, maxImageBytes: 1024 * 1024 });
    const file = new File([new Uint8Array(2 * 1024 * 1024)], "big.png", { type: "image/png" });
    const data = { files: [file], items: [], types: ["Files"], getData: () => "" };
    const event = Object.assign(new Event("paste", { bubbles: true, cancelable: true }), {
      clipboardData: data,
    });
    m.editor.view.dom.dispatchEvent(event);
    await vi.waitFor(() => expect(document.body.textContent).toContain("maximum 1 MB"));
    expect(uploadImage).not.toHaveBeenCalled();
  });
});
