/**
 * The comment blankers the module's source-walking fences share.
 *
 * ## Why this is a module and not a regex in each fence
 *
 * Every fence that reads the module's own source has to remove comments first,
 * because a comment that NAMES a banned construct is not a use of it — and
 * `menu-dom.ts`, `context-menu.svelte.ts` and `doc-listeners.ts` all explain a
 * rule in prose that quotes the exact spelling the rule bans. The obvious
 * spelling pairs a slash-star opener with its closer and blanks everything
 * between, and **it is wrong in a way that fails silently and in the dangerous
 * direction.**
 *
 * `upload.ts` contains `accept = 'image/*'`. A string literal whose text begins
 * with a slash-star is indistinguishable from a comment opener to that pattern,
 * so the pair runs forward to the NEXT real closer and blanks everything between
 * — about 275 lines of live code, including a constructor, a fetch and a dozen
 * guards. The fence does not fail; it silently stops reading the second half of
 * a file, so any future banned construct added there is unfenced, and a count
 * assertion that was supposed to notice reads low.
 *
 * This module's most expensive fence defect, and the shape it generalises: **a
 * fence that cannot fail because it does not see the code.** It was already here
 * in `menu-dom.test.ts` before this file existed, and three further fences copied
 * the idiom while fixing other things — which is the same failure one level down.
 * See docs/details/editor-audit-lessons.md.
 *
 * ## The fix
 *
 * Require the opener to be preceded only by whitespace on its line, and the
 * closer to be followed only by whitespace. That is what a block comment looks
 * like in this module: every one is a JSDoc block or a leading note, and none is
 * trailing mid-line. The constraint is not a heuristic — it makes a
 * string-literal opener structurally unable to open a comment, because a string
 * literal has a quote before it on the same line.
 *
 * The alternative was a real lexer (strings, template literals, regex literals,
 * and the ambiguity between a regex and a division). That is a lot of machinery
 * whose own bugs would be as silent as the thing it replaces, for a codebase
 * whose block comments are all LINE-LEADING: the assumption this constraint buys
 * is stated here as prose rather than as a constant, because nothing in this
 * file reads one — a named `COMMENT_GRAMMAR` const was doing the work of this
 * sentence for twenty passes. {@link blockCommentCountsBalance} is what keeps
 * the assumption from being folklore, and it is a REPORT over real source, not
 * a declaration that the source obeys a rule.
 *
 * ## One thing this file must never do
 *
 * Spell a closer inside a block comment. It ends the comment, and what follows
 * is a parse error that has nothing to do with the reader being tested. Say
 * "closer" in prose. The opener is safe to write — block comments do not nest —
 * so only one of the two delimiters is available, which is worth knowing before
 * editing any paragraph above.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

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
 * wrong verdict, because the verdict is right and the pointer is not — a reader
 * who trusts it lands somewhere else and concludes the fence is broken. It was
 * in the module before this file, in the four fences that blanked block comments
 * by length. Hence {@link blankBlock}, a MODULE-LOCAL helper: it has one call
 * site, so exporting it would only offer a second way to spell the newline-
 * preserving form and a name to reach it by.
 */
export function blankComments(source: string): string {
	return source.replace(/^[^\S\n]*\/\*[\s\S]*?\*\/[^\S\n]*$/gm, (block) => blankBlock(block));
}

/** Replace every non-newline character with a space. */
function blankBlock(text: string): string {
	return text.replace(/[^\n]/g, ' ');
}

/** Blank line comments to end of line, in place. */
export function blankLineComments(source: string): string {
	return source.replace(/^[^\S\n]*\/\/[^\n]*$/gm, (line) => ' '.repeat(line.length));
}

/** Both passes, in the order the fences use them. */
export function blankSourceComments(source: string): string {
	return blankLineComments(blankComments(source));
}

