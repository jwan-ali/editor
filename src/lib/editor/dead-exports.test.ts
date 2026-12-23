// The dead-export fence.
//
// `state/defer.ts` carried a `deferOnce` helper for months with ZERO call sites
// — not one, in the module or its tests — while `export-markdown.ts` hand-rolled
// the exact `setTimeout` it existed to wrap. Nothing in the suite could see it:
// `surface.dom.test.ts` pins the PUBLIC names (so an export going missing is red)
// but says nothing about an export nobody reaches for, and `tsc` is content with
// an unused `export`.
//
// So the property asserted here is REFERENCE, not presence: every name a source
// file exports is named by some file OTHER THAN THE ONE THAT DECLARES IT. A name
// that appears only inside its own file is dead.
//
// **"Outside its own file", not "somewhere in the corpus", and the difference is
// the whole check.** Counting every occurrence lets a name pass on the strength
// of its own declaration plus any one internal use: `Latch`, `CaretTick`,
// `FindScrollStorage`, `FindRegexValidator`, `MergeAttributes`,
// `DEFAULT_LINK_TARGET` and `SAFE_LINK_CLASS_RE` were each exported and read only
// inside the file that declared them, and a count-based rule reported the module
// clean. That is the shape this file's parent docs call "a fence that walks an
// ENUMERATED list has checked the list, not the space" — so the fence counts per
// FILE and asks the question the docstring states.
//
// Test files are part of the CORPUS but not of the DECLARATION set, and both
// halves matter: a helper exported for a fence to drive is genuinely alive, and
// a fence's own `expect` must not be able to resurrect the export it inspects.
//
// **The CORPUS is the whole `src/` tree, while the DECLARATION set is only this
// module.** Both halves of that split are load-bearing. An export from here can
// be read by app code that is not in the module at all —
// `routes/(protected)/kb/import/word/+page.server.ts` imports
// `DocxConversionResult` from `server/word/convert` — so a corpus limited to the
// module would report a live export dead and push a fix that breaks the route.
// Widening the corpus is the cheap half; widening the DECLARATION set would
// start policing the rest of the app from a file that lives in the editor.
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

/** Every `.ts`/`.svelte` file under `dir`, tests included.
 *
 * `node_modules` is skipped: the walk used to descend into the dev-server's
 * `.svelte2tsx-language-server-files` shims, whose declarations are not this
 * module's source and would each be reported as a dead export of it. */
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
 * Names exported by `sources` that NO file of `corpus` other than their own
 * declaring file names — the same first sentence the header opens with.
 *
 * Comments are blanked before counting, so prose that names a helper (this
 * module explains itself in prose constantly) is not a reference to it. That is
 * the same `blankSourceComments` the import and CSS fences use, for the same
 * reason.
 *
 * Counted PER FILE rather than as one total, because "referenced" has to mean
 * "if this declaration were un-exported, something outside its file would stop
 * compiling". A single total cannot express that: it is satisfied by the
 * declaration's own line plus any internal use, which is exactly how seven
 * exports sat here unreferenced (see the header).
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
    // A synthetic corpus, so the fence cannot rot into "returns [] always" —
    // an assertion that the module happens to be clean proves nothing about
    // the walker. `live` is referenced from the second file, `gone` is not,
    // and `mentioned` appears only inside a comment (which is blanked).
    //
    // `home` is the case the per-file rule exists for and the count-based one
    // could not see: declared AND used, but only inside its own file. It must
    // be reported, because nothing outside that file names it — the export is
    // the only thing making it look reachable.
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
