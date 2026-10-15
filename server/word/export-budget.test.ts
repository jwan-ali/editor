import { describe, it, expect, vi, beforeEach } from 'vitest';

// BOTH `stat` and `readFile` are mocked rather than pointed at a real directory,
// so the assertions can be EXACT counts. The defect this pins is a count of
// filesystem access against a wall-clock guess: `readFile` on a missing file is
// ~2 µs, so 100 000 of them still fits in a time budget and a timing assertion
// would pass on the broken implementation. Counting the calls is the only
// observation that fails on it and not on a slow machine.
//
// They are counted SEPARATELY, and the split is the point. `stat` is the
// per-ATTEMPT work — it bounds how many names the export will touch and, by
// reporting the size, refuses an over-ceiling file WITHOUT reading it. `readFile`
// is the per-CONTENT work, and an export whose images are all missing or all
// rejected must do none of it.
//
// Everything else stays real, so the walk that reaches them is the shipped one.
// `html-to-docx` is stubbed for the same reason: these tests are about how many
// images the walker tried to embed, and running the converter would turn each
// into a second-by-second wait for an answer the walker already decided.
const readFile = vi.hoisted(() => vi.fn());
const stat = vi.hoisted(() => vi.fn());
vi.mock('node:fs/promises', async (importOriginal) => ({
	...(await importOriginal<typeof import('node:fs/promises')>()),
	readFile,
	stat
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
		stat.mockReset();
		readFile.mockRejectedValue(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }));
		stat.mockRejectedValue(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }));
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

		expect(stat).toHaveBeenCalledTimes(MAX_DOCX_IMAGES);
		// A missing file is refused by the stat, so the content read is never
		// attempted at all — the whole point of checking before reading.
		expect(readFile).not.toHaveBeenCalled();
	});

	it('caps DISK PROBES when every file exists but is not a usable image', async () => {
		// The same shape, reached the other way: a file that is present but whose
		// magic bytes do not match its extension caches a negative without advancing
		// the embed count either. So the cap has to be on attempts, not successes,
		// for BOTH "not found" and "found but rejected".
		stat.mockResolvedValue({ size: 16 });
		readFile.mockResolvedValue(Buffer.from('not an image at all'));
		await pageContentToDocx(imageDoc(MAX_DOCX_IMAGES * 20), 'NotImages', '/uploads');

		expect(stat).toHaveBeenCalledTimes(MAX_DOCX_IMAGES);
		expect(readFile).toHaveBeenCalledTimes(MAX_DOCX_IMAGES);
	});

	it('still embeds a real image, and reuses one probe for repeated references', async () => {
		stat.mockResolvedValue({ size: PNG.length });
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
		expect(stat).toHaveBeenCalledTimes(1);
		expect(readFile).toHaveBeenCalledTimes(1);
	});

	it('refuses an over-ceiling file WITHOUT reading it', async () => {
		// `readFile` buffers the WHOLE file, so the `size <= MAX_IMAGE_BYTES`
		// check that used to sit after it meant a multi-GB file in `static/uploads`
		// — an operator-planted one, or one left over from before the upload
		// endpoint capped writes — was fully resident before it could be rejected.
		// A wall-clock assertion cannot see this (a `stat` is ~1 µs and a truncated
		// read is faster), so the observation is that `readFile` never ran.
		stat.mockResolvedValue({ size: 4 * 1024 * 1024 * 1024 });
		await pageContentToDocx(
			JSON.stringify({
				type: 'doc',
				content: [{ type: 'image', attrs: { src: '/uploads/huge.png' } }]
			}),
			'Huge',
			'/uploads'
		);
		expect(stat).toHaveBeenCalledTimes(1);
		expect(readFile, 'an over-ceiling file is refused by its stat').not.toHaveBeenCalled();
	});

	it('bounds the image CACHE in bytes, not only in entries', async () => {
		// `budget.bytes` advances only when an image is EMBEDDED, so it cannot
		// bound what the cache HOLDS: the values are base64 strings, and a document
		// that references many distinct names embeds a subset of them while all of
		// them stayed resident for the whole export. §19's shape — the cap and the
		// work it bounded had drifted apart.
		//
		// Each name is a DISTINCT file at the per-image ceiling, and every one of
		// them would be cached and embeddable, so only the cache's own byte budget
		// can stop the growth. Asserted as cache GROWTH, not as a timing or an
		// embed count: the embed ceiling is `MAX_DOCX_IMAGE_BYTES` too, and the two
		// are different questions.
		const chunk = PNG.length + 1024 * 1024; // ~1 MB
		// `stat().size` and `readFile().length` are the SAME file, so the fixture
		// has to make them agree. It first had `stat` report 1 MB while `readFile`
		// returned the 70-byte PNG, which made the cache's charge (the real byte
		// count) and its reservation (the stat) describe different quantities — and
		// §16 is exactly this: ask what the PRODUCTION dependency does with a
		// value, not only what this module's stub was told to return. Padded after
		// the real PNG magic bytes, so `exportImageMime` still recognises it.
		const big = Buffer.concat([PNG, Buffer.alloc(chunk - PNG.length)]);
		stat.mockResolvedValue({ size: big.length });
		readFile.mockResolvedValue(big);
		const many = Math.ceil((50 * 1024 * 1024) / chunk) + 10;
		await pageContentToDocx(
			JSON.stringify({
				type: 'doc',
				content: Array.from({ length: many }, (_, i) => ({
					type: 'image',
					attrs: { src: `/uploads/img-${i}.png` }
				}))
			}),
			'Many',
			'/uploads'
		);
		// Every name was probed (the probe budget is far from exhausted)…
		expect(stat).toHaveBeenCalledTimes(many);
		// …but past the cache's byte ceiling the export stops READING, which is
		// what stops holding the base64. Counting `readFile` is counting the work.
		expect(readFile.mock.calls.length).toBeLessThan(many);
		expect(readFile.mock.calls.length).toBeGreaterThan(0);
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
		expect(stat).not.toHaveBeenCalled();
		expect(readFile).not.toHaveBeenCalled();
	});
});
