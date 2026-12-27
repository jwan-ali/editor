// The props a host may change on a mounted editor, on the real one.
import type { Editor as TiptapEditor } from "@tiptap/core";
import { flushSync, mount, unmount } from "svelte";
import { afterEach, describe, expect, it, vi } from "vitest";
import ModeHost from "./testing/ModeHost.svelte";
import type { EditorHandle, EditorProps } from "./types";

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

const paragraph = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });
const docOf = (...content: object[]) => JSON.stringify({ type: "doc", content });
const taskList = {
  type: "taskList",
  content: [{ type: "taskItem", attrs: { checked: false }, content: [paragraph("task")] }],
};
const codeBlock = { type: "codeBlock", content: [{ type: "text", text: "a = 1" }] };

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
  const surface = () => target.querySelector(".tiptap") as HTMLElement & { editor: TiptapEditor };
  return {
    handle: handle!,
    target,
    surface,
    editor: surface().editor,
    form: target.querySelector("form")!,
    wrap: () => target.querySelector(".tiptap-wrap")!,
    toolbar: () => target.querySelector('[role="toolbar"]'),
    set(patch: EditorProps) {
      host.set(patch);
      flushSync();
    },
    /** What the browser does while it collects the form's data. */
    formData() {
      const data = new FormData();
      const event = new Event("formdata", { bubbles: true });
      this.form.dispatchEvent(Object.assign(event, { formData: data }));
      return [...data.entries()];
    },
  };
}

describe("readonly, changed after mount", () => {
  it("switches the same editor both ways, keeping the undo history", async () => {
    const m = await open({ initialValue: docOf(paragraph("start")) });
    m.editor.commands.insertContent("typed ");
    const written = m.handle.getMarkdown();

    m.set({ readonly: true });
    expect(m.surface().editor).toBe(m.editor);
    expect(m.surface().getAttribute("contenteditable")).toBe("false");
    expect(m.surface().getAttribute("aria-readonly")).toBe("true");
    expect(m.surface().getAttribute("tabindex")).toBe("0");
    expect(m.wrap().classList.contains("tiptap-view")).toBe(true);
    expect(m.toolbar()).toBeNull();

    m.set({ readonly: false });
    expect(m.surface().getAttribute("contenteditable")).toBe("true");
    expect(m.surface().hasAttribute("aria-readonly")).toBe(false);
    expect(m.toolbar()).not.toBeNull();
    expect(m.handle.getMarkdown()).toBe(written);
    m.editor.commands.undo();
    expect(m.handle.getMarkdown()).toBe("start");
  });

  it("delivers the pending change before it locks", async () => {
    const onchange = vi.fn((editor: EditorHandle) => editor.getMarkdown());
    const m = await open({ onchange, changeDebounceMs: 5000 });
    m.editor.commands.insertContent("last words");
    expect(onchange).not.toHaveBeenCalled();
    m.set({ readonly: true });
    expect(onchange).toHaveBeenCalledTimes(1);
    expect(onchange).toHaveReturnedWith("last words");
  });

  it("disables task checkboxes while locked, and hands back enabled ones", async () => {
    const m = await open({ initialValue: docOf(taskList) });
    const box = () => m.target.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect(box().disabled).toBe(false);
    m.set({ readonly: true });
    expect(box().disabled).toBe(true);
    m.set({ readonly: false });
    expect(box().disabled).toBe(false);
  });

  it("changes the empty document's hint with the mode", async () => {
    const m = await open();
    const hint = () => m.surface().querySelector("p")!.getAttribute("data-placeholder");
    expect(hint()).toContain("/");
    m.set({ readonly: true });
    expect(hint()).toBe("Empty document");
    m.set({ readonly: false });
    expect(hint()).toContain("/");
  });

  it("offers the code block's language menu once it can be edited", async () => {
    const m = await open({ initialValue: docOf(codeBlock), readonly: true });
    const languageButton = () => m.target.querySelector(".tiptap button[aria-haspopup]");
    expect(languageButton()).toBeNull();
    m.set({ readonly: false });
    await vi.waitFor(() => expect(languageButton()).not.toBeNull());
  });
});

