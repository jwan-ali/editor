/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRafCoalescer } from './raf-coalesce';

// EIGHT surfaces share this helper (the toolbar and bubble state refreshes,
// doc-listeners' scroll/resize bundle, the code-language menu's reposition,
// ContextBubble's measure + viewport passes, find's match scroll, and
// mount-editor's shared keystroke refresh). It replaced four hand-rolled
// copies of the same `pending` flag + `raf` handle, which is how the
// cancel-on-teardown half started drifting from the schedule half. This
// comment said "four" because the helper started with four call sites; the
// module header in `raf-coalesce.ts` enumerates the current set.

/** Drive rAF deterministically: collect callbacks and flush on demand. */
let queue: FrameRequestCallback[] = [];
const realRaf = globalThis.requestAnimationFrame;
const realCancel = globalThis.cancelAnimationFrame;

beforeEach(() => {
	queue = [];
	globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
		queue.push(cb);
		return queue.length;
	}) as typeof requestAnimationFrame;
	globalThis.cancelAnimationFrame = ((handle: number) => {
		queue[handle - 1] = () => {};
	}) as typeof cancelAnimationFrame;
});

afterEach(() => {
	globalThis.requestAnimationFrame = realRaf;
	globalThis.cancelAnimationFrame = realCancel;
	vi.useRealTimers();
});

function flush() {
	const pending = queue;
	queue = [];
	for (const cb of pending) cb(0);
}

describe('createRafCoalescer', () => {
	it('collapses a burst into a single trailing call', () => {
		const c = createRafCoalescer();
		const fn = vi.fn();
		c.schedule(fn);
		c.schedule(fn);
		c.schedule(fn);
		expect(c.pending).toBe(true);
		expect(fn).not.toHaveBeenCalled();
		flush();
		expect(fn).toHaveBeenCalledTimes(1);
		expect(c.pending).toBe(false);
	});

	it('re-arms after a flush', () => {
		const c = createRafCoalescer();
		const fn = vi.fn();
		c.schedule(fn);
		flush();
		c.schedule(fn);
		flush();
		expect(fn).toHaveBeenCalledTimes(2);
	});

	it('cancel drops the pending frame without tearing down', () => {
		const c = createRafCoalescer();
		const fn = vi.fn();
		c.schedule(fn);
		c.cancel();
		flush();
		expect(fn).not.toHaveBeenCalled();
		expect(c.pending).toBe(false);
		// Still usable afterwards — that is the difference from destroy().
		c.schedule(fn);
		flush();
		expect(fn).toHaveBeenCalledTimes(1);
	});

	it('destroy cancels the pending frame and refuses future schedules', () => {
		const c = createRafCoalescer();
		const fn = vi.fn();
		c.schedule(fn);
		c.destroy();
		flush();
		expect(fn).not.toHaveBeenCalled();
		c.schedule(fn);
		flush();
		expect(fn).not.toHaveBeenCalled();
		expect(c.pending).toBe(false);
	});

	it('destroy is idempotent', () => {
		const c = createRafCoalescer();
		c.destroy();
		expect(() => c.destroy()).not.toThrow();
	});

	it('a frame already queued when destroy lands does not run', () => {
		// The teardown-races-the-frame case: the callback is captured before
		// destroy, so the `destroyed` latch inside it is what stops the work.
		const c = createRafCoalescer();
		const fn = vi.fn();
		c.schedule(fn);
		const captured = queue;
		c.destroy();
		for (const cb of captured) cb(0);
		expect(fn).not.toHaveBeenCalled();
	});
});
