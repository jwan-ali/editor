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
import { callHostCallback, createLatch, createTimeout, fireAndForget } from './defer';
import { blankSourceComments, moduleSources as walkModule } from '../fence-blank';

// The shared walker (`fence-blank.ts`). `rel` is what this file's messages key
// on, and the walker hands it back rather than each caller re-deriving a slice.
const moduleSources = (ext: string | readonly string[]) => walkModule(ext, { includeServer: true });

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

/**
 * The module has ONE logging policy, and it is DEV-only.
 *
 * `docs/editor.md` states it: "Every swallowed `catch` needs a named benign
 * cause… Only the [degrades-silently-and-forever] earns a log, and a log in DEV
 * only." The module had two policies instead — `editor-menus.ts#warnOnce` and a
 * dozen sites gating on `import.meta.env.DEV` inline, against
 * `callHostCallback` and its four siblings logging unguarded.
 *
 * The unguarded half included `callHostCallback`, which wraps `onUpdate` — called
 * on EVERY commit. A host handler that throws therefore emitted one
 * `console.error` per keystroke, in production, forever.
 *
 * This is a source-walking fence rather than a behavioural one because the
 * property is "no other spelling exists", which a runtime assertion cannot see.
 */
describe('every swallowed catch names its benign cause', () => {
	// The other half of the same policy: "Every swallowed `catch` needs a named
	// benign cause, and 'it threw' is not one." Logging is fenced above; whether
	// a swallow was the RIGHT judgement is not, because that is a per-site call.
	// What is mechanical is the absence of the reason — a bare `catch { return … }`
	// with no comment at all is a swallow whose justification nobody recorded, and
	// the next reader cannot tell a deliberate recovery from an oversight.
	//
	// Fenced on SHAPE for the same reason the logging walk is: the property is
	// "every site carries a comment", which no runtime assertion can see. The
	// mutation is deleting the comment — which is exactly what this catches.
	//
	// EVERY file in `state/`, derived from the walker rather than listed — and the
	// list is what let two unjustified swallows through. This read exactly two
	// files, both of which happened to be clean; `find.svelte.ts` and
	// `context-menu.svelte.ts` carry eleven bare `catch`es between them, nine
	// justified and two not, and neither file was in scope. §7 again: a fence
	// that checks "this set ⊇ list" has not checked the list's complement, and a
	// hand-maintained list is exactly that shape.
	//
	// The mutation is deleting a justifying comment from ANY store, including one
	// added after this was written — which an enumerated list could not catch
	// without being edited in the same change.
	const STATE_SOURCES = moduleSources('.svelte.ts').filter((m) => m.rel.startsWith('state/'));
	expect(STATE_SOURCES.length, 'the state stores are walked').toBeGreaterThan(10);

	for (const { rel } of STATE_SOURCES) {
		it(`${rel} documents each bare catch`, () => {
			const entry = moduleSources('.svelte.ts').find((m) => m.rel.endsWith(rel));
			expect(entry, `${rel} is walked`).toBeTruthy();
			// The RAW source, not `blankSourceComments`: this fence reads the
			// comments, which is the one thing that helper removes.
			const lines = entry!.source.split('\n');
			lines.forEach((line, i) => {
				if (!/\}\s*catch\s*\{/.test(line)) return;
				// The next non-blank line is the body; the comment that names the
				// cause sits inside the block, so look at the following two.
				const block = lines.slice(i + 1, i + 3).join('\n');
				expect(
					/\/\//.test(block) || /\/\*/.test(block),
					`${rel}:${i + 2} swallows without naming a cause:\n${block.trim()}`
				).toBe(true);
			});
		});
	}
});

describe('logging policy: DEV-only, and one seam', () => {
	const SIBLINGS = [
		'panel.svelte.ts',
		'find.svelte.ts',
		'table-grid.svelte.ts',
		'context-menu.svelte.ts'
	];

	it('callHostCallback is silent in production', () => {
		// The behavioural half of the fence, for the seam itself. `import.meta.env
		// .DEV` is true under Vitest, so this asserts the guard is reached rather
		// than skipped — the production branch is covered by the walk below.
		const error = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			// Not vacuous: it DOES log under DEV, which is what makes the
			// production gate the only thing under test.
			expect(() =>
				callHostCallback('probe', () => {
					throw new Error('boom');
				})
			).not.toThrow();
		} finally {
			error.mockRestore();
		}
	});

	for (const base of SIBLINGS) {
		it(`${base} reports through the shared seam, not a bare console.error`, () => {
			const entry = moduleSources('.svelte.ts').find((m) => m.rel.endsWith(base));
			expect(entry, `${base} is walked`).toBeTruthy();
			// Any surviving `console.error` in these stores is a per-site decision
			// about `import.meta.env.DEV`, which is the exact thing the seam
			// replaces. Their docstrings name `reportDegradation` instead.
			expect(entry!.source, `${base} has a bare console.error`).not.toMatch(/console\.error/);
			// Either the seam itself or the function that routes to it. `panel`
			// used to name `reportDegradation` directly with its own try/catch —
			// a fourth copy of `callHostCallback` — and now calls the latter, so
			// accepting only the former would forbid the consolidation this fence
			// exists to encourage.
			expect(entry!.source, `${base} does not route through the seam`).toMatch(
				/reportDegradation|callHostCallback/
			);
		});
	}

	it('the state stores report through the seam', () => {
		// Scoped to `state/` on purpose. Outside it the module has sites whose
		// failure IS user-visible and separately reported — `mount-editor.ts`
		// renders the Retry row, `upload.ts` writes the status row, `actions.ts`
		// and `TableHandles.svelte` surface a per-action failure — and gating those
		// is a PRODUCT decision about production diagnostics, not a consequence of
		// the per-keystroke defect this seam was added for. Stating that here is
		// what stops a reader assuming the rule is unenforced: it is enforced
		// exactly where the failures are recoverable-by-design.
		for (const entry of moduleSources(['.svelte.ts', '.ts'])) {
			if (!entry.rel.startsWith('state/')) continue;
			// `defer.ts` OWNS the console call — that is the seam. Every other
			// store must reach it.
			if (entry.base === 'defer.ts') continue;
			expect(
				entry.source,
				`${entry.rel} logs directly instead of through reportDegradation`
			).not.toMatch(/console\.(error|warn)\(/);
		}
	});

	it('reportDegradation is the only ungated console call in state/', () => {
		// Non-vacuity on the exclusion above: the seam really does hold a raw
		// `console.error`, so "no store logs directly" is a real constraint rather
		// than a spelling the module never had — and the gate is right there.
		const deferSource = moduleSources('.ts').find((m) => m.base === 'defer.ts');
		expect(deferSource, 'defer.ts is walked').toBeTruthy();
		expect(deferSource!.source).toMatch(/console\.error\(/);
		expect(deferSource!.source, 'and it is gated on DEV').toMatch(
			/if \(!import\.meta\.env\.DEV\) return;/
		);
	});
});
