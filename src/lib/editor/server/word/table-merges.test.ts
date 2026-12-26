import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getSchema, type JSONContent } from "@tiptap/core";
import { TableMap } from "@tiptap/pm/tables";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createImportExtensions } from "../../extensions";
import { decodeEntities } from "../../testing/host/html-entities";
import { htmlToMarkdown } from "../../testing/host/html-to-markdown";
import { sniffImage } from "../../testing/host/image-type";
import { docxToPageContent } from "./convert";
import { pageContentToDocx } from "./export";
import { restoreMergedCells } from "./table-merges";

let dir = "";
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "ed-docx-merges-"));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

const para = (text: string): JSONContent => ({
  type: "paragraph",
  ...(text ? { content: [{ type: "text", text }] } : {}),
});
type Spec = [text: string, colspan?: number, rowspan?: number];
const table = (rows: Spec[][]): JSONContent => ({
  type: "table",
  content: rows.map((row) => ({
    type: "tableRow",
    content: row.map(([text, colspan = 1, rowspan = 1]) => ({
      type: "tableCell",
      attrs: { colspan, rowspan },
      content: [para(text)],
    })),
  })),
});

const textOf = (node: JSONContent): string =>
  node.text ?? (node.content ?? []).map(textOf).join("");
const tablesIn = (node: JSONContent): JSONContent[] =>
  node.type === "table" ? [node] : (node.content ?? []).flatMap(tablesIn);
const shape = (node: JSONContent): Spec[][] =>
  node.content!.map((row) =>
    (row.content ?? []).map((c) => [textOf(c), c.attrs?.colspan ?? 1, c.attrs?.rowspan ?? 1]),
  );
const filled = (rows: Spec[][]) =>
  rows.map((row) => row.map(([text, colspan = 1, rowspan = 1]) => [text, colspan, rowspan]));

/** Out to a .docx and back, through both directions of the module. */
async function reimport(...content: JSONContent[]) {
  const buffer = await pageContentToDocx(JSON.stringify({ type: "doc", content }), "T", dir);
  const helpers = { sniffImage, htmlToMarkdown, decodeEntities };
  const { content: stored } = await docxToPageContent(buffer, helpers, dir);
  return JSON.parse(stored) as JSONContent;
}

const LAYOUTS: [string, Spec[][]][] = [
  [
    "a merged first cell",
    [
      [["ab", 2], ["c"]],
      [["d"], ["e"], ["f"]],
    ],
  ],
  ["a merged column", [[["a"], ["b"]], [["tall", 1, 2], ["x"]], [["y"]]]],
  ["a merged block", [[["big", 2, 2], ["r"]], [["s"]], [["t"], ["u"], ["v"]]]],
  ["a full-width cell", [[["a"], ["b"]], [["all", 2]], [[""], [""]]]],
  // No `|` in the first row: the test copy of `htmlToMarkdown` miscounts its columns.
  ["marks and entities", [[["a & <c>", 2]], [["*d*|x"], ["1. e"]]]],
];

describe("merged cells through a Word import", () => {
  it.each(LAYOUTS)("comes back with %s", async (_name, rows) => {
    const [restored] = tablesIn(await reimport(table(rows)));
    expect(shape(restored!)).toEqual(filled(rows));
    const schema = getSchema(await createImportExtensions());
    // Nothing for the editor's table repair to change.
    expect(TableMap.get(schema.nodeFromJSON(restored)).problems).toBeNull();
  });

  it("keeps each table's own merges", async () => {
    const first: Spec[][] = [[["a", 2]], [["b"], ["c"]]];
    const second: Spec[][] = [[["d"], ["e"]], [["f", 2]]];
    const tables = tablesIn(await reimport(table(first), para("between"), table(second)));
    expect(tables.map(shape)).toEqual([filled(first), filled(second)]);
  });

  it("drops a row that held only merged cells, and the span over it", async () => {
    const rows: Spec[][] = [
      [
        ["p", 1, 2],
        ["q", 1, 2],
      ],
      [],
      [["r"], ["s"]],
    ];
    const [restored] = tablesIn(await reimport(table(rows)));
    expect(shape(restored!)).toEqual(filled([[["p"], ["q"]], rows[2]!]));
  });
});

describe("a table that does not line up is left as imported", () => {
  const html = '<table><tr><td colspan="2"><p>a</p></td></tr><tr><td>b</td><td>c</td></tr></table>';
  const imported = (rows: string[][]) =>
    JSON.stringify({
      type: "doc",
      content: [table(rows.map((row) => row.map((text): Spec => [text])))],
    });
  const restore = (content: string, source = html) =>
    restoreMergedCells(content, source, decodeEntities);
  const good = [
    ["a", ""],
    ["b", "c"],
  ];

  it("changes the one that does", () => {
    expect(restore(imported(good))).toContain('"colspan":2');
  });

  it.each([
    [
      "other text",
      [
        ["z", ""],
        ["b", "c"],
      ],
    ],
    [
      "text in the padding",
      [
        ["a", "kept"],
        ["b", "c"],
      ],
    ],
    ["a missing row", [["a", ""]]],
    ["a short row", [["a", ""], ["b"]]],
  ])("with %s", (_name, rows) => {
    expect(restore(imported(rows))).toBe(imported(rows));
  });

  it.each([
    ["a nested table", `<table><tr><td>${html}</td></tr></table>`],
    ["another table count", html + html],
    ["spans that leave a gap", html.replace('colspan="2"', 'colspan="3"')],
    ["a span past the last row", html.replace('colspan="2"', 'colspan="2" rowspan="9"')],
    ["a span past the limit", html.replace('colspan="2"', 'colspan="5000000"')],
  ])("with %s", (_name, source) => {
    expect(restore(imported(good), source)).toBe(imported(good));
  });
});

describe("a merged table holding a linked image", () => {
  it("is still matched past the address written under the image", () => {
    const html =
      '<table><tr><td colspan="2"><p><a href="https://e.com"><img src="/x.png" /></a></p></td></tr>' +
      "<tr><td>b</td><td>c</td></tr></table>";
    const mark = { type: "link", attrs: { href: "https://e.com" } };
    const linked = table([
      [[""], [""]],
      [["b"], ["c"]],
    ]);
    linked.content![0]!.content![0]!.content = [
      { type: "image", attrs: { src: "/x.png" } },
      { type: "paragraph", content: [{ type: "text", text: "https://e.com", marks: [mark] }] },
    ];
    const content = JSON.stringify({ type: "doc", content: [linked] });
    expect(restoreMergedCells(content, html, decodeEntities)).toContain('"colspan":2');
  });
});
