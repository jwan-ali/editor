/**
 */
import { describe, expect, it } from "vitest";
import { Editor } from "@tiptap/core";
import { TextAlign } from "@tiptap/extension-text-align";
import { createContentExtensions } from "../extensions";
import { createToolbarState } from "./toolbar.svelte";

/**
 * `readToolbar` does not ask tiptap "is this align active?" four times — it
 * walks the selection once and computes the same answer (see `activeAligns`).
 * That is a reimplementation of a library helper, so the contract worth pinning
 * is not "the toolbar reports the right align" but "this agrees with
 * `editor.isActive({ textAlign })` everywhere", plus the schema invariant that
 * makes the mark half of an `isMarkActive` probe dead weight.
 *
 * A real editor is required — the whole question is about `doc.nodesBetween` and
 * selection coverage arithmetic, neither of which a mock can exercise.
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
    // The premise of dropping `isMarkActive`: with
    // `type === null` it keeps every mark range and then requires
    // `objectIncludes(mark.attrs, { textAlign })`, so it could only ever
    // match a MARK carrying the attribute. `TextAlign` is configured for two
    // node types. If a future extension adds a `textAlign` mark, this fails
    // and the probe has to come back.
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
    // The other half of the same premise: the probe reproduces tiptap's node
    // check — `if (!type && !node.isBlock) return` — so a non-block node
    // carrying `textAlign` would count here and not in
    // `editor.isActive({textAlign})`, and the two would disagree while the six
    // equivalence cases below still passed.
    //
    // Today `TextAlign` is configured for `['heading', 'paragraph']` and both
    // are blocks, so this passes trivially — which is the point.
    const editor = await buildEditor(DOC);
    const declaring = Object.entries(editor.schema.nodes)
      .filter(([, n]) => Object.keys(n.spec.attrs ?? {}).includes("textAlign"))
      .map(([name, n]) => {
        expect(n.isBlock, `node ${name} declares textAlign but is not a block`).toBe(true);
        return name;
      })
      .sort();
    // And the configuration is what the probe's docstring names, so a change
    // to it is a visible diff rather than a new assumption.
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
    // `CommandManager.createCan()` rebuilds the whole chainable command table
    // per call, so two calls per keystroke cost more than the other fifteen
    // probes combined (53.5 us vs 20.7 us measured, against a 59–77 us total
    // collapsed-caret refresh). Counted here against a real editor because
    // the cost is inside tiptap, not inside our call site.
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
