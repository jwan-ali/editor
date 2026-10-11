import { describe, it, expect, vi, beforeEach } from 'vitest';

// `readFile` is mocked rather than pointed at a real directory so the assertion
// can be an EXACT probe count. The defect this pins is a count of filesystem
// access against a wall-clock guess: `readFile` on a missing file is ~2 µs, so
// 100 000 of them still fits in a time budget and a timing assertion would pass
// on the broken implementation. Counting the calls is the only observation that
// fails on it and not on a slow machine.
//
// Everything else stays real, so the walk that reaches `readFile` is the shipped
// one. `html-to-docx` is stubbed for the same reason: these tests are about how
// many images the walker tried to embed, and running the converter would turn
// each into a second-by-second wait for an answer the walker already decided.
const readFile = vi.hoisted(() => vi.fn());
vi.mock('node:fs/promises', async (importOriginal) => ({
	...(await importOriginal<typeof import('node:fs/promises')>()),
	readFile
}));

const htmlToDocx = vi.hoisted(() => vi.fn(async () => Buffer.from('docx')));
vi.mock('html-to-docx', () => ({ default: htmlToDocx }));

const { pageContentToDocx } = await import('./export');
const { MAX_DOCX_IMAGES } = await import('./convert');

const PNG = Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
	'base64'
);

function imageDoc(count: number): string {
	return JSON.stringify({
		type: 'doc',
		content: Array.from({ length: count }, (_, i) => ({
			type: 'image',
			attrs: { src: `/uploads/missing-${i}.png` }
		}))
	});
}

describe('DOCX export image probe budget', () => {
	beforeEach(() => {
		readFile.mockReset();
		readFile.mockRejectedValue(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }));
		htmlToDocx.mockClear();
	});

	it('caps DISK PROBES when every upload is missing, not just embeds', async () => {
		// The defect: the guard read `budget.count`, which counts EMBEDDED images and
		// so only advances on success. A document whose local uploads are all gone —
		// exactly the "host rewires `uploadsDir`" case `uploads.ts` documents —
		// advanced it zero times, and the guard stopped capping anything. Against
		// `MAX_PAGE_CONTENT_BYTES` (~10 MB) that is ~125k sequential `open()`
		// syscalls for one export request.
		await pageContentToDocx(imageDoc(MAX_DOCX_IMAGES * 20), 'Missing', '/nonexistent');

		expect(readFile).toHaveBeenCalledTimes(MAX_DOCX_IMAGES);
	});

	it('caps DISK PROBES when every file exists but is not a usable image', async () => {
		// The same shape, reached the other way: a file that is present but whose
		// magic bytes do not match its extension caches a negative without advancing
		// the embed count either. So the cap has to be on attempts, not successes,
		// for BOTH "not found" and "found but rejected".
		readFile.mockResolvedValue(Buffer.from('not an image at all'));
		await pageContentToDocx(imageDoc(MAX_DOCX_IMAGES * 20), 'NotImages', '/uploads');

		expect(readFile).toHaveBeenCalledTimes(MAX_DOCX_IMAGES);
	});

	it('still embeds a real image, and reuses one probe for repeated references', async () => {
		readFile.mockResolvedValue(PNG);
		await pageContentToDocx(
			JSON.stringify({
				type: 'doc',
				content: Array.from({ length: 50 }, () => ({
					type: 'image',
					attrs: { src: '/uploads/shared.png' }
				}))
			}),
			'Shared',
			'/uploads'
		);

		// The cache is what makes the budget affordable on the common path: fifty
		// references to one upload is ONE read. So the probe counter cannot be
		// "number of image nodes" either.
		expect(readFile).toHaveBeenCalledTimes(1);
	});

	it('does not probe at all for a remote image, which never embeds', async () => {
		await pageContentToDocx(
			JSON.stringify({
				type: 'doc',
				content: Array.from({ length: 500 }, () => ({
					type: 'image',
					attrs: { src: 'https://example.test/x.png' }
				}))
			}),
			'Remote',
			'/uploads'
		);
		expect(readFile).not.toHaveBeenCalled();
	});
});
