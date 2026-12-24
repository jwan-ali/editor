import type { Editor as TiptapEditor } from "@tiptap/core";
import { flushSync, mount, unmount } from "svelte";
import { describe, expect, it, vi } from "vitest";
import UpdateFlushHost from "./testing/UpdateFlushHost.svelte";
import type { FlushLog } from "./testing/flush-log";

const NEVER_DUE_MS = 5000;

const doc = (text: string) =>
  JSON.stringify({
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  });

async function open() {
  const log: FlushLog = { saves: [] };
  const target = document.createElement("div");
  document.body.appendChild(target);
  const host = mount(UpdateFlushHost, { target, props: { log, debounce: NEVER_DUE_MS } });
  await vi.waitFor(() => expect(log.fns).toBeDefined(), { timeout: 20_000 });
  const surface = target.querySelector(".tiptap") as HTMLElement & { editor: TiptapEditor };
  return {
    log,
    host,
    editor: surface.editor,
    close: async () => {
      await unmount(host);
      target.remove();
    },
  };
}

describe("a pending onUpdate", () => {
  it("is delivered on unmount, and the getters still read the final document", async () => {
    const m = await open();
    m.editor.commands.insertContent("last words");
    await m.close();
    expect(m.log.saves).toEqual([["a", "last words"]]);
    expect(m.log.onDestroyJSON).toContain("last words");
    expect(m.log.fns!.getValue()).toContain("last words");
    expect(m.log.fns!.getMarkdown()).toBe("last words");
  });

  it.each([
    ["{#if} closes the editor", (host: { close: () => void }) => host.close()],
    ["{#key} moves to another record", (host: { open: (id: string) => void }) => host.open("b")],
  ])("is saved under its own record when %s", async (_, leave) => {
    const m = await open();
    m.editor.commands.insertContent("for a");
    flushSync(() => leave(m.host as never));
    expect(m.log.saves).toEqual([["a", "for a"]]);
    await m.close();
    expect(m.log.saves).toHaveLength(1);
  });

  it.each([
    ["the page is closed", () => window.dispatchEvent(new Event("pagehide"))],
    [
      "the page is hidden",
      () => {
        vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
        document.dispatchEvent(new Event("visibilitychange"));
      },
    ],
  ])("is delivered at once when %s, and only once", async (_, leave) => {
    const m = await open();
    m.editor.commands.insertContent("still here");
    document.dispatchEvent(new Event("visibilitychange"));
    expect(m.log.saves, "a page that stays visible keeps waiting").toEqual([]);
    leave();
    expect(m.log.saves).toEqual([["a", "still here"]]);
    vi.restoreAllMocks();
    await m.close();
    expect(m.log.saves).toHaveLength(1);
  });

  it("reports the outgoing document before setValue replaces it", async () => {
    const m = await open();
    m.editor.commands.insertContent("document A");
    m.log.fns!.setValue(doc("document B"));
    expect(m.log.saves).toEqual([["a", "document A"]]);
    expect(m.log.fns!.getMarkdown()).toBe("document B");
    await m.close();
    expect(m.log.saves).toHaveLength(1);
  });
});
