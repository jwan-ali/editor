/**
 * Text in `getMarkdown()` output must read back as the same document, both in a
 * browser and on a server, where the importer has no `DOMParser`.
 */
import { createRequire } from "node:module";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Editor, type JSONContent } from "@tiptap/core";
import { MarkdownManager } from "@tiptap/markdown";
import { createClientExtensions, createContentExtensions } from "./extensions";
import { markdownToPageContent } from "./server/to-json";

vi.mock("@ja/ui", () => ({ claimEscape: () => {} }));

// A plain `marked`, as an app renders the export: the editor's own has extensions.
const viaTiptap = createRequire(createRequire(import.meta.url).resolve("@tiptap/markdown"));
const { Marked } = viaTiptap("marked") as { Marked: new () => { parse(src: string): unknown } };

let editor: Editor;
let manager: MarkdownManager;

// The first load of the extension graph is a transform-cache cost, not a test's.
beforeAll(async () => {
  editor = new Editor({ extensions: await createClientExtensions() });
  manager = new MarkdownManager({ extensions: await createContentExtensions() });
}, 120_000);
afterAll(() => editor.destroy());

type Node = JSONContent;
const t = (text: string, ...marks: string[]): Node => ({
  type: "text",
  text,
  ...(marks.length ? { marks: marks.map((type) => ({ type })) } : {}),
});
const br: Node = { type: "hardBreak" };
const node = (type: string, ...content: Node[]): Node => ({ type, content });
const p = (...content: (Node | string)[]) =>
  node("paragraph", ...content.map((c) => (typeof c === "string" ? t(c) : c)));
const heading = (text: string): Node => ({ ...p(text), type: "heading", attrs: { level: 2 } });
const link = (text: string, attrs: Record<string, string>): Node => ({
  type: "text",
  text,
  marks: [{ type: "link", attrs }],
});
const bullet = (...content: Node[]) => node("bulletList", node("listItem", ...content));
const table = (cell: Node) =>
  node(
    "table",
    node("tableRow", node("tableHeader", cell), node("tableHeader", p("h"))),
    node("tableRow", node("tableCell", p("x")), node("tableCell", p("y"))),
  );

/** Through the schema, which fills defaults and joins adjacent text. */
const canonical = (...content: Node[]) =>
  editor.schema.nodeFromJSON(node("doc", ...content)).toJSON();

function markdownOf(...content: Node[]): string {
  editor.commands.setContent(node("doc", ...content));
  return editor.getMarkdown();
}

/** `[on a server, in a browser]` */
function readBack(markdown: string) {
  const read = () => editor.schema.nodeFromJSON(manager.parse(markdown)).toJSON();
  vi.stubGlobal("DOMParser", undefined);
  try {
    const server = read();
    vi.unstubAllGlobals();
    return [server, read()];
  } finally {
    vi.unstubAllGlobals();
  }
}

function expectRoundTrip(...content: Node[]) {
  const [server, browser] = readBack(markdownOf(...content));
  expect(server).toEqual(canonical(...content));
  expect(browser).toEqual(canonical(...content));
}

