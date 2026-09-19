/**
 * @vitest-environment jsdom
 */
import { describe, expect, it, vi } from 'vitest';
import { isSafeHref, normalizeUrl, openInNewTab } from './link-url';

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

	it('refuses javascript:/data:/vbscript:/blob: URLs (DOM-XSS sink)', () => {
		const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
		try {
			for (const bad of [
				'javascript:alert(1)',
				'  javascript:alert(1)',
				'JAVASCRIPT:alert(1)',
				'\x01javascript:alert(1)',
				'data:text/html,<script>alert(1)</script>',
				'vbscript:msgbox(1)',
				'blob:https://example.com/x'
			]) {
				openInNewTab(bad);
			}
			expect(click).not.toHaveBeenCalled();
		} finally {
			click.mockRestore();
		}
	});

	it('mounts the transient anchor under an explicit container (shadow-root seam)', () => {
		const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
		try {
			const mount = document.createElement('div');
			document.body.append(mount);
			openInNewTab('https://example.com/x', mount);
			expect(click).toHaveBeenCalledTimes(1);
			expect(mount.querySelector('a')).toBe(null); // cleaned up after click
			mount.remove();
		} finally {
			click.mockRestore();
		}
	});
});

describe('isSafeHref', () => {
	it('allows allowlisted schemes, anchors, relative paths and bare domains', () => {
		for (const ok of [
			'https://example.com',
			'mailto:a@b.com',
			'#section',
			'/kb/page',
			'./sibling',
			'../up',
			'file:///C:/doc.pdf',
			'example.com',
			'intranet'
		]) {
			expect(isSafeHref(ok)).toBe(true);
		}
	});

	it('rejects executable schemes case-insensitively and with C0 prefixes', () => {
		for (const bad of [
			'javascript:alert(1)',
			'JAVASCRIPT:alert(1)',
			'\x01javascript:alert(1)',
			'data:text/html,x',
			'vbscript:x',
			'blob:x'
		]) {
			expect(isSafeHref(bad)).toBe(false);
		}
		expect(isSafeHref('')).toBe(false);
		expect(isSafeHref(null)).toBe(false);
	});
});
