// Shared image upload for the editor — single code path for toolbar, paste,
// drop and the slash palette (previously duplicated in Editor.svelte and
// slash-command.svelte.ts).

import { MAX_IMAGE_BYTES, IMAGE_UPLOAD_URL } from './constants';

export type UploadResult = { url: string } | { error: string };

/** Open a native file picker and resolve with the chosen image file, or null on cancel. */
export function pickImageFile(accept = 'image/*'): Promise<File | null> {
	return new Promise((resolve) => {
		const input = document.createElement('input');
		input.type = 'file';
		input.accept = accept;
		input.style.display = 'none';
		input.addEventListener('change', () => {
			input.remove();
			resolve(input.files?.[0] ?? null);
		});
		input.addEventListener('cancel', () => input.remove());
		document.body.appendChild(input);
		input.click();
	});
}

/** Upload an image file and return the inserted URL or an error message. */
export async function uploadImageFile(file: File): Promise<UploadResult> {
	if (!file.type.startsWith('image/')) return { error: '' };
	if (file.size > MAX_IMAGE_BYTES) return { error: 'Image too large. Maximum 5 MB.' };
	try {
		const fd = new FormData();
		fd.set('image', file);
		const res = await fetch(IMAGE_UPLOAD_URL, { method: 'POST', body: fd });
		if (!res.ok) {
			const body = (await res.json().catch(() => null)) as { message?: string } | null;
			return { error: body?.message ?? 'Image upload failed.' };
		}
		const { url } = (await res.json()) as { url: string };
		return { url };
	} catch {
		return { error: 'Image upload failed.' };
	}
}
