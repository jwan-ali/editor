// Which actions each context menu has, and what opens it. `menus` replaces this per editor.
// See docs/details/editor-context-menus.md.

import type { ContextMenuAction } from "./menu-actions.js";
import { TABLE_BAND } from "./table-commands.js";
import { warnOnce } from "./warn-once.js";

export type MenuTargetType = "link" | "image" | "table" | "text";

/** What the bubble opens on. A table is reached through its handles, never through the bubble. */
export type BubbleTargetType = Exclude<MenuTargetType, "table">;

export type MenuMode = "edit" | "readonly";

type MenuSectionConfig = {
  event: "hover" | "selection" | "handle" | "click";
  edit: readonly string[];
  readonly: readonly string[];
};

export type EditorMenusConfig = {
  enabled: boolean;
  showDelay: number;
  link: MenuSectionConfig;
  image: MenuSectionConfig;
  table: MenuSectionConfig;
  text: MenuSectionConfig;
};

/** One editor's menus: the configuration, and the host's own actions from the `actions` prop. */
export type ActiveMenus = EditorMenusConfig & {
  readonly hostActions?: readonly ContextMenuAction[];
};

export const DEFAULT_SHOW_DELAY_MS = 350;

/** The hover delay as a timer can use it: `setTimeout` reads `NaN`, a string or a negative
 * number as 0, which opens the bubble at the first touch of a link. */
export function hoverShowDelayMs(menus: Pick<EditorMenusConfig, "showDelay">): number {
  const ms = menus.showDelay;
  return Number.isFinite(ms) && ms >= 0 ? ms : DEFAULT_SHOW_DELAY_MS;
}

export const editorMenus = {
  enabled: true,
  /** Hover trigger delay, ms — hover is the default link/image trigger. */
  showDelay: DEFAULT_SHOW_DELAY_MS,
  link: {
    event: "hover",
    edit: ["open", "copy", "editLink", "removeLink"],
    readonly: ["open", "copy"],
  },
  image: {
    event: "hover",
    edit: ["open", "copy", "editImage", "removeImage"],
    readonly: ["open", "copy"],
  },
  table: {
    // The row and column handles (TableHandles.svelte). Each shows its own band's actions.
    event: "handle",
    // `TABLE_BAND`'s key order is the order of the menu.
    edit: [...Object.keys(TABLE_BAND)],
    readonly: [],
  },
  text: {
    // Inside a code block only the actions that copy are shown.
    event: "selection",
    edit: [
      "bold",
      "italic",
      "strike",
      "code",
      "bubbleLink",
      "color",
      "highlight",
      "clear",
      "copyText",
    ],
    readonly: ["copyText"],
  },
} as const satisfies EditorMenusConfig;

/** Every editor shares it, so a host that writes to it gets a `TypeError` at once. */
function deepFreeze(value: unknown): void {
  if (!value || typeof value !== "object" || Object.isFrozen(value)) return;
  Object.values(value).forEach(deepFreeze);
  Object.freeze(value);
}
deepFreeze(editorMenus);

/** Whether a press (pointer, click or tap) opens this section. A missing section does open:
 * a partial config must not turn a working click into a dead one. */
export function sectionOpensOnPress(section: MenuSectionConfig | undefined): boolean {
  return !section || section.event === "hover" || section.event === "click";
}

/** Whether resting the pointer opens it. `click` does not, and a missing section arms nothing. */
export function sectionOpensOnHover(section: MenuSectionConfig | undefined): boolean {
  return section?.event === "hover";
}

/** Whether the table's row, column and cell handles are shown at all. */
export function menusEnableTableHandles(menus: EditorMenusConfig): boolean {
  return menus.enabled && menus.table?.event === "handle";
}

const EXPECTED_EVENT: Record<MenuTargetType, string> = {
  link: "'hover' or 'click'",
  image: "'hover' or 'click'",
  table: "'handle'",
  text: "'selection'",
};

/** Whether this section's own `event` can open it: each type listens for its own triggers. */
function sectionCanOpen(type: MenuTargetType, section: MenuSectionConfig): boolean {
  if (type === "text") return section.event === "selection";
  if (type === "table") return section.event === "handle";
  return sectionOpensOnPress(section);
}

/**
 * Warn about a section that names actions its `event` can never show. Called where an editor is
 * mounted, because a section that never opens is never resolved, and nothing else would notice.
 */
export function warnUnreachableMenus(menus: EditorMenusConfig): void {
  if (!menus.enabled) return;
  for (const type of Object.keys(EXPECTED_EVENT) as MenuTargetType[]) {
    const section = menus[type] as MenuSectionConfig | undefined;
    if (!section || sectionCanOpen(type, section)) continue;
    const namesActions = [section.edit, section.readonly].some(
      (list) => Array.isArray(list) && list.length > 0,
    );
    if (!namesActions) continue;
    warnOnce(
      `unreachable-section:${type}`,
      `Editor: context-menu section "${type}" is set to event "${String(section.event)}", which never opens it — ${type} opens on ${EXPECTED_EVENT[type]}; its actions are unreachable.`,
    );
  }
}

/** The ids as the host wrote them, or `null` without a usable list. A plain-JS host can pass
 * anything: a string would be read as its characters. */
export function configuredIds(
  menus: EditorMenusConfig,
  type: MenuTargetType,
  mode: MenuMode,
): readonly string[] | null {
  const ids = (menus[type] as MenuSectionConfig | undefined)?.[mode] as unknown;
  return Array.isArray(ids) ? (ids as readonly string[]) : null;
}

/** The ids of one menu, each once, because a repeated key throws in the `{#each}` that renders
 * it. `null`, with a warning, when the config has no list. */
export function menuActionIds(
  menus: EditorMenusConfig,
  type: MenuTargetType,
  mode: MenuMode,
): readonly string[] | null {
  const ids = configuredIds(menus, type, mode);
  if (ids) return [...new Set(ids)];
  const [key, what] = menus[type]
    ? [`missing-list:${type}.${mode}`, `list "${type}.${mode}"`]
    : [`missing-section:${type}`, `section "${type}"`];
  warnOnce(key, `Editor: missing context-menu ${what} — empty menu.`);
  return null;
}
