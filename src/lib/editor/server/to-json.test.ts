import { describe, it, expect, vi } from "vitest";
import type { JSONContent } from "@tiptap/core";
import { MAX_MARKDOWN_BYTES, markdownToPageContent } from "./to-json";

/**
 * The parse seam as a switch: `to-json.ts` memoises its `MarkdownManager`, so the mock is installed
 * once and consulted on every `parse()`, with no module-registry reset. A SUBCLASS, so that
 * registration and the lexer stay real (§16 of docs/details/editor-audit-lessons.md).
 */
const parseOverride = vi.hoisted(() => ({
  current: null as null | ((markdown: string) => JSONContent),
}));

vi.mock("@tiptap/markdown", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tiptap/markdown")>();
  class SwitchableMarkdownManager extends actual.MarkdownManager {
    override parse(markdown: string): JSONContent {
      const override = parseOverride.current;
      return override ? override(markdown) : super.parse(markdown);
    }
  }
  return { ...actual, MarkdownManager: SwitchableMarkdownManager };
});

describe("markdownToPageContent", () => {
  it.each([">", "a\n\n>\n\nb", "1. ", "1. a\n2. "])(
    "fills an empty quote or numbered item instead of refusing: %j",
    async (markdown) => {
      await expect(markdownToPageContent(markdown)).resolves.toContain('"type":"paragraph"');
    },
  );

  it("reads <br>, <em>, <strong> and character references without a DOM", async () => {
    const json = await markdownToPageContent("a<br>b &#97; <em>i</em> <strong>s</strong>");
    const [paragraph] = JSON.parse(json).content;
    const text = paragraph.content.map((n: JSONContent) => n.text ?? "\n").join("");
    expect(text).toBe("a\nb a i s");
    const marks = paragraph.content.flatMap((n: JSONContent) => n.marks?.map((m) => m.type) ?? []);
    expect(marks).toEqual(["italic", "bold"]);
  });

  it("parses into the editor schema: code fence, tasks, table, link", async () => {
    const json = await markdownToPageContent(
      [
        "# Title",
        "",
        "```powershell",
        "Get-Service",
        "```",
        "",
        "- [x] done task",
        "",
        "| a | b |",
        "|---|----|",
        "| 1 | 2 |",
        "",
        "[docs](https://example.com)",
      ].join("\n"),
    );
    const doc = JSON.parse(json);
    expect(doc.type).toBe("doc");

    const types = doc.content.map((n: { type: string }) => n.type);
    expect(types).toEqual(["heading", "codeBlock", "taskList", "table", "paragraph"]);

    const code = doc.content[1];
    expect(code.attrs.language).toBe("powershell");
    expect(code.content[0].text).toBe("Get-Service");

    const task = doc.content[2].content[0];
    expect(task.type).toBe("taskItem");
    expect(task.attrs.checked).toBe(true);

    const header = doc.content[3].content[0].content[0];
    expect(header.type).toBe("tableHeader");

    const link = doc.content[4].content[0];
    expect(link.marks).toEqual([
      { type: "link", attrs: { href: "https://example.com", title: null } },
    ]);
  });

  it("drops link destinations outside the safe protocol allowlist", async () => {
    const json = await markdownToPageContent("[click](javascript:alert(1))");
    const doc = JSON.parse(json);
    const node = doc.content[0].content[0];
    expect(node.text).toBe("click");
    expect(node.marks).toBeUndefined();
  });

  it("serializes empty markdown to the empty string", async () => {
    expect(await markdownToPageContent("")).toBe("");
  });

  it("rejects imports over MAX_MARKDOWN_BYTES instead of OOMing the parse", async () => {
    await expect(markdownToPageContent("x".repeat(MAX_MARKDOWN_BYTES + 1))).rejects.toThrow(
      /Import too large/,
    );
  });

  // The audit path. `hasSafeContentAttributes` is the last line of defence for
  // a KB write, and the only case exercised above is the byte cap — which
  // fires BEFORE `getManager()` is ever awaited.
  it("never stores an image address the content audit refuses", async () => {
    // No inline base64 is stored, and no protocol-relative `src`, a silent fetch. The image's parse
    // gate leaves the description instead.
    for (const src of ["data:image/png;base64,AAAA", "//evil.example/pixel.png"]) {
      const stored = await markdownToPageContent(`![x](${src})`);
      expect(stored).not.toContain('"image"');
      expect(stored).not.toContain(src);
    }
    // A root-relative src is fine, so the refusals above are the shape gate
    // and not "images are always refused".
    const ok = JSON.parse(await markdownToPageContent("![x](/uploads/a.png)"));
    expect(ok.content[0].attrs.src).toBe("/uploads/a.png");
  });

  it("a rejected import does not poison later ones", async () => {
    // The cached promise must not stay rejected after one failure. A failing import, then a good
    // one, in the same module instance.
    await expect(markdownToPageContent(">".repeat(4000))).rejects.toThrow(/nested too deeply/);
    const good = await markdownToPageContent("# still works");
    expect(good).toContain('"heading"');
  });
});

