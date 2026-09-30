/**
 * @vitest-environment jsdom
 */
import { describe, expect, it } from 'vitest';
import {
	blankComments,
	blankLineComments,
	blankSourceComments,
	blockCommentCountsBalance
} from './fence-blank';

// This helper exists because the fences' comment blanker was silently eating
// code, and a reader that stops reading does not announce itself. So the reader
// gets tested the way the 18th pass insisted: each case below is an input that
// broke one of the three implementations the blanker went through.
describe('blankComments', () => {
	it('blanks a JSDoc block without shifting line numbers', () => {
		// The blanking must preserve NEWLINES, not just length. `' '.repeat(n)` is
		// the natural implementation and it turns a three-line JSDoc block into
		// three lines of spaces — so every line below shifts up and a fence that
		// reports `file:line` points a reader at the wrong line while getting the
		// verdict right, which is the worst combination available.
		const source = ['/**', ' * one', ' */', 'const x = 1;'].join('\n');
		const out = blankComments(source);
		expect(out.split('\n')).toHaveLength(4);
		expect(out.split('\n')[3]).toBe('const x = 1;');
		expect(out).not.toContain('one');
	});

	it('keeps a line number pointing at the line it named', () => {
		// The property above, asserted the way a fence consumes it: find a banned
		// construct's line in the ORIGINAL and check the same 1-based index in the
		// blanked copy still holds it.
		const lines = [
			'/**',
			' * a doc comment',
			' */',
			'const banned = 1;',
			'// a line comment',
			'const alsoBanned = 2;'
		];
		const source = lines.join('\n');
		const out = blankSourceComments(source);
		expect(out.split('\n')[3]).toBe('const banned = 1;');
		expect(out.split('\n')[5]).toBe('const alsoBanned = 2;');
		// The reported line numbers are the source's own, which is the contract.
		expect(source.split('\n').findIndex((l) => l.includes('alsoBanned')) + 1).toBe(6);
	});

	it('does NOT let a string literal containing an opener swallow the file', () => {
		// THE regression. `upload.ts:143` is `accept = 'image/*',` — and the naive
		// pattern reads that quote's slash-star as a comment opener, pairs it with
		// the next real closer, and blanks the ~275 lines between. A string literal
		// has a quote before the opener on the same line, which the line-leading
		// constraint rejects, so the opener never becomes a comment.
		const source = [
			"const accept = 'image/*';",
			'/**',
			' * a real comment',
			' */',
			'const requestController = new AbortController();',
			"const other = 'text/*';"
		].join('\n');
		const out = blankComments(source);
		// Both string literals AND the real code survive; only the comment goes.
		expect(out).toContain("'image/*'");
		expect(out).toContain('new AbortController()');
		expect(out).toContain("'text/*'");
		expect(out).not.toContain('a real comment');
		// And the line count is untouched, so the swallow would be visible here too.
		expect(out.split('\n')).toHaveLength(6);
	});

	it('blanks a regex literal carrying an opener', () => {
		// The other construct that can carry one outside a string, and the reason
		// the fix is structural rather than a denylist of known literals.
		const source = ['const re = /\\/\\*/g;', 'const keep = 2;'].join('\n');
		const out = blankComments(source);
		expect(out).toContain('const keep = 2;');
		expect(out.split('\n')).toHaveLength(2);
	});

	it('preserves length and every newline', () => {
		const source = ['/* a */', '// b', '\tconst c = 3;', ''].join('\n');
		const out = blankSourceComments(source);
		expect(out).toHaveLength(source.length);
		expect(out.split('\n')).toHaveLength(source.split('\n').length);
		expect(out.split('\n')[2]).toBe('\tconst c = 3;');
	});
});

describe('blankLineComments', () => {
	it('blanks a line comment but not a // inside a string', () => {
		const source = ['// a note', "const url = 'https://example.test';", 'const b = 1;'].join('\n');
		const out = blankLineComments(source);
		expect(out).not.toContain('a note');
		expect(out).toContain('https://example.test');
		expect(out).toContain('const b = 1;');
	});
});

describe('blockCommentCountsBalance', () => {
	it('agrees on a real file', () => {
		expect(blockCommentCountsBalance('/* a */\n// b\nconst c = 3;')).toBe(true);
	});

	it('reports the upload.ts shape: more openers than closers', () => {
		// The signal that something is wrong, available to a fence that has read a
		// file and got an unexpected count out of it. It is a REPORT, not a guard —
		// `'image/*'` legitimately contains an opener — so the honest use is
		// "this file's opener/closer counts disagree, so do not trust a
		// count-based assertion about it", which is what a caller can decide.
		expect(blockCommentCountsBalance("const a = 'image/*';\n/* b */")).toBe(false);
	});
});
