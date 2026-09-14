// Shared image upload for the editor — single code path for toolbar, paste,
// drop and the slash palette (previously duplicated in Editor.svelte and
// slash-command.svelte.ts).

import type { Editor } from '@tiptap/core';
import { MAX_IMAGE_BYTES } from './constants';

export type UploadResult = { url: string } | { error: string };

/**
 * Open a native file picker and resolve with the chosen image file, or null
 * on cancel. `container` is where the transient input is mounted — pass the
 * host's container when the page runs inside a shadow root or a webview
 * shell, or the picker input would land outside it (defaults to body).
 */
export function pickImageFile(
	accept = 'image/*',
	container?: HTMLElement | DocumentFragment
): Promise<File | null> {
	if (typeof document === 'undefined') return Promise.resolve(null);
	const target = container ?? document.body;
	if (!target) return Promise.resolve(null);
	return new Promise((resolve) => {
		const input = document.createElement('input');
		input.type = 'file';
		input.accept = accept;
		input.style.display = 'none';
		let settled = false;
		const settle = (file: File | null) => {
			if (settled) return;
			settled = true;
			clearTimeout(fallbackTimer);
			window.removeEventListener('focus', onWindowFocus);
			input.remove();
			resolve(file);
		}; // Safari and older WebKit never fire `cancel`; without a fallback the
		// promise hangs and the hidden input leaks. `{once:true}` would discard
		// the listener after the first focus (which the browser fires when the
		// picker opens), so the actual cancel — which may be a second focus —
		// would be missed. Keep the listener until settlement.
		const onWindowFocus = () => {
			// Give the `change` handler a tick to settle first.
			setTimeout(() => {
				if (!settled && (!input.files || input.files.length === 0)) settle(null);
			}, 300);
		};
		const fallbackTimer = setTimeout(() => {
			if (!settled && (!input.files || input.files.length === 0)) settle(null);
		}, 2000);
		input.addEventListener('change', () => settle(input.files?.[0] ?? null));
		input.addEventListener('cancel', () => settle(null));
		window.addEventListener('focus', onWindowFocus);
		target.appendChild(input);
		input.click();
	});
}

/** Upload an image file and return the inserted URL or an error message.
 * `url` must be supplied by the host (no portable default). Passing an
 * empty string is treated as "not configured" by the editor's wrapper — this
 * function validates instead so a ported consumer calling it directly fails
 * loudly rather than POSTing to the current page. */
export async function uploadImageFile(file: File, uploadUrl: string): Promise<UploadResult> {
	if (!uploadUrl)
		return { error: 'Image upload not configured — provide uploadUrl or uploadImage.' };
	if (!file.type.startsWith('image/')) return { error: 'Only image files can be uploaded.' };
	if (file.size > MAX_IMAGE_BYTES) return { error: 'Image too large. Maximum 5 MB.' };
	try {
		const fd = new FormData();
		fd.set('image', file);
		const res = await fetch(uploadUrl, { method: 'POST', body: fd });
		if (!res.ok) {
			const body = (await res.json().catch(() => null)) as { message?: string } | null;
			return { error: body?.message ?? 'Image upload failed.' };
		}
		const { url: returnedUrl } = (await res.json()) as { url: string };
		return { url: returnedUrl };
	} catch {
		return { error: 'Image upload failed.' };
	}
}

/**
 * Upload `file` and insert the resulting image at the caret. Shared core of
 * the editor's toolbar/paste/drop path and the slash palette's Image item —
 * both wrap it with their own status/spinner glue. Upload failures are routed
 * to `onError`; a rejected non-image file (empty message) stays silent.
 */
export async function uploadAndInsertImage(
	editor: Editor,
	file: File,
	upload: (file: File) => Promise<UploadResult>,
	onError: (message: string) => void
): Promise<boolean> {
	const result = await upload(file);
	if ('error' in result) {
		if (result.error) onError(result.error);
		return false;
	}
	editor.chain().focus().setImage({ src: result.url, alt: file.name }).run();
	return true;
}
