import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getSchema } from "@tiptap/core";
import JSZip from "jszip";
import mammoth from "mammoth";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createContentExtensions } from "../../extensions";
import { MAX_TABLE_GRID_CELLS } from "../../safe-content";
import { cssColorToHex } from "./css-color";
import { pageContentToDocx } from "./export";
import { imageInfo } from "./image-size";

// What reaches the .docx: every node's text and every mark's formatting.

type Json = Record<string, unknown>;
const text = (value: string, ...marks: Json[]): Json => ({
  type: "text",
  text: value,
  ...(marks.length ? { marks } : {}),
});
const node = (type: string, ...content: Json[]): Json => ({
  type,
  ...(content.length ? { content } : {}),
});
const para = (value: string, ...marks: Json[]) => node("paragraph", text(value, ...marks));
const mark = (type: string, attrs?: Json): Json => ({ type, ...(attrs ? { attrs } : {}) });
const withAttrs = (target: Json, attrs: Json): Json => ({ ...target, attrs });

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
const GIF = Buffer.from("R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==", "base64");
const WEBP = Buffer.from("UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==", "base64");

let dir = "";
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "ed-docx-writer-"));
  await Promise.all([
    writeFile(join(dir, "a.png"), PNG),
    writeFile(join(dir, "a.gif"), GIF),
    writeFile(join(dir, "a.webp"), WEBP),
  ]);
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function exported(...content: Json[]) {
  const buf = await pageContentToDocx(JSON.stringify({ type: "doc", content }), "T", dir);
  const zip = await JSZip.loadAsync(buf);
  const read = async (name: string) => (await zip.file(name)?.async("string")) ?? "";
  const xml = await read("word/document.xml");
  return {
    buf,
    zip,
    xml,
    read,
    media: Object.keys(zip.files).filter((f) => f.startsWith("word/media/") && !f.endsWith("/")),
    /** Every text run with its properties. */
    runs: [...xml.matchAll(/<w:r>(.*?)<\/w:r>/gs)].map(([, run]) => ({
      props: /<w:rPr>(.*?)<\/w:rPr>/s.exec(run!)?.[1] ?? "",
      text: [...run!.matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>/g)].map((m) => m[1]).join(""),
    })),
    paragraphs: [...xml.matchAll(/<w:p>.*?<\/w:p>/gs)].map(([p]) => p),
  };
}

const textOf = (xml: string) =>
  [...xml.matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>/g)].map((m) => m[1]).join(" ");

const cell = (...content: Json[]) => node("tableCell", ...content);
const row = (...cells: Json[]) => node("tableRow", ...cells);
const table = (...rows: Json[]) => node("table", ...rows);
const task = (checked: boolean, ...content: Json[]) =>
  withAttrs(node("taskItem", ...content), { checked });

/** Each wraps a block the way a stored document can. */
const CONTAINERS: Record<string, (inner: Json) => Json> = {
  document: (inner) => inner,
  quote: (inner) => node("blockquote", para("lead"), inner),
  "bullet item": (inner) => node("bulletList", node("listItem", para("lead"), inner)),
  "ordered item": (inner) => node("orderedList", node("listItem", para("lead"), inner)),
  "task item": (inner) => node("taskList", task(false, para("lead"), inner)),
  cell: (inner) => table(row(cell(inner))),
  "header cell": (inner) => table(row(node("tableHeader", inner))),
};

const BLOCKS: Record<string, Json> = {
  paragraphs: node("blockquote", para("w1"), para("w2")),
  heading: withAttrs(node("heading", text("w1")), { level: 3 }),
  code: node("codeBlock", text("w1\nw2")),
  "bullet list": node("bulletList", node("listItem", para("w1"), para("w2"))),
  "ordered list": node("orderedList", node("listItem", para("w1"))),
  "task list": node("taskList", task(true, para("w1")), task(false, para("w2"))),
  table: table(row(cell(para("w1")), cell(para("w2")))),
};

