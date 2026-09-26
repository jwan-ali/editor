/**
 * @vitest-environment jsdom
 */
import { describe, expect, it } from 'vitest';
import { SAFE_PROTOCOLS } from './constants';
import { SafeLink } from './safe-link';
import { normalizeUrl } from './link-url';
import { generateHTML } from '@tiptap/html';
import { createImportExtensions } from './extensions';

describe('SAFE_PROTOCOLS pin', () => {
	// Mirror of @tiptap/extension-link's default `protocols` (not exported
	// upstream). Pinned so a tiptap upgrade that adds a protocol surfaces here:
	// markdown links using it would be stripped until this list matches.
	// Re-check upstream on every tiptap bump.
	it('matches the upstream Link default set', () => {
		expect([...SAFE_PROTOCOLS]).toEqual([
			'http',
			'https',
			'ftp',
			'ftps',
			'mailto',
			'tel',
			'callto',
			'sms',
			'cid',
			'xmpp'
		]);
	});

	it('stays aligned with normalizeUrl (accepted URLs are never stripped)', () => {
		for (const protocol of SAFE_PROTOCOLS) {
			expect(normalizeUrl(`${protocol}:example.com`)).toBe(`${protocol}:example.com`);
		}
	});
});

describe('SafeLink.renderMarkdown', () => {
	it('escapes destinations and titles without changing their meaning', () => {
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const render = (SafeLink as any).config.renderMarkdown;
		const helpers = { renderChildren: () => 'Docs' };
		// The parens must be percent-encoded: `[D](<…a(b)>)` terminates the
		// destination early and parses as a different target, so leaving them
		// literal silently rewrites the link on a markdown round-trip.
		expect(
			render({ attrs: { href: 'https://example.com/a(b)', title: 'A "quoted" title' } }, helpers)
		).toBe('[Docs](<https://example.com/a%28b%29> "A \\"quoted\\" title")');
	});

	it('coerces a non-string title instead of throwing', () => {
		// The Link mark declares `title` with no attribute type, so
		// ProseMirror never coerces it and the stored-content validator only
		// checks `href`. A numeric title must not break every markdown render
		// for the whole document.
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const render = (SafeLink as any).config.renderMarkdown;
		const helpers = { renderChildren: () => 'Docs' };
		expect(() =>
			render({ attrs: { href: 'https://example.com', title: 123 } }, helpers)
		).not.toThrow();
		expect(render({ attrs: { href: 'https://example.com', title: 123 } }, helpers)).toBe(
			'[Docs](<https://example.com> "123")'
		);
	});
});

describe('SafeLink.parseMarkdown', () => {
	const parseInline = (tokens: unknown) => ({ inlined: tokens });
	const applyMark = (mark: string, content: unknown, attrs: unknown) => ({ mark, content, attrs });
	const helpers = { parseInline, applyMark } as never;
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	const parse = (href: string) => (SafeLink as any).config.parseMarkdown({ href }, helpers);

	it('keeps allowlisted protocols as links', () => {
		expect(parse('https://example.com')).toMatchObject({ mark: 'link' });
		expect(parse('mailto:a@b.com')).toMatchObject({ mark: 'link' });
	});

	it('keeps file: links (non-executable; round-trips typed file: URLs)', () => {
		expect(parse('file:///C:/x.pdf')).toMatchObject({ mark: 'link' });
	});

	it('strips javascript: (incl. whitespace-obfuscated) to plain text', () => {
		expect(parse('javascript:alert(1)')).toMatchObject({ inlined: [] });
		expect(parse('java script:alert(1)')).toMatchObject({ inlined: [] });
		expect(parse('JaVaScRiPt:alert(1)')).toMatchObject({ inlined: [] });
	});

	it('strips data:/vbscript:/blob: and C0-prefixed schemes', () => {
		for (const bad of [
			'data:text/html,x',
			'vbscript:msgbox(1)',
			'blob:https://example.com/x',
			'\x01javascript:alert(1)',
			'  javascript:alert(1)'
		]) {
			expect(parse(bad)).toMatchObject({ inlined: [] });
		}
	});

	it('keeps relative URLs and anchors as links', () => {
		expect(parse('#section')).toMatchObject({ mark: 'link' });
		expect(parse('/kb/page')).toMatchObject({ mark: 'link' });
		expect(parse('docs/my page')).toMatchObject({
			mark: 'link',
			attrs: { href: 'docs/my page' }
		});
	});

	it('keeps schemeless loopback as links, normalized to http (parity with normalizeUrl)', () => {
		for (const raw of ['localhost:3000/kb/page', '127.0.0.1:4000', '[::1]:4000/x', 'localhost']) {
			const out = parse(raw);
			expect(out).toMatchObject({ mark: 'link' });
			expect(out.attrs.href).toBe(`http://${raw}`);
			expect(normalizeUrl(raw)).toBe(`http://${raw}`);
		}
	});

	it('drops whitespace/control-only destinations instead of storing them', () => {
		expect(parse('   ')).toMatchObject({ inlined: [] });
		expect(parse('\x00\x01 ')).toMatchObject({ inlined: [] });
	});

	it('renders allowlisted file links with their href', async () => {
		const html = generateHTML(
			{
				type: 'doc',
				content: [
					{
						type: 'paragraph',
						content: [
							{
								type: 'text',
								text: 'file',
								marks: [{ type: 'link', attrs: { href: 'file:///tmp/x' } }]
							}
						]
					}
				]
			},
			await createImportExtensions()
		);
		expect(html).toContain('href="file:///tmp/x"');
	});
	it('disables click-to-open while editing (selects instead of navigating)', () => {
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		expect((SafeLink as any).options.openOnClick).toBe('whenNotEditable');
	});
});
