/**
 */
import { describe, expect, it } from "vitest";
import { readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  blankComments,
  blankLineComments,
  blankSourceComments,
  blockCommentCountsBalance,
  moduleSources,
  MODULE_WALKER_USERS,
} from "./testing/fence-blank";
import { readSource } from "./testing/read-source";

// A comment blanker that eats code does not announce itself, so the reader is tested on the inputs
// that could mislead it.
describe("blankComments", () => {
  it("blanks a JSDoc block without shifting line numbers", () => {
    // Newlines are preserved, not only length, or every `file:line` report below a block comment
    // would be wrong.
    const source = ["/**", " * one", " */", "const x = 1;"].join("\n");
    const out = blankComments(source);
    expect(out.split("\n")).toHaveLength(4);
    expect(out.split("\n")[3]).toBe("const x = 1;");
    expect(out).not.toContain("one");
  });

  it("keeps a line number pointing at the line it named", () => {
    // The property above, asserted the way a fence consumes it: find a banned
    // construct's line in the source and check the same 1-based index in the
    // blanked copy still holds it.
    const lines = [
      "/**",
      " * a doc comment",
      " */",
      "const banned = 1;",
      "// a line comment",
      "const alsoBanned = 2;",
    ];
    const source = lines.join("\n");
    const out = blankSourceComments(source);
    expect(out.split("\n")[3]).toBe("const banned = 1;");
    expect(out.split("\n")[5]).toBe("const alsoBanned = 2;");
    // The reported line numbers are the source's own, which is the contract.
    expect(source.split("\n").findIndex((l) => l.includes("alsoBanned")) + 1).toBe(6);
  });

  it("does NOT let a string literal containing an opener swallow the file", () => {
    // `'image/*'` in a string must not open a comment: a quote before the opener on the line
    // rejects it.
    const source = [
      "const accept = 'image/*';",
      "/**",
      " * a real comment",
      " */",
      "const requestController = new AbortController();",
      "const other = 'text/*';",
    ].join("\n");
    const out = blankComments(source);
    // Both string literals AND the real code survive; only the comment goes.
    expect(out).toContain("'image/*'");
    expect(out).toContain("new AbortController()");
    expect(out).toContain("'text/*'");
    expect(out).not.toContain("a real comment");
    // And the line count is untouched, so the swallow would be visible here too.
    expect(out.split("\n")).toHaveLength(6);
  });

  it("blanks a regex literal carrying an opener", () => {
    // A regex literal can carry an opener too, so the rule is structural, not a list of known
    // literals.
    const source = ["const re = /\\/\\*/g;", "const keep = 2;"].join("\n");
    const out = blankComments(source);
    expect(out).toContain("const keep = 2;");
    expect(out.split("\n")).toHaveLength(2);
  });

  it("preserves length and every newline", () => {
    const source = ["/* a */", "// b", "\tconst c = 3;", ""].join("\n");
    const out = blankSourceComments(source);
    expect(out).toHaveLength(source.length);
    expect(out.split("\n")).toHaveLength(source.split("\n").length);
    expect(out.split("\n")[2]).toBe("\tconst c = 3;");
  });
});

describe("blankLineComments", () => {
  it("blanks a line comment but not a // inside a string", () => {
    const source = ["// a note", "const url = 'https://example.test';", "const b = 1;"].join("\n");
    const out = blankLineComments(source);
    expect(out).not.toContain("a note");
    expect(out).toContain("https://example.test");
    expect(out).toContain("const b = 1;");
  });
});

describe("blockCommentCountsBalance", () => {
  it("agrees on a real file", () => {
    expect(blockCommentCountsBalance("/* a */\n// b\nconst c = 3;")).toBe(true);
  });

  it("reports the upload.ts shape: more openers than closers", () => {
    // A report, not a guard: `'image/*'` legitimately unbalances the count.
    expect(blockCommentCountsBalance("const a = 'image/*';\n/* b */")).toBe(false);
  });
});

// One module walker for all the fences, so that "which files does this fence read" has one answer.
describe("the module walker", () => {
  const ROOT = resolve(process.cwd(), "src/lib/editor");

  it("finds sources in the client tree and derives a module-relative path", () => {
    const files = moduleSources(".ts");
    const rels = files.map((f) => f.rel);
    // Three files at three different depths, because a walker that only
    // handles a flat directory reads the root and misses the rest — and
    // `state/` is where most of the runes modules live.
    expect(rels).toContain("roving.ts");
    expect(rels).toContain("state/defer.ts");
    expect(rels).toContain("state/tooltip.svelte.ts");
    // `base` is the filename and `path` is absolute — the three names a caller
    // might reach for, all present, so nobody slices a path by hand again.
    const one = files.find((f) => f.rel === "roving.ts")!;
    expect(one.base).toBe("roving.ts");
    expect(one.path.startsWith(ROOT)).toBe(true);
    expect(one.source).toContain("wrapIndex");
  });

  it("excludes `server/` by default and includes it on request", () => {
    // Server files are excluded unless a caller opts in.
    expect(moduleSources(".ts").some((f) => f.rel.startsWith("server/"))).toBe(false);
    const withServer = moduleSources(".ts", { includeServer: true });
    expect(withServer.some((f) => f.rel.startsWith("server/"))).toBe(true);
    // Opting IN must not narrow anything else — the server tree is additive.
    expect(withServer.length).toBeGreaterThan(moduleSources(".ts").length);
  });

  it("excludes the test files, which are module source but not a rule subject", () => {
    // A fence that scanned test files would have to police its own fixtures.
    expect(moduleSources(".ts").some((f) => f.rel.includes(".test."))).toBe(false);
  });

  it("accepts one extension or several, with or without the dot", () => {
    // A caller who wrote `'ts'` would get an empty list, and pass by reading nothing.
    expect(moduleSources("ts")).toHaveLength(moduleSources(".ts").length);
    const both = moduleSources([".css", ".svelte"]);
    expect(both.some((f) => f.rel.endsWith(".css"))).toBe(true);
    expect(both.some((f) => f.rel.endsWith(".svelte"))).toBe(true);
    expect(both.some((f) => f.rel.endsWith(".ts"))).toBe(false);
  });

  it("names every fence that uses it, and nothing that does not", () => {
    // The registry of walkers is checked both ways against the tree, because a list cannot show
    // what it omits. This file is excluded: it is the walker's own test.
    const SELF = "fence-blank.dom.test.ts";
    const allTestFiles = (dir: string, out: string[] = []): string[] => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) allTestFiles(full, out);
        else if (entry.name.endsWith(".test.ts")) out.push(full.slice(ROOT.length + 1));
      }
      return out;
    };
    const actual = allTestFiles(ROOT)
      .filter((rel) => rel !== SELF)
      .filter((rel) => readSource(join(ROOT, rel)).includes("moduleSources"))
      .sort();
    expect(actual).toEqual(Object.keys(MODULE_WALKER_USERS).sort());
    expect(actual).not.toContain(SELF);
    // And each entry's declared policy is the one the call site passes, so a
    // reader can trust the table without opening six files.
    for (const [rel, policy] of Object.entries(MODULE_WALKER_USERS)) {
      const src = readSource(join(ROOT, rel));
      const expected = policy.includeServer ? "includeServer: true" : "includeServer: false";
      expect(src, rel).toContain(expected);
    }
  });
});
