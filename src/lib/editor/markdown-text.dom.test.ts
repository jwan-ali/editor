/**
 * Text in `getMarkdown()` output must read back as the same document, both in a
 * browser and on a server, where the importer has no `DOMParser`.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Editor, type JSONContent } from "@tiptap/core";
import { MarkdownManager } from "@tiptap/markdown";
import { createClientExtensions, createImportExtensions } from "./extensions";

vi.mock("@ja/ui", () => ({ claimEscape: () => {} }));

let editor: Editor;
let manager: MarkdownManager;

// The first load of the extension graph is a transform-cache cost, not a test's.
beforeAll(async () => {
  editor = new Editor({ extensions: await createClientExtensions() });
  manager = new MarkdownManager({ extensions: await createImportExtensions() });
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