describe("no text is left out", () => {
  const cases = Object.entries(CONTAINERS).flatMap(([container, wrap]) =>
    Object.entries(BLOCKS).map(([block, inner]) => [block, container, wrap(inner), inner] as const),
  );

  it.each(cases)("%s in a %s", async (_block, _container, content, inner) => {
    const written = textOf((await exported(content)).xml);
    for (const [word] of JSON.stringify(inner).matchAll(/w\d/g)) expect(written).toContain(word);
  });

  it.each(Object.entries(CONTAINERS))("an image in a %s", async (_container, wrap) => {
    const image = { type: "image", attrs: { src: "/uploads/a.png" } };
    const { media, xml } = await exported(wrap(image));
    expect(media).toHaveLength(1);
    expect(xml).toContain("<w:drawing>");
  });
});

const MARKS: [string, Json, RegExp][] = [
  ["bold", mark("bold"), /<w:b\/>/],
  ["italic", mark("italic"), /<w:i\/>/],
  ["underline", mark("underline"), /<w:u w:val="single"\/>/],
  ["strike", mark("strike"), /<w:strike\/>/],
  ["colour", mark("textStyle", { color: "#ff0000" }), /<w:color w:val="ff0000"\/>/],
  ["highlight", mark("highlight", { color: "#ffee00" }), /w:fill="ffee00"/],
  ["link", mark("link", { href: "https://example.com" }), /<w:rStyle w:val="Hyperlink"\/>/],
];

describe("no formatting is left out", () => {
  const pairs = MARKS.flatMap((a, i) => MARKS.slice(i).map((b) => [a[0], b[0], a, b] as const));

  it.each(pairs)("%s with %s", async (_a, _b, first, second) => {
    const marks = first === second ? [first[1]] : [first[1], second[1]];
    const { runs } = await exported(para("word", ...marks));
    const run = runs.find((r) => r.text === "word")!;
    expect(run.props).toMatch(first[2]);
    expect(run.props).toMatch(second[2]);
  });

  it("writes inline code and a highlight without a colour", async () => {
    const { runs } = await exported(
      node("paragraph", text("mono", mark("code")), text("lit", mark("highlight"))),
    );
    expect(runs[0]!.props).toContain("Courier New");
    expect(runs[1]!.props).toContain('w:fill="FFFF00"');
  });

  it("keeps alignment, a cell's included", async () => {
    const { paragraphs } = await exported(
      withAttrs(para("c"), { textAlign: "center" }),
      withAttrs(para("j"), { textAlign: "justify" }),
      table(row(withAttrs(cell(para("r")), { align: "right" }))),
    );
    expect(paragraphs[0]).toContain('<w:jc w:val="center"/>');
    expect(paragraphs[1]).toContain('<w:jc w:val="both"/>');
    expect(paragraphs[2]).toContain('<w:jc w:val="right"/>');
  });

  it("keeps line breaks, tabs and repeated spaces", async () => {
    const { xml } = await exported(
      node("codeBlock", text("one\n  two\n\n\tfour")),
      node("paragraph", text("a   b"), node("hardBreak"), text("c")),
    );
    expect(xml.match(/<w:br\/>/g)).toHaveLength(4);
    expect(xml).toContain("<w:tab/>");
    expect(xml).toContain('<w:t xml:space="preserve">  two</w:t>');
    expect(xml).toContain('<w:t xml:space="preserve">a   b</w:t>');
  });

  it("keeps a divider, a quote and the heading level", async () => {
    const { paragraphs } = await exported(
      node("horizontalRule"),
      node("blockquote", para("q")),
      withAttrs(node("heading", text("h")), { level: 4 }),
    );
    expect(paragraphs[0]).toMatch(/<w:pBdr><w:bottom /);
    expect(paragraphs[1]).toMatch(/<w:pBdr><w:left /);
    expect(paragraphs[1]).toContain('<w:ind w:left="360"/>');
    expect(paragraphs[2]).toContain('<w:pStyle w:val="Heading4"/>');
  });

  it("keeps a task's checked state as text", async () => {
    const { xml } = await exported(
      node("taskList", task(true, para("done")), task(false, para("open"))),
    );
    expect(textOf(xml)).toBe("☒ done ☐ open");
  });

  it("starts each ordered list at its own number and style", async () => {
    const list = (start: number, type: string | null) =>
      withAttrs(node("orderedList", node("listItem", para("x"))), { start, type });
    const { read } = await exported(list(5, null), list(2, "a"));
    const numbering = await read("word/numbering.xml");
    expect(numbering).toMatch(/<w:start w:val="5"\/><w:numFmt w:val="decimal"\/>/);
    expect(numbering).toMatch(/<w:start w:val="2"\/><w:numFmt w:val="lowerLetter"\/>/);
  });

  it("puts a link's address in the package, and no unsafe one", async () => {
    const link = (href: string) => para("go", mark("link", { href }));
    const { read } = await exported(
      link("https://example.com/a?x=1&y=2"),
      link("javascript:alert(1)"),
      link("file:///etc/passwd"),
    );
    const rels = await read("word/_rels/document.xml.rels");
    expect(rels).toContain("https://example.com/a?x=1&amp;y=2");
    expect(rels).not.toMatch(/javascript|passwd/);
  });

  it("writes no network path: UNC is dropped and `//host` gets https", async () => {
    const link = (href: string) => para("go", mark("link", { href }));
    const { read } = await exported(
      link("\\\\unc.example\\share"),
      link("//one.example/p"),
      link("////two.example/p"),
    );
    const rels = await read("word/_rels/document.xml.rels");
    const targets = [...rels.matchAll(/Target="([^"]*)" TargetMode="External"/g)].map((m) => m[1]);
    expect(targets.sort()).toEqual(["https://one.example/p", "https://two.example/p"]);
  });
});

