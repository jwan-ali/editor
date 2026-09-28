/**
 * @vitest-environment jsdom
 *
 * `panel-focus.ts` was the only non-test module in the editor with no test file
 * (alongside `slash-handlers.ts`, a registry with no logic). It has two exports
 * feeding five production call sites — MenuPanel, PalettePanel, TableGrid,
 * `find.svelte.ts`'s close hook and `context-menu.svelte.ts`'s link-form close —
 * and it owns focus, which is the easiest thing in the module to regress
 * silently. Every branch below is one that a plausible edit could break.
 */
import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import {
	deferDocumentRefocus,
	escapeToClose,
	focusEditor,
	focusPanelOnOpen,
	isSameLiveEditor
} from './panel-focus';

/** Flush the microtask `deferDocumentRefocus` defers on. */
const flush = () => Promise.resolve().then(() => {});

type EditorStub = {
	isDestroyed: boolean;
	/** Every `focus(position, options)` call, so the scroll policy is assertable. */
	focusCalls: { position: unknown; options: unknown }[];
	chain: () => { focus: (sel?: unknown, o?: unknown) => { run: () => boolean } };
};

function mockEditor(): EditorStub {
	const focusCalls: { position: unknown; options: unknown }[] = [];
	return {
		isDestroyed: false,
		focusCalls,
		chain: () => ({
			focus: (position: unknown, options: unknown) => {
				focusCalls.push({ position, options });
				return { run: () => true };
			}
		})
	};
}

/** A focusable row the panel can land on. */
function makePanel(count = 3): { root: HTMLElement; rows: HTMLButtonElement[] } {
	const root = document.createElement('div');
	const rows: HTMLButtonElement[] = [];
	for (let i = 0; i < count; i++) {
		const b = document.createElement('button');
		b.textContent = `row ${i}`;
		root.appendChild(b);
		rows.push(b);
	}
	document.body.appendChild(root);
	return { root, rows };
}

beforeEach(() => {
	document.body.replaceChildren();
});

afterEach(() => {
	document.body.replaceChildren();
	vi.restoreAllMocks();
});

describe('focusPanelOnOpen', () => {
	it('focuses the preferred row when focus is already inside the panel', () => {
		// The re-render case: a palette swap or a content change re-runs the
		// effect with focus parked in the panel.
		const { root, rows } = makePanel();
		rows[1].focus();
		expect(focusPanelOnOpen(root, null, 'button')).toBe(true);
		expect(document.activeElement).toBe(rows[0]);
	});

	it('prefers the first enabled row when the preferred match is disabled', () => {
		const { root, rows } = makePanel();
		rows[0].setAttribute('disabled', '');
		rows[1].focus();
		expect(focusPanelOnOpen(root, null, 'button')).toBe(true);
		expect(document.activeElement).toBe(rows[1]);
	});

	it('focuses nothing when every match is disabled', () => {
		const { root, rows } = makePanel();
		for (const r of rows) r.setAttribute('disabled', '');
		expect(focusPanelOnOpen(root, null, 'button')).toBe(false);
	});

	it('reports an invalid selector instead of swallowing it forever', () => {
		// A malformed selector throws in EVERY engine (unlike `matches()`, whose
		// catch here is jsdom-specific), so this catch has no benign cause: a typo
		// or a class renamed in a component without the state module following it
		// turns keyboard focus-on-open into a silent no-op for the rest of the
		// process's life. `selector` is caller-supplied on an `internals` seam, so
		// the DEV log names it — otherwise the panel just "never focuses" and
		// nobody knows why.
		const { root } = makePanel();
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		try {
			expect(focusPanelOnOpen(root, null, 'button[')).toBe(false);
			if (import.meta.env.DEV) {
				expect(warn).toHaveBeenCalledWith(
					expect.stringContaining('panel focus selector is invalid'),
					'button[',
					expect.anything()
				);
			}
		} finally {
			warn.mockRestore();
		}
	});

	it('focuses on a keyboard-opened panel (the trigger matches :focus-visible)', () => {
		const { root, rows } = makePanel();
		const trigger = document.createElement('button');
		document.body.appendChild(trigger);
		trigger.focus();
		// jsdom has no :focus-visible heuristic, so stub the one call that
		// decides it. The conditional contract is the thing under test.
		trigger.matches = ((s: string) => s === ':focus-visible') as never;
		expect(focusPanelOnOpen(root, trigger, 'button')).toBe(true);
		expect(document.activeElement).toBe(rows[0]);
	});

	it('leaves focus on the trigger for a mouse-opened panel', () => {
		const { root } = makePanel();
		const trigger = document.createElement('button');
		document.body.appendChild(trigger);
		trigger.focus();
		// Focus is on the trigger and it is NOT :focus-visible → mouse open.
		trigger.matches = (() => false) as never;
		expect(focusPanelOnOpen(root, trigger, 'button')).toBe(false);
		expect(document.activeElement).toBe(trigger);
	});

	it('is a no-op without a root, a match, or a connected target', () => {
		const { root } = makePanel();
		expect(focusPanelOnOpen(null, null, 'button')).toBe(false);
		expect(focusPanelOnOpen(root, null, '.nope')).toBe(false);

		// A target that has left the document: focusing it would strand
		// focus on a detached node.
		const detached = document.createElement('div');
		expect(focusPanelOnOpen(detached, null, 'button')).toBe(false);
	});

	it('survives a throwing querySelector and a throwing :focus-visible', () => {
		const { root } = makePanel();
		const bad = {
			querySelector: () => {
				throw new Error('nope');
			}
		} as unknown as HTMLElement;
		expect(focusPanelOnOpen(bad, null, 'button')).toBe(false);

		const trigger = document.createElement('button');
		document.body.appendChild(trigger);
		trigger.focus();
		trigger.matches = (() => {
			throw new Error('unsupported selector');
		}) as never;
		// Mouse-open path keeps focus rather than throwing out of onMount.
		expect(focusPanelOnOpen(root, trigger, 'button')).toBe(false);
	});
});

