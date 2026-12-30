// The editor's own names, all here so that `labels` reaches each one. Sentences are in `messages.ts`.

import {
  ALIGN_LABEL,
  BLOCK_TYPE_LABEL,
  BUBBLE_ACTIONS_LABEL,
  CELL_ACTION_LABELS,
  CELL_ACTIONS_LABEL,
  CELL_HANDLE_LABELS,
  COLUMN_HANDLE_ROLE,
  columnHandleLabel,
  EDITOR_LOAD_FAILED_MESSAGE,
  EDITOR_LOADING_MESSAGE,
  EDITOR_MENU_SHORTCUT_HINT,
  EDITOR_MORE_BELOW_LABEL,
  EDITOR_RETRY_LABEL,
  EDITOR_TAB_EXIT_HINT,
  EDITOR_TABLE_SHORTCUT_HINT,
  EDITOR_TOOLBAR_LABEL,
  FIND_CONTROL_LABELS,
  FIND_PANEL_LABEL,
  IMAGE_FORM_GROUP_LABEL,
  IMAGE_FORM_LABEL,
  IMAGE_FORM_LABELS,
  IMAGE_STATUS_LABELS,
  LINK_FORM_GROUP_LABEL,
  LINK_FORM_LABEL,
  LINK_FORM_LABELS,
  LINK_PANEL_LABEL,
  LINK_PREVIEW_LABEL,
  MARKDOWN_OFFER_LABELS,
  paletteGroupLabel,
  ROW_HANDLE_ROLE,
  rowHandleLabel,
  TABLE_ACTIONS_LABEL,
  TABLE_COLUMNS_LABEL,
  TABLE_CONTROLS_LABEL,
  TABLE_GRID_GROUP_LABEL,
  TABLE_PANEL_LABEL,
  TABLE_ROWS_LABEL,
  TABLE_SIZE_FORM_LABEL,
  TABLE_SIZE_HINT,
  tableGridCellLabel,
  tableInsertLabel,
  tablePreviewLabel,
  TOOLBAR_ACTION_LABELS,
} from "./constants.js";
import { callHostValue } from "./state/defer.js";
import type { EditorLabels } from "./types.js";

const defaults = {
  loading: EDITOR_LOADING_MESSAGE,
  loadFailed: EDITOR_LOAD_FAILED_MESSAGE,
  retry: EDITOR_RETRY_LABEL,
  moreBelow: EDITOR_MORE_BELOW_LABEL,
  tabExitHint: EDITOR_TAB_EXIT_HINT,
  menuShortcutHint: EDITOR_MENU_SHORTCUT_HINT,
  tableShortcutHint: EDITOR_TABLE_SHORTCUT_HINT,

  toolbar: EDITOR_TOOLBAR_LABEL,
  toolbarActions: TOOLBAR_ACTION_LABELS,
  blockType: BLOCK_TYPE_LABEL,
  align: ALIGN_LABEL,
  paletteGroup: paletteGroupLabel,
  find: FIND_PANEL_LABEL,
  findControls: FIND_CONTROL_LABELS,
  imageStatusActions: IMAGE_STATUS_LABELS,
  markdownOffer: MARKDOWN_OFFER_LABELS,

  link: LINK_PANEL_LABEL,
  bubbleActions: BUBBLE_ACTIONS_LABEL,
  linkPreview: LINK_PREVIEW_LABEL,
  linkForm: LINK_FORM_LABEL,
  linkFormGroup: LINK_FORM_GROUP_LABEL,
  linkFormControls: LINK_FORM_LABELS,
  imageForm: IMAGE_FORM_LABEL,
  imageFormGroup: IMAGE_FORM_GROUP_LABEL,
  imageFormControls: IMAGE_FORM_LABELS,

  table: TABLE_PANEL_LABEL,
  tableSize: TABLE_GRID_GROUP_LABEL,
  tableSizeForm: TABLE_SIZE_FORM_LABEL,
  tableSizeHint: TABLE_SIZE_HINT,
  tableRows: TABLE_ROWS_LABEL,
  tableColumns: TABLE_COLUMNS_LABEL,
  tableCell: tableGridCellLabel,
  tableInsert: tableInsertLabel,
  tablePreview: tablePreviewLabel,
  tableControls: TABLE_CONTROLS_LABEL,
  tableActions: TABLE_ACTIONS_LABEL,
  rowHandle: rowHandleLabel,
  columnHandle: columnHandleLabel,
  rowHandleRole: ROW_HANDLE_ROLE,
  columnHandleRole: COLUMN_HANDLE_ROLE,
  cellActions: CELL_ACTIONS_LABEL,
  cellHandle: CELL_HANDLE_LABELS,
  cellAction: CELL_ACTION_LABELS,
} satisfies Partial<Record<keyof EditorLabels, unknown>>;

type Named<T> = T extends string
  ? string
  : T extends (...args: infer A) => string
    ? (...args: A) => string
    : { readonly [K in keyof T]: string };

export type EditorNames = { readonly [K in keyof typeof defaults]: Named<(typeof defaults)[K]> };

type NameFunction = (...args: unknown[]) => string;

/** The host's function, contained: a throw is reported and the default answers. */
const hostFunction =
  (key: string, own: NameFunction, fallback: NameFunction): NameFunction =>
  (...args) =>
    callHostValue(`labels.${key}`, () => own(...args) || fallback(...args), fallback(...args), own);

/** `names`, each read through `own` at each use. An empty string names nothing, so the default
 * stands in for it. */
function overlay(
  names: Record<string, unknown>,
  own: () => Record<string, unknown> | undefined,
): Record<string, unknown> {
  const table: Record<string, unknown> = {};
  for (const [key, fallback] of Object.entries(names)) {
    let get: () => unknown;
    if (typeof fallback === "function") {
      get = () => {
        const host = own()?.[key];
        return host ? hostFunction(key, host as NameFunction, fallback as NameFunction) : fallback;
      };
    } else if (typeof fallback === "object") {
      const group = overlay(
        fallback as Record<string, unknown>,
        () => own()?.[key] as Record<string, unknown> | undefined,
      );
      get = () => group;
    } else {
      get = () => own()?.[key] || fallback;
    }
    Object.defineProperty(table, key, { enumerable: true, get });
  }
  return table;
}

/** Every name in the host's wording or the default, read at each use so that a change shows. */
export function liveNames(labels: () => EditorLabels | undefined): EditorNames {
  return overlay(defaults, labels) as EditorNames;
}
