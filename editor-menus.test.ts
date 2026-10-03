import { describe, expect, it, vi } from 'vitest';
import {
	contextMenuRegistry,
	editorMenus,
	HREF_GATED_ACTION_IDS,
	TOGGLE_ACTION_IDS,
	isHrefGatedAction,
	registerContextAction,
	resolveMenuActions,
	unregisterContextAction
} from './editor-menus';

describe('editorMenus config', () => {
	it('every configured action id resolves in the registry', () => {
		for (const type of ['link', 'image', 'table', 'text'] as const) {
			for (const mode of ['edit', 'readonly'] as const) {
				for (const id of editorMenus[type][mode]) {
					expect(contextMenuRegistry[id], `${type}.${mode}.${id}`).toBeDefined();
				}
			}
		}
	});

	it('every registry key matches its action id', () => {
		for (const [id, action] of Object.entries(contextMenuRegistry)) {
			expect(action.id).toBe(id);
		}
	});

	it('the shipped config references the id sets rather than re-spelling them', () => {
		// The duplication this module's whole architecture exists to prevent, found
		// in the module's own DEFAULT CONFIG: `link.readonly` and `image.readonly`
		// each spelled `['open','copy']` (which IS `HREF_GATED_ACTION_IDS`) and
		// `text.edit` spelled the four toggle literals (which IS
		// `TOGGLE_ACTION_IDS`), ~600 lines from the sets that own those questions.
		//
		// Asserted as IDENTITY, not equality. Equality would keep passing if someone
		// edited one copy, which is the failure being fenced; identity passes only
		// while the config reads the same array.
		expect(editorMenus.link.readonly).toBe(HREF_GATED_ACTION_IDS);
		expect(editorMenus.image.readonly).toBe(HREF_GATED_ACTION_IDS);
		// The toggle half is a PREFIX rather than the whole list — `text.edit` also
		// carries bubbleLink/color/highlight/clear/copyText — so the check is
		// "the set leads, in order", which is what the spread guarantees and what a
		// hand-typed copy would not survive a reordering of.
		expect(editorMenus.text.edit.slice(0, TOGGLE_ACTION_IDS.length)).toEqual([
			...TOGGLE_ACTION_IDS
		]);
	});

	it('a NON-ITERABLE mode list degrades to an empty menu instead of throwing', () => {
		// `resolveMenuActions` runs inside a `$derived`, so a `TypeError` here is a
		// swallowed console error and a blanked menu — the exact outcome its guards
		// exist to prevent. The guards were `!ids`, which catches a MISSING list
		// and nothing else, and both of these are reachable from a plain-JS host
		// config that nothing type-checks.
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		try {
			expect(
				resolveMenuActions('link', false, {
					...editorMenus,
					link: {
						event: 'hover',
						edit: {},
						readonly: []
					}
				} as never)
			).toEqual([]);
			// A STRING is iterable, so it did not throw either — it iterated
			// CHARACTERS, emitting four bogus unknown-action warnings for one bad id.
			const warned = warn.mock.calls.flat().join('\n');
			expect(warned).not.toContain('"c"');
			expect(warned).toMatch(/missing context-menu list "link\.edit"/);
		} finally {
			warn.mockRestore();
		}
	});

	it('every action has exactly one implementation: run, hook or palette', () => {
		for (const action of Object.values(contextMenuRegistry)) {
			const impls = [action.run, action.hook, action.palette].filter((v) => v !== undefined);
			expect(impls, action.id).toHaveLength(1);
		}
	});

	it('readonly menus only contain consuming actions', () => {
		for (const type of ['link', 'image', 'table', 'text'] as const) {
			const readonly = resolveMenuActions(type, true).map((a) => a.id);
			expect(
				readonly.every((id) => id === 'open' || id === 'copy' || id === 'copyText'),
				type
			).toBe(true);
		}
	});

	it('table has no readonly actions; the readonly text menu is copy-only', () => {
		expect(resolveMenuActions('table', true)).toEqual([]);
		expect(resolveMenuActions('text', true).map((a) => a.id)).toEqual(['copyText']);
	});

	it('edit menus resolve to registry entries in config order', () => {
		expect(resolveMenuActions('link', false).map((a) => a.id)).toEqual([
			'open',
			'copy',
			'editLink',
			'removeLink'
		]);
		expect(resolveMenuActions('image', false).map((a) => a.id)).toEqual([
			'open',
			'copy',
			'editImage',
			'removeImage'
		]);
		// Table bubble is opened by the row/column handles; the full config
		// list is band-filtered by ContextBubble/TableHandles at render time.
		expect(resolveMenuActions('table', false).map((a) => a.id)).toEqual([
			'addRowBefore',
			'addRowAfter',
			'toggleHeaderRow',
			'deleteRow',
			'addColumnBefore',
			'addColumnAfter',
			'toggleHeaderColumn',
			'deleteColumn',
			'mergeOrSplit',
			'deleteTable'
		]);
		expect(resolveMenuActions('text', false).map((a) => a.id)).toEqual([
			'bold',
			'italic',
			'strike',
			'code',
			'bubbleLink',
			'color',
			'highlight',
			'clear',
			'copyText'
		]);
	});

	it('link and image default to the hover trigger', () => {
		expect(editorMenus.link.event).toBe('hover');
		expect(editorMenus.image.event).toBe('hover');
	});

	// The freeze is the documented guarantee that host mutation cannot leak
	// across instances — the action arrays are the bypassable level.
	it('the config is deeply frozen (arrays included)', () => {
		for (const type of ['link', 'image', 'table', 'text'] as const) {
			expect(Object.isFrozen(editorMenus[type])).toBe(true);
			expect(Object.isFrozen(editorMenus[type].edit)).toBe(true);
			expect(Object.isFrozen(editorMenus[type].readonly)).toBe(true);
		}
		expect(() => (editorMenus.text.edit as unknown as string[]).push('x')).toThrow();
	});

	it('drops unknown action ids with a dev warning instead of crashing', () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		try {
			const menus = {
				...editorMenus,
				text: {
					event: 'selection' as const,
					edit: ['bold', 'nope'] as never,
					readonly: [] as never
				}
			};
			expect(resolveMenuActions('text', false, menus).map((a) => a.id)).toEqual(['bold']);
			expect(warn).toHaveBeenCalledWith('Editor: unknown context-menu action "nope" — dropped.');
		} finally {
			warn.mockRestore();
		}
	});

	it('a host config missing a whole section degrades to an empty menu', () => {
		const { text: _dropped, ...rest } = editorMenus;
		expect(resolveMenuActions('text', false, rest as never)).toEqual([]);
	});

	it('only the text menu carries palette actions', () => {
		for (const type of ['link', 'image', 'table'] as const) {
			for (const action of resolveMenuActions(type, false)) {
				expect(action.palette, `${type}.${action.id}`).toBeUndefined();
			}
		}
		expect(
			resolveMenuActions('text', false)
				.filter((a) => a.palette)
				.map((a) => a.palette)
		).toEqual(['color', 'highlight']);
	});

	it('built-in actions are frozen; custom actions register/unregister frozen', () => {
		expect(Object.isFrozen(contextMenuRegistry.open)).toBe(true);
		registerContextAction({ id: '__probe', label: 'Probe', run: () => true });
		try {
			expect(contextMenuRegistry.__probe).toBeDefined();
			expect(Object.isFrozen(contextMenuRegistry.__probe)).toBe(true);
		} finally {
			unregisterContextAction('__probe');
		}
		expect(contextMenuRegistry.__probe).toBeUndefined();
	});

	it('deduplicates configured action ids', () => {
		const menus = {
			...editorMenus,
			text: {
				event: 'selection' as const,
				edit: ['bold', 'bold'] as never,
				readonly: [] as never
			}
		};
		expect(resolveMenuActions('text', false, menus).map((action) => action.id)).toEqual(['bold']);
	});

	it('validates custom implementations and restores overridden built-ins', () => {
		expect(() => registerContextAction({ id: '__empty', label: 'Empty' })).toThrow();
		expect(() =>
			registerContextAction({ id: '__bad-run', label: 'Bad run', run: 1 as never })
		).toThrow('run must be a function');
		expect(() =>
			registerContextAction({ id: '__bad-hook', label: 'Bad hook', hook: 'nope' as never })
		).toThrow('unknown hook');
		expect(() =>
			registerContextAction({ id: '__proto__', label: 'Proto', run: () => true })
		).not.toThrow();
		unregisterContextAction('__proto__');
		const original = contextMenuRegistry.open;
		const dispose = registerContextAction({ id: 'open', label: 'Custom open', run: () => true });
		expect(contextMenuRegistry.open?.label).toBe('Custom open');
		dispose();
		expect(contextMenuRegistry.open).toBe(original);
		registerContextAction({ id: 'open', label: 'Another open', run: () => true });
		unregisterContextAction('open');
		expect(contextMenuRegistry.open).toBe(original);
	});

	it('restores the built-in after two registrations of one id, in EITHER disposal order', () => {
		// The single captured `previous` this replaced could be abandoned, and
		// the symptom was invisible: two registrations of one id, disposed in
		// REGISTRATION order (the normal teardown order for two hosts, or one
		// host effect re-running), left the FIRST host's action installed
		// forever. The first disposer saw an entry that was not its own and gave
		// up — taking the built-in with it — and the second then restored the
		// first host instead. After both were gone, Open was a dead callback with
		// no error and no log.
		//
		// Both orders are asserted because a stack makes them equivalent, and an
		// implementation that only fixed LIFO would pass half of this.
		const original = contextMenuRegistry.open;
		for (const order of ['fifo', 'lifo'] as const) {
			const disposeA = registerContextAction({ id: 'open', label: 'A', run: () => true });
			const disposeB = registerContextAction({ id: 'open', label: 'B', run: () => true });
			expect(contextMenuRegistry.open?.label, order).toBe('B');
			// Removing the MIDDLE entry must not disturb the live top.
			if (order === 'fifo') {
				disposeA();
				expect(contextMenuRegistry.open?.label, order).toBe('B');
				disposeB();
			} else {
				disposeB();
				expect(contextMenuRegistry.open?.label, order).toBe('A');
				disposeA();
			}
			// Both hosts gone, so the BUILT-IN is what must be left.
			expect(contextMenuRegistry.open, order).toBe(original);
			// A second dispose is a no-op, not a second restore.
			disposeA();
			disposeB();
			expect(contextMenuRegistry.open, order).toBe(original);
		}
	});

	it('a disposer left pending by unregisterContextAction does not resurrect its entry', () => {
		// `unregisterContextAction` resets the stack, so a disposer issued before
		// it finds itself off the stack and does nothing. Without the stack reset
		// it would find its own entry, treat the removal as its own, and put a
		// superseded registration back on top of the built-in.
		const original = contextMenuRegistry.open;
		const stale = registerContextAction({ id: 'open', label: 'Stale', run: () => true });
		registerContextAction({ id: 'open', label: 'Newer', run: () => true });
		unregisterContextAction('open');
		expect(contextMenuRegistry.open).toBe(original);
		stale();
		expect(contextMenuRegistry.open).toBe(original);
	});
});

