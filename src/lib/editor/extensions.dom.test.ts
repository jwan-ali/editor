/**
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { resolve } from "node:path";
import { Editor, type JSONContent } from "@tiptap/core";
import { MarkdownManager } from "@tiptap/markdown";
import { isSafeCssColor } from "./constants";
import { blankSourceComments } from "./testing/fence-blank";
import { createClientExtensions, createContentExtensions } from "./extensions";
import { safeTextAlign } from "./text-styling";
import { readSource } from "./testing/read-source";

// The real slash-command module (its dynamic import is what is asserted), with its heavy leaves
// stubbed to keep a cold run within the timeout.
vi.mock(
  "@lucide/svelte",
  () =>
    new Proxy({}, { get: (_target, name) => (name === "then" ? undefined : {}), has: () => true }),
);
// The kit barrel is a heavy leaf too: it compiles every component.
vi.mock("@ja/ui", () => ({ claimEscape: () => {} }));
vi.mock("./components/SlashCommandList.svelte", () => ({ default: {} }));

function names(exts: { name: string }[]): string[] {
  return exts.map((e) => e.name);
}

// The slash graph is loaded by a dynamic import that takes seconds on a cold cache. A hook with its
// own timeout pays it, so that no test's budget depends on machine load.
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
    expect(names(exts as { name: string }[])).toContain("edEditorKeymap");
  });

  it("the content set stays keymap-free (no edit affordances)", async () => {
    expect(names((await createContentExtensions()) as { name: string }[])).not.toContain(
      "edEditorKeymap",
    );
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
    const extensions = await createContentExtensions();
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
    const extensions = await createContentExtensions();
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

  // A safe cell `align` must survive the render. Upstream's attribute never emits an `align` HTML
  // attribute, so a gate reading `attrs.align` would drop every valid alignment. See
  // docs/details/editor-safe-content.md §The cell `align` gate, in name only.
  it("keeps a safe table alignment on the way OUT, not just drops the unsafe one", async () => {
    const extensions = await createContentExtensions();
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
    const extensions = await createContentExtensions();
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
    // A smuggled SECOND declaration drops the whole value: upstream's attribute takes only an
    // exact alignment, and `safeTableCell` re-derives from `TABLE_ALIGNMENTS` behind it.
    const extensions = await createContentExtensions();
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
      expect(declarations).toEqual([]);
    } finally {
      editor.destroy();
      host.remove();
    }
  });

  it("emits no style at all when the alignment itself is not allow-listed", async () => {
    // The other half of "fails closed": an alignment the set does not contain
    // must produce NO style attribute, rather than a sanitised near-miss.
    const extensions = await createContentExtensions();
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
    const extensions = await createContentExtensions();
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

  it("the content set has what stored content needs", async () => {
    const set = names((await createContentExtensions()) as { name: string }[]);
    // `textStyle` carries the text colour.
    expect(set).toEqual(expect.arrayContaining(["textStyle", "image", "link"]));
  });

  it("the client set links through SafeLink too", async () => {
    expect(names((await createClientExtensions()) as { name: string }[])).toContain("link");
  });

  // `TrailingNode` would append a paragraph on the first transaction, marking a page dirty after
  // one click, so it stays disabled.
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

  // Tiptap ships no binding for `toggleTaskList`; the client-only keymap makes the toolbar's
  // `Mod+Shift+9` real. Driven by a keydown.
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
    const extensions = await createContentExtensions();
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
    // The alt is escaped on both branches of `renderMarkdown`: unescaped, a refused image's alt
    // `](x) ![y` would re-parse as markup. A document from a Word import, say, reaches here without
    // `hasSafeContentAttributes`.
    const extensions = await createContentExtensions();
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
      // The same escaped string as the sourced branch.
      expect(rendered, `unescaped alt leaked: ${alt}`).toBe(escape(alt));
    }
    // Re-parsing must not produce a link or an image.
    const reparsed = manager.parse(
      manager.serialize({
        type: "doc",
        content: [{ type: "image", attrs: { src: "javascript:alert(1)", alt: "](x) ![y" } }],
      }),
    );
    expect(JSON.stringify(reparsed)).not.toContain("javascript:");
  });

  it("exports only the alt text of an image whose source could not be stored", async () => {
    const manager = new MarkdownManager({ extensions: await createContentExtensions() });
    // All but the last would be a safe LINK, but an image is fetched without a click.
    for (const src of ["//evil.example/x.png", "/\\evil.example/x.png", "mailto:a@b.co", "#x"]) {
      const rendered = manager.serialize({
        type: "doc",
        content: [{ type: "image", attrs: { src, alt: "a picture" } }],
      });
      expect(rendered, src).toBe("a picture");
    }
  });

  it("writes no HTML for the alt text of an image without a usable source", async () => {
    const manager = new MarkdownManager({ extensions: await createContentExtensions() });
    const alt = "<img src=x onerror=alert(1)> &lt; >";
    for (const src of ["javascript:alert(1)", "data:image/png;base64,AA", ""]) {
      const rendered = manager.serialize({
        type: "doc",
        content: [{ type: "image", attrs: { src, alt } }],
      });
      expect(rendered).not.toMatch(/[<>]/);
      // It reads back as the text it was.
      expect(manager.parse(rendered).content?.[0]?.content).toEqual([{ type: "text", text: alt }]);
    }
  });
});

describe("a renderHTML override must keep the extension HTMLAttributes merge", () => {
  // Overriding `renderHTML` replaces upstream's, which merges `this.options.HTMLAttributes`, so the
  // override must merge them too. Fenced on shape: at the default configuration the output is the
  // same.
  function source(): string {
    return readSource(resolve(process.cwd(), "src/lib/editor/safe-nodes.ts"));
  }

  /**
   * The body of every `renderHTML`, brace-matched, so that one override cannot answer for another.
   * The parameter list is skipped by matching parens (its types are object literals), and comments
   * are blanked first, so that prose naming `renderHTML` is not read as one.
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
   * The node-spec returns (arrays) that hand the attributes back without merging. Attribute-level
   * renderers return objects and have nothing to merge.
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
    expect(unmergedNodeSpecs(source())).toEqual([]);
    // …and the two node overrides really are read, so an empty result is not
    // "the reader found nothing".
    const nodeSpecs = renderHtmlBodies(source()).filter((body) => /return\s*\[/.test(body));
    expect(nodeSpecs.length, "the node overrides are read").toBeGreaterThanOrEqual(2);
  });

  it("the reader reads the override it is about, so a broken one cannot hide", () => {
    // THE MUTATION, inline: an override that drops the merge is caught in its own body.
    const broken = [
      "x.extend({",
      "\trenderHTML({ HTMLAttributes }) {",
      "\t\treturn ['img', HTMLAttributes];",
      "\t}",
      "});",
    ].join("\n");
    expect(unmergedNodeSpecs(broken)).toEqual(["return ['img', HTMLAttributes]"]);
    // A good override beside it does not answer for it.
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
  // `TextAlign`'s attribute interpolates its value into `style`. The store-time walk is
  // depth-capped, so this render gate is needed too. See docs/details/editor-safe-content.md
  // §`TEXT_ALIGNMENTS` is exported because the render path needs it too.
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
    // Past `MAX_CONTENT_WALK_DEPTH` this is the only gate.
    expect(await renderStyle('center;background:url("https://evil.example/beacon")', 101)).toBe(
      null,
    );
    expect(await renderStyle("center", 101)).toBe("text-align: center;");
  });

  it("parse and render consult the SAME alignment set, whatever the host configures", async () => {
    // `parseHTML` must accept no value `renderHTML` would drop: a host's `alignments: ['start']`
    // would otherwise parse and then silently vanish. `safeTextAlign` is reached directly, because
    // `createClientExtensions` hard-codes the shipped config.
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
     * Asserted on the PARSED attribute: the rendered style drops `start` either way, but a carried
     * value would sit in the document unrenderable.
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

    // The shipped list parses every value the render gate allows.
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
    // `safeTextAlign` copies the base's `addGlobalAttributes` (patching it would need
    // `this.parent`), so the copied half is pinned against upstream.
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

describe("the code block slot", () => {
  it("leaves StarterKit's own code block off, which has no `language` gate", () => {
    const src = readSource(resolve(import.meta.dirname, "extensions.ts"));
    expect(src).toMatch(/codeBlock: false/);
  });
});

describe("table column render gate", () => {
  const html = async (attrs: Record<string, unknown>) => {
    const editor = new Editor({
      extensions: await createContentExtensions(),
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
