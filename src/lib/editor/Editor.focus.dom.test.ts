// `onfocus`, `onblur`, `autofocus` and `data-*` on the real, mounted editor.
import type { Editor as TiptapEditor } from "@tiptap/core";
import { flushSync, mount, unmount } from "svelte";
import { afterEach, describe, expect, it, vi } from "vitest";
import ModeHost from "./testing/ModeHost.svelte";
import { FOCUS_SETTLE_MS } from "./state/focus-within";
import type { EditorHandle, EditorProps } from "./types";

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

const settle = () => new Promise((resolve) => setTimeout(resolve, FOCUS_SETTLE_MS * 2));

function outsideButton() {
  const button = document.body.appendChild(document.createElement("button"));
  closers.push(async () => button.remove());
  return button;
}

async function open(initial: EditorProps = {}, beforeReady?: () => void) {
  let handle: EditorHandle | undefined;
  const target = document.body.appendChild(document.createElement("div"));
  const host = mount(ModeHost, {
    target,
    props: { initial: { ...initial, onready: (value) => (handle = value) } },
  });
  beforeReady?.();
  await vi.waitFor(() => expect(handle).toBeDefined(), { timeout: 20_000 });
  flushSync();
  let mounted = true;
  const close = async () => {
    if (!mounted) return;
    mounted = false;
    await unmount(host);
    target.remove();
  };
  closers.push(close);
  const surface = target.querySelector(".tiptap") as HTMLElement & { editor: TiptapEditor };
  return {
    target,
    surface,
    editor: surface.editor,
    handle: handle!,
    wrap: target.querySelector(".tiptap-wrap") as HTMLElement,
    close,
    set(patch: EditorProps) {
      host.set(patch);
      flushSync();
    },
  };
}

/** A toolbar control that takes focus: the first one, Undo, starts disabled. */
function focusBold(target: HTMLElement) {
  const button = target.querySelector<HTMLButtonElement>('[role="toolbar"] [aria-label^="Bold"]')!;
  button.focus();
  expect(document.activeElement).toBe(button);
  return button;
}

describe("onfocus and onblur", () => {
  it("are called once as focus enters and leaves, with the handle", async () => {
    const onfocus = vi.fn();
    const onblur = vi.fn();
    const m = await open({ onfocus, onblur });
    const outside = outsideButton();
    m.surface.focus();
    expect(onfocus).toHaveBeenCalledExactlyOnceWith(m.handle);
    outside.focus();
    expect(onblur).toHaveBeenCalledExactlyOnceWith(m.handle);
    await settle();
    expect(onfocus).toHaveBeenCalledTimes(1);
    expect(onblur).toHaveBeenCalledTimes(1);
  });

  it("do not count a move between the text and the toolbar as leaving", async () => {
    const onfocus = vi.fn();
    const onblur = vi.fn();
    const m = await open({ onfocus, onblur });
    m.surface.focus();
    focusBold(m.target);
    m.surface.focus();
    await settle();
    expect(onfocus).toHaveBeenCalledTimes(1);
    expect(onblur).not.toHaveBeenCalled();
  });

  it("call onblur when focus drops to nothing", async () => {
    const onblur = vi.fn();
    const m = await open({ onblur });
    m.surface.focus();
    m.surface.blur();
    await vi.waitFor(() => expect(onblur).toHaveBeenCalledTimes(1));
  });

  it("do not call onblur for focus that is handed straight back", async () => {
    const onblur = vi.fn();
    const m = await open({ onblur });
    m.surface.focus();
    m.surface.blur();
    m.surface.focus();
    await settle();
    expect(onblur).not.toHaveBeenCalled();
  });

  it("deliver a waiting onchange before onblur", async () => {
    const calls: string[] = [];
    const m = await open({
      changeDebounceMs: 10_000,
      onchange: () => calls.push("change"),
      onblur: () => calls.push("blur"),
    });
    const outside = outsideButton();
    m.surface.focus();
    m.editor.commands.insertContent("typed");
    expect(calls).toEqual([]);
    outside.focus();
    expect(calls).toEqual(["change", "blur"]);
  });

  it("do not call onblur on unmount", async () => {
    const onblur = vi.fn();
    const m = await open({ onblur });
    m.surface.focus();
    await m.close();
    await settle();
    expect(onblur).not.toHaveBeenCalled();
  });

  it("contain a handler that throws", async () => {
    const onblur = vi.fn();
    const m = await open({
      onfocus: () => {
        throw new Error("host");
      },
      onblur,
    });
    const outside = outsideButton();
    m.surface.focus();
    outside.focus();
    expect(onblur).toHaveBeenCalledTimes(1);
  });
});

describe("autofocus", () => {
  const focused = (m: Awaited<ReturnType<typeof open>>) => m.wrap.contains(document.activeElement);

  it("focuses the editor once it has loaded", async () => {
    const onfocus = vi.fn();
    const m = await open({ autofocus: true, onfocus });
    await vi.waitFor(() => expect(focused(m)).toBe(true));
    await vi.waitFor(() => expect(onfocus).toHaveBeenCalledTimes(1));
  });

  it("does not take focus from something the user moved to meanwhile", async () => {
    const outside = outsideButton();
    const m = await open({ autofocus: true }, () => outside.focus());
    await settle();
    expect(focused(m)).toBe(false);
    expect(document.activeElement).toBe(outside);
  });

  it("does nothing when disabled", async () => {
    const m = await open({ autofocus: true, disabled: true });
    await settle();
    expect(focused(m)).toBe(false);
  });
});

describe("data attributes", () => {
  it("go on the outer element and follow their values", async () => {
    const m = await open({ "data-testid": "body", "data-state": "new" });
    expect(m.wrap.getAttribute("data-testid")).toBe("body");
    m.set({ "data-state": "saved" });
    expect(m.wrap.getAttribute("data-state")).toBe("saved");
  });
});

describe("focus that the editor loses itself", () => {
  const press = (node: Element) =>
    node.dispatchEvent(new Event("pointerdown", { bubbles: true, composed: true }));

  async function focusedOnButton() {
    const onblur = vi.fn();
    const m = await open({ onblur });
    const button = focusBold(m.target);
    await settle();
    return { onblur, m, button };
  }

  /** happy-dom ignores `blur()` on a disabled button, which a browser does itself. */
  function disableFocused(button: HTMLButtonElement) {
    vi.spyOn(button, "matches").mockImplementation((selector) => selector === ":disabled");
    button.blur();
  }

  it("is not a leave when the control with focus disables", async () => {
    const { onblur, button } = await focusedOnButton();
    disableFocused(button);
    await settle();
    expect(onblur).not.toHaveBeenCalled();
  });

  it("is not a leave when the control with focus is removed", async () => {
    const { onblur, button } = await focusedOnButton();
    button.blur();
    button.remove();
    await settle();
    expect(onblur).not.toHaveBeenCalled();
  });

  it.each([
    ["press", press],
    ["focus", (node: HTMLButtonElement) => node.focus()],
  ])("is then left by a later %s outside", async (_name, leave) => {
    const { onblur, button } = await focusedOnButton();
    disableFocused(button);
    await settle();
    leave(outsideButton());
    expect(onblur).toHaveBeenCalledTimes(1);
  });

  it("is not a leave after a press on a part of the editor that cannot hold focus", async () => {
    const onblur = vi.fn();
    const m = await open({ onblur });
    m.surface.focus();
    press(m.wrap);
    m.surface.blur();
    await settle();
    expect(onblur).not.toHaveBeenCalled();
  });
});
