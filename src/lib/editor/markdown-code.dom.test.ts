/**
 * Code in `getMarkdown()` output must stay code. The oracle is a real markdown
 * lexer reading the output back: any `html` token is content that escaped.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { Editor, type JSONContent } from "@tiptap/core";
import { MarkdownManager } from "@tiptap/markdown";
import { createClientExtensions, createContentExtensions } from "./extensions";
import { codeFence, prepareCodeForMarkdown } from "./markdown-code";

vi.mock("@ja/ui", () => ({ claimEscape: () => {} }));

// The first load of the extension graph is a transform-cache cost, not a test's.
beforeAll(async () => {
  await createClientExtensions();
}, 120_000);

const PAYLOAD = "<img src=x onerror=alert(1)>";

const code = (text: string): JSONContent => ({
  type: "paragraph",
  content: [{ type: "text", text, marks: [{ type: "code" }] }],
});
const block = (text: string): JSONContent => ({
  type: "codeBlock",
  content: [{ type: "text", text }],
});

async function markdownOf(node: JSONContent): Promise<string> {
  const editor = new Editor({
    extensions: await createClientExtensions(),
    content: { type: "doc", content: [node] },
  });
  try {
    return editor.getMarkdown();
  } finally {
    editor.destroy();
  }
}

async function reparse(markdown: string): Promise<JSONContent> {
  return new MarkdownManager({ extensions: await createContentExtensions() }).parse(markdown);
}

/** Every text node under `node`, with whether the `code` mark or block holds it. */
function texts(node: JSONContent, inBlock = false): { text: string; code: boolean }[] {
  if (node.type === "text") {
    const marked = node.marks?.some((mark) => mark.type === "code") ?? false;
    return [{ text: node.text ?? "", code: inBlock || marked }];
  }
  const within = inBlock || node.type === "codeBlock";
  return (node.content ?? []).flatMap((child) => texts(child, within));
}

describe("markdown code delimiters", () => {
  it("sizes a fence past the longest backtick run", () => {
    expect(codeFence("plain", 3)).toBe("```");
    expect(codeFence("a ``` b", 3)).toBe("````");
    expect(codeFence("`", 1)).toBe("``");
  });

  it("keeps a code block holding a fence inside its own fence", async () => {
    const source = "```\n\n" + PAYLOAD;
    const markdown = await markdownOf(block(source));
    expect(texts(await reparse(markdown))).toEqual([{ text: source, code: true }]);
  });

  it.each([
    "a` " + PAYLOAD + " `b",
    "`" + PAYLOAD,
    PAYLOAD + "`",
    "``a`` " + PAYLOAD,
    "```" + PAYLOAD,
  ])("keeps inline code holding backticks as one span: %s", async (source) => {
    const markdown = await markdownOf(code(source));
    expect(texts(await reparse(markdown))).toEqual([{ text: source, code: true }]);
  });

  it("does not let a blank line end an inline code span", async () => {
    const markdown = await markdownOf(code("a\n\n" + PAYLOAD));
    expect(texts(await reparse(markdown))).toEqual([{ text: "a  " + PAYLOAD, code: true }]);
  });

  it("escapes a pipe in code inside a table cell, and nowhere else", () => {
    const cell = (inner: JSONContent): JSONContent => ({
      type: "table",
      content: [{ type: "tableRow", content: [{ type: "tableCell", content: [inner] }] }],
    });
    for (const inner of [code("a | b"), block("a | b")]) {
      expect(texts(prepareCodeForMarkdown(cell(inner)))[0]!.text).toBe("a \\| b");
      expect(texts(prepareCodeForMarkdown(inner))[0]!.text).toBe("a | b");
    }
  });

  it("leaves ordinary code exactly as it was", async () => {
    const ordinary = code("a | b");
    expect(prepareCodeForMarkdown(ordinary)).toBe(ordinary);
    expect(await markdownOf(ordinary)).toBe("`a | b`");
    expect(await markdownOf(block("x = 1"))).toBe("```\nx = 1\n```");
  });
});
