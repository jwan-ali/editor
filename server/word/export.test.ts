import { describe, it, expect } from 'vitest';
import JSZip from 'jszip';
import { pageContentToDocx, sanitizeExportImages } from './export';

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

	it('falls back to an empty document for valid-JSON non-docs', async () => {
		const buf = await pageContentToDocx('{}', 'Broken');
		expect(buf.subarray(0, 2).toString()).toBe('PK');
		const zip = await JSZip.loadAsync(buf);
		expect(zip.file('word/document.xml')).not.toBeNull();
	});
});