/**
 * `@tiptap/markdown` builds JSON without ProseMirror's content and `excludes` rules, so ordinary
 * markdown can give a document the schema rejects. See docs/details/editor-docx.md
 * §`server/to-json.ts` normalizes the parser's JSON.
 */
describe("structural normalisation", () => {
  it("hoists a block node out of a text-flow block", async () => {
    // The WordPress shape: turndown emits `text\n![img](url)` with no blank
    // line, and `image` is a block here, which `inline*` does not admit.
    const content = await markdownToPageContent(
      "Remote Host Name sollte eingetragen sein\n![alt](https://example.test/a.png)\n",
    );
    const doc = JSON.parse(content);
    // The image is KEPT, and it is a sibling of the paragraph rather than a
    // child of it — hoisting is a placement change, not a deletion.
    const [paragraph, image] = doc.content;
    expect(paragraph.type).toBe("paragraph");
    expect(paragraph.content.every((n: { type: string }) => n.type === "text")).toBe(true);
    expect(image).toMatchObject({ type: "image", attrs: { src: "https://example.test/a.png" } });
  });

  it("keeps the heading and hoists a same-line image out of it", async () => {
    const doc = JSON.parse(
      await markdownToPageContent("# Titel ![alt](https://example.test/a.png)\n"),
    );
    expect(doc.content[0].type).toBe("heading");
    expect(doc.content[0].content[0].text).toContain("Titel");
    expect(doc.content[1].type).toBe("image");
  });

  it("drops a heading that was ONLY an image rather than storing it empty", async () => {
    // An AT navigation artifact the source never had: `# ![img]` is an image
    // that happened to be a heading, not a heading with no title.
    const doc = JSON.parse(await markdownToPageContent("# ![alt](https://example.test/a.png)\n"));
    expect(doc.content).toHaveLength(1);
    expect(doc.content[0].type).toBe("image");
  });

  it("repairs a table cell whose only content is an image", async () => {
    // A cell's content is `block+`, so the cell is never emptied.
    const doc = JSON.parse(
      await markdownToPageContent("| a |\n| - |\n| ![i](https://example.test/a.png) |\n"),
    );
    // The image moves out of the cell's paragraph and stays in the cell. The emptied paragraph is
    // dropped.
    const cell = doc.content[0].content[1].content[0];
    expect(cell.type).toBe("tableCell");
    expect(cell.content).toEqual([
      { type: "image", attrs: { src: "https://example.test/a.png", title: null, alt: "i" } },
    ]);
  });

  it("repairs a blockquote holding text and an image", async () => {
    const doc = JSON.parse(
      await markdownToPageContent("> quote\n> ![alt](https://example.test/a.png)\n"),
    );
    expect(JSON.stringify(doc)).toContain("https://example.test/a.png");
  });

  it("repairs two images on one line", async () => {
    const doc = JSON.parse(
      await markdownToPageContent(
        "![a](https://example.test/a.png) ![b](https://example.test/b.png)\n",
      ),
    );
    expect(doc.content.filter((n: { type: string }) => n.type === "image")).toHaveLength(2);
  });

  it("collapses a repeated mark, honouring the schema not a name list", async () => {
    // `****doubled****` is `[{bold},{bold}]`, which is not a valid mark set.
    const doc = JSON.parse(await markdownToPageContent("****doubled****\n"));
    const marks = doc.content[0].content[0].marks;
    expect(marks).toEqual([{ type: "bold" }]);
  });

  it("keeps the EXCLUDING mark and drops the excluded one, per the spec", async () => {
    // `code` excludes every mark, so it is the one that survives, whatever order the parser emits.
    const doc = JSON.parse(await markdownToPageContent("**bold `code` italic**\n"));
    const codeRun = doc.content[0].content.find((n: { text: string }) => n.text === "code");
    expect(codeRun.marks).toEqual([{ type: "code" }]);
    // The bold run either side is untouched, so the repair is local.
    for (const node of doc.content[0].content) {
      if (node.text === "code") continue;
      expect((node.marks ?? []).every((m: { type: string }) => m.type === "bold")).toBe(true);
    }
  });

  it("collapses an excluded mark in EITHER order", async () => {
    // Order-independent, because `Mark.addToSet` is not.
    const doc = JSON.parse(await markdownToPageContent("*italic `code` italic*\n"));
    const codeRun = doc.content[0].content.find((n: { text: string }) => n.text === "code");
    expect(codeRun.marks).toEqual([{ type: "code" }]);
  });

  it("leaves already-valid markdown byte-identical", async () => {
    // Valid content is not rewritten: rebuilding a mark would store its default attributes.
    const md = "# Titel\n\nEin [Link](https://example.com) und `code`.\n\n- a\n- b\n";
    const before = await markdownToPageContent(md);
    expect(await markdownToPageContent(md)).toBe(before);
    // Found by mark, not index: the attributes are what is tested.
    const runs = JSON.parse(before).content[1].content;
    const link = runs.find((n: { marks?: { type: string }[] }) =>
      n.marks?.some((m) => m.type === "link"),
    );
    expect(link).toBeDefined();
    // No `class`, no `rel`, no `target` — the defaults `Mark.create` would have
    // filled in had the mark been rebuilt.
    expect(
      Object.keys(link.marks.find((m: { type: string }) => m.type === "link").attrs).sort(),
    ).toEqual(["href", "title"]);
  });

  it("is NOT a blanket accept: raw HTML becomes literal text, not a node", async () => {
    // The parser turns `<div>` into text, so no unknown node type reaches the repair, and the
    // validator's job is the attribute walk.
    const doc = JSON.parse(await markdownToPageContent('<div class="x">raw html</div>\n'));
    expect(doc.content[0].type).toBe("paragraph");
    expect(doc.content[0].content[0].text).toBe('<div class="x">raw html</div>');
  });

  it("leaves the stored-content audit in force after repairing", async () => {
    // The repair moves nodes and drops marks; it must not weaken the safety
    // walk, which runs after it. An unsafe image destination is not stored.
    expect(await markdownToPageContent("![x](javascript:alert(1))\n")).not.toContain("javascript");
  });
});

