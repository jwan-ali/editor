/**
 * @vitest-environment jsdom
 */
// A surrounding `<fieldset disabled>` counts as the `disabled` prop. jsdom, because happy-dom
// does not apply `:disabled` through a fieldset.
import { flushSync, mount, unmount } from "svelte";
import { afterEach, describe, expect, it, vi } from "vitest";
import { watchFieldsetDisabled } from "./state/fieldset-disabled";
import ModeHost from "./testing/ModeHost.svelte";
import type { EditorHandle, EditorProps } from "./types";
import type { UploadResult } from "./upload";

const closers: (() => unknown)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
  document.body.innerHTML = "";
});

/** Where the watcher's `onChange` has run by. */
const observed = () => new Promise((resolve) => setTimeout(resolve));

describe("watchFieldsetDisabled", () => {
  function watch(html: string) {
    document.body.innerHTML = html;
    const seen: boolean[] = [];
    closers.push(
      watchFieldsetDisabled(document.querySelector("input")!, (disabled) => seen.push(disabled)),
    );
    const fieldsets = [...document.querySelectorAll("fieldset")];
    return { seen, fieldsets };
  }

  it("answers at once, then on each change to any fieldset around the probe", async () => {
    const { seen, fieldsets } = watch(
      '<fieldset><fieldset><div><input type="hidden"></div></fieldset></fieldset>',
    );
    expect(seen).toEqual([false]);
    for (const fieldset of fieldsets) {
      fieldset.disabled = true;
      await observed();
      expect(seen.at(-1)).toBe(true);
      fieldset.disabled = false;
      await observed();
      expect(seen.at(-1)).toBe(false);
    }
  });

  it("follows the first legend's exemption", () => {
    const { seen } = watch('<fieldset disabled><legend><input type="hidden"></legend></fieldset>');
    expect(seen).toEqual([false]);
  });
});

const png = () => new File(["x"], "a.png", { type: "image/png" });

async function open(initial: EditorProps = {}, disabled = false) {
  let handle: EditorHandle | undefined;
  const fieldset = document.createElement("fieldset");
  fieldset.disabled = disabled;
  document.body.appendChild(fieldset);
  const host = mount(ModeHost, {
    target: fieldset,
    props: { initial: { ...initial, onready: (ready: EditorHandle) => (handle = ready) } },
  });
  await vi.waitFor(() => expect(handle).toBeDefined(), { timeout: 20_000 });
  flushSync();
  closers.push(() => unmount(host));
  return {
    handle: handle!,
    surface: () => fieldset.querySelector(".tiptap")!,
    wrap: () => fieldset.querySelector(".tiptap-wrap")!,
    /** The names submitted. Dispatched by hand: jsdom does not fire `formdata` itself. */
    submitted() {
      const formData = new FormData();
      const event = new Event("formdata", { bubbles: true });
      fieldset.querySelector("form")!.dispatchEvent(Object.assign(event, { formData }));
      return [...formData.keys()];
    },
    async setFieldset(next: boolean) {
      fieldset.disabled = next;
      await observed();
      flushSync();
    },
  };
}

describe("a disabled fieldset around the editor", () => {
  it("disables it and enables it again", async () => {
    const m = await open({ name: "body" });
    expect(m.surface().getAttribute("contenteditable")).toBe("true");
    expect(m.submitted()).toEqual(["body"]);

    await m.setFieldset(true);
    expect(m.surface().getAttribute("contenteditable")).toBe("false");
    expect(m.surface().getAttribute("aria-disabled")).toBe("true");
    expect(m.wrap().classList.contains("is-disabled")).toBe(true);
    expect(m.submitted()).toEqual([]);

    await m.setFieldset(false);
    expect(m.surface().getAttribute("contenteditable")).toBe("true");
    expect(m.surface().hasAttribute("aria-disabled")).toBe(false);
    expect(m.submitted()).toEqual(["body"]);
  });

  it("is seen at mount", async () => {
    const m = await open({ name: "body" }, true);
    expect(m.surface().getAttribute("contenteditable")).toBe("false");
    expect(m.submitted()).toEqual([]);
  });

  it("is left out of a submit made in the same task that disabled it", async () => {
    const m = await open({ name: "body" });
    m.wrap().closest("fieldset")!.disabled = true;
    expect(m.submitted()).toEqual([]);
  });

  it("cancels an upload, as the prop does", async () => {
    let finish: (result: UploadResult) => void = () => {};
    const onuploadingchange = vi.fn();
    const m = await open({
      uploadImage: () => new Promise<UploadResult>((resolve) => (finish = resolve)),
      onuploadingchange,
    });
    const done = m.handle.insertImage(png());
    flushSync();

    await m.setFieldset(true);
    finish({ url: "/uploads/a.png" });

    await expect(done).resolves.toBe(false);
    expect(onuploadingchange.mock.calls).toEqual([[true], [false]]);
    expect(m.handle.getValue()).toBe("");
  });
});
