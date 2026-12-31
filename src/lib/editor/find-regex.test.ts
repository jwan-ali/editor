/**
 * The find bar's regex gate, against the engine that compiles the pattern: RE2JS, through
 * `@tiptap/extension-find-and-replace`, which swallows a compile failure into no results. The real
 * compiler is used.
 */
import { afterEach, describe, expect, it } from "vitest";
import { isSupportedFindRegex, setFindRegexValidator } from "./find-regex";
import { readSource } from "./testing/read-source";

afterEach(() => {
  setFindRegexValidator(null);
});

/** The extension's own compiler, through the seam. */
async function installExtensionCompiler(): Promise<void> {
  const { createSearchRegex } = await import("@tiptap/extension-find-and-replace");
  setFindRegexValidator(
    (term, caseSensitive) =>
      createSearchRegex(term, { useRegex: true, caseSensitive, wholeWord: false }) !== null,
  );
}

describe("the find regex gate asks the engine that compiles the pattern", () => {
  it("refuses a pattern the search engine cannot compile", async () => {
    await installExtensionCompiler();
    // RE2 has no lookbehind, so the gate must refuse what the platform's engine would accept.
    expect(isSupportedFindRegex("(?<=foo)bar", false)).toBe(false);
    expect(isSupportedFindRegex("(?<!foo)bar", false)).toBe(false);
  });

  it("accepts a pattern the search engine CAN compile, even when the platform cannot", async () => {
    await installExtensionCompiler();
    // And RE2 accepts inline flags that the platform's engine refuses.
    expect(isSupportedFindRegex("(?i)hello", false)).toBe(true);
    expect(isSupportedFindRegex("a{2,", false)).toBe(true);
  });

  it("refuses a pattern neither engine can compile", async () => {
    await installExtensionCompiler();
    expect(isSupportedFindRegex("(unclosed", false)).toBe(false);
    expect(isSupportedFindRegex("[a-", false)).toBe(false);
  });

  it("falls back to the platform engine when no compiler is installed", () => {
    // With no compiler installed the platform's engine decides, conservatively.
    expect(isSupportedFindRegex("(?<=foo)bar", false)).toBe(true);
    expect(isSupportedFindRegex("(unclosed", false)).toBe(false);
  });

  it("the seam is not on the eager tiptap graph", async () => {
    // The seam holds a FUNCTION, never the extension's module: a static
    // `@tiptap/*` value import here would put the whole tiptap graph in
    // the eager host barrel. `surface.dom.test.ts` fences the graph; this
    // asserts the seam's own shape.
    const source = await import("node:fs").then((fs) =>
      readSource(new URL("./find-regex.ts", import.meta.url)),
    );
    expect(source).not.toMatch(/from\s+['"]@tiptap\//);
    expect(source).not.toMatch(/import\(['"]@tiptap\//);
  });
});