describe("markdown text", () => {
  it.each([
    "# not a heading",
    "###### six",
    "#",
    "- not a list",
    "+ plus",
    "-",
    "1. not a list",
    "1) nor this",
    "12.",
    "Dr. Who",
    "iv. roman",
    "A) letter",
    "---",
    "- - -",
    "--",
    "===",
    "|a|",
    ":-",
    "    four spaces",
    "\ttab",
    "++not underline++",
    "==not highlight==",
  ])("keeps a paragraph of literal text a paragraph: %s", (text) => {
    expectRoundTrip(p(text));
    expectRoundTrip(bullet(p(text)));
  });

  it.each(["===", "---", "- x", "# x", "1. x", "|-|"])(
    "keeps a line after a break part of its paragraph: %s",
    (text) => expectRoundTrip(p("a", br, t(text))),
  );

  it("guards a line start that a text boundary splits", () => {
    expectRoundTrip(p(t("-"), t(" x")));
    expectRoundTrip(p(t("1"), t(". x")));
  });

  it("pairs a literal == with one inside code", () => {
    expectRoundTrip(p(t("a == b "), t("c == d", "code")));
  });

  it("keeps the mark's own character inside underline and highlight", () => {
    expectRoundTrip(p(t("i++", "underline")));
    expectRoundTrip(p(t("a=b", "highlight")));
  });

  it.each(["bold", "italic", "strike"])("keeps %s inside a word, next to punctuation", (mark) => {
    expectRoundTrip(p("a", t("(b)", mark), "c"));
    expectRoundTrip(p(t("Note:", mark), "text"));
    expectRoundTrip(p("x", t("«é»", mark)));
  });

  it.each(["bold", "italic", "strike", "underline", "highlight"])(
    "writes no %s delimiters around blank text",
    (mark) => {
      const markdown = markdownOf(p("a", t("  ", mark), "b"));
      expect(markdown).toBe("a  b");
    },
  );

  it("writes none around blank text cut off from its mark's other text", () => {
    const content = p(t("a", "bold"), t(" "), t("  ", "bold"), t(" "), t("b", "bold"));
    expect(markdownOf(content)).toBe("**a**    **b**");
  });

  it("does not let a code span's indent make a code block", () => {
    const [server] = readBack(markdownOf(p(t("    x", "code"))));
    expect(server).toEqual(canonical(p(t("x", "code"))));
  });

  it("keeps a closing # in a heading", () => {
    expectRoundTrip(heading("C #"));
    expectRoundTrip(heading("#"));
    expectRoundTrip({ ...p(t("C", "italic"), " #"), type: "heading", attrs: { level: 2 } });
  });

  it("does not turn ! before a link into an image", () => {
    expectRoundTrip(p("Look!", link("here", { href: "/a" })));
  });

  it("keeps a table cell's pipes in the cell", () => {
    expectRoundTrip(table(p("a | b \\| c")));
    expectRoundTrip(table(p(link("a|b", { href: "/x|y", title: "t|u" }))));
  });

  it.each([
    ["a heading", { ...heading("one"), content: [t("one"), br, t("two #")] }],
    ["a heading, after bold", { ...heading(""), content: [t("a:", "bold"), br, br, t("# b")] }],
    ["a bullet item", bullet(p("one", br, t("# two")))],
    ["an ordered item", node("orderedList", node("listItem", p("one", br, t("two"))))],
    ["a task item", node("taskList", node("taskItem", p("one", br, t("two"))))],
    ["a table cell", table(p("one", br, t("two")))],
    ["a double break", p("one", br, br, t("two"))],
    ["a leading break", p(br, t("two"))],
    ["a blank line of spaces", p("one", br, t("  "), br, t("two"))],
  ])("keeps the line break in %s", (_name, content) => {
    const [server, browser] = readBack(markdownOf(content));
    // Spaces on a blank line are not preserved.
    const trimmed = (json: unknown) =>
      JSON.stringify(json).replace('{"type":"text","text":"  "},', "");
    expect(trimmed(server)).toBe(trimmed(canonical(content)));
    expect(trimmed(browser)).toBe(trimmed(canonical(content)));
  });

  it("leaves ordinary prose alone", () => {
    const prose = "Version 2.0 is out - see #12 (a+b=c), i++ and x == y.";
    expect(markdownOf(p(prose))).toBe(prose);
    expect(markdownOf(p("one", br, t("two")))).toBe("one  \ntwo");
  });

  it("reads the references and tags it writes, on a server too", () => {
    const [server] = readBack("&#97;&#x62; <em>i</em> <strong>s</strong> x<br/>y `&#97;<br>`");
    expect(server).toEqual(
      canonical(
        p("ab ", t("i", "italic"), " ", t("s", "bold"), " x", br, t("y "), t("&#97;<br>", "code")),
      ),
    );
  });
});

