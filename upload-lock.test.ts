import { describe, expect, it } from 'vitest';
import {
	abortUploadLock,
	acquireUploadLock,
	getUploadLockPhase,
	isUploadInFlight,
	releaseUploadLock,
	setUploadLockPhase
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
});
