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

describe('no frame scheduler', () => {
	// The guard that makes `requestAnimationFrame` consistent with every other
	// DOM API this module touches. The degradation is INLINE, not "drop": a
	// coalescer that silently discarded its work would leave a toolbar or a
	// bubble permanently stale, whereas one extra synchronous pass is merely
	// un-coalesced — and on a host with no rAF there is no frame to coalesce to.
	let realRaf: typeof globalThis.requestAnimationFrame;
	let realCancel: typeof globalThis.cancelAnimationFrame;

	function withoutRaf<T>(fn: () => T): T {
		realRaf = globalThis.requestAnimationFrame;
		realCancel = globalThis.cancelAnimationFrame;
		// @ts-expect-error — deliberately removing the global to model an old
		// webview / a test environment that never provided it.
		delete globalThis.requestAnimationFrame;
		try {
			return fn();
		} finally {
			globalThis.requestAnimationFrame = realRaf;
			globalThis.cancelAnimationFrame = realCancel;
		}
	}

	it('runs the work inline rather than dropping it', () => {
		withoutRaf(() => {
			const c = createRafCoalescer();
			const run = vi.fn();
			c.schedule(run);
			expect(run).toHaveBeenCalledTimes(1);
			// Nothing was queued, so there is nothing to cancel.
			expect(c.pending).toBe(false);
			c.destroy();
		});
	});

	it('cancel() and destroy() are safe with no scheduler', () => {
		withoutRaf(() => {
			const c = createRafCoalescer();
			expect(() => c.cancel()).not.toThrow();
			expect(() => c.destroy()).not.toThrow();
		});
	});

	it('resolves the globals at CALL time, so a late stub is honoured', () => {
		// A captured reference at construction would bind before the stubs below
		// existed and silently freeze the coalescer — which is what a captured
		// const did here before this test. BOTH are stubbed, because "a late
		// polyfill" means the pair: the next test is the half-present case.
		const frames: FrameRequestCallback[] = [];
		const realRaf = globalThis.requestAnimationFrame;
		const realCaf = globalThis.cancelAnimationFrame;
		globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
			frames.push(cb);
			return frames.length;
		}) as typeof requestAnimationFrame;
		globalThis.cancelAnimationFrame = (() => {}) as typeof cancelAnimationFrame;
		try {
			const c = createRafCoalescer();
			const run = vi.fn();
			c.schedule(run);
			// Queued, not run inline.
			expect(run).not.toHaveBeenCalled();
			expect(frames).toHaveLength(1);
			frames[0]?.(0);
			expect(run).toHaveBeenCalledTimes(1);
			c.destroy();
		} finally {
			globalThis.requestAnimationFrame = realRaf;
			globalThis.cancelAnimationFrame = realCaf;
		}
	});

	it('degrades to an inline run when only requestAnimationFrame is present', () => {
		// The half-present environment, and the reason `rafAvailable` probes BOTH.
		// `schedule` used to gate on `requestAnimationFrame` alone while `cancel`
		// gated on `cancelAnimationFrame` alone, so here `cancel()` nulled the
		// handle of a frame it could not remove: `pending` reported false with a
		// frame live, the next `schedule()` queued a second one, and a bare
		// `cancel()` still let the stale callback run — a document scroll one
		// frame after the find bar closed.
		const frames: FrameRequestCallback[] = [];
		const realRaf = globalThis.requestAnimationFrame;
		const realCaf = globalThis.cancelAnimationFrame;
		globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
			frames.push(cb);
			return frames.length;
		}) as typeof requestAnimationFrame;
		globalThis.cancelAnimationFrame = undefined as unknown as typeof cancelAnimationFrame;
		try {
			const c = createRafCoalescer();
			const run = vi.fn();
			c.schedule(run);
			// Inline, because a queue it could not later clear is not a queue.
			expect(run).toHaveBeenCalledTimes(1);
			expect(frames).toHaveLength(0);
			expect(c.pending).toBe(false);
			// A second schedule is not coalesced away into a stale frame, and a
			// cancel cannot leave one behind.
			c.schedule(run);
			expect(run).toHaveBeenCalledTimes(2);
			c.cancel();
			expect(frames).toHaveLength(0);
			c.destroy();
		} finally {
			globalThis.requestAnimationFrame = realRaf;
			globalThis.cancelAnimationFrame = realCaf;
		}
	});
});

describe('reschedule — the latest-wins verb', () => {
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
	});

	// It exists because the one site that needs latest-wins had written
	// `cancel(); schedule(fn);` by hand. That pair is two statements with an
	// ordering dependency, and the wrong order (schedule, then cancel) silently
	// drops the new work while still reading correct. Making it a verb puts the
	// order in the implementation and lets a fence read the intent at the call
	// site.
	it('replaces a pending frame rather than dropping the second call', () => {
		const c = createRafCoalescer();
		const ran: string[] = [];
		c.schedule(() => ran.push('first'));
		expect(c.pending).toBe(true);
		// A plain `schedule` here is a no-op while a frame is pending — which is
		// the whole reason the site needed a second verb.
		c.schedule(() => ran.push('coalesced-away'));
		c.reschedule(() => ran.push('second'));
		expect(ran, 'nothing ran synchronously').toEqual([]);
		flush();
		expect(ran, 'the FIRST call was replaced, not coalesced').toEqual(['second']);
		expect(c.pending).toBe(false);
	});

	it('is a no-op after destroy()', () => {
		const c = createRafCoalescer();
		const ran = vi.fn();
		c.destroy();
		c.reschedule(ran);
		expect(c.pending).toBe(false);
		expect(ran).not.toHaveBeenCalled();
	});

	it('schedules normally when nothing is pending', () => {
		const c = createRafCoalescer();
		const ran = vi.fn();
		c.reschedule(ran);
		expect(c.pending).toBe(true);
		flush();
		expect(ran).toHaveBeenCalledTimes(1);
	});

	/**
	 * Both verbs are callable off the handle rather than off a receiver.
	 *
	 * `reschedule` reached its sibling as `this.schedule`, and the returned type
	 * carries no `this` requirement — so `const { reschedule } =
	 * createRafCoalescer()` type-checked and then threw `TypeError: Cannot read
	 * properties of undefined (reading 'schedule')` at the call. The only thing
	 * stopping that was the single current caller happening to write it bound,
	 * which is not a contract the type or the runtime states.
	 */
	it('survives being destructured off the handle', () => {
		const { reschedule, schedule } = createRafCoalescer();
		const ran = vi.fn();
		reschedule(ran);
		expect(ran, 'still nothing runs synchronously').not.toHaveBeenCalled();
		flush();
		expect(ran, 'the queued frame ran').toHaveBeenCalledTimes(1);
		// And the other verb off the same destructuring, for the same reason.
		const second = vi.fn();
		schedule(second);
		flush();
		expect(second).toHaveBeenCalledTimes(1);
	});
});