describe("image alt text", () => {
  const html = "<img src=x onerror=alert(1)>";
  const image = (alt: string, title: string | null = null): Node => ({
    type: "image",
    attrs: { src: "/a.png", alt, title },
  });

  // A backtick with no partner stops `marked` reading `![…]` as an image at all.
  // Each row is the alt text and what another reader displays for it.
  it.each([
    [`\` ${html}`, `\` ${html}`],
    ["`", "`"],
    ["a`b`c", "a`b`c"],
    ["\\` \\", "\\` \\"],
    ["<b>bold</b>", "<b>bold</b>"],
    ["x & y &lt; &#65; &amp;", "x & y &lt; &#65; &amp;"],
    ["[c](javascript:alert(1))", "c"],
    ["a_b *c*", "a_b c"],
  ])("stays the alt text of one image: %s", (alt, shown) => {
    const content = image(alt, html);
    const rendered = editor.markdown!.instance.parse(markdownOf(content)) as string;
    const body = new DOMParser().parseFromString(rendered, "text/html").body;
    expect([...body.querySelectorAll("*")].map((element) => element.tagName)).toEqual(["P", "IMG"]);
    const img = body.querySelector("img")!;
    expect([img.getAttribute("src"), img.alt, img.title]).toEqual(["/a.png", shown, html]);
    expectRoundTrip(content);
  });
});

describe("an image in a table cell", () => {
  const html = "<img src=x onerror=alert(1)>";
  const image = (src: string, alt: string, title: string): Node => ({
    type: "image",
    attrs: { src, alt, title },
  });

  // A bare pipe splits the row, and the rest of the image lands in the next cell as HTML.
  it.each([
    ["title", image("/a.png", "a", `x | ${html}`)],
    ["title, after a backslash", image("/a.png", "a", `x\\| ${html}`)],
    ["alt text", image("/a.png", "x | y", html)],
    ["address", image("/a|b.png", "a", html)],
  ])("keeps a pipe in its %s inside the cell", async (_name, content) => {
    const markdown = markdownOf(table(content));
    const rendered = editor.markdown!.instance.parse(markdown) as string;
    const body = new DOMParser().parseFromString(rendered, "text/html").body;
    const images = [...body.querySelectorAll("img")];
    const { src, alt, title } = content.attrs!;
    expect(images.map((img) => [img.getAttribute("src"), img.alt, img.title])).toEqual([
      [encodeURI(src), alt, title],
    ]);
    expect(images[0]!.parentElement!.tagName).toBe("TH");
    // The import leaves default attributes out, which the schema fills.
    const imported = JSON.parse(await markdownToPageContent(markdown));
    expect(editor.schema.nodeFromJSON(imported).toJSON()).toEqual(canonical(table(content)));
  });
});

// One column hides a split row: `marked` drops the cells past the header's count.
describe("a pipe in a table of two columns", () => {
  const html = "<img src=x onerror=alert(1)>";
  const cell = (type: string, content: Node) => node(type, content);
  const twoColumns = (content: Node) =>
    node(
      "table",
      node("tableRow", cell("tableHeader", p("h")), cell("tableHeader", p("i"))),
      node("tableRow", cell("tableCell", content), cell("tableCell", p("z"))),
    );
  const image = (title: string): Node => ({
    type: "image",
    attrs: { src: "/a.png", alt: "a", title },
  });

  it.each([
    ["a link title", p(link("a", { href: "/a", title: `| ${html}` }))],
    ["an image title", image(`| ${html}`)],
    ["text", p(`| ${html}`)],
  ])("stays in its cell: %s", (_name, content) => {
    const rendered = editor.markdown!.instance.parse(markdownOf(twoColumns(content))) as string;
    const body = new DOMParser().parseFromString(rendered, "text/html").body;
    expect(body.querySelector("[onerror]")).toBeNull();
    expect(body.querySelectorAll("td")[1]!.textContent).toBe("z");
  });
});

