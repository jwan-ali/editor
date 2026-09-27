import { describe, expect, it } from 'vitest';
import { PICKER_OPEN_MESSAGE, UPLOAD_IN_FLIGHT_MESSAGE } from './constants';
import {
	abortUploadLock,
	acquireUploadLock,
	getUploadLockPhase,
	isUploadInFlight,
	releaseUploadLock,
	setUploadLockPhase,
	uploadLockRefusedMessage
} from './upload-lock';

function editor() {
	return {} as never;
}

describe('upload lock coordinator', () => {
	it('allows one owner across phases and releases by identity', () => {
		const target = editor();
		const first = acquireUploadLock(target, 'pick');
		expect(first).not.toBeNull();
		expect(acquireUploadLock(target, 'upload')).toBeNull();
		expect(isUploadInFlight(target)).toBe(true);
		expect(getUploadLockPhase(target)).toBe('pick');
		setUploadLockPhase(target, first!, 'upload');
		expect(getUploadLockPhase(target)).toBe('upload');
		releaseUploadLock(target, {} as AbortController);
		expect(isUploadInFlight(target)).toBe(true);
		releaseUploadLock(target, first!);
		expect(isUploadInFlight(target)).toBe(false);
	});

	it('aborting removes the lock', () => {
		const target = editor();
		const controller = acquireUploadLock(target)!;
		abortUploadLock(target, controller);
		expect(controller.signal.aborted).toBe(true);
		expect(isUploadInFlight(target)).toBe(false);
	});

	it('is scoped per editor, so one editor cannot refuse another', () => {
		// `docs/testing.md` claimed this file covered "multi-editor isolation"
		// while every case used a single editor. The lease is a `WeakMap` keyed
		// by editor, so a second editor must be free to acquire while the first
		// is mid-upload — two editors on one page (an edit form and a preview)
		// is the normal case, not an edge one.
		const a = editor();
		const b = editor();
		const controllerA = acquireUploadLock(a, 'upload');
		expect(controllerA).not.toBeNull();
		expect(acquireUploadLock(b, 'upload')).not.toBeNull();
		expect(isUploadInFlight(b)).toBe(true);
		// Releasing A's lease must not touch B's.
		releaseUploadLock(a, controllerA!);
		expect(isUploadInFlight(a)).toBe(false);
		expect(isUploadInFlight(b)).toBe(true);
	});

	it('names the right phase when refusing an acquisition', () => {
		// `uploadLockRefusedMessage` is the SOLE consumer of both message
		// constants, and it was untested — so swapping them passed everything,
		// telling the user to "wait for it to finish" while a native file dialog
		// sat open with nothing finishing. That specific confusion is what the
		// two-message split in `constants.ts` exists to prevent.
		const picking = editor();
		const uploading = editor();
		const idle = editor();
		const pickLock = acquireUploadLock(picking, 'pick');
		const uploadLock = acquireUploadLock(uploading, 'upload');
		expect(pickLock).not.toBeNull();
		expect(uploadLock).not.toBeNull();

		expect(uploadLockRefusedMessage(picking)).toBe(PICKER_OPEN_MESSAGE);
		expect(uploadLockRefusedMessage(uploading)).toBe(UPLOAD_IN_FLIGHT_MESSAGE);
		// No lock at all: the "upload in flight" reading is the safe default.
		expect(uploadLockRefusedMessage(idle)).toBe(UPLOAD_IN_FLIGHT_MESSAGE);

		// The phase transition is what a picker goes through, and it must move
		// the message with it.
		setUploadLockPhase(picking, pickLock!, 'upload');
		expect(uploadLockRefusedMessage(picking)).toBe(UPLOAD_IN_FLIGHT_MESSAGE);
	});
});
