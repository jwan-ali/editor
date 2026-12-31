// Which buttons a table handle's bubble shows. No DOM and no editor.
// See docs/details/editor-tables-handles.md.

import { lookupOrWarn, type MenuAction } from "./menu-actions";
import { menusEnableTableHandles, menuActionIds, type ActiveMenus } from "./menu-config";
import { bandSideOf, DELETE_TABLE_BAND_ID } from "./table-commands";
import { type HandlePosition } from "./table-handles";

/** The band buttons plus the one band-LESS action, or `null` when there is
 * nothing to show. `null` rather than an empty object because the template gates
 * the bubble on it — see `resolveBubbleButtons`. */
type TableBubbleButtons = {
  band: MenuAction[];
  deleteTable: MenuAction | null;
};

/** The buttons over a table handle. `menus` is a getter, because it is a host prop. */
export function createTableHandleActions(menus: () => ActiveMenus) {
  const handlesEnabled = (config = menus()): boolean => menusEnableTableHandles(config);

  /** The configured actions of the handle's own row or column. */
  function resolveBandActions(handle: HandlePosition | null, config = menus()): MenuAction[] {
    if (!handle || !handlesEnabled(config)) return [];
    return (menuActionIds(config, "table", "edit") ?? [])
      .filter((id) => bandSideOf(id) === handle.side)
      .map(lookupOrWarn)
      .filter((action) => action !== null);
  }

  /** What the bubble over `handle` shows. `null`, not an empty result: the template renders the
   * bubble for anything else, and an empty one would still take the arrow keys. */
  function resolveBubbleButtons(
    config: ActiveMenus,
    handle: HandlePosition | null,
  ): TableBubbleButtons | null {
    if (!handlesEnabled(config)) return null;
    const band = resolveBandActions(handle, config);
    const deletes = menuActionIds(config, "table", "edit")?.includes(DELETE_TABLE_BAND_ID);
    const deleteTable = deletes ? lookupOrWarn(DELETE_TABLE_BAND_ID) : null;
    return band.length || deleteTable ? { band, deleteTable } : null;
  }

  return { handlesEnabled, resolveBandActions, resolveBubbleButtons };
}