/**
 * A block hoisted out of a list item's paragraph: `listItem` is `paragraph block*`, so the required
 * paragraph is put back before the hoisted image. See docs/details/editor-docx.md
 * §`server/to-json.ts` normalizes the parser's JSON to the schema.
 */
describe("a block hoisted out of a list item", () => {
  it("keeps the image inside the item, after the required paragraph", async () => {
    const doc = JSON.parse(await markdownToPageContent("- ![i](https://x.test/a.png)\n"));
    const item = doc.content[0].content[0];
    expect(item.type).toBe("listItem");
    // The prefix is a real paragraph and the image is a SIBLING of it inside
    // the item — not hoisted out to the list, which is what an unlabelled
    // bullet in the document reads as.
    expect(item.content[0].type).toBe("paragraph");
    expect(item.content[1]).toMatchObject({ type: "image" });
    // And nothing is left at the list level.
    expect(doc.content[0].content).toHaveLength(1);
  });

  it("preserves a task item's checked state through the refilled paragraph", async () => {
    // The item's own `checked` is kept; a freshly filled node would read `false`.
    for (const [marker, expected] of [
      ["- [ ] ![i](https://x.test/a.png)\n", false],
      ["- [x] ![i](https://x.test/a.png)\n", true],
    ] as const) {
      const doc = JSON.parse(await markdownToPageContent(marker));
      const item = doc.content[0].content[0];
      expect(item.type).toBe("taskItem");
      expect(item.attrs.checked).toBe(expected);
      expect(item.content[1].type).toBe("image");
    }
  });

  it("handles an item between two text items, and two image items", async () => {
    const middle = JSON.parse(
      await markdownToPageContent("- a\n- ![i](https://x.test/a.png)\n- b\n"),
    );
    expect(middle.content[0].content).toHaveLength(3);
    const two = JSON.parse(
      await markdownToPageContent("- ![i](https://x.test/a.png)\n- ![j](https://y.test/b.png)\n"),
    );
    expect(two.content[0].content).toHaveLength(2);
    for (const item of two.content[0].content) expect(item.content[1].type).toBe("image");
  });

  it("handles a nested list, and a list inside a blockquote", async () => {
    const nested = JSON.parse(await markdownToPageContent("- a\n  - ![i](https://x.test/a.png)\n"));
    // The nested list is a child of the OUTER ITEM, not of the outer list.
    const outerItem = nested.content[0].content[0];
    const inner = outerItem.content[1];
    expect(inner.type).toBe("bulletList");
    expect(inner.content[0].content[1].type).toBe("image");

    const quoted = JSON.parse(await markdownToPageContent("> - ![i](https://x.test/a.png)\n"));
    const list = quoted.content[0].content[0];
    expect(list.type).toBe("bulletList");
    expect(list.content[0].content[1].type).toBe("image");
  });

  it("keeps a caption beside the image in the same item", async () => {
    // Not a hoist at all — the item has real text — and it is here because it is
    // the case that must NOT change.
    const doc = JSON.parse(await markdownToPageContent("- ![i](https://x.test/a.png) caption\n"));
    const item = doc.content[0].content[0];
    expect(item.content[0].content[0].text).toContain("caption");
    expect(item.content[1].type).toBe("image");
  });
});

