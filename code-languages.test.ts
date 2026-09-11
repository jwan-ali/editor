import { describe, expect, it } from 'vitest';
import { buildLanguageOptions } from './code-languages';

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
});
