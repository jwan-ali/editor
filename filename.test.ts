import { describe, it, expect } from 'vitest';
import { safeFilenameBase } from './filename';

describe('safeFilenameBase', () => {
	it('replaces path-hostile characters with dashes', () => {
		expect(safeFilenameBase('a/b\\c:d*e?f"g<h>i|j')).toBe('a-b-c-d-e-f-g-h-i-j');
	});

	it('collapses whitespace runs and trims', () => {
		expect(safeFilenameBase('  Hello   World  ')).toBe('Hello-World');
	});

	it('falls back to untitled for an empty title', () => {
		expect(safeFilenameBase('')).toBe('untitled');
		expect(safeFilenameBase('   ')).toBe('untitled');
	});

	it('keeps ordinary titles intact', () => {
		expect(safeFilenameBase('Install Guide (v2)')).toBe('Install-Guide-(v2)');
	});

	it('caps the stem length without leaving a trailing dash', () => {
		const out = safeFilenameBase('A very '.repeat(80)); // 560 chars
		expect(out.length).toBeLessThanOrEqual(100);
		expect(out.endsWith('-')).toBe(false);
		expect(out.startsWith('A-very')).toBe(true);
	});
});
