// `contentToHtml`: what a page gets when it shows a stored document without the editor.
import { describe, expect, it } from "vitest";
import { contentToHtml } from "./content";

const docOf = (...content: object[]) => JSON.stringify({ type: "doc", content });
const text = (value: string, marks?: object[]) => ({ type: "text", text: value, marks });
const paragraph = (...content: object[]) => ({ type: "paragraph", content });

/** The HTML parsed, so a test reads elements and not the serialiser's spelling. */
async function render(json: string) {
  const body = document.createElement("div");
  body.innerHTML = await contentToHtml(json);
  return body;
}

describe("contentToHtml", () => {
  it("renders the editor's formatting", async () => {
    const body = await render(
      docOf(
        { type: "heading", attrs: { level: 2 }, content: [text("Title")] },
        paragraph(text("bold", [{ type: "bold" }])),
        {
          type: "taskList",
          content: [{ type: "taskItem", attrs: { checked: true }, content: [paragraph()] }],
        },
      ),
    );
    expect(body.querySelector("h2")!.textContent).toBe("Title");
    expect(body.querySelector("strong")!.textContent).toBe("bold");
    expect(body.querySelector('li[data-checked="true"]')).not.toBeNull();
  });

  it("drops unsafe URLs and styles, and keeps typed markup as text", async () => {
    const body = await render(
      docOf(
        paragraph(
          text("link", [{ type: "link", attrs: { href: "javascript:alert(1)" } }]),
          text("red", [{ type: "textStyle", attrs: { color: "red;background:url(//x.test)" } }]),
          text("<script>x</script>"),
        ),
        { type: "image", attrs: { src: "data:text/html,<script>" } },
      ),
    );
    expect(body.innerHTML).not.toContain("javascript:");
    expect(body.innerHTML).not.toContain("x.test");
    expect(body.innerHTML).not.toContain("data:");
    expect(body.querySelector("script")).toBeNull();
    expect(body.textContent).toContain("<script>x</script>");
  });

  it("writes a refused link without an href", async () => {
    const linked = (href: string) => text("x", [{ type: "link", attrs: { href } }]);
    const body = await render(
      docOf(paragraph(linked("javascript:alert(1)"), linked("file:///tmp/a"), linked("/ok"))),
    );
    const hrefs = [...body.querySelectorAll("a")].map((a) => a.getAttribute("href"));
    // The two refused links are alike once rendered, so they may share one `<a>`.
    expect(hrefs.at(-1)).toBe("/ok");
    expect(hrefs.slice(0, -1).every((href) => href === null)).toBe(true);
    expect(hrefs.length).toBeGreaterThan(1);
  });

  it("gives an empty string for a blank document", async () => {
    await expect(contentToHtml("")).resolves.toBe("");
    await expect(contentToHtml(null)).resolves.toBe("");
  });

  it.each([
    ["not JSON", "<p>x</p>"],
    ["an unknown node", docOf({ type: "video" })],
  ])("rejects %s with the editor's message", async (_name, json) => {
    await expect(contentToHtml(json)).rejects.toThrow("empty, read-only document");
  });
});
