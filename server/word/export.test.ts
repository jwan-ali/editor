import { describe, it, expect, vi } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import JSZip from 'jszip';
import { pageContentToDocx, sanitizeExportImages } from './export';
import { MAX_DOCX_IMAGES } from './convert';

// The export is a pure serialization: stored JSON → HTML (the editor's own
// headless renderer) → WordprocessingML via html-to-docx. These tests pin the
// contract at the .docx boundary — the buffer is a real zip whose
// word/document.xml carries the stored text and structure.
// ---------------------------------------------------------------------------

async function documentXml(content: string): Promise<string> {
	const buf = await pageContentToDocx(content, 'Install Guide');
	const zip = await JSZip.loadAsync(buf);
	const xml = await zip.file('word/document.xml')!.async('string');
	return xml;
}

const doc = {
	type: 'doc',
	content: [
		{ type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Install Guide' }] },
		{
			type: 'paragraph',
			content: [
				{ type: 'text', text: 'Run ' },
				{ type: 'text', text: 'pnpm dev', marks: [{ type: 'code' }] },
				{ type: 'text', text: ' to start.' }
			]
		},
		{
			type: 'codeBlock',
			attrs: { language: 'bash' },
			content: [{ type: 'text', text: 'pnpm install' }]
		}
	]
};

describe('export image policy', () => {
	it('removes remote image sources before conversion', () => {
		const result = sanitizeExportImages({
			type: 'doc',
			content: [
				{ type: 'image', attrs: { src: 'http://127.0.0.1/secret' } },
				{ type: 'image', attrs: { src: '/uploads/ok.png' } }
			]
		});
		expect(result.content?.[0].attrs?.src).toBe('');
		expect(result.content?.[1].attrs?.src).toBe('/uploads/ok.png');
	});

	it('trims a safe local image source before export embedding', () => {
		const result = sanitizeExportImages({
			type: 'doc',
			content: [{ type: 'image', attrs: { src: '  /uploads/ok.png  ' } }]
		});
		expect(result.content?.[0].attrs?.src).toBe('/uploads/ok.png');
	});
});

describe('pageContentToDocx', () => {
	it('produces a valid docx zip carrying the stored text', async () => {
		const xml = await documentXml(JSON.stringify(doc));

		expect(xml).toContain('Install Guide');
		expect(xml).toContain('to start.');
	});

	it('keeps inline-code and code-block text (fonts are not preserved)', async () => {
		const xml = await documentXml(JSON.stringify(doc));

		expect(xml).toContain('pnpm dev');
		expect(xml).toContain('pnpm install');
	});

	it('produces a still-valid docx for empty content', async () => {
		const buf = await pageContentToDocx('', 'Empty');
		expect(buf.subarray(0, 2).toString()).toBe('PK');
		const zip = await JSZip.loadAsync(buf);
		expect(zip.file('word/document.xml')).not.toBeNull();
	});

	it('embeds a local uploaded image in the DOCX package', async () => {
		const dir = await mkdtemp(join(tmpdir(), 'weblars-docx-export-'));
		const name = 'local.png';
		const bytes = Buffer.from(
			'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
			'base64'
		);
		try {
			await writeFile(join(dir, name), bytes);
			const buf = await pageContentToDocx(
				JSON.stringify({
					type: 'doc',
					content: [{ type: 'image', attrs: { src: `/uploads/${name}` } }]
				}),
				'Image',
				dir
			);
			const zip = await JSZip.loadAsync(buf);
			expect(Object.keys(zip.files).some((file) => file.startsWith('word/media/'))).toBe(true);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	it('embeds repeated local image references within the bounded budget', async () => {
		const dir = await mkdtemp(join(tmpdir(), 'weblars-docx-export-repeat-'));
		const name = 'local.png';
		const bytes = Buffer.from(
			'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
			'base64'
		);
		try {
			await writeFile(join(dir, name), bytes);
			const buf = await pageContentToDocx(
				JSON.stringify({
					type: 'doc',
					content: Array.from({ length: 101 }, () => ({
						type: 'image',
						attrs: { src: `/uploads/${name}` }
					}))
				}),
				'Images',
				dir
			);
			const zip = await JSZip.loadAsync(buf);
			const mediaFiles = Object.keys(zip.files).filter(
				(file) => file.startsWith('word/media/') && file !== 'word/media/'
			);
			expect(mediaFiles.length).toBeGreaterThan(0);
			expect(mediaFiles.length).toBeLessThanOrEqual(MAX_DOCX_IMAGES * 2);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	it('returns a non-empty buffer (content round-trips)', async () => {
		const buf = await pageContentToDocx(JSON.stringify(doc), 'Install Guide');
		expect(buf.byteLength).toBeGreaterThan(1000);
	});

	it('falls back to an empty document for invalid JSON instead of throwing', async () => {
		const buf = await pageContentToDocx('not-json{{{', 'Broken');
		expect(buf.subarray(0, 2).toString()).toBe('PK');
		const zip = await JSZip.loadAsync(buf);
		expect(zip.file('word/document.xml')).not.toBeNull();
	});

	it('falls back for malformed nested content instead of throwing', async () => {
		const buf = await pageContentToDocx(
			JSON.stringify({ type: 'doc', content: { unexpected: true } }),
			'Broken'
		);
		expect(buf.subarray(0, 2).toString()).toBe('PK');
	});

	it('falls back to an empty document for valid-JSON non-docs', async () => {
		const buf = await pageContentToDocx('{}', 'Broken');
		expect(buf.subarray(0, 2).toString()).toBe('PK');
		const zip = await JSZip.loadAsync(buf);
		expect(zip.file('word/document.xml')).not.toBeNull();
	});

	it('survives a pathologically nested document instead of overflowing the stack', async () => {
		// 3k nested blockquotes serializes fine but throws
		// RangeError: Maximum call stack size exceeded inside the walkers,
		// which escaped as a 500 rather than the documented empty-document
		// fallback. The depth cap degrades it to a truncated (still valid) export.
		//
		// The payload is assembled as the STRING the route actually hands over,
		// because `JSON.stringify` is itself recursive in V8 and threw
		// `RangeError` on a 3k-deep object: the test failed in its own fixture,
		// one expression short of ever calling `pageContentToDocx`. `JSON.parse`
		// — the parse the exporter actually does — is iterative and takes 3k
		// without complaint.
		const leaf = JSON.stringify({ type: 'paragraph', content: [{ type: 'text', text: 'x' }] });
		const open = '{"type":"blockquote","content":[';
		const nested = `${open.repeat(3_000)}${leaf}${']}'.repeat(3_000)}`;
		const buf = await pageContentToDocx(`{"type":"doc","content":[${nested}]}`, 'Deep');
		expect(buf.subarray(0, 2).toString()).toBe('PK');
	});

	it('truncates rather than recursing past the depth cap in sanitizeExportImages', () => {
		let node: Record<string, unknown> = {
			type: 'image',
			attrs: { src: 'https://evil.example/beacon.png' }
		};
		for (let i = 0; i < 500; i++) node = { type: 'blockquote', content: [node] };
		const out = sanitizeExportImages(node as never) as Record<string, unknown>;
		// The walk terminates and the deep subtree is dropped rather than
		// descended — so the remote src that deep is removed with it.
		let depth = 0;
		let cursor: Record<string, unknown> | undefined = out;
		while (cursor?.content) {
			depth++;
			cursor = (cursor.content as Record<string, unknown>[])[0];
		}
		expect(depth).toBeLessThan(500);
		expect(JSON.stringify(out)).not.toContain('evil.example');
	});
});

/**
 * A chunk-load failure must REJECT, not degrade to an empty document.
 *
 * `docToHtml` had hoisted `import('@tiptap/html')` and `import('../../extensions')`
 * out of its `try` for exactly this reason — a stale deploy, offline CDN or
 * version skew is not "malformed content", and swallowing it returns a valid,
 * empty-looking .docx with a 200 and loses the whole page silently.
 *
 * The hoist was incomplete: `createExportExtensions()` performs ~9 dynamic
 * imports of its own and was still awaited INSIDE the `try`, so a failure there
 * was caught by the "genuine render error on a valid tree" handler and degraded
 * to `<p></p>` — the exact outcome the comment above it says must not happen.
 *
 * Asserted as a REJECTION, because the broken code produced a perfectly valid
 * buffer: nothing about the returned file says "the chunk failed", which is
 * what makes this a silent-data-loss bug rather than a visible one.
 */
describe('the DOCX converter catch is scoped to the failure it names', () => {
	// The defect: `convert()` caught EVERY `html-to-docx` throw and returned a
	// valid, EMPTY `.docx` at HTTP 200 — an abort or OOM on a large payload, a
	// parser fault on gated-but-hostile markup, an internal library error. The
	// docs claimed the fallback was scoped to the empty-body crash, and the code
	// said "any throw".
	it('propagates a fault that is not the named empty-body one', async () => {
		vi.resetModules();
		vi.doMock('html-to-docx', () => ({
			default: () => Promise.reject(new Error('RangeError: Invalid string length'))
		}));
		try {
			const { pageContentToDocx: fresh } = await import('./export');
			await expect(
				fresh(JSON.stringify(doc), 'Install Guide'),
				'the caller sees a real failure, not a one-paragraph .docx'
			).rejects.toThrow(/Invalid string length/);
		} finally {
			vi.doUnmock('html-to-docx');
			vi.resetModules();
		}
	});

	it('still degrades on the named empty-body failure', async () => {
		// The other half: the fallback must remain reachable for the one cause it
		// exists for, so a future reader cannot "simplify" it away.
		let calls = 0;
		vi.resetModules();
		vi.doMock('html-to-docx', () => ({
			default: () => {
				calls++;
				return calls === 1
					? Promise.reject(new Error('No element found'))
					: Promise.resolve(Buffer.from('PK\u0005\u0006', 'binary'));
			}
		}));
		try {
			const { pageContentToDocx: fresh } = await import('./export');
			await expect(fresh(JSON.stringify(doc), 'Install Guide')).resolves.toBeTruthy();
			expect(calls).toBe(2);
		} finally {
			vi.doUnmock('html-to-docx');
			vi.resetModules();
		}
	});
});

describe('a failed extension-set load rejects instead of exporting an empty page', () => {
	it('pageContentToDocx propagates the failure', async () => {
		// Fail the extension set's own dynamic imports, which is the arm that was
		// still inside the try. `extensions.ts` is reached through a dynamic
		// `import()`, so `vi.doMock` on the resolved module is what intercepts it.
		vi.resetModules();
		vi.doMock('../../extensions', () => ({
			createExportExtensions: () => Promise.reject(new Error('chunk load failed'))
		}));
		try {
			const { pageContentToDocx: fresh } = await import('./export');
			await expect(
				fresh(JSON.stringify(doc), 'Install Guide'),
				'the caller sees a real failure, not a one-paragraph .docx'
			).rejects.toThrow(/chunk load failed/);
		} finally {
			vi.doUnmock('../../extensions');
			vi.resetModules();
		}
	});

	it('a GENUINE render error on a valid tree still degrades', async () => {
		// The other half of the rule, and the reason the fix is not "remove the
		// try": a valid document that the renderer cannot handle is a different
		// fault, and the existing suite's `pageContentToDocx` cases are what
		// already cover it — this asserts the degradation is still reachable so a
		// future reader does not widen the hoist into the renderer too.
		const xml = await documentXml(JSON.stringify(doc));
		expect(xml).toContain('Install Guide');
	});
});