/**
 * The shape gate runs before the repair walks the tree, so a malformed node throws this module's
 * error and not a raw `TypeError`. Only `parse`'s return value is replaced (§16 of
 * docs/details/editor-audit-lessons.md).
 */
describe("the parsed tree is shape-gated before anything walks it", () => {
  /**
   * `markdownToPageContent` over a parser that returns `parsed`. The switch is restored in a
   * `finally`.
   */
  const withParsedDoc = async (parsed: unknown) => {
    // The cast is the point: a malformed tree is what the type says cannot happen.
    parseOverride.current = () => parsed as JSONContent;
    try {
      return await markdownToPageContent("# hello");
    } finally {
      parseOverride.current = null;
    }
  };

  it("rejects a node whose `content` is not an array, in this module's dialect", async () => {
    // This module's message, and no raw `TypeError`.
    await expect(
      withParsedDoc({ type: "doc", content: [{ type: "paragraph", content: 42 }] }),
    ).rejects.toThrow(/malformed node/);
    await expect(
      withParsedDoc({ type: "doc", content: [{ type: "paragraph", content: 42 }] }),
    ).rejects.not.toThrow(/is not iterable/);
  });

  it("rejects a node whose `marks` is not an array — the shape the walker SILENTLY mis-handled", async () => {
    // `marks: 42` crashes no walker, so only the gate can refuse it.
    await expect(
      withParsedDoc({
        type: "doc",
        content: [{ type: "text", text: "x", marks: 42 }],
      }),
    ).rejects.toThrow(/malformed node/);
  });

  it("rejects a malformed ROOT, before `parsed.content?.length` dereferences it", async () => {
    // The root is gated separately, since the gate looks at one node.
    await expect(withParsedDoc({ type: "doc", content: 42 })).rejects.toThrow(/malformed node/);
    await expect(withParsedDoc(null)).rejects.toThrow(/malformed node/);
  });

  it("preserves the offending node as `cause`, so a log can see the evidence", async () => {
    // The cause reported is the node the parser produced.
    let caught: unknown;
    try {
      await withParsedDoc({ type: "doc", content: [{ type: "paragraph", content: 42 }] });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).cause).toEqual({ type: "paragraph", content: 42 });
  });

  it("still imports a WELL-FORMED document through the same harness", async () => {
    // The same path with a good document passes, so the gate is not "refuse everything".
    const json = await withParsedDoc({
      type: "doc",
      content: [{ type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: "T" }] }],
    });
    expect(JSON.parse(json).content[0].type).toBe("heading");
  });
});

