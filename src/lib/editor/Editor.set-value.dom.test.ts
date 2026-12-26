// What `setValue` leaves behind of the document it replaces, on the real editor.
import type { Editor as TiptapEditor } from "@tiptap/core";
import { flushSync, mount, unmount } from "svelte";
import { afterEach, describe, expect, it, vi } from "vitest";
import ModeHost from "./testing/ModeHost.svelte";
import SetValueEffectHost from "./testing/SetValueEffectHost.svelte";
import type { EffectLog } from "./testing/effect-log";
import type { EditorHandle, EditorProps } from "./types";

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

const text = (value: string, marks?: object[]) => ({
  type: "text",
  text: value,
  ...(marks && { marks }),
});
const paragraph = (...content: object[]) => ({ type: "paragraph", content });
const docOf = (...content: object[]) => JSON.stringify({ type: "doc", content });
const linked = docOf(
  paragraph(
    text("see "),
    text("linkA", [{ type: "link", attrs: { href: "https://a.example/only-in-a" } }]),
  ),
);
const other = docOf(paragraph(text("document b")));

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
  const { editor } = target.querySelector(".tiptap") as HTMLElement & { editor: TiptapEditor };
  const dialog = (name: string) => target.querySelector(`[role="dialog"][aria-label="${name}"]`);
  const fields = () => [...target.querySelectorAll<HTMLInputElement>('[role="dialog"] input')];
  const press = (key: string, init: KeyboardEventInit = {}, on: Element = editor.view.dom) => {
    on.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }),
    );
    flushSync();
  };
  const type = (field: HTMLInputElement, value: string) => {
    field.value = value;
    field.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();
  };
  return { handle: handle!, target, editor, dialog, fields, press, type };
}

async function openLinkPanel(m: Awaited<ReturnType<typeof open>>) {
  m.press("k", { ctrlKey: true });
  await vi.waitFor(() => expect(m.dialog("Add or edit link")).not.toBeNull());
}

async function openLinkPreview(m: Awaited<ReturnType<typeof open>>) {
  m.editor.commands.setTextSelection(7);
  m.press("ContextMenu");
  await vi.waitFor(() => expect(m.dialog("Link preview")).not.toBeNull());
}

describe("setValue with link UI open", () => {
  it("closes the toolbar's link panel", async () => {
    const m = await open({ initialValue: linked });
    m.editor.commands.setTextSelection({ from: 1, to: 4 });
    await openLinkPanel(m);
    m.handle.setValue(other);
    flushSync();
    expect(m.dialog("Add or edit link")).toBeNull();
    expect(m.handle.getMarkdown()).toBe("document b");
  });

  it("closes the link preview", async () => {
    const m = await open({ initialValue: linked });
    await openLinkPreview(m);
    m.handle.setValue(other);
    flushSync();
    expect(m.dialog("Link preview")).toBeNull();
  });

  it("closes the preview's edit form", async () => {
    const m = await open({ initialValue: linked });
    await openLinkPreview(m);
    m.target.querySelector<HTMLButtonElement>('button[aria-label="Edit"]')!.click();
    await vi.waitFor(() => expect(m.dialog("Edit link")).not.toBeNull());
    m.handle.setValue(other);
    flushSync();
    expect(m.dialog("Edit link")).toBeNull();
  });

  it("does not carry a cancelled draft into the new document", async () => {
    const m = await open({ initialValue: docOf(paragraph(text("aaaa"))) });
    m.editor.commands.setTextSelection(3);
    await openLinkPanel(m);
    const [label, url] = m.fields();
    m.type(label!, "label from a");
    m.type(url!, "https://a.example/draft");
    m.press("Escape", {}, url!);
    expect(m.dialog("Add or edit link")).toBeNull();

    m.handle.setValue(docOf(paragraph(text("bbbb"))));
    // The same position: the draft is matched by it.
    m.editor.commands.setTextSelection(3);
    await openLinkPanel(m);
    expect(m.fields().map((field) => field.value)).toEqual(["", ""]);
  });

  it("keeps the find bar open", async () => {
    const m = await open({ initialValue: linked });
    m.press("f", { ctrlKey: true });
    await vi.waitFor(() => expect(m.dialog("Find and replace")).not.toBeNull());
    m.handle.setValue(other);
    flushSync();
    expect(m.dialog("Find and replace")).not.toBeNull();
  });
});

describe("setValue called from a host's $effect", () => {
  it("subscribes the effect to neither the error handler's state nor the props", async () => {
    const log: EffectLog = { runs: 0, errors: [] };
    const target = document.createElement("div");
    document.body.appendChild(target);
    const host = mount(SetValueEffectHost, { target, props: { log } });
    closers.push(async () => {
      await unmount(host);
      target.remove();
    });
    await vi.waitFor(() => expect(log.runs).toBe(1), { timeout: 20_000 });

    flushSync(() => host.load("not json"));
    expect(log).toMatchObject({ runs: 2, errors: [expect.stringContaining("not valid JSON")] });
    flushSync(() => host.setReadonly(true));
    flushSync(() => host.setReadonly(false));
    expect(log.runs).toBe(2);
  });
});

describe("the toolbar at mount", () => {
  it("shows the block type and alignment at the caret", async () => {
    const heading = {
      type: "heading",
      attrs: { level: 2, textAlign: "center" },
      content: [text("Title")],
    };
    const m = await open({ initialValue: docOf(heading) });
    expect(m.target.querySelector('[aria-label="Block type: Heading 2"]')).not.toBeNull();
    expect(m.target.querySelector('[aria-label="Align text: Align center"]')).not.toBeNull();
  });
});
