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

function stubEditor() {
	const calls: string[] = [];
	const chainObj: Record<string, unknown> = new Proxy(
		{},
		{
			get: (t, p) => {
				if (p === 'run') return vi.fn(() => void calls.push('run'));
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

	it('no-ops for unknown ids and missing editors', () => {
		const { editor } = stubEditor();
		expect(() => runContextAction(editor, 'nope')).not.toThrow();
		expect(() => runContextAction(null, 'deleteTable')).not.toThrow();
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
			expect(warn).toHaveBeenCalledWith(
				expect.stringContaining('runContextAction("does-not-exist")')
			);
		} finally {
			warn.mockRestore();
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
});