describe("text another reader takes for markup", () => {
  const html = "<img src=x onerror=alert(1)>";
  const titled = (text: string): Node => link(text, { href: "https://e.com", title: html });
  const code = t(html, "code");
  const fence: Node = { type: "codeBlock", content: [{ type: "text", text: `${html}\n\na` }] };
  const item = (...content: Node[]) => node("listItem", ...content);
  const rows: [string, Node[]][] = [
    ["link text that is a link", [p(link("[click](javascript:alert(1))", { href: "/a" }))]],
    ["link text that is an image", [p(link("![y](//evil.example/p)", { href: "/a" }))]],
    ["a bare address, then code", [p("See www.a.com", code)]],
    ["a bare address, then a link", [p("See http://a.com", titled("x"))]],
    ["a bold address, then code", [p(t("www.a.com", "bold"), code)]],
    ["a bare address, then italic", [p("https://a.com/b", t("x", "italic"))]],
    ["italic, strikethrough, code", [p(t(",", "italic"), t(">", "strike"), code)]],
    ["a word, strikethrough, code", [p("a", t("/", "strike"), code)]],
    ["a blank line in link text", [p(titled("a\n\nb"))]],
    ["carriage returns in link text", [p(titled("a\r\rb"))]],
    ["a newline after a leading break", [p(br, t("\n"), titled("x"))]],
    ["a newline after a break", [p("a", br, t("\n"), titled("x"))]],
    ["a newline in a heading", [{ ...heading("a\n"), content: [t("a\n\n"), titled("b")] }]],
    ["a newline in a table cell", [table(p("a\n", titled("b")))]],
    ["a newline in a list item", [bullet(p(titled("a\n\nb")))]],
  ];

  it.each(rows)("stays text: %s", (_name, content) => {
    const markdown = markdownOf(...content);
    const rendered = new Marked().parse(markdown) as string;
    const body = new DOMParser().parseFromString(rendered, "text/html").body;
    expect(body.querySelector('img, [href^="javascript:" i]'), rendered).toBeNull();
    expectRoundTrip(...content);
  });

  // `marked` reads `- ` with nothing more as text, and the code under it as a paragraph.
  it("keeps an empty item with a list under it an item", async () => {
    const content = bullet(p(), node("bulletList", item(p(), fence)));
    const markdown = markdownOf(content);
    const rendered = new Marked().parse(markdown) as string;
    const body = new DOMParser().parseFromString(rendered, "text/html").body;
    expect(body.querySelector("img"), rendered).toBeNull();
    expect(body.querySelectorAll("li li pre")).toHaveLength(1);
    // The parser leaves the empty paragraphs out, which the server import fills.
    const imported = JSON.parse(await markdownToPageContent(markdown));
    expect(editor.schema.nodeFromJSON(imported).toJSON()).toEqual(canonical(content));
  });

  // Written as bare text, so it is no link to the guards either.
  it("keeps code after a refused link on an address", () => {
    const markdown = markdownOf(p(link("http://a", { href: "a:" }), code));
    expect(markdown).toBe(`http&#58;//a\`${html}\``);
  });

  it.each(["see www.a.com and http://b.com now", "a\nb"])(
    "is written as it was typed: %j",
    (text) => {
      expect(markdownOf(p(text))).toBe(text);
    },
  );

  it("writes strikethrough with tildes when code does not follow it directly", () => {
    expect(markdownOf(p(t("a", "strike"), " ", t("b", "code")))).toBe("~~a~~ `b`");
  });
});

// `marked` reads `\\"` as an escaped quote, so a title ending in a backslash ran on into the next
// link or code span, and what that held was live HTML.
describe("a link or image title", () => {
  const html = "<img src=x onerror=alert(1)>";
  const titled = (text: string, title: string) => link(text, { href: "https://e.com", title });
  const image = (title: string): Node => ({
    type: "image",
    attrs: { src: "/a.png", alt: "a", title },
  });
  const code = t(`")${html}`, "code");

  it.each<[string, Node[]]>([
    ["then a link", [p(titled("a", "\\"), " ", titled("b", `)${html}`))]],
    ["then code", [p(titled("a", "\\"), " ", code)]],
    ["of an image, before code", [image("\\"), p(code)]],
    ["with a backslash before a quote", [p(titled("a", '\\"'), " ", titled("b", `)${html}`))]],
    ["that holds references", [p(titled("a", "&amp; &lt; &#92; &copy; a&b <c>"))]],
    ["of an image that holds them", [image('\\ " &amp; &#92; <c>')]],
  ])("stays a title: %s", (_name, content) => {
    const rendered = new Marked().parse(markdownOf(...content)) as string;
    const body = new DOMParser().parseFromString(rendered, "text/html").body;
    expect(body.querySelector("[onerror]"), rendered).toBeNull();
    const stored = content.flatMap((block) => block.content ?? [block]);
    const titles = stored.flatMap((n) => n.attrs?.title ?? n.marks?.[0]?.attrs?.title ?? []);
    expect([...body.querySelectorAll("[title]")].map((el) => el.getAttribute("title"))).toEqual(
      titles,
    );
    expectRoundTrip(...content);
  });
});

