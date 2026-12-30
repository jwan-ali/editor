// The editor's own names, all here so that `labels` reaches each one. Sentences are in `messages.ts`.

import { PALETTE_LABELS } from "./constants.js";
import { callHostValue } from "./state/defer.js";
import type { EditorLabels } from "./types.js";

const INSERT_TABLE = "Insert table";
const RETRY = "Retry";

export const DEFAULT_NAMES = {
  loading: "Loading editor…",
  loadFailed: "The editor failed to load.",
  retry: RETRY,
  moreBelow: "More below",
  /** Tab is taken inside code blocks and tables. */
  tabExitHint: "Press Escape, then Tab, to move focus out of the text.",
  menuShortcutHint: "Press Shift+F10 for actions on the selection, a link or an image.",
  tableShortcutHint: "In a table, press Alt+Shift+T for table actions.",

  toolbar: "Editor toolbar",
  toolbarActions: {
    undo: "Undo",
    redo: "Redo",
    bold: "Bold",
    italic: "Italic",
    strike: "Strikethrough",
    inlineCode: "Inline code",
    textColor: PALETTE_LABELS.color,
    highlight: PALETTE_LABELS.highlight,
    link: "Link",
    blockquote: "Blockquote",
    codeBlock: "Code block",
    bulletList: "Bullet list",
    orderedList: "Numbered list",
    taskList: "Task list",
    insertTable: INSERT_TABLE,
    divider: "Divider",
    image: "Image",
    removeImage: "Remove image",
    clearFormatting: "Clear marks and nodes",
    find: "Find & replace",
  },
  blockType: "Block type",
  align: "Align text",
  /** The whole name, not a suffix: a host has to replace the name and the noun together. */
  paletteGroup: (name: string) => `${name} options`,

  find: "Find and replace",
  /** Where the visible word IS the name, one key serves both, so a rename keeps the name
   * containing the label (WCAG 2.5.3). Replace and undo have a short visible word beside
   * their longer name. */
  findControls: {
    find: "Find",
    findPlaceholder: "Find…",
    matchCase: "Match case",
    wholeWord: "Whole word",
    wholeWordUnavailable: "Whole word (unavailable with regex)",
    regex: "Use regular expression",
    /** The three option toggles' group. */
    findOptions: "Search options",
    previous: "Previous match",
    next: "Next match",
    close: "Close",
    closeName: "Close find and replace",
    toggleReplace: "Toggle replace",
    replaceWith: "Replace with",
    replacePlaceholder: "Replace…",
    replaceOne: "Replace current match",
    replaceAll: "Replace all matches",
    replaceVisible: "Replace",
    replaceAllVisible: "Replace all",
    undoReplaceAll: "Undo replace all",
    undoVisible: "Undo",
    noResults: "No results",
    /** The counter as it is announced, since "1/3" is read as a fraction or a slash. */
    matchPosition: "{index} of {total}",
  },

  /** One Dismiss tip per kind of status: one word would describe none of the three. */
  imageStatusActions: {
    cancel: "Cancel",
    retry: RETRY,
    dismiss: "Dismiss",
    dismissSuccessTip: "Dismiss upload confirmation",
    dismissErrorTip: "Dismiss upload error",
    dismissNoticeTip: "Dismiss upload message",
  },
  markdownOffer: {
    message: "Looks like Markdown",
    convert: "Convert",
    dismiss: "Dismiss",
    announcement: "Pasted text looks like Markdown. Press Shift+F10 to convert it.",
    converted: "Converted from Markdown.",
    failed: "The text could not be converted.",
  },

  /** The toolbar's link panel; `linkForm` is the bubble's. */
  link: "Add or edit link",
  bubbleActions: "Editor actions",
  linkPreview: "Link preview",
  linkForm: "Edit link",
  linkFormGroup: "Link details",
  linkFormControls: {
    textLabel: "Display text",
    textPlaceholder: "Display text",
    urlLabel: "Link URL",
    urlPlaceholder: "Link URL (https://…)",
    cancel: "Cancel",
    apply: "Apply",
    open: "Open link",
    /** Its own key: the reason stays out of the name (WCAG 2.5.3). */
    openUnavailableTip: "Open link — unavailable until the URL is valid",
    openCurrent: "Open current link",
    remove: "Remove link",
  },
  imageForm: "Edit image alt text",
  imageFormGroup: "Image alt text",
  imageFormControls: {
    altLabel: "Image alt text",
    altPlaceholder: "Describe the image",
    emptyAltHint:
      "No alt text — a screen reader will skip this image. Leave it empty only if the image is decorative.",
    cancel: "Cancel",
    save: "Save",
  },

  table: INSERT_TABLE,
  tableSize: "Table size",
  tableSizeForm: "Insert a table by size",
  tableSizeHint: "Choose table size",
  tableRows: "Rows",
  tableColumns: "Columns",
  /** "by" where the others have "×": a screen reader speaks this one. */
  tableCell: (rows: number, cols: number) => `Insert ${rows} by ${cols} table`,
  tableInsert: (rows: number, cols: number) => `Insert ${rows} × ${cols}`,
  tablePreview: (rows: number, cols: number) => `Insert ${rows} × ${cols} table`,
  tableControls: "Table controls",
  tableActions: "Table actions",
  rowHandle: (index: number) => `Row ${index} actions`,
  columnHandle: (index: number) => `Column ${index} actions`,
  /** `aria-roledescription`: what the control is, which its name cannot say. */
  rowHandleRole: "row handle",
  columnHandleRole: "column handle",
  cellActions: "Cell actions",
  cellHandle: { merge: "Selected cells actions", split: "Merged cell actions" },
  cellAction: { merge: "Merge cells", split: "Split cell" },
} satisfies Partial<Record<keyof EditorLabels, unknown>>;

type Named<T> = T extends string
  ? string
  : T extends (...args: infer A) => string
    ? (...args: A) => string
    : { readonly [K in keyof T]: string };

export type EditorNames = {
  readonly [K in keyof typeof DEFAULT_NAMES]: Named<(typeof DEFAULT_NAMES)[K]>;
};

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
  return overlay(DEFAULT_NAMES, labels) as EditorNames;
}
