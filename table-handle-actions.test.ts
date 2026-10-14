/**
 * @vitest-environment jsdom
 *
 * The table handle band's action RESOLUTION, extracted from a 1000-line
 * component precisely so these questions could be asked without a table, a
 * pointer or a DOM. Every case here is otherwise reachable only by mounting
 * `TableHandles`, driving a pointer across a rendered table and reading the
 * resulting button set.
 */
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { createTableHandleActions } from './table-handle-actions.svelte';
import { editorMenus, type EditorMenusConfig } from './editor-menus';
import type { HandlePosition } from './table-handles';

/**
 * Handles carry viewport geometry too (`x`, `y`, `horizontal`) — the band
 * RESOLUTION reads only `side`, which is the point of the extraction, but the
 * type is honest about it and a test should not have to cast its way around it.
 */
function handle(side: 'row' | 'column', index: number): HandlePosition {
	return { side, index, x: 0, y: 0, horizontal: side === 'row' };
}

const ROW = handle('row', 1);
const COL = handle('column', 2);

/** A config with one band-LESS id narrowed away, to reach the empty-bubble arm. */
function narrow(config: EditorMenusConfig): EditorMenusConfig {
	return { ...config, table: { ...config.table, edit: ['mergeOrSplit'] } };
}

let warnSpy: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
	warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
	warnSpy.mockRestore();
});

describe('handlesEnabled — the composite policy, asked once', () => {
	it('is false when the whole table section is absent', () => {
		// `sectionOpensOnHandle(undefined)` must answer false rather than throw,
		// which is what lets this be a bare predicate at every call site.
		const { handlesEnabled } = createTableHandleActions(
			() => ({ ...editorMenus, table: undefined }) as never
		);
		expect(handlesEnabled()).toBe(false);
	});

	it('is false when the global switch is off, even with a handle section', () => {
		// The half most likely to be dropped at a call site: a surface that
		// forgets `enabled` still works in any test whose config leaves menus on.
		const { handlesEnabled } = createTableHandleActions(() => ({ ...editorMenus, enabled: false }));
		expect(handlesEnabled()).toBe(false);
	});

	it('is false when the table section is configured for a different event', () => {
		// A host picking `'click'` wants the handles to DISAPPEAR, not merely to
		// stop opening bubbles — which is why this is a policy predicate rather
		// than a per-call condition.
		const { handlesEnabled } = createTableHandleActions(() => ({
			...editorMenus,
			table: { ...editorMenus.table, event: 'click' }
		}));
		expect(handlesEnabled()).toBe(false);
	});

	it('is true for the shipped configuration', () => {
		expect(createTableHandleActions(() => editorMenus).handlesEnabled()).toBe(true);
	});
});

describe('resolveBandActions — the band filter', () => {
	it("returns only the actions on the handle's own side", () => {
		const { resolveBandActions } = createTableHandleActions(() => editorMenus);
		const row = resolveBandActions(ROW).map((a) => a.id);
		const col = resolveBandActions(COL).map((a) => a.id);
		expect(row.length).toBeGreaterThan(0);
		expect(col.length).toBeGreaterThan(0);
		// The two bands are disjoint, and the row set is the shipped row band.
		expect(row.filter((id) => col.includes(id))).toEqual([]);
		expect(row).toEqual(expect.arrayContaining(['addRowBefore', 'deleteRow']));
		expect(col).toEqual(expect.arrayContaining(['addColumnBefore']));
	});

	it('is empty for no handle', () => {
		const { resolveBandActions } = createTableHandleActions(() => editorMenus);
		expect(resolveBandActions(null)).toEqual([]);
	});

	it('drops a repeated id, because the bubble keys its band by it', () => {
		// THE MUTATION THIS GUARDS. Deleting the `uniqueActionIds` call inside
		// `sectionActionIds` makes this fail.
		//
		// `TableHandles.svelte` renders `{#each bubbleButtons.band as a (a.id)}`, and
		// Svelte THROWS `each_key_duplicate` on a repeated key — which unmounts the
		// WHOLE component rather than skipping one list item, and does so in
		// production as well as in dev. The sibling resolver
		// (`editor-menus.ts#resolveMenuActions`) deduplicated this answer inline; this
		// one did not, so a host config naming `deleteRow` twice blanked the table
		// handle bubble and took the rest of the surface with it.
		//
		// `menus` is a plain-JS host prop that nothing type-checks, so a repeated
		// entry is an ordinary authoring slip rather than a malformed type — which
		// is why the guard belongs in the shared `sectionActionIds` answer and not
		// in this resolver.
		const config: EditorMenusConfig = {
			...editorMenus,
			table: { ...editorMenus.table, edit: ['deleteRow', 'deleteRow'] }
		};
		const { resolveBandActions, resolveBubbleButtons } = createTableHandleActions(() => config);
		expect(resolveBandActions(ROW).map((a) => a.id)).toEqual(['deleteRow']);
		// And the derivation the component actually renders from agrees, because a
		// dedupe in one resolver and not the other is not a dedupe.
		expect(resolveBubbleButtons(config, ROW)?.band.map((a) => a.id)).toEqual(['deleteRow']);
	});

	it('is empty when the handles are disabled, WITHOUT consulting the band', () => {
		// The `handlesEnabled()` half is here so `table.edit` is not walked for a
		// surface that will render nothing.
		const { resolveBandActions } = createTableHandleActions(() => ({
			...editorMenus,
			enabled: false
		}));
		expect(resolveBandActions(ROW)).toEqual([]);
	});

	it('is empty when the config names no edit actions for that band', () => {
		const { resolveBandActions } = createTableHandleActions(() => ({
			...editorMenus,
			table: { ...editorMenus.table, edit: ['addColumnBefore'] }
		}));
		expect(resolveBandActions(ROW)).toEqual([]);
		expect(resolveBandActions(COL).length).toBeGreaterThan(0);
	});

	it('resolves a band action through the registry, not a hardcoded label', () => {
		// `resolveBandActions` goes through `lookupContextAction`, so the label is
		// the REGISTRY's and a host that relabels an action is honoured. Hardcoding
		// the band would silently ignore that override — which is the same reason
		// `deleteTable` is resolved through the registry rather than spelled out.
		const { resolveBandActions, resolveTableAction } = createTableHandleActions(() => ({
			...editorMenus,
			table: { ...editorMenus.table, edit: ['deleteRow'] }
		}));
		const [action] = resolveBandActions(ROW);
		expect(action?.id).toBe('deleteRow');
		expect(action?.label, 'the same answer as the direct registry read').toBe(
			resolveTableAction('deleteRow')?.label
		);
		expect(action?.label, 'and it is a real label, not an id').toBeTruthy();
	});
});

