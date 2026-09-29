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
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { createTimeout } from './defer';

const EDITOR_DIR = resolve(process.cwd(), 'src/lib/editor');
function moduleSources(ext: string): { base: string; rel: string; source: string }[] {
	const out: { base: string; rel: string; source: string }[] = [];
	const walk = (dir: string) => {
		for (const entry of readdirSync(dir, { withFileTypes: true })) {
			const path = `${dir}/${entry.name}`;
			if (entry.isDirectory()) walk(path);
			else if (entry.name.endsWith(ext) && !/\.test\.ts$/.test(entry.name)) {
				out.push({
					base: entry.name,
					rel: path.slice(EDITOR_DIR.length + 1),
					source: readFileSync(path, 'utf8')
				});
			}
		}
	};
	walk(EDITOR_DIR);
	return out;
}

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

	it('every fire-and-forget promise carries a rejection handler', () => {
		// A `void promise` with no handler is an unhandled rejection the moment
		// the chain rejects, and `void` reads as "I don't care" rather than "I
		// checked". Three sites had it: the two `ensureExtraGrammars()` chains
		// in `code-block-highlight.ts` (whose `.then` bodies build and mount a
		// menu, and whose `finally` passes a rejection straight through) and
		// `panel-focus.ts`'s deferred refocus (whose body calls host-injected
		// getters). The module's own convention everywhere else is
		// `void p().catch(() => {})` — six sites already did it.
		//
		// The check is per-statement, so it has to read the whole chain rather
		// than the line the `void` is on: the `void x()` opens a chain whose
		// handler is several lines down.
		//
		// It used to ask the question ONCE PER FILE — "does this file contain a
		// `void`, and does it also contain a `.catch(` anywhere" — and claimed to
		// fence the rule module-wide. It could not: every file that has a `void`
		// today also has a `.catch(`, so the fence was already satisfied by
		// unrelated code and adding a fourth unguarded `void` to
		// `state/upload.svelte.ts` (which has exactly one, already handled)
		// would have stayed green.
		//
		// A count is the honest form of "per-statement" without parsing a chain
		// whose end is not visible: it fails when a file's `void`s outnumber its
		// handlers, which is the direction the rule actually moves in. `void new
		// Promise(...)` is included in the head, since it is the same hazard and
		// the previous identifier-only pattern did not match it at all.
		const offenders: string[] = [];
		for (const { rel, source } of [...moduleSources('.ts'), ...moduleSources('.svelte')]) {
			const code = source
				.split('\n')
				.filter((l) => !/^\s*(\/\/|\*|<!--)/.test(l))
				.join('\n');
			const voids = code.match(/\bvoid\s+(?:new\s+)?[A-Za-z_$][\w$]*[.(]/g)?.length ?? 0;
			const catches = code.match(/\.catch\s*\(/g)?.length ?? 0;
			if (voids > catches) offenders.push(`${rel} (${voids} void / ${catches} catch)`);
		}
		expect(offenders).toEqual([]);
	});

	it('the fence itself fails on a file that drops a handler', () => {
		// A fence nothing can fail is a comment. This is the same
		// "delete the subordinate and watch the test go red" discipline the rest
		// of this module applies to its own guards, applied to the guard.
		// `voids > catches` is the condition, so a file with one `void` and one
		// `.catch(` passes and a second bare `void` does not.
		const count = (code: string) => {
			const voids = code.match(/\bvoid\s+(?:new\s+)?[A-Za-z_$][\w$]*[.(]/g)?.length ?? 0;
			const catches = code.match(/\.catch\s*\(/g)?.length ?? 0;
			return voids > catches;
		};
		expect(count('void a();\na().catch(() => {});')).toBe(false);
		expect(count('void a();\na().catch(() => {});\nvoid b();')).toBe(true);
		// `void new Promise` is the case the old identifier-only pattern missed.
		expect(count('void new Promise(() => {});')).toBe(true);
		// A chained handler on the same expression counts, which is the shape
		// every real site uses.
		expect(count('void ensure().then(f).catch(() => {});')).toBe(false);
	});
});
