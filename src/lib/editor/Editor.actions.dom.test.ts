// A host's own actions on the real, mounted editor.
import type { Editor as TiptapEditor } from "@tiptap/core";
import { flushSync, mount, unmount } from "svelte";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ContextMenuAction } from "./menu-actions";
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

describe("a link whose URL is refused", () => {
  const linked = (href: string) =>
    JSON.stringify({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "hello", marks: [{ type: "link", attrs: { href } }] }],
        },
      ],
    });

  /** Opens the link bubble, with a plain action and a `needsSafeHref` one that record `href`. */
  async function onLink(href: string, readonly: boolean) {
    const seen = { run: [] as unknown[], pressed: [] as unknown[] };
    const m = await open({
      initialValue: linked(href),
      readonly,
      actions: [
        {
          id: "plain",
          label: "Plain",
          menu: "link",
          showInReadonly: true,
          run: (ctx) => void seen.run.push(ctx.href),
          pressed: (ctx) => (seen.pressed.push(ctx.href), false),
        },
        {
          id: "guarded",
          label: "Guarded",
          menu: "link",
          showInReadonly: true,
          needsSafeHref: true,
          run: () => true,
        },
      ],
    });
    const show = async () => {
      if (readonly) {
        const anchor = m.editor.view.dom.querySelector("a")!;
        for (const type of ["mousedown", "mouseup", "click"])
          anchor.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true }));
      } else {
        m.editor.commands.focus();
        m.editor.commands.setTextSelection(3);
        const key = { key: "ContextMenu", bubbles: true, cancelable: true };
        m.editor.view.dom.dispatchEvent(new KeyboardEvent("keydown", key));
      }
      await vi.waitFor(() => expect(m.button("Plain")).not.toBeNull());
    };
    await show();
    const disabled = () => ["Open", "Copy URL", "Guarded"].map((name) => m.button(name)!.disabled);
    return { m, seen, show, disabled };
  }

  const refused = ["javascript:alert(1)", "file:///c:/x", "\\\\server\\share"];

  it.each(refused.flatMap((href) => [[href, true] as const, [href, false] as const]))(
    "disables the URL actions and hands none over: %s, readonly %s",
    async (href, readonly) => {
      const { m, seen, disabled } = await onLink(href, readonly);
      expect(disabled()).toEqual([true, true, true]);
      expect(document.querySelector(".ed-linkcard-url")!.textContent!.trim()).toBe(href);
      expect(document.querySelector(".ed-linkcard-url a")).toBeNull();
      m.button("Plain")!.click();
      await vi.waitFor(() => expect(seen.run).toEqual([""]));
      expect(new Set(seen.pressed)).toEqual(new Set([""]));
    },
  );

  it("stays so after the Edit form closes", async () => {
    const { m, seen, show, disabled } = await onLink("javascript:alert(1)", false);
    m.button("Edit")!.click();
    let input: HTMLInputElement | undefined;
    await vi.waitFor(() => {
      input = [...document.querySelectorAll<HTMLInputElement>(".ed-bubble input")].find(
        (field) => field.value === "javascript:alert(1)",
      );
      expect(input).toBeDefined();
    });
    seen.pressed.length = 0;
    input!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    flushSync();
    await show();
    expect(disabled()).toEqual([true, true, true]);
    expect(seen.pressed.length).toBeGreaterThan(0);
    expect(new Set(seen.pressed)).toEqual(new Set([""]));
  });

  it.each([true, false])("leaves an ordinary link alone, readonly %s", async (readonly) => {
    const href = "https://example.com/";
    const { m, seen, disabled } = await onLink(href, readonly);
    expect(disabled()).toEqual([false, false, false]);
    m.button("Plain")!.click();
    await vi.waitFor(() => expect(seen.run).toEqual([href]));
  });
});
