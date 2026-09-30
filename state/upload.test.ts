/**
 * @vitest-environment jsdom
 */
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { createUploadState } from './upload.svelte';
import { IMAGE_STATUS_MS } from '../constants';
import { acquireUploadLock, releaseUploadLock } from '../upload-lock';

// The upload UI state extracted from Editor.svelte: status line + spinner +
// picker flow. The editor/upload/picker-mount are injected, so this drives
// the whole lifecycle with stubs — same idiom as the other state tests.

describe('upload state', () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});

	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	function makeState(
		overrides: {
			getEditor?: () => unknown;
			doUpload?: (file: File) => Promise<{ url: string } | { error: string }>;
			getWrapEl?: () => HTMLElement | null | undefined;
		} = {}
	) {
		const upload = vi.fn(
			overrides.doUpload ?? (() => Promise.resolve({ url: '/u.png' }))
		) as unknown as (file: File) => Promise<{ url: string } | { error: string }>;
		const state = createUploadState({
			getEditor: (overrides.getEditor ?? (() => null)) as () => never,
			doUpload: upload,
			getWrapEl: overrides.getWrapEl ?? (() => null)
		});
		return { state, upload };
	}

	it('showImageStatus sets the message and auto-clears it', async () => {
		const { state } = makeState();
		state.showImageStatus('boom');
		expect(state.imageStatus).toBe('boom');
		await vi.advanceTimersByTimeAsync(IMAGE_STATUS_MS);
		expect(state.imageStatus).toBe(null);
	});

	it('a second status resets the auto-clear window (no premature clear)', async () => {
		const { state } = makeState();
		state.showImageStatus('first');
		await vi.advanceTimersByTimeAsync(3000);
		state.showImageStatus('second');
		await vi.advanceTimersByTimeAsync(3000);
		// 3s after the SECOND message: still visible (first timer was cleared).
		expect(state.imageStatus).toBe('second');
		await vi.advanceTimersByTimeAsync(2000);
		expect(state.imageStatus).toBe(null);
	});

	it('destroy stops the auto-clear timer and clears the status (teardown contract)', async () => {
		const { state } = makeState();
		state.showImageStatus('boom');
		state.destroy();
		await vi.advanceTimersByTimeAsync(10_000);
		// The file header calls destroy "the one place that owns the status
		// invariant", so it clears the row rather than leaving a destroyed
		// store reporting a live message (and a populated retry set). The
		// auto-clear timer is gone too — no post-teardown write either way.
		expect(state.imageStatus).toBe(null);
		expect(state.canRetryUpload).toBe(false);
	});

	it('uploadAndInsert sets the spinner while running and routes errors to the status line', async () => {
		let resolveUpload: (r: { error: string }) => void = () => {};
		const { state } = makeState({
			getEditor: () => ({ chain: () => ({ focus: () => ({ run: () => {} }) }) }),
			doUpload: () =>
				new Promise((resolve) => {
					resolveUpload = resolve;
				})
		});
		const file = new File([new Uint8Array(1)], 'x.png', { type: 'image/png' });
		const done = state.uploadAndInsert(file);
		await Promise.resolve();
		expect(state.imageUploading).toBe(true);
		resolveUpload({ error: 'too big' });
		await done;
		expect(state.imageUploading).toBe(false);
		expect(state.imageStatus).toBe('too big');
	});

	it('keeps the spinner active while a picked file uploads', async () => {
		let resolveUpload: (result: { url: string }) => void = () => {};
		const editor = {
			isDestroyed: false,
			chain: () => ({ focus: () => ({ setImage: () => ({ run: () => {} }) }) })
		};
		const { state } = makeState({
			getEditor: () => editor,
			doUpload: () =>
				new Promise((resolve) => {
					resolveUpload = resolve;
				})
		});
		const file = new File([new Uint8Array(1)], 'picked.png', { type: 'image/png' });
		const pending = state.pickImage();
		const input = document.body.querySelector('input[type="file"]');
		expect(input).not.toBeNull();
		Object.defineProperty(input!, 'files', { configurable: true, value: [file] });
		input!.dispatchEvent(new Event('change'));
		await Promise.resolve();
		await Promise.resolve();
		expect(state.imageUploading).toBe(true);
		resolveUpload({ url: '/uploads/picked.png' });
		await pending;
		expect(state.imageUploading).toBe(false);
	});

	it('showImageStatus after destroy is ignored (no post-teardown re-arm)', async () => {
		const { state } = makeState();
		state.destroy();
		state.showImageStatus('late');
		expect(state.imageStatus).toBe(null);
		await vi.advanceTimersByTimeAsync(10_000);
		expect(state.imageStatus).toBe(null);
	});

	it('uploadAndInsert is a no-op without an editor (not yet mounted)', async () => {
		const { state, upload } = makeState();
		await state.uploadAndInsert(new File([new Uint8Array(1)], 'x.png', { type: 'image/png' }));
		expect(upload).not.toHaveBeenCalled();
		expect(state.imageUploading).toBe(false);
	});

	it('destroy aborts a pending pick (unmount with the dialog open releases the input)', async () => {
		// A LIVE editor, not the suite default `() => null`: the subject here is
		// the abort releasing the transient input. It used to run editorless and
		// pass only because the editorless path was a bug — `pickImage` opened the
		// native dialog anyway with a bare `AbortController` and then dropped the
		// file, so "no upload" was true for the wrong reason. With that fixed the
		// editorless case bails before the dialog, which is the next test.
		const editor = { isDestroyed: false };
		const { state, upload } = makeState({ getEditor: () => editor });
		const pending = state.pickImage();
		expect(document.body.querySelector('input[type="file"]')).not.toBeNull();
		state.destroy();
		await pending;
		expect(document.body.querySelector('input[type="file"]')).toBeNull();
		expect(upload).not.toHaveBeenCalled();
	});

	it('pickImage with no live editor never opens the native dialog', async () => {
		// The half the case above could not reach. Opening the OS file browser
		// against a missing editor means the user picks a file and gets no status
		// row, no upload and no explanation — a dialog that cannot do anything is
		// worse than a refusal, because it looks like it worked.
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const { state, upload } = makeState();
		await state.pickImage();
		expect(document.body.querySelector('input[type="file"]')).toBeNull();
		expect(upload).not.toHaveBeenCalled();
		expect(warn).toHaveBeenCalled();
	});

	it('failed upload arms Retry; retry re-attempts the same file', async () => {
		const editor = {
			isDestroyed: false,
			chain: () => ({ focus: () => ({ setImage: () => ({ run: () => {} }) }) })
		};
		let fail = true;
		const { state, upload } = makeState({
			getEditor: () => editor,
			doUpload: () =>
				Promise.resolve(fail ? { error: 'too big' } : { url: '/u.png' }) as Promise<
					{ url: string } | { error: string }
				>
		});
		const file = new File([new Uint8Array(1)], 'x.png', { type: 'image/png' });
		await state.uploadAndInsert(file);
		expect(state.imageStatus).toBe('too big');
		expect(state.canRetryUpload).toBe(true);
		fail = false;
		state.retryUpload();
		// Retry clears the old error synchronously, then re-uploads.
		expect(state.imageStatus).toBe(null);
		await vi.waitFor(() => expect(upload).toHaveBeenCalledTimes(2));
		expect(state.canRetryUpload).toBe(false);
	});

	it('retryable failure persists past the fade window until Retry/Dismiss', async () => {
		const editor = {
			isDestroyed: false,
			chain: () => ({ focus: () => ({ setImage: () => ({ run: () => {} }) }) })
		};
		const { state } = makeState({
			getEditor: () => editor,
			doUpload: () => Promise.resolve({ error: 'too big' })
		});
		const file = new File([new Uint8Array(1)], 'x.png', { type: 'image/png' });
		await state.uploadAndInsert(file);
		expect(state.imageStatus).toBe('too big');
		// Past the transient fade window the row (and its Retry) survives…
		await vi.advanceTimersByTimeAsync(IMAGE_STATUS_MS + 1000);
		expect(state.imageStatus).toBe('too big');
		expect(state.canRetryUpload).toBe(true);
		// …until the user dismisses it.
		state.clearImageStatus();
		expect(state.imageStatus).toBe(null);
		expect(state.canRetryUpload).toBe(false);
	});

	it('clearImageStatus dismisses the error and disarms Retry', async () => {
		const { state } = makeState();
		state.showImageStatus('boom');
		state.clearImageStatus();
		expect(state.imageStatus).toBe(null);
		expect(state.canRetryUpload).toBe(false);
		await vi.advanceTimersByTimeAsync(IMAGE_STATUS_MS);
		expect(state.imageStatus).toBe(null);
	});

	it('batch retry re-attempts every failed file, not just the first', async () => {
		const editor = {
			isDestroyed: false,
			chain: () => ({ focus: () => ({ setImage: () => ({ run: () => {} }) }) })
		};
		const attempts: string[] = [];
		let failNames = new Set(['a.png', 'b.png']);
		const { state } = makeState({
			getEditor: () => editor,
			doUpload: (file: File) => {
				attempts.push(file.name);
				if (failNames.has(file.name)) return Promise.resolve({ error: 'too big' });
				return Promise.resolve({ url: `/${file.name}` });
			}
		});
		const files = ['a.png', 'b.png'].map(
			(name) => new File([new Uint8Array(1)], name, { type: 'image/png' })
		);
		await state.uploadAndInsertFiles(files);
		expect(state.canRetryUpload).toBe(true);
		expect(attempts).toEqual(['a.png', 'b.png']);
		failNames = new Set();
		state.retryUpload();
		await vi.waitFor(() => expect(attempts).toEqual(['a.png', 'b.png', 'a.png', 'b.png']));
		expect(state.canRetryUpload).toBe(false);
	});

	it('a refused Retry keeps the row and the file, instead of dropping both', async () => {
		// The regression: `retryUpload` cleared the status (and with it the
		// failed set) BEFORE the retry was known to be startable, while
		// `uploadAndInsertFiles` has four ways to give up in silence — destroyed,
		// no live editor, lease refused, empty batch. Only the lease reports
		// anything, and it reports about the lock rather than the retry. So a
		// refusal left the user with a message about being busy and NO Retry
		// button for a file they had just asked us to try again.
		const editor = {
			isDestroyed: false,
			chain: () => ({ focus: () => ({ setImage: () => ({ run: () => {} }) }) })
		};
		const { state, upload } = makeState({
			getEditor: () => editor,
			doUpload: () => Promise.resolve({ error: 'too big' })
		});
		await state.uploadAndInsert(new File([new Uint8Array(1)], 'a.png', { type: 'image/png' }));
		expect(state.canRetryUpload).toBe(true);

		// A lease the retry cannot take — the pick phase, which `imageUploading`
		// deliberately excludes so the button is still enabled.
		const controller = acquireUploadLock(editor as never, 'pick')!;
		const attemptsBefore = (upload as unknown as ReturnType<typeof vi.fn>).mock.calls.length;
		state.retryUpload();
		await vi.waitFor(() => expect(state.imageStatus).toContain('picker is already open'));
		expect(
			(upload as unknown as ReturnType<typeof vi.fn>).mock.calls.length,
			'the retry never started'
		).toBe(attemptsBefore);
		// The file is still retryable: the row the user was already looking at
		// survived the refusal, so they can press Retry again.
		expect(state.canRetryUpload).toBe(true);
		releaseUploadLock(editor as never, controller);
	});

	it('a status write from another surface cannot retire a pending retry', async () => {
		// The regression: `showImageStatus` re-armed the fade unconditionally, so
		// any report from a surface holding no lease here (the slash palette's
		// error handler, which `Editor.svelte` routes to this same writer) turned
		// a retryable row back into a fading one. The fired timer ends in
		// `clearImageStatus()`, so 5s later the Retry button AND the file behind
		// it were gone — the user had to re-paste, with no message explaining it.
		// Reachable with no race: a paste fails, then `/image` fails too.
		const editor = {
			isDestroyed: false,
			chain: () => ({ focus: () => ({ setImage: () => ({ run: () => {} }) }) })
		};
		const { state } = makeState({
			getEditor: () => editor,
			doUpload: () => Promise.resolve({ error: 'too big' })
		});
		await state.uploadAndInsert(new File([new Uint8Array(1)], 'a.png', { type: 'image/png' }));
		expect(state.canRetryUpload).toBe(true);

		// The other surface reports. The message is adopted...
		state.showImageStatus('image command failed');
		expect(state.imageStatus).toBe('image command failed');
		// ...but the retry set outlives the row that introduced it.
		vi.advanceTimersByTime(IMAGE_STATUS_MS * 2);
		expect(state.canRetryUpload).toBe(true);
	});

	it('shares the per-editor lock with other upload surfaces', async () => {
		const editor = {
			isDestroyed: false,
			chain: () => ({ focus: () => ({ setImage: () => ({ run: () => {} }) }) })
		};
		const { state, upload } = makeState({ getEditor: () => editor });
		const controller = acquireUploadLock(editor as never, 'pick')!;
		await state.uploadAndInsert(new File([new Uint8Array(1)], 'x.png', { type: 'image/png' }));
		expect(upload).not.toHaveBeenCalled();
		expect(state.imageStatus).toContain('picker is already open');
		releaseUploadLock(editor as never, controller);
	});
});