describe("disabled", () => {
  it("keeps the toolbar in view but inert, and takes the surface out of reach", async () => {
    const m = await open({ disabled: true, initialValue: docOf(paragraph("kept")) });
    expect(m.toolbar()!.hasAttribute("inert")).toBe(true);
    expect(m.toolbar()!.getAttribute("aria-disabled")).toBe("true");
    expect(m.toolbar()!.hasAttribute("aria-busy")).toBe(false);
    expect(m.wrap().classList.contains("is-disabled")).toBe(true);
    expect(m.surface().getAttribute("contenteditable")).toBe("false");
    expect(m.surface().getAttribute("aria-disabled")).toBe("true");
    expect(m.surface().hasAttribute("tabindex")).toBe(false);
    m.handle.focus();
    expect(document.activeElement).not.toBe(m.surface());

    m.set({ disabled: false });
    expect(m.toolbar()!.hasAttribute("inert")).toBe(false);
    expect(m.wrap().classList.contains("is-disabled")).toBe(false);
    expect(m.surface().getAttribute("contenteditable")).toBe("true");
    expect(m.surface().hasAttribute("aria-disabled")).toBe(false);
    m.handle.focus();
    await vi.waitFor(() => expect(document.activeElement).toBe(m.surface()));
  });

  it("stops a link from being followed", async () => {
    const link = {
      type: "paragraph",
      content: [
        {
          type: "text",
          text: "site",
          marks: [{ type: "link", attrs: { href: "https://example.org" } }],
        },
      ],
    };
    const m = await open({ disabled: true, initialValue: docOf(link) });
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    m.surface().querySelector("a")!.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
  });
});

describe("the surface's id and ARIA state", () => {
  it("are applied at mount and follow later changes", async () => {
    const m = await open({ id: "body", required: true, "aria-describedby": "body-hint" });
    expect(m.surface().id).toBe("body");
    expect(m.surface().getAttribute("aria-required")).toBe("true");
    // The host's description, then the module's: the shortcuts and how to Tab out.
    const described = () => m.surface().getAttribute("aria-describedby")!.split(" ");
    const read = (at: number) => m.target.querySelector(`[id="${described()[at]}"]`)?.textContent;
    const shortcuts = () => read(1);
    const hint = () => read(2);
    expect(described()[0]).toBe("body-hint");
    expect(shortcuts()).toBe(
      "Press Shift+F10 for actions on the selection, a link or an image. " +
        "In a table, press Alt+Shift+T for table actions.",
    );
    expect(hint()).toBe("Press Escape, then Tab, to move focus out of the text.");
    expect(m.surface().hasAttribute("aria-invalid")).toBe(false);

    m.set({ "aria-invalid": true, "aria-describedby": "body-err", required: false });
    expect(m.surface().getAttribute("aria-invalid")).toBe("true");
    expect(described()[0]).toBe("body-err");
    m.set({
      labels: { tabExitHint: "Esc, Tab", menuShortcutHint: "F10.", tableShortcutHint: "T." },
    });
    expect(hint()).toBe("Esc, Tab");
    expect(shortcuts()).toBe("F10. T.");
    // A shortcut that opens nothing is not named.
    m.set({ menus: { enabled: false } as never });
    expect(shortcuts()).toBe("");
    m.set({ readonly: true });
    expect(m.surface().getAttribute("aria-describedby")).toBe("body-err");
    m.set({ readonly: false });
    expect(m.surface().hasAttribute("aria-required")).toBe(false);

    m.set({ "aria-invalid": "false", "aria-labelledby": "body-label" });
    expect(m.surface().hasAttribute("aria-invalid")).toBe(false);
    expect(m.surface().getAttribute("aria-labelledby")).toBe("body-label");
    expect(m.surface().getAttribute("role")).toBe("textbox");
  });

  it("puts the host's class on the wrapper", async () => {
    const m = await open({ class: "wide tall" });
    expect([...m.wrap().classList]).toEqual(expect.arrayContaining(["wide", "tall"]));
  });
});

describe("name", () => {
  const written = docOf(paragraph("for the form"));

  it("adds the document to the form's data, under that name", async () => {
    const m = await open({ name: "body", initialValue: written });
    expect(m.formData()).toEqual([["body", m.handle.getValue()]]);
  });

  it("submits a refused document unchanged", async () => {
    const m = await open({ name: "body", initialValue: "not json", oncontenterror: () => {} });
    expect(m.formData()).toEqual([["body", "not json"]]);
    expect(m.handle.isEmpty()).toBe(false);
  });

  it("submits a readonly editor and leaves a disabled one out", async () => {
    const m = await open({ name: "body", readonly: true, initialValue: written });
    expect(m.formData()).toHaveLength(1);
    m.set({ disabled: true });
    expect(m.formData()).toEqual([]);
  });

  it("adds nothing without a name", async () => {
    const m = await open({ initialValue: written });
    expect(m.formData()).toEqual([]);
  });
});

describe("the handle", () => {
  it("reports an empty document and takes null to clear it", async () => {
    const m = await open({ initialValue: docOf(paragraph("text")) });
    expect(m.handle.isEmpty()).toBe(false);
    m.handle.setValue(null);
    expect(m.handle.isEmpty()).toBe(true);
    expect(m.handle.getValue()).toBe("");
  });
});
