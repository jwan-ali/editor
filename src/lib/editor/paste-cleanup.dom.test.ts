// What Word and Google Docs markup becomes on the real mounted editor.
import type { Editor as TiptapEditor, JSONContent } from "@tiptap/core";
import { mount, unmount } from "svelte";
import { afterEach, describe, expect, it, vi } from "vitest";
import Editor from "./Editor.svelte";
import { cleanPastedHtml, countRefusedImages, isOfficeHtml } from "./paste-cleanup";

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

async function paste(html: string): Promise<JSONContent[]> {
  const target = document.createElement("div");
  document.body.appendChild(target);
  let ready = false;
  const host = mount(Editor, { target, props: { onready: () => (ready = true) } });
  closers.push(async () => {
    await unmount(host);
    target.remove();
  });
  await vi.waitFor(() => expect(ready).toBe(true), { timeout: 20_000 });
  const editor = (target.querySelector(".tiptap") as HTMLElement & { editor: TiptapEditor }).editor;
  editor.view.pasteHTML(html);
  return editor.getJSON().content!;
}

/** `bulletList(a, b(orderedList(c)))`: the shape without the noise. */
function shape(node: JSONContent): string {
  if (node.type === "text") return node.text!;
  if (node.type === "paragraph") return (node.content ?? []).map(shape).join("");
  const checked = node.attrs?.checked === true ? "[x]" : "";
  return `${node.type}${checked}(${(node.content ?? []).map(shape).join(",")})`;
}
const shapes = (nodes: JSONContent[]) => nodes.map(shape).filter(Boolean);

const item = (level: number, marker: string, text: string) =>
  `<p class=MsoListParagraph style='mso-list:l0 level${level} lfo1'><![if !supportLists]>` +
  `<span style='mso-list:Ignore'>${marker}<span style='font:7.0pt "Times New Roman"'>&nbsp; </span></span>` +
  `<![endif]>${text}</p>`;

