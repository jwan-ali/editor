/**
 * @vitest-environment jsdom
 *
 * The timeout counterpart to `raf-coalesce.ts`. There is no production test
 * for the helper itself — every one of the five sites that use it exercises it
 * through its own state store — so the properties the sites RELY on and that no
 * state test states directly live here: that a fired timer stops reading as
 * pending, that `set` replaces rather than stacks, and that `destroy` latches.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createLatch, createTimeout, fireAndForget } from './defer';
import { blankSourceComments, moduleSources as walkModule } from '../fence-blank';

// The shared walker (`fence-blank.ts`). `rel` is what this file's messages key
// on, and the walker hands it back rather than each caller re-deriving a slice.
const moduleSources = (ext: string) => walkModule(ext, { includeServer: true });

beforeEach(() => {
	vi.useFakeTimers();
});

afterEach(() => {
	vi.useRealTimers();
});

describe('createTimeout', () => {
	it('arms, fires once, and stops reading as pending', () => {
		const timer = createTimeout();
		const fn = vi.fn();
		expect(timer.pending).toBe(false);
		timer.set(fn, 100);
		expect(timer.pending).toBe(true);
		vi.advanceTimersByTime(100);
		expect(fn).toHaveBeenCalledTimes(1);
		// The handle is cleared on fire, not only by `clear()` — otherwise the
		// next `set()` would clear an already-fired id and `pending` would lie.
		expect(timer.pending).toBe(false);
	});

	it('replaces rather than stacks', () => {
		// The property the hover tracker depends on: without it, a second arming
		// without a clear would run the callback once per arming.
		const timer = createTimeout();
		const fn = vi.fn();
		timer.set(fn, 100);
		timer.set(fn, 100);
		vi.advanceTimersByTime(200);
		expect(fn).toHaveBeenCalledTimes(1);
	});

	it('clear() disarms, and is safe when nothing is armed or after firing', () => {
		const timer = createTimeout();
		const fn = vi.fn();
		expect(() => timer.clear()).not.toThrow();
		timer.set(fn, 100);
		timer.clear();
		vi.advanceTimersByTime(200);
		expect(fn).not.toHaveBeenCalled();
		expect(timer.pending).toBe(false);
		timer.set(fn, 100);
		vi.advanceTimersByTime(100);
		expect(fn).toHaveBeenCalledTimes(1);
		expect(() => timer.clear()).not.toThrow();
	});

	it('destroy() latches permanently and is idempotent', () => {
		// The upload status timer re-arms itself from inside its own callback
		// (the focus guard), so a `clear` on teardown would let one more arming
		// through and pin the status row open.
		const timer = createTimeout();
		const fn = vi.fn();
		timer.set(fn, 100);
		timer.destroy();
		expect(() => timer.destroy()).not.toThrow();
		vi.advanceTimersByTime(200);
		expect(fn).not.toHaveBeenCalled();
		timer.set(fn, 100);
		vi.advanceTimersByTime(200);
		expect(fn).not.toHaveBeenCalled();
		expect(timer.pending).toBe(false);
	});

	it('destroy() after a fire still latches', () => {
		const timer = createTimeout();
		timer.set(() => {}, 50);
		vi.advanceTimersByTime(50);
		timer.destroy();
		timer.set(() => {}, 50);
		vi.advanceTimersByTime(50);
		expect(timer.pending).toBe(false);
	});
});

describe('the timeout idiom is not re-derived at a call site', () => {
	// `raf-coalesce.ts` owns frames; before this module nothing owned timeouts,
	// so roughly eight sites hand-rolled "clear the id, then reassign" — and
	// three of them came in byte-identical PAIRS inside one file, which is the
	// shape where a fix lands in one copy and silently misses the other. The
	// fence is here because the failure is invisible: a duplicated clear is
	// correct, just fragile.
	//
	// The one allowlisted `setTimeout` is `export-markdown.ts`'s object-URL
	// revoke, which is a fire-and-forget deferral with no handle to clear and
	// no re-arm — a `createTimeout` instance would be pure overhead, and the
	// function is on the tiptap-free `pure` entry point.
	const ALLOWED_SETTIMEOUT = new Set(['state/defer.ts', 'export-markdown.ts']);

	it('never calls clearTimeout outside the helper', () => {
		const offenders: string[] = [];
		for (const { rel, source } of [...moduleSources('.ts'), ...moduleSources('.svelte')]) {
			for (const [i, raw] of source.split('\n').entries()) {
				const line = raw.trim();
				if (line.startsWith('//') || line.startsWith('*') || line.startsWith('<!--')) continue;
				if (rel !== 'state/defer.ts' && /\bclearTimeout\s*\(/.test(line)) {
					offenders.push(`${rel}:${i + 1}: ${line}`);
				}
			}
		}
		expect(offenders).toEqual([]);
	});

	it('arms a timeout only through the helper, or the one allowlisted deferral', () => {
		const offenders: string[] = [];
		for (const { rel, source } of [...moduleSources('.ts'), ...moduleSources('.svelte')]) {
			for (const [i, raw] of source.split('\n').entries()) {
				const line = raw.trim();
				if (line.startsWith('//') || line.startsWith('*') || line.startsWith('<!--')) continue;
				if (ALLOWED_SETTIMEOUT.has(rel)) continue;
				if (/\b(?:window\.)?setTimeout\s*\(/.test(line)) offenders.push(`${rel}:${i + 1}: ${line}`);
			}
		}
		expect(offenders).toEqual([]);
	});

	it('routes every fire-and-forget through the helper, so the pair cannot split', () => {
		// This replaced a COUNT — "a file's `void`s must not outnumber its
		// `.catch(`s" — which was the honest answer while `void p().catch(() => {})`
		// was the convention, because a chain's end is not visible to a line-based
		// reader and counting is the only thing it can do. Counting is also why the
		// rule was invisible in practice: the count is a property of the FILE, so a
		// new bare `void` next to an unrelated handled one balances out and stays
		// green, and ten call sites could each restate the pairing without any of
		// them being wrong about the count.
		//
		// `fireAndForget` makes the balance unrepresentable instead, so the
		// enforceable rule is a NAME: the raw spelling is banned outside the
		// helper. That is strictly stronger than the count, and it is checkable —
		// where the count could only be approximated.
		//
		// The three `ALLOWED_` entries are each a DIFFERENT shape of promise, which
		// is why a blanket ban would have been wrong rather than merely annoying:
		//
		//  - `state/defer.ts` is the helper itself.
		//  - `export-markdown.ts` revokes an object URL on a bare `setTimeout` with
		//    no promise involved at all (the `ALLOWED_SETTIMEOUT` case above).
		//  - `server/word/convert.ts` awaits a `mkdir`, which is a real
		//    best-effort-with-a-handler — the Node-only half of the module, where a
		//    `.catch` on an awaited call is the idiom rather than the hazard the
		//    helper is about.
		const ALLOWED = new Set(['state/defer.ts', 'export-markdown.ts', 'server/word/convert.ts']);
		const offenders: string[] = [];
		for (const { rel, source } of [...moduleSources('.ts'), ...moduleSources('.svelte')]) {
			if (ALLOWED.has(rel)) continue;
			const code = source
				.split('\n')
				.filter((l) => !/^\s*(\/\/|\*|<!--)/.test(l))
				.join('\n');
			for (const raw of code.split('\n')) {
				// The bare `void promise` — an unhandled rejection the moment the chain
				// rejects. `void new Promise` is included in the head: it is the same
				// hazard, and the previous identifier-only pattern did not match it.
				//
				// The line NUMBER is deliberately not reported. `code` has had its
				// comment lines FILTERED rather than blanked, so its indices do not
				// correspond to the source — and a `file:line` that points at the wrong
				// line is worse than no pointer at all, because the verdict is right and
				// the reader lands elsewhere and concludes the fence is broken. That is
				// the reason `fence-blank.ts` preserves newlines.
				// CALLS ONLY, and that is a narrowing to the fence's own stated
				// hazard rather than a loosening: what it exists to catch is "an
				// unhandled rejection the moment the chain rejects", and a property
				// READ cannot reject. The previous pattern was `[.(]` after the
				// identifier, so `void bubble.caretTick;` — a reactive-dependency
				// read in `ContextBubble`, with nothing discarded and nothing that can
				// throw — matched on the dot alone. Requiring a `(` or a `[` after the
				// member chain keeps every real case (`void p()`, `void p.catch(…)`,
				// `void obj['k']`) and drops only the ones that were never the hazard.
				if (/\bvoid\s+(?:new\s+|[A-Za-z_$][\w$.]*\s*[([])/.test(raw)) {
					offenders.push(`${rel}: ${raw.trim()}`);
				}
			}
		}
		expect(offenders).toEqual([]);
	});

	it('still bans every CALL shape, and allows a bare property read', () => {
		// The non-vacuity half of the narrowing above: a pattern that had simply
		// stopped matching `void` would satisfy the previous test just as happily.
		const pattern = /\bvoid\s+(?:new\s+|[A-Za-z_$][\w$.]*\s*[([])/;
		for (const banned of [
			'void p();',
			'void promise.catch(() => {});',
			'void this.opts.refresh();',
			'void obj["k"];',
			'void new Promise(() => {});',
			'\t\tvoid fireAndForget(x);'
		]) {
			expect(pattern.test(banned), `${banned} must be caught`).toBe(true);
		}
		// A reactive-dependency read: nothing is discarded, nothing can reject.
		for (const allowed of ['void bubble.caretTick;', 'void this.state.value;', 'void a.b.c;']) {
			expect(pattern.test(allowed), `${allowed} is not a promise`).toBe(false);
		}
		// `void somePromise;` is in the ALLOWED set above, and it always was: the
		// previous pattern required a `.` or `(` after the identifier, so a bare
		// identifier was never caught. Discarding a rejected promise that way IS an
		// unhandled rejection — a real smell this fence has never claimed to cover,
		// and naming it here is more honest than implying the narrowing preserved it.
	});

	it('the helper swallows a rejection, and resolves nothing', async () => {
		// The behavior the ten call sites depend on, asserted directly rather than
		// inferred from their own tests passing: a rejecting promise must not become
		// an unhandled rejection, and the caller gets `undefined` back because there
		// is nothing to await. `fireAndForget` is a VOID function precisely so no
		// caller can start depending on the promise it discarded.
		expect(fireAndForget(Promise.reject(new Error('boom')))).toBeUndefined();
		// A macrotask turn so an unhandled rejection would have surfaced as a test
		// failure by now — and NOT a bare `setTimeout`, which is the spelling the
		// fence at the top of this file bans for the same "no handle to clear"
		// reason it allows exactly one in `export-markdown.ts`. `queueMicrotask`
		// is the right size here: a rejection is reported at the end of the turn,
		// and this file has no timers to leak.
		await new Promise<void>((resolve) => queueMicrotask(() => resolve()));
		expect(fireAndForget(Promise.resolve('value'))).toBeUndefined();
	});
});

describe('createLatch', () => {
	it('guards until closed, and reports the first close only', () => {
		const latch = createLatch();
		expect(latch.closed).toBe(false);
		expect(latch.guard(), 'an open latch lets the caller proceed').toBe(true);
		expect(latch.close(), 'the first close is the one that counts').toBe(true);
		expect(latch.closed).toBe(true);
		expect(latch.guard(), 'a closed latch refuses').toBe(false);
		expect(latch.close(), 'a second close is a no-op').toBe(false);
		expect(latch.closed, 'and it stays closed').toBe(true);
	});

	it('is not reactive — no proxy behind the read', () => {
		// The one design decision worth pinning: `closed` is read inside
		// imperative entry points and callbacks, never rendered, so a `$state`
		// here would put a proxy behind every one of those reads for nothing.
		// There is no behavioural way to see the difference, so the instrument is
		// the shape: the module source declares a plain `let`, not a rune.
		const file = walkModule(['.ts'], { includeServer: false }).find(
			(f) => f.rel === 'state/defer.ts'
		);
		expect(file, 'defer.ts is walked').toBeTruthy();
		const src = blankSourceComments(file!.source);
		expect(src).toMatch(/let\s+closed\s*=\s*false\s*;/);
		expect(src, 'no rune wraps the latch').not.toMatch(/\$state[^;\n]*\bclosed\b/);
	});
});