/**
 * The set of ids whose `run` consults `isSafeHref`, and the set the bubble
 * renders DISABLED for, are one fact with two homes — and the failure is silent
 * in the worst direction: an id in the first and not the second renders a live
 * button that refuses the click, which is precisely the state the disabled
 * attribute exists to prevent.
 *
 * It is a fence rather than a value pin because the ids are not a constant
 * anyone maintains by hand: they are whichever built-ins happen to call
 * `isSafeHref`. So the test derives one from the other. `copy` is the case that
 * matters — it gates exactly as `open` does, and a `=== 'open'` test missed it,
 * which is how the link card came to disable every action on an unsafe href.
 */
describe('HREF_GATED_ACTION_IDS agrees with the registry that gates on isSafeHref', () => {
	it('every built-in that consults isSafeHref is in the set', () => {
		for (const [id, action] of Object.entries(contextMenuRegistry)) {
			// `String(action.run)` rather than calling it: the question is which
			// ids CONTAIN the gate, and invoking a registry action to find out
			// would open tabs and write to the clipboard.
			if (!String(action.run).includes('isSafeHref')) continue;
			expect(HREF_GATED_ACTION_IDS, `${id} gates on isSafeHref`).toContain(id);
		}
	});

	it('every id in the set really does consult isSafeHref', () => {
		// The converse, so the set cannot rot into a list of ids that merely
		// LOOK like they need gating — which would disable a working action.
		for (const id of HREF_GATED_ACTION_IDS) {
			const action = contextMenuRegistry[id];
			expect(action, `${id} is a registry entry`).toBeDefined();
			expect(String(action.run), `${id} consults isSafeHref`).toContain('isSafeHref');
		}
	});

	it('the two built-ins it currently holds are the ones that gate', () => {
		expect([...HREF_GATED_ACTION_IDS].sort()).toEqual(['copy', 'open']);
	});

	it('isHrefGatedAction agrees with the set', () => {
		expect(isHrefGatedAction('open')).toBe(true);
		expect(isHrefGatedAction('copy')).toBe(true);
		// The recovery routes, which must never be gated — they are how a user
		// fixes or deletes an unsafe link.
		expect(isHrefGatedAction('editLink')).toBe(false);
		expect(isHrefGatedAction('removeLink')).toBe(false);
	});
});
