/**
 * @vitest-environment jsdom
 */
import { describe, expect, it, vi } from 'vitest';
import { normalizeUrl, openInNewTab } from './link-url';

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

	it('leaves bare filenames verbatim instead of prefixing https', () => {
		expect(normalizeUrl('notes.md')).toBe('notes.md');
		expect(normalizeUrl('report.pdf')).toBe('report.pdf');
		expect(normalizeUrl('photo.JPG')).toBe('photo.JPG');
		// Domains (and domains with paths) still get https.
		expect(normalizeUrl('weblars.com')).toBe('https://weblars.com');
		expect(normalizeUrl('example.com/about')).toBe('https://example.com/about');
	});
});

describe('openInNewTab', () => {
	it('clicks an attached anchor and cleans it up; empty urls are no-ops', () => {
		let connectedAtClick: boolean | null = null;
		const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
			this: HTMLAnchorElement
		) {
			connectedAtClick = this.isConnected;
		});
		try {
			openInNewTab('https://example.com/x');
			expect(click).toHaveBeenCalledTimes(1);
			expect(connectedAtClick).toBe(true);
			expect(document.body.querySelector('a')).toBe(null);
			openInNewTab('');
			openInNewTab(null);
			openInNewTab(undefined);
			expect(click).toHaveBeenCalledTimes(1);
		} finally {
			click.mockRestore();
		}
	});
});
