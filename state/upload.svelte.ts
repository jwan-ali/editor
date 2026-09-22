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
import { SvelteSet } from 'svelte/reactivity';
import { pickImageFile, uploadAndInsertImage, type UploadResult } from '../upload';
import {
	IMAGE_INSERTED_MESSAGE,
	IMAGE_STATUS_MS,
	PICKER_OPEN_MESSAGE,
	UPLOAD_IN_FLIGHT_MESSAGE,
	imagesInsertedMessage
} from '../constants';

export function createUploadState(opts: {
	/** Lazily read: the instance only exists after the tiptap chunk loads. */
	getEditor: () => Editor | null;
	/** The host's upload path (`uploadImage` or the uploadUrl uploader).
	 * Receives the upload-session signal so the built-in fetch aborts on
	 * teardown; custom host callbacks may ignore it (their result is still
	 * dropped silently on abort). */
	doUpload: (file: File, signal?: AbortSignal) => Promise<UploadResult>;
	/** Where the transient file input mounts (shadow-root-safe anchor). */
	getWrapEl: () => HTMLElement | null | undefined;
}) {
	let imageStatus = $state<string | null>(null);
	let imageStatusKind = $state<'error' | 'success'>('error');
	let imageUploading = $state(false);
	// Last file that failed to upload — powers the status line's Retry button
	// (Editor.svelte). Cleared on the next successful pick/insert or dismiss.
	let lastFailedFile: File | null = null;
	let statusTimer: ReturnType<typeof setTimeout> | undefined;
	let destroyed = false;
	// Abort for a pending native picker: unmounting with the dialog open
	// releases its input + listeners instead of waiting out the ceiling timer.
	let pickAbort: AbortController | null = null;
	// Abort for in-flight uploads: one controller per uploadAndInsert call —
	// a shared signal would let one abort (or a second upload's reuse) kill
	// an unrelated in-flight fetch. Unmounting mid-upload aborts them all.
	const uploadControllers = new SvelteSet<AbortController>();

	function showImageStatus(message: string, kind: 'error' | 'success' = 'error') {
		if (destroyed) return;
		imageStatus = message;
		imageStatusKind = kind;
		clearTimeout(statusTimer);
		statusTimer = setTimeout(() => {
			statusTimer = undefined;
			imageStatus = null;
			imageStatusKind = 'error';
			lastFailedFile = null;
		}, IMAGE_STATUS_MS);
	}

	function clearImageStatus() {
		clearTimeout(statusTimer);
		statusTimer = undefined;
		imageStatus = null;
		imageStatusKind = 'error';
		lastFailedFile = null;
	}

	/** Clear a stale status when a new upload starts, without touching the
	 * failure slot separately — the caller resets `lastFailedFile` explicitly. */
	function clearStaleStatus() {
		clearTimeout(statusTimer);
		statusTimer = undefined;
		imageStatus = null;
		imageStatusKind = 'error';
	}

	/** Toolbar picker → upload → insert at the caret. A second press while
	 * the native dialog is still open reports (not an abort): killing the
	 * first dialog mid-browse would swallow the user's eventual selection. */
	async function pickImage() {
		if (pickAbort) {
			showImageStatus(PICKER_OPEN_MESSAGE);
			return;
		}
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

	/** Paste/drop/toolbar shared insert path (spinner + status routing).
	 * Single-flight like the slash palette: a second upload while one is in
	 * flight reports instead of racing the caret with it. */
	let activeUploads = 0;
	async function uploadAndInsert(file: File) {
		if (destroyed) return;
		const editor = opts.getEditor();
		if (!editor || destroyed || editor.isDestroyed) return;
		if (activeUploads > 0) {
			showImageStatus(UPLOAD_IN_FLIGHT_MESSAGE);
			return;
		}
		const controller = new AbortController();
		uploadControllers.add(controller);
		const signal = controller.signal;
		activeUploads++;
		imageUploading = true;
		// A new attempt supersedes the previous failure (Retry re-enters here):
		// clear the stale row so the spinner never sits over yesterday's error.
		clearStaleStatus();
		lastFailedFile = null;
		try {
			const ok = await uploadAndInsertImage(editor, file, opts.doUpload, showImageStatus, signal);
			if (!ok && !destroyed && imageStatus) {
				lastFailedFile = file;
				// A retryable failure persists until Retry/Dismiss: disarm
				// the fade so the row (and its Retry button) cannot vanish
				// before a slow reader acts. Transient notices (no file
				// attached) still fade.
				clearTimeout(statusTimer);
				statusTimer = undefined;
			} else if (ok) {
				lastFailedFile = null;
				// Success announces through the same polite status row so
				// screen-reader users learn the insert landed; transient.
				if (!destroyed) showImageStatus(IMAGE_INSERTED_MESSAGE, 'success');
			}
		} finally {
			uploadControllers.delete(controller);
			activeUploads = Math.max(0, activeUploads - 1);
			// Always settle the spinner — including after destroy — so an
			// overlapping pair cannot flicker it off early and a teardown
			// mid-flight cannot leave it stuck on.
			if (activeUploads === 0) imageUploading = false;
		}
	}

	/** Multi-image paste/drop batch: uploads sequentially under one lock so
	 * the files in the batch don't trip the single-flight guard against each
	 * other. A concurrent upload from another surface still reports via
	 * UPLOAD_IN_FLIGHT_MESSAGE. All-success announces a summary; any failure
	 * surfaces the first error retryably (inserted images stay inserted). */
	async function uploadAndInsertFiles(files: File[]) {
		if (destroyed || files.length === 0) return;
		const editor = opts.getEditor();
		if (!editor || destroyed || editor.isDestroyed) return;
		if (activeUploads > 0) {
			showImageStatus(UPLOAD_IN_FLIGHT_MESSAGE);
			return;
		}
		if (files.length === 1) return uploadAndInsert(files[0]);
		const controller = new AbortController();
		uploadControllers.add(controller);
		const signal = controller.signal;
		activeUploads++;
		imageUploading = true;
		clearStaleStatus();
		lastFailedFile = null;
		try {
			let inserted = 0;
			let firstFailed: File | null = null;
			// Collect the first failure message without flashing each file's
			// error in turn — the batch reports once at the end.
			let firstError: string | null = null;
			const collectError = (message: string) => {
				if (firstError === null) firstError = message;
			};
			for (const file of files) {
				if (destroyed || signal.aborted) break;
				const ok = await uploadAndInsertImage(editor, file, opts.doUpload, collectError, signal);
				if (signal.aborted || destroyed) break;
				if (ok) inserted++;
				else if (!firstFailed && firstError) firstFailed = file;
			}
			if (destroyed) return;
			if (firstFailed && firstError) {
				lastFailedFile = firstFailed;
				showImageStatus(
					inserted > 0
						? `${inserted} of ${files.length} images inserted — ${firstError}`
						: firstError
				);
				// Retryable: disarm the fade like the single-file path.
				clearTimeout(statusTimer);
				statusTimer = undefined;
			} else if (inserted === files.length) {
				showImageStatus(imagesInsertedMessage(files.length), 'success');
			} else if (inserted > 0) {
				showImageStatus(imagesInsertedMessage(inserted), 'success');
			}
		} finally {
			uploadControllers.delete(controller);
			activeUploads = Math.max(0, activeUploads - 1);
			if (activeUploads === 0) imageUploading = false;
		}
	}

	function retryUpload() {
		const file = lastFailedFile;
		if (!file || destroyed) return;
		clearImageStatus();
		void uploadAndInsert(file);
	}

	/** Component teardown: clear the timer and ignore late status writes so
	 * an upload that resolves after unmount cannot re-arm a timer against
	 * a destroyed component. Aborts the picker and any in-flight upload. */
	function destroy() {
		destroyed = true;
		pickAbort?.abort();
		pickAbort = null;
		for (const c of uploadControllers) c.abort();
		uploadControllers.clear();
		clearTimeout(statusTimer);
		statusTimer = undefined;
		activeUploads = 0;
		imageUploading = false;
	}

	return {
		get imageStatus() {
			return imageStatus;
		},
		get imageStatusKind() {
			return imageStatusKind;
		},
		get imageUploading() {
			return imageUploading;
		},
		get canRetryUpload() {
			return lastFailedFile !== null && !imageUploading;
		},
		pickImage,
		uploadAndInsert,
		uploadAndInsertFiles,
		showImageStatus,
		clearImageStatus,
		retryUpload,
		destroy
	};
}

export type UploadState = ReturnType<typeof createUploadState>;
