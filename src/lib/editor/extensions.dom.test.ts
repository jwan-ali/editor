/**
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { resolve } from "node:path";
import { Editor, type JSONContent } from "@tiptap/core";
import { MarkdownManager } from "@tiptap/markdown";
import { isSafeCssColor } from "./constants";
import { blankSourceComments } from "./testing/fence-blank";
import {
  createClientExtensions,
  safeTextAlign,
  createExportExtensions,
  createImportExtensions,
  mayHaveCodeBlock,
} from "./extensions";
import { readSource } from "./testing/read-source";

// Keep the real slash-command module (the factory's dynamic import is what we
// assert) but stub its heavy leaves — @lucide/svelte compiles ~12 individual
// icon components and SlashCommandList pulls the svelte mount runtime — which
// made this file time out when run in isolation (cold vitest transform cache).
vi.mock("@lucide/svelte", () => ({
  Heading1: {},
  Heading2: {},
  Heading3: {},
  Heading4: {},
  Image: {},
  List: {},
  ListChecks: {},
  ListOrdered: {},
  Minus: {},
  Quote: {},
  SquareCode: {},
  Table2: {},
  Text: {},
}));
// The kit barrel is a heavy leaf too: it compiles every component.
vi.mock("@ja/ui", () => ({ claimEscape: () => {} }));
vi.mock("./components/SlashCommandList.svelte", () => ({ default: {} }));

function names(exts: { name: string }[]): string[] {
  return exts.map((e) => e.name);
}

// The slash graph is loaded by a DYNAMIC import inside the factory — the tiptap
// suggestion surface plus the lowlight grammars — and it is by far the heaviest
// thing this file does: whichever test first asks for `withSlash: true` pays it,
// measured at ~2.8s against vitest's default 5s per-test budget, and every test
// after it costs 1–3ms because the module cache is warm.
//
// So the cost was landing inside a test's budget, which made it a function of
// machine load rather than of the code. It is not a slow test; it is a slow LOAD,
// and the two want different budgets. A hook is the right owner for that, and
// giving it its own explicit timeout says the number is deliberate: it is a bound
// on a transform-cache state, not on any assertion in this file.
//
// It also removes the file's order-sensitivity: `-t 'client with slash'` run on
// its own would otherwise pay the load inside the 5s test budget.
beforeAll(async () => {
  await createClientExtensions({ withSlash: true });
}, 30_000);

describe("extensions factories", () => {
  it("client includes TextStyle when called with defaults", async () => {
    const exts = await createClientExtensions();
    expect(names(exts as { name: string }[])).toContain("textStyle");
    expect(names(exts as { name: string }[])).toContain("color");
  });

  it("client with slash adds slashCommand", async () => {
    const exts = await createClientExtensions({ withSlash: true });
    expect(names(exts as { name: string }[])).toContain("slashCommand");
  });

  it("client without slash omits slashCommand", async () => {
    const exts = await createClientExtensions({ withSlash: false });
    expect(names(exts as { name: string }[])).not.toContain("slashCommand");
  });

  it("client includes the task-list toggle keymap (toolbar shortcut is real)", async () => {
    const exts = await createClientExtensions({ withSlash: true });
    expect(names(exts as { name: string }[])).toContain("edTaskListKeymap");
  });

  it("server sets stay keymap-free (no edit affordances)", async () => {
    const [i, e] = await Promise.all([createImportExtensions(), createExportExtensions()]);
    expect(names(i as { name: string }[])).not.toContain("edTaskListKeymap");
    expect(names(e as { name: string }[])).not.toContain("edTaskListKeymap");
  });

  it("placeholder advertises slash only where the palette works", async () => {
    type Hint = (props: { editor: { isEditable: boolean } }) => string;
    const placeholderOf = async (withSlash: boolean) =>
      (
        (await createClientExtensions({ withSlash })) as {
          name: string;
          options: { placeholder?: unknown };
        }[]
      ).find((e) => e.name === "placeholder")?.options.placeholder as Hint;
    const hint = await placeholderOf(true);
    const editable = { editor: { isEditable: true } };
    const locked = { editor: { isEditable: false } };
    expect(hint(editable)).toContain("/");
    expect(hint(locked)).not.toContain("/");
    expect((await placeholderOf(false))(editable)).not.toContain("/");
    const withSlash = (await createClientExtensions({ withSlash: true })) as {
      name: string;
      options: object;
    }[];
    expect(
      (
        withSlash.find((e) => e.name === "placeholder")?.options as {
          showOnlyWhenEditable?: boolean;
        }
      ).showOnlyWhenEditable,
    ).toBe(false);
  });

  it("renders authored colors with a theme-adjustable marker", async () => {
    const extensions = await createImportExtensions();
    const host = document.createElement("div");
    document.body.appendChild(host);
    const editor = new Editor({
      extensions,
      element: host,
      contentType: "json",
      content: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              {
                type: "text",
                text: "colored",
                marks: [{ type: "textStyle", attrs: { color: "#ef4444" } }],
              },
            ],
          },
        ],
      },
    });
    try {
      expect(editor.getHTML()).toContain('data-ed-color="#ef4444"');
    } finally {
      editor.destroy();
      host.remove();
    }
  });

  it("drops unsafe table alignment values before rendering", async () => {
    const extensions = await createImportExtensions();
    const host = document.createElement("div");
    document.body.append(host);
    const editor = new Editor({
      extensions,
      element: host,
      contentType: "json",
      content: {
        type: "doc",
        content: [
          {
            type: "table",
            content: [
              {
                type: "tableRow",
                content: [
                  {
                    type: "tableCell",
                    attrs: { align: "center; position: fixed" },
                    content: [{ type: "paragraph", content: [{ type: "text", text: "x" }] }],
                  },
                ],
              },
            ],
          },
        ],
      },
    });
    try {
      expect(editor.getHTML()).not.toContain("position: fixed");
    } finally {
      editor.destroy();
      host.remove();
    }
  });

  // The POSITIVE half of the gate above. `safeTableCell` re-derives the cell's
  // `align` from `TABLE_ALIGNMENTS`, but it read it off `attrs.align` — and
  // `@tiptap/extension-table`'s align attribute renders
  // `{ style: 'text-align: ' + align }` and NEVER emits an `align` HTML
  // attribute, because ProseMirror runs every attribute through its own
  // `renderHTML` before the NODE's renderHTML sees `HTMLAttributes`.
  //
  // So `align` is always `undefined`, the allow-list test always fails, and
  // the override's only surviving effect is the unconditional `delete
  // attrs.style`: every VALID alignment is dropped on the way out while
  // `safe-content.ts` accepts it on the way in. See
  // docs/details/editor-safe-content.md §The cell `align` gate, in name only.
  it("keeps a safe table alignment on the way OUT, not just drops the unsafe one", async () => {
    const extensions = await createImportExtensions();
    const host = document.createElement("div");
    document.body.append(host);
    const editor = new Editor({
      extensions,
      element: host,
      contentType: "json",
      content: {
        type: "doc",
        content: [
          {
            type: "table",
            content: [
              {
                type: "tableRow",
                content: ["center", "right", "left"].map((align) => ({
                  type: "tableCell",
                  attrs: { align },
                  content: [{ type: "paragraph", content: [{ type: "text", text: align }] }],
                })),
              },
            ],
          },
        ],
      },
    });
    try {
      const html = editor.getHTML();
      expect(html).toContain("text-align: center");
      expect(html).toContain("text-align: right");
      expect(html).toContain("text-align: left");
    } finally {
      editor.destroy();
      host.remove();
    }
  });

  it("renders a header cell alignment as well as a body cell (th twin of the gate)", async () => {
    const extensions = await createImportExtensions();
    const host = document.createElement("div");
    document.body.append(host);
    const editor = new Editor({
      extensions,
      element: host,
      contentType: "json",
      content: {
        type: "doc",
        content: [
          {
            type: "table",
            content: [
              {
                type: "tableRow",
                content: [
                  {
                    type: "tableHeader",
                    attrs: { align: "center" },
                    content: [{ type: "paragraph", content: [{ type: "text", text: "h" }] }],
                  },
                ],
              },
            ],
          },
        ],
      },
    });
    try {
      expect(editor.getHTML()).toContain("text-align: center");
    } finally {
      editor.destroy();
      host.remove();
    }
  });

  it("re-derives alignment from the allow-list, so an unsafe value fails closed", async () => {
    // The gate that has to keep holding: the value is re-derived from
    // `TABLE_ALIGNMENTS` and re-EMITTED, never passed through. So a smuggled
    // SECOND declaration is discarded while a legitimate leading
    // `text-align` survives — the style attribute ends up containing exactly
    // the re-derived declaration and nothing else.
    const extensions = await createImportExtensions();
    const host = document.createElement("div");
    document.body.append(host);
    const editor = new Editor({
      extensions,
      element: host,
      contentType: "json",
      content: {
        type: "doc",
        content: [
          {
            type: "table",
            content: [
              {
                type: "tableRow",
                content: [
                  {
                    type: "tableCell",
                    attrs: { align: "center; position: fixed" },
                    content: [{ type: "paragraph", content: [{ type: "text", text: "x" }] }],
                  },
                ],
              },
            ],
          },
        ],
      },
    });
    try {
      const html = editor.getHTML();
      expect(html).not.toContain("position: fixed");
      // The td's style attribute holds EXACTLY the re-derived declaration —
      // one entry, and it is the allow-listed one. Compared as a set
      // because the DOM normalises the value (`text-align: center;`).
      const declarations = (/<td[^>]*\sstyle="([^"]*)"/.exec(html)?.[1] ?? "")
        .split(";")
        .map((d) => d.trim())
        .filter(Boolean);
      expect(declarations).toEqual(["text-align: center"]);
    } finally {
      editor.destroy();
      host.remove();
    }
  });

  it("emits no style at all when the alignment itself is not allow-listed", async () => {
    // The other half of "fails closed": an alignment the set does not contain
    // must produce NO style attribute, rather than a sanitised near-miss.
    const extensions = await createImportExtensions();
    const host = document.createElement("div");
    document.body.append(host);
    const editor = new Editor({
      extensions,
      element: host,
      contentType: "json",
      content: {
        type: "doc",
        content: [
          {
            type: "table",
            content: [
              {
                type: "tableRow",
                content: [
                  {
                    type: "tableCell",
                    attrs: { align: "url(https://evil.example/x)" },
                    content: [{ type: "paragraph", content: [{ type: "text", text: "x" }] }],
                  },
                ],
              },
            ],
          },
        ],
      },
    });
    try {
      const html = editor.getHTML();
      expect(html).not.toContain("text-align");
      expect(html).not.toContain("url(");
    } finally {
      editor.destroy();
      host.remove();
    }
  });

  it("drops unsafe authored style values before rendering", async () => {
    expect(isSafeCssColor("#ef4444")).toBe(true);
    expect(isSafeCssColor("rgb(1 2 3 / 50%)")).toBe(true);
    expect(isSafeCssColor("red; position: fixed")).toBe(false);
    expect(isSafeCssColor("url(https://example.com/x)")).toBe(false);
    const extensions = await createImportExtensions();
    const host = document.createElement("div");
    document.body.appendChild(host);
    const editor = new Editor({
      extensions,
      element: host,
      contentType: "json",
      content: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              {
                type: "text",
                text: "unsafe",
                marks: [{ type: "textStyle", attrs: { color: "red; position: fixed" } }],
              },
            ],
          },
        ],
      },
    });
    try {
      const html = editor.getHTML();
      expect(html).not.toContain("position: fixed");
      expect(html).not.toContain("--ed-authored-color");
    } finally {
      editor.destroy();
      host.remove();
    }
  });

  it("export set includes TextStyle (setColor guard)", async () => {
    const exts = await createExportExtensions();
    expect(names(exts as { name: string }[])).toContain("textStyle");
  });

  it("import set does NOT need TextStyle (no color)", async () => {
    const exts = await createImportExtensions();
    expect(names(exts as { name: string }[])).toContain("image");
  });

  it("all three sets contain SafeLink (no raw link)", async () => {
    const [c, i, e] = await Promise.all([
      createClientExtensions(),
      createImportExtensions(),
      createExportExtensions(),
    ]);
    for (const set of [c, i, e]) {
      expect(names(set as { name: string }[])).toContain("link");
    }
  });

  // TrailingNode (StarterKit default) appends an empty paragraph after a
  // trailing non-paragraph block on the first transaction: opening a page
  // ending with a heading/image/table and clicking once lit the host dirty
  // indicator with no visible change. It stays disabled in baseExtensions;
  // this pins the behaviour on the real edit-mode set.
  it("a selection-only transaction on trailing non-paragraph blocks fires no update", async () => {
    const extensions = await createClientExtensions({ withSlash: true });
    const docs: JSONContent[] = [
      {
        type: "doc",
        content: [
          { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Hi" }] },
        ],
      },
      {
        type: "doc",
        content: [
          {
            type: "table",
            content: [
              {
                type: "tableRow",
                content: [
                  {
                    type: "tableCell",
                    content: [{ type: "paragraph", content: [{ type: "text", text: "a" }] }],
                  },
                ],
              },
            ],
          },
        ],
      },
      {
        type: "doc",
        content: [{ type: "image", attrs: { src: "/x.png", alt: "x" } }],
      },
    ];
    for (const content of docs) {
      let updates = 0;
      const editor = new Editor({
        extensions,
        contentType: "json",
        content,
        onUpdate: () => updates++,
      });
      const before = JSON.stringify(editor.getJSON());
      // What a plain click dispatches: selection-only, no doc change.
      editor.commands.setTextSelection(2);
      expect(updates).toBe(0);
      expect(JSON.stringify(editor.getJSON())).toBe(before);
      editor.destroy();
    }
  });

  // The toolbar advertises Mod+Shift+9 for Task list. Tiptap ships no
  // binding for toggleTaskList, so the client-only keymap extension is what
  // makes that label real — this drives the real keymap plugin (a DOM
  // keydown, the same path a user's keystroke takes) rather than trusting
  // the extension's presence in the set.
  it("the Task-list toolbar shortcut (Mod+Shift+9) actually toggles the list", async () => {
    const extensions = await createClientExtensions();
    const host = document.createElement("div");
    document.body.appendChild(host);
    const editor = new Editor({
      extensions,
      element: host,
      contentType: "json",
      content: {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text: "x" }] }],
      },
    });
    try {
      editor.commands.setTextSelection(1);
      expect(editor.isActive("taskList")).toBe(false);
      // `Mod` resolves to Ctrl on the jsdom platform (ProseMirror's own
      // mac sniff), so fire Ctrl here — the keymap binding is the same.
      // Dispatch on view.dom (the contenteditable ProseMirror binds),
      // not the host element.
      editor.view.dom.dispatchEvent(
        new KeyboardEvent("keydown", { key: "9", shiftKey: true, ctrlKey: true, bubbles: true }),
      );
      expect(editor.isActive("taskList")).toBe(true);
    } finally {
      editor.destroy();
      host.remove();
    }
  });

  it("the Divider toolbar shortcut inserts a horizontal rule", async () => {
    const extensions = await createClientExtensions();
    const host = document.createElement("div");
    document.body.appendChild(host);
    const editor = new Editor({
      extensions,
      element: host,
      contentType: "json",
      content: { type: "doc", content: [{ type: "paragraph" }] },
    });
    try {
      editor.view.dom.dispatchEvent(
        new KeyboardEvent("keydown", { key: "-", altKey: true, ctrlKey: true, bubbles: true }),
      );
      expect(editor.getJSON().content?.some((node) => node.type === "horizontalRule")).toBe(true);
    } finally {
      editor.destroy();
      host.remove();
    }
  });

  it("rejects unsafe markdown image destinations and escapes image markdown", async () => {
    const extensions = await createImportExtensions();
    const manager = new MarkdownManager({ extensions });
    const parsed = manager.parse("![x](javascript:alert(1))");
    expect(JSON.stringify(parsed)).not.toContain("javascript:");
    expect(JSON.stringify(parsed)).not.toContain('"type":"image"');
    const rendered = manager.serialize({
      type: "doc",
      content: [{ type: "image", attrs: { src: "/uploads/a(b).png", alt: "a]b", title: 'a "b"' } }],
    });
    // Parens in the destination are percent-encoded — left literal they
    // terminate the destination early and change the parsed src.
    expect(rendered).toContain('![a\\]b](</uploads/a%28b%29.png> "a \\"b\\"")');
  });

  it("escapes alt text on the no-source branch too, not only the sourced one", async () => {
    // `renderMarkdown` must escape the alt on BOTH branches: the degraded one
    // (`if (!src) return String(alt)`) returned it RAW, so an image whose
    // source fails the gate emitted `](x) ![y` verbatim — which re-parses as
    // INLINE MARKDOWN on the way back in, turning an untrusted alt into
    // structure.
    //
    // Reachable without a hostile host: `EditorFns.setJSON` only checks
    // `type === 'doc'` (`mount-editor.ts`), so any document that did not come
    // through `hasSafeContentAttributes` — a Word import, an `internals` seam
    // caller — serializes through here.
    const extensions = await createImportExtensions();
    const manager = new MarkdownManager({ extensions });
    const escape = (alt: string) => alt.replace(/\\/g, "\\\\").replace(/[[\]]/g, "\\$&");
    for (const alt of ["](x) ![y", "a]b", "](javascript:alert(1))"]) {
      const rendered = manager.serialize({
        type: "doc",
        content: [
          {
            type: "image",
            attrs: { src: "javascript:alert(1)", alt },
          },
        ],
      });
      // The degraded branch drops the source, so all that is left to emit is
      // the alt — and it has to be the SAME escaped string the sourced branch
      // interpolates. (A naive `not.toContain('](')` would be wrong here: the
      // escaped `\](x)` still contains `](` as a substring.)
      expect(rendered, `unescaped alt leaked: ${alt}`).toBe(escape(alt));
    }
    // And the round trip is what makes it structural: re-parsing the escaped
    // output must NOT produce a link or an image node out of the alt text.
    const reparsed = manager.parse(
      manager.serialize({
        type: "doc",
        content: [{ type: "image", attrs: { src: "javascript:alert(1)", alt: "](x) ![y" } }],
      }),
    );
    expect(JSON.stringify(reparsed)).not.toContain("javascript:");
  });
});

describe("a renderHTML override must keep the extension HTMLAttributes merge", () => {
  // Overriding `renderHTML` REPLACES upstream's whole implementation, and
  // upstream's is `['img', mergeAttributes(this.options.HTMLAttributes,
  // HTMLAttributes)]`. An override that returns the attrs bare loses a host's
  // configured `HTMLAttributes` on every render while the extension still
  // advertises the extension point. Latent today (the shipped set configures
  // neither), which is exactly why it needs a fence.
  //
  // Fenced on SHAPE, because the defect is the ABSENCE of a call and no
  // rendered output can distinguish it at the default configuration.
  function source(): string {
    return readSource(resolve(process.cwd(), "src/lib/editor/extensions.ts"));
  }

  /**
   * The body of every `renderHTML` in a source, BRACE-MATCHED.
   *
   * **The method's OWN body, not "a `renderHTML` somewhere after another one".**
   * The reader this replaces stopped at the next line that happened to be
   * indented with two tabs — an INDENTATION, not the end of the method — so an
   * override whose body did not contain one swallowed whatever followed it, and
   * a LATER override's text could then answer for the one under test. The
   * fence's own filter made that worse rather than better: it only applied the
   * merge check to bodies containing two hard-coded return shapes, so a THIRD
   * override returning a node spec was never checked at all.
   *
   * The parameter list is skipped by MATCHING PARENS, because these
   * overrides' parameter TYPES are object literals (`{ node, HTMLAttributes }:
   * { … }`) and the first `{` after the keyword is inside the signature rather
   * than in the body.
   *
   * Comments are blanked FIRST: `extensions.ts` explains the image override's
   * merge in prose that NAMES `renderHTML`, and a reader that cannot tell a
   * mention from a method reads the prose as a third override.
   *
   * The evidence that the old reader could not fail: on a COPY of
   * `extensions.ts` with the image override's merge removed, it reported
   * NOTHING, while this one reports the bare `return`.
   */
  function renderHtmlBodies(src: string): string[] {
    const code = blankSourceComments(src);
    const bodies: string[] = [];
    for (const m of code.matchAll(/\brenderHTML\b/g)) {
      const paren = code.indexOf("(", m.index);
      if (paren === -1) continue;
      const afterParams = matchPair(code, paren, "(", ")");
      if (afterParams === -1) continue;
      const brace = code.indexOf("{", afterParams);
      if (brace === -1) continue;
      const end = matchPair(code, brace, "{", "}");
      if (end === -1) continue;
      bodies.push(code.slice(brace + 1, end));
    }
    return bodies;
  }

  /** The index of the closer matching the opener at `open`, or -1. */
  function matchPair(code: string, open: number, opener: string, closer: string): number {
    let depth = 0;
    for (let i = open; i < code.length; i++) {
      if (code[i] === opener) depth++;
      else if (code[i] === closer && --depth === 0) return i;
    }
    return -1;
  }

  /**
   * The node-spec returns that hand the attributes back WITHOUT merging them.
   *
   * A node spec is an ARRAY (`['img', …]`, `[tag, …]`); the attribute-level
   * renderers return an OBJECT (`{ style: … }`) and are a different construct —
   * they have no `HTMLAttributes` to merge.
   */
  function unmergedNodeSpecs(src: string): string[] {
    const out: string[] = [];
    for (const body of renderHtmlBodies(src)) {
      for (const m of body.matchAll(/return\s*\[[^\]]*\]/g)) {
        if (!/\bmergeAttributes\s*\(/.test(m[0])) out.push(m[0].trim());
      }
    }
    return out;
  }

  it("both overrides merge rather than return attrs bare", () => {
    // Every override that returns a node spec, not the two shapes this fence
    // used to look for: a third override cannot answer for a broken one.
    expect(unmergedNodeSpecs(source())).toEqual([]);
    // …and the two node overrides really are read, so an empty result is not
    // "the reader found nothing".
    const nodeSpecs = renderHtmlBodies(source()).filter((body) => /return\s*\[/.test(body));
    expect(nodeSpecs.length, "the node overrides are read").toBeGreaterThanOrEqual(2);
  });

  it("the reader reads the override it is about, so a broken one cannot hide", () => {
    // THE MUTATION, inline: an override that drops the merge is caught, and it
    // is caught in ITS OWN body.
    const broken = [
      "x.extend({",
      "\trenderHTML({ HTMLAttributes }) {",
      "\t\treturn ['img', HTMLAttributes];",
      "\t}",
      "});",
    ].join("\n");
    expect(unmergedNodeSpecs(broken)).toEqual(["return ['img', HTMLAttributes]"]);
    // And a GOOD override beside a broken one does not answer for it: the
    // reader scopes each body to its own method, so the good one's
    // `mergeAttributes` cannot stand in for the broken one's missing one.
    const mixed = [
      "x.extend({",
      "\trenderHTML({ HTMLAttributes }) {",
      "\t\treturn ['img', mergeAttributes(HTMLAttributes)];",
      "\t},",
      "\trenderHTML({ HTMLAttributes }) {",
      "\t\treturn ['img', HTMLAttributes];",
      "\t}",
      "});",
    ].join("\n");
    expect(unmergedNodeSpecs(mixed)).toEqual(["return ['img', HTMLAttributes]"]);
  });

  it("no renderHTML override returns a bare attrs object", () => {
    const src = source();
    // The exact bare-attrs shapes to forbid.
    expect(src).not.toMatch(/return \['img', HTMLAttributes\]/);
    expect(src).not.toMatch(/return \['img', safeAttrs\]/);
    expect(src).not.toMatch(/return \[tag, attrs, 0\]/);
  });
});

