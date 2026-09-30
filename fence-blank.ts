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
