// An editor given neither `uploadImage` nor `uploadUrl` offers no way to add an image.
import type { Editor as TiptapEditor } from "@tiptap/core";
import { flushSync, mount, unmount } from "svelte";
import { afterEach, describe, expect, it, vi } from "vitest";
import { UPLOAD_NOT_CONFIGURED_HINT } from "./constants";
import { DEFAULT_MESSAGES } from "./messages";
import ModeHost from "./testing/ModeHost.svelte";
import type { EditorProps } from "./types";

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
  vi.restoreAllMocks();
});

async function open(initial: EditorProps = {}) {
  let ready = false;
  const target = document.createElement("div");
  document.body.appendChild(target);
  const host = mount(ModeHost, {
    target,
    props: { initial: { ...initial, onready: () => (ready = true) } },
  });
  await vi.waitFor(() => expect(ready).toBe(true), { timeout: 20_000 });
  flushSync();
  closers.push(async () => {
    await unmount(host);
    target.remove();
  });
  const editor = (target.querySelector(".tiptap") as HTMLElement & { editor: TiptapEditor }).editor;
  return {
    target,
    editor,
    imageButton: () => target.querySelector('.ed-tb button[aria-label="Image"]'),
    type(text: string) {
      editor.commands.focus();
      editor.view.dispatch(editor.state.tr.insertText(text));
    },
    pasteImage() {
      const files = [new File(["x"], "a.png", { type: "image/png" })];
      const event = { clipboardData: { files, getData: () => "" } };
      editor.view.someProp("handlePaste", (handle) =>
        handle(editor.view, event as never, undefined as never),
      );
      flushSync();
    },
    set(patch: EditorProps) {
      host.set(patch);
      flushSync();
    },
  };
}

const rows = () =>
  [...document.querySelectorAll(".sc-item")].map((row) => row.getAttribute("aria-label"));

describe("with no uploader", () => {
  it("leaves out the Image button, and shows it once there is an uploader", async () => {
    const m = await open();
    expect(m.imageButton()).toBeNull();
    m.set({ uploadUrl: "/upload" });
    expect(m.imageButton()).not.toBeNull();
    m.set({ uploadUrl: undefined, uploadImage: async () => ({ url: "/a.png" }) });
    expect(m.imageButton()).not.toBeNull();
    m.set({ uploadImage: undefined });
    expect(m.imageButton()).toBeNull();
  });

  it("leaves out the /image command, and follows the prop", async () => {
    const m = await open();
    m.type("/");
    await vi.waitFor(() => expect(rows()).toContain("Divider"));
    expect(rows()).not.toContain("Image");
    m.set({ uploadUrl: "/upload" });
    m.type("i");
    await vi.waitFor(() => expect(rows()).toContain("Image"));
  });

  it("says so when an image is pasted, offers no Retry and requests nothing", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const fetching = vi.spyOn(globalThis, "fetch");
    const m = await open();
    m.pasteImage();
    expect(m.target.textContent).toContain(DEFAULT_MESSAGES.uploadNotConfigured);
    const buttons = [...m.target.querySelectorAll("button")].map((b) => b.textContent?.trim());
    expect(buttons).toContain("Dismiss");
    expect(buttons).not.toContain("Retry");
    expect(warn).toHaveBeenCalledWith(UPLOAD_NOT_CONFIGURED_HINT);
    expect(fetching).not.toHaveBeenCalled();
    expect(m.editor.getHTML()).not.toContain("<img");
  });
});
