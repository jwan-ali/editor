import { describe, expect, it } from 'vitest';
import {
	buildLanguageOptions,
	compareLanguageLabels,
	GROUP_OF,
	GROUP_ORDER,
	type LangGroup
} from './code-languages';

// The `common` bundle ids (superset of what the editor actually loads)
// plus the three ops-y grammars registered individually in
// code-block-highlight.ts — enough to exercise every code path.
const LOADED = [
	'plaintext',
	'c',
	'cpp',
	'csharp',
	'java',
	'python',
	'javascript',
	'typescript',
	'css',
	'xml',
	'json',
	'yaml',
	'sql',
	'bash',
	'shell',
	'dockerfile',
	'powershell',
	'nginx',
	'diff',
	'ini',
	'makefile',
	'markdown',
	'graphql',
	'protobuf',
	'zig'
];

describe('buildLanguageOptions', () => {
	it('labels catalogued ids with friendly names', () => {
		const options = buildLanguageOptions(LOADED);
		const cpp = options.find((o) => o.value === 'cpp');
		const csharp = options.find((o) => o.value === 'csharp');
		expect(cpp?.label).toBe('C++');
		expect(csharp?.label).toBe('C#');
	});

	it('includes every loaded grammar exactly once', () => {
		const options = buildLanguageOptions(LOADED);
		const values = options.map((o) => o.value);
		expect(new Set(values).size).toBe(values.length);
		for (const id of LOADED) expect(values).toContain(id);
	});

	it('groups options under the curated headers', () => {
		const options = buildLanguageOptions(LOADED);
		const groups = new Set(options.map((o) => o.group));
		expect(groups).toContain('General');
		expect(groups).toContain('Web');
		expect(groups).toContain('Data');
		expect(groups).toContain('Ops');
		// at least one option per group
		for (const g of ['General', 'Web', 'Data', 'Ops'] as const) {
			expect(options.filter((o) => o.group === g).length).toBeGreaterThan(0);
		}
	});

	it('emits group members contiguously so optgroup building is a single pass', () => {
		const options = buildLanguageOptions(LOADED);
		// each group's indices must be consecutive
		const indices = new Map<string, number[]>();
		options.forEach(({ group }, i) => indices.set(group, [...(indices.get(group) ?? []), i]));
		for (const [, idx] of indices) {
			expect(idx[idx.length - 1] - idx[0] + 1).toBe(idx.length);
		}
	});

	it('keeps unknown loaded grammars visible under Other, sorted', () => {
		// 'aardvark'/'zzz-custom' are not in the catalog; 'zig' is (General).
		const options = buildLanguageOptions([...LOADED, 'zzz-custom', 'aardvark']);
		const other = options.filter((o) => o.group === 'Other');
		expect(other.map((o) => o.value)).toEqual(['aardvark', 'zzz-custom']);
	});

	it('ignores catalog ids whose grammar is not loaded', () => {
		const options = buildLanguageOptions(['plaintext']);
		expect(options.map((o) => o.value)).toEqual(['plaintext']);
	});

	it('handles an empty grammar list', () => {
		expect(buildLanguageOptions([])).toEqual([]);
	});

	describe('compareLanguageLabels', () => {
		it('orders case- and accent-insensitively', () => {
			// Shared by the catalog's "Other" bucket and the menu's group
			// buckets, so the two orderings cannot drift — that is the reason it
			// is exported at all.
			expect(compareLanguageLabels('AppleScript', 'applescript')).toBe(0);
			expect(compareLanguageLabels('Café', 'cafe')).toBe(0);
			expect(compareLanguageLabels('a', 'B')).toBeLessThan(0);
			expect(compareLanguageLabels('B', 'a')).toBeGreaterThan(0);
		});

		it('is a total order over a mixed-case set', () => {
			const sorted = ['ada', 'C', 'bash', 'Zebra'].sort(compareLanguageLabels);
			expect(sorted).toEqual(['ada', 'bash', 'C', 'Zebra']);
		});
	});

	describe('GROUP_ORDER', () => {
		it('ends with Other, so an ungrouped grammar is never lost', () => {
			// The menu renders headers in this order; anything outside it would
			// have no header at all.
			expect(GROUP_ORDER[GROUP_ORDER.length - 1]).toBe('Other');
			expect(new Set(GROUP_ORDER).size).toBe(GROUP_ORDER.length);
		});

		it('lists EVERY group the catalog actually uses', () => {
			// The missing half of the two-way `LABELS ↔ GROUP_OF` fence above.
			// `buildLanguageOptions` iterates `GROUP_ORDER`, so a group added to
			// `GROUP_OF` and forgotten here is not a compile error and not a
			// missing row: its ids fall into the trailing "Other" bucket. That is
			// exactly the silent relocation the constant's own comment claimed to
			// prevent, and it shipped because the comment was the only thing
			// standing in for the check.
			//
			// Asserted here as well as warned in DEV, because a DEV warning is
			// invisible in a test run that does not assert on `console.warn`.
			const used = new Set(Object.values(GROUP_OF));
			expect(GROUP_ORDER).toEqual(expect.arrayContaining([...used]));
			// And the converse: a listed group nobody uses renders as an empty
			// header in the menu.
			for (const group of GROUP_ORDER) {
				if (group === 'Other') continue;
				expect(used.has(group as LangGroup), `${group} is in GROUP_ORDER but unused`).toBe(true);
			}
		});
	});
});

/**
 * A grammar id that collides with `Object.prototype` must not resolve through
 * the prototype chain.
 *
 * `LABELS` and `GROUP_OF` are bare object literals typed `Record<string, …>`,
 * so TypeScript cannot flag a miss and `LABELS[id] ?? id` presumes one reads as
 * `undefined`. It does not: `LABELS['constructor']` is a FUNCTION, and
 * `LABELS['__proto__']` is `Object.prototype` — so a host that registered a
 * grammar under such an id (the module's own docstring calls `lowlight`
 * registration a supported extension point) got a `LanguageOption.label` that
 * is not a string, which then reached `localeCompare` and the rendered row.
 *
 * The DEV coverage fence used `in`, so it read a prototype key as PRESENT in
 * the other table and never warned about the collision — the one instrument
 * that would have surfaced it was silent for exactly this shape.
 */
describe('catalog lookups do not resolve through Object.prototype', () => {
	it('a prototype-named grammar falls back to its own id, as a string', () => {
		for (const id of ['constructor', 'toString', 'valueOf', 'hasOwnProperty', '__proto__']) {
			const rows = buildLanguageOptions([id]);
			const row = rows.find((r) => r.value === id);
			expect(row, `${id} stays visible under "Other"`).toBeTruthy();
			expect(typeof row!.label, `${id}'s label is a string`).toBe('string');
			expect(row!.label, `${id} labels itself`).toBe(id);
			// The other half of the property: it must be usable as a string.
			expect(() => compareLanguageLabels(row!.label, 'x')).not.toThrow();
		}
	});

	it('a real label still wins over the fallback', () => {
		// Non-vacuity: `Object.hasOwn` must not be so eager that it ignores the
		// catalog. `bash` is in both tables.
		const row = buildLanguageOptions(['bash']).find((r) => r.value === 'bash');
		expect(row?.label).not.toBe('bash');
		expect(typeof row?.label).toBe('string');
	});

	it('a catalogue language is unaffected', () => {
		// The ordinary path, so the fix is shown narrow.
		const row = buildLanguageOptions(['javascript']).find((r) => r.value === 'javascript');
		expect(row?.label).toBe('JavaScript');
	});
});
