// The real, mounted editor inside the kit's overlays: who holds focus, and who takes Escape.
import type { Editor as TiptapEditor } from "@tiptap/core";
import { flushSync, mount, unmount } from "svelte";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import DialogHost from "./testing/DialogHost.svelte";
import TaskModalHost from "./testing/TaskModalHost.svelte";
import type { EditorHandle } from "./types";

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

const hello = JSON.stringify({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "hello world" }] }],
});

const liveEditor = () =>
  (document.querySelector(".tiptap") as (HTMLElement & { editor: TiptapEditor }) | null)?.editor;

/** Past the frame in which tiptap's deferred `focus` lands, and what it could race. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 100));

const press = (key: string) => {
  (document.activeElement ?? document.body).dispatchEvent(
    new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
  );
  flushSync();
};

async function openDialog({ late = false } = {}) {
  let ready = false;
  const onclose = vi.fn();
  const host = mount(DialogHost, {
    target: document.body,
    props: { initialValue: hello, onready: () => (ready = true), onclose, late },
  });
  closers.push(() => unmount(host));
  if (late) {
    await settle();
    host.showEditor();
    flushSync();
  }
  await vi.waitFor(() => expect(ready).toBe(true), { timeout: 20_000 });
  await settle();
  const editor = liveEditor()!;
  const button = (name: string) =>
    document.querySelector<HTMLButtonElement>(`.ed-bubble button[aria-label="${name}"]`);
  return {
    host,
    editor,
    onclose,
    button,
    /** Selects "hello" and goes into its bubble with Shift+F10, as a keyboard user does, then
     * on to the named button. */
    async reach(name: string) {
      editor.view.focus();
      editor.commands.setTextSelection({ from: 1, to: 6 });
      flushSync();
      editor.view.dom.dispatchEvent(
        new KeyboardEvent("keydown", { key: "F10", shiftKey: true, bubbles: true }),
      );
      await vi.waitFor(() => expect(document.activeElement?.closest(".ed-bubble")).toBeTruthy());
      button(name)!.focus();
      await settle();
      expect(document.activeElement).toBe(button(name));
      return button(name)!;
    },
  };
}

describe("a bubble action run from the keyboard", () => {
  /** A key press on a focused button is a `click` while the button holds focus. */
  const activate = (button: HTMLButtonElement) => {
    button.click();
    flushSync();
  };

  const answer = () => document.querySelector('input[aria-label="Answer"]');

  for (const name of ["Ask", "Ask later"]) {
    it(`leaves focus in the dialog it opens, and gets it back (${name})`, async () => {
      const m = await openDialog();
      activate(await m.reach(name));
      await vi.waitFor(() => expect(m.host.isAsking()).toBe(true));
      await settle();
      const dialog = answer()!.closest('[role="dialog"]')!;
      expect(dialog.contains(document.activeElement)).toBe(true);
      press("Escape");
      await vi.waitFor(() => expect(m.host.isAsking()).toBe(false));
      await settle();
      expect(document.activeElement).toBe(m.editor.view.dom);
      expect(m.editor.state.selection).toMatchObject({ from: 1, to: 6 });
    });
  }

  it("keeps focus on the button when the action fails", async () => {
    const m = await openDialog();
    const button = await m.reach("Fail");
    activate(button);
    await settle();
    expect(document.activeElement).toBe(button);
  });

  it("keeps focus on a button whose menu stays open", async () => {
    const m = await openDialog();
    const button = await m.reach("Keep");
    activate(button);
    await settle();
    expect(document.activeElement).toBe(button);
  });

  it("takes no focus for a press made while focus is elsewhere", async () => {
    const m = await openDialog();
    const button = await m.reach("Fail");
    const close = document.querySelector<HTMLButtonElement>(".modal-close")!;
    close.focus();
    await settle();
    expect(button.isConnected).toBe(true);
    button.click();
    await settle();
    expect(document.activeElement).toBe(close);
  });
});

describe("Escape with a tooltip showing, in a kit Dialog", () => {
  // Which `document` listener is older depends on what mounted first, so both orders.
  for (const late of [false, true]) {
    const when = late ? "after the dialog" : "with the dialog";

    it(`dismisses the tip first, and closes the dialog next (editor mounted ${when})`, async () => {
      const m = await openDialog({ late });
      document.querySelector<HTMLButtonElement>('button[aria-label="Bold"]')!.focus();
      await vi.waitFor(() => expect(document.querySelector(".ed-tip")).not.toBeNull());
      press("Escape");
      await settle();
      expect(document.querySelector(".ed-tip")).toBeNull();
      expect(m.onclose).not.toHaveBeenCalled();
      press("Escape");
      await vi.waitFor(() => expect(m.onclose).toHaveBeenCalledTimes(1));
    });
  }
});

describe("a draft in a kit TaskModal", () => {
  it("survives minimizing when the app keeps it, as the README shows", async () => {
    let handle: EditorHandle | undefined;
    const host = mount(TaskModalHost, {
      target: document.body,
      props: { initialValue: hello, onready: (ready: EditorHandle) => (handle = ready) },
    });
    closers.push(() => unmount(host));
    await vi.waitFor(() => expect(handle).toBeDefined(), { timeout: 20_000 });
    await settle();
    const first = liveEditor()!;
    first.commands.insertContentAt(1, "kept ");
    // At once: the pending `onchange` has to run as the editor unmounts.
    press("Escape");
    await vi.waitFor(() => expect(first.isDestroyed).toBe(true), { timeout: 5000 });
    handle = undefined;
    const icon = await vi.waitFor(() => {
      const found = document.querySelector<HTMLButtonElement>(".minimized-task-icon");
      expect(found).not.toBeNull();
      return found!;
    });
    icon.click();
    flushSync();
    await vi.waitFor(() => expect(handle).toBeDefined(), { timeout: 20_000 });
    expect(handle!.getValue()).toContain("kept hello world");
  });
});
