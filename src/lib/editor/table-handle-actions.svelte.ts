// The table handle band's ACTION RESOLUTION — pure registry work over a handle,
// with no DOM, no editor and no rendering.
//
// The split is the module's own boundary: what moved is what has no browser in
// it, and what stayed is what does. `bubbleButtons` is a `$derived` rather than a
// plain function, so this is a `.svelte.ts` for the same reason the store layer
// is. See docs/details/editor-tables.md.

import {
  lookupOrWarn,
  menusEnableTableHandles,
  sectionActionIds,
  type ContextMenuAction,
  type EditorMenusConfig,
} from "./editor-menus";
import { bandSideOf, DELETE_TABLE_BAND_ID, type HandlePosition } from "./table-handles";

/** The band buttons plus the one band-LESS action, or `null` when there is
 * nothing to show. `null` rather than an empty object because the template gates
 * the bubble on it — see `resolveBubbleButtons`. */
// NOT exported: nothing outside this module reads it, and `surface.dom.test.ts`
// fences the `internals` barrel's VALUE surface, so an exported type here is
// either dead weight or a name a rewire host reaches for a shape they did not ask
// for.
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
 * own props. The difference is what is read through it: a getter for a PROP (a
 * value a host swaps) rather than a getter for a `$state` the calling component
 * also owns, which is what the derivation below needed and could not get.
 *
 * Everything here is callable without a DOM or an editor, which is the point of
 * the extraction: the caller is a component that owns the state, and the
 * questions stay testable on their own.
 */
export function createTableHandleActions(menus: () => EditorMenusConfig) {
  /**
   * One resolution, one warning. `resolveBandActions` and the `bubbleButtons`
   * derivation both ask the registry for ids, and both go through here so the
   * ledger and the lookup cannot drift apart. The `deleteTable` slot matters
   * most: it is in NO band, so `resolveBandActions` never inspects it and a host
   * that renames or removes it would render a handle bubble with no delete
   * button and no breadcrumb at all.
   *
   * The reason `warnOnce`'s ledger is a PLAIN `Set` rather than a `SvelteSet`
   * matters HERE: `resolveTableAction` is reached from `bubbleButtons`, a
   * `$derived.by`, and a `SvelteSet.add` routes its size through Svelte's
   * rune-aware `set()`, which THROWS `state_unsafe_mutation` when the active
   * reaction is a derived. The `has` read has the mirror problem: it reads the
   * same source the write moves, so registering the read as a dependency would
   * make the derived self-invalidating. A plain set has neither issue.
   */
  function resolveTableAction(id: string): ContextMenuAction | null {
    // `lookupOrWarn`, the shared resolver: the lookup, the
    // `unknown-action:${id}` ledger key and the `null` miss are ONE definition,
    // so "warn once" means once rather than once per site.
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
   * `sectionActionIds` rather than reading `config.table.edit` here, so this
   * file cannot be a second answer to "which ids does this section carry".
   * `editor-menus.ts` guards the identical question with the identical
   * `Array.isArray` + `warnOnce` + de-duplication, and a partial host config
   * (`{ enabled: true, table: { event: 'handle' } }`) passes `handlesEnabled`
   * and then carries no list at all.
   *
   * **The repeat-removal it also owns is load-bearing here and this file is where
   * it bites.** `TableHandles.svelte` keys the band as `{#each … as a (a.id)}`,
   * so a config naming `deleteRow` twice reached Svelte's `each_key_duplicate`
   * throw — which unmounts the whole component, not just the bubble, and does so
   * in production as well as in dev.
   */
  function tableEditIds(config: EditorMenusConfig): readonly string[] | null {
    return sectionActionIds(config.table, "edit", "table");
  }

  function resolveBandActions(
    handle: HandlePosition | null,
    config: EditorMenusConfig = menus(),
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
   * not the injected getter.** `handlesEnabled()` still defaults to the getter
   * for the component's own arms; inside these three, the config that arrived is
   * the config that is read.
   *
   * **A plain function is deliberate.** The reactivity stays where the state is:
   * the component owns the `$derived`, it calls this with its own `openHandle`,
   * and a derived reading the state it derives from is the one shape this module
   * can rely on without reasoning about which reactive context a factory was
   * called from. What moved out of the component is the part with no browser in
   * it — the registry walk, the band filter and the unknown-id ledger. See
   * docs/details/editor-tables.md.
   *
   * An EMPTY result is `null`, not `{band: [], deleteTable: null}`. The template
   * gates the bubble on this, and a truthy object with nothing in it rendered a
   * floating pill labelled "Table actions" containing no buttons — which then
   * swallowed arrow keys, because `handleMenuKeys` consumes them against a
   * container whose rows match nothing.
   */
  function resolveBubbleButtons(
    config: EditorMenusConfig,
    handle: HandlePosition | null,
  ): TableBubbleButtons | null {
    if (!handlesEnabled(config)) return null;
    const band = resolveBandActions(handle, config);
    // `deleteTable` gets its own arm — and the id comes from
    // `DELETE_TABLE_BAND_ID`, which is typed against `TABLE_BAND`'s key set
    // so a rename fails to COMPILE. `TABLE_BAND` has TWO band-less entries
    // (`deleteTable` and `mergeOrSplit`), so the menu order cannot answer
    // "which one is the delete slot" — the name has to.
    const deleteTable = tableEditIds(config)?.includes(DELETE_TABLE_BAND_ID)
      ? resolveTableAction(DELETE_TABLE_BAND_ID)
      : null;
    if (band.length === 0 && !deleteTable) return null;
    return { band, deleteTable };
  }

  return { handlesEnabled, resolveBandActions, resolveTableAction, resolveBubbleButtons };
}