describe('deferDocumentRefocus', () => {
	function stubChain(editor: EditorStub) {
		const run = vi.fn(() => true);
		editor.chain = () => ({ focus: () => ({ run }) });
		return run;
	}

	it('reclaims the document when focus would be lost to body', async () => {
		// The case the function exists for: a keyboard/✕ close unmounts the
		// panel that had focus, so activeElement falls back to body.
		const editor = mockEditor();
		const run = stubChain(editor);
		document.body.focus();
		deferDocumentRefocus({ getEditor: () => editor as never });
		await flush();
		expect(run).toHaveBeenCalledTimes(1);
	});

	it('reclaims when activeElement is a detached node (the unmounted panel)', async () => {
		const editor = mockEditor();
		const run = stubChain(editor);
		// A connected, non-body activeElement is left alone; a DETACHED one is
		// the unmounted panel, which is the case it must reclaim.
		const orphan = document.createElement('button');
		document.body.appendChild(orphan);
		orphan.focus();
		orphan.remove();
		deferDocumentRefocus({ getEditor: () => editor as never });
		await flush();
		expect(run).toHaveBeenCalledTimes(1);
	});

	it('leaves focus alone when it is parked on a live element', async () => {
		// An outside click's default focus, or a Tab move: the user moved
		// focus deliberately, so reclaiming would steal it from a host control.
		const editor = mockEditor();
		const run = stubChain(editor);
		const hostField = document.createElement('input');
		document.body.appendChild(hostField);
		hostField.focus();
		deferDocumentRefocus({ getEditor: () => editor as never });
		await flush();
		expect(run).not.toHaveBeenCalled();
		expect(document.activeElement).toBe(hostField);
	});

	it('skips when another panel owns the slot by the time the tick resolves', async () => {
		const editor = mockEditor();
		const run = stubChain(editor);
		deferDocumentRefocus({ getEditor: () => editor as never, getOpenMenu: () => 'color' });
		await flush();
		expect(run).not.toHaveBeenCalled();
	});

	it('skips when the editor was torn down or swapped before the tick', async () => {
		const stale = mockEditor();
		const run = stubChain(stale);
		// Destroyed between the close and the tick.
		stale.isDestroyed = true;
		deferDocumentRefocus({ getEditor: () => stale as never });
		await flush();
		expect(run).not.toHaveBeenCalled();

		// Swapped: a remount (the load-failure Retry) builds a new Editor, and
		// focusing the old one would act on a detached document.
		const old = mockEditor();
		const oldRun = stubChain(old);
		const fresh = mockEditor();
		let current: EditorStub = old;
		deferDocumentRefocus({ getEditor: () => current as never });
		current = fresh;
		await flush();
		expect(oldRun).not.toHaveBeenCalled();
	});

	it('is a no-op without an editor, and contains a destroy race', async () => {
		deferDocumentRefocus({ getEditor: () => null });
		await flush();

		const editor = mockEditor();
		// Destroyed between the read and the chain call.
		editor.chain = () => ({
			focus: () => ({
				run: () => {
					throw new Error('destroyed');
				}
			})
		});
		editor.isDestroyed = false;
		expect(() => deferDocumentRefocus({ getEditor: () => editor as never })).not.toThrow();
		await flush();
	});
});