describe("textAlign is re-gated on the render path", () => {
  // `TextAlign` declares its attribute through `addAttributes`, and that
  // attribute's `renderHTML` interpolates whatever the node carries straight
  // into a `style` attribute. Every other audited attribute has a second gate
  // on the way out; without one the depth-capped store-time walk is the only
  // enforcement, and a document nested past `MAX_CONTENT_WALK_DEPTH` is never
  // checked at all. See docs/details/editor-safe-content.md §`TEXT_ALIGNMENTS`
  // is exported because the render path needs it too.
  async function renderStyle(align: unknown, atDepth = 0): Promise<string | null> {
    const editor = new Editor({
      extensions: await createClientExtensions(),
      content: nest(atDepth, {
        type: "paragraph",
        attrs: { textAlign: align },
        content: [{ type: "text", text: "a" }],
      }) as JSONContent,
    });
    try {
      return editor.view.dom.querySelector("p")?.getAttribute("style") ?? null;
    } finally {
      editor.destroy();
    }
  }
  function nest(depth: number, inner: unknown) {
    let n = inner;
    for (let i = 0; i < depth; i++) n = { type: "blockquote", content: [n] };
    return { type: "doc", content: [n] };
  }

  it("keeps every allowlisted value", async () => {
    for (const align of ["left", "center", "right", "justify"]) {
      // jsdom normalises the declaration, hence the trailing `;`.
      expect(await renderStyle(align)).toBe(`text-align: ${align};`);
    }
  });

  it("emits no style at all for a value outside the allowlist", async () => {
    // The override mirrors the shape it replaces, so the failure mode is "no
    // alignment" rather than "wrong alignment".
    expect(await renderStyle('center;background:url("https://evil.example/beacon")')).toBe(null);
    expect(await renderStyle("url(x)")).toBe(null);
    expect(await renderStyle(123)).toBe(null);
    expect(await renderStyle("")).toBe(null);
  });

  it("gates the deep payload the store-time walk cannot reach", async () => {
    // The whole point: past `MAX_CONTENT_WALK_DEPTH` `hasSafeContentAttributes`
    // accepts the subtree uninspected, so this is the only gate standing
    // between that document and a live style attribute.
    expect(await renderStyle('center;background:url("https://evil.example/beacon")', 101)).toBe(
      null,
    );
    expect(await renderStyle("center", 101)).toBe("text-align: center;");
  });

  it("parse and render consult the SAME alignment set, whatever the host configures", async () => {
    // `renderHTML` consults the module's `TEXT_ALIGNMENTS` — the stored-content
    // security gate — while `parseHTML` consulted `options.alignments`, the
    // base's own option. Equal for the shipped
    // `TextAlign.configure({ types: [...] })`, so nothing observed it.
    //
    // A host configuring `alignments: ['start']` got a mark set that PARSED
    // `start` and then silently DROPPED it at render. Fail-closed, so it is a
    // data-loss bug rather than a security one — and invisible, because there is
    // no style, no warning and no error, just alignment that silently vanishes.
    // `safeTextAlign` is reached directly because `createClientExtensions`
    // hard-codes the shipped config — the one configuration that cannot observe
    // the bug.
    const [{ TextAlign }, { StarterKit }] = await Promise.all([
      import("@tiptap/extension-text-align"),
      import("@tiptap/starter-kit"),
    ]);
    const build = (alignments: string[]) =>
      new Editor({
        extensions: [
          StarterKit,
          safeTextAlign(TextAlign.configure({ types: ["paragraph"], alignments })),
        ],
        content: "<p>a</p>",
      });

    /**
     * The PARSED attribute, not the rendered style.
     *
     * Asserting on the rendered `style` cannot see this bug at all: `start` is
     * dropped by `renderHTML` either way. The difference is one layer down —
     * whether the value is CARRIED INTO THE DOCUMENT — and that is also where it
     * matters, because a node holding an unrenderable alignment re-renders to
     * nothing and serialises an attribute no reader can honour.
     */
    function parseAlign(editor: Editor, align: string): unknown {
      editor.commands.setContent(`<p style="text-align: ${align}">x</p>`);
      return editor.state.doc.firstChild?.attrs.textAlign;
    }

    const editor = build(["start", "center"]);
    try {
      // Never enters the document, so there is nothing for the render gate to
      // have to drop.
      expect(parseAlign(editor, "start")).toBe(null);
      // …and `center`, which IS renderable, still round-trips — so the
      // intersection is not simply "reject everything the host configured".
      expect(parseAlign(editor, "center")).toBe("center");
      expect(editor.view.dom.querySelector("p")!.getAttribute("style")).toBe("text-align: center;");
    } finally {
      editor.destroy();
    }

    // Non-vacuity on the intersection: the shipped list parses every value the
    // render gate allows, so the intersection is not narrower than the render
    // gate's own allowlist.
    const shipped = build(["left", "center", "right", "justify"]);
    try {
      for (const align of ["left", "center", "right", "justify"]) {
        expect(parseAlign(shipped, align)).toBe(align);
      }
    } finally {
      shipped.destroy();
    }
  });

  it("keeps the base extension’s own parseHTML behaviour", async () => {
    // `safeTextAlign` reimplements the base's `addGlobalAttributes` rather
    // than patching it (the only public route to the base's field is
    // `this.parent`, which is tiptap internals). `types`, `default` and
    // `parseHTML` are reproduced line for line, so this pins the half of the
    // copy that has to keep matching upstream.
    const editor = new Editor({
      extensions: await createClientExtensions(),
      content: '<p style="text-align: center">a</p><p style="text-align: sideways">b</p><p>c</p>',
    });
    try {
      const ps = [...editor.view.dom.querySelectorAll("p")];
      expect(ps[0]!.getAttribute("style")).toBe("text-align: center;");
      // Not in `alignments` → the base falls back to `defaultAlignment`
      // (null here), so the node carries no alignment at all.
      expect(ps[1]!.getAttribute("style")).toBe(null);
      expect(ps[2]!.getAttribute("style")).toBe(null);
    } finally {
      editor.destroy();
    }
  });
});

