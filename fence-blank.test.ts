/**
 * @vitest-environment jsdom
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
	blankComments,
	blankLineComments,
	blankSourceComments,
	blockCommentCountsBalance,
	moduleSources,
	MODULE_WALKER_USERS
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

// The walker went in for the same reason the blanker did: five fences had five
// private `walk` closures and three of them were the SAME closure with a
// different `server/` answer, so "which files does this fence read" was a
// property of whichever file you were in. The reader's own cases are below; the
// registry's are here, because a registry nothing checks is a list, and a list
// is exactly what cannot see its own fourth entry.
describe('the module walker', () => {
	const ROOT = resolve(process.cwd(), 'src/lib/editor');

	it('finds sources in the client tree and derives a module-relative path', () => {
		const files = moduleSources('.ts');
		const rels = files.map((f) => f.rel);
		// Three files at three different depths, because a walker that only
		// handles a flat directory reads the root and misses the rest — and
		// `state/` is where most of the runes modules live.
		expect(rels).toContain('roving.ts');
		expect(rels).toContain('state/defer.ts');
		expect(rels).toContain('state/form-ids.svelte.ts');
		// `base` is the filename and `path` is absolute — the three names a caller
		// might reach for, all present, so nobody slices a path by hand again.
		const one = files.find((f) => f.rel === 'roving.ts')!;
		expect(one.base).toBe('roving.ts');
		expect(one.path.startsWith(ROOT)).toBe(true);
		expect(one.source).toContain('wrapIndex');
	});

	it('excludes `server/` by default and includes it on request', () => {
		// The policy itself, on the two halves. It was three answers across five
		// fences, and the default was whichever the file being edited happened to
		// have — so adding a fence meant re-deciding a question with no record of
		// the previous decision.
		expect(moduleSources('.ts').some((f) => f.rel.startsWith('server/'))).toBe(false);
		const withServer = moduleSources('.ts', { includeServer: true });
		expect(withServer.some((f) => f.rel.startsWith('server/'))).toBe(true);
		// Opting IN must not narrow anything else — the server tree is additive.
		expect(withServer.length).toBeGreaterThan(moduleSources('.ts').length);
	});

	it('excludes the test files, which are module source but not a rule subject', () => {
		// A fence that scanned its own file would have to police its own fixtures:
		// a test holding a deliberately-wrong literal (there are several, that is
		// what a fixture is) would fail the module's own rule about it.
		expect(moduleSources('.ts').some((f) => f.rel.includes('.test.'))).toBe(false);
	});

	it('accepts one extension or several, with or without the dot', () => {
		// Every call site spelled it `.ts` with the dot, and a caller who wrote
		// `'ts'` would have got a silent empty list — a fence that passes by
		// reading nothing, which is the failure mode this whole file exists for.
		expect(moduleSources('ts')).toHaveLength(moduleSources('.ts').length);
		const both = moduleSources(['.css', '.svelte']);
		expect(both.some((f) => f.rel.endsWith('.css'))).toBe(true);
		expect(both.some((f) => f.rel.endsWith('.svelte'))).toBe(true);
		expect(both.some((f) => f.rel.endsWith('.ts'))).toBe(false);
	});

	it('names every fence that uses it, and nothing that does not', () => {
		// The registry is the record the walkers used to lack, so it is checked in
		// both directions: a listed caller that stopped walking is a stale claim,
		// and — the half that matters — an UNLISTED caller is a fence whose
		// `server/` policy nobody knows. The list is derived from the tree and
		// diffed, for the reason `surface.test.ts` gives for deriving the
		// `internals` barrel: an enumerated list cannot see an omission.
		//
		// This file is excluded from the derivation because it is the registry's
		// OWN test rather than a fence — it calls the walker to test the walker,
		// and its "policy" is deliberately both answers (it asserts each). Naming
		// the exclusion is the point: an unnamed one would be a hole.
		const SELF = 'fence-blank.test.ts';
		const allTestFiles = (dir: string, out: string[] = []): string[] => {
			for (const entry of readdirSync(dir, { withFileTypes: true })) {
				const full = join(dir, entry.name);
				if (entry.isDirectory()) allTestFiles(full, out);
				else if (entry.name.endsWith('.test.ts')) out.push(full.slice(ROOT.length + 1));
			}
			return out;
		};
		const actual = allTestFiles(ROOT)
			.filter((rel) => rel !== SELF)
			.filter((rel) => readFileSync(join(ROOT, rel), 'utf8').includes('moduleSources'))
			.sort();
		expect(actual).toEqual(Object.keys(MODULE_WALKER_USERS).sort());
		expect(actual).not.toContain(SELF);
		// And each entry's declared policy is the one the call site passes, so a
		// reader can trust the table without opening six files.
		for (const [rel, policy] of Object.entries(MODULE_WALKER_USERS)) {
			const src = readFileSync(join(ROOT, rel), 'utf8');
			const expected = policy.includeServer ? 'includeServer: true' : 'includeServer: false';
			expect(src, rel).toContain(expected);
		}
	});
});