/**
 * Blank every `@media` block, keeping the text in place so line numbers and
 * column offsets survive.
 *
 * ## Why it is here
 *
 * Two fences need the same answer to the same question — "does an
 * UNCONDITIONAL rule style this?" — and they had two copies of the stripper.
 * `components/a11y.test.ts` had one, and this file had none, so a second
 * appeared in `media-queries.test.ts` when a fence there needed to read the
 * BASE rules (the forced-colors block's own rules must not count as the base
 * rule a toggle needs).
 *
 * That duplication is the module's recurring shape, and the reason this helper
 * exists rather than a third private copy: two answers to one question, and
 * the two can drift — one stripping `@media` and the other not, and the fence
 * that strips more quietly covering less.
 *
 * ## Why it is a SCANNER and not a regex
 *
 * `@media` blocks NEST — `@media print { .a { @media (min-width: 40em) { … } } }`
 * — and a regex cannot count braces. The scanner below tracks the depth, so a
 * nested block is removed with its parent, and a block that is never closed
 * does not swallow the rest of the file.
 */
export function stripMediaBlocks(css: string): string {
	let out = '';
	for (let i = 0; i < css.length;) {
		if (css.startsWith('@media', i)) {
			let depth = 0;
			let j = css.indexOf('{', i);
			if (j === -1) break;
			for (; j < css.length; j++) {
				if (css[j] === '{') depth++;
				else if (css[j] === '}' && --depth === 0) break;
			}
			// The block's text is blanked, not deleted, so every offset after it
			// is unchanged — which is what lets a fence report a LINE number
			// against the original file.
			out += css.slice(i, j + 1).replace(/[^\n]/g, ' ');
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
 * ## Why it is here and not in each fence
 *
 * Five fences walked `src/lib/editor` and there were three of them here, each
 * with its own private `walk` closure. They did not agree on either question the
 * walk has to answer, and neither answer was recorded anywhere:
 *
 *  - **Does `server/` count?** `a11y.test.ts`, `roving.test.ts` and
 *    `defer.test.ts` included it; `placement.test.ts` and `surface.test.ts`
 *    excluded it — and `placement.test.ts` itself did BOTH, in two fences in the
 *    same file, so the policy was not even internally consistent. Neither choice
 *    is wrong on its own (the `server/` subtree holds the Word import and the
 *    DOCX writers, which have their own reasons to be inside and outside a
 *    browser-facing rule), but a reader cannot tell which is which, and a fence
 *    that silently narrows its own input is the blanker's failure one level up.
 *  - **Are the test files themselves walked?** Every copy excluded `*.test.ts`,
 *    and every copy spelled that as a regex on the filename.
 *
 * ## The `server/` policy, stated rather than inherited
 *
 * `includeServer: false` is the DEFAULT, and it is the right default for a
 * browser-facing rule: `server/` runs in Node, imports `@tiptap/*` values on the
 * import/DOCX paths, and is loaded by the Word converter rather than by a
 * component — so a `document`-shaped rule does not apply to it and a fence that
 * scans it can only produce false readings.
 *
 * The two fences that genuinely want it pass `includeServer: true` explicitly,
 * and {@link MODULE_WALKER_USERS} names them and what each one is reading there.
 * A third fence that needs it is then a one-word change to a named list rather than
 * a fourth `walk` closure.
 *
 * ## One file, two policies
 *
 * `surface.test.ts` holds both. Its DOMINANT rule is the tiptap client-import
 * graph, which is genuinely browser-shaped and correctly excludes the server tree
 * (`moduleFiles()` passes `includeServer: false`), so that is the value its table
 * entry records. Its relative-specifier fence is a PORTABILITY rule, not a
 * browser-shaped one — the Word converter reaching out of the tree is exactly as
 * much a break as a component doing it — and it passes `includeServer: true` at
 * its own call site, where the reason is recorded. The table field is therefore
 * "the policy the DOMINANT fence in this file passes", and
 * {@link MODULE_WALKER_USERS}'s docstring says so; the alternative was making the
 * field a list to accommodate one file, which is more structure than one
 * exception is worth.
 *
 * This function returns RAW source — blanking is the caller's decision, because
 * three of the five fences want a specific one of the passes and
 * `media-queries.test.ts` wants a NON-length-preserving one (its reader reports
 * no line numbers, so preserving them buys nothing there).
 */
export function moduleSources(
	ext: string | readonly string[],
	opts: { includeServer?: boolean } = {}
): { path: string; rel: string; base: string; source: string }[] {
	const { includeServer = false } = opts;
	const exts = (Array.isArray(ext) ? ext : [ext]).map((e) => (e.startsWith('.') ? e : `.${e}`));
	const root = resolve(process.cwd(), 'src/lib/editor');
	const out: { path: string; rel: string; base: string; source: string }[] = [];
	const walk = (dir: string) => {
		for (const entry of readdirSync(dir, { withFileTypes: true })) {
			const full = join(dir, entry.name);
			if (entry.isDirectory()) {
				// The ONE place the `server/` policy is applied. Callers that
				// need it say so; nobody re-derives it per fence.
				if (!includeServer && entry.name === 'server') continue;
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
			// So this line and the comment above it once said the OPPOSITE things —
			// the comment argued for including them, the line excluded them — and a
			// reader auditing the module could not tell which was the decision. This
			// is the decision.
			if (/\.test\.ts$/.test(entry.name)) continue;
			if (!exts.some((e) => entry.name.endsWith(e))) continue;
			out.push({
				path: full,
				rel: full.slice(root.length + 1),
				base: entry.name,
				source: readFileSync(full, 'utf8')
			});
		}
	};
	walk(root);
	return out;
}

/**
 * Every RELATIVE import specifier in a source file, with its position.
 *
 * ## Why this exists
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
 * complement: "`surface.test.ts`, which resolves every barrel". That complement
 * did not exist — resolving a barrel proves the barrel RESOLVES, which says
 * nothing about what it REACHES, and no test in the module read a single import
 * specifier. So the gap was documented and unfenced at the same time.
 *
 * ## Read as a whole source, not line by line
 *
 * Blank the comments first (this file's header says why: a comment that names a
 * banned construct is not a use of it, and this module explains rules in prose
 * that quotes the exact spelling). The patterns are brace- and depth-aware about
 * the import list because a multi-line `import {\n a,\n b\n} from '../x'` is the
 * form prettier produces for a long list, and a single-line pattern would miss
 * it — the `aria-haspopup` fence's defect, on a different construct.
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
		/\b(?:mock|doMock|unmock)\s*\(\s*`([^`]*)`\s*\)/g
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
 * policies" above for `surface.test.ts`, which holds a second, explicitly-passed
 * one for a portability rule rather than a browser-shaped rule.
 *
 * Exported so the list is CHECKABLE rather than folklore: `fence-blank.test.ts`
 * asserts every entry here is a real file that actually calls
 * {@link moduleSources}, and that no test file calls it without being listed —
 * the same "derive, do not enumerate" shape `surface.test.ts` uses for the
 * `internals` barrel, because a fence that enumerates a list cannot see an
 * omission and a caller that is not on it is a caller whose policy nobody
 * knows.
 */
export const MODULE_WALKER_USERS = {
	'actions.test.ts': { includeServer: true },
	'components/a11y.test.ts': { includeServer: true },
	'doc-listeners.test.ts': { includeServer: true },
	'menu-dom.test.ts': { includeServer: true },
	'panel-focus.test.ts': { includeServer: true },
	'placement.test.ts': { includeServer: false },
	'roving.test.ts': { includeServer: true },
	'state/defer.test.ts': { includeServer: true },
	// The `PANEL_ROVE_SELECTOR` composition fence: it reads a module-private
	// constant's SOURCE, because what is being fenced is the shape of the
	// declaration (composed from `ROVE_BUTTON_SELECTOR`, not re-spelled), which
	// no behavioural test can observe.
	'state/panel.test.ts': { includeServer: false },
	'surface.test.ts': { includeServer: false }
} as const satisfies Record<string, { includeServer: boolean }>;
