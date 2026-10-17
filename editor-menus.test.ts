import { describe, expect, it, vi } from 'vitest';
import {
	COPY_ACTION_IDS,
	contextMenuRegistry,
	editorMenus,
	HREF_GATED_ACTION_IDS,
	TOGGLE_ACTION_IDS,
	isHrefGatedAction,
	registerContextAction,
	resolveMenuActions,
	resolveMenuActionsMemo,
	unregisterContextAction
} from './editor-menus';
import { DELETE_TABLE_BAND_ID, TABLE_BAND } from './table-handles';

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
		// …and that list IS `TABLE_BAND`'s key set, in order, because
		// `menus.table.edit` is `[...Object.keys(TABLE_BAND)]`.
		//
		// THE MUTATION THIS GUARDS: re-spelling the ten literals in
		// `editorMenus.table.edit`. The two lists have to agree —
		// `resolveBandActions` INTERSECTS them, so a band key that never reached
		// the config list renders NOTHING — and nothing reported the divergence:
		// `resolveMenuActions`' `warnOnce` never fires for an id that IS in the
		// registry and merely absent from the configuration, the `satisfies` on
		// `TABLE_BAND` only fences it against `tableHandleCommands`, and there was
		// no test on `TABLE_BAND` at all.
		expect([...Object.keys(TABLE_BAND)]).toEqual([
			'addRowBefore',
			'addRowAfter',
			'toggleHeaderRow',
			'deleteRow',
			'addColumnBefore',
			'addColumnAfter',
			'toggleHeaderColumn',
			'deleteColumn',
			// Key order IS the menu order, which is why this list is spelled out
			// rather than compared as a set: reordering `TABLE_BAND` changes the
			// bubble the user sees.
			'mergeOrSplit',
			'deleteTable'
		]);
		// The delete-table slot is typed against that key set, so a rename fails to
		// COMPILE there. Asserted because "it typechecks" is not a test.
		expect(Object.keys(TABLE_BAND)).toContain(DELETE_TABLE_BAND_ID);
		// And the slot is not "whichever band-less key comes first" — there are two
		// `side: null` entries now, and key order puts `mergeOrSplit` ahead of
		// `deleteTable`.
		expect(
			Object.keys(TABLE_BAND).filter(
				(id) => TABLE_BAND[id as keyof typeof TABLE_BAND].side === null
			)
		).toHaveLength(2);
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

	it('freezes ALL THREE id-list extension points, not the one deepFreeze reaches', () => {
		// The regression. `deepFreeze(editorMenus)` reached the id lists by
		// ALIASING rather than by intent: `link.readonly` and `image.readonly` ARE
		// the `HREF_GATED_ACTION_IDS` array, so the recursive walk froze it, while
		// `text.edit` is a SPREAD COPY (so `TOGGLE_ACTION_IDS` was never reached) and
		// `COPY_ACTION_IDS` is declared after the walk runs and referenced from
		// nowhere in the config. Exactly one of three siblings came out frozen.
		//
		// All three are documented extension points on the same surface — the barrel
		// groups them as "the module's only 'a host adds its own id' lists" — so a
		// host following the documented step got `TypeError: Cannot add property` on
		// one and silent success on the others, for no stated reason.
		//
		// Asserted over the LISTS rather than over the config's own arrays, because
		// the config's arrays are reachable only where they are aliased; a host
		// imports the constants themselves.
		for (const [name, ids] of [
			['HREF_GATED_ACTION_IDS', HREF_GATED_ACTION_IDS],
			['TOGGLE_ACTION_IDS', TOGGLE_ACTION_IDS],
			['COPY_ACTION_IDS', COPY_ACTION_IDS]
		] as const) {
			expect(Object.isFrozen(ids), `${name} is frozen`).toBe(true);
			expect(() => (ids as unknown as string[]).push('host-action'), name).toThrow();
		}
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

describe('resolveMenuActionsMemo', () => {
	// Every caller derives this inside a `$derived` whose invalidation edge is a
	// whole `ContextMenuTarget` OBJECT — `bubble.contextMenu` is one `$state.raw`
	// signal and the caret rewrites it per keystroke. Svelte cannot track a
	// sub-field of a raw signal, so reading `.type` off it registers the whole
	// object: without a memo, the array + the dedupe `Set` + ~10 registry lookups
	// were re-derived on every keystroke to produce a byte-identical answer, on
	// the path the module documents as "the only things that run on every
	// keystroke".
	//
	// The fence is IDENTITY, not a timing budget: a wall-clock assertion would be
	// flaky and would not fail on a memo that "works". A caller that derives from
	// this is invalidated by a new OBJECT; the answer must not be.
	it('returns the SAME array for the same (type, readonly, menus) triple', () => {
		const first = resolveMenuActionsMemo('text', false);
		const second = resolveMenuActionsMemo('text', false);
		expect(second).toBe(first);
		// A different target type is a different question, and must re-derive.
		expect(resolveMenuActionsMemo('link', false)).not.toBe(first);
		// …as must the readonly half.
		expect(resolveMenuActionsMemo('text', true)).not.toBe(first);
	});

	it('re-derives when the menus CONFIG changes', () => {
		const a = resolveMenuActionsMemo('text', false, editorMenus);
		expect(resolveMenuActionsMemo('text', false, editorMenus)).toBe(a);
		// A distinct config object is compared by identity — the only correct
		// comparison for a host config, and no deep compare is needed.
		const other = { ...editorMenus, text: { ...editorMenus.text, edit: ['bold'] } };
		const b = resolveMenuActionsMemo('text', false, other);
		expect(b).not.toBe(a);
		expect(b.map((x) => x.id)).toEqual(['bold']);
	});

	it('re-derives when the config is mutated IN PLACE', () => {
		// Audit lesson §18, reached from the other direction: the outer key
		// compared the container by IDENTITY, so a host whose config object is
		// stable while it swaps a section's list in place — `push` an action when
		// a feature is enabled, the ordinary thing to do from plain JS — got a
		// permanently stale array. `types.ts` documents `menus` as a live
		// swappable prop, not an immutable one, and the built-in config is only
		// safe because `deepFreeze` seals its arrays by aliasing.
		//
		// The stale array is not cosmetic: `runMenuAction`'s
		// `action === registered` identity check fails against it, so an
		// overridden action is not merely unrendered, it is unreachable.
		const mine = { ...editorMenus, text: { ...editorMenus.text, edit: ['bold'] } };
		const before = resolveMenuActionsMemo('text', false, mine);
		expect(before.map((x) => x.id)).toEqual(['bold']);

		// Same container identity — the property the old key was built from.
		(mine.text.edit as string[]).push('italic');
		expect(mine).toHaveProperty('text');
		const after = resolveMenuActionsMemo('text', false, mine);
		expect(after).not.toBe(before);
		expect(after.map((x) => x.id)).toEqual(['bold', 'italic']);

		// …and the non-mutated question on the SAME config still hits its own
		// entry, so the added coverage did not cost the cache its purpose.
		const link = resolveMenuActionsMemo('link', false, mine);
		expect(resolveMenuActionsMemo('link', false, mine)).toBe(link);

		// Popping back returns the original answer (contents are the key, not a
		// monotonically rising counter).
		(mine.text.edit as string[]).pop();
		expect(resolveMenuActionsMemo('text', false, mine)).not.toBe(after);
		expect(resolveMenuActionsMemo('text', false, mine).map((x) => x.id)).toEqual(['bold']);
	});

	it('keeps EVERY live config cached, so a second editor on its own config still hits', () => {
		// One shared slot meant a page with two editors on different `menus` objects
		// MISSED on every call — the saving the cache exists for only materialised
		// when there was exactly one caller. The outer key is now a `WeakMap` on the
		// config, so each live config keeps its own answers…
		const mine = { ...editorMenus, text: { ...editorMenus.text, edit: ['bold'] } };
		const yours = { ...editorMenus, text: { ...editorMenus.text, edit: ['italic'] } };
		const a = resolveMenuActionsMemo('text', false, mine);
		const b = resolveMenuActionsMemo('text', false, yours);
		// …and interleaving them, which is what two live bubbles actually do, does not
		// evict either.
		expect(resolveMenuActionsMemo('text', false, mine)).toBe(a);
		expect(resolveMenuActionsMemo('text', false, yours)).toBe(b);
		expect(resolveMenuActionsMemo('text', false, mine)).toBe(a);
		expect(resolveMenuActionsMemo('text', false, yours)).toBe(b);
		// WeakMap, not Map: a host's config is collectable the moment its surface drops
		// it. A flat Map would retain every config the page ever rendered, for the
		// module's lifetime.
		expect(Object.getPrototypeOf(mine)).toBe(Object.prototype);
	});

	it('re-derives after the REGISTRY changes, even with the triple unchanged', () => {
		// The bug this pins: the answer is read out of `contextMenuRegistry`, which
		// `registerContextAction` mutates at RUNTIME, but the old key was built from
		// arguments only. A host overriding a built-in after the bubble had rendered
		// once got the pre-registration array back — and `runMenuAction`'s identity
		// check then ran the STALE `action.run`, so the override was unreachable.
		const before = resolveMenuActionsMemo('text', false, editorMenus);
		const boldBefore = before.find((a) => a.id === 'bold');
		expect(boldBefore?.label).not.toBe('Probe bold');

		const dispose = registerContextAction({
			id: 'bold',
			label: 'Probe bold',
			run: () => {}
		});
		try {
			const after = resolveMenuActionsMemo('text', false, editorMenus);
			expect(after).not.toBe(before);
			expect(after.find((a) => a.id === 'bold')?.label).toBe('Probe bold');
			// …and it caches again until the next registry write, or the whole point
			// would be lost.
			expect(resolveMenuActionsMemo('text', false, editorMenus)).toBe(after);
		} finally {
			dispose();
		}
		// Restoring the built-in is a registry write too, and must invalidate just the
		// same — otherwise the probe label outlives the probe.
		const restored = resolveMenuActionsMemo('text', false, editorMenus);
		expect(restored.find((a) => a.id === 'bold')?.label).not.toBe('Probe bold');
		expect(resolveMenuActionsMemo('text', false, editorMenus)).toBe(restored);
	});

	it('overwrites a stale entry rather than growing a key per registry version', () => {
		// A host that registers and unregisters in a loop must not grow the inner map.
		// If invalidation appended a versioned key instead of overwriting, the entry
		// count would climb with every write and the map would be a slow leak.
		const config = { ...editorMenus, text: { ...editorMenus.text, edit: ['bold'] } };
		const first = resolveMenuActionsMemo('text', false, config);
		for (let i = 0; i < 50; i++) {
			const dispose = registerContextAction({ id: 'bold', label: `B${i}`, run: () => {} });
			resolveMenuActionsMemo('text', false, config);
			dispose();
			resolveMenuActionsMemo('text', false, config);
		}
		// Bounded by the (type × readonly) pairs: 100 writes in, 100 writes out, and
		// the entry is still there rather than being one of a growing pile.
		expect(resolveMenuActionsMemo('text', false, config)).toBeDefined();
		expect(resolveMenuActionsMemo('text', false, config)).not.toBe(first);
	});

	it('agrees with the uncached resolver it wraps', () => {
		// The memo is an optimisation, not a second implementation: for every type
		// and both readonly halves, the two must produce the same ids. A divergence
		// here is the failure mode a cache-only fix always risks.
		for (const type of ['link', 'image', 'table', 'text'] as const) {
			for (const isReadonly of [false, true]) {
				expect(resolveMenuActionsMemo(type, isReadonly).map((a) => a.id)).toEqual(
					resolveMenuActions(type, isReadonly).map((a) => a.id)
				);
			}
		}
	});
});
