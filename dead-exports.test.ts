// The dead-export fence.
//
// `state/defer.ts` carried a `deferOnce` helper for months with ZERO call sites
// — not one, in the module or its tests — while `export-markdown.ts` hand-rolled
// the exact `setTimeout` it existed to wrap. Nothing in the suite could see it:
// `surface.test.ts` pins the PUBLIC names (so an export going missing is red)
// but says nothing about an export nobody reaches for, and `tsc` is content with
// an unused `export`.
//
// So the property asserted here is REFERENCE, not presence: every name a source
// file exports is named somewhere else in the module — another source file, or a
// test. A name that appears only on its own declaration line is dead.
//
// Test files are part of the CORPUS but not of the DECLARATION set, and both
// halves matter: a helper exported for a fence to drive is genuinely alive, and
// a fence's own `expect` must not be able to resurrect the export it inspects.
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { blankSourceComments } from './testing/fence-blank';

const ROOT = resolve(import.meta.dirname);

/** Every `.ts`/`.svelte` file under the module, tests included. */
function walk(dir: string, out: string[] = []): string[] {
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const full = join(dir, entry.name);
		if (entry.isDirectory()) {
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
 * Names exported by `sources` that are referenced exactly once in the whole
 * `corpus` — i.e. only at their own declaration.
 *
 * Comments are blanked before counting, so prose that names a helper (this
 * module explains itself in prose constantly) is not a reference to it. That is
 * the same `blankSourceComments` the import and CSS fences use, for the same
 * reason.
 */
export function deadExports(
	corpus: readonly SourceFile[],
	sources: readonly SourceFile[]
): string[] {
	const counts = new Map<string, number>();
	for (const { source } of corpus) {
		for (const match of source.matchAll(IDENTIFIER)) {
			counts.set(match[0], (counts.get(match[0]) ?? 0) + 1);
		}
	}
	const dead: string[] = [];
	for (const { rel, source } of sources) {
		for (const match of source.matchAll(DECLARATION)) {
			const name = match[1];
			if ((counts.get(name) ?? 0) <= 1) dead.push(`${rel}: ${name}`);
		}
	}
	return dead;
}

/** The corpus and the declaration set, both read from disk. */
function readModule(): { corpus: SourceFile[]; sources: SourceFile[] } {
	const corpus = walk(ROOT).map((path) => ({
		rel: relative(ROOT, path),
		source: blankSourceComments(readFileSync(path, 'utf8'))
	}));
	return { corpus, sources: corpus.filter(({ rel }) => !/\.test\.ts$/.test(rel)) };
}

describe('dead exports', () => {
	it('the rule itself: a name used only at its declaration is dead', () => {
		// A synthetic corpus, so the fence cannot rot into "returns [] always" —
		// an assertion that the module happens to be clean proves nothing about
		// the walker. `live` is referenced from the second file, `gone` is not,
		// and `mentioned` appears only inside a comment (which is blanked).
		const corpus: SourceFile[] = [
			{
				rel: 'a.ts',
				source: blankSourceComments(
					[
						'export const live = 1;',
						'export function gone() {}',
						'export type mentioned = string;',
						'// a comment that names gone and mentioned',
						''
					].join('\n')
				)
			},
			{ rel: 'b.ts', source: 'import { live } from "./a";\nlive;\n' }
		];
		expect(deadExports(corpus, corpus)).toEqual(['a.ts: gone', 'a.ts: mentioned']);
	});

	it('every export in the module is referenced outside its own declaration', () => {
		const { corpus, sources } = readModule();
		expect(deadExports(corpus, sources)).toEqual([]);
	});
});
