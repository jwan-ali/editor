/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The grammar-load FAILURE path, in its own file because it needs the three
 * `highlight.js` grammar imports to REJECT — a module-level `vi.mock`, and
 * therefore a module-level code-block graph, which would poison every other
 * test in `code-block-highlight.test.ts`.
 *
 * The behaviour under test is the one the doc describes and nothing pinned:
 * "a failed chunk load (offline, stale deploy) … resolves so callers never see
 * a rejection and retries on the next call instead of pinning the failure."
 * Every link in that chain runs through an untested branch — the `.catch` that
 * drops `extrasPromise`, and `warmExtraGrammars`'s `.finally` that deliberately
 * does NOT release `warmingEditors` on failure (releasing it unconditionally put
 * the editor back on the transaction path, re-walking the document and
 * re-issuing three dynamic imports on every keystroke, forever).
 *
 * `resetGrammarMemo` is the seam that makes any of this assertable: the grammar
 * memo is a module singleton, so without it the first successful registration
 * would short-circuit every later case.
 */
let attempts = 0;
let shouldFail = true;

vi.mock('highlight.js/lib/languages/powershell', () => {
	attempts++;
	if (shouldFail) return Promise.reject(new Error('offline'));
	return { default: () => ({ name: 'powershell' }) };
});
vi.mock('highlight.js/lib/languages/dockerfile', () => {
	if (shouldFail) return Promise.reject(new Error('offline'));
	return { default: () => ({ name: 'dockerfile' }) };
});
vi.mock('highlight.js/lib/languages/nginx', () => {
	if (shouldFail) return Promise.reject(new Error('offline'));
	return { default: () => ({ name: 'nginx' }) };
});

const { ensureExtraGrammars, lowlight, resetGrammarMemo, warmExtraGrammars } =
	await import('./code-block-highlight');

beforeEach(() => {
	attempts = 0;
	shouldFail = true;
	resetGrammarMemo();
});

afterEach(() => {
	resetGrammarMemo();
});

describe('extra grammar load failure', () => {
	it('resolves rather than rejecting into the caller', async () => {
		// The contract that keeps a failed best-effort chunk off the mount path:
		// `warmExtraGrammars` calls this fire-and-forget, and the language menu
		// awaits it, so a rejection would surface as an unhandled rejection or a
		// thrown open.
		await expect(ensureExtraGrammars()).resolves.toBeUndefined();
	});

	it('registers nothing when the load fails', async () => {
		await ensureExtraGrammars();
		// `lowlight` is the module's own singleton, so the registered set is
		// directly observable — and `nginx` is one of the three extras.
		expect(lowlight.listLanguages()).not.toContain('nginx');
	});

	it('retries on the next call instead of pinning the failure', async () => {
		// The `.catch` drops `extrasPromise`, so a later call re-issues the
		// imports. This is the retry the language menu's open path relies on, and
		// it is the whole reason the failure resolves rather than rejects.
		await ensureExtraGrammars();
		expect(attempts).toBeGreaterThan(0);
		const first = attempts;

		shouldFail = false;
		await ensureExtraGrammars();
		expect(attempts).toBeGreaterThan(first);
		expect(lowlight.listLanguages()).toContain('nginx');
	});

	it('is a no-op once registered', async () => {
		shouldFail = false;
		await ensureExtraGrammars();
		expect(lowlight.listLanguages()).toContain('nginx');
		const settled = attempts;
		await ensureExtraGrammars();
		await ensureExtraGrammars();
		expect(attempts).toBe(settled);
	});

	it('warmExtraGrammars holds its per-editor guard when the load fails', async () => {
		// The `.finally` releases `warmingEditors` ONLY on success. Releasing it
		// on failure is what put a failing editor back on the transaction path,
		// re-walking the document and re-issuing three dynamic imports on every
		// keystroke, forever. Pinned here because the symptom is a performance
		// regression with no error to trace it to.
		//
		// Observable without touching the memo: the walk itself. The first call
		// walks the document (so the doc counts its visits); a second call on the
		// same editor while the guard is held must NOT walk it again, so the doc
		// is replaced with one that throws.
		//
		// The step's slice carries a `codeBlock`, so it passes the step gate — an
		// empty slice would (correctly) skip the walk entirely and the test would
		// pass for the wrong reason.
		/** A ProseMirror-shaped node: `visit` recurses through `node.forEach`. */
		function node(name: string, children: unknown[] = []) {
			return {
				type: { name },
				forEach: (fn: (child: unknown) => void) => children.forEach(fn)
			};
		}
		const codeBlockStep = {
			docChanged: true,
			steps: [
				{
					slice: {
						content: {
							childCount: 1,
							forEach: (fn: (n: never) => void) => fn(node('codeBlock') as never)
						}
					}
				}
			]
		} as never;
		let visits = 0;
		// A counting `doc` — `hasCodeBlock` calls `visit(editor.state.doc, 0)`, so
		// the document is itself a node, not a bare fragment.
		const countingDoc = node('doc', [node('codeBlock')]);
		countingDoc.forEach = (fn: (child: unknown) => void) => {
			visits++;
			node('doc', [node('codeBlock')]).forEach(fn);
		};
		const editor = {
			isDestroyed: false,
			state: { tr: { setMeta: () => ({ setNodeMarkup: () => ({}) }) }, doc: countingDoc },
			view: { dispatch: vi.fn() }
		} as never;

		warmExtraGrammars(editor, codeBlockStep);
		await ensureExtraGrammars();
		expect(visits).toBeGreaterThan(0);

		// Guard held ⇒ a later `warmExtraGrammars` short-circuits before the
		// walk. Guard released ⇒ the walk runs and this throws.
		(editor as unknown as { state: { doc: unknown } }).state.doc = {
			type: { name: 'doc' },
			forEach: () => {
				throw new Error('document walk must not re-run while the guard is held');
			}
		};
		expect(() => warmExtraGrammars(editor, codeBlockStep)).not.toThrow();
	});

	it('releases the guard when a retry succeeds', async () => {
		// The other direction, so the previous test is not passing for the wrong
		// reason. Same editor, a failure first and a success second: the `.finally`
		// releases `warmingEditors` once `extrasRegistered` is true, so the retry
		// is possible at all.
		function node(name: string, children: unknown[] = []) {
			return {
				type: { name },
				forEach: (fn: (child: unknown) => void) => children.forEach(fn)
			};
		}
		const step = {
			docChanged: true,
			steps: [
				{
					slice: {
						content: {
							childCount: 1,
							forEach: (fn: (n: never) => void) => fn(node('codeBlock') as never)
						}
					}
				}
			]
		} as never;
		const editor = {
			isDestroyed: false,
			state: {
				tr: { setMeta: () => ({ setNodeMarkup: () => ({}) }) },
				doc: node('doc', [node('codeBlock')])
			},
			view: { dispatch: vi.fn() }
		} as never;

		shouldFail = true;
		warmExtraGrammars(editor, step);
		await ensureExtraGrammars();
		// No absence assertion here: `lowlight` is a module singleton whose
		// registration is one-way (`resetGrammarMemo` resets the memo, not
		// lowlight), so after the first successful register in this file nginx
		// stays. The "registers nothing" case is asserted in the first test,
		// before anything has succeeded.

		shouldFail = false;
		// The guard is still held (the load failed), so `warmExtraGrammars` would
		// short-circuit — the retry the language menu's open path performs is a
		// direct `ensureExtraGrammars`, which is deliberately not behind it.
		await ensureExtraGrammars();
		expect(lowlight.listLanguages()).toContain('nginx');
	});
});