describe("tables", () => {
  const span = (attrs: Json, value: string) => withAttrs(cell(para(value)), attrs);

  it("keeps spans and column widths", async () => {
    const { xml } = await exported(
      table(
        row(span({ colspan: 2, colwidth: [100, 200] }, "wide")),
        row(span({ rowspan: 2 }, "tall"), cell(para("x"))),
        row(cell(para("y"))),
      ),
    );
    expect(xml).toContain('<w:gridSpan w:val="2"/>');
    expect(xml).toContain('<w:vMerge w:val="restart"/>');
    expect(xml).toContain('<w:vMerge w:val="continue"/>');
    expect(xml).toContain('<w:gridCol w:w="1500"/><w:gridCol w:w="3000"/>');
    expect(textOf(xml)).toBe("wide tall x y");
  });

  it("fills a short row instead of losing the longer one", async () => {
    const { xml } = await exported(
      table(row(cell(para("a")), cell(para("b")), cell(para("c"))), row(cell(para("d")))),
    );
    const rows = [...xml.matchAll(/<w:tr>.*?<\/w:tr>/gs)].map(([r]) => r);
    expect(rows[0]!.match(/<w:tc>/g)).toHaveLength(3);
    expect(rows[1]).toContain('<w:gridSpan w:val="2"/>');
  });

  it("refuses a grid too large to lay out", async () => {
    const wide = span({ colspan: 200 }, "x");
    const rows = Array.from({ length: MAX_TABLE_GRID_CELLS / 200 + 1 }, () => row(wide));
    await expect(exported(table(...rows))).rejects.toThrow(/table is too large/);
  });
});

describe("images", () => {
  const image = (attrs: Json) => ({ type: "image", attrs });

  it.each(["png", "gif", "webp"])("embeds a local %s with a declared type", async (format) => {
    const { media, read } = await exported(image({ src: `/uploads/a.${format}` }));
    expect(media).toHaveLength(1);
    expect(media[0]).toMatch(new RegExp(`\\.${format}$`));
    expect(await read("[Content_Types].xml")).toContain(`Extension="${format}"`);
  });

  it("keeps the stored size and description", async () => {
    const { xml } = await exported(
      image({ src: "/uploads/a.png", width: 40, height: 20, alt: "A <chart>" }),
    );
    expect(xml).toContain(`cx="${40 * 9525}" cy="${20 * 9525}"`);
    expect(xml).toContain('descr="A &lt;chart&gt;"');
  });

  it("names an image it cannot embed instead of dropping it", async () => {
    const { xml, media } = await exported(
      image({ src: "https://example.com/x.png", alt: "remote chart" }),
      image({ src: "/uploads/missing.png", title: "lost" }),
      image({ src: "data:image/png;base64,AAAA" }),
    );
    expect(media).toHaveLength(0);
    expect(textOf(xml)).toBe("[Image: remote chart] [Image: lost] [Image]");
  });
});

