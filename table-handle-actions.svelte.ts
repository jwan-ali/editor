// The table handle band's ACTION RESOLUTION — pure registry work over a handle,
// with no DOM, no editor and no rendering.
//
// It was 90 lines inside `TableHandles.svelte`, which is the module's largest
// component, and none of it could be exercised without mounting that component:
// `resolveTableAction`, `handlesEnabled`, `resolveBandActions` and the
// `bubbleButtons` derivation answer questions about `menus` and a handle
// POSITION, so the whole block was testable only by rendering a table and driving
// a pointer across it.
//
// The split is worth stating, because it is the same boundary the 22nd pass drew
// for `ContextBubble`: what moved is what has no browser in it, and what stayed is
// what does. `bubbleButtons` is a `$derived` rather than a plain function, so
// this is a `.svelte.ts` for the same reason the store layer is.

import {
	lookupOrWarn,
	menusEnableTableHandles,
	sectionActionIds,
	type ContextMenuAction,
	type EditorMenusConfig
} from './editor-menus';
import { bandSideOf, DELETE_TABLE_BAND_ID, type HandlePosition } from './table-handles';

/** The band buttons plus the one band-LESS action, or `null` when there is
 * nothing to show. `null` rather than an empty object because the template gates
 * the bubble on it — see `resolveBubbleButtons`. */
// NOT exported: nothing outside this module reads it, and `surface.test.ts`
// fences the `internals` barrel's VALUE surface, so an exported type here is
// either dead weight or a name a rewire host reaches for a shape they did not ask
// for. `ReturnType<typeof createTableHandleActions>` covered the same need and
// was equally unread, so it is gone too.
type TableBubbleButtons = {
	band: ContextMenuAction[];
	deleteTable: ContextMenuAction | null;
};

/**
 * Which buttons the bubble over `handle` should carry, as PURE functions of
 * `(config, handle)`.
 *
 * `menus` arrives as a getter because it is a host prop and this file must not
 * capture it — the same argument `panel-focus.ts#makeEditorSeam` makes for its
 * own props, and the reason the FIRST version of this file took `getOpenHandle`
 * and went stale. The difference is what is read through it: a getter for a
 * PROP (a value a host swaps) rather than a getter for a `$state` the calling
 * component also owns, which is what the derivation below needed and could not
 * get.
 *
 * Everything here is callable without a DOM or an editor, which is the point of
 * the extraction: the caller is a component that owns the state, and the
 * questions stay testable on their own.
 */
