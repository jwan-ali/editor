import { describe, it, expect } from 'vitest';
import JSZip from 'jszip';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
	MAX_DOCX_BYTES,
	MAX_DOCX_CONTENT_BYTES,
	MAX_DOCX_ENTRIES,
	MAX_DOCX_HTML_BYTES,
	MAX_DOCX_IMAGE_BYTES,
	MAX_DOCX_IMAGES,
	MAX_DOCX_UNCOMPRESSED_BYTES,
	WORD_TITLE_MAX,
	assertDocxArchiveSize,
	docxToPageContent,
	sumDocxUncompressedBytes,
	truncateWordTitle,
	type DocxConversionHelpers
} from './convert';
import { pageContentToDocx } from './export';
import { MAX_CONTENT_WALK_DEPTH } from '../../safe-content';
import { MAX_DOCX_EXPORT_BYTES } from './export';
import { sniffImage } from '$lib/server/image-type';
import { htmlToMarkdown } from '$lib/server/html-to-markdown';
import { decodeEntities } from '$lib/server/html-entities';

// The same real host implementations the route passes, so these tests keep
// exercising the true conversion pipeline (sniff → write → turndown → tiptap
// parse). Inlined here rather than a shared file: the module itself must keep
// zero $lib imports (docs/editor.md).
const WORD_HELPERS: DocxConversionHelpers = { sniffImage, htmlToMarkdown, decodeEntities };

// ---------------------------------------------------------------------------
// The Word import converts through the same markdown pipeline as WordPress,
// whose converter and headless tiptap parser have their own suites. These
// tests pin the docx-specific decisions: mammoth reads the fixture, the
// title falls back to the first heading, and embedded images are written to
// the uploads dir with a /uploads/… src rewrite.
// ---------------------------------------------------------------------------

const CONTENT_TYPES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Default Extension="png" ContentType="image/png"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`;

const ROOT_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

function documentRels(count: number): string {
	const rels = Array.from({ length: count }, (_m, i) => {
		const id = i + 1;
		return `<Relationship Id="rIdImg${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image${id}.png"/>`;
	}).join('');
	return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels}</Relationships>`;
}

function drawingXml(relId: string): string {
	return `<w:r><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" distT="0" distB="0"><wp:extent cx="100" cy="100"/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:blipFill><a:blip r:embed="${relId}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"/></pic:blipFill><pic:spPr><a:xfrm/></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
}

/** 1x1 transparent PNG (67 bytes). */
const PNG_BYTES = Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
	'base64'
);

async function buildDocx(documentXml: string, mediaCount = 0): Promise<Buffer> {
	const zip = new JSZip();
	zip.file('[Content_Types].xml', CONTENT_TYPES);
	zip.file('_rels/.rels', ROOT_RELS);
	zip.file('word/document.xml', documentXml);
	if (mediaCount > 0) {
		zip.file('word/_rels/document.xml.rels', documentRels(mediaCount));
		for (let i = 1; i <= mediaCount; i++) {
			zip.file(`word/media/image${i}.png`, PNG_BYTES);
		}
	}
	return zip.generateAsync({ type: 'nodebuffer' });
}

function documentXml(body: string): string {
	return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`;
}

function heading1(text: string): string {
	return `<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
}

function paragraph(text: string): string {
	return `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
}

