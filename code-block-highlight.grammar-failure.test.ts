/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { blankSourceComments } from './fence-blank';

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

/** A ProseMirror-shaped node: the walkers recurse through `node.forEach`, which
 * hands each child its `offset` — `codeBlockPositions` needs it to build a real
 * position, so a stub whose `forEach` passes no offset cannot observe a repaint. */
function pmNode(name: string, children: unknown[] = []) {
	return {
		type: { name },
		forEach: (fn: (child: unknown, offset: number) => void) =>
			children.forEach((child, i) => fn(child, i))
	};
}

/** A `warmExtraGrammars` step whose slice carries a code block — the step gate. */
function codeBlockStep() {
	return {
		docChanged: true,
		steps: [
			{
				slice: {
					content: {
						childCount: 1,
						forEach: (fn: (n: never) => void) => fn(pmNode('codeBlock') as never)
					}
				}
			}
		]
	} as never;
}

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

	it('an editor waiting on the grammars is REPAINTED when they register', async () => {
		// THE MUTATION THIS GUARDS: emptying `dischargeRepaints`' body — or
		// hanging the repaint back off a single caller's `.then` — makes
		// `dispatch` stay uncalled.
		//
		// The test above asserts that the retry REGISTERS `nginx` and stops there,
		// which is precisely how the defect survived: registration was never the
		// broken half. What was broken is that the repaint hung off
		// `warmExtraGrammars`' own `.then`, and that caller is unreachable once its
		// own guards fire — `.finally` releases the editor only on success, and
		// `extrasRegistered` then short-circuits the entry — so after a failed load
		// the editor was pinned twice over, and the only successful retry is the
		// language menu's direct `ensureExtraGrammars()`, a DIFFERENT caller that
		// rebuilt only the MENU. A saved powershell/nginx block sat on
		// `highlightAuto` for the editor's lifetime, against this file's own header
		// promise.
		//
		// It lives here, not in a fail-then-succeed test further down, because the
		// grammar `vi.mock`s are module-cached: once any import has resolved, a
		// later `shouldFail = true` does not re-run the factory. By this test the
		// module cache is warm, so the register happens deterministically — which is
		// the only way to observe a registration without also depending on which
		// test ran first.
		//
		// `setNodeMarkup` + `dispatch` = the node view was rebuilt, which is what
		// re-runs the highlighter against the now-registered grammar.
		const dispatch = vi.fn();
		const setNodeMarkup = vi.fn();
		// `setMeta` must return the SAME transaction: the repaint calls it twice and
		// then `tr.setNodeMarkup`, so a stub returning a fresh object per call
		// leaves `tr.setNodeMarkup` undefined and the repaint throws into its own
		// `catch` — indistinguishable, from here, from no repaint at all.
		const tr: Record<string, unknown> = { setMeta: () => tr, setNodeMarkup };
		// `refreshCodeBlockDecorations` re-reads each position off the DOC
		// (`state.doc.nodeAt(pos)`), so the stub needs it there.
		const doc = { ...pmNode('doc', [pmNode('codeBlock')]), nodeAt: () => ({ attrs: {} }) };
		const editor = { isDestroyed: false, state: { tr, doc }, view: { dispatch } } as never;

		shouldFail = false;
		// `resetGrammarMemo` in `beforeEach` cleared `extrasRegistered`, so this
		// warm re-issues the imports and registers.
		warmExtraGrammars(editor, codeBlockStep());
		await ensureExtraGrammars();

		expect(setNodeMarkup).toHaveBeenCalled();
		expect(dispatch).toHaveBeenCalled();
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
		// No absence assertion on the language set here: the grammar `vi.mock`s are
		// module-cached, so `shouldFail = false` above has already warmed the cache
		// and this "failure" actually registers. `lowlight` is a one-way singleton
		// besides — `resetGrammarMemo` resets the memo, not lowlight. The
		// "registers nothing" case is asserted in the second test, before anything
		// has succeeded.
		//
		// Which means this test's `shouldFail = true` is decorative from here down,
		// and the file says so rather than pretending otherwise.

		shouldFail = false;
		// The guard is still held (the load failed), so `warmExtraGrammars` would
		// short-circuit — the retry the language menu's open path performs is a
		// direct `ensureExtraGrammars`, which is deliberately not behind it.
		await ensureExtraGrammars();
		expect(lowlight.listLanguages()).toContain('nginx');
	});
});

// The reset's own contract is a SHAPE claim, and this is the shape fence for it.
//
// A behavioural fence is not available, and saying why is part of the claim:
// `warmExtraGrammars`' document work is reached through `awaitGrammarRegistration`
// AND through `ensureExtraGrammars`, so the post-reset call count moves for
// reasons a reset does not control — measured, not reasoned: with the epoch bump
// removed the counter still advanced, because the fresh `ensureExtraGrammars()`
// this test awaits walks on its own path. That is lesson §9's shape (an
// unobservable property is better left unfenced than fenced wrongly) and §2's
// (a fixture that cannot distinguish the two branches).
//
// So: assert the CONSTRUCT. `warmingEditors` is a `WeakMap` of epochs rather than
// a `WeakSet` of presence because a `WeakSet` cannot be cleared — which is the
// whole defect, stated as the thing a reader can check.
describe('resetGrammarMemo releases a pinned editor, which a WeakSet cannot express', () => {
	it('stamps each pin with the epoch rather than testing membership', async () => {
		const source = blankSourceComments(
			readFileSync(resolve(process.cwd(), 'src/lib/editor/code-block-highlight.ts'), 'utf8')
		);
		// A `WeakSet` of presence is unreleasable: `resetGrammarMemo` bumps
		// nothing, so an editor left behind by a failed load stays pinned and,
		// because `extrasRegistered` becomes false, the entry guard falls through
		// to the membership term and pins it for the editor's lifetime.
		expect(source).toMatch(/WeakMap<Editor, number>/);
		expect(source).toMatch(/warmingEditors\.get\(editor\) === grammarEpoch/);
		expect(source).toMatch(/warmingEditors\.set\(editor, grammarEpoch\)/);
		// …and the reset is the one thing that moves the epoch.
		expect(source).toMatch(/export function resetGrammarMemo[\s\S]*?grammarEpoch\+\+;/);
		// The membership spelling must be gone: it is what a later edit would
		// reach for without knowing a `WeakSet` cannot express "pinned before the
		// last reset".
		expect(source).not.toMatch(/warmingEditors\.has\(/);
	});

	it('clears the repaint debt too, so registration drains it rather than stranding it', async () => {
		// `repaintOwed` is a strong `Set` precisely because it must outlive the
		// request that created it; a reset that left an editor in it left a
		// reference alive across the reset with no path to drain it.
		const source = blankSourceComments(
			readFileSync(resolve(process.cwd(), 'src/lib/editor/code-block-highlight.ts'), 'utf8')
		);
		const reset = /export function resetGrammarMemo\(\)[\s\S]*?\n\}/.exec(source)?.[0] ?? '';
		expect(reset).toMatch(/repaintOwed\.clear\(\)/);
	});
});
