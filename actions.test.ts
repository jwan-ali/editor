/**
 * @vitest-environment jsdom
 */
import { describe, expect, it, vi } from 'vitest';
import {
	applyHighlight,
	applyTextColor,
	createEditorActions,
	runContextAction,
	withEditor
} from './actions';
import {
	contextActionFailedMessage,
	missingContextTypeWarning,
	registerContextAction,
	unknownContextActionWarning,
	unregisterContextAction
} from './editor-menus';

function stubEditor(runResult: boolean | undefined = undefined) {
	const calls: string[] = [];
	const chainObj: Record<string, unknown> = new Proxy(
		{},
		{
			get: (t, p) => {
				if (p === 'run')
					return vi.fn(() => {
						calls.push('run');
						return runResult;
					});
				return vi.fn(() => chainObj);
			}
		}
	);
	return {
		calls,
		editor: {
			chain: () => chainObj,
			view: { posAtDOM: () => 0 },
			state: {
				selection: { from: 0, to: 0, empty: true },
				doc: { textBetween: () => '', nodeAt: () => null }
			},
			getAttributes: () => ({})
		} as never
	};
}

describe('withEditor', () => {
	it('no-ops without an editor and runs with one', () => {
		const fn = vi.fn();
		withEditor(null, fn);
		withEditor(undefined, fn);
		expect(fn).not.toHaveBeenCalled();
		const { editor } = stubEditor();
		withEditor(editor, fn);
		expect(fn).toHaveBeenCalledTimes(1);
	});

	it('maps void (undefined) to true but preserves null/0/empty-string results', () => {
		const { editor } = stubEditor();
		expect(withEditor(editor, () => {})).toBe(true);
		expect(withEditor(editor, () => null)).toBe(null);
		expect(withEditor(editor, () => 0)).toBe(0);
		expect(withEditor(editor, () => '')).toBe('');
		expect(withEditor(editor, () => false)).toBe(false);
	});

	it('propagates a value type, not just the value (compile-time contract)', () => {
		// `withEditor` used to be TWO overloads — `(fn) => void` → `boolean`
		// first, generic `(fn) => T` → `T | boolean` second. TypeScript picks
		// the first applicable signature, and a value-returning callback is
		// assignable to a `void` parameter, so the value overload was DEAD:
		// every call typed as `boolean` while returning the value at runtime. A
		// rewiring host using this `internals` seam got a mistyped result.
		//
		// `IsExactlyBoolean` is the assertion: it resolves to `true` only when
		// the type IS `boolean`, so the `= false` below is a compile error under
		// the old overload pair. `pnpm check` is the runner for this case.
		//
		// Only the value case is asserted: a `() => {}` callback infers `T` as
		// `void`, so the void form honestly types as `void | boolean` and
		// cannot be distinguished from the broken one this way. Every in-repo
		// caller uses the BOUND form, whose `WithEditor` type is unchanged.
		type IsExactlyBoolean<T> = [T] extends [boolean]
			? [boolean] extends [T]
				? true
				: false
			: false;

		const { editor } = stubEditor();
		const fromValue = withEditor(editor, () => 'html');

		const valueIsNotMistyped: IsExactlyBoolean<typeof fromValue> = false;
		void valueIsNotMistyped;

		expect(fromValue).toBe('html');
		// A missing editor still reports `false` whatever the callback returns.
		expect(withEditor(null, () => 'html')).toBe(false);
		expect(withEditor(null, () => {})).toBe(false);
	});
});

