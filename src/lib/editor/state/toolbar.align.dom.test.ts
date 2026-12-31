/**
 */
import { describe, expect, it } from "vitest";
import { Editor } from "@tiptap/core";
import { TextAlign } from "@tiptap/extension-text-align";
import { createContentExtensions } from "../extensions";
import { createToolbarState } from "./toolbar.svelte";

/**
 * `activeAligns` walks the selection once instead of four `isActive` calls, so it must agree with
 * `editor.isActive({ textAlign })` everywhere. Needs a real editor.
 */
async function buildEditor(content: string): Promise<Editor> {
  return new Editor({
    element: document.createElement("div"),
    extensions: [
      ...(await createContentExtensions()),
      TextAlign.configure({ types: ["heading", "paragraph"] }),
    ],
    content,
  });
}

/** The align the toolbar reports, via the public state surface. */
async function toolbarAlignFor(editor: Editor, select: (e: Editor) => void): Promise<string> {
  const tb = createToolbarState(() => editor);
  select(editor);
  tb.refreshToolbar();
  return tb.tb.align;
}

const DOC = [
  '<h2 style="text-align: right">heading right</h2>',
  '<p style="text-align: center">one center</p>',
  '<p style="text-align: center">two center</p>',
  "<p>plain left</p>",
].join("");

describe("toolbar align probe equivalence", () => {
  it("no mark in the client schema declares a textAlign attribute", async () => {
    // No mark carries `textAlign`, which is why the walk ignores marks. A future one fails here.
    const editor = await buildEditor(DOC);
    for (const [name, mark] of Object.entries(editor.schema.marks)) {
      // `spec.attrs` is where `addAttributes()` lands and is absent for a
      // mark that declares none. `addGlobalAttributes()` targets NODE types,
      // so a mark can only acquire the attribute this way.
      expect(Object.keys(mark.spec.attrs ?? {}), `mark ${name}`).not.toContain("textAlign");
    }
    editor.destroy();
  });

  it("every NODE type declaring textAlign is a block", async () => {
    // Every node that declares `textAlign` is a block, as the walk's `isBlock` check assumes.
    const editor = await buildEditor(DOC);
    const declaring = Object.entries(editor.schema.nodes)
      .filter(([, n]) => Object.keys(n.spec.attrs ?? {}).includes("textAlign"))
      .map(([name, n]) => {
        expect(n.isBlock, `node ${name} declares textAlign but is not a block`).toBe(true);
        return name;
      })
      .sort();
    expect(declaring).toEqual(["heading", "paragraph"]);
    editor.destroy();
  });

  it("matches editor.isActive({ textAlign }) across selection shapes", async () => {
    const editor = await buildEditor(DOC);
    const size = editor.state.doc.content.size;
    const CANDIDATES = ["left", "center", "right", "justify"] as const;

    // Every interesting selection shape: each of the three align values
    // alone, two same-aligned blocks, mixed alignments, and the whole doc.
    const cases: { label: string; select: (e: Editor) => void }[] = [
      {
        label: "caret in the right-aligned heading",
        select: (e) => e.commands.setTextSelection(2),
      },
      {
        label: "caret in a center-aligned paragraph",
        select: (e) => e.commands.setTextSelection(20),
      },
      {
        label: "caret in the plain paragraph",
        select: (e) => e.commands.setTextSelection(size - 4),
      },
      {
        label: "range over both center paragraphs",
        select: (e) => e.commands.setTextSelection({ from: 15, to: 33 }),
      },
      {
        label: "range over a center and a plain paragraph (mixed)",
        select: (e) => e.commands.setTextSelection({ from: 15, to: size - 2 }),
      },
      {
        label: "range over the whole document",
        select: (e) => e.commands.setTextSelection({ from: 1, to: size - 1 }),
      },
    ];

    for (const { label, select } of cases) {
      const tb = createToolbarState(() => editor);
      select(editor);
      tb.refreshToolbar();
      // What a probe reading tiptap directly would have concluded.
      const tiptapVerdict =
        (["justify", "right", "center", "left"] as const).find((a) =>
          editor.isActive({ textAlign: a } as never),
        ) ?? "left";
      expect(tb.tb.align, label).toBe(tiptapVerdict);
    }

    // And the specific answers, so a change that made both sides agree on
    // the wrong value would still fail here.
    expect(await toolbarAlignFor(editor, (e) => e.commands.setTextSelection(2))).toBe("right");
    expect(await toolbarAlignFor(editor, (e) => e.commands.setTextSelection(20))).toBe("center");
    expect(await toolbarAlignFor(editor, (e) => e.commands.setTextSelection(size - 4))).toBe(
      "left",
    );
    expect(
      await toolbarAlignFor(editor, (e) => e.commands.setTextSelection({ from: 15, to: 33 })),
    ).toBe("center");
    expect(
      await toolbarAlignFor(editor, (e) => e.commands.setTextSelection({ from: 15, to: size - 2 })),
    ).toBe("left");
    expect(CANDIDATES).toHaveLength(4);
    editor.destroy();
  });

  it("reports left for a document with no alignment at all", async () => {
    const editor = await buildEditor("<p>one</p><p>two</p>");
    expect(await toolbarAlignFor(editor, (e) => e.commands.setTextSelection(2))).toBe("left");
    expect(
      await toolbarAlignFor(editor, (e) =>
        e.commands.setTextSelection({ from: 1, to: editor.state.doc.content.size - 1 }),
      ),
    ).toBe("left");
    editor.destroy();
  });

  it("probes undo/redo through ONE can() chain per refresh", async () => {
    // `can()` rebuilds the command table on every call, which is costly on each keystroke, so the
    // calls are counted.
    const editor = await buildEditor("<p>hello</p>");
    let canCalls = 0;
    const realCan = editor.can.bind(editor);
    (editor as unknown as { can: () => unknown }).can = () => {
      canCalls++;
      return realCan();
    };
    const tb = createToolbarState(() => editor);
    tb.refreshToolbar();
    expect(canCalls).toBe(1);
    editor.destroy();
  });
});
