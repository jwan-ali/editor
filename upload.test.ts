/**
 * @vitest-environment jsdom
 */
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { uploadImageFile } from './upload';

describe('uploadImageFile', () => {
	let origFetch: typeof fetch;

	beforeEach(() => {
		origFetch = globalThis.fetch;
	});
	afterEach(() => {
		globalThis.fetch = origFetch;
		vi.restoreAllMocks();
	});

	it('rejects non-image types', async () => {
		const file = new File(['hi'], 'a.txt', { type: 'text/plain' });
		await expect(uploadImageFile(file, '/api/kb/images')).resolves.toEqual({
			error: 'Only image files can be uploaded.'
		});
	});

	it('rejects oversized files', async () => {
		const big = new File([new Uint8Array(6 * 1024 * 1024)], 'big.png', { type: 'image/png' });
		await expect(uploadImageFile(big, '/api/kb/images')).resolves.toEqual({
			error: expect.stringContaining('5 MB')
		});
	});

	it('returns url on success', async () => {
		globalThis.fetch = vi
			.fn()
			.mockResolvedValue({ ok: true, json: async () => ({ url: '/uploads/x.png' }) } as Response);
		const file = new File([new Uint8Array(10)], 'x.png', { type: 'image/png' });
		await expect(uploadImageFile(file, '/api/kb/images')).resolves.toEqual({
			url: '/uploads/x.png'
		});
	});

	it('returns error message from server on failure', async () => {
		globalThis.fetch = vi
			.fn()
			.mockResolvedValue({ ok: false, json: async () => ({ message: 'too big' }) } as Response);
		const file = new File([new Uint8Array(10)], 'x.png', { type: 'image/png' });
		const res = await uploadImageFile(file, '/api/kb/images');
		expect(res).toEqual({ error: 'too big' });
	});

	it('returns generic error on network failure', async () => {
		globalThis.fetch = vi.fn().mockRejectedValue(new Error('net'));
		const file = new File([new Uint8Array(10)], 'x.png', { type: 'image/png' });
		await expect(uploadImageFile(file, '/api/kb/images')).resolves.toEqual({
			error: 'Image upload failed.'
		});
	});

	it('returns config error when no upload url is supplied', async () => {
		const file = new File([new Uint8Array(10)], 'x.png', { type: 'image/png' });
		await expect(uploadImageFile(file, '')).resolves.toEqual({
			error: expect.stringContaining('not configured')
		});
	});
});