/**
 * A 3 KB import must not take the process down: `marked` recurses, so deeply nested blockquotes
 * overflow its stack far under `MAX_MARKDOWN_BYTES`, and that has to be a typed import failure. See
 * docs/details/editor-docx.md §`server/to-json.ts` normalizes the parser's JSON.
 */
describe("markdownToPageContent refuses pathological nesting", () => {
  it("does not blame DEPTH for a failure that is not a stack overflow", async () => {
    // The catch must not report every failure as "nested too deeply". A throwing `parseMarkdown` is
    // the other cause, and `cause` is preserved.
    parseOverride.current = () => {
      throw new TypeError("extension hook exploded");
    };
    try {
      await expect(markdownToPageContent("# hello")).rejects.toThrow(
        /could not be parsed \(TypeError\)/i,
      );
      // The specific claim is only for the case it is true of.
      await expect(markdownToPageContent("# hello")).rejects.not.toThrow(/nested too deeply/);
    } finally {
      parseOverride.current = null;
    }
  });

  it("rejects 3000 nested blockquotes instead of overflowing the stack", async () => {
    await expect(markdownToPageContent(`${">".repeat(3000)}hello`)).rejects.toThrow(
      /nested too deeply/,
    );
  });

  it("rejects a deep nest that is only 3 KB — the byte cap does not cover this", async () => {
    const input = `${">".repeat(3000)}hello`;
    expect(Buffer.byteLength(input, "utf8")).toBeLessThan(MAX_MARKDOWN_BYTES);
    await expect(markdownToPageContent(input)).rejects.toThrow(/nested too deeply/);
  });

  it("preserves the cause, so a log can still say it was a stack overflow", async () => {
    // The `cause` says why the import failed.
    let caught: unknown;
    try {
      await markdownToPageContent(`${">".repeat(3000)}hello`);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).cause).toBeInstanceOf(RangeError);
  });

  it("still accepts ordinary nesting", async () => {
    // A real document with a quoted reply still imports.
    const json = await markdownToPageContent(`${">".repeat(8)}hello\n`);
    expect(json).toContain("blockquote");
  });
});

describe("a code fence's info string", () => {
  it.each([
    ["js", "js"],
    ["objective-c", "objective-c"],
    ["js {1,3}", "js"],
    ['js title="a.js"', "js"],
    ["{r}", null],
    ["x".repeat(65), null],
  ])("imports %s", async (info, language) => {
    for (const body of ["x\n", ""]) {
      const json = await markdownToPageContent(`\`\`\`${info}\n${body}\`\`\``);
      const block = (JSON.parse(json) as JSONContent).content![0]!;
      expect(block.type).toBe("codeBlock");
      expect(block.attrs?.language).toBe(language);
    }
  });
});

const read = async (markdown: string) =>
  JSON.parse(await markdownToPageContent(markdown)) as JSONContent;

/** Every text node's text, in order. */
const words = (node: JSONContent): string[] => [
  ...(node.text ? [node.text] : []),
  ...(node.content ?? []).flatMap(words),
];

/** The cell count of each row of the first table in the tree. */
const rowWidths = (node: JSONContent): number[] =>
  node.type === "table"
    ? node.content!.map((row) => row.content!.length)
    : (node.content ?? []).flatMap(rowWidths);

describe("a refused image keeps its description", () => {
  it.each([
    ["on its own", "![a chart](chart.png)"],
    ["between paragraphs", "before\n\n![a chart](data:image/png;base64,AAAA)\n\nafter"],
    ["in a quote", "> ![a chart](//host/chart.png)"],
    ["in a quote in a list", "- item\n\n  > ![a chart](chart.png)"],
  ])("%s", async (_name, markdown) => {
    expect(words(await read(markdown))).toContain("a chart");
  });

  it("leaves nothing for an image with no description", async () => {
    expect(words(await read("> ![](chart.png)\n\ntail"))).toEqual(["tail"]);
  });
});

