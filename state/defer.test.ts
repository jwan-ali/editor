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
		// handler is several lines down. So: a file may contain a `void <call>(`
		// only if it also contains a `.catch(` — crude, but it fails the exact
		// shape (a lone fire-and-forget in a file that has no other promise) and
		// never has to parse a chain it cannot see the end of.
		const offenders: string[] = [];
		for (const { rel, source } of [...moduleSources('.ts'), ...moduleSources('.svelte')]) {
			const code = source
				.split('\n')
				.filter((l) => !/^\s*(\/\/|\*|<!--)/.test(l))
				.join('\n');
			if (/\bvoid\s+[A-Za-z_$][\w$]*[.(]/.test(code) && !/\.catch\s*\(/.test(code)) {
				offenders.push(rel);
			}
		}
		expect(offenders).toEqual([]);
	});
});
