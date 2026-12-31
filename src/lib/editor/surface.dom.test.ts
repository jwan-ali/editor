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
 * The published contract: the exact key set of all three entry points. A removal breaks apps, and a
 * silent widening lets the documented list drift. After an intentional change, update
 * docs/details/editor-public-surface.md too.
 */

/** The documented public surface, from docs/details/editor-public-surface.md § "What the barrel exports". */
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
    // `contextMenuRegistry` is mutable, so it is exported for this repo's tests only and never
    // re-exported.
    expect(readSource(join(__dirname, "index.ts"))).not.toContain("contextMenuRegistry");
  });

  /**
   * No bare `instanceof` against a DOM constructor outside `dom.ts`: it fails silently across
   * realms. THE MUTATION: `event.target instanceof Node` in `code-block-view.svelte.ts`. See
   * docs/details/editor-dom-seams.md.
   */
  it("routes DOM identity checks through the realm-safe accessors", () => {
    // `dom.ts` defines the accessors and quotes the anti-pattern.
    const offenders = walkModule([".ts", ".svelte"])
      .filter((entry) => entry.rel !== "dom.ts")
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
   * A doc path in a comment must exist, so comments are read too. See
   * docs/details/editor-fences.md.
   */
  it("every docs/ path a source comment names exists on disk", () => {
    // The repo's `docs/`, derived from this file's location, not from `cwd`.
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
   * No `:NNN` line pointer in a source or test comment: line numbers go stale. Comments are the
   * input, so they are not blanked. This file is excluded, since it has to spell the shape. See
   * docs/details/editor-fences.md.
   */
  it("no source or test COMMENT points at a bare line number", () => {
    // A JSON property has the same shape as a line pointer, so writers avoid it
    // (docs/details/editor-audit-lessons.md). The test files are walked too.
    const offenders = [
      ...walkModule([".ts", ".svelte"]).flatMap((entry) =>
        bareLinePointers(entry.rel, entry.source),
      ),
      ...testFileSources().flatMap((entry) => bareLinePointers(entry.rel, entry.source)),
    ];
    expect(offenders).toEqual([]);
    // Non-vacuity, on an inline sample.
    expect(
      ["// see `shell.svelte`:806", "// (see 806)", "// at `Toolbar.svelte`:120"].filter((l) =>
        /['"`(]\s*:\d{2,4}\b/.test(l),
      ),
      "the reader stopped seeing a bare line-number pointer",
    ).toHaveLength(2);
    // And a quoted `:NNN` in a test file is caught.
    expect(
      bareLinePointers("some.test.ts", "// see `:806`"),
      "the reader reads test files",
    ).toHaveLength(1);
    // And the walk really reaches the test tree: the exclusion is this ONE
    // file, not the tree.
    const walked = testFileSources().map((entry) => entry.rel);
    expect(walked.length, "the test tree is walked").toBeGreaterThan(1);
    expect(walked, "and other test files are in it").toContain("menu-resolve.test.ts");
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
    // A named failure per export that is `undefined`, which a key-list comparison cannot show.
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
 * No static VALUE import of `@tiptap/*` may be reachable from the eager barrel: the module defers
 * the tiptap graph behind `import()`. `import type` is free.
 *
 * A few files must bind a value, each reached only through a dynamic import (the allow-list below).
 * An allow-list cannot say "nothing reachable from the barrel", so the static graph is walked too.
 */
describe("eager tiptap graph", () => {
  // Module-relative paths: a basename would exempt any file of that name.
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
    // The graph half, with NO allow-list: no file in the barrel's static closure binds a
    // `@tiptap/*` value. A dynamic `import()` is not an edge.
    const offenders: string[] = [];
    for (const rel of staticallyReachableFrom("index.ts")) {
      for (const clause of valueImportClauses(join(__dirname, rel))) {
        offenders.push(`${rel}: ${clause}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("the eager-barrel walk is not vacuous, and it finds the graph it claims to", () => {
    // Non-vacuity: the walk is not empty and reaches `extensions.ts`.
    const reachable = staticallyReachableFrom("index.ts");
    expect(reachable.size).toBeGreaterThan(10);
    expect(reachable.has("mount-editor.ts")).toBe(true);
    // Reached only through a `./dom.js` specifier, so the walk maps those.
    expect(reachable.has("dom.ts")).toBe(true);
    // And it follows static edges only: `mount-editor.ts` reaches the extensions through
    // `import()`.
    expect(reachable.has("extensions.ts")).toBe(false);
  });

  it("no file the eager barrel can reach is on the tiptap-value allow-list", () => {
    // The allow-listed files are unreachable from the barrel, which is what lets both rules hold.
    const reachable = staticallyReachableFrom("index.ts");
    const overlap = [...ALLOWED_STATIC_VALUE_IMPORTS].filter((rel) => reachable.has(rel));
    expect(overlap).toEqual([]);
  });

  it("sees every import form the rule is about, including a bare side-effect one", () => {
    // A side-effect import (`import '@tiptap/pm/view'`) has no `from` and must be enumerated too.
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

/** The client tree only: the Word converter is Node and imports tiptap values on purpose. */
function moduleFiles(): string[] {
  return walkModule([".ts", ".svelte"], { includeServer: false }).map((f) => f.path);
}

/** Derived from this file's location, not from `cwd`. */
const MODULE_ROOT = resolve(import.meta.dirname);
const THIS_FILE = fileURLToPath(import.meta.url);

/** The bare `:NNN` pointers. Comments are read; `file.ext:NNN` is fine, since it names a file. */
function bareLinePointers(rel: string, source: string): string[] {
  return source
    .split("\n")
    .map((line, i) => ({ rel, line: i + 1, text: line }))
    .filter((row) => /['"`(]\s*:\d{2,4}\b/.test(row.text))
    .filter((row) => !/\.[A-Za-z0-9]+\s*:\d+/.test(row.text))
    .map((row) => `${row.rel}:${row.line} → ${row.text.trim()}`);
}

/**
 * The test files, which the walker leaves out. The one exclusion, this file, is derived from its
 * own path.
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
 * Every file reachable from `entry` through STATIC imports, walked over the source: `import …
 * from`, `export … from` and bare `import './x'`. A dynamic `import()` is not an edge, since the
 * deferral rests on it.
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

/** `./x.js` names the source `x.ts`; a directory resolves to its `index.ts`. */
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
  // The side-effect import has no `from`, so it is matched first.
  for (const [, , specifier] of source.matchAll(/(?:^|\n)\s*import\s+(['"])([^'"]+)\1\s*;?/g)) {
    if (specifier!.startsWith("@tiptap/")) out.push(`side-effect import of '${specifier}'`);
  }
  // `import … from '…'` / `export … from '…'`, single- or multi-line.
  const statements = source.matchAll(
    /(?:^|\n)\s*(?:import|export)\s+([\s\S]*?)\s*from\s*['"]([^'"]+)['"]/g,
  );
  for (const [, clause, specifier] of statements) {
    if (!specifier!.startsWith("@tiptap/")) continue;
    // A clause starting with a quote is the side-effect form; letting it through would merge two
    // statements.
    if (/^['"`]/.test(clause!.trim())) continue;
    // Inside braces every specifier must be `type` for the clause to be erased, as with `import
    // type`.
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
 * A relative path must not escape the editor's tree: `../../server/db` reaches the same host code
 * as `$lib/server/db`, past any alias rule. `server/` and the test files are scanned too. See
 * docs/details/editor-fences.md.
 */
describe("every bind:this target in Editor.svelte is $state", () => {
  // THE MUTATION: dropping `$state` from `let containerEl`. A `bind:this` write is then no signal,
  // so the effect that measures and wires the scroll container would never re-arm. A SHAPE fence,
  // since only a compiler warning would show it.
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
      // This file is skipped, since its reader test has to spell the escaping paths. The exclusion
      // is derived from its own path.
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
    // A specifier that resolves to nothing is a typo, and would let the fence above pass.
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
    // A dynamic import with a template literal, and a `vi.mock` specifier.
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
 * No host application's name in the shipped client tree: an extension `name`, for one, is public.
 * Checked against a list of names.
 */
describe("no host application name reaches the client tree", () => {
  // `server/` is excluded, since the Word importer legitimately knows the host's uploads directory.
  const HOST_NAMES = ["weblars"];
  /** Comments of BOTH grammars removed, `<!-- -->` too. */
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
 * The focus reclaim goes through `panel-focus.ts#focusEditor`, which does not scroll. A source
 * fence: the reclaim is reachable only through the upload row, and calling `focusEditor` in a test
 * would not show that the component does.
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

  /** The body of the first `$effect(` that mentions `needle`, brace-matched. */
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

  it("Editor.svelte hands focus back through `focusEditor`, never with a raw .focus()", () => {
    const code = editorScript();
    expect(code).not.toMatch(/\.\s*focus\s*\(\s*\)/);
    expect(code).toMatch(/focusDocument\b.*focusEditor\(liveEditor\(getEditor\(\)\)\)/);
    expect(
      readSource(resolve(import.meta.dirname, "Editor.svelte")),
      "the upload row's buttons use it",
    ).toMatch(/onaction=\{focusDocument\}/);
  });

  it("TableHandles' teardown arm does not read the state it tears down", () => {
    // The teardown call in the `TableHandles` effect is untracked: `clearHandles` reads state that
    // closing the bubble writes. The effect's condition is left unnamed, since it may change.
    const body = effectBodyMentioning(moduleSource("state/table-band.svelte.ts"), "clearHandles");
    expect(body, "the teardown lives in an $effect").not.toBe("");
    expect(body).toContain("untrack(clearHandles)");
    // No tracked mention of either verb may remain.
    const stripped = body.replace(/\buntrack\(\s*clearHandles\s*\)/g, "");
    expect(stripped).not.toContain("clearHandles");
    expect(stripped).not.toContain("dropHandles");
  });

  it("TableHandles' effect closes an open bubble whose band has no buttons", () => {
    // A host that swaps `menus` under an open bubble unmounts it with `openHandle` still set, so an
    // effect guards it. A SHAPE fence, since a live prop swap cannot be driven here.
    const body = effectBodyMentioning(moduleSource("state/table-band.svelte.ts"), "clearHandles");
    expect(body, "the teardown lives in an $effect").not.toBe("");
    expect(body).toMatch(/openHandle\s*&&\s*!\s*bubbleButtons/);
  });

  it("a changed `initialValue` is warned about, from an effect that reads the prop itself", () => {
    // Read inside a DEV guard, the prop would leave the effect with no sources in production.
    expect(editorScript()).toMatch(
      /\$effect\(\(\) => warnOfInitialValue\(props\.initialValue \?\? ''\)\)/,
    );
  });
});

describe("the shortcut label has one spelling", () => {
  it("the neutral shortcut label is spelled in exactly one module", () => {
    // One answer for a shortcut label before the platform is known (`kbShortcut`), scanned for.
    const offenders: string[] = [];
    for (const { rel, source } of walkModule([".ts", ".svelte"], { includeServer: false })) {
      if (rel === "shortcuts.ts") continue;
      const code = blankSourceComments(source).replace(/<!--[\s\S]*?-->/g, (b) =>
        b.replace(/[^\n]/g, " "),
      );
      if (code.includes("'Ctrl+'")) offenders.push(rel);
    }
    expect(offenders).toEqual([]);
    // …and the home still spells it.
    const home = walkModule([".ts"], { includeServer: false }).find(
      (f) => f.rel === "shortcuts.ts",
    );
    expect(home, "shortcuts.ts is walked").toBeTruthy();
    expect(blankSourceComments(home!.source)).toContain("'Ctrl+'");
  });
});

/**
 * Every store with a `destroy()` refuses work afterwards through the shared latch. A SHAPE fence,
 * since most late calls have no observable effect, and those that do (a table inserted, an input
 * focused) throw nothing.
 */
describe("every teardown-owning store in state/ refuses work after destroy()", () => {
  /** A store that exposes `destroy()` and has to refuse behind it. */
  function storeRequiresLatch(rel: string, { withLatch }: { withLatch: boolean }) {
    const file = walkModule([".ts"], { includeServer: false }).find((f) => f.rel === rel);
    expect(file, `${rel} is walked`).toBeTruthy();
    const body = blankSourceComments(file!.source);
    expect(body, `${rel} exposes a destroy()`).toMatch(/\bdestroy\s*\(\s*\)\s*\{/);
    if (withLatch) {
      // The SHARED latch, not a `let destroyed` of each store's own.
      expect(body, `${rel} uses the shared latch`).toMatch(/const\s+latch\s*=\s*createLatch\(\);/);
      expect(body, `${rel} has no re-declared local latch`).not.toMatch(
        /\blet\s+destroyed\s*=\s*(?:false|true)/,
      );
      // And `destroy()` closes it.
      const destroyBody = /destroy\s*\(\s*\)\s*\{([\s\S]*?)\n\t{1,2}\}/.exec(body)?.[1] ?? "";
      expect(destroyBody, `${rel}'s destroy() closes the latch`).toMatch(/\blatch\.close\(\)/);
    }
  }

  /** `shell` needs no latch: it holds nothing and calls its children, which latch themselves. */
  it("table-grid latches, and shell delegates to children that do", () => {
    storeRequiresLatch("state/table-grid.svelte.ts", { withLatch: true });

    const shell = walkModule([".ts"], { includeServer: false }).find(
      (f) => f.rel === "state/shell.ts",
    );
    const shellBody = blankSourceComments(shell!.source);
    // All six by name.
    for (const child of ["tableGrid", "toolbar", "bubble", "tooltip", "find", "panel"]) {
      expect(shellBody, `shell.destroy() disposes ${child}`).toMatch(
        new RegExp(`${child}\\.destroy\\(\\)`),
      );
    }
  });

  /**
   * Every member a store hands out is a getter, a setter that asks the latch,
   * `latch.whileOpen(...)`, or listed here with its reason.
   */
  it.each([
    [
      "state/bubble.svelte.ts",
      {
        link: "a store with a latch of its own",
        imageAlt: "a store with a latch of its own",
        announce: "`live` refuses once it is destroyed",
        focus: "asks the latch itself, on both sides of its `tick()`",
        close: "goes through `setCurrent`, which asks the latch",
        dropDocument: "`close`, and a draft that is already gone",
        onWindowPointerMove: "`hover` has a latch of its own",
        runAction: "needs an open bubble, and there is none",
      },
    ],
    ["state/find.svelte.ts", { panelHooks: "both hooks are wrapped" }],
    [
      "state/link-form.svelte.ts",
      {
        markHref: "reads only",
        resolveDisplayHref: "reads only",
        close: "clears flags, and the bubble's teardown calls it",
        panelHooks: "the close hook is wrapped, the open hook asks the latch",
        forgetDraft: "drops a reference",
      },
    ],
    ["state/image-alt-form.svelte.ts", { close: "clears a flag, in the bubble's teardown too" }],
    ["state/table-grid.svelte.ts", {}],
  ] as [string, Record<string, string>][])(
    "%s guards every member it returns",
    (rel, unguarded) => {
      const file = walkModule([".ts"], { includeServer: false }).find((f) => f.rel === rel);
      const returned = /\n\treturn \{\n([\s\S]*?)\n\t\};/.exec(
        blankSourceComments(file!.source),
      )?.[1];
      expect(returned, `${rel} returns an object`).toBeDefined();
      const members = returned!.split(/\n(?=\t\t[\w$])/).filter((part) => /\S/.test(part));
      expect(members.length, "the members this reads").toBeGreaterThan(5);
      const found: string[] = [];
      for (const member of members) {
        const text = member.trim();
        if (/^get \w+\(/.test(text) || text.startsWith("destroy()")) continue;
        if (/^set \w+\(/.test(text) && text.includes("latch.guard()")) continue;
        if (/^\w+: latch\.whileOpen\(/.test(text)) continue;
        found.push(/^(?:set )?(\w+)/.exec(text)![1]!);
      }
      expect(found.sort()).toEqual(Object.keys(unguarded).sort());
    },
  );

  it("the fault-message builder carries no prefix, because the seam adds it", () => {
    // The prefix is `reportDegradation`'s contract, so the builder carries none.
    const file = walkModule([".ts"], { includeServer: false }).find(
      (f) => f.rel === "menu-actions.ts",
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
      "state/bubble.svelte.ts",
      "state/toolbar.svelte.ts",
      "state/upload.svelte.ts",
      "state/upload-status.svelte.ts",
      "state/tooltip.svelte.ts",
      "state/panel.svelte.ts",
      "state/copy-flash.svelte.ts",
      "state/hover.ts",
      // `find.svelte.ts` too: its `openEpoch` guards one continuation, not the entry points.
      "state/find.svelte.ts",
    ]) {
      storeRequiresLatch(rel, { withLatch: true });
    }
  });
});

describe("FormShell hands both rows the same Escape handler", () => {
  /**
   * Both comment syntaxes removed: an HTML comment may quote the banned expression. See
   * docs/details/editor-audit-lessons.md.
   */
  const code = (source: string) =>
    blankSourceComments(source).replace(/<!--[\s\S]*?-->/g, (b) => b.replace(/[^\n]/g, " "));

  /** A second handler would still work, so no behavioural test would see it. */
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
 * Both epoch guards (the link form's and the find bar's) bump their counter in `destroy()`. A SHAPE
 * fence: `destroy()` also clears `link.open`, which masks a missing bump, so this pins the
 * decoupling.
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

  it("the link form's teardown bumps openEpoch", () => {
    // The link form's state — and the epoch with it — lives in its own
    // store, so the fence reads THAT file.
    const body = destroyBodyOf("state/link-form.svelte.ts");
    expect(body).toMatch(/\bopenEpoch\+\+\s*;/);
    // And the bump is in the teardown: `++openEpoch` takes a ticket, `openEpoch++` invalidates.
    const writes = [...body.matchAll(/(?:\+\+openEpoch\b|\bopenEpoch\+\+)/g)];
    expect(writes, "openEpoch is written in exactly two places").toHaveLength(2);
    expect(body, "one bump is in openForm, one in the teardown").toMatch(
      /const epoch = \+\+openEpoch;[\s\S]*\bdestroy\(\) \{[\s\S]*?openEpoch\+\+;/,
    );
  });
});
