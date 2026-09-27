/**
 * @vitest-environment jsdom
 *
 * `safe-content.ts` is the stored-content audit shared by the markdown importer
 * and the KB save validator. Its test lives here rather than beside the callers
 * because the module has no DOM and no tiptap runtime — importing it must stay
 * free of both, and this file is where that is worth asserting.
 */
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
// Type-only: the module under test must stay importable with no tiptap runtime
// (a server `load` and the client extension set both reach it).
import type { JSONContent } from '@tiptap/core';
import {
	hasSafeContentAttributes,
	MAX_CONTENT_WALK_DEPTH,
	SAFE_DATA_IMAGE_RE,
	SAFE_IMAGE_MIME_RE,
	TABLE_ALIGNMENTS,
	TEXT_ALIGNMENTS
} from './safe-content';

const doc = (content: unknown[]): JSONContent => ({ type: 'doc', content }) as JSONContent;

describe('hasSafeContentAttributes', () => {
	it('accepts a plain document', () => {
		expect(hasSafeContentAttributes(doc([{ type: 'paragraph' }]))).toBe(true);
		expect(hasSafeContentAttributes({ type: 'doc' })).toBe(true);
	});

	it('rejects an unsafe link destination at any depth', () => {
		const link = (href: string) => ({
			type: 'text',
			text: 'x',
			marks: [{ type: 'link', attrs: { href } }]
		});
		expect(
			hasSafeContentAttributes(doc([{ type: 'paragraph', content: [link('/kb/page')] }]))
		).toBe(true);
		for (const href of ['javascript:alert(1)', 'data:text/html,<script>', 'vbscript:x']) {
			expect(
				hasSafeContentAttributes(doc([{ type: 'paragraph', content: [link(href)] }])),
				href
			).toBe(false);
		}
		// Nested two levels — the walk is recursive, not just top-down.
		expect(
			hasSafeContentAttributes(
				doc([
					{
						type: 'blockquote',
						content: [{ type: 'paragraph', content: [link('javascript:alert(1)')] }]
					}
				])
			)
		).toBe(false);
	});

	it('rejects an unsafe or missing image source', () => {
		expect(
			hasSafeContentAttributes(doc([{ type: 'image', attrs: { src: '/uploads/a.png' } }]))
		).toBe(true);
		for (const src of ['javascript:alert(1)', 'data:text/html,<script>', '']) {
			expect(hasSafeContentAttributes(doc([{ type: 'image', attrs: { src } }])), src).toBe(false);
		}
		// An image node with no src at all is as unusable as a bad one.
		expect(hasSafeContentAttributes(doc([{ type: 'image', attrs: {} }]))).toBe(false);
	});

	it('gates authored colours and table alignment against the shared allowlists', () => {
		expect(
			hasSafeContentAttributes(
				doc([{ type: 'text', marks: [{ type: 'textStyle', attrs: { color: '#ef4444' } }] }])
			)
		).toBe(true);
		expect(
			hasSafeContentAttributes(
				doc([
					{
						type: 'text',
						marks: [{ type: 'highlight', attrs: { color: 'url(x)' } }]
					}
				])
			)
		).toBe(false);
		expect(hasSafeContentAttributes(doc([{ type: 'tableCell', attrs: { align: 'center' } }]))).toBe(
			true
		);
		// The classic CSS-injection payload: rejected by the allowlist, not by a
		// substring check.
		expect(
			hasSafeContentAttributes(
				doc([{ type: 'tableCell', attrs: { align: 'center; position: fixed' } }])
			)
		).toBe(false);
		// Cells cannot justify; headings/paragraphs can.
		expect(
			hasSafeContentAttributes(doc([{ type: 'tableCell', attrs: { align: 'justify' } }]))
		).toBe(false);
		expect(
			hasSafeContentAttributes(doc([{ type: 'heading', attrs: { textAlign: 'justify' } }]))
		).toBe(true);
		expect(TEXT_ALIGNMENTS.has('justify')).toBe(true);
		expect(TABLE_ALIGNMENTS.has('justify')).toBe(false);
	});

	it('stops descending past the depth cap instead of overflowing the stack', () => {
		// Build a document deeper than the cap, with an unsafe href just past it.
		// Past the cap the subtree is accepted uninspected (the callers
		// schema-validate first), so this must return rather than throw.
		let node: Record<string, unknown> = {
			type: 'paragraph',
			content: [
				{
					type: 'text',
					text: 'x',
					marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }]
				}
			]
		};
		for (let i = 0; i <= MAX_CONTENT_WALK_DEPTH + 5; i++) {
			node = { type: 'blockquote', content: [node] };
		}
		expect(() => hasSafeContentAttributes(doc([node]))).not.toThrow();
		// Just inside the cap the same payload IS caught.
		let shallow: Record<string, unknown> = {
			type: 'paragraph',
			content: [
				{ type: 'text', text: 'x', marks: [{ type: 'link', attrs: { href: 'javascript:x' } }] }
			]
		};
		for (let i = 0; i < 5; i++) shallow = { type: 'blockquote', content: [shallow] };
		expect(hasSafeContentAttributes(doc([shallow]))).toBe(false);
	});
});

