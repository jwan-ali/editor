import { describe, it, expect } from 'vitest';
import { MAX_FILENAME_BYTES, docxContentDisposition, safeFilenameBase } from './filename';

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

	it('never splits a surrogate pair when capping', () => {
		const out = safeFilenameBase('📝'.repeat(80));
		expect([...out].length).toBeLessThanOrEqual(100);
		// A lone surrogate throws here; a well-formed string round-trips.
		expect(() => encodeURIComponent(out)).not.toThrow();
		expect(out).not.toMatch(/�/);
	});

	it('caps by UTF-8 bytes, not chars (CJK/emoji hit the budget sooner)', () => {
		const out = safeFilenameBase('汉'.repeat(80)); // 3 bytes each
		expect(new TextEncoder().encode(out).length).toBeLessThanOrEqual(MAX_FILENAME_BYTES);
		const emoji = safeFilenameBase('📝'.repeat(80)); // 4 bytes each
		expect(new TextEncoder().encode(emoji).length).toBeLessThanOrEqual(MAX_FILENAME_BYTES);
	});

	it('strips leading dots and trailing dots/spaces', () => {
		expect(safeFilenameBase('...secret')).toBe('secret');
		expect(safeFilenameBase('notes...')).toBe('notes');
		expect(safeFilenameBase('...')).toBe('untitled');
	});

	it('prefixes Windows-reserved basenames', () => {
		expect(safeFilenameBase('con')).toBe('_con');
		expect(safeFilenameBase('NUL')).toBe('_NUL');
		expect(safeFilenameBase('com1')).toBe('_com1');
		expect(safeFilenameBase('aux.txt')).toBe('_aux.txt');
		expect(safeFilenameBase('console')).toBe('console');
	});

	it('replaces C0 controls and DEL (header-injection / FS hazard)', () => {
		expect(safeFilenameBase('a\nb')).toBe('a-b');
		expect(safeFilenameBase('a\rb')).toBe('a-b');
		expect(safeFilenameBase('\x00evil')).toBe('evil');
		expect(safeFilenameBase('a\x7fb')).toBe('a-b');
	});
});

describe('docxContentDisposition', () => {
	it('uses an ASCII fallback and UTF-8 filename for non-ASCII titles', () => {
		const value = docxContentDisposition('汉 📝');
		expect(value).toContain('filename="_-_.docx"');
		expect(value).toContain("filename*=UTF-8''");
		expect(() => new Headers({ 'Content-Disposition': value })).not.toThrow();
	});

	it('keeps an ordinary filename in both forms', () => {
		expect(docxContentDisposition('Install Guide')).toBe(
			'attachment; filename="Install-Guide.docx"; filename*=UTF-8\'\'Install-Guide.docx'
		);
	});
});
