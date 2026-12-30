/**
 * For the tests that read the module's own source: they blank its comments first, because naming a
 * banned construct is not using it.
 *
 * A block comment counts only when it has its lines to itself. **Never write the end of one inside
 * a comment here.** See docs/details/editor-testing.md.
 */

import { readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { readSource } from "./read-source";

/**
 * Do the starts and ends of block comments balance? A report and no guard: `'image/*'` contains a
 * start.
 */
export function blockCommentCountsBalance(source: string): boolean {
  const opens = (source.match(/\/\*/g) ?? []).length;
  const closes = (source.match(/\*\//g) ?? []).length;
  return opens === closes;
}

/** Blank the block comments. Newlines stay, so that a reported line number is the right one. */
export function blankComments(source: string): string {
  return source.replace(/^[^\S\n]*\/\*[\s\S]*?\*\/[^\S\n]*$/gm, (block) => blankBlock(block));
}

/** Replace every non-newline character with a space. */
function blankBlock(text: string): string {
  return text.replace(/[^\n]/g, " ");
}

/** Blank line comments to end of line, in place. */
export function blankLineComments(source: string): string {
  return source.replace(/^[^\S\n]*\/\/[^\n]*$/gm, (line) => " ".repeat(line.length));
}

/** Both passes, in the order the fences use them. */
export function blankSourceComments(source: string): string {
  return blankLineComments(blankComments(source));
}

/**
 * Blank every `@media` block, for a test about the unconditional rules. A scanner, because the
 * blocks nest.
 */
export function stripMediaBlocks(css: string): string {
  let out = "";
  for (let i = 0; i < css.length;) {
    if (css.startsWith("@media", i)) {
      let depth = 0;
      let j = css.indexOf("{", i);
      if (j === -1) {
        // It never opens. Blanked too, so that the lines below keep their numbers.
        out += css.slice(i).replace(/[^\n]/g, " ");
        break;
      }
      for (; j < css.length; j++) {
        if (css[j] === "{") depth++;
        else if (css[j] === "}" && --depth === 0) break;
      }
      out += css.slice(i, j + 1).replace(/[^\n]/g, " ");
      i = j + 1;
      continue;
    }
    out += css[i];
    i++;
  }
  return out;
}

/**
 * The module's source files, raw and without the tests. `server/` only on request: most of these
 * rules are about the browser. See docs/details/editor-testing.md.
 */
export function moduleSources(
  ext: string | readonly string[],
  opts: { includeServer?: boolean } = {},
): { path: string; rel: string; base: string; source: string }[] {
  const { includeServer = false } = opts;
  const exts = (Array.isArray(ext) ? ext : [ext]).map((e) => (e.startsWith(".") ? e : `.${e}`));
  const root = resolve(process.cwd(), "src/lib/editor");
  const out: { path: string; rel: string; base: string; source: string }[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        // The ONE place the `server/` policy is applied. Callers that
        // need it say so; nobody re-derives it per fence.
        if (!includeServer && entry.name === "server") continue;
        walk(full);
        continue;
      }
      if (/\.test\.ts$/.test(entry.name)) continue;
      if (!exts.some((e) => entry.name.endsWith(e))) continue;
      out.push({
        path: full,
        rel: full.slice(root.length + 1),
        base: entry.name,
        source: readSource(full),
      });
    }
  };
  walk(root);
  return out;
}

/**
 * Every relative import in a source, with its position, also a dynamic one and one over several
 * lines. It finds the paths out of the module that a rule about aliases misses, such as
 * `../../server/db`. Blank the comments first.
 */
export function* relativeSpecifiers(source: string): Generator<{ spec: string; at: number }> {
  const code = blankSourceComments(source);
  const forms: RegExp[] = [
    // `from '../x'` — the tail of an ImportDeclaration or a re-export.
    /\bfrom\s*(['"])(\.[^'"]*)\1/g,
    // A bare side-effect import: `import '../x.css';`
    /\bimport\s*(['"])(\.[^'"]*)\1/g,
    // A dynamic import, whose specifier may be a template literal.
    /\bimport\s*\(\s*(['"])(\.[^'"]*)\1\s*\)/g,
    /\bimport\s*\(\s*`([^`]*)`\s*\)/g,
    // `vi.mock('../x')` and friends — a specifier that is not an import
    // statement but still binds this file to a path outside the tree.
    /\b(?:mock|doMock|unmock)\s*\(\s*(['"])(\.[^'"]*)\1/g,
    /\b(?:mock|doMock|unmock)\s*\(\s*`([^`]*)`\s*\)/g,
  ];
  for (const re of forms) {
    for (const m of code.matchAll(re)) {
      // Group 2 for the paired forms, group 1 for the bare-template ones.
      yield { spec: (m[2] ?? m[3] ?? m[1]) as string, at: m.index ?? 0 };
    }
  }
}

/**
 * The tests that read the source, and whether they include `server/`. `fence-blank.dom.test.ts`
 * checks that the list is complete.
 */
export const MODULE_WALKER_USERS = {
  "actions.dom.test.ts": { includeServer: true },
  "components/a11y.dom.test.ts": { includeServer: true },
  "Editor.labels.dom.test.ts": { includeServer: false },
  "doc-listeners.dom.test.ts": { includeServer: true },
  "escape-claim.test.ts": { includeServer: false },
  "menu-dom.dom.test.ts": { includeServer: true },
  "panel-focus.dom.test.ts": { includeServer: true },
  "media-queries.test.ts": { includeServer: false },
  "placement.dom.test.ts": { includeServer: false },
  "prose-budget.test.ts": { includeServer: false },
  "roving.dom.test.ts": { includeServer: true },
  "state/defer.dom.test.ts": { includeServer: true },
  "state/panel.dom.test.ts": { includeServer: false },
  "surface.dom.test.ts": { includeServer: false },
} as const satisfies Record<string, { includeServer: boolean }>;