describe("the package", () => {
  it("drops the characters XML cannot hold and keeps the rest", async () => {
    const { xml } = await exported(para("a\u0000b\u000Bc\uD800d😀"));
    expect(textOf(xml)).toBe("abcd😀");
  });

  it("is readable by another .docx reader", async () => {
    const { buf } = await exported(
      withAttrs(node("heading", text("Title")), { level: 2 }),
      node("bulletList", node("listItem", para("item"))),
      table(row(withAttrs(node("tableHeader", para("head")), { colspan: 2 }))),
      node("paragraph", text("it", mark("italic")), text("st", mark("strike"))),
    );
    expect((await mammoth.convertToHtml({ buffer: buf })).value).toBe(
      "<h2>Title</h2><ul><li>item</li></ul>" +
        '<table><thead><tr><th colspan="2"><p>head</p></th></tr></thead></table>' +
        "<p><em>it</em><s>st</s></p>",
    );
  });

  // A node or mark added to the editor fails here until the writer handles it.
  it("handles every node and mark in the editor's schema", async () => {
    const schema = getSchema(await createContentExtensions());
    const every = [
      withAttrs(node("heading", text("h")), { level: 1 }),
      node("paragraph", ...MARKS.map(([, m]) => text("m", m)), text("c", mark("code"))),
      node("paragraph", node("hardBreak"), text("s", mark("textStyle"))),
      node("blockquote", para("q")),
      node("bulletList", node("listItem", para("b"))),
      node("orderedList", node("listItem", para("o"))),
      node("taskList", task(false, para("t"))),
      node("codeBlock", text("x")),
      node("horizontalRule"),
      { type: "image", attrs: { src: "/uploads/a.png" } },
      table(row(node("tableHeader", para("th"))), row(cell(para("td")))),
    ];
    const used = JSON.stringify(every);
    const names = [...Object.keys(schema.nodes), ...Object.keys(schema.marks)];
    for (const name of names.filter((n) => n !== "doc")) expect(used).toContain(`"type":"${name}"`);
    await expect(exported(...every)).resolves.toBeTruthy();
  });
});

describe("cssColorToHex", () => {
  it.each([
    ["#abc", "aabbcc"],
    ["#AABBCC80", "aabbcc"],
    ["red", "ff0000"],
    ["rgb(255, 0, 128)", "ff0080"],
    ["rgba(0 100% 0 / 50%)", "00ff00"],
    ["hsl(120, 100%, 25%)", "008000"],
    ["transparent", null],
    ["#zzz", null],
    ["oklch(50% 0.2 30)", null],
  ])("%s", (color, hex) => expect(cssColorToHex(color)).toBe(hex));
});

describe("imageInfo", () => {
  it("reads each accepted format", () => {
    const jpeg = Buffer.from("ffd8ffe000040000ffc0000b080014001e0100", "hex");
    expect(imageInfo(PNG)).toEqual({ type: "png", width: 1, height: 1 });
    expect(imageInfo(GIF)).toEqual({ type: "gif", width: 1, height: 1 });
    expect(imageInfo(WEBP)).toEqual({ type: "webp", width: 1, height: 1 });
    expect(imageInfo(jpeg)).toEqual({ type: "jpg", width: 30, height: 20 });
    expect(imageInfo(Buffer.from("not an image"))).toBeNull();
    expect(imageInfo(Buffer.from("ffd8ffe00000", "hex"))).toBeNull();
  });
});
