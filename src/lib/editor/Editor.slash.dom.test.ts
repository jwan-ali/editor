// A host's own slash commands on the real, mounted editor.
import type { Editor as TiptapEditor } from "@tiptap/core";
import { flushSync, mount, unmount } from "svelte";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_MESSAGES } from "./messages";
import ModeHost from "./testing/ModeHost.svelte";
import type { EditorHandle, EditorProps, SlashCommandAction } from "./types";

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
  vi.restoreAllMocks();
});

async function open(initial: EditorProps) {
  let ready = false;
  let handle!: EditorHandle;
  const target = document.createElement("div");
  document.body.appendChild(target);
  const host = mount(ModeHost, {
    target,
    // With an uploader, so the menu has all its rows.
    props: {
      initial: {
        uploadUrl: "/upload",
        ...initial,
        onready: (value) => {
          handle = value;
          ready = true;
        },
      },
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
    target,
    editor,
    handle: () => handle,
    /** Types at the caret, which opens the menu when it starts with `/`. */
    type(text: string) {
      editor.commands.focus();
      editor.view.dispatch(editor.state.tr.insertText(text));
    },
    set(patch: EditorProps) {
      host.set(patch);
      flushSync();
    },
  };
}

const rows = () => [...document.querySelectorAll<HTMLButtonElement>(".sc-item")];
const titles = () => rows().map((row) => row.getAttribute("aria-label"));
const row = (title: string) => rows().find((el) => el.getAttribute("aria-label") === title);
const settled = (title: string) => vi.waitFor(() => expect(titles()).toContain(title));

const signature = (over: Partial<SlashCommandAction> = {}): SlashCommandAction => ({
  id: "signature",
  label: "Signature",
  run: () => true,
  ...over,
});

describe("the menu's announcement", () => {
  // The plugin empties the list while it resolves each query. The region must not say so.
  it("never says nothing matched on the way to a result", async () => {
    const m = await open({});
    m.type("/");
    const region = () => document.querySelector(".sc-live")?.textContent?.trim() ?? "";
    await vi.waitFor(() => expect(region()).toMatch(/^Paragraph, 1 of/));
    const said: string[] = [];
    const observer = new MutationObserver(() => said.push(region()));
    observer.observe(document.body, { subtree: true, childList: true, characterData: true });
    for (const char of "head") {
      m.type(char);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    await vi.waitFor(() => expect(region()).toMatch(/^Heading 1, 1 of/));
    observer.disconnect();
    expect(said).not.toContain(DEFAULT_MESSAGES.slashEmpty);
  });
});

describe("the `slashCommands` prop", () => {
  it("adds a row after the built-in ones and finds it by label, description and keyword", async () => {
    const m = await open({
      slashCommands: [signature({ description: "Closing words", keywords: ["regards"] })],
    });
    m.type("/");
    await settled("Signature");
    expect(titles()).toHaveLength(14);
    expect(titles().at(-1)).toBe("Signature");
    for (const query of ["signa", "closing", "regards"]) {
      m.editor.commands.setContent("<p></p>");
      m.type(`/${query}`);
      await vi.waitFor(() => expect(titles()).toEqual(["Signature"]));
    }
  });

  it("removes the typed text, then runs with the editor", async () => {
    let textAtRun: string | undefined;
    const run = vi.fn(({ editor }: { editor: TiptapEditor }) => {
      textAtRun = editor.getText();
      return editor.chain().insertContent("Kind regards").run();
    });
    const m = await open({ slashCommands: [signature({ run })] });
    m.type("/sig");
    await vi.waitFor(() => expect(titles()).toEqual(["Signature"]));
    row("Signature")!.click();
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith({ editor: m.editor, signal: expect.any(AbortSignal) });
    expect(textAtRun).toBe("");
    expect(m.editor.getText()).toBe("Kind regards");
  });

  it("does not reach another editor", async () => {
    await open({ slashCommands: [signature()] });
    const other = await open({});
    other.type("/");
    await settled("Paragraph");
    expect(titles()).toHaveLength(13);
  });

  it("follows a new array, and its removal", async () => {
    const m = await open({ slashCommands: [signature()] });
    m.type("/s");
    await settled("Signature");
    m.set({ slashCommands: [signature({ id: "stamp", label: "Stamp" })] });
    m.type("t");
    await settled("Stamp");
    expect(titles()).not.toContain("Signature");
    m.set({ slashCommands: undefined });
    m.type("a");
    await vi.waitFor(() => expect(titles()).not.toContain("Stamp"));
  });

  it("drops an unusable or repeated entry and keeps the rest of the menu", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const m = await open({
      slashCommands: [
        null,
        { id: "no-run", label: "No run" },
        signature({ id: "no-label", label: " " }),
        signature({ keywords: "text" as never, description: 4 as never }),
        signature({ label: "Twice" }),
      ] as SlashCommandAction[],
    });
    m.type("/");
    await settled("Signature");
    expect(titles()).toHaveLength(14);
    const said = warn.mock.calls.flat().join("\n");
    expect(said).toContain('"no-run" needs an id, a label and a run');
    expect(said).toContain('"no-label"');
    expect(said).toContain('"signature" is repeated');
  });

  it("a row without a description or icon points at no description and keeps the icon's place", async () => {
    const m = await open({ slashCommands: [signature()] });
    m.type("/sig");
    await vi.waitFor(() => expect(titles()).toEqual(["Signature"]));
    const el = row("Signature")!;
    expect(el.hasAttribute("aria-describedby")).toBe(false);
    expect(el.querySelector(".sc-desc")).toBeNull();
    expect(el.firstElementChild!.classList.contains("sc-ic")).toBe(true);
  });

  it("an id that is the Image row's own does not make it unavailable during an upload", async () => {
    const run = vi.fn();
    let finish!: (result: { url: string }) => void;
    const m = await open({
      slashCommands: [signature({ id: "ed.image", run })],
      uploadImage: () => new Promise((resolve) => (finish = resolve)),
    });
    const landed = m.handle().insertImage(new File(["x"], "a.png", { type: "image/png" }));
    m.type("/");
    await settled("Signature");
    const unavailable = () => rows().filter((el) => el.hasAttribute("aria-disabled"));
    expect(unavailable()).toHaveLength(1);
    expect(row("Signature")!.hasAttribute("aria-disabled")).toBe(false);
    // The open menu follows the upload, whoever started it.
    finish({ url: "" });
    await landed;
    flushSync();
    expect(unavailable()).toHaveLength(0);
    row("Signature")!.click();
    expect(run).toHaveBeenCalledTimes(1);
  });

  for (const [how, run] of [
    ["returns false", () => false],
    ["resolves to false", () => Promise.resolve(false)],
    [
      "throws",
      () => {
        throw new Error("no");
      },
    ],
    ["rejects", () => Promise.reject(new Error("no"))],
  ] as [string, SlashCommandAction["run"]][]) {
    it(`announces a command that ${how}`, async () => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      const m = await open({ slashCommands: [signature({ run })] });
      m.type("/sig");
      await vi.waitFor(() => expect(titles()).toEqual(["Signature"]));
      row("Signature")!.click();
      await vi.waitFor(() => expect(m.target.textContent).toContain(DEFAULT_MESSAGES.actionFailed));
      expect(m.editor.getText()).toBe("");
    });
  }

  it("says nothing about one that worked", async () => {
    const m = await open({ slashCommands: [signature({ run: () => undefined })] });
    m.type("/sig");
    await vi.waitFor(() => expect(titles()).toEqual(["Signature"]));
    row("Signature")!.click();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(m.target.textContent).not.toContain(DEFAULT_MESSAGES.actionFailed);
  });
});

describe("the menu's keys", () => {
  const press = (editor: TiptapEditor, key: string, init: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
    editor.view.dom.dispatchEvent(event);
    flushSync();
    return event;
  };
  const current = () => document.querySelector(".sc-item.is-on")?.getAttribute("aria-label");

  it("arrows, Home and End move, and Enter and Tab run the row", async () => {
    for (const commit of ["Enter", "Tab"]) {
      const m = await open({});
      m.type("/");
      await settled("Paragraph");
      expect(press(m.editor, "ArrowDown").defaultPrevented).toBe(true);
      expect(current()).toBe("Heading 1");
      press(m.editor, "End");
      expect(current()).toBe("Divider");
      press(m.editor, "ArrowDown");
      expect(current()).toBe("Paragraph");
      press(m.editor, "ArrowDown");
      press(m.editor, "Home");
      press(m.editor, "ArrowDown");
      expect(press(m.editor, commit).defaultPrevented).toBe(true);
      expect(m.editor.isActive("heading", { level: 1 }), commit).toBe(true);
      expect(m.editor.getText()).toBe("");
      await vi.waitFor(() => expect(rows()).toHaveLength(0));
    }
  });

  it("Shift+Tab closes the menu and keeps its default", async () => {
    const m = await open({});
    m.type("/");
    await settled("Paragraph");
    press(m.editor, "Tab", { shiftKey: true });
    await vi.waitFor(() => expect(rows()).toHaveLength(0));
    expect(m.editor.getText()).toBe("/");
  });
});

describe("setValue while the menu is open", () => {
  // The load rebuilds every plugin view, the menu's among them.
  it("closes it, and it opens again afterwards", async () => {
    const m = await open({});
    m.type("/");
    await settled("Paragraph");
    m.handle().setValue("");
    await vi.waitFor(() => expect(rows()).toHaveLength(0));
    m.type("/");
    await settled("Paragraph");
    expect(titles()).toHaveLength(13);
  });
});