/**
 * The grammar chunk is loaded only when the document can contain a code block.
 *
 * The probe is deliberately one-sided: the POSITIVE cases are the ones that must
 * never regress into a false negative, because a false negative drops the syntax
 * highlighting and the language menu. Only the clearly-single-line case answers
 * no. See docs/details/editor-code-blocks.md §Grammar loading.
 */
describe("mayHaveCodeBlock", () => {
  it("finds a stored-JSON code block", () => {
    // The shape `initialValue` actually has (`types.ts`).
    expect(mayHaveCodeBlock('{"type":"doc","content":[{"type":"codeBlock"}]}')).toBe(true);
    expect(mayHaveCodeBlock('{"type":"codeBlock","attrs":{"language":"ts"}}')).toBe(true);
  });

  it("finds fenced markdown, either fence character", () => {
    expect(mayHaveCodeBlock("intro\n\n```ts\nconst a = 1;\n```\n")).toBe(true);
    expect(mayHaveCodeBlock("~~~\nplain\n~~~\n")).toBe(true);
    // An INDENTED fence — the fence marker does not have to be in column 0 for
    // a list item's fenced block, and the regex allows leading whitespace for
    // exactly that.
    expect(mayHaveCodeBlock("- item\n\n  ```ts\n  const a = 1;\n  ```\n")).toBe(true);
  });

  it("does NOT treat inline code as a code block", () => {
    // The negative half, and it is a real distinction rather than a gap in the
    // probe: `` `x` `` and even ``` ```x``` ``` mid-line are INLINE code, which
    // markdown renders as a `code` MARK on a text node — not a `codeBlock` node.
    expect(mayHaveCodeBlock("use `const a = 1;` here")).toBe(false);
    expect(mayHaveCodeBlock("text ```inline``` more")).toBe(false);
  });

  it("finds an INDENTED markdown code block, which has no marker", () => {
    // The case a fence-only probe gets wrong, and the reason "no fence" cannot
    // mean "no code block".
    expect(mayHaveCodeBlock("intro:\n\n    const a = 1;\n")).toBe(true);
    expect(mayHaveCodeBlock("intro:\n\tconst a = 1;\n")).toBe(true);
  });

  it("answers yes for anything it cannot decide — the expensive direction", () => {
    expect(mayHaveCodeBlock("")).toBe(true);
    expect(mayHaveCodeBlock("   \n  ")).toBe(true);
    expect(mayHaveCodeBlock(null)).toBe(true);
    expect(mayHaveCodeBlock(undefined)).toBe(true);
    // Multi-line prose is not confidently decidable from a cheap regex.
    expect(mayHaveCodeBlock("one\ntwo\n")).toBe(true);
    // A non-string is not something this can inspect at all.
    expect(mayHaveCodeBlock(42 as unknown as string)).toBe(true);
  });

  it("answers no only for a single line with no marker of any kind", () => {
    expect(mayHaveCodeBlock("just a sentence")).toBe(false);
    expect(mayHaveCodeBlock("  padded  ")).toBe(false);
  });

  it("bounds the superlinear fence probe, so host content cannot block the mount", () => {
    // THE MUTATION THIS GUARDS: deleting the `trimmed.length >
    // MAX_SHAPE_TEST_LENGTH` line makes the TIMING assertion below fail.
    //
    // `/^\s*(?:```|~~~)/m` is quadratic in the length of a blank-line run: `\s`
    // matches `\n`, and `^` restarts at every line start, so each of the *k*
    // line-starts re-scans the rest of the run. `initialContent` is a
    // host-facing argument on the PUBLIC barrel (`index.ts`), so a host
    // passing markdown with a long blank-line run would block the main thread
    // at mount.
    //
    // ONE magnitude with a budget that has three orders of magnitude of
    // margin, which is what makes this deterministic. A ratio over two sizes
    // was tried and REMOVED: both samples sat above the gate, so the "curve"
    // compared two no-ops costing ~0.02 ms each — and a ratio of two near-zero
    // samples measures GC and scheduler noise, which is how it reported 81x
    // under a loaded worker pool while the gate was present and working.
    //
    // Measured on Node 24: the gated path costs ~0.02 ms at this size and the
    // ungated one 1.87 s (7 ms at 2 000 newlines, 1 872 ms at 32 000), so
    // deleting the gate overshoots this budget by more than an order of
    // magnitude even on a machine several times slower than the one that set
    // it.
    //
    // The leading `x` is load-bearing: a pure newline run is caught by the
    // `trimmed === ''` short-circuit two lines above the regex, so the
    // "ungated" measurement reads fast and the fence passes whether or not the
    // gate exists.
    const blankRun = (n: number) => `x${"\n".repeat(n)}y`;
    // Warm the JIT on a sample that is itself gated: without it the measured
    // call pays the regex engines' compilation.
    mayHaveCodeBlock(blankRun(2_000));
    const input = blankRun(32_000);
    const started = performance.now();
    mayHaveCodeBlock(input);
    expect(performance.now() - started).toBeLessThan(100);
  });

  it("answers YES past the shape-test ceiling, which is the cheap side here", () => {
    // The gate must not become a way to answer `false` for a document that
    // really does carry a fence — the asymmetry this function's own docstring
    // states. A false positive costs a wasted chunk fetch; a false negative
    // costs an unhighlighted document with no language menu.
    const longProse = "lorem ipsum dolor sit amet ".repeat(200);
    expect(longProse.length).toBeGreaterThan(2048);
    expect(mayHaveCodeBlock(longProse)).toBe(true);
    expect(mayHaveCodeBlock(`${longProse}\n\`\`\`ts\nx\n\`\`\``)).toBe(true);
    // And just under the ceiling, the probe still answers honestly — the gate
    // is a ceiling, not a switch.
    const justUnder = "a".repeat(2047);
    expect(mayHaveCodeBlock(justUnder)).toBe(false);
  });

  it("is what the extension factory actually consults", () => {
    // Otherwise the probe could be perfect and unused — which is the shape the
    // unconditional import had.
    const src = readSource(resolve(import.meta.dirname, "extensions.ts"));
    expect(src).toMatch(/withCodeBlocks\s*\?\s*import\('\.\/code-block-highlight'\)/);
    expect(src).not.toMatch(/^\t\timport\('\.\/code-block-highlight'\),$/m);
  });

  it("keeps the code block NODE when the chunk is declined", () => {
    // The dangerous failure: StarterKit's code block is configured OFF and this
    // slot is the replacement, so a `null` here would drop `codeBlock` from the
    // schema and a stored document containing one would fail to LOAD — worse
    // than unhighlighted by an order of magnitude.
    const src = readSource(resolve(import.meta.dirname, "extensions.ts"));
    // `codeBlock: false` UNCONDITIONALLY: `false` + the gated plain extension in
    // the slot below keeps the node in the schema, and leaving StarterKit's OWN
    // `@tiptap/extension-code-block` installed would add a FOURTH sink for the
    // attribute `code-block-language.ts` exists to cover — its `renderHTML`
    // interpolates `node.attrs.language` into a class attribute and its
    // `renderMarkdown` into a fence delimiter, with NO gate.
    expect(src).toMatch(/codeBlock: false/);
    expect(src).not.toMatch(/codeBlock: codeBlock === null \? undefined/);
    // …and the `null` branch installs the GATED plain one, not nothing.
    // The `mergeAttributes` argument is load-bearing for the BUNDLE, not for
    // the gate: `code-block-language.ts` must not import it as a value, which
    // would put a static `@tiptap/core` value import into a file the public
    // barrel reaches statically. See `code-block-language.ts`'s header and
    // `surface.dom.test.ts`'s eager-barrel fence.
    expect(src).toMatch(/withGatedCodeLanguage\(parts\.CodeBlock, mergeAttributes\)/);
  });
});

describe("table column render gate", () => {
  const html = async (attrs: Record<string, unknown>) => {
    const editor = new Editor({
      extensions: await createExportExtensions(),
      content: {
        type: "doc",
        content: [
          {
            type: "table",
            content: [
              {
                type: "tableRow",
                content: [{ type: "tableCell", attrs, content: [{ type: "paragraph" }] }],
              },
            ],
          },
        ],
      },
    });
    try {
      return editor.getHTML();
    } finally {
      editor.destroy();
    }
  };

  it("keeps a real column width", async () => {
    expect(await html({ colwidth: [120] })).toContain("width: 120px");
  });

  it("never writes a string width into a style", async () => {
    const out = await html({ colwidth: ["0;position:fixed;background:url(//e.example/b);x:"] });
    expect(out).not.toContain("position");
    expect(out).not.toContain("e.example");
  });

  it("does not build a column per unit of a hostile colspan", async () => {
    const out = await html({ colspan: 1_000 });
    expect(out.match(/<col /g)).toHaveLength(1);
  });
});
