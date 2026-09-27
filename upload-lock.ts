import type { Editor } from '@tiptap/core';
import { PICKER_OPEN_MESSAGE, UPLOAD_IN_FLIGHT_MESSAGE } from './constants';

export type UploadLockPhase = 'pick' | 'upload';

type UploadLock = {
	controller: AbortController;
	phase: UploadLockPhase;
};

const locks = new WeakMap<Editor, UploadLock>();

export function acquireUploadLock(editor: Editor, phase: UploadLockPhase = 'upload') {
	if (locks.has(editor)) return null;
	const controller = new AbortController();
	locks.set(editor, { controller, phase });
	return controller;
}

export function setUploadLockPhase(
	editor: Editor,
	controller: AbortController,
	phase: UploadLockPhase
): void {
	const lock = locks.get(editor);
	if (lock?.controller === controller) lock.phase = phase;
}

export function releaseUploadLock(editor: Editor, controller: AbortController): void {
	if (locks.get(editor)?.controller === controller) locks.delete(editor);
}

export function isUploadInFlight(editor: Editor): boolean {
	return locks.has(editor);
}

export function getUploadLockPhase(editor: Editor): UploadLockPhase | null {
	return locks.get(editor)?.phase ?? null;
}

export function abortUploadLock(editor: Editor, controller: AbortController): void {
	if (locks.get(editor)?.controller !== controller) return;
	controller.abort();
	locks.delete(editor);
}

/**
 * The status line for a REFUSED acquisition. A native picker that is still open
 * reports differently from an upload in flight — the first dialog stays alive,
 * so the message has to say so rather than implying a failure.
 *
 * Lived here rather than at the call sites because the toolbar picker
 * (`state/upload.svelte.ts`) and the slash command
 * (`slash-command.svelte.ts`) each derived the same ternary independently, with
 * their own import of the two message constants.
 */
export function uploadLockRefusedMessage(editor: Editor): string {
	return getUploadLockPhase(editor) === 'pick' ? PICKER_OPEN_MESSAGE : UPLOAD_IN_FLIGHT_MESSAGE;
}
