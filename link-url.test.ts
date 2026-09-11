import { describe, expect, it } from 'vitest';
import { normalizeUrl } from './link-url';

describe('normalizeUrl', () => {
	it('leaves absolute http/https URLs untouched', () => {
		expect(normalizeUrl('https://example.com')).toBe('https://example.com');
		expect(normalizeUrl('http://example.com/x?y=1#z')).toBe('http://example.com/x?y=1#z');
	});

	it('leaves other known schemes untouched', () => {
		expect(normalizeUrl('mailto:a@b.com')).toBe('mailto:a@b.com');
		expect(normalizeUrl('tel:+123456')).toBe('tel:+123456');
		expect(normalizeUrl('ftp://files.example.com')).toBe('ftp://files.example.com');
		expect(normalizeUrl('file:///C:/doc.pdf')).toBe('file:///C:/doc.pdf');
	});

	it('prepends https:// to bare domains', () => {
		expect(normalizeUrl('weblars.com')).toBe('https://weblars.com');
		expect(normalizeUrl('www.weblars.com/kb/page')).toBe('https://www.weblars.com/kb/page');
		expect(normalizeUrl('example.co.uk/about#team')).toBe('https://example.co.uk/about#team');
	});

	it('prepends mailto: to email shapes', () => {
		expect(normalizeUrl('info@weblars.com')).toBe('mailto:info@weblars.com');
	});

	it('keeps site-relative paths and anchors intact', () => {
		expect(normalizeUrl('/kb/page')).toBe('/kb/page');
		expect(normalizeUrl('../up/page')).toBe('../up/page');
		expect(normalizeUrl('./sibling')).toBe('./sibling');
		expect(normalizeUrl('#section')).toBe('#section');
	});

	it('trims whitespace and treats empty as remove', () => {
		expect(normalizeUrl('  https://example.com  ')).toBe('https://example.com');
		expect(normalizeUrl('')).toBe('');
		expect(normalizeUrl('   ')).toBe('');
		expect(normalizeUrl(null)).toBe('');
	});

	it('passes through single words that are not domains (intranet paths etc.)', () => {
		expect(normalizeUrl('intranet')).toBe('intranet');
	});
});
