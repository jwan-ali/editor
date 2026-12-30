/**
 */
import { describe, expect, it } from "vitest";
import { existsSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  blankSourceComments,
  moduleSources as walkModule,
  relativeSpecifiers,
} from "./testing/fence-blank";
import * as publicSurface from "./index";
import * as pure from "./pure";
import { readSource } from "./testing/read-source";

/**
 * The module's PUBLISHED CONTRACT, pinned: the exact key set of all three
 * entry points, not just that they resolve.
 *
 * Both directions matter. A rename or a removal breaks every app while no
 * in-repo import fails. And a surface that quietly WIDENED is
 * indistinguishable from an intentional addition, so `docs/editor.md`'s
 * "Public surface" list can silently stop matching.
 *
 * Regenerating after an intentional change means updating that list in the same
 * change. See docs/details/editor-public-surface.md.
 */

/** The documented public surface, from docs/editor.md § "Public surface". */
const PUBLIC_SURFACE = [
  "default",
  "Editor",
  "onEditorError",
  "editorMenus",
  // Links, with the render/open gate that refuses `file:`, for a host's own anchors.
  "normalizeUrl",
  "openInNewTab",
  "isSafeHref",
  "isRenderableHref",
  "applyLink",
  "SAFE_PROTOCOLS",
  "FILE_PROTOCOL",
  // Copy and download.
  "copyText",
  "safeFilenameBase",
  "MAX_FILENAME_BYTES",
  "downloadMarkdownFile",
  "markdownFilename",
  // Images.
  "pickImageFile",
  "uploadImageFile",
  "MAX_IMAGE_BYTES",
];

