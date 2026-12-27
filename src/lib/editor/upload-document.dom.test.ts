// What an upload does to the DOCUMENT, on the real mounted editor.
import type { Editor as TiptapEditor } from "@tiptap/core";
import { flushSync, mount, unmount } from "svelte";
import { afterEach, describe, expect, it, vi } from "vitest";
import Editor from "./Editor.svelte";
import ModeHost from "./testing/ModeHost.svelte";
import type { EditorHandle } from "./types";
import type { UploadResult } from "./upload";
import { UPLOAD_CANCELLED_MESSAGE } from "./constants";

type Call = { name: string; signal: AbortSignal; settle: (result?: UploadResult) => Promise<void> };

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

const p = (text = "") => ({
  type: "paragraph",
  content: text ? [{ type: "text", text }] : undefined,
});
const docOf = (...content: object[]) => JSON.stringify({ type: "doc", content });

async function open(...content: object[]) {
  const uploading: boolean[] = [];
  const calls: Call[] = [];
  const uploadImage = (file: File, signal?: AbortSignal) =>
    new Promise<UploadResult>((resolve) => {
      calls.push({
        name: file.name,
        signal: signal!,
        settle: async (result = { url: `/up/${file.name}` }) => {
          resolve(result);
          await new Promise((done) => setTimeout(done, 0));
          flushSync();
        },
      });
    });
  let fns: EditorHandle | undefined;
  const target = document.createElement("div");
  document.body.appendChild(target);
  const host = mount(Editor, {
    target,
    props: {
      initialValue: content.length ? docOf(...content) : "",
      uploadImage,
      onuploadingchange: (value: boolean) => uploading.push(value),
      onready: (ready: EditorHandle) => (fns = ready),
    },
  });
  await vi.waitFor(() => expect(fns).toBeDefined(), { timeout: 20_000 });
  const editor = (target.querySelector(".tiptap") as HTMLElement & { editor: TiptapEditor }).editor;
  let mounted = true;
  const close = async () => {
    if (!mounted) return;
    mounted = false;
    await unmount(host);
    target.remove();
  };
  closers.push(close);

  const image = (name: string, type = "image/png") => new File(["x"], name, { type });

  return {
    calls,
    uploading,
    close,
    target,
    /** A paste or drop of files, with whatever text and HTML ride along. */
    send(
      kind: "handlePaste" | "handleDrop",
      files: File[],
      { html = "", at }: { html?: string; at?: number } = {},
    ) {
      const data = {
        files,
        types: files.length ? ["Files"] : ["text/html"],
        getData: (type: string) => (type === "text/html" ? html : ""),
      };
      const event = { clipboardData: data, dataTransfer: data, clientX: 0, clientY: 0 };
      // happy-dom lays nothing out, so the point resolves to where the test says.
      const posAtCoords = vi.spyOn(editor.view, "posAtCoords");
      posAtCoords.mockReturnValue(at === undefined ? null : ({ pos: at, inside: -1 } as never));
      const handled = editor.view.someProp(kind, (handle) =>
        (handle as (...args: unknown[]) => unknown)(editor.view, event, null, false),
      );
      posAtCoords.mockRestore();
      flushSync();
      return Boolean(handled);
    },
    image,
    editor,
    fns: fns!,
    paste(...names: string[]) {
      const files = names.map((name) => new File(["x"], name, { type: "image/png" }));
      const event = { clipboardData: { files, getData: () => "" } };
      editor.view.someProp("handlePaste", (handle) =>
        handle(editor.view, event as never, undefined as never),
      );
      flushSync();
    },
    /** Typing replaces the selection, a selected image included. */
    type: (text: string) => editor.view.dispatch(editor.state.tr.insertText(text)),
    /** Caret at the end of the first occurrence of `text`. */
    caretAfter(text: string) {
      let at = -1;
      editor.state.doc.descendants((node, position) => {
        if (at < 0 && node.isText && node.text!.includes(text))
          at = position + node.text!.indexOf(text) + text.length;
      });
      editor.commands.setTextSelection(at);
    },
    outline: () =>
      editor.state.doc.content.content.map((node) =>
        node.type.name === "image" ? `img:${node.attrs.alt}` : node.textContent,
      ),
    row: () => target.querySelector(".ed-imgstatus")?.textContent?.replace(/\s+/g, " ") ?? "",
  };
}