describe('runContextAction', () => {
	it('dispatches anchor-less table commands with the table fallback', () => {
		const { editor } = stubEditor();
		// deleteTable is caret-scoped: no ctx needed.
		expect(() => runContextAction(editor, 'deleteTable')).not.toThrow();
		expect(() => runContextAction(editor, 'deleteTable', { type: 'table' })).not.toThrow();
	});

	it('dispatches anchored actions and warns in DEV on missing type', () => {
		const { editor } = stubEditor();
		const el = document.createElement('a');
		expect(() => runContextAction(editor, 'removeLink', { type: 'link', el })).not.toThrow();
		// Missing type with anchor: still dispatches (fallback) so clicks never no-op.
		expect(() => runContextAction(editor, 'removeLink', { el } as never)).not.toThrow();
	});

	it('derives the fallback type from the anchor (href → link, src → image)', async () => {
		const { registerContextAction, unregisterContextAction } = await import('./editor-menus');
		const seen: (string | undefined)[] = [];
		registerContextAction({
			id: '__typeProbe',
			label: 'Probe',
			run: (ctx) => void seen.push(ctx.type)
		});
		try {
			const { editor } = stubEditor();
			const el = document.createElement('a');
			runContextAction(editor, '__typeProbe', { el, href: 'https://x.example' } as never);
			runContextAction(editor, '__typeProbe', { el, src: '/u/x.png' } as never);
			runContextAction(editor, '__typeProbe', { el } as never);
			expect(seen).toEqual(['link', 'image', 'table']);
		} finally {
			unregisterContextAction('__typeProbe');
		}
	});

	it('no-ops for unknown ids and missing editors', () => {
		const { editor } = stubEditor();
		expect(() => runContextAction(editor, 'nope')).not.toThrow();
		expect(() => runContextAction(null, 'deleteTable')).not.toThrow();
	});

	it('blocks mutating actions on a readonly editor but keeps readonlySafe ones', async () => {
		const { registerContextAction, unregisterContextAction } = await import('./editor-menus');
		const run = vi.fn(() => true);
		registerContextAction({
			id: '__readonlySafeProbe',
			label: 'Probe',
			readonlySafe: true,
			run
		});
		try {
			const { editor } = stubEditor();
			(editor as Record<string, unknown>).isEditable = false;
			// Built-in non-mutating action dispatches (empty selection → false
			// result, but still dispatched — the propagated result mirrors the
			// action outcome, not just registry lookup).
			const emptyResult = runContextAction(editor, 'copyText');
			expect(emptyResult).toBe(false);
			// Non-empty selection copies successfully.
			const ed = editor as unknown as {
				state: {
					selection: { from: number; to: number; empty: boolean };
					doc: { textBetween: () => string };
				};
			};
			ed.state.selection = { from: 0, to: 5, empty: false };
			(ed.state.doc as { textBetween: () => string }).textBetween = () => 'hello';
			const writeText = vi.fn(async () => {});
			const nav = navigator as unknown as { clipboard?: unknown };
			const origClipboard = nav.clipboard;
			Object.defineProperty(navigator, 'clipboard', {
				value: { writeText },
				configurable: true
			});
			try {
				expect(await runContextAction(editor, 'copyText')).toBe(true);
			} finally {
				if (origClipboard === undefined) {
					// jsdom has no clipboard by default — remove the mock.
					delete nav.clipboard;
				} else {
					Object.defineProperty(navigator, 'clipboard', {
						value: origClipboard,
						configurable: true
					});
				}
			}
			// …mutating ones do not…
			expect(runContextAction(editor, 'deleteTable', { type: 'table' })).toBe(false);
			// …and a custom host action carrying the flag dispatches too.
			expect(runContextAction(editor, '__readonlySafeProbe', { type: 'text' })).toBe(true);
			expect(run).toHaveBeenCalledTimes(1);
		} finally {
			unregisterContextAction('__readonlySafeProbe');
		}
	});

	it('returns true when dispatched, false for unknown ids and missing editors', () => {
		const { editor } = stubEditor();
		expect(runContextAction(editor, 'deleteTable')).toBe(true);
		expect(runContextAction(editor, 'nope')).toBe(false);
		expect(runContextAction(null, 'deleteTable')).toBe(false);
		expect(runContextAction(undefined, 'deleteTable')).toBe(false);
	});

	it('warns in DEV on unknown ids', () => {
		const { editor } = stubEditor();
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		try {
			runContextAction(editor, 'does-not-exist');
			// The shared `unknownContextActionWarning` string, asserted EQUAL to
			// the builder rather than `stringContaining` a local phrase. The
			// previous assertion pinned this file's own dialect
			// (`runContextAction("…"): unknown action — dropped.`) and therefore
			// DEFENDED the divergence from `editor-menus.ts` that
			// docs/editor.md claims was single-sourced. Comparing against the
			// builder means the two surfaces can never drift again — and it still
			// fails if the id is dropped from the message.
			expect(warn).toHaveBeenCalledWith(unknownContextActionWarning('does-not-exist'));
			expect(warn.mock.calls[0][0]).toContain('does-not-exist');
		} finally {
			warn.mockRestore();
		}
	});

	it('warns in DEV on a missing type, from the shared builder', () => {
		// Same single-dialect discipline as the unknown-id case above. This one
		// was an inline template literal, and it was the module's only `console.*`
		// call without the `Editor: ` prefix that the other 39 carry.
		const { editor } = stubEditor();
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const el = document.createElement('a');
		try {
			runContextAction(editor, 'open', { el });
			expect(warn).toHaveBeenCalledWith(missingContextTypeWarning('open'));
		} finally {
			warn.mockRestore();
		}
	});

	it('logs a REJECTED async action instead of folding it to a silent false', async () => {
		// The fault that motivated `contextActionFailedMessage`. A host-registered
		// async action — an upload, a copy — that rejects used to become `false`
		// with no log, which is the same value a DECLINED action returns, so the
		// documented contract made the failure look deliberate. The synchronous
		// throw on the same path was already logged; only the async arm was mute.
		const boom = new Error('host upload failed');
		registerContextAction({
			id: '__rejecting',
			label: 'Rejecting',
			run: () => Promise.reject(boom)
		});
		const { editor } = stubEditor();
		const error = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			await expect(runContextAction(editor, '__rejecting')).resolves.toBe(false);
			expect(error).toHaveBeenCalledWith(contextActionFailedMessage('__rejecting'), boom);
		} finally {
			error.mockRestore();
			unregisterContextAction('__rejecting');
		}
	});

	it('does NOT log a declined async action', async () => {
		// The other direction, so the test above is not passing for the wrong
		// reason: `false` is a decline, not a fault, and logging it would make the
		// real faults unfindable.
		registerContextAction({
			id: '__declining',
			label: 'Declining',
			run: () => Promise.resolve(false)
		});
		const { editor } = stubEditor();
		const error = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			await expect(runContextAction(editor, '__declining')).resolves.toBe(false);
			expect(error).not.toHaveBeenCalled();
		} finally {
			error.mockRestore();
			unregisterContextAction('__declining');
		}
	});

	it('logs a SYNCHRONOUS throw with the same shared string', () => {
		const boom = new Error('host action threw');
		registerContextAction({
			id: '__throwing',
			label: 'Throwing',
			run: () => {
				throw boom;
			}
		});
		const { editor } = stubEditor();
		const error = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			expect(runContextAction(editor, '__throwing')).toBe(false);
			expect(error).toHaveBeenCalledWith(contextActionFailedMessage('__throwing'), boom);
		} finally {
			error.mockRestore();
			unregisterContextAction('__throwing');
		}
	});
});

