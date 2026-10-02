/**
 * @vitest-environment jsdom
 */
import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import { createCopyFlash } from './copy-flash.svelte';
import { COPY_FLASH_MS } from '../clipboard';

/**
 * The confirmation flash shared by `Editor.svelte`'s readonly copy bar and
 * `ContextBubble`'s copy buttons. It had no store — both surfaces had written the
 * same `createTimeout` + `$state` + `COPY_FLASH_MS` shape out themselves, which is
 * the duplication `state/defer.ts`'s header names: "a fix to one is a silent miss
 * on the other".
 *
 * The two things worth pinning are the two rules a caller could get wrong: that
 * re-flashing REPLACES the window rather than stacking, and that `destroy()`
 * latches permanently — the verb choice the module states as a rule, and the one
 * that differs from `cancel()` in exactly the way that matters for a flash armed
 * by a copy that resolves after teardown.
 */
describe('createCopyFlash', () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());

	// `valueFor`, not the removed `is()`. `is(key)` answered only the KEY half
	// of the ownership rule, which is why it had no production caller: both real
	// consumers need the key AND their own identity (the anchor element and the
	// anchor's "extra"), so both re-spelled the whole thing locally while the
	// store's copy sat unused. `valueFor` owns the key half and takes the rest as
	// a callback, so the rule has one home.
	it('starts with nothing live and reports it as such', () => {
		const flash = createCopyFlash<string>();
		expect(flash.value).toBe(null);
		expect(flash.valueFor('anything')).toBe(null);
		flash.destroy();
	});

	it('holds a keyed payload for the window, then retires it', () => {
		const flash = createCopyFlash<string>();
		flash.flash('copy', 'Copied');
		expect(flash.value).toEqual({ key: 'copy', value: 'Copied' });
		expect(flash.valueFor('copy')).toBe('Copied');
		// A different key does NOT own it — the bubble shows one row, so two
		// simultaneous flashes would have to be told apart.
		expect(flash.valueFor('copyLink')).toBe(null);

		vi.advanceTimersByTime(COPY_FLASH_MS - 1);
		expect(flash.value).not.toBe(null);
		vi.advanceTimersByTime(1);
		expect(flash.value).toBe(null);
		expect(flash.valueFor('copy')).toBe(null);
		flash.destroy();
	});

	it('the identity callback decides ownership, not just the key', () => {
		// The half `is()` could not express, and the reason a key-only predicate
		// was not enough: a flash must not survive the user moving to a different
		// anchor. A confirmation on the WRONG link is worse than none.
		type Payload = { el: object; extra: string };
		const flash = createCopyFlash<Payload>();
		const a = {};
		const b = {};
		flash.flash('copy', { el: a, extra: 'https://a.example' });
		const owns = (el: object, extra: string) => (v: Payload) => v.el === el && v.extra === extra;
		expect(flash.valueFor('copy', owns(a, 'https://a.example'))).not.toBe(null);
		expect(flash.valueFor('copy', owns(b, 'https://a.example')), 'wrong element').toBe(null);
		expect(flash.valueFor('copy', owns(a, 'https://b.example')), 'wrong identity').toBe(null);
		// Key right, identity right, but a DIFFERENT key — still not ours.
		expect(flash.valueFor('copyLink', owns(a, 'https://a.example'))).toBe(null);
		flash.destroy();
	});

	it('REPLACES the window on a re-flash rather than stacking', () => {
		// The rule that keeps a confirmation from vanishing early: if each flash
		// armed its own timer, the FIRST one's expiry would clear the SECOND's
		// value, and the user would see the confirmation disappear while they were
		// still looking at it.
		const flash = createCopyFlash<string>();
		flash.flash('copy', 'First');
		vi.advanceTimersByTime(COPY_FLASH_MS - 100);
		flash.flash('copyLink', 'Second');

		// The first window's expiry passes…
		vi.advanceTimersByTime(100);
		expect(flash.value).toEqual({ key: 'copyLink', value: 'Second' });

		// …and the second gets a FULL window measured from its own flash, not the
		// remainder of the first. The re-flash landed at t = COPY_FLASH_MS - 100, so
		// this deadline is 2 * COPY_FLASH_MS - 100 — one millisecond short of it the
		// value is still live.
		vi.advanceTimersByTime(COPY_FLASH_MS - 101);
		expect(flash.value).not.toBe(null);
		vi.advanceTimersByTime(1);
		expect(flash.value).toBe(null);
		flash.destroy();
	});

	it('clears without arming anything', () => {
		const flash = createCopyFlash<string>();
		flash.flash('copy', 'Copied');
		flash.clear();
		expect(flash.value).toBe(null);
		// No pending window either: advancing past it must not write again.
		vi.advanceTimersByTime(COPY_FLASH_MS * 2);
		expect(flash.value).toBe(null);
		flash.destroy();
	});

	it('destroy latches: a flash after teardown can never arm', () => {
		// `destroy`, not `cancel`. This is the whole reason the verb is chosen: a
		// cancellable timer would let a copy that resolves after the component is
		// gone re-arm a window whose owner no longer exists.
		const flash = createCopyFlash<string>();
		flash.flash('copy', 'Copied');
		flash.destroy();
		expect(flash.value).toBe(null);

		flash.flash('copy', 'Too late');
		expect(flash.value).toBe(null);
		vi.advanceTimersByTime(COPY_FLASH_MS * 2);
		expect(flash.value).toBe(null);
	});

	it('is idempotent on destroy', () => {
		const flash = createCopyFlash<string>();
		expect(() => {
			flash.destroy();
			flash.destroy();
		}).not.toThrow();
	});
});