describe("an image that lands while the caret has not moved", () => {
  it.each([
    ["an empty document", [], null, ["img:a", "hi"]],
    ["the end of a paragraph", [p("intro")], "intro", ["intro", "img:a", "hi"]],
    [
      "the end of a paragraph with text below",
      [p("intro"), p("outro")],
      "intro",
      ["intro", "img:a", "hi", "outro"],
    ],
    ["the middle of a paragraph", [p("abcd")], "ab", ["ab", "img:a", "hicd"]],
    ["the start of a paragraph", [p("abcd")], "", ["img:a", "hiabcd"]],
  ])("is not typed over at %s", async (_, content, after, expected) => {
    const m = await open(...content);
    if (after === "") m.editor.commands.setTextSelection(1);
    else if (after) m.caretAfter(after);
    m.paste("a.png");
    await m.calls[0]!.settle();
    m.type("hi");
    // The start of a paragraph also leaves an empty line above the image.
    expect(m.outline().filter((line, i) => i > 0 || line !== "")).toEqual(expected);
  });

  // Only a real browser shows the stale caret itself; this pins the call that clears it.
  it("sets the native caret again, so the browser types where it says it will", async () => {
    const m = await open();
    m.editor.view.focus();
    m.paste("a.png");
    const collapse = vi.spyOn(document.getSelection()!, "collapse");
    await m.calls[0]!.settle();
    expect(collapse).toHaveBeenCalled();
    collapse.mockRestore();
  });

  it("reuses an empty line instead of adding one", async () => {
    const m = await open(p("intro"), p(), p("outro"));
    m.editor.commands.setTextSelection(8);
    m.paste("a.png");
    await m.calls[0]!.settle();
    m.type("hi");
    expect(m.outline()).toEqual(["intro", "img:a", "hi", "outro"]);
  });

  it("is one undo step, with the line it added", async () => {
    const m = await open(p("intro"));
    m.caretAfter("intro");
    m.paste("a.png");
    await m.calls[0]!.settle();
    m.editor.commands.undo();
    expect(m.outline()).toEqual(["intro"]);
  });
});

// Undo groups edits made close together, so each of these happens well inside that window.
describe("undo around an uploaded image", () => {
  it("leaves the text typed just before it", async () => {
    const m = await open();
    m.type("keep me");
    m.paste("a.png");
    await m.calls[0]!.settle();
    m.editor.commands.undo();
    expect(m.outline()).toEqual(["keep me"]);
  });

  it("leaves the image when it takes text typed just after it", async () => {
    const m = await open();
    m.paste("a.png");
    await m.calls[0]!.settle();
    m.type("after");
    m.editor.commands.undo();
    expect(m.outline()).toEqual(["img:a", ""]);
  });
});

describe("an image that lands after the caret moved on", () => {
  it("leaves the caret where the user is typing", async () => {
    const m = await open(p("top"), p("bottom"));
    m.caretAfter("top");
    m.paste("a.png");
    m.caretAfter("bottom");
    m.type(" one");
    await m.calls[0]!.settle();
    m.type(" two");
    expect(m.outline()).toEqual(["top", "img:a", "bottom one two"]);
  });

  it("stays where it was pasted when the user types on from that spot", async () => {
    const m = await open(p("before "));
    m.caretAfter("before ");
    m.paste("a.png");
    m.type("during");
    await m.calls[0]!.settle();
    m.type("X");
    expect(m.outline()).toEqual(["before ", "img:a", "duringX"]);
  });
});

describe("several images at once", () => {
  async function settleAll(m: Awaited<ReturnType<typeof open>>, count: number) {
    for (let i = 0; i < count; i++) {
      await vi.waitFor(() => expect(m.calls).toHaveLength(i + 1));
      await m.calls[i]!.settle();
    }
  }

  it.each([
    ["an empty document", [], null, ["img:1", "img:2", "img:3", "hi"]],
    ["after text", [p("intro")], "intro", ["intro", "img:1", "img:2", "img:3", "hi"]],
    ["inside text", [p("abcd")], "ab", ["ab", "img:1", "img:2", "img:3", "hicd"]],
  ])("keep their order in %s", async (_, content, after, expected) => {
    const m = await open(...content);
    if (after) m.caretAfter(after);
    m.paste("1.png", "2.png", "3.png");
    await settleAll(m, 3);
    m.type("hi");
    expect(m.outline()).toEqual(expected);
  });

  it("keep their order, and the caret, once the user has moved away", async () => {
    const m = await open(p("top"), p("bottom"));
    m.caretAfter("top");
    m.paste("1.png", "2.png");
    m.caretAfter("bottom");
    await settleAll(m, 2);
    m.type("!");
    expect(m.outline()).toEqual(["top", "img:1", "img:2", "bottom!"]);
  });
});