describe('applyTextColor / applyHighlight', () => {
	it('sets and unsets colors without an editor crash', () => {
		const { editor, calls } = stubEditor();
		applyTextColor(editor, '#ef4444');
		applyTextColor(editor, null);
		applyHighlight(editor, '#fef08a');
		applyHighlight(editor, null);
		expect(calls.length).toBe(4);
		applyTextColor(null, '#ef4444');
		applyHighlight(undefined, '#fef08a');
	});

	it('propagates failed commands and rejects unsafe style values', () => {
		const failed = stubEditor(false);
		expect(applyTextColor(failed.editor, '#ef4444')).toBe(false);
		expect(applyHighlight(failed.editor, '#fef08a')).toBe(false);
		const editor = stubEditor(true).editor;
		expect(applyTextColor(editor, 'red; position: fixed')).toBe(false);
		expect(applyHighlight(editor, 'url(https://example.com/x)')).toBe(false);
	});
});

describe('createEditorActions', () => {
	it('binds helpers to a lazy getter', () => {
		const { editor } = stubEditor();
		let current: unknown = null;
		const actions = createEditorActions(() => current as never);
		const fn = vi.fn();
		actions.withEditor(fn);
		expect(fn).not.toHaveBeenCalled();
		current = editor;
		actions.withEditor(fn);
		expect(fn).toHaveBeenCalledTimes(1);
		actions.applyTextColor('#ef4444');
		actions.applyHighlight(null);
		actions.runContextAction('deleteTable', { type: 'table' });
	});

	it('gates both URL-consuming readonly actions on isSafeHref', () => {
		// `open` and `copy` are the only two actions that act on an anchor
		// destination, and `copy` shipped with no gate while `open` had one an
		// inch above it. Both are `readonlySafe`, so they dispatch over legacy
		// stored content that predates `hasSafeContentAttributes` — a
		// `javascript:` href that renders as inert text in the bubble still
		// reached the clipboard.
		const { editor } = stubEditor();
		for (const id of ['open', 'copy'] as const) {
			for (const href of ['javascript:alert(1)', 'data:text/html,<script>', '']) {
				const result = runContextAction(editor, id, { type: 'link', href });
				expect(result, `${id} ${href}`).toBe(false);
			}
			// A safe href still dispatches.
			expect(runContextAction(editor, id, { type: 'link', href: '/kb/page' }), id).not.toBe(false);
		}
	});
});