const marks = (nodes: JSONContent[]) =>
  JSON.stringify(nodes).match(/"type":"highlight","attrs":\{"color":"[^"]*"/g) ?? [];

describe("Word lists", () => {
  it("become real lists, nested by level, without the typed markers", async () => {
    const out = await paste(
      item(1, "·", "one") + item(2, "o", "inner") + item(1, "·", "two") + "<p>after</p>",
    );
    expect(shapes(out)).toEqual([
      "bulletList(listItem(one,bulletList(listItem(inner))),listItem(two))",
      "after",
    ]);
  });

  it("are numbered when the marker counts, from where Word started counting", async () => {
    const out = await paste(item(1, "3.", "c") + item(1, "4.", "d") + item(2, "a)", "e"));
    expect(shapes(out)).toEqual(["orderedList(listItem(c),listItem(d,orderedList(listItem(e))))"]);
    expect(out[0]!.attrs!.start).toBe(3);
  });

  it("stop at the text between them, and at a change of kind", async () => {
    const out = await paste(
      item(1, "·", "a") + "<p>between</p>" + item(1, "·", "b") + item(1, "1.", "c"),
    );
    expect(shapes(out)).toEqual([
      "bulletList(listItem(a))",
      "between",
      "bulletList(listItem(b))",
      "orderedList(listItem(c))",
    ]);
  });
});

// Docs writes a deeper list straight inside the outer one, with an item for no level between.
describe("Google Docs lists that skip levels", () => {
  const docs = (html: string) => paste(`<b id="docs-internal-guid-1">${html}</b>`);
  const li = (text: string) => `<li><p>${text}</p></li>`;
  const ol = (...inner: string[]) => `<ol>${inner.join("")}</ol>`;
  const ul = (...inner: string[]) => `<ul>${inner.join("")}</ul>`;

  it("adds no empty items below an item, and keeps the numbering", async () => {
    const out = await docs(ol(li("a"), ol(ol(ol(li("deep"))), li("b"), ol(li("c"))), li("d")));
    expect(shapes(out)).toEqual([
      "orderedList(listItem(a,orderedList(listItem(deep),listItem(b,orderedList(listItem(c))))),listItem(d))",
    ]);
  });

  it("adds none for a selection that starts deep", async () => {
    const out = await docs(ol(ol(ol(li("deep")), li("middle")), li("top"), ol(li("under"))));
    expect(shapes(out)).toEqual([
      "orderedList(listItem(deep),listItem(middle),listItem(top,orderedList(listItem(under))))",
    ]);
  });

  it("keeps bullets and numbers apart", async () => {
    const out = await docs(ul(ol(li("number")), li("bullet")));
    expect(shapes(out)).toEqual(["orderedList(listItem(number))", "bulletList(listItem(bullet))"]);
  });

  it("keeps a checklist and its ticks apart from bullets", async () => {
    const task = `<li role="checkbox" aria-checked="true"><p>task</p></li>`;
    const out = await docs(ul(ul(task), li("bullet")));
    expect(shapes(out)).toEqual(["taskList(taskItem[x](task))", "bulletList(listItem(bullet))"]);
  });

  it("leaves an empty item the author made", async () => {
    const out = await docs(ul(li("a"), li("<br>"), li("b")));
    expect(shapes(out)).toEqual(["bulletList(listItem(a),listItem(),listItem(b))"]);
  });
});

describe("highlights and checklists", () => {
  it("keeps Word's highlighter, and leaves shading alone", async () => {
    const out = await paste(
      "<p><span style='background:yellow;mso-highlight:yellow'>marked</span> " +
        "<span style='background:#d9d9d9'>shaded</span></p>",
    );
    expect(marks(out)).toEqual(['"type":"highlight","attrs":{"color":"yellow"']);
  });

  it("keeps a Google Docs highlight, not the white behind its other text", async () => {
    const out = await paste(
      '<b id="docs-internal-guid-1" style="font-weight:normal"><p>' +
        '<span style="color:#000000;background-color:transparent">plain </span>' +
        '<span style="background-color:#ffff00">marked</span></p></b>',
    );
    expect(marks(out)).toEqual(['"type":"highlight","attrs":{"color":"#ffff00"']);
    // Docs' default black would pin the text black in the dark theme.
    expect(JSON.stringify(out)).not.toMatch(/"textStyle","attrs":\{"color":"/);
  });

  it("keeps a Google Docs checklist, ticks included", async () => {
    const li = (checked: boolean, text: string) =>
      `<li role="checkbox" aria-checked="${checked}"><img src="data:image/png;base64,AA=="><p>${text}</p></li>`;
    const out = await paste(
      `<b id="docs-internal-guid-1"><ul>${li(true, "done")}${li(false, "open")}</ul></b>`,
    );
    expect(shapes(out)).toEqual(["taskList(taskItem[x](done),taskItem(open))"]);
  });
});

describe("what the helpers leave alone", () => {
  it("returns other pages' markup untouched", () => {
    const html = '<p style="background-color:#ff0000">a</p>';
    expect(cleanPastedHtml(html)).toBe(html);
  });

  it("counts only images the document cannot hold", () => {
    expect(
      countRefusedImages(
        '<img src="file:///c/a.png"><img src="data:image/png;base64,AA=="><img src="//cdn/a.png">' +
          '<img src="https://example.com/a.png"><img src="data:image/gif;base64,AA==" width="1">',
      ),
    ).toBe(3);
  });

  it("recognises Office, and nothing else", () => {
    expect(isOfficeHtml('<html xmlns:o="urn:schemas-microsoft-com:office:office">')).toBe(true);
    expect(isOfficeHtml("<meta name=ProgId content=Excel.Sheet>")).toBe(true);
    expect(isOfficeHtml('<img src="https://example.com/a.png">')).toBe(false);
  });
});
