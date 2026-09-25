import type { Editor } from '@tiptap/core';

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