describe('focusEditor', () => {
	it('passes scrollIntoView: false — reclaiming the caret is not showing it', () => {
		// The policy, and the reason this seam exists. tiptap's `focus` command
		// defaults to `scrollIntoView: true`, so the bare `chain().focus()` the
		// two bubbles spelled inline scrolled the viewport to the caret on every
		// Escape and every dispatched table action, while every panel and
		// find-bar close refocused without scrolling.
		const editor = mockEditor();
		expect(focusEditor(editor as never)).toBe(true);
		expect(editor.focusCalls).toEqual([
			{ position: undefined, options: { scrollIntoView: false } }
		]);
	});

	it('is the same policy the deferred reclaim uses', async () => {
		// One policy, two timings: both halves go through this function, so a
		// bubble's keyboard close and a panel's walk-away close cannot drift.
		const editor = mockEditor();
		document.body.focus();
		deferDocumentRefocus({ getEditor: () => editor as never });
		await flush();
		expect(editor.focusCalls).toEqual([
			{ position: undefined, options: { scrollIntoView: false } }
		]);
	});

	it('is a no-op for a missing, null or destroyed editor, and survives a throw', () => {
		expect(focusEditor(null)).toBe(false);
		expect(focusEditor(undefined)).toBe(false);
		const destroyed = mockEditor();
		destroyed.isDestroyed = true;
		expect(focusEditor(destroyed as never)).toBe(false);
		expect(destroyed.focusCalls).toEqual([]);
		// Torn down between the liveness read and the chain call.
		const racing = mockEditor();
		racing.chain = () => ({
			focus: () => ({
				run: () => {
					throw new Error('destroyed');
				}
			})
		});
		expect(focusEditor(racing as never)).toBe(false);
	});
});

describe('isSameLiveEditor', () => {
	it('requires identity, and a live instance', () => {
		const a = mockEditor();
		const b = mockEditor();
		expect(isSameLiveEditor(() => a as never, a as never)).toBe(true);
		// A remount swaps the instance: the old one must not be used.
		expect(isSameLiveEditor(() => b as never, a as never)).toBe(false);
		expect(isSameLiveEditor(() => a as never, null)).toBe(false);
		a.isDestroyed = true;
		expect(isSameLiveEditor(() => a as never, a as never)).toBe(false);
	});
});

describe('escapeToClose', () => {
	it('closes on Escape and stops the key reaching the enclosing surface', () => {
		const close = vi.fn();
		const handler = escapeToClose(close);
		const e = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true, bubbles: true });
		handler(e);
		expect(close).toHaveBeenCalledTimes(1);
		// Load-bearing: the find bar and link form sit inside a panel whose own
		// keydown would otherwise close the panel as well.
		expect(e.cancelBubble).toBe(true);
	});

	it('ignores every other key', () => {
		const close = vi.fn();
		const handler = escapeToClose(close);
		for (const key of ['Enter', 'a', 'Tab', 'ArrowDown', ' ']) {
			handler(new KeyboardEvent('keydown', { key }));
		}
		expect(close).not.toHaveBeenCalled();
	});

	it('reads the thunk at press time, so a swapped callback is honoured', () => {
		let current = vi.fn();
		const handler = escapeToClose(() => current());
		handler(new KeyboardEvent('keydown', { key: 'Escape' }));
		const next = vi.fn();
		current = next;
		handler(new KeyboardEvent('keydown', { key: 'Escape' }));
		expect(current).toHaveBeenCalledTimes(1);
	});
});
