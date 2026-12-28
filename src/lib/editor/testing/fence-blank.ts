/**
 * The comment blankers the module's source-walking fences share: a comment
 * that NAMES a banned construct is not a use of it, so every fence blanks
 * comments before it reads the module's own source.
 *
 * The readers are STRUCTURAL, not a denylist — a block comment's opener must
 * be preceded only by whitespace on its line and its closer only by whitespace
 * after it. **Never spell a closer inside a block comment in this file**: it
 * ends the comment, and what follows is a parse error.
 *
 * See docs/details/editor-testing.md.
 */

import { readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { readSource } from "./read-source";

/**
 * Opener and closer counts must balance, or a reader is running past its own
 * file.
 *
 * It is a REPORT, not a guard: `'image/*'` legitimately contains an opener, so an
 * imbalance means "a pattern here has a string in it" rather than "this file is
 * broken". The honest use is to distrust a count-based assertion about a file
 * that comes back false, which is a decision a caller can make and this cannot.
 */
export function blockCommentCountsBalance(source: string): boolean {
  const opens = (source.match(/\/\*/g) ?? []).length;
  const closes = (source.match(/\*\//g) ?? []).length;
  return opens === closes;
}

/**
 * Blank the source's block comments, preserving length AND newlines so offsets
 * and line numbers stay true.
 *
 * Line-leading only — see the module header for why the obvious pattern is
 * unsafe. `blankLineComments` is a separate pass because a line comment cannot
 * contain a newline, and running one combined pattern over both is how the two
 * get confused about where a comment ends.
 *
 * **Newlines are preserved, and that is not a detail.** The natural blanking is
 * `' '.repeat(match.length)`, and it is wrong: a three-line JSDoc block becomes
 * three lines of spaces, so every line number below it shifts up and every
 * `file:line` the fence reports points at the wrong line. That is worse than a
 * wrong verdict, because the verdict is right and the pointer is not. Hence
 * {@link blankBlock}, a MODULE-LOCAL helper: it has one call site, so exporting
 * it would only offer a second way to spell the newline-preserving form and a
 * name to reach it by.
 */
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
 * Blank every `@media` block, keeping the text in place so line numbers and
 * column offsets survive.
 *
 * Two fences need the same answer to the same question — "does an
 * UNCONDITIONAL rule style this?" — and they had two copies of the stripper.
 * `components/a11y.dom.test.ts` had one, and this file had none, so a second
 * appeared in `media-queries.test.ts` when a fence there needed to read the
 * BASE rules (the forced-colors block's own rules must not count as the base
 * rule a toggle needs).
 *
 * That duplication is the module's recurring shape, and the reason this helper
 * exists rather than a third private copy: two answers to one question, and
 * the two can drift — one stripping `@media` and the other not, and the fence
 * that strips more quietly covering less.
 *
 * **It is a SCANNER and not a regex** because `@media` blocks NEST — a regex
 * cannot count braces. The scanner below tracks the depth, so a nested block is
 * removed with its parent, and a block that is never closed does not swallow the
 * rest of the file.
 */
export function stripMediaBlocks(css: string): string {
  let out = "";
  for (let i = 0; i < css.length;) {
    if (css.startsWith("@media", i)) {
      let depth = 0;
      let j = css.indexOf("{", i);
      if (j === -1) {
        // No `{` — the block never opens. BLANK the rest of the file
        // rather than DROPPING it: the function's contract is that the
        // text stays in place so line numbers and column offsets
        // survive, and `break` deleted the remainder, so every offset
        // below it shifted up and every `file:line` the fence reported
        // pointed at the wrong line.
        out += css.slice(i).replace(/[^\n]/g, " ");
        break;
      }
      for (; j < css.length; j++) {
        if (css[j] === "{") depth++;
        else if (css[j] === "}" && --depth === 0) break;
      }
      // The block's text is blanked, not deleted, so every offset after it
      // is unchanged — which is what lets a fence report a LINE number
      // against the original file.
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
 * The ONE module walker, for the fences that read this module's own source.
 *
 * `includeServer: false` is the DEFAULT, because the rules these fences hold
 * are about what a BROWSER resolves and `server/` never runs one; the two
 * fences that genuinely want it pass `true` explicitly, and
 * `MODULE_WALKER_USERS` names them.
 *
 * The walker excludes `*.test.ts` — a fence asserts a property of the
 * MODULE's source, not of its tests — and returns RAW source, so blanking
 * is the caller's decision. See docs/details/editor-testing.md.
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
      // Test files are EXCLUDED, deliberately, and the reason is that a fence
      // asserts a property of the MODULE's own source — not of its tests. The
      // fences here ban constructs that are legitimate in a test: `no-control-
      // regex` next to a literal control character, a bare `console.*` in a
      // case asserting a report, a `!` assertion next to a shape the test is
      // proving. Walking them would either fail on the harness or force every
      // fence to carry an exemption list, and the second outcome is how a
      // fence stops meaning anything.
      //
      // NOTE: this file is itself outside `*.test.ts` on purpose. The skip
      // below exempts test FILES from the walk; it does not exempt the
      // walkers, so a shared helper has to live somewhere it is not skipped.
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
 * Every RELATIVE import specifier in a source file, with its position.
 *
 * `eslint.config.js` restricts `$lib`, `$app` and `$env` for this module, and
 * `no-restricted-imports` cannot see a dynamic `import()` at all (its visitor
 * list has no `ImportExpression` handler), which is why a separate
 * `no-restricted-syntax` rule on `ImportExpression > Literal` exists. What
 * neither rule can express is a path that is not a restricted ALIAS but escapes
 * the tree anyway: `../../server/db` reaches the same host code as `$lib/server/db`
 * while matching no pattern, and it also dodges Vite's dep optimizer, so it is
 * strictly worse than the alias form rather than equally bad.
 *
 * `docs/editor.md` records this as the fence's "remaining gap" and then asserts a
 * complement: "`surface.dom.test.ts`, which resolves every barrel". That complement
 * did not exist — resolving a barrel proves the barrel RESOLVES, which says
 * nothing about what it REACHES.
 *
 * **Read as a whole source, not line by line.** Blank the comments first (this
 * file's header says why: a comment that names a banned construct is not a use
 * of it, and this module explains rules in prose that quotes the exact
 * spelling). The patterns are brace- and depth-aware about the import list
 * because a multi-line `import {\n a,\n b\n} from '../x'` is the form prettier
 * produces for a long list, and a single-line pattern would miss it.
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
 * The fences that read this module's source, and whether each scans `server/`.
 *
 * The value is the policy the file's DOMINANT fence passes — see "One file, two
 * policies" above for `surface.dom.test.ts`, which holds a second, explicitly-passed
 * one for a portability rule rather than a browser-shaped rule.
 *
 * Exported so the list is CHECKABLE rather than folklore: `fence-blank.dom.test.ts`
 * asserts every entry here is a real file that actually calls
 * {@link moduleSources}, and that no test file calls it without being listed —
 * the same "derive, do not enumerate" shape `surface.dom.test.ts` uses for the
 * `internals` barrel, because a fence that enumerates a list cannot see an
 * omission and a caller that is not on it is a caller whose policy nobody
 * knows.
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
  // The prose-budget ratchet: it walks source to measure it, never to read a
  // construct, so the browser-shaped rules the `server/` policy exists for do
  // not apply to it.
  "prose-budget.test.ts": { includeServer: false },
  "roving.dom.test.ts": { includeServer: true },
  "state/defer.dom.test.ts": { includeServer: true },
  // The `nextFormUid` call-site fence: it reads source, not behaviour.
  "state/form-ids.test.ts": { includeServer: false },
  // The `PANEL_ROVE_SELECTOR` composition fence: it reads a module-private
  // constant's SOURCE, because what is being fenced is the shape of the
  // declaration (composed from `ROVE_BUTTON_SELECTOR`, not re-spelled), which
  // no behavioural test can observe.
  "state/panel.dom.test.ts": { includeServer: false },
  "surface.dom.test.ts": { includeServer: false },
} as const satisfies Record<string, { includeServer: boolean }>;