export function createTableHandleActions(menus: () => EditorMenusConfig) {
	/**
	 * One resolution, one warning. `resolveBandActions` and the `bubbleButtons`
	 * derivation both ask the registry for ids, and only the first reported an
	 * unknown one — which is the worse half to miss, because `deleteTable` is in NO
	 * band, so `resolveBandActions` never inspects it and a host that renames or
	 * removes it rendered a handle bubble with no delete button and no breadcrumb at
	 * all. Both callers go through here so the ledger and the lookup cannot drift
	 * apart.
	 *
	 * The reason `warnOnce`'s ledger is a PLAIN `Set` rather than a `SvelteSet` is
	 * worth keeping in view HERE, because this is the call site that made it matter:
	 * `resolveTableAction` is reached from `bubbleButtons`, a `$derived.by`, and a
	 * `SvelteSet.add` routes its size through Svelte's rune-aware `set()`, which
	 * THROWS `state_unsafe_mutation` when the active reaction is a derived. So an
	 * unknown id in `menus.table.edit` made the bubble's derived throw instead of
	 * degrading, and the `{#if … bubbleButtons}` that gates the whole bubble
	 * evaluated false — the "no delete button and no breadcrumb" case this ledger
	 * exists to make findable, reproduced by the ledger meant to expose it. The
	 * `has` read has the mirror problem: it reads the same source the write moves,
	 * so registering the read as a dependency would make the derived
	 * self-invalidating. A plain set has neither issue. (Contrast
	 * `state/upload.svelte.ts`, whose lease map IS read by a `$derived`.)
	 */
	function resolveTableAction(id: string): ContextMenuAction | null {
		// `lookupOrWarn`, the shared resolver. This ladder — the lookup, the
		// `unknown-action:${id}` ledger key and the `null` miss — was written out
		// here, again in `actions.ts#runContextAction`, and again in
		// `editor-menus.ts#resolveMenuActions`. The key had to agree across all
		// three or "warn once" would mean once per site, and it did agree by hand;
		// the miss value did not (`null` here, `false` there). One definition
		// removes the question.
		return lookupOrWarn(id);
	}

	/**
	 * May the handle surface do ANYTHING? One answer for the arms that ask.
	 *
	 * The composite test — menus globally enabled AND the table section configured
	 * to open on a handle — is a POLICY rather than an incidental condition: a host
	 * that sets `menus.table.event` to `'click'` wants the handles to disappear
	 * entirely, not merely to stop opening bubbles. So the two halves have to stay
	 * together at every arm, and `menus.enabled` is the half most likely to be
	 * dropped — it is the global switch, and a surface that forgets it still works
	 * in a test whose config leaves menus enabled.
	 *
	 * `sectionOpensOnHandle` takes `undefined` deliberately: a host config missing
	 * the whole `table` section answers `false` here rather than throwing, which is
	 * what lets this be a bare predicate instead of a call with a fallback.
	 */
	function handlesEnabled(config: EditorMenusConfig = menus()): boolean {
		return menusEnableTableHandles(config);
	}

	/**
	 * The `table` section's edit ids, or `null` for a config that carries none.
	 *
	 * `sectionActionIds` rather than reading `config.table.edit` here. This file
	 * iterated it directly, and `{ enabled: true, table: { event: 'handle' } }` —
	 * which passes `handlesEnabled` — then threw `TypeError: undefined is not
	 * iterable` from inside `TableHandles`'s own `$derived`. The error surfaced as a
	 * console line, the `{#if … bubbleButtons}` gate evaluated false, and the band
	 * bubble silently never opened; the same throw came out of a click handler too.
	 * `editor-menus.ts#resolveMenuActions` guards the identical question with the
	 * identical `Array.isArray` + `warnOnce`, so this asks it there rather than
	 * keeping the second answer.
	 *
	 * **The repeat-removal it also owns is load-bearing here and this file is where
	 * it bites.** `TableHandles.svelte` keys the band as `{#each … as a (a.id)}`,
	 * so a config naming `deleteRow` twice reached Svelte's `each_key_duplicate`
	 * throw — which unmounts the whole component, not just the bubble, and does so
	 * in production as well as in dev. That is why this function cannot also be a
	 * second answer to "which ids does this section carry": the two resolvers would
	 * not agree on whether a repeat is legal.
	 */
	function tableEditIds(config: EditorMenusConfig): readonly string[] | null {
		return sectionActionIds(config.table, 'edit', 'table');
	}

	function resolveBandActions(
		handle: HandlePosition | null,
		config: EditorMenusConfig = menus()
	): ContextMenuAction[] {
		if (!handle) return [];
		if (!handlesEnabled(config)) return [];
		const editIds = tableEditIds(config);
		if (!editIds) return [];
		const actions: ContextMenuAction[] = [];
		for (const id of editIds) {
			// `bandSideOf`, the ONE band answer. A two-list form has to keep
			// `ROW_BAND_IDS` and `COLUMN_BAND_IDS` in step with each other and with
			// `menus.table.edit`; a new band id meant editing three files.
			if (bandSideOf(id) !== handle.side) continue;
			const action = resolveTableAction(id);
			if (action) actions.push(action);
		}
		return actions;
	}

	/**
	 * Which buttons the bubble over `handle` carries — a PLAIN function of
	 * `(config, handle)`, not a `$derived`.
	 *
	 * **It is a plain function of `config` because the gates below read `config`,
	 * not the injected getter.** They used to read `menus()` instead, which made
	 * the signature a lie: `resolveBubbleButtons(configA, handle)` decided
	 * enablement from `configB` while iterating `configA.table.edit`. Both in-tree
	 * callers pass the same object, so it was latent — and invisible, because the
	 * whole justification for extracting this file was that it could be exercised
	 * in isolation, and it could not. `handlesEnabled()` still defaults to the
	 * getter for the component's own arms; inside these three, the config that
	 * arrived is the config that is read.
	 *
	 * **A plain function is deliberate, and the first version was a `$derived`.**
	 * The derivation had to read `openHandle` through a getter into this module,
	 * and it went STALE: the same getter, called from the component's own code,
	 * returned the full row-band set while the derived kept the empty band it
	 * computed on first render. Nothing failed and nothing logged — the bubble
	 * simply rendered with its `deleteTable` button and none of its row actions,
	 * which is the same symptom an unknown action id produces, so the failure
	 * looked like a registry problem and was not one.
	 *
	 * So the reactivity stays where the state is. The component owns the
	 * `$derived`, it calls this with its own `openHandle`, and a derived reading
	 * the state it derives from is the one shape this module can rely on without
	 * reasoning about which reactive context a factory was called from. What
	 * moved out of the component is the part with no browser in it — the registry
	 * walk, the band filter and the unknown-id ledger — and that is the part that
	 * could not be unit-tested in place.
	 *
	 * An EMPTY result is `null`, not `{band: [], deleteTable: null}`. The template
	 * gates the bubble on this, and a truthy object with nothing in it rendered a
	 * floating pill labelled "Table actions" containing no buttons — which then
	 * swallowed arrow keys, because `handleMenuKeys` consumes them against a
	 * container whose rows match nothing. Both are reachable from a host that
	 * narrows `menus.table.edit` to an action in no band: `editorMenus.table.edit`
	 * carries `mergeOrSplit`, which is reachable only through the selection bubble,
	 * so a host may legitimately leave it as the sole edit action — and it is the
	 * second `side: null` entry in `TABLE_BAND`, which is why the delete slot names
	 * its id rather than deriving it.
	 */
	function resolveBubbleButtons(
		config: EditorMenusConfig,
		handle: HandlePosition | null
	): TableBubbleButtons | null {
		if (!handlesEnabled(config)) return null;
		const band = resolveBandActions(handle, config);
		// `deleteTable` gets its own arm — and the id comes from
		// `DELETE_TABLE_BAND_ID`, which is typed against `TABLE_BAND`'s key set
		// so a rename fails to COMPILE.
		//
		// It used to read "the first `side: null` key in `TABLE_BAND`", which was
		// correct while `deleteTable` was the only band-less entry and became
		// wrong the moment `mergeOrSplit` joined it: key order put
		// `mergeOrSplit` first (the menu wants it before `deleteTable`), so this
		// resolved the caret's merge/split into the Delete-table slot. The menu
		// order and this filter were two answers to one question, and only one of
		// them was asked out loud.
		const deleteTable = tableEditIds(config)?.includes(DELETE_TABLE_BAND_ID)
			? resolveTableAction(DELETE_TABLE_BAND_ID)
			: null;
		if (band.length === 0 && !deleteTable) return null;
		return { band, deleteTable };
	}

	return { handlesEnabled, resolveBandActions, resolveTableAction, resolveBubbleButtons };
}