describe('resolveBubbleButtons — the band buttons plus the band-LESS one', () => {
	it('carries the band actions and the delete-table action together', () => {
		const { resolveBubbleButtons } = createTableHandleActions(() => editorMenus);
		const buttons = resolveBubbleButtons(editorMenus, ROW);
		expect(buttons).not.toBeNull();
		expect(buttons!.band.length).toBeGreaterThan(0);
		expect(buttons!.deleteTable?.id).toBe('deleteTable');
	});

	it('is null when the handles are disabled', () => {
		const { resolveBubbleButtons } = createTableHandleActions(() => ({
			...editorMenus,
			enabled: false
		}));
		expect(resolveBubbleButtons({ ...editorMenus, enabled: false }, ROW)).toBeNull();
	});

	it('is null — NOT an empty object — when nothing resolves for the handle', () => {
		// The load-bearing half. A truthy `{band: [], deleteTable: null}` renders a
		// floating pill labelled "Table actions" with no buttons in it, and that
		// pill then swallows arrow keys because `handleMenuKeys` consumes them
		// against a container whose rows match nothing. Reachable from a host that
		// narrows `table.edit` to a band-LESS action.
		const { resolveBubbleButtons } = createTableHandleActions(() => narrow(editorMenus));
		expect(resolveBubbleButtons(narrow(editorMenus), ROW)).toBeNull();
	});

	it('keeps the band-LESS action alone when it is the only one configured', () => {
		// The positive half of the arm above: `deleteTable` is in NO band, so a
		// host may legitimately leave it as the sole edit action and the bubble
		// must still render.
		const config: EditorMenusConfig = {
			...editorMenus,
			table: { ...editorMenus.table, edit: ['deleteTable'] }
		};
		const { resolveBubbleButtons } = createTableHandleActions(() => config);
		const buttons = resolveBubbleButtons(config, ROW);
		expect(buttons?.band, 'no band action resolves').toEqual([]);
		expect(buttons?.deleteTable?.id).toBe('deleteTable');
	});

	it('warns ONCE for an unknown id, and drops it from the band', () => {
		// The ledger half: an id the registry does not know must not render a
		// dead button, and must not warn per render.
		const config: EditorMenusConfig = {
			...editorMenus,
			table: { ...editorMenus.table, edit: ['deleteRow', 'noSuchAction'] }
		};
		const { resolveBandActions, resolveTableAction } = createTableHandleActions(() => config);
		resolveBandActions(ROW);
		resolveBandActions(ROW);
		resolveTableAction('noSuchAction');
		expect(
			resolveBandActions(ROW).map((a) => a.id),
			'the unknown id is dropped'
		).toEqual(['deleteRow']);
		// `warnOnce`'s ledger is keyed per fault, so three resolutions of the SAME
		// unknown id warn once. The count is asserted rather than the text: the
		// message is `editor-menus.ts`'s contract and is pinned there.
		const unknownWarnings = warnSpy.mock.calls.filter((call: unknown[]) =>
			String(call[0] ?? '').includes('noSuchAction')
		);
		expect(unknownWarnings.length, 'warned once for one fault').toBe(1);
	});

	it('with no handle, still resolves the band-LESS action — and that is correct', () => {
		// Asserted as-is rather than as I first expected it. With `handle` null the
		// band resolves empty, but `deleteTable` is band-LESS and so independent of
		// the handle: the original derivation did exactly this, and the template
		// gates on `openHandle` as well as on this value, so a null handle never
		// reaches the markup. Recording it because the shape is surprising and a
		// future "tidy" that returned null here would be a behaviour change in a
		// function whose contract is otherwise "what the bubble shows".
		const { resolveBubbleButtons } = createTableHandleActions(() => editorMenus);
		expect(resolveBubbleButtons(editorMenus, null)).toEqual({
			band: [],
			deleteTable: expect.objectContaining({ id: 'deleteTable' })
		});
	});

	it('with no handle AND no band-LESS action configured, there is nothing to show', () => {
		const { resolveBubbleButtons } = createTableHandleActions(() => narrow(editorMenus));
		expect(resolveBubbleButtons(narrow(editorMenus), null)).toBeNull();
	});
});

