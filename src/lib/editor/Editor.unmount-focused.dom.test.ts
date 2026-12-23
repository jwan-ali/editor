// Removing a focused editor fires `blur` while Svelte is still updating the DOM, where a
// plain state write throws. happy-dom does not fire it, so `remove` is taught to.
import type { Editor as TiptapEditor } from "@tiptap/core";
import { flushSync, mount, unmount } from "svelte";
import { describe, expect, it, vi } from "vitest";
import UpdateFlushHost from "./testing/UpdateFlushHost.svelte";
import type { FlushLog } from "./testing/flush-log";

describe("removing a focused editor", () => {
  const close = (host: { close: () => void }) => host.close();
  const replace = (host: { open: (id: string) => void }) => host.open("b");

  it.each([
    ["{#if} closes it", close, false],
    ["{#key} replaces it", replace, false],
    // The open bar makes the `transaction` listener write too, not only `blur`'s.
    ["it closes with the find bar open", close, true],
  ])("throws nothing when %s", async (_, leave, find) => {
    const thrown: unknown[] = [];
    const onError = (event: ErrorEvent) => thrown.push(event.error);
    window.addEventListener("error", onError);
    const logged = vi.spyOn(console, "error").mockImplementation((...args) => thrown.push(args));
    const remove = Element.prototype.remove;
    const fixup = vi.spyOn(Element.prototype, "remove").mockImplementation(function (
      this: Element,
    ) {
      const active = document.activeElement as HTMLElement | null;
      if (active && this.contains(active)) active.blur();
      remove.call(this);
    });
    const log: FlushLog = { saves: [] };
    const target = document.createElement("div");
    document.body.appendChild(target);
    const host = mount(UpdateFlushHost, { target, props: { log } });
    try {
      await vi.waitFor(() => expect(log.fns).toBeDefined(), { timeout: 20_000 });
      const surface = target.querySelector(".tiptap") as HTMLElement & { editor: TiptapEditor };
      let blurred = 0;
      surface.editor.on("blur", () => blurred++);
      if (find) {
        const key = { key: "f", ctrlKey: true, bubbles: true, cancelable: true };
        surface.dispatchEvent(new KeyboardEvent("keydown", key));
        await vi.waitFor(() => expect(document.activeElement?.tagName).toBe("INPUT"));
      }
      surface.focus();
      await vi.waitFor(() => expect(surface.editor.isFocused).toBe(true));
      flushSync(() => leave(host as never));
      expect(blurred, "removal must blur, or this proves nothing").toBe(1);
      expect(thrown).toEqual([]);
    } finally {
      window.removeEventListener("error", onError);
      logged.mockRestore();
      fixup.mockRestore();
      await unmount(host);
      target.remove();
    }
  });
});
