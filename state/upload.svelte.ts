// Image upload UI state — the status line + spinner glue that used to live
// inline in Editor.svelte (pickImage/uploadAndInsert/showImageStatus). Same
// injected-getter idiom as the other state modules: testable without a
// mounted editor, while the shared upload core stays in ../upload.
//
// Owning the status timer here (not in the component) makes the teardown
// contract explicit: `destroy()` is the one place that clears it, so a status
// set by an upload that resolves after unmount cannot re-arm the timer
// against a destroyed component.

import type { Editor } from '@tiptap/core';
import { pickImageFile, uploadAndInsertImage, type UploadResult } from '../upload';
import { IMAGE_STATUS_MS } from '../constants';

export function createUploadState(opts: {
	/** Lazily read: the instance only exists after the tiptap chunk loads. */
	getEditor: () => Editor | null;
	/** The host's upload path (`uploadImage` or the uploadUrl uploader). */
	doUpload: (file: File) => Promise<UploadResult>;
	/** Where the transient file input mounts (shadow-root-safe anchor). */
	getWrapEl: () => HTMLElement | null | undefined;
}) {
	let imageStatus = $state<string | null>(null);
	let imageUploading = $state(false);
	let statusTimer: ReturnType<typeof setTimeout> | undefined;
	let destroyed = false;
	// Abort for a pending native picker: unmounting with the dialog open
	// releases its input + listeners instead of waiting out the ceiling timer.
	let pickAbort: AbortController | null = null;

	function showImageStatus(message: string) {
		if (destroyed) return;
		imageStatus = message;
		clearTimeout(statusTimer);
		statusTimer = setTimeout(() => {
			statusTimer = undefined;
			imageStatus = null;
		}, IMAGE_STATUS_MS);
	}

	/** Toolbar picker → upload → insert at the caret. */
	async function pickImage() {
		pickAbort?.abort();
		const controller = new AbortController();
		pickAbort = controller;
		let file: File | null;
		try {
			file = await pickImageFile('image/*', opts.getWrapEl() ?? undefined, controller.signal);
		} finally {
			if (pickAbort === controller) pickAbort = null;
		}
		if (destroyed) return;
		if (file) await uploadAndInsert(file);
	}

	/** Paste/drop/toolbar shared insert path (spinner + status routing). */
	let activeUploads = 0;
	async function uploadAndInsert(file: File) {
		if (destroyed) return;
		const editor = opts.getEditor();
		if (!editor || destroyed || editor.isDestroyed) return;
		activeUploads++;
		imageUploading = true;
		try {
			await uploadAndInsertImage(editor, file, opts.doUpload, showImageStatus);
		} finally {
			activeUploads = Math.max(0, activeUploads - 1);
			// Always settle the spinner — including after destroy — so an
			// overlapping pair cannot flicker it off early and a teardown
			// mid-flight cannot leave it stuck on.
			if (activeUploads === 0) imageUploading = false;
		}
	}

	/** Component teardown: clear the timer and ignore late status writes so
	 * an upload that resolves after unmount cannot re-arm a timer against
	 * a destroyed component. */
	function destroy() {
		destroyed = true;
		pickAbort?.abort();
		pickAbort = null;
		clearTimeout(statusTimer);
		statusTimer = undefined;
		activeUploads = 0;
		imageUploading = false;
	}

	return {
		get imageStatus() {
			return imageStatus;
		},
		get imageUploading() {
			return imageUploading;
		},
		pickImage,
		uploadAndInsert,
		showImageStatus,
		destroy
	};
}

export type UploadState = ReturnType<typeof createUploadState>;
