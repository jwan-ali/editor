import { describe, expect, it, vi } from "vitest";

vi.mock("@ja/ui", () => ({ claimEscape: () => {} }));

import { looksLikeMarkdown, markdownFromClipboard } from "./markdown-paste";

describe("looksLikeMarkdown", () => {
  it.each([
    "# Title",
    "text\n### Sub",
    "```js\nx\n```",
    "- a\n- b",
    "1. a\n2) b",
    "see [the docs](https://example.com)",
    "**bold** words",
    "a (**note**) here",
    "| a | b |\n|---|:-:|",
    "a | b\n--- | ---",
    "> one\n> two",
  ])("yes: %j", (text) => expect(looksLikeMarkdown(text)).toBe(true));

  it.each([
    "",
    "plain words",
    "#hashtag",
    "- only one item",
    "> one quoted line",
    "``` one fence",
    "2 * 3 * 4",
    "__init__ and *args",
    "a**2 + b**2",
    "x ** 2 ** y",
    "src/**/a/**/*.ts",
    "a | b",
    "---",
    "array[i] (see above)",
  ])("no: %j", (text) => expect(looksLikeMarkdown(text)).toBe(false));

  it("stays fast on a large paste built to backtrack", () => {
    const started = performance.now();
    for (const piece of ["[", "**a", "| ", "- ", "#", "`"]) {
      looksLikeMarkdown(piece.repeat(100_000));
      looksLikeMarkdown(`a|\n${"|-".repeat(100_000)}x`);
    }
    expect(performance.now() - started).toBeLessThan(2000);
  });
});

describe("markdownFromClipboard", () => {
  const clipboard = (data: Record<string, string>, files: unknown[] = []) =>
    ({ files, getData: (type: string) => data[type] ?? "" }) as unknown as DataTransfer;

  it("reads plain text, with one kind of line ending", () => {
    expect(markdownFromClipboard(clipboard({ "text/plain": "# a\r\nb" }))).toBe("# a\nb");
  });

  it("leaves a paste with a formatted version or a file alone", () => {
    const text = { "text/plain": "# a" };
    expect(markdownFromClipboard(clipboard({ ...text, "text/html": "<h1>a</h1>" }))).toBeNull();
    expect(markdownFromClipboard(clipboard(text, [{}]))).toBeNull();
    expect(markdownFromClipboard(null)).toBeNull();
  });

  it("is not offered for a paste too large to convert quickly", () => {
    const text = (length: number) => clipboard({ "text/plain": `# ${"a".repeat(length - 2)}` });
    expect(markdownFromClipboard(text(100_000))).not.toBeNull();
    expect(markdownFromClipboard(text(100_001))).toBeNull();
  });

  it("takes VS Code's word for what the file was", () => {
    const from = (mode: string) =>
      markdownFromClipboard(
        clipboard({ "text/plain": "# a", "text/html": "<div>", "vscode-editor-data": mode }),
      );
    expect(from('{"mode":"markdown"}')).toBe("# a");
    expect(from('{"mode":"python"}')).toBeNull();
    expect(from("not json")).toBeNull();
  });
});