describe("containers", () => {
  const cell = { type: "tableCell", content: [p("cell")] };
  it.each([
    [
      "a list item",
      { type: "bulletList", content: [{ type: "listItem", content: [p("item")] }] },
      "item",
    ],
    ["a table cell", { type: "table", content: [{ type: "tableRow", content: [cell] }] }, "cell"],
    ["a code block", { type: "codeBlock", content: [{ type: "text", text: "code" }] }, "co"],
  ])("takes an image in %s and leaves a valid document", async (_, node, after) => {
    const m = await open(node);
    m.caretAfter(after);
    m.paste("a.png");
    await m.calls[0]!.settle();
    m.type("hi");
    expect(() => m.editor.state.doc.check()).not.toThrow();
    const json = JSON.stringify(m.editor.getJSON());
    expect(json).toContain('"/up/a.png"');
    expect(json).toContain("hi");
  });
});

describe("setValue during an upload", () => {
  it("cancels it, so the image never reaches the new document", async () => {
    const m = await open(p("record A"));
    m.paste("a.png");
    m.fns.setValue(docOf(p("record B")));
    flushSync();
    expect(m.calls[0]!.signal.aborted).toBe(true);
    expect(m.row()).toContain(UPLOAD_CANCELLED_MESSAGE);
    await m.calls[0]!.settle();
    expect(m.outline()).toEqual(["record B"]);
  });

  it("cancels the rest of a batch", async () => {
    const m = await open();
    m.paste("1.png", "2.png");
    m.fns.setValue(docOf(p("record B")));
    await m.calls[0]!.settle();
    expect(m.calls).toHaveLength(1);
    expect(m.outline()).toEqual(["record B"]);
  });

  it("frees the upload for the new document", async () => {
    const m = await open();
    m.paste("a.png");
    m.fns.setValue(docOf(p("record B")));
    m.paste("b.png");
    await m.calls[1]!.settle();
    await m.calls[0]!.settle();
    expect(m.outline()).toContain("img:b");
    expect(m.outline()).not.toContain("img:a");
  });

  it("drops a pending Retry, whose file belonged to the old document", async () => {
    const m = await open();
    m.paste("a.png");
    await m.calls[0]!.settle({ error: "Nope." });
    expect(m.row()).toContain("Retry");
    m.fns.setValue(docOf(p("record B")));
    flushSync();
    expect(m.row()).toBe("");
  });
});

describe("leaving a document while an upload runs", () => {
  /** What a host that holds its save during an upload is told, and what it could save then. */
  async function openUploading() {
    const log: [string, boolean, string][] = [];
    let uploading = false;
    let fns: EditorHandle | undefined;
    const target = document.createElement("div");
    document.body.appendChild(target);
    const host = mount(ModeHost, {
      target,
      props: {
        initial: {
          initialValue: docOf(p("record A")),
          changeDebounceMs: 5000,
          uploadImage: () => new Promise<UploadResult>(() => {}),
          onready: (ready: EditorHandle) => (fns = ready),
          onchange: (handle: EditorHandle) =>
            log.push(["onchange", uploading, handle.getMarkdown()]),
          onuploadingchange: (value: boolean) => {
            uploading = value;
            log.push(["onuploadingchange", value, fns!.getMarkdown()]);
          },
        },
      },
    });
    await vi.waitFor(() => expect(fns).toBeDefined(), { timeout: 20_000 });
    const editor = (target.querySelector(".tiptap") as HTMLElement & { editor: TiptapEditor })
      .editor;
    let mounted = true;
    const close = async () => {
      if (!mounted) return;
      mounted = false;
      await unmount(host);
      target.remove();
    };
    closers.push(close);
    const data = { files: [new File(["x"], "a.png", { type: "image/png" })], getData: () => "" };
    editor.view.someProp("handlePaste", (handle) =>
      handle(editor.view, { clipboardData: data } as never, undefined as never),
    );
    flushSync();
    editor.commands.insertContentAt(editor.state.doc.content.size - 1, " typed");
    log.length = 0;
    return { log, host, fns: fns!, close };
  }
  type Leaving = Awaited<ReturnType<typeof openUploading>>;

  it.each<[string, (m: Leaving) => unknown]>([
    ["setValue", (m) => m.fns.setValue(docOf(p("record B")))],
    ["unmount", (m) => m.close()],
    ["readonly", (m) => m.host.set({ readonly: true })],
    ["disabled", (m) => m.host.set({ disabled: true })],
  ])("reports its end before the pending onchange, on %s", async (_, leave) => {
    const m = await openUploading();
    await leave(m);
    flushSync();
    expect(m.log).toEqual([
      ["onuploadingchange", false, "record A typed"],
      ["onchange", false, "record A typed"],
    ]);
  });
});

