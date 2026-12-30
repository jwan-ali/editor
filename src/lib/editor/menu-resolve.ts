// From an editor's menu configuration to the actions a menu shows.
// See docs/details/editor-context-menus.md.

import { hostEntries } from "./host-entries.js";
import {
  actionAllowedInReadonly,
  lookupContextAction,
  lookupOrWarn,
  type ContextMenuAction,
  type MenuAction,
} from "./menu-actions.js";
import {
  configuredIds,
  editorMenus,
  menuActionIds,
  type ActiveMenus,
  type EditorMenusConfig,
  type MenuMode,
  type MenuTargetType,
} from "./menu-config.js";
import { reportDegradation } from "./state/defer.js";
import { warnOnce } from "./warn-once.js";

/** The host's usable actions for one menu, the first of a repeated id winning. */
function hostActionsFor(menus: ActiveMenus, type: MenuTargetType): Map<string, ContextMenuAction> {
  const list = menus.hostActions;
  return hostEntries(Array.isArray(list) ? list : [], {
    noun: "action",
    needs: "an id, a label, a run and a menu",
    accepts: (action) =>
      action.menu === "text" || action.menu === "link" || action.menu === "image",
    wanted: (action) => action.menu === type,
  });
}

/** One menu's actions: the configured ids in order, then the host's own. An action with a
 * built-in's id takes that button's place. An incomplete config gives a shorter menu and a
 * warning, never a throw. */
export function resolveMenuActions(
  type: MenuTargetType,
  isReadonly: boolean,
  menus: ActiveMenus = editorMenus,
): MenuAction[] {
  const ids = menuActionIds(menus, type, isReadonly ? "readonly" : "edit");
  if (!ids) return [];
  const own = hostActionsFor(menus, type);
  const actions: MenuAction[] = [];
  for (const id of ids) {
    const action = own.get(id) ?? lookupOrWarn(id);
    if (!action) continue;
    if (!isReadonly || actionAllowedInReadonly(action)) actions.push(action);
    else
      warnOnce(
        `readonly-unsafe:${id}`,
        `Editor: readonly context-menu action "${id}" has no showInReadonly — dropped.`,
      );
  }
  for (const action of own.values()) {
    if (ids.includes(action.id)) continue;
    if (!isReadonly || actionAllowedInReadonly(action)) actions.push(action);
  }
  return actions;
}

type CacheEntry = {
  /** A copy: a host may change its list in place. */
  ids: readonly string[] | null;
  actions: readonly MenuAction[];
};

/** By the config's identity, then by the menu asked for. The callers are `$derived`s that rerun
 * at every caret move, and the same array back is what lets them stop there. */
const cache = new WeakMap<EditorMenusConfig, Map<string, CacheEntry>>();

const sameIds = (a: readonly string[] | null, b: readonly string[] | null): boolean =>
  a === b || Boolean(a && b && a.length === b.length && a.every((id, i) => id === b[i]));

function cached(
  menus: ActiveMenus,
  key: string,
  ids: readonly string[] | null,
  build: () => MenuAction[],
): { actions: readonly MenuAction[]; first: boolean } {
  let entries = cache.get(menus);
  if (!entries) cache.set(menus, (entries = new Map()));
  const hit = entries.get(key);
  if (hit && sameIds(hit.ids, ids)) return { actions: hit.actions, first: false };
  const actions = Object.freeze(build());
  entries.set(key, { ids: ids && [...ids], actions });
  return { actions, first: !hit };
}

/** {@link resolveMenuActions}, cached until the config or its list changes. */
export function resolveMenuActionsMemo(
  type: MenuTargetType,
  isReadonly: boolean,
  menus: ActiveMenus = editorMenus,
): readonly MenuAction[] {
  const mode: MenuMode = isReadonly ? "readonly" : "edit";
  const key = `${type}:${mode}`;
  const { actions, first } = cached(menus, key, configuredIds(menus, type, mode), () =>
    resolveMenuActions(type, isReadonly, menus),
  );
  if (first) noteNewMenus(key, actions);
  return actions;
}

/** Enough to tell a render loop from a config that was swapped once. */
const REPEATS_BEFORE_WARNING = 3;
let lastNew = { key: "", ids: "" };
let repeats = 0;
let warnedRepeats = false;

/** Warn when new `menus` objects keep giving the same actions: an object literal in a host's
 * template, which misses the cache at every render and otherwise shows no sign of it. */
function noteNewMenus(key: string, actions: readonly MenuAction[]): void {
  const ids = actions.map((action) => action.id).join("|");
  repeats = lastNew.key === key && lastNew.ids === ids ? repeats + 1 : 0;
  lastNew = { key, ids };
  if (repeats < REPEATS_BEFORE_WARNING || warnedRepeats) return;
  warnedRepeats = true;
  reportDegradation(
    "the `menus` prop keeps arriving as a NEW object that resolves to the same actions — hoist it out of the template; the action memo is keyed on its identity.",
  );
}

/** What the selection bubble offers in a table: the one table action that is about the selected
 * cells. The others belong to a row or a column, and are in the handles' menus. */
export function resolveSelectionTableActions(
  menus: ActiveMenus = editorMenus,
): readonly MenuAction[] {
  return cached(menus, "table:selection", configuredIds(menus, "table", "edit"), () =>
    resolveMenuActionsMemo("table", false, menus).filter(({ id }) => id === "mergeOrSplit"),
  ).actions;
}

/** What it offers inside a code block, which can hold neither marks nor links. */
export function resolveCodeBlockSelectionActions(
  menus: ActiveMenus = editorMenus,
  isReadonly = false,
): readonly MenuAction[] {
  const mode: MenuMode = isReadonly ? "readonly" : "edit";
  return cached(menus, `text:code:${mode}`, configuredIds(menus, "text", mode), () =>
    resolveMenuActionsMemo("text", isReadonly, menus).filter((action) => action.copies === true),
  ).actions;
}

const NO_ROWS: readonly MenuAction[] = [];

/** The bubble's row: what `ContextBubble` renders, and none means it does not open.
 * `inCodeBlock` is the caller's read, because the component has to follow `caretTick` for it. */
export function bubbleRowActions(
  type: MenuTargetType,
  menus: ActiveMenus,
  readonly: boolean,
  inCodeBlock: boolean,
  tableMenu = false,
): readonly MenuAction[] {
  if (type === "text" && tableMenu) return readonly ? NO_ROWS : resolveSelectionTableActions(menus);
  if (type === "text" && inCodeBlock) return resolveCodeBlockSelectionActions(menus, readonly);
  return resolveMenuActionsMemo(type, readonly, menus);
}
