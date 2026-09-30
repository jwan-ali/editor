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
 * That is the 16th pass's class — a fence that cannot fail because it does not
 * see the code — and it was already in the module, in `menu-dom.test.ts`. The
 * 19th pass copied the idiom into three more fences before noticing, which is
 * the 13th pass's class one level down.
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
 * with a known comment grammar. `COMMENT_GRAMMAR` below states the assumption
 * the constraint buys, and {@link blockCommentCountsBalance} is what keeps that
 * assumption from being folklore.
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

/** The module's block-comment grammar, stated as the thing it is. */
export const COMMENT_GRAMMAR = 'line-leading' as const;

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
 * by length. Hence {@link blankBlock}, spelled as a separate function: the
 * newline-preserving version is the one call site should use.
 */
export function blankComments(source: string): string {
	return source.replace(/^[^\S\n]*\/\*[\s\S]*?\*\/[^\S\n]*$/gm, (block) => blankBlock(block));
}

/** Replace every non-newline character with a space. */
export function blankBlock(text: string): string {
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
 *    that silently narrows its own input is the 16th pass's class one level up
 *    from the blanker that fixed the same thing.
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
 * A third fence that needs it is then a one-word change to a named list rather
 * than a fourth `walk` closure.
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
			// The tests are module source too — a fence that skipped them would
			// stop noticing a banned construct the moment someone wrote a
			// helper that spelled it.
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
 * The fences that read this module's source, and whether each scans `server/`.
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
	'components/a11y.test.ts': { includeServer: true },
	'doc-listeners.test.ts': { includeServer: true },
	'menu-dom.test.ts': { includeServer: true },
	'panel-focus.test.ts': { includeServer: true },
	'placement.test.ts': { includeServer: false },
	'roving.test.ts': { includeServer: true },
	'state/defer.test.ts': { includeServer: true },
	'surface.test.ts': { includeServer: false }
} as const satisfies Record<string, { includeServer: boolean }>;