describe('inline image formats', () => {
	it('accepts exactly one spelling of each raster format, in both gates', () => {
		for (const ext of ['png', 'jpeg', 'jpg', 'webp']) {
			expect(SAFE_IMAGE_MIME_RE.test(`image/${ext}`), ext).toBe(true);
			expect(SAFE_DATA_IMAGE_RE.test(`data:image/${ext};base64,AA==`), ext).toBe(true);
		}
	});

	it('rejects everything outside the pipeline, including SVG and GIF', () => {
		// The WebLARS pipeline serves only PNG/JPEG/WebP and does not sanitize.
		for (const mime of ['image/svg+xml', 'image/gif', 'image/bmp', 'text/html', 'image/avif']) {
			expect(SAFE_IMAGE_MIME_RE.test(mime), mime).toBe(false);
			expect(SAFE_DATA_IMAGE_RE.test(`data:${mime};base64,AA==`), mime).toBe(false);
		}
	});

	it('is case-insensitive and anchored', () => {
		expect(SAFE_IMAGE_MIME_RE.test('IMAGE/PNG')).toBe(true);
		expect(SAFE_DATA_IMAGE_RE.test('DATA:IMAGE/PNG;BASE64,AA==')).toBe(true);
		// No scheme smuggling through an unanchored match.
		expect(SAFE_IMAGE_MIME_RE.test('text/html;x=image/png')).toBe(false);
		expect(SAFE_DATA_IMAGE_RE.test('x data:image/png;base64,AA==')).toBe(false);
		// The prefix alone is not a data URL — the `;` and metadata are required.
		expect(SAFE_DATA_IMAGE_RE.test('data:image/png')).toBe(false);
	});
});

describe('MAX_CONTENT_WALK_DEPTH', () => {
	it("matches the DOCX exporter's depth cap", async () => {
		// Two depth-capped walkers over the same trees, and the comment in
		// `safe-content.ts` says to keep the NUMBERS aligned (the policies
		// differ deliberately: this one fails closed, the exporter truncates).
		// The number used to be a private literal in the exporter, which this
		// test scraped out of the source text — so the two could still drift,
		// and the comparison operators could too. The exporter now imports the
		// constant, which makes drift impossible; what is left to pin is that
		// it really does import it rather than re-deriving a local.
		// Resolved against the repo root, not `import.meta.url` (which vitest
		// rewrites), and read with a path that works whether the run is from
		// the source tree or a build output dir.
		const source = await readFile(
			resolve(process.cwd(), 'src/lib/editor/server/word/export.ts'),
			'utf8'
		);
		expect(source).toMatch(/MAX_CONTENT_WALK_DEPTH/);
		expect(source).toMatch(/const MAX_CONTENT_DEPTH = MAX_CONTENT_WALK_DEPTH;/);
		// No hard-coded second number to drift from.
		expect(source).not.toMatch(/const MAX_CONTENT_DEPTH = \d+;/);
	});
});