describe('docxToPageContent', () => {
	it('truncates titles without splitting a surrogate pair', () => {
		const title = '😀'.repeat(WORD_TITLE_MAX + 10);
		const truncated = truncateWordTitle(title);
		expect(Array.from(truncated)).toHaveLength(WORD_TITLE_MAX);
		expect(truncated.endsWith('\ud83d')).toBe(false);
	});

	it('converts a heading + paragraph and derives the title from the first heading', async () => {
		const buf = await buildDocx(documentXml(heading1('Install Guide') + paragraph('Body text.')));
		const result = await docxToPageContent(buf, WORD_HELPERS);

		expect(result.title).toBe('Install Guide');
		expect(result.imagesSaved).toBe(0);

		const doc = JSON.parse(result.content) as {
			content: Array<{
				type: string;
				attrs?: { level?: number };
				content?: Array<{ text?: string }>;
			}>;
		};
		expect(doc.content).toHaveLength(2);
		expect(doc.content[0].type).toBe('heading');
		expect(doc.content[0].attrs?.level).toBe(1);
		expect(doc.content[0].content?.[0].text).toBe('Install Guide');
		expect(doc.content[1].type).toBe('paragraph');
		expect(doc.content[1].content?.[0].text).toBe('Body text.');
	});

	it('returns a null title when the document has no headings', async () => {
		const buf = await buildDocx(documentXml(paragraph('Just prose.')));
		const result = await docxToPageContent(buf, WORD_HELPERS);

		expect(result.title).toBeNull();
		expect(result.content).not.toBe('');
	});

	it('rejects archives with too many entries before conversion', async () => {
		const zip = new JSZip();
		for (let i = 0; i <= MAX_DOCX_ENTRIES; i++) zip.file(`extra-${i}.txt`, 'x');
		const buf = await zip.generateAsync({ type: 'nodebuffer', compression: 'STORE' });
		await expect(docxToPageContent(buf, WORD_HELPERS)).rejects.toThrow('too many entries');
	});

	it('caps the number of images extracted from one document', async () => {
		const dir = await mkdtemp(join(tmpdir(), 'weblars-docx-images-'));
		try {
			const body = Array.from(
				{ length: MAX_DOCX_IMAGES + 1 },
				(_value, index) => `<w:p>${drawingXml(`rIdImg${index + 1}`)}</w:p>`
			).join('');
			const buf = await buildDocx(documentXml(body), MAX_DOCX_IMAGES + 1);
			const result = await docxToPageContent(buf, WORD_HELPERS, dir);
			expect(result.imagesSaved).toBe(MAX_DOCX_IMAGES);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	it('rejects oversized converted Markdown before parsing it', async () => {
		const dir = await mkdtemp(join(tmpdir(), 'weblars-docx-limit-'));
		try {
			const buf = await buildDocx(documentXml(paragraph('Body text.')));
			await expect(
				docxToPageContent(
					buf,
					{ ...WORD_HELPERS, htmlToMarkdown: () => 'x'.repeat(MAX_DOCX_CONTENT_BYTES + 1) },
					dir
				)
			).rejects.toThrow('too large');
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	it('extracts embedded images into the uploads dir and rewrites their src', async () => {
		const dir = await mkdtemp(join(tmpdir(), 'weblars-docx-'));
		try {
			const buf = await buildDocx(
				documentXml(heading1('With Image') + paragraph('See below.') + drawingXml('rIdImg1')),
				1
			);
			const result = await docxToPageContent(buf, WORD_HELPERS, dir);

			expect(result.imagesSaved).toBe(1);

			const files = await readdir(dir);
			expect(files).toHaveLength(1);
			expect(files[0]).toMatch(/^docx-[\da-f]{16}\.png$/);
			expect(await readFile(join(dir, files[0]))).toEqual(PNG_BYTES);

			const doc = JSON.parse(result.content) as {
				content: Array<{
					type: string;
					attrs?: { src?: string };
					content?: Array<{ text?: string }>;
				}>;
			};
			const img = doc.content.find((n) => n.type === 'image');
			expect(img?.attrs?.src).toBe(`/uploads/${files[0]}`);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	it('fails closed when ZIP size metadata is missing', () => {
		expect(sumDocxUncompressedBytes([{ _data: { uncompressedSize: 4 } }])).toBe(4);
		expect(() => sumDocxUncompressedBytes([{}])).toThrow('invalid ZIP size metadata');
		expect(
			sumDocxUncompressedBytes([{ _data: { uncompressedSize: MAX_DOCX_UNCOMPRESSED_BYTES + 1 } }])
		).toBe(MAX_DOCX_UNCOMPRESSED_BYTES + 1);
	});

	it('counts streamed bytes instead of trusting understated ZIP metadata', async () => {
		const listeners = new Map<string, (value?: unknown) => void>();
		const stream: {
			on: (event: string, callback: (value?: unknown) => void) => typeof stream;
			resume: () => typeof stream;
			pause: () => typeof stream;
		} = {
			on(event, callback) {
				listeners.set(event, callback);
				return stream;
			},
			resume() {
				listeners.get('data')?.(new Uint8Array([1, 2, 3, 4, 5]));
				listeners.get('end')?.();
				return stream;
			},
			pause: () => stream
		};
		const entry = { _data: { uncompressedSize: 1 }, internalStream: () => stream };
		await expect(assertDocxArchiveSize([entry], 4)).rejects.toThrow(
			'expands beyond the allowed size'
		);
	});

	it('removes extracted images when conversion fails after mammoth writes them', async () => {
		const dir = await mkdtemp(join(tmpdir(), 'weblars-docx-cleanup-'));
		try {
			const buf = await buildDocx(documentXml(heading1('Cleanup') + drawingXml('rIdImg1')), 1);
			await expect(
				docxToPageContent(
					buf,
					{
						...WORD_HELPERS,
						htmlToMarkdown: () => {
							throw new Error('conversion failed');
						}
					},
					dir
				)
			).rejects.toThrow('conversion failed');
			expect(await readdir(dir)).toHaveLength(0);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	it('rejects a buffer that is not a docx', async () => {
		await expect(
			docxToPageContent(Buffer.from('not a zip at all'), WORD_HELPERS)
		).rejects.toThrow();
	});

	it('yields empty content for an empty body', async () => {
		const buf = await buildDocx(documentXml(''));
		const result = await docxToPageContent(buf, WORD_HELPERS);

		expect(result.title).toBeNull();
		expect(result.content).toBe('');
	});

	describe('byte caps', () => {
		// These are the documented contract, and a silent edit to one would let
		// an import or an export quietly grow without anybody noticing. They are
		// exported *so tests pin them* — this is that test.
		it('pins the import-side caps', () => {
			expect(MAX_DOCX_BYTES).toBe(50 * 1024 * 1024);
			expect(MAX_DOCX_IMAGE_BYTES).toBe(50 * 1024 * 1024);
			expect(MAX_DOCX_CONTENT_BYTES).toBe(10 * 1024 * 1024);
			// The rendered-HTML budget must stay under the output budget, or a
			// large document could pass the HTML check and blow the writer.
			expect(MAX_DOCX_HTML_BYTES).toBe(20 * 1024 * 1024);
			expect(MAX_DOCX_HTML_BYTES).toBeLessThan(MAX_DOCX_EXPORT_BYTES);
			// The preflight uncompressed ceiling bounds the zip bomb the HTML cap
			// never sees.
			expect(MAX_DOCX_UNCOMPRESSED_BYTES).toBe(200 * 1024 * 1024);
			expect(MAX_DOCX_UNCOMPRESSED_BYTES).toBeGreaterThan(MAX_DOCX_BYTES);
		});
	});
});

describe('DOCX export past-cap degradation', () => {
	// `isContentNode` is a SHAPE check and must NOT answer `false` past the cap,
	// which `safeParseContent` turned into `emptyDoc()` — so the truncation arms
	// in `sanitizeExportImages` / `inlineLocalExportImages` could never run for
	// the one case they exist for, and a document nested past the cap exported as
	// a valid, 200-OK, completely EMPTY `.docx` while three docstrings promised
	// the opposite. Measured at the cliff: 19899 bytes with the body token at
	// depth 98, 19782 bytes with nothing at all at depth 99.
	const nest = (depth: number, inner: unknown) => {
		let n = inner;
		for (let i = 0; i < depth; i++) n = { type: 'blockquote', content: [n] };
		return { type: 'doc', content: [n] };
	};
	const TOKEN = 'DEEP-BODY-TOKEN';

	it('truncates rather than vanishing — the policy both docstrings describe', async () => {
		const content = JSON.stringify(
			nest(MAX_CONTENT_WALK_DEPTH + 20, {
				type: 'paragraph',
				content: [{ type: 'text', text: TOKEN }]
			})
		);
		const buf = await pageContentToDocx(content, 'T');
		// Not empty: the outer skeleton survived, so this is a degraded render
		// rather than a wholesale replacement.
		expect(buf.length).toBeGreaterThan(19782);
		// …and the body past the cap is gone, which is the truncation.
		expect(buf.toString('latin1')).not.toContain(TOKEN);
	});

	it('still exports a shallow document in full', async () => {
		const content = JSON.stringify({
			type: 'doc',
			content: [{ type: 'paragraph', content: [{ type: 'text', text: TOKEN }] }]
		});
		expect((await pageContentToDocx(content, 'T')).toString('latin1')).toContain(TOKEN);
	});

	it('still rejects a tree that is not a document at all', async () => {
		// The shape check has to keep doing its job — the cap is the only place
		// it was relaxed, and only for DEPTH, never for shape.
		for (const bad of [{}, { type: 'doc', content: 'nope' }, { type: 'doc', attrs: 5 }]) {
			const buf = await pageContentToDocx(JSON.stringify(bad), 'T');
			expect(buf.length).toBe(19782);
		}
	});
});