describe("pasted text", () => {
  const text = "__init__ 2 * 3 * 4 *.ts and *.js **b** ~~s~~ ==h== `c`";

  it("keeps every character", async () => {
    const m = await open();
    m.editor.view.pasteText(text);
    expect(m.outline()).toEqual([text]);
    m.editor.commands.setContent("");
    m.editor.view.pasteHTML(`<p>${text}</p>`);
    expect(m.outline()).toEqual([text]);
  });

  it("still links a pasted address", async () => {
    const m = await open();
    m.editor.view.pasteText("see https://example.com/a now");
    expect(JSON.stringify(m.editor.getJSON())).toContain('"href":"https://example.com/a"');
  });

  it("still formats what is typed", async () => {
    const m = await open();
    for (const char of "**b**") {
      const { from, to } = m.editor.state.selection;
      const insert = () => m.editor.state.tr.insertText(char, from, to);
      const handled = m.editor.view.someProp("handleTextInput", (handle) =>
        handle(m.editor.view, from, to, char, insert),
      );
      if (!handled) m.editor.view.dispatch(insert());
    }
    expect(JSON.stringify(m.editor.getJSON())).toContain('"type":"bold"');
  });
});

describe("a dropped file", () => {
  it("lands where it was dropped, not at the caret, which stays", async () => {
    const m = await open(p("first"), p("second"));
    m.caretAfter("second");
    m.send("handleDrop", [m.image("a.png")], { at: 6 });
    await m.calls[0]!.settle();
    m.type("!");
    expect(m.outline()).toEqual(["first", "img:a", "second!"]);
  });

  it("keeps a batch together at the drop point", async () => {
    const m = await open(p("first"), p("second"));
    m.caretAfter("second");
    m.send("handleDrop", [m.image("a.png"), m.image("b.png")], { at: 6 });
    await m.calls[0]!.settle();
    await m.calls[1]!.settle();
    expect(m.outline()).toEqual(["first", "img:a", "img:b", "second"]);
  });

  it("is refused in the editor, not opened by the browser, when it is not an image", async () => {
    const m = await open(p("first"));
    expect(m.send("handleDrop", [m.image("a.pdf", "application/pdf")])).toBe(true);
    expect(m.row()).toContain("Only image files");
    expect(m.calls).toHaveLength(0);
    // Over the toolbar, where there is nothing to drop on.
    const over = new Event("dragover", { bubbles: true, cancelable: true });
    Object.assign(over, { dataTransfer: { types: ["Files"] } });
    m.target.firstElementChild!.dispatchEvent(over);
    expect(over.defaultPrevented).toBe(true);
  });
});

describe("a clipboard with text and a bitmap", () => {
  const office = '<html xmlns:o="urn:schemas-microsoft-com:office:office"><p>cells</p></html>';

  it("takes only the text from Office, whose bitmap pictures that text", async () => {
    const m = await open();
    expect(m.send("handlePaste", [m.image("image.png")], { html: office })).toBe(false);
    expect(m.calls).toHaveLength(0);
  });

  it("still says so when Office's own picture is a local file", async () => {
    const m = await open();
    const html = office.replace("</p>", '</p><img src="file:///c/a.png">');
    m.send("handlePaste", [m.image("image.png")], { html });
    expect(m.row()).toContain("1 pasted image could not be included");
  });

  it("uploads the image from anywhere else", async () => {
    const m = await open();
    m.send("handlePaste", [m.image("a.png")], { html: "<p>caption</p>" });
    expect(m.calls).toHaveLength(1);
  });

  it("says when pasted images cannot come along", async () => {
    const m = await open();
    m.send("handlePaste", [], { html: '<p>a</p><img src="file:///c/a.png">' });
    expect(m.row()).toContain("1 pasted image could not be included");
  });
});