describe("a table row with more cells than its header keeps them", () => {
  it.each([
    ["on its own", "| a | b |\n|---|---|\n| 1 | 2 | 3 |"],
    ["without outer pipes", "a | b\n-|-\n1 | 2 | 3"],
    ["in a quote", "> | a | b |\n> |---|---|\n> | 1 | 2 | 3 |"],
    ["in a list", "- x\n\n  | a | b |\n  |---|---|\n  | 1 | 2 | 3 |"],
  ])("%s", async (_name, markdown) => {
    const doc = await read(markdown);
    expect(words(doc)).toEqual(expect.arrayContaining(["a", "b", "1", "2", "3"]));
    expect(rowWidths(doc)).toEqual([3, 3]);
  });

  it("keeps marks and an escaped pipe in the added cells", async () => {
    const doc = await read("| a |\n|---|\n| x \\| y | **bold** |\n| z |");
    expect(words(doc)).toEqual(["a", "x | y", "bold", "z"]);
    expect(rowWidths(doc)).toEqual([2, 2, 2]);
    expect(JSON.stringify(doc)).toContain('"marks":[{"type":"bold"}]');
  });

  it("does not widen for trailing empty cells", async () => {
    expect(rowWidths(await read("| a |\n|---|\n| 1 |  |  |"))).toEqual([1, 1]);
  });

  it("refuses a table that widening would blow up", async () => {
    const markdown = `| a |\n|---|\n|${" x |".repeat(1000)}\n${"| y |\n".repeat(60)}`;
    await expect(markdownToPageContent(markdown)).rejects.toThrow(/TableTooLarge/);
  });
});

const link = (href: string) => ({ type: "link", attrs: expect.objectContaining({ href }) });

describe("a link the content cannot carry", () => {
  it("stays on inline code, which loses its code style", async () => {
    const [paragraph] = (await read("**[`x`](https://e.com)**")).content!;
    expect(paragraph!.content![0]!.marks).toEqual([link("https://e.com"), { type: "bold" }]);
    expect(paragraph!.content![0]!.text).toBe("x");
  });

  it("leaves code alone when the address is refused", async () => {
    const [paragraph] = (await read("[`x`](javascript:alert)")).content!;
    expect(paragraph!.content![0]!.marks).toEqual([{ type: "code" }]);
  });

  it.each([
    ["on its own", "[![a](/x.png)](https://e.com)"],
    ["in a heading", "# [![a](/x.png)](https://e.com)"],
    ["in a list", "- [![a](/x.png)](https://e.com)"],
    ["in a quote", "> [![a](/x.png)](https://e.com)"],
    ["in a table cell", "| h |\n|---|\n| [![a](/x.png)](https://e.com) |"],
  ])("is written under a linked image %s", async (_name, markdown) => {
    const stored = await markdownToPageContent(markdown);
    const found: JSONContent[] = [];
    const walk = (node: JSONContent) => {
      node.content?.forEach((child, i) => {
        if (child.type === "image") found.push(node.content![i + 1]!);
        walk(child);
      });
    };
    walk(JSON.parse(stored) as JSONContent);
    expect(found).toHaveLength(1);
    expect(found[0]!.content).toEqual([
      { type: "text", text: "https://e.com", marks: [link("https://e.com")] },
    ]);
    expect(stored).not.toContain('"marks":[{"type":"link"}]');
  });

  it("is not written under an image whose link is refused", async () => {
    const stored = await markdownToPageContent("[![a](/x.png)](javascript:alert)");
    expect(stored).toContain('"image"');
    expect(stored).not.toContain('"link"');
  });

  it("is not repeated for a refused image, whose description carries it", async () => {
    const [paragraph, ...rest] = (await read("[![a](x.png)](https://e.com)")).content!;
    expect(rest).toEqual([]);
    expect(paragraph!.content).toEqual([
      { type: "text", text: "a", marks: [link("https://e.com")] },
    ]);
  });
});
