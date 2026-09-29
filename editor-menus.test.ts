import { describe, expect, it, vi } from 'vitest';
import {
	contextMenuRegistry,
	editorMenus,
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
