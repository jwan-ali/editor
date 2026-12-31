// The dead-export fence: every name a source file exports is named by some OTHER file, which `tsc`
// and `surface.dom.test.ts` do not check.
//
// Counted per file, because a total would pass an export on its own declaration plus one internal
// use.
//
// Test files are in the corpus but not in the declaration set: a helper exported for a test is
// alive, and a fence's own `expect` must not revive an export.
//
// The corpus is all of `src/`, the declaration set only the editor, so that an export read outside
// the editor is not reported dead.
import { readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { blankSourceComments } from "./testing/fence-blank";
import { readSource } from "./testing/read-source";

const MODULE_ROOT = resolve(import.meta.dirname);
/** `src/` — the corpus root. See the header for why it is not `MODULE_ROOT`. */
const SRC_ROOT = resolve(import.meta.dirname, "../..");
/** Corpus-relative path of the module, so the DECLARATION set can be picked out
 * of a walk that starts at `SRC_ROOT`. */
const MODULE_PREFIX = relative(SRC_ROOT, MODULE_ROOT) + "/";

/** Every `.ts` and `.svelte` file under `dir`, tests included, without `node_modules`. */
function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules") continue;
      walk(full, out);
      continue;
    }
    if (/\.(ts|svelte)$/.test(entry.name)) out.push(full);
  }
  return out;
}

/** One `export function|const|let|class|type|interface|enum NAME`. */
const DECLARATION =
  /^export\s+(?:async\s+)?(?:function\s*\*?|const|let|class|type|interface|enum)\s+([A-Za-z_$][\w$]*)/gm;

const IDENTIFIER = /[A-Za-z_$][\w$]*/g;

export type SourceFile = { rel: string; source: string };

/**
 * The names exported by `sources` that no other file of `corpus` names, with comments blanked so
 * that prose is not a reference.
 */
export function deadExports(
  corpus: readonly SourceFile[],
  sources: readonly SourceFile[],
): string[] {
  // Identifier counts per corpus file, so a lookup is "the OTHER files' counts".
  const perFile = new Map<string, Map<string, number>>();
  for (const { rel, source } of corpus) {
    let counts = perFile.get(rel);
    if (!counts) perFile.set(rel, (counts = new Map()));
    for (const match of source.matchAll(IDENTIFIER)) {
      counts.set(match[0], (counts.get(match[0]) ?? 0) + 1);
    }
  }
  const dead: string[] = [];
  for (const { rel, source } of sources) {
    for (const match of source.matchAll(DECLARATION)) {
      const name = match[1]!;
      let references = 0;
      for (const [other, counts] of perFile) {
        if (other === rel) continue;
        references += counts.get(name) ?? 0;
      }
      if (references === 0) dead.push(`${rel}: ${name}`);
    }
  }
  return dead;
}

/** The corpus and the declaration set, both read from disk. */
function readModule(): { corpus: SourceFile[]; sources: SourceFile[] } {
  const corpus = walk(SRC_ROOT).map((path) => ({
    rel: relative(SRC_ROOT, path),
    source: blankSourceComments(readSource(path)),
  }));
  return {
    corpus,
    sources: corpus.filter(({ rel }) => rel.startsWith(MODULE_PREFIX) && !/\.test\.ts$/.test(rel)),
  };
}

describe("dead exports", () => {
  it("the rule itself: a name used only at its declaration is dead", () => {
    // A synthetic corpus, so that the fence cannot rot into "always []": `live` is used elsewhere,
    // `gone` is not, `mentioned` only in a comment, and `home` only in its own file.
    const corpus: SourceFile[] = [
      {
        rel: "a.ts",
        source: blankSourceComments(
          [
            "export const live = 1;",
            "export function gone() {}",
            "export type mentioned = string;",
            "export type home = string;",
            'const local: home = "";',
            "// a comment that names gone and mentioned",
            "",
          ].join("\n"),
        ),
      },
      { rel: "b.ts", source: 'import { live } from "./a";\nlive;\n' },
    ];
    expect(deadExports(corpus, corpus)).toEqual(["a.ts: gone", "a.ts: mentioned", "a.ts: home"]);
  });

  it("every export in the module is referenced from another file", () => {
    const { corpus, sources } = readModule();
    expect(deadExports(corpus, sources)).toEqual([]);
  });
});