describe('partial host configs degrade instead of throwing', () => {
	// `TableHandles`' own template gates on `bubbleButtons`, and a `$derived` that
	// throws resolves to `undefined` — so a `TypeError` here was not a stack trace
	// in isolation, it was a band bubble that silently never opened, plus the same
	// throw escaping `onHandleClick` into a click handler. The failure mode looks
	// exactly like "the host configured nothing", which is why it needs a test that
	// names the config rather than a guard that happens to prevent it.
	const partial = { enabled: true, table: { event: 'handle' } } as unknown as EditorMenusConfig;

	it('resolveBubbleButtons answers null for a `table` section with no edit list', () => {
		const { resolveBubbleButtons } = createTableHandleActions(() => editorMenus);
		expect(resolveBubbleButtons(partial, ROW)).toBeNull();
		expect(resolveBubbleButtons(partial, COL)).toBeNull();
		expect(resolveBubbleButtons(partial, null)).toBeNull();
	});

	it('resolveBandActions answers empty, not a throw, for the same config', () => {
		const { resolveBandActions } = createTableHandleActions(() => editorMenus);
		expect(resolveBandActions(ROW, partial)).toEqual([]);
	});

	it('survives a list that is a STRING (iterating its characters)', () => {
		// The other miss the `!ids` guard never caught: `edit: 'copy'` used to emit
		// four bogus unknown-action warnings for 'c'/'o'/'p'/'y'.
		const stringy = {
			...editorMenus,
			table: { ...editorMenus.table, edit: 'copy' as unknown as string[] }
		};
		const { resolveBubbleButtons } = createTableHandleActions(() => stringy);
		expect(resolveBubbleButtons(stringy, ROW)).toBeNull();
	});
});

describe('resolveBubbleButtons reads the config it is GIVEN', () => {
	// The signature claimed `(menus, handle)`; the gates read the injected getter
	// instead. Both in-tree callers pass one object so nothing was observably wrong
	// — which is precisely why it survived: the extraction's whole purpose was
	// testability, and the one property that made it testable in isolation was false.
	const handlesOff: EditorMenusConfig = {
		...editorMenus,
		table: { ...editorMenus.table, event: 'click' }
	};
	const enabled: EditorMenusConfig = {
		...editorMenus,
		table: { ...editorMenus.table, event: 'handle' }
	};

	it('a config that disables handles is judged by itself, not by the getter', () => {
		// Getter says "on", argument says "off" → the argument wins, because the
		// caller is about to render THIS config's rows.
		const { resolveBubbleButtons } = createTableHandleActions(() => enabled);
		expect(resolveBubbleButtons(handlesOff, ROW)).toBeNull();
	});

	it('a config that enables handles is judged by itself, not by the getter', () => {
		// The mirror: getter says "off", argument says "on". Previously this
		// returned null and the bubble stayed closed while the surface had already
		// rendered handles for this very config.
		const { resolveBubbleButtons } = createTableHandleActions(() => handlesOff);
		expect(resolveBubbleButtons(enabled, ROW)).not.toBeNull();
	});

	it('reads its action list from the same config as its gates', () => {
		// Enablement AND the row set have to come from one object. Here the getter's
		// config carries a different band and the argument's does not, so a resolver
		// that mixed them would answer with rows the argument never asked for.
		const getterConfig: EditorMenusConfig = {
			...enabled,
			table: { ...editorMenus.table, event: 'handle', edit: ['deleteRow'] }
		};
		const argConfig: EditorMenusConfig = {
			...enabled,
			table: { ...editorMenus.table, event: 'handle', edit: ['addRowAfter'] }
		};
		const { resolveBubbleButtons } = createTableHandleActions(() => getterConfig);
		const resolved = resolveBubbleButtons(argConfig, ROW);
		expect(resolved?.band.map((a) => a.id)).toEqual(['addRowAfter']);
	});

	it('the zero-arg arms still read the getter', () => {
		// `handlesEnabled()` is the component's own predicate, and its contract is
		// "the current host config" — that behaviour must survive the parameter.
		const on = createTableHandleActions(() => enabled);
		const off = createTableHandleActions(() => handlesOff);
		expect(on.handlesEnabled()).toBe(true);
		expect(off.handlesEnabled()).toBe(false);
		expect(on.handlesEnabled(handlesOff)).toBe(false);
	});
});