describe("code where another reader would take it for text", () => {
  const html = "<img src=x onerror=alert(1)>";
  const fence: Node = {
    type: "codeBlock",
    attrs: { language: null },
    content: [{ type: "text", text: `${html}\n\na` }],
  };
  const item = (...content: Node[]) => node("listItem", ...content);
  const list = (attrs: Record<string, unknown>, ...content: Node[]): Node => ({
    type: "orderedList",
    attrs,
    content,
  });
  const numbered = (...content: Node[]) => list({ start: 1, type: null }, ...content);
  const lettered = (type: string, ...content: Node[]) => list({ start: 1, type }, ...content);

  function render(markdown: string) {
    const rendered = new Marked().parse(markdown) as string;
    const body = new DOMParser().parseFromString(rendered, "text/html").body;
    expect(body.querySelector('img, [href^="javascript:" i]'), rendered).toBeNull();
    return body;
  }

  /** The server import fills the empty paragraphs the parser leaves out. */
  async function expectImport(...content: Node[]) {
    const imported = JSON.parse(await markdownToPageContent(markdownOf(...content)));
    expect(editor.schema.nodeFromJSON(imported).toJSON()).toEqual(canonical(...content));
  }

  it.each([
    ["numbers in numbers", numbered(item(p("t"), numbered(item(p("u"), fence))))],
    ["three levels", numbered(item(p("t"), numbered(item(p("u"), numbered(item(p("v"), fence))))))],
    ["from 10", list({ start: 10, type: null }, item(p("t"), numbered(item(p("u"), fence))))],
    [
      "a nested list from 3",
      numbered(item(p("t"), list({ start: 3, type: null }, item(p("u"), fence)))),
    ],
    [
      "a list from 3 in a bullet",
      bullet(p("t"), list({ start: 3, type: null }, item(p("u"), fence))),
    ],
    ["empty numbered items", numbered(item(p(), numbered(item(p(), fence))))],
    ["empty items from 2", list({ start: 2, type: null }, item(p(), fence))],
    ["an empty bullet in a bullet", bullet(p("t"), node("bulletList", item(p(), fence)))],
    ["letters in letters", lettered("a", item(p("t"), lettered("a", item(p("u"), fence))))],
    ["roman in roman", lettered("i", item(p("t"), lettered("i", item(p("u"), fence))))],
    [
      "a bullet in letters",
      lettered("a", item(p("t"), lettered("A", item(p("u"), bullet(p("v"), fence))))),
    ],
    [
      "a quote in letters",
      lettered("a", item(p("t"), lettered("a", item(p("u"), node("blockquote", fence))))),
    ],
  ])("stays code: %s", async (_name, content) => {
    render(markdownOf(content));
    await expectImport(content);
  });

  // The reader's correction must not move a lettered marker.
  it("reads letters back under a marker three columns wide", async () => {
    const inner = lettered("a", item(p("b"), numbered(item(p("c")))), item(p("d")));
    await expectImport(list({ start: 99, type: null }, item(p("t"), inner)));
  });

  it("indents an inner list by the width of the marker", () => {
    const content = numbered(item(p("t"), numbered(item(p("u")))));
    expect(markdownOf(content)).toBe("1. t\n   1. u");
    const body = new DOMParser().parseFromString(
      new Marked().parse(markdownOf(content)) as string,
      "text/html",
    ).body;
    expect(body.querySelectorAll("ol ol li")).toHaveLength(1);
  });

  it.each([
    ["at the marker's width", "1. t\n\n   ```\n   a\n     b\n   ```", "a\n  b"],
    ["two spaces in, as an earlier export wrote it", "1. t\n  ```\n   a\n  ```", " a"],
  ])("reads code under a numbered item written %s", async (_name, markdown, code) => {
    const imported = JSON.parse(await markdownToPageContent(markdown));
    const [, block] = imported.content[0].content[0].content;
    expect(block.content[0].text).toBe(code);
  });

  // A table row is one line, on which a fence holds nothing.
  it.each([
    ["a code block", node("tableCell", fence), html],
    ["a quoted one", node("tableCell", node("blockquote", fence)), html],
    [
      "unbalanced backticks in a nested table",
      node(
        "tableCell",
        node("table", node("tableRow", node("tableCell", p("y")))),
        node(
          "blockquote",
          { type: "codeBlock" },
          { type: "codeBlock", content: [{ type: "text", text: `${html}\`\`\`\`` }] },
        ),
      ),
      `${html}\`\`\`\``,
    ],
    [
      "two in one quote, beside another block",
      node(
        "tableCell",
        node(
          "blockquote",
          { type: "codeBlock", content: [{ type: "text", text: "```" }] },
          { type: "codeBlock", content: [{ type: "text", text: `a\n${html}` }] },
        ),
        p("t"),
      ),
      html,
    ],
  ])("stays code in a table cell: %s", (_name, cell, code) => {
    const content = node(
      "table",
      node("tableRow", node("tableHeader", p("h"))),
      node("tableRow", cell),
    );
    const body = render(markdownOf(content));
    const spans = [...body.querySelectorAll("td code")].map((span) => span.textContent);
    expect(spans).toContain(code);
  });
});

