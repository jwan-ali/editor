/**
 * The find bar's regex gate, against the engine that will actually COMPILE the
 * pattern.
 *
 * The seam exists because the engine is not the platform's: regex-mode terms
 * are compiled with RE2JS (`@tiptap/extension-find-and-replace`), and the
 * extension SWALLOWS a compile failure into an empty result set. So a gate
 * that asked the platform engine answered a different question from the one
 * the search asks — in both directions.
 *
 * The fences here use the REAL compiler, so they are a claim about the shipped
 * behaviour rather than about a stub.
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
    // RE2 has no lookbehind. The platform's engine has it, and the gate
    // used to be the platform's — so this pattern was ACCEPTED, committed,
    // and then silently found nothing: the bar said "No results" for a
    // pattern that was never searched.
    expect(isSupportedFindRegex("(?<=foo)bar", false)).toBe(false);
    expect(isSupportedFindRegex("(?<!foo)bar", false)).toBe(false);
  });

  it("accepts a pattern the search engine CAN compile, even when the platform cannot", async () => {
    await installExtensionCompiler();
    // RE2 accepts RE2's inline flag syntax; the platform's engine does
    // not. The gate used to be the platform's, so it refused a pattern
    // the search would have run.
    expect(isSupportedFindRegex("(?i)hello", false)).toBe(true);
    expect(isSupportedFindRegex("a{2,", false)).toBe(true);
  });

  it("refuses a pattern neither engine can compile", async () => {
    await installExtensionCompiler();
    expect(isSupportedFindRegex("(unclosed", false)).toBe(false);
    expect(isSupportedFindRegex("[a-", false)).toBe(false);
  });

  it("falls back to the platform engine when no compiler is installed", () => {
    // The state layer's standalone-test configuration. The fallback is
    // CONSERVATIVE: a pattern the platform rejects is refused rather than
    // passed through to an engine that might accept it.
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