describe("what the host and the status row are told", () => {
  it("reports uploading once, and its end, unmount included", async () => {
    const m = await open();
    expect(m.uploading).toEqual([]);
    m.paste("a.png");
    expect(m.uploading).toEqual([true]);
    await m.calls[0]!.settle();
    expect(m.uploading).toEqual([true, false]);
    m.paste("b.png");
    await m.close();
    expect(m.uploading).toEqual([true, false, true, false]);
  });

  it.each(["handlePaste", "handleDrop"] as const)(
    "names the other files a %s left behind",
    async (kind) => {
      const m = await open();
      m.send(kind, [m.image("a.png"), m.image("doc.pdf", "application/pdf")]);
      await m.calls[0]!.settle();
      expect(m.row()).toContain("Image inserted. 1 other file was skipped");
      expect(m.row()).not.toContain("Retry");
    },
  );

  it("names them after a failed batch too, and not again on Retry", async () => {
    const m = await open();
    const pdf = (name: string) => m.image(name, "application/pdf");
    m.send("handleDrop", [m.image("a.png"), pdf("b.pdf"), m.image("c.png"), pdf("d.pdf")]);
    await m.calls[0]!.settle();
    await vi.waitFor(() => expect(m.calls).toHaveLength(2));
    await m.calls[1]!.settle({ error: "Nope." });
    expect(m.row()).toContain("1 of 2 images inserted — Nope. 2 other files were skipped");
    const retry = [...m.target.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "Retry",
    )!;
    retry.click();
    await vi.waitFor(() => expect(m.calls).toHaveLength(3));
    await m.calls[2]!.settle();
    expect(m.row()).toContain("Image inserted.");
    expect(m.row()).not.toContain("skipped");
  });

  describe("a rejected file beside a pending Retry", () => {
    const OVERSIZE = 6 * 1024 * 1024;
    const big = () => new File([new Uint8Array(OVERSIZE)], "big.png", { type: "image/png" });

    async function failed() {
      const m = await open();
      m.paste("a.png");
      await m.calls[0]!.settle({ error: "Nope." });
      const button = (name: string) =>
        [...m.target.querySelectorAll("button")].find((b) => b.textContent?.trim() === name);
      return { m, button };
    }

    it.each([
      ["a PDF", (m) => [m.image("b.pdf", "application/pdf")], "Only image files"],
      ["an SVG", (m) => [m.image("b.svg", "image/svg+xml")], "SVG"],
      ["an oversized image", () => [big()], "Image too large"],
      ["several refused images", (m) => [big(), m.image("c.gif", "image/gif")], "Image too large"],
    ] as [string, (m: Awaited<ReturnType<typeof open>>) => File[], string][])(
      "keeps it, and says what it is for, after %s",
      async (_, files, reason) => {
        const { m, button } = await failed();
        m.send("handleDrop", files(m));
        await vi.waitFor(() => expect(m.row()).toContain(reason));
        expect(m.row()).toContain("The earlier image can still be retried.");
        button("Retry")!.click();
        await vi.waitFor(() => expect(m.calls).toHaveLength(2));
        expect(m.calls[1]!.name).toBe("a.png");
      },
    );

    it("says so under the pasted-images notice too", async () => {
      const { m, button } = await failed();
      m.send("handlePaste", [], { html: '<p>a</p><img src="file:///c/a.png">' });
      expect(m.row()).toContain("could not be included");
      expect(m.row()).toContain("The earlier image can still be retried.");
      expect(button("Retry")).toBeDefined();
    });

    it("gives it up once a new upload starts", async () => {
      const { m } = await failed();
      m.send("handleDrop", [m.image("b.png"), m.image("c.pdf", "application/pdf")]);
      await m.calls[1]!.settle();
      expect(m.row()).not.toContain("retried");
      expect(m.row()).not.toContain("Retry");
    });

    it.each([
      ["a cancelled dialog", null],
      ["a refused choice", big],
    ])("survives the picker with %s", async (_, choose) => {
      const { m, button } = await failed();
      vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(function (
        this: HTMLInputElement,
      ) {
        if (choose) Object.defineProperty(this, "files", { value: [choose()] });
        this.dispatchEvent(new Event(choose ? "change" : "cancel"));
      });
      m.target.querySelector<HTMLButtonElement>('button[aria-label*="mage"]')!.click();
      await vi.waitFor(() => expect(HTMLInputElement.prototype.click).toHaveBeenCalled());
      await new Promise((done) => setTimeout(done, 0));
      flushSync();
      expect(button("Retry")).toBeDefined();
      vi.restoreAllMocks();
    });
  });

  it("offers no Retry for a file that would be refused again", async () => {
    const m = await open();
    m.send("handlePaste", [m.image("a.svg", "image/svg+xml")]);
    await vi.waitFor(() => expect(m.row()).toContain("SVG"));
    expect(m.row()).not.toContain("Retry");
  });
});