describe("the module's source", () => {
  it("keeps the mutable registry off the barrel", () => {
    // `contextMenuRegistry` is the one mutable map in the module, and its own
    // policy comment says only its ENTRIES are sealed. It stays exported for this
    // repo's tests, which need somewhere to observe registration order and the
    // freeze — so the check that matters is that no host can reach it, which
    // means it must not be re-exported. A host that did reach
    // it could assign over a sealed map and change every later instance.
    expect(readSource(join(__dirname, "index.ts"))).not.toContain("contextMenuRegistry");
  });

  /**
   * No bare `instanceof` against a DOM constructor outside `menu-dom.ts`.
   *
   * `instanceof` compares against ONE realm's constructor, so for a node in an
   * `<iframe>` (or a second `window` in a test) it is false for a perfectly
   * ordinary element. The module supports that topology — `table-handles.ts`
   * calls a cross-realm table cell a supported case — and the failure is
   * SILENT rather than a throw, which is what makes it worth a fence.
   *
   * THE MUTATION: reintroducing `event.target instanceof Node` in
   * `code-block-view.svelte.ts` fails this. Comments are stripped, so the two
   * sites that NAME `instanceof` in prose do not trip it.
   * See docs/details/editor-focus.md.
   */
  it("routes DOM identity checks through the realm-safe accessors", () => {
    // `menu-dom.ts` is the DEFINITION of the accessors, so it necessarily
    // contains the pattern it teaches against — and its docstring quotes it
    // as the anti-pattern.
    const offenders = walkModule([".ts", ".svelte"])
      .filter((entry) => !entry.rel.endsWith("menu-dom.ts"))
      .flatMap((entry) =>
        blankSourceComments(entry.source)
          .split("\n")
          .map((line, i) => ({ rel: entry.rel, line: i + 1, text: line }))
          .filter((row) =>
            /instanceof\s+(Node|Element|HTMLElement|HTMLInputElement)\b/.test(row.text),
          )
          .map((row) => `${row.rel}:${row.line}`),
      );
    expect(offenders).toEqual([]);
  });

  /**
   * A doc path in a comment is a CLAIM that the file exists.
   *
   * `extensions.ts`'s DEV-only `droppedTextAlignWarning` pointed a host
   * developer at a doc that has never existed, and it was invisible to every
   * other fence: it is prose about a path, not a use of one.
   *
   * **The fence reads comments too, and that is the point** — a reader that
   * skipped comments would let the fix re-introduce the defect through the
   * paragraph explaining it. See docs/details/editor-testing.md.
   */
  it("every docs/ path a source comment names exists on disk", () => {
    // `src/lib/editor` → the repo's `docs/` directory, which is the only
    // place a module comment points at. Derived from this file's own
    // location rather than `process.cwd()`, which depends on where the
    // runner was invoked.
    const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
    const offenders = walkModule([".ts", ".svelte"])
      .flatMap((entry) =>
        [...entry.source.matchAll(/docs\/[A-Za-z0-9/._-]+\.md/g)].map((m) => ({
          rel: entry.rel,
          index: m.index,
          path: m[0],
        })),
      )
      .filter((row) => !existsSync(join(repoRoot, row.path)))
      .map((row) => `${row.rel} → ${row.path}`);
    expect(offenders).toEqual([]);
  });

  /**
   * The other half of the docs-path rule, in the one place it is most
   * expensive: **fences**.
   *
   * `mount-editor.dom.test.ts` carried four `:NNN` coordinates in the comment
   * above its readonly-Escape case, every one already wrong.
   *
   * **The reader must NOT blank comments** — the coordinate IS in a comment,
   * so blanking them first makes the reader unable to see its own subject.
   * §17's rule is "blank comments before matching a REGULE"; here the thing
   * under test is prose itself, so prose is the input.
   *
   * Only the `:NNN` shorthand that names a LINE rather than a symbol is
   * forbidden. See docs/details/editor-testing.md.
   *
   * **The scope covers the TEST files as well as the module's own sources**,
   * because the defect it exists for was in a test file and the walker skips
   * those by design. The one exclusion is THIS file, derived from its own
   * path rather than named — a fence's reader test has to spell the shape it
   * exists for, so the file the reader lives in cannot be policed by it.
   */
  it("no source or test COMMENT points at a bare line number", () => {
    // A KNOWN AMBIGUITY, recorded rather than papered over: a JSON PROPERTY
    // has exactly the same shape as a bare path-and-line pointer, and no
    // character-level rule separates them — so the resolution is at the
    // WRITER's end. See docs/details/editor-audit-lessons.md.
    //
    // The TEST files are walked too, and that is the point of the title's
    // second half: the defect this fence exists for was in one
    // (`mount-editor.dom.test.ts` carried four `:NNN` coordinates, every one
    // already wrong), so a fence that stopped at the module's own sources
    // could not see the thing it was written for. The walker skips `*.test.ts`
    // by DESIGN — a fence asserts a property of the MODULE's source — so the
    // test tree is walked here, explicitly, and the exclusion is this ONE
    // file (see {@link testFileSources}).
    const offenders = [
      ...walkModule([".ts", ".svelte"]).flatMap((entry) =>
        bareLinePointers(entry.rel, entry.source),
      ),
      ...testFileSources().flatMap((entry) => bareLinePointers(entry.rel, entry.source)),
    ];
    expect(offenders).toEqual([]);
    // Non-vacuity: the reader still catches the shape it exists for. Written
    // inline rather than by mutating a real comment, because a source edit that
    // adds a violation is not something a reviewer can read as a test.
    expect(
      ["// see `shell.svelte`:806", "// (see 806)", "// at `Toolbar.svelte`:120"].filter((l) =>
        /['"`(]\s*:\d{2,4}\b/.test(l),
      ),
      "the reader stopped seeing a bare line-number pointer",
    ).toHaveLength(2);
    // The reader sees it in a TEST file too — the half the fence did not cover
    // before, and the half its title claims. The shape is a QUOTED number
    // with no file in front of it (`(see 806)` is not one: the reader keys on
    // the quoted `:NNN`, which is why the counter-example above is not
    // counted).
    expect(
      bareLinePointers("some.test.ts", "// see `:806`"),
      "the reader reads test files",
    ).toHaveLength(1);
    // And the walk really reaches the test tree: the exclusion is this ONE
    // file, not the tree.
    const walked = testFileSources().map((entry) => entry.rel);
    expect(walked.length, "the test tree is walked").toBeGreaterThan(1);
    expect(walked, "and other test files are in it").toContain("editor-menus.test.ts");
    expect(walked, "while this file — whose reader test names the shapes — is not").not.toContain(
      relative(MODULE_ROOT, THIS_FILE),
    );
  });
});

describe("editor public surface", () => {
  it("exports exactly the documented set — no additions, no removals", () => {
    expect(Object.keys(publicSurface).sort()).toEqual([...PUBLIC_SURFACE].sort());
  });

  it("keeps every export callable or defined (a rename cannot leave a hole)", () => {
    // The key-set assertion above is the real fence; this one exists to give
    // a named failure per export if a value is ever `undefined` (which
    // `toEqual` on a key list cannot see). Narrowed through a record because
    // the namespace has no index signature.
    const surface = publicSurface as unknown as Record<string, unknown>;
    for (const name of PUBLIC_SURFACE) {
      expect(surface[name], name).toBeDefined();
    }
  });

  it("does not leak the server tree into the client barrel", () => {
    // `$lib/editor/server/*` has no barrel by intent — server code must
    // never reach a client chunk. Any name that smells like the docx/markdown
    // converters appearing here would be that leak.
    for (const name of Object.keys(publicSurface)) {
      expect(name, name).not.toMatch(/docx|toJson|pageContentTo|wordConvert/i);
    }
  });

  it("keeps the tiptap-backed link mark off the barrel", () => {
    // Every app imports the barrel, and a value export that reaches `@tiptap/*` puts the
    // package in the eager chunk for all of them.
    expect(publicSurface).not.toHaveProperty("SafeLink");
  });
});

describe("pure entry point", () => {
  /**
   * Helpers on `pure` that are deliberately NOT on the client barrel, with the
   * reason each is server-only. `pure` is described in docs/editor.md as the
   * path for "an SSR `load`, download buttons, a copy button, a
   * `Content-Disposition` header" — so a `Content-Disposition` builder is a
   * legitimate member of `pure` that has no business in a client chunk.
   */
  const PURE_SERVER_ONLY = new Set(["docxContentDisposition"]);
  /** Timings the main entry dropped; an app's own copy button still reads one here. */
  const PURE_TIMINGS = new Set(["COPY_FLASH_MS", "REVOKE_OBJECT_URL_MS"]);

  it("reaches every editor-facing helper from the barrel too", () => {
    // A consumer who lands on the wrong entry point should still succeed:
    // everything on `pure` is either on the barrel, or one of the
    // server-only helpers above. (This is NOT a strict subset relationship —
    // asserting one is wrong.)
    for (const name of Object.keys(pure)) {
      if (PURE_SERVER_ONLY.has(name) || PURE_TIMINGS.has(name)) continue;
      expect(publicSurface, name).toHaveProperty(name);
    }
  });

  it("does not put the server-only header builder on the client barrel", () => {
    // The inverse direction IS a real invariant: nothing server-shaped
    // belongs in a client chunk.
    for (const name of PURE_SERVER_ONLY) {
      expect(publicSurface, name).not.toHaveProperty(name);
    }
  });
});

/**
 * The eager-graph fence: no static VALUE import of `@tiptap/*` anywhere in the
 * module's client tree.
 *
 * The module defers the whole tiptap graph behind dynamic `import()`s
 * (`mount-editor.ts`'s loader, `extensions.ts`'s factories) so the editor's
 * chrome can paint before ~300 kB of JS arrives. That deferral is only as good
 * as the absence of a static value import anywhere the EAGER host barrel reaches.
 *
 * `import type` is free (erased at build) and is the overwhelming majority of
 * the module's `@tiptap/*` imports, so the assertion is specifically about
 * *value* imports. Textual, by design: the failure it guards is a bundler-graph
 * property, and a graph-level test would need the built output.
 *
 * The FOUR files that MUST keep a static value import are named below, with
 * the documented reason each is allowed it:
 *
 *   - `safe-link.ts` — a tiptap Mark, reached only through
 *     `extensions.ts`'s dynamic import.
 *   - `slash-command.svelte.ts` — a tiptap Extension BY DEFINITION, reached
 *     only through `extensions.ts`'s dynamic import.
 *   - `code-block-highlight.ts` — a configured Extension value, reached only
 *     through `extensions.ts`'s dynamic import.
 *   - `code-block-decorations.ts` — the ProseMirror plugin that extension
 *     installs, reached only through `code-block-highlight.ts`.
 *
 * **Which is why the fence below is GRAPH-level and not file-scoped.** The
 * file-scoped half still runs (it is the cheap, direct statement of the rule),
 * but the half that catches the regression is the second one: it walks the
 * static import graph FROM the barrel and asks whether any reachable file
 * binds a `@tiptap/*` VALUE. An allow-list of filenames cannot answer that
 * question — see docs/details/editor-audit-lessons.md.
 */
describe("eager tiptap graph", () => {
  // MODULE-RELATIVE, not a bare basename. A basename allow-list exempts any
  // file with that name anywhere under the tree, so a new
  // `state/code-block-highlight.ts` would inherit the exemption the root file
  // earns by being the documented rewire.
  const ALLOWED_STATIC_VALUE_IMPORTS = new Set([
    "safe-link.ts",
    "slash-command.svelte.ts",
    "code-block-highlight.ts",
    "code-block-decorations.ts",
  ]);

  it("has no static value import of @tiptap/* outside the four documented files", () => {
    // `import type … from 'x'` and `import { type A } from 'x'` are erased;
    // a bare `import { A } from 'x'` is not. Matching the clause (rather
    // than the whole statement) is what tells them apart.
    const offenders: string[] = [];
    for (const file of moduleFiles()) {
      const rel = relative(__dirname, file);
      if (ALLOWED_STATIC_VALUE_IMPORTS.has(rel)) continue;
      for (const clause of valueImportClauses(file)) {
        offenders.push(`${rel}: ${clause}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("the EAGER BARREL reaches no @tiptap/* value, transitively", () => {
    // The half the file-scoped check above cannot be. An allow-list of
    // filenames says "this file may import a tiptap value"; it cannot say
    // "no file the barrel can REACH may import one" — and that is the
    // question the bundle actually asks.
    //
    // **NO allow-list here, and that is the difference between the two
    // fences.** The allow-list above is about the CLIENT TREE: a file behind a
    // dynamic import may import a tiptap value. The eager BARREL is what every host page
    // loads, and for it the rule is absolute: not one file in its static
    // closure may bind a `@tiptap/*` value. So the four files the allow-list
    // above names must all be UNREACHABLE from the barrel, and the
    // non-vacuity case below asserts exactly that.
    //
    // The walk is over the STATIC import graph, and a dynamic `import()` is
    // an edge that does NOT count — the whole deferral rests on those being
    // dynamic, and `extensions.ts` reads `@tiptap/core` through `loadCore()`,
    // which is `import('@tiptap/core')`.
    const offenders: string[] = [];
    for (const rel of staticallyReachableFrom("index.ts")) {
      for (const clause of valueImportClauses(join(__dirname, rel))) {
        offenders.push(`${rel}: ${clause}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("the eager-barrel walk is not vacuous, and it finds the graph it claims to", () => {
    // Two non-vacuity obligations, and the second one is the load-bearing
    // half: a walk that returns nothing would pass the fence above for the
    // wrong reason.
    //
    // The first: the barrel's own static graph is not empty, and it INCLUDES
    // `extensions.ts` — so the walk is reaching the module it needs to.
    const reachable = staticallyReachableFrom("index.ts");
    expect(reachable.size).toBeGreaterThan(10);
    expect(reachable.has("mount-editor.ts")).toBe(true);
    // Reached only through a `./menu-dom.js` specifier, so the walk maps those.
    expect(reachable.has("menu-dom.ts")).toBe(true);
    // The second: the walk really does follow a STATIC edge and not a
    // dynamic one. `mount-editor.ts` reaches `extensions.ts` only through
    // `import('./extensions')`, so it must NOT be in the barrel's static graph.
    // If it were, the walk is treating dynamic imports as static and the fence
    // above is checking a graph the bundler never builds.
    expect(reachable.has("extensions.ts")).toBe(false);
  });

  it("no file the eager barrel can reach is on the tiptap-value allow-list", () => {
    // The claim the fence above rests on, stated as its own case so a reader
    // does not have to derive it.
    //
    // The allow-list above says "these four may import a tiptap value" —
    // true, because they sit behind a dynamic import. The fence above says "nothing the eager
    // barrel can reach may import one" — and the two are only compatible if
    // the four are UNREACHABLE from the barrel. If one of them ever became
    // reachable, the absolute rule would be failing and the allow-list would
    // be quietly excusing it.
    //
    // This is the module's own lesson in a new place: a rule stated once and
    // IMPLEMENTED twice drifts — here the two are checked against each other
    // rather than each being trusted.
    const reachable = staticallyReachableFrom("index.ts");
    const overlap = [...ALLOWED_STATIC_VALUE_IMPORTS].filter((rel) => reachable.has(rel));
    expect(overlap).toEqual([]);
  });

  it("sees every import form the rule is about, including a bare side-effect one", () => {
    // The fence's own coverage. It could not fail on a side-effect import at
    // all: the clause pattern needs a `from`, so `import '@tiptap/pm/view';`
    // was not enumerated — the most value-heavy form, and the one someone is
    // most likely to add because it reads as inert. Asserted against
    // synthetic sources so the answer does not depend on the module happening
    // to contain one.
    expect(
      tiptapValueClauses(
        [
          `import '@tiptap/pm/view';`,
          `import type { Editor } from '@tiptap/core';`,
          `import { type A, B } from '@tiptap/pm/model';`,
          `export * from '@tiptap/pm/state';`,
          `export { default } from '@tiptap/pm/table';`,
          `import { Node } from '@tiptap/pm/model';`,
          `import { waitFor } from './roving';`,
          `const p = import('@tiptap/pm/view');`,
        ].join("\n"),
      ),
    ).toEqual([
      "side-effect import of '@tiptap/pm/view'",
      "{ type A, B } from '@tiptap/pm/model'",
      // `export *` and `export { default }` re-export the binding, so they are
      // values too — reported by the `from` clause rather than the side-effect
      // branch, which is why they read differently.
      "*",
      "{ default } from '@tiptap/pm/table'",
      "{ Node } from '@tiptap/pm/model'",
    ]);
  });
});

/**
 * Every `.ts` / `.svelte` file in the CLIENT tree — the shared walker
 * (`fence-blank.ts`), which settles the `server/` policy for the whole module.
 * This fence excludes the server tree: the rule is about the client bundle's
 * static import graph, and the Word converter is Node and imports `@tiptap/*`
 * values on purpose.
 */
function moduleFiles(): string[] {
  return walkModule([".ts", ".svelte"], { includeServer: false }).map((f) => f.path);
}

/**
 * The module's own directory, and this file's own path.
 *
 * Derived from where THIS file lives rather than from the runner's working
 * directory: a fence that reads the tree has to read the tree the module is in
 * whatever directory the runner was started from.
 */
const MODULE_ROOT = resolve(import.meta.dirname);
const THIS_FILE = fileURLToPath(import.meta.url);

/**
 * The bare `:NNN` pointers in a source, one per line.
 *
 * **The reader does NOT blank comments** — the coordinate IS in a comment, so
 * blanking them first makes the reader unable to see its own subject. §17's
 * rule is "blank comments before matching a REGULE"; here the thing under test
 * is prose itself, so prose is the input.
 *
 * Only the BARE shorthand is reported: a `file.ext:NNN` in the same line is the
 * legitimate form, because it names a file as well as a line and a reader can
 * follow it.
 */
function bareLinePointers(rel: string, source: string): string[] {
  return source
    .split("\n")
    .map((line, i) => ({ rel, line: i + 1, text: line }))
    .filter((row) => /['"`(]\s*:\d{2,4}\b/.test(row.text))
    .filter((row) => !/\.[A-Za-z0-9]+\s*:\d+/.test(row.text))
    .map((row) => `${row.rel}:${row.line} → ${row.text.trim()}`);
}

/**
 * The module's TEST files — which the walker excludes by design, because a
 * fence asserts a property of the MODULE's source rather than of its tests.
 *
 * A TEST file is module source in the sense that matters for the `:NNN` rule:
 * it is the most likely place for a coordinate to be written down, and the
 * defect that rule exists for was in one. So the test tree is walked here,
 * explicitly, and the ONE exclusion is this file.
 *
 * **The exclusion is DERIVED, not named.** A fence's reader test has to spell
 * the shape it exists for — the `:NNN` mutation above is written inline, as a
 * string literal — so the file the reader lives in cannot be policed by it.
 * Comparing paths rather than a hard-coded name means the exclusion follows
 * the file if it is ever renamed or moved, and it cannot be widened by editing
 * a list: every OTHER test file is walked.
 */
function testFileSources(): { rel: string; source: string }[] {
  const out: { rel: string; source: string }[] = [];
  for (const entry of readdirSync(MODULE_ROOT, { recursive: true })) {
    const rel = String(entry);
    if (!rel.endsWith(".test.ts")) continue;
    const path = resolve(MODULE_ROOT, rel);
    if (path === THIS_FILE) continue;
    out.push({ rel, source: readSource(path) });
  }
  return out;
}

/**
 * Every module-relative file reachable from `entry` through STATIC imports.
 *
 * The graph the bundler builds for the eager barrel, walked over the SOURCE
 * rather than over the built output — the build is not available to a unit
 * test, and the property being fenced is a property of the source's import
 * statements.
 *
 * What counts as an edge: a STATIC `import … from './x'` / `export … from
 * './x'`, and a bare side-effect `import './x'`. A DYNAMIC `import('./x')` is
 * NOT an edge — the whole deferral rests on those being dynamic, and a walk
 * that counted them would report a graph the bundler never builds.
 *
 * The dynamic form is excluded by construction, not by a heuristic: the
 * patterns match `import`/`export` STATEMENTS, and `import(` is a call
 * expression, so the statement patterns never match it.
 *
 * A relative specifier is resolved against the importing file's directory and
 * then given the extension it was written with; a specifier naming a directory
 * resolves to that directory's `index.ts`; a specifier naming nothing
 * resolvable is dropped.
 */
function staticallyReachableFrom(entry: string): Set<string> {
  const root = resolve(__dirname);
  const seen = new Set<string>();
  const queue: string[] = [entry];
  while (queue.length) {
    const rel = queue.shift() as string;
    if (seen.has(rel)) continue;
    seen.add(rel);
    const path = join(root, rel);
    if (!existsSync(path)) continue;
    for (const dep of staticRelativeSpecifiers(readSource(path))) {
      const resolved = resolveRelativeModule(root, dirname(rel), dep);
      if (resolved && !seen.has(resolved)) queue.push(resolved);
    }
  }
  return seen;
}

/** The relative specifiers a source file imports STATICALLY. */
function staticRelativeSpecifiers(source: string): string[] {
  const out: string[] = [];
  // `import … from '…'` / `export … from '…'`. The leading `import`/`export`
  // at statement position is what excludes the DYNAMIC form: `import(` is a
  // call expression, and none of these patterns match it.
  for (const [, , specifier] of source.matchAll(
    /(?:^|\n)\s*(?:import|export)\s+([\s\S]*?)\s*from\s*['"](\.[^'"]+)['"]/g,
  )) {
    out.push(specifier!);
  }
  // The bare side-effect form: `import './x.css';`.
  for (const [, , specifier] of source.matchAll(/(?:^|\n)\s*import\s+(['"])(\.[^'"]+)\1\s*;?/g)) {
    out.push(specifier!);
  }
  return out;
}

/**
 * Resolve one relative specifier to a module-relative file, or `null` when it
 * names nothing the walker can read.
 *
 * `./x.js` names the source `x.ts`, which is how the files a server imports are
 * written (`node-imports.test.ts`); the rest write `./x` or `./Editor.svelte`. A
 * directory resolves to its `index.ts`.
 */
function resolveRelativeModule(root: string, fromDir: string, specifier: string): string | null {
  const base = resolve(root, fromDir, specifier);
  const candidates = [
    base,
    base.replace(/\.js$/, ".ts"),
    `${base}.ts`,
    `${base}.svelte`,
    join(base, "index.ts"),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate) && statSync(candidate).isFile()) {
      return relative(root, candidate);
    }
  }
  return null;
}

/** The `from '…'` clauses of every import in a file that bind a VALUE from
 * `@tiptap/*` — i.e. skip clauses whose every specifier is `type`-only. */
function valueImportClauses(file: string): string[] {
  return tiptapValueClauses(readSource(file));
}

function tiptapValueClauses(source: string): string[] {
  const out: string[] = [];
  // A bare side-effect import (`import '@tiptap/pm/view';`) first. The clause
  // pattern below requires a `from`, so a statement without one was not even
  // ENUMERATED — and that form is the most value-heavy of all, since it exists
  // to pull a whole module for its side effects, and it looks inert.
  for (const [, , specifier] of source.matchAll(/(?:^|\n)\s*import\s+(['"])([^'"]+)\1\s*;?/g)) {
    if (specifier!.startsWith("@tiptap/")) out.push(`side-effect import of '${specifier}'`);
  }
  // `import … from '…'` / `export … from '…'`, single- or multi-line.
  const statements = source.matchAll(
    /(?:^|\n)\s*(?:import|export)\s+([\s\S]*?)\s*from\s*['"]([^'"]+)['"]/g,
  );
  for (const [, clause, specifier] of statements) {
    if (!specifier!.startsWith("@tiptap/")) continue;
    // A clause that STARTS with a quote is the side-effect form above, and its
    // `from` is the next statement's — letting it through here merged two
    // statements into one clause and reported a name that exists nowhere.
    if (/^['"`]/.test(clause!.trim())) continue;
    // Brace part only: a default import or bare namespace is a value by
    // definition; inside braces, every specifier must be `type`-prefixed for
    // the clause to be erased.
    // `import type { A } from 'x'` puts `type` BEFORE the brace;
    // `import { type A } from 'x'` puts it inside. Both are erased, so
    // handle each in its own place.
    const clauseWithoutLeadingType = clause!.replace(/^type\s+/, "");
    if (clauseWithoutLeadingType !== clause) continue;
    const braces = clause.match(/\{([\s\S]*)\}/);
    if (!braces) {
      out.push(clause.trim());
      continue;
    }
    const specifiers = braces[1]!
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const allTypes = specifiers.every((s) => s === "type" || s.startsWith("type "));
    if (!allTypes) out.push(`${clause.trim()} from '${specifier}'`);
  }
  return out;
}

/**
 * The last unfenced half of the portability contract: a RELATIVE path that
 * escapes the tree.
 *
 * `eslint.config.js` restricts `$lib`, `$app` and `$env`, and
 * `no-restricted-imports` cannot see a dynamic `import()` at all. Neither can
 * express a path that is not a restricted ALIAS but escapes anyway:
 * `../../server/db` reaches the same host code as `$lib/server/db` while matching
 * no pattern, and it additionally dodges Vite's dep optimizer, so it is strictly
 * worse than the alias form rather than equally bad.
 *
 * `docs/editor.md` recorded this as the fence's "remaining gap" and asserted a
 * complement — "`surface.dom.test.ts`, which resolves every barrel". The complement did
 * not exist: importing a barrel proves the barrel RESOLVES, which says nothing
 * about what it REACHES.
 *
 * Two deliberate scope decisions — `server/` IS scanned here, and the TEST files
 * are walked too — are recorded in docs/details/editor-testing.md.
 */
describe("every bind:this target in Editor.svelte is $state", () => {
  // THE MUTATION: `let containerEl: HTMLDivElement | undefined;` (dropping the
  // `$state`) fails the `containerEl` row.
  //
  // A `bind:this` assignment WRITES the variable. Behind `$state` that write is
  // a signal write, so an `$effect` that READS one of these tracks the binding;
  // on a plain `let` there is no signal behind it, the compiler emits
  // `non_reactive_update`, and the effect is subscribed to nothing the binding
  // changes — it runs once on mount and never again.
  // `Editor.svelte` has an effect that measures the scroll container and wires
  // `scroll` + `observeSize` against it, keyed on `ready`; if the container were
  // ever made conditional the effect would never re-arm and the listeners would
  // point at a detached node.
  //
  // A SHAPE fence because the failure is a compiler warning the module
  // deliberately suppresses elsewhere, and "no warning appeared" is not
  // something a behavioural test can read.
  //
  // It is currently correct by ACCIDENT: the two divs are unconditional, so the
  // bindings never change. `toolbarEl` has always been `$state`, so the three
  // element bindings in this component use one model rather than two; the fence
  // is what keeps it that way, because the accidental correctness is invisible
  // and the regression would be too.
  const src = readSource(join(__dirname, "Editor.svelte"));

  for (const name of ["wrapEl", "containerEl", "toolbarEl"]) {
    it(`${name} is reactive`, () => {
      const decl = new RegExp(`\\blet\\s+${name}\\b[^;]*;`).exec(src);
      expect(decl, `${name} is declared`).toBeTruthy();
      expect(decl![0], `${name} must be $state`).toMatch(/\$state/);
    });
  }
});

describe("no relative import escapes the module", () => {
  const ROOT = resolve(process.cwd(), "src/lib/editor");

  it("finds no specifier resolving outside src/lib/editor", () => {
    const escapes: string[] = [];
    for (const { rel, source } of walkModule([".ts", ".svelte"], { includeServer: true })) {
      for (const { spec } of relativeSpecifiers(source)) {
        const abs = resolve(dirname(join(ROOT, rel)), spec);
        if (!abs.startsWith(ROOT)) escapes.push(`${rel} -> '${spec}'`);
      }
    }
    // …and the tests, which `walkModule` skips by design.
    for (const file of readdirSync(ROOT, { recursive: true })) {
      const rel = String(file);
      if (!rel.endsWith(".test.ts")) continue;
      // This file skips ITSELF, and that is not a hole: the reader test below
      // has to name `'../../server/db'` and `import(`../../server/db`)` as
      // string literals to prove the reader sees them, and a reader that
      // cannot tell a string literal from a use is a reader that cannot
      // police anything — the same reason `fence-blank.ts` exists. Every other
      // test file is still walked.
      //
      // The exclusion is DERIVED (this file's own path) rather than a
      // hard-coded name, so it follows the file and cannot be widened by
      // editing a list — the same rule the `:NNN` fence above uses.
      if (resolve(ROOT, rel) === THIS_FILE) continue;
      const source = readSource(join(ROOT, rel));
      for (const { spec } of relativeSpecifiers(source)) {
        const abs = resolve(dirname(join(ROOT, rel)), spec);
        if (!abs.startsWith(ROOT)) escapes.push(`${rel} -> '${spec}'`);
      }
    }
    expect(escapes).toEqual([]);
  });

  it("resolves every relative specifier it reads", () => {
    // A specifier that does not resolve is a typo, and it would make the fence
    // above pass for the wrong reason if the path happened to stay inside the
    // tree. This is what makes the escape check's `[]` mean "inside" rather
    // than "unreadable".
    const missing: string[] = [];
    for (const { rel, source } of walkModule([".ts", ".svelte"], { includeServer: true })) {
      for (const { spec } of relativeSpecifiers(source)) {
        const abs = resolve(dirname(join(ROOT, rel)), spec);
        // Some specifiers leave the extension out and some name the built `.js`
        // of a `.ts` source. Neither is a typo.
        const found = [abs, `${abs}.ts`, abs.replace(/\.js$/, ".ts")].some((p) => existsSync(p));
        if (!found) missing.push(`${rel} -> '${spec}'`);
      }
    }
    expect(missing).toEqual([]);
  });

  it("reads the escaping forms, not just the static one", () => {
    // The instrument, on the exact inputs the shape of the gap requires: a
    // dynamic import with a template-literal specifier (the form that also
    // dodges `no-restricted-imports` entirely) and a `vi.mock` specifier,
    // which is not an import statement at all.
    const src = [
      "import { db } from '$lib/server/db';",
      "import { x } from '../../server/db';",
      'import styles from "./x.css";',
      "const m = await import('$lib/server/db');",
      "const n = await import(`../../server/db`);",
      "vi.mock('../../server/db', () => ({}));",
    ].join("\n");
    const specs = [...relativeSpecifiers(src)].map((r) => r.spec);
    expect(specs).toContain("../../server/db");
    expect(specs).toContain("./x.css");
    expect(specs).not.toContain("$lib/server/db"); // the alias rule's job, not this one
    // A comment that NAMES the path is not a use of it — the blanker's whole
    // reason for existing, asserted where it now matters.
    expect([...relativeSpecifiers("// import x from '../../server/db';")]).toHaveLength(0);
  });
});

/**
 * No host application's name in the module's shipped client tree.
 *
 * The portability contract is about more than `$lib`: anything naming the app this
 * module was copied FROM is a leak, because the whole point is that a ported host
 * is not WebLARS. An extension `name` is part of the PUBLIC surface — it shows up in
 * a host's `editor.extensions` array and is not configurable.
 *
 * Derived from a NAMESPACE list rather than a single string, because the honest
 * version of "does not name the host app" outlives any one spelling of the app.
 */
describe("no host application name reaches the client tree", () => {
  // Each entry with the thing it was added for. `Server`-side files are excluded
  // by `includeServer: false`, which is right for a different reason: the Word
  // importer legitimately knows about WebLARS' uploads directory.
  const HOST_NAMES = ["weblars"];
  /**
   * Comments out, in BOTH grammars. `blankSourceComments` handles a `.ts`
   * file's line and block comments; a `.svelte` file's markup comments are
   * `<!-- -->` and are not JS, so a fence that used only the former read
   * `Editor.svelte`'s own prose as a leak. A comment that NAMES a banned
   * construct is not a use of it — which is the same reason `fence-blank.ts`
   * exists.
   */
  const withoutComments = (source: string) =>
    blankSourceComments(source).replace(/<!--[\s\S]*?-->/g, (b) => b.replace(/[^\n]/g, " "));

  it("finds no host name", () => {
    const offenders: string[] = [];
    for (const { rel, source } of walkModule([".ts", ".svelte"], { includeServer: false })) {
      for (const raw of withoutComments(source).split("\n")) {
        if (new RegExp(HOST_NAMES.join("|"), "i").test(raw))
          offenders.push(`${rel}  ${raw.trim()}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});

/**
 * The focus reclaim goes through the module's own seam.
 *
 * `panel-focus.ts#focusEditor` carries the module's stated policy: the reclaim
 * is "the ONE place in the module that must not scroll the caret back into
 * view", implemented as `focusedChain(target, false)`. Every call site that
 * hands focus back goes through it — `ContextBubble.focusDocument`,
 * `TableHandles.focusDocument`, `deferDocumentRefocus`.
 *
 * A source fence rather than a behavioural test, and the reason is specific:
 * the reclaim is reachable only from the upload row's handlers, which render
 * only while an upload status exists. Asserting on `focusEditor` directly would
 * pass whether or not the COMPONENT calls it. What the bug was is a call site
 * using the wrong seam, so the instrument has to read the call site.
 */
describe("the focus reclaim uses the module seam, not a raw DOM focus", () => {
  /** `Editor.svelte`'s reclaim, as code with comments and markup stripped. */
  function editorScript(): string {
    const file = walkModule([".svelte"], { includeServer: false }).find(
      (f) => f.rel === "Editor.svelte",
    );
    expect(file, "Editor.svelte is walked").toBeTruthy();
    const body = /<script[^>]*>([\s\S]*?)<\/script>/.exec(file!.source)?.[1] ?? "";
    return blankSourceComments(body).replace(/<!--[\s\S]*?-->/g, (b) => b.replace(/[^\n]/g, " "));
  }

  /** One client `.svelte` file's `<script>`, comments and markup stripped. */
  function fileSource(rel: string): string {
    const file = walkModule([".svelte"], { includeServer: false }).find((f) => f.rel === rel);
    expect(file, `${rel} is walked`).toBeTruthy();
    const body = /<script[^>]*>([\s\S]*?)<\/script>/.exec(file!.source)?.[1] ?? "";
    return blankSourceComments(body).replace(/<!--[\s\S]*?-->/g, (b) => b.replace(/[^\n]/g, " "));
  }

  /**
   * The body of the first `$effect(` whose block mentions `needle`, brace-matched.
   *
   * Brace matching rather than a regex, because the body NESTS — an `if` arm with
   * its own braces — and a `[\s\S]*?` fence stops at the first `}`, which is the
   * approximation `docs/details/editor-audit-lessons.md` names: a fence that
   * reads a prefix of the construct cannot fail when the construct breaks.
   * Comments are blanked before this runs, so a brace inside prose is a space and
   * a brace inside a string is the only remaining hazard, which the sites that
   * use this do not have.
   */
  function effectBodyMentioning(code: string, needle: string): string {
    for (let from = 0; ;) {
      const start = code.indexOf("$effect(", from);
      if (start === -1) return "";
      from = start + 1;
      const open = code.indexOf("{", start);
      if (open === -1) return "";
      let depth = 0;
      for (let i = open; i < code.length; i++) {
        if (code[i] === "{") depth++;
        else if (code[i] === "}" && --depth === 0) {
          const body = code.slice(open + 1, i);
          if (body.includes(needle)) return body;
          break;
        }
      }
    }
  }

  /** One client `.ts` file, comments stripped. */
  function moduleSource(rel: string): string {
    const file = walkModule([".ts"], { includeServer: false }).find((f) => f.rel === rel);
    expect(file, `${rel} is walked`).toBeTruthy();
    return blankSourceComments(file!.source);
  }

  /** `state/focus-reclaim.ts`, where the reclaim itself now lives, comments stripped. */
  function reclaimSource(): string {
    const file = walkModule([".ts"], { includeServer: false }).find(
      (f) => f.rel === "state/focus-reclaim.ts",
    );
    expect(file, "state/focus-reclaim.ts is walked").toBeTruthy();
    return blankSourceComments(file!.source);
  }

  it("neither Editor.svelte nor its reclaim has a raw .focus() call", () => {
    const offenders: string[] = [];
    for (const [rel, code] of [
      ["Editor.svelte", editorScript()],
      ["state/focus-reclaim.ts", reclaimSource()],
    ] as const) {
      for (const [i, raw] of code.split("\n").entries()) {
        // A bare DOM focus: `x.focus()`, `x?.focus()`, `(x ?? y).focus()`.
        // `focusEditor(...)` and `focusPanelOnOpen(...)` are seams, not DOM. The
        // store's own method is called `focus` but takes an argument or a
        // definition, never `.focus()` on an element.
        if (/\.\s*focus\s*\(\s*\)/.test(raw)) offenders.push(`${rel}:${i + 1}: ${raw.trim()}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("TableHandles' teardown arm does not read the state it tears down", () => {
    // The same class of claim as the one above: a call site using the wrong
    // discipline, with no user-visible symptom, so the instrument has to read
    // the call site. `TableHandles`' effect called `dropHandles()` bare, and
    // `dropHandles` READS `openHandle` (to decide whether to close the bubble)
    // while `closeBubble` WRITES it — so the effect subscribed to state it
    // then mutated, and Svelte scheduled a second run to settle. The value
    // converges, so nothing was observably wrong; it is fenced because it is
    // the one place in the file that breaks the rule the module states.
    //
    // Brace-matched body, and the arm's CONDITION deliberately unnamed. The
    // claim is about the TEARDOWN, and that condition can gain a second clause,
    // so a fence anchored on the literal condition would be a fence about a
    // spelling rather than about the discipline, which is the thing it exists
    // to catch.
    //
    // The verb is `clearHandles`, not `dropHandles`: `clearHandles` reads state
    // and calls `dropHandles`, so it still must not be tracked — which is why
    // the assertion names the verb actually called rather than a shape either
    // edit could satisfy.
    const body = effectBodyMentioning(moduleSource("state/table-band.svelte.ts"), "clearHandles");
    expect(body, "the teardown lives in an $effect").not.toBe("");
    expect(body).toContain("untrack(clearHandles)");
    // Every remaining mention, after the untracked call is removed, must be
    // gone: a bare `clearHandles();` or `dropHandles();` anywhere in the effect
    // is the defect.
    const stripped = body.replace(/\buntrack\(\s*clearHandles\s*\)/g, "");
    expect(stripped).not.toContain("clearHandles");
    expect(stripped).not.toContain("dropHandles");
  });

  it("TableHandles' effect closes an open bubble whose band has no buttons", () => {
    // The same dangling `aria-expanded` reached the other way round: the click
    // guard (`onHandleClick`) refuses a band that resolves to no buttons, but a
    // host that SWAPS the `menus` prop under an already-open bubble unmounts it
    // through the template gate while `openHandle` stays set. Behaviourally that
    // needs a live prop swap, which `mount()` cannot express in a plain test
    // file (`menus` is a host prop read as a value, so mutating its fields is
    // invisible to a `$derived`), so this is a SHAPE fence and says so: it
    // asserts the guard exists, which is what a behavioural test would have
    // exercised.
    const body = effectBodyMentioning(moduleSource("state/table-band.svelte.ts"), "clearHandles");
    expect(body, "the teardown lives in an $effect").not.toBe("");
    expect(body).toMatch(/openHandle\s*&&\s*!\s*bubbleButtons/);
  });

  it("the reclaim goes through focusEditor, and Editor.svelte uses the reclaim", () => {
    // The positive half, so the fence above cannot be satisfied by deleting
    // the reclaim instead of routing it. Two facts now, because the call and its
    // caller are in two files: the store focuses through the seam with the live
    // editor, and the component takes its reclaim from that store.
    expect(reclaimSource()).toMatch(/focusEditor\(\s*deps\.getEditor\(\)\s*\)/);
    const code = editorScript();
    expect(code).toMatch(/createFocusReclaim\(\{[\s\S]*?getEditor[\s\S]*?\}\)/);
    expect(
      readSource(resolve(import.meta.dirname, "Editor.svelte")),
      "the status row's verbs hand focus back through it",
    ).toMatch(/onaction=\{focusReclaim\.reclaim\}/);
    expect(code).toMatch(/focusReclaim\.focus\(true\)/);
  });

  it("every mount-read prop in Editor.svelte is dev-warned", () => {
    // DERIVED from the guard table's own keys, which is the point: a fence
    // enumerating the prop names would have been satisfied by the version
    // that was missing two; reading the keys off the declaration cannot be.
    //
    // So the rule it states is the one the module actually holds: a prop the
    // shell reads ONCE is snapshotted, and a snapshotted prop is dev-warned.
    //
    // The table is ONE record per prop — its snapshot, its live value and
    // its message — and the once-only latch lives inside the guard rather
    // than in a second record beside it. The shape this replaces kept three
    // parallel structures for one fact, and a fifth mount-read prop had to
    // be added to all three with nothing checking that they agreed.
    const code = editorScript();
    const table = /createMountOnlyGuard\(\{([\s\S]*?)\n\t\}\);/.exec(code)?.[1];
    expect(table, "Editor.svelte has a mount-prop guard table").toBeTruthy();
    const keys = [...table!.matchAll(/^\t\t([A-Za-z]\w*):\s*\{/gm)].map((m) => m[1]!);
    expect(keys.length, "the table names its props").toBeGreaterThan(0);
    for (const key of keys) {
      const row = new RegExp(`\\t\\t${key}:\\s*\\{([\\s\\S]*?)\\n\\t\\t\\},?`, "m").exec(
        table!,
      )?.[1];
      expect(row, `${key} has a row`).toBeTruthy();
      // The snapshot, the live value and the message are all required: a row
      // with no snapshot has nothing to compare against, and a row with no
      // live value can never see a change.
      expect(row!, `${key} is snapshotted`).toMatch(/snapshot:/);
      expect(row!, `${key} reads its live value`).toMatch(/live:\s*\(\)\s*=>/);
      // The prop name is what the WARNING has to name, so a renamed row
      // whose message does not mention the prop is the defect. The WHOLE
      // literal is captured, quotes included: the messages are backtick
      // strings that name the prop in backticks, so a lazy capture
      // stopped at the prop's own backtick and read as empty.
      const message = /message:\s*('[^']*'|"[^"]*"|`[^`]*`)/.exec(row!)?.[1] ?? "";
      expect(message, `${key} is named in its warning`).toContain(key);
    }
    // …and the guard is actually CHECKED, from an effect: a table nobody
    // reads warns about nothing.
    expect(code, "the guard is checked from an effect").toMatch(
      /\$effect\(\(\)\s*=>\s*mountOnlyGuard\.check\(\)\)/,
    );
    // The comparison is against the snapshot, and it is a `!==` — a snapshot
    // read eagerly from the same prop the effect reads can never differ, and
    // that is the shape a "warned" flag nobody reads looks like.
    const guard = walkModule(".ts").find((f) => f.rel === "state/mount-props.ts");
    expect(guard, "the guard module is walked").toBeTruthy();
    expect(guard!.source, "the guard compares the live value against its snapshot").toMatch(
      /prop\.live\(\)\s*!==\s*prop\.snapshot/,
    );
  });
});

/**
 * A reactive collection is a per-site decision, not a module-wide rule — but each
 * site has to be a DECISION, and the two this fence names are the ones where the
 * answer is "no", for the same documented reason.
 */
describe("scratch state uses a plain collection, with the disable that says so", () => {
  it("the slash palette’s catalog cache is a plain Map", () => {
    // A `SvelteMap` here is justified by "the lint rule is about the type, not
    // the intent" — which is the reasoning `state/panel.svelte.ts` (on
    // `triggerEls`) and `state/toolbar.svelte.ts` (on `activeAligns`) give for
    // the OPPOSITE answer, and both of those took a plain `Map` plus an
    // explicit `eslint-disable`. This cache is read from `items()` inside the
    // suggestion plugin's update on the palette's PER-KEYSTROKE path, so the
    // reactive version built a source per catalog row for nothing — and its
    // writes go through Svelte's rune-aware `set()`, which throws
    // `state_unsafe_mutation` inside an active reaction.
    //
    // Narrow on purpose: `state/upload.svelte.ts`'s lease map IS read by a
    // `$derived` and is correctly a `SvelteMap`, so "no reactive collections"
    // would be the wrong fence. This asserts the one site's answer.
    const file = walkModule([".ts"], { includeServer: false }).find(
      (f) => f.rel === "slash-command.svelte.ts",
    );
    expect(file, "slash-command.svelte.ts is walked").toBeTruthy();
    expect(file!.source, "it imports no reactive collection").not.toContain(
      "from 'svelte/reactivity'",
    );
    expect(file!.source, "and the disable that documents the decision").toContain(
      "// eslint-disable-next-line svelte/prefer-svelte-reactivity",
    );
  });

  it("the neutral shortcut label is spelled in exactly one module", () => {
    // `Toolbar`'s `memoShortcut` answered "what does a label look like before the
    // platform is known" with a local `'Ctrl+' + keys.join('+')` — which
    // `kbShortcut`'s default formatter already answers, and which sat BEFORE the
    // call, so it also overrode the `formatter` seam `kbShortcut` documents for
    // the whole pre-mount window. One question, two answers.
    //
    // Derived by scanning the module rather than listing the sites: a fence that
    // enumerates cannot see the fourth.
    const offenders: string[] = [];
    for (const { rel, source } of walkModule([".ts", ".svelte"], { includeServer: false })) {
      if (rel === "state/toolbar.svelte.ts") continue;
      const code = blankSourceComments(source).replace(/<!--[\s\S]*?-->/g, (b) =>
        b.replace(/[^\n]/g, " "),
      );
      if (code.includes("'Ctrl+'")) offenders.push(rel);
    }
    expect(offenders).toEqual([]);
    // …and the home still spells it, twice on one ternary.
    const home = walkModule([".ts"], { includeServer: false }).find(
      (f) => f.rel === "state/toolbar.svelte.ts",
    );
    expect(home, "state/toolbar.svelte.ts is walked").toBeTruthy();
    expect(blankSourceComments(home!.source)).toContain("'Ctrl+'");
  });
});

/**
 * Every store in `state/` that exposes a `destroy()` refuses work afterwards
 * through a MECHANISM it owns, not through a caller remembering.
 *
 * This is a SHAPE fence and it is deliberately one. The claim — "a post-teardown
 * call is inert" — has no observable consequence for most of these members:
 * `tableGrid.setHover`, `insertTableFromGrid`, the `tableGrid.hover` setter and the
 * `editLink` continuation are all reachable only after a component that would
 * have unmounted first, so a behavioural test would be green either way. That
 * is the case this module's own rule names: **a rule with no observable
 * consequence needs a fence on its SHAPE, or it should not be claimed.**
 *
 * The failure it protects against is silent in the worst way. A post-teardown
 * `insertTableFromGrid` reaches `focusedChain(editor).insertTable(...)` and
 * mutates a document; a post-teardown `openLinkForm` continuation focuses an
 * input on a destroyed store; a post-destroy `setPanelHooks` pushes into
 * registries nothing will dispatch. None of them throws.
 *
 * The two members named here as EXEMPT are named with their reasons, because a
 * bare "every store" rule would be satisfied by deleting `destroy()` from a
 * store rather than by making it refuse.
 */
describe("every teardown-owning store in state/ refuses work after destroy()", () => {
  /** A store that exposes `destroy()` and has to refuse behind it. */
  function storeRequiresLatch(rel: string, { withLatch }: { withLatch: boolean }) {
    const file = walkModule([".ts"], { includeServer: false }).find((f) => f.rel === rel);
    expect(file, `${rel} is walked`).toBeTruthy();
    const body = blankSourceComments(file!.source);
    expect(body, `${rel} exposes a destroy()`).toMatch(/\bdestroy\s*\(\s*\)\s*\{/);
    if (withLatch) {
      // The MECHANISM, and it is the SHARED one rather than a bare
      // `let destroyed`: nine stores re-declared the same three statements
      // and the copies diverged in ways that mattered — idempotence,
      // presence, and one store with a `destroy()` and no latch at all while
      // its editor-mutating member still reached the editor afterwards.
      //
      // A store with no latch at all cannot satisfy this by adding an
      // `if (destroyed) return` to the one member that happens to be
      // exercised, which is what a per-site fence would have checked.
      expect(body, `${rel} uses the shared latch`).toMatch(/const\s+latch\s*=\s*createLatch\(\);/);
      expect(body, `${rel} has no re-declared local latch`).not.toMatch(
        /\blet\s+destroyed\s*=\s*(?:false|true)/,
      );
      // …and destroy() is what CLOSES it, which is the half a reader
      // spot-checks a declaration for and a caller never sees.
      const destroyBody = /destroy\s*\(\s*\)\s*\{([\s\S]*?)\n\t{1,2}\}/.exec(body)?.[1] ?? "";
      expect(destroyBody, `${rel}'s destroy() closes the latch`).toMatch(/\blatch\.close\(\)/);
    }
  }

  /**
   * `shell` is exempt from the latch half and not from the rest: it is a
   * fan-out over six child stores that each latch themselves, so its own
   * flag would be a second mechanism guarding the same teardown, and the
   * parity argument that puts a latch in the other nine does not apply to a
   * store that holds nothing of its own.
   */
  it("table-grid latches, and shell delegates to children that do", () => {
    storeRequiresLatch("state/table-grid.svelte.ts", { withLatch: true });

    const shell = walkModule([".ts"], { includeServer: false }).find(
      (f) => f.rel === "state/shell.ts",
    );
    const shellBody = blankSourceComments(shell!.source);
    // It has no field of its own to release, so what it must do is call the
    // children's own teardown verbs — all six, by name.
    for (const child of ["tableGrid", "toolbar", "bubble", "tooltip", "find", "panel"]) {
      expect(shellBody, `shell.destroy() disposes ${child}`).toMatch(
        new RegExp(`${child}\\.destroy\\(\\)`),
      );
    }
  });

  it("table-grid guards EVERY exported writer, not most of them", () => {
    // The fence above proves the latch EXISTS and that `destroy()` closes it.
    // It does not prove any individual member consults it.
    //
    // A SHAPE fence, and it has to be — the write is only ever `null`, and
    // `$state.raw` compares with `===`, so re-assigning `null` over `null`
    // invalidates nothing. There is no observable consequence to test; this is
    // the module's own rule ("a rule with no observable consequence needs a
    // fence on its SHAPE, or it should not be claimed"). The value of the
    // guard is that the family's invariant is uniform, so a future writer is
    // guarded by construction rather than by a reader noticing the member that
    // was missing.
    //
    // The ordering constraint is the other half and the reason this is not a
    // per-site `expect`: `destroy()` calls `clearHover()` BEFORE
    // `latch.close()`, so its own release must still run. The guard inside
    // `clearHover` is what makes that ordering load-bearing, and asserting
    // both together is what stops someone "fixing" it the other way round.
    const file = walkModule([".ts"], { includeServer: false }).find(
      (f) => f.rel === "state/table-grid.svelte.ts",
    );
    const body = blankSourceComments(file!.source);

    // Every function whose body ASSIGNS `tableGrid.hover` must consult the latch
    // first. Read per function body rather than as a whole-file count, so one
    // guarded member cannot cover an unguarded neighbour.
    //
    // The two members are `setHover` and `clearHover`; `insertTableFromGrid`
    // is not one because it releases through `clearHover` rather than
    // assigning, and it guards itself on its own account (it is the only
    // editor-MUTATING call in the state layer).
    const writers = [...body.matchAll(/function\s+(\w+)\s*\([^)]*\)\s*\{([\s\S]*?)\n\t\}/g)]
      .filter(([, , fnBody]) => /\btableHover\s*=/.test(fnBody ?? ""))
      .map(([, name, fnBody]) => ({ name: name as string, fnBody: fnBody as string }));
    expect(writers.map((w) => w.name).sort(), "the writers of tableHover").toEqual([
      "clearHover",
      "setHover",
    ]);
    for (const { name, fnBody } of writers) {
      expect(fnBody, `${name} consults the latch`).toMatch(/latch\.guard\(\)/);
    }

    // The public setter is a writer too, and it is not a `function`. It
    // DELEGATES to `setHover`/`clearHover` rather than assigning directly,
    // because the equality compare is part of the VALUE rather than of the
    // writer — `$state.raw` compares with `===`, so an equal-valued
    // assignment through the setter still invalidated every one of the grid's
    // cells. Asserting the delegation is what keeps the compare from
    // drifting out of the setter a second time; the latch is then inherited
    // from both callees rather than spelled a fourth time.
    expect(body, "the hover setter delegates rather than assigning").toMatch(
      /set\s+hover\s*\([^)]*\)\s*\{[^}]*clearHover\(\)[^}]*setHover\(/,
    );
    expect(body, "and never assigns the raw field directly from the setter").not.toMatch(
      /set\s+hover\s*\([^)]*\)\s*\{\s*if\s*\(!latch\.guard\(\)\)\s*return;\s*tableHover\s*=/,
    );

    // …and `destroy()` releases through `clearHover` while still live.
    const destroyBody = /destroy\s*\(\s*\)\s*\{([\s\S]*?)\n\t{1,2}\}/.exec(body)?.[1] ?? "";
    expect(destroyBody, "destroy() releases via clearHover").toMatch(/\bclearHover\(\)/);
    expect(
      destroyBody.indexOf("clearHover()"),
      "clearHover runs before latch.close(), or destroy() releases nothing",
    ).toBeLessThan(destroyBody.indexOf("latch.close()"));
  });

  it("context-menu guards EVERY public accessor, not the bindable ones", () => {
    // `editor-shell.md` states the rule flatly — "every public accessor latches,
    // including the bindable ones" — and `context-menu.svelte.ts` had that
    // shape for HALF the class: the four `bind:this` setters consulted the
    // latch, and the public accessors did not. The omission was invisible
    // precisely BECAUSE its siblings refused.
    //
    // A SHAPE fence, for the reason the `table-grid` one above is: the writes
    // are `$state` values already sitting at their post-teardown values, so
    // re-assigning them invalidates nothing observable. The value is that the
    // family's invariant is UNIFORM, so the next accessor added is guarded by
    // construction rather than by a reader noticing the member that was missed.
    //
    // The set is DERIVED from the accessors themselves, never enumerated: an
    // enumeration is satisfied by the members that happen to be on it today,
    // which is how this defect survived next to four correct neighbours.
    const read = (rel: string): string => {
      const file = walkModule([".ts"], { includeServer: false }).find((f) => f.rel === rel);
      expect(file, `${rel} is walked`).toBeTruthy();
      return blankSourceComments(file!.source);
    };
    const body = read("state/context-menu.svelte.ts");
    // The forms' stores are handed out as `bubble.link` / `bubble.imageAlt`, so
    // their setters are public accessors of this surface too.
    const linkBody = read("state/link-form.svelte.ts");
    const imageBody = read("state/image-alt-form.svelte.ts");

    const setters = [body, linkBody, imageBody].flatMap((source) =>
      [...source.matchAll(/\n\t\tset\s+(\w+)\s*\([^)]*\)\s*\{([\s\S]*?)\n\t\t\},/g)].map(
        ([, name, fnBody]) => ({ name: name as string, fnBody: fnBody as string }),
      ),
    );
    expect(setters.length, "the setter accessors this fence reads").toBeGreaterThan(4);
    for (const { name, fnBody } of setters) {
      expect(fnBody, `set ${name} consults the latch`).toMatch(/latch\.guard\(\)/);
    }

    // The three public WRITERS, which are not setters. Same claim, same shape:
    // each is driven from outside the store (`mount-editor.ts`'s selection
    // listener) and outlives it.
    for (const name of ["blockSelectionMenu", "clearSelectionBlock"]) {
      const fnBody = new RegExp(
        `\\n\\t\\t${name}\\s*\\([^)]*\\)\\s*\\{([\\s\\S]*?)\\n\\t\\t\\},`,
      ).exec(body)?.[1];
      expect(fnBody, `${name} is a writer this fence reads`).toBeDefined();
      expect(fnBody, `${name} consults the latch`).toMatch(/latch\.guard\(\)/);
    }
    // The link form's own writers are driven from outside too. They are function
    // declarations with a return type, so the pattern assumes neither shape.
    for (const name of ["closeToCard", "setMirrorHref", "syncHrefFromAnchor"]) {
      const fnBody = new RegExp(
        `\\n\\tfunction ${name}\\([\\s\\S]*?\\)[^{]*\\{([\\s\\S]*?)\\n\\t\\}`,
      ).exec(linkBody)?.[1];
      expect(fnBody, `${name} is a writer this fence reads`).toBeDefined();
      expect(fnBody!, `${name} consults the latch`).toMatch(/latch\.guard\(\)/);
    }
  });

  /**
   * The shared action ladder reports through the one DEV-gated seam.
   *
   * `settleActionResult` is what every dispatch surface delegates to — the
   * bubble's store does so deliberately, "shared string and all, so both
   * dispatch surfaces and both timings report in one dialect". Meanwhile
   * `state/context-menu.svelte.ts#runMenuAction` routes its own SYNCHRONOUS
   * catch through `reportDegradation`. So one fault was DEV-only on one path
   * and always-on on the other.
   *
   * Scoped to this function deliberately: the module's real rule is a judgement
   * per site, and a mechanical fence cannot make that judgement.
   * See docs/details/editor-testing.md.
   *
   * The composed string is pinned behaviourally in `actions.dom.test.ts`, which
   * asserts `Editor: ` + `contextActionFailedMessage(id)` rather than the bare
   * builder — so dropping either half fails there.
   */
  it("settleActionResult never logs a fault directly", () => {
    const file = walkModule([".ts"], { includeServer: false }).find((f) => f.rel === "actions.ts");
    const body = blankSourceComments(file!.source);
    const fn = /export function settleActionResult\([\s\S]*?\n\}/.exec(body)?.[0];
    expect(fn, "the shared ladder this fence reads").toBeDefined();
    // Every report inside it goes through the seam — three arms: the `onOk`
    // wrap, the uninspectable-value guard, and the rejection handler. The
    // count is the fence; the mutation that breaks it is re-adding a fourth
    // arm — a trailing `.catch` on the `.then` chain, whose `from` clause
    // would report the same fault a second time with the same string, inside
    // the module's one reporting seam.
    expect(fn!.match(/reportDegradation\(/g) ?? [], "reports through the seam").toHaveLength(3);
    // …and not one through a bare console call.
    expect(fn, "no direct console call in the ladder").not.toMatch(/\bconsole\.\w+\(/);
    // The unreachable arm itself, so a "helpful" restore of it fails here.
    expect(fn, "no trailing catch on the settled chain").not.toMatch(/\)\s*\.catch\(/);
  });

  it("the fault-message builder carries no prefix, because the seam adds it", () => {
    // The other half of the same change, and the half a rename would undo: the
    // prefix is `reportDegradation`'s contract, so the builder carries none.
    const file = walkModule([".ts"], { includeServer: false }).find(
      (f) => f.rel === "editor-menus.ts",
    );
    const body = blankSourceComments(file!.source);
    const fn =
      /export function contextActionFailedMessage\([^)]*\)[^{]*\{\s*\n?\s*return ([^;]+);/.exec(
        body,
      )?.[1];
    expect(fn, "the message builder this fence reads").toBeDefined();
    expect(fn, "the seam owns the Editor: prefix, not the message").not.toMatch(/Editor:/);
  });

  it("the stores that hold their own resources all use the one latch", () => {
    for (const rel of [
      "state/context-menu.svelte.ts",
      "state/toolbar.svelte.ts",
      "state/upload.svelte.ts",
      "state/tooltip.svelte.ts",
      "state/panel.svelte.ts",
      "state/copy-flash.svelte.ts",
      "state/hover.ts",
      // `find.svelte.ts` is here because the latch's own docstring names
      // find as one of the three defects it was introduced for: it used
      // `openEpoch` in the latch's place, which guards ONE continuation
      // rather than the entry points, so every exported handler still ran
      // after `destroy()`. Invisible only because `Editor.svelte`
      // tears the instance down before the shell.
      "state/find.svelte.ts",
    ]) {
      storeRequiresLatch(rel, { withLatch: true });
    }
  });
});

describe("FormShell hands both rows the same Escape handler", () => {
  /**
   * BOTH comment syntaxes: a `.svelte` file's prose is mostly in HTML comments,
   * and one of them quotes the very expression this fence bans, because
   * explaining WHY a form stopped building the handler is worth a paragraph. A
   * reader that counted prose would report the fix as the offence, so the
   * instrument has to read the construct.
   * See docs/details/editor-audit-lessons.md.
   */
  const code = (source: string) =>
    blankSourceComments(source).replace(/<!--[\s\S]*?-->/g, (b) => b.replace(/[^\n]/g, " "));

  /**
   * `FormShell` listens once for the whole form. A form that built its own handler would still work,
   * so no behavioural test would see the second copy.
   */
  it("has exactly one construction site", () => {
    const files = walkModule([".ts", ".svelte"], { includeServer: false });
    const callers: string[] = [];
    for (const { rel, source } of files) {
      // The definition constructs none.
      if (rel === "panel-focus.ts") continue;
      if (/escapeToClose\s*\(/.test(code(source))) callers.push(rel);
    }
    expect(callers, "only the shell builds an Escape handler").toEqual([
      "components/FormShell.svelte",
    ]);
  });
});

/**
 * The two epoch guards — the supersede ticket for the shared link form and for
 * the find bar — both REFUSE their pending continuation at teardown, by bumping
 * the counter rather than by depending on a flag some other function clears.
 *
 * Also a SHAPE fence: bumping the epoch in `destroy()` has NO observable
 * consequence today, because `destroy()` also clears `link.open`, and the
 * continuation's `if (!link.open)` check catches it. A behavioural test is
 * green with or without the bump — verified by mutation.
 *
 * So the bump is a decoupling, not a fix: it removes a dependency of "this form
 * may not focus itself after teardown" on the field list of a function that has
 * nothing to do with focus. That is only worth having if it is pinned, because
 * the next edit to `closeSubordinateForms` is exactly when it would silently stop
 * mattering and nobody would notice it was gone.
 */
describe("an epoch guard is bumped on teardown, not left to a flag someone else clears", () => {
  function destroyBodyOf(rel: string): string {
    const file = walkModule([".ts"], { includeServer: false }).find((f) => f.rel === rel);
    expect(file, `${rel} is walked`).toBeTruthy();
    return blankSourceComments(file!.source);
  }

  it("find's destroy() bumps openEpoch", () => {
    const body = destroyBodyOf("state/find.svelte.ts");
    expect(body).toMatch(/\bopenEpoch\+\+\s*;/);
  });

  it("the link form's teardown bumps linkFormEpoch", () => {
    // The link form's state — and the epoch with it — lives in its own
    // store, so the fence reads THAT file. The bump is in `beginTeardown`,
    // which is the verb the bubble's own teardown calls FIRST.
    const body = destroyBodyOf("state/link-form.svelte.ts");
    expect(body).toMatch(/\blinkFormEpoch\+\+\s*;/);
    // The POSITIVE half, so the fence above cannot be satisfied by an
    // increment somewhere unrelated in the file — the teardown is the only
    // place that may take one, and `openLinkForm` is the only other writer.
    // Both SPELLINGS count: `++linkFormEpoch` (a ticket taken) and
    // `linkFormEpoch++` (an invalidation), because a reader checking one
    // form would miss the other.
    const writes = [...body.matchAll(/(?:\+\+linkFormEpoch\b|\blinkFormEpoch\+\+)/g)];
    expect(writes, "linkFormEpoch is written in exactly two places").toHaveLength(2);
    expect(body, "one bump is in openLinkForm, one in the teardown").toMatch(
      /const epoch = \+\+linkFormEpoch;[\s\S]*function beginTeardown[\s\S]*?linkFormEpoch\+\+;/,
    );
  });
});