describe("placeholder characters in a document", () => {
  const image = (attrs: Record<string, string>): Node => ({ type: "image", attrs });
  const src = "https://e.example/a.png";
  const href = "https://e.example/";

  /** The same content with and without them. `_` marks where one goes. */
  const cases: [string, (mark: (value: string) => string) => Node][] = [
    ["text", (m) => p(m("a_b_106_c"))],
    ["a marked run of nothing else", (m) => p("a", ...(m("_") ? [t(m("_"), "bold")] : []), "b")],
    ["link text", (m) => p(link(m("a_b"), { href }))],
    ["a link destination", (m) => p(link("a", { href: m("_106_avascript:alert%281%29") }))],
    ["a link title", (m) => p(link("a", { href, title: m("<img src=x onerror=alert(1)>_") }))],
    ["an image source", (m) => image({ src: m("https://e.example/_a.png") })],
    ["an image alt", (m) => image({ src, alt: m("<img src=x onerror=alert(1)>_") })],
    ["an image title", (m) => image({ src, title: m("<img src=x onerror=alert(1)>_") })],
    ["a code span", (m) => p(t(m("a_`_b"), "code"))],
    ["a code block", (m) => node("codeBlock", t(m("a_```_b")))],
    ["a table cell", (m) => table(p(m("a_|_b")))],
  ];

  describe.each(["\uFDD0", "\uFDD1", "\uFDD2", "\uFDD3"])("placeholder %#", (placeholder) => {
    it.each(cases)("leaves %s as if it were not there", (_name, content) => {
      const dirty = markdownOf(content((value) => value.replaceAll("_", placeholder)));
      expect(dirty).toBe(markdownOf(content((value) => value.replaceAll("_", ""))));
    });
  });

  it("never becomes a character reference", () => {
    const destination = "\uFDD1106\uFDD2avascript:alert%281%29";
    expect(markdownOf(p(link("c", { href: destination })))).toBe(
      "[c](<106avascript:alert%281%29>)",
    );
  });

  it("cannot hide a scheme from the URL gate", () => {
    expect(markdownOf(p(link("c", { href: "java\uFDD0script:alert(1)" })))).toBe("c");
  });
});
