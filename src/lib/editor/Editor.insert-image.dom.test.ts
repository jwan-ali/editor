// `EditorHandle.insertImage` on the real component: a file the host already has goes through
// the toolbar's upload path, so it is cancelled with the document it was meant for.
import { flushSync, mount, unmount } from "svelte";
import { afterEach, describe, expect, it, vi } from "vitest";
import ModeHost from "./testing/ModeHost.svelte";
import type { EditorHandle, EditorProps } from "./types";
import type { UploadResult } from "./upload";

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

const docOf = (text: string) =>
  JSON.stringify({
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  });
const png = () => new File(["x"], "a.png", { type: "image/png" });
const URL_ = "/uploads/a.png";

/** An uploader that settles when the test says so. */
function heldUpload() {
  let settle: (result: UploadResult) => void = () => {};
  const upload = vi.fn(() => new Promise<UploadResult>((resolve) => (settle = resolve)));
  return { upload, finish: () => settle({ url: URL_ }) };
}

async function open(initial: EditorProps = {}) {
  let handle: EditorHandle | undefined;
  const target = document.createElement("div");
  document.body.appendChild(target);
  const onready = initial.onready;
  const host = mount(ModeHost, {
    target,
    props: {
      initial: {
        ...initial,
        onready: (ready: EditorHandle) => {
          handle = ready;
          onready?.(ready);
        },
      },
    },
  });
  await vi.waitFor(() => expect(handle).toBeDefined(), { timeout: 20_000 });
  flushSync();
  let open = true;
  const close = async () => {
    if (!open) return;
    open = false;
    await unmount(host);
    target.remove();
  };
  closers.push(close);
  return {
    handle: handle!,
    target,
    close,
    set(patch: EditorProps) {
      host.set(patch);
      flushSync();
    },
    status: () => target.querySelector(".tiptap-wrap")!.textContent,
  };
}

describe("insertImage", () => {
  it("uploads through the editor's own uploader and resolves true once inserted", async () => {
    const { upload, finish } = heldUpload();
    const onuploadingchange = vi.fn();
    const m = await open({ uploadImage: upload, onuploadingchange });

    const done = m.handle.insertImage(png());
    flushSync();
    expect(onuploadingchange.mock.calls).toEqual([[true]]);
    finish();

    await expect(done).resolves.toBe(true);
    flushSync();
    expect(onuploadingchange.mock.calls).toEqual([[true], [false]]);
    expect(m.handle.getValue()).toContain(URL_);
  });

  it("works from inside onready", async () => {
    let done: Promise<boolean> | undefined;
    const m = await open({
      uploadImage: () => Promise.resolve({ url: URL_ }),
      onready: (editor) => (done = editor.insertImage(png())),
    });
    await expect(done).resolves.toBe(true);
    expect(m.handle.getValue()).toContain(URL_);
  });

  it("never reaches the document setValue brings in", async () => {
    const { upload, finish } = heldUpload();
    const onuploadingchange = vi.fn();
    const m = await open({ initialValue: docOf("A"), uploadImage: upload, onuploadingchange });
    const done = m.handle.insertImage(png());
    flushSync();

    m.handle.setValue(docOf("B"));
    finish();

    await expect(done).resolves.toBe(false);
    expect(onuploadingchange.mock.calls).toEqual([[true], [false]]);
    expect(m.handle.getValue()).toContain(`"text":"B"`);
    expect(m.handle.getValue()).not.toContain(URL_);
  });

  it("is refused to a handler that setValue runs for the outgoing document", async () => {
    const upload = vi.fn(() => Promise.resolve<UploadResult>({ url: URL_ }));
    let done: Promise<boolean> | undefined;
    const m = await open({
      uploadImage: upload,
      changeDebounceMs: 5000,
      onchange: (editor) => (done = editor.insertImage(png())),
    });
    m.target
      .querySelector<HTMLElement & { editor: { commands: any } }>(".tiptap")!
      .editor.commands.insertContent("typed");

    m.handle.setValue(docOf("B"));

    await expect(done).resolves.toBe(false);
    expect(upload).not.toHaveBeenCalled();
    expect(m.handle.getValue()).toContain(`"text":"B"`);
    expect(m.handle.getValue()).not.toContain(URL_);
  });

  it.each(["readonly", "disabled"] as const)("is cancelled by %s", async (mode) => {
    const { upload, finish } = heldUpload();
    const m = await open({ initialValue: docOf("A"), uploadImage: upload });
    const done = m.handle.insertImage(png());

    m.set({ [mode]: true });
    finish();

    await expect(done).resolves.toBe(false);
    expect(m.handle.getValue()).toContain(`"text":"A"`);
    expect(m.handle.getValue()).not.toContain(URL_);
  });

  it("is cancelled by unmount, and does nothing afterwards", async () => {
    const { upload, finish } = heldUpload();
    const m = await open({ initialValue: docOf("A"), uploadImage: upload });
    const done = m.handle.insertImage(png());

    await m.close();
    finish();

    await expect(done).resolves.toBe(false);
    await expect(m.handle.insertImage(png())).resolves.toBe(false);
    expect(upload).toHaveBeenCalledTimes(1);
    expect(m.handle.getValue()).toContain(`"text":"A"`);
    expect(m.handle.getValue()).not.toContain(URL_);
  });

  it.each([
    ["readonly", { readonly: true }],
    ["disabled", { disabled: true }],
    ["holding a refused document", { initialValue: "not json", oncontenterror: () => {} }],
  ])("sends nothing while %s", async (_name, props) => {
    const upload = vi.fn(() => Promise.resolve<UploadResult>({ url: URL_ }));
    const m = await open({ ...props, uploadImage: upload });
    await expect(m.handle.insertImage(png())).resolves.toBe(false);
    expect(upload).not.toHaveBeenCalled();
  });

  it("says so when there is no uploader", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const m = await open();
    await expect(m.handle.insertImage(png())).resolves.toBe(false);
    flushSync();
    expect(m.status()).toContain("Images can't be uploaded here.");
    warn.mockRestore();
  });

  it("applies maxImageBytes and shows the refusal", async () => {
    const upload = vi.fn(() => Promise.resolve<UploadResult>({ url: URL_ }));
    const m = await open({ uploadImage: upload, maxImageBytes: 0 });
    await expect(m.handle.insertImage(png())).resolves.toBe(false);
    expect(upload).not.toHaveBeenCalled();
  });
});
