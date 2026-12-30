// Status and error sentences, all here so that `labels.messages` reaches each one.

import { imageTooLargeMessage } from "./constants.js";

const count = (n: number, one: string, many: string) => (n === 1 ? one : many);
const band = (side: "row" | "column") => (side === "row" ? "Row" : "Column");

const defaults = {
  /** The text area's name when neither `aria-label` nor `aria-labelledby` is set. */
  editorLabel: "Rich text editor",
  /** A pressed toolbar button that is not a toggle. */
  activeControl: (label: string) => `${label} (active)`,
  nothingToUndo: "Nothing to undo.",
  nothingToRedo: "Nothing to redo.",
  noImageSelected: "No image selected.",

  uploadNotConfigured: "Images can't be uploaded here.",
  uploadInFlight: "An image is already uploading — wait for it to finish.",
  /** Not phrased as a failure: the user asked for it. */
  uploadCancelled: "Image upload cancelled.",
  uploadFailed: "Image upload failed.",
  /** The status only: the response body is unbounded, and this is announced. */
  uploadHttpError: (status: number) => `Image upload failed (HTTP ${status}).`,
  uploadTimedOut: "Image upload timed out.",
  uploadBadResponse: "Image upload failed: unexpected server response.",
  uploadingImage: "Uploading image…",
  uploadProgress: "Image upload progress",
  /** Read out while several images upload, where a percentage would hide which one. */
  uploadBatchProgress: (done: number, total: number) => `${done} of ${total} images`,
  uploadProgressUnknown: "Image upload in progress",
  pickerOpen: "The image picker is already open — finish the current selection.",
  imageInserted: "Image inserted.",
  imagesInserted: (n: number) => `${n} ${count(n, "image", "images")} inserted.`,
  partialImagesInserted: (inserted: number, total: number, error: string) =>
    `${inserted} of ${total} images inserted — ${error}`,
  /** Ends a message shown beside a Retry it is not about. */
  retryPending: (n: number) =>
    count(
      n,
      "The earlier image can still be retried.",
      `The ${n} earlier images can still be retried.`,
    ),
  /** Files that came in one paste or drop with images, and are not images. */
  filesSkipped: (n: number) =>
    `${n} other ${count(n, "file was", "files were")} skipped — only images can be uploaded.`,
  /** Pasted images whose source cannot be stored. */
  imagesDropped: (n: number) =>
    count(
      n,
      "1 pasted image could not be included — add it as a file.",
      `${n} pasted images could not be included — add them as files.`,
    ),
  imageInsertFailed: "Image could not be inserted.",
  notAnImage: "Only image files can be uploaded.",
  svgNotSupported: "SVG images are not supported.",
  unsupportedImage: "Only PNG, JPEG, or WebP images are supported.",
  imageTooLarge: imageTooLargeMessage as (bytes: number, maxBytes: number) => string,

  linkSchemeBlocked: "That URL scheme is blocked — try http(s)://, mailto:, or a relative link.",
  linkUrlRequired: "Enter a URL for the link.",
  linkApplyFailed: "The link could not be applied.",
  linkRemoveFailed: "The link could not be removed.",
  unsafeLink: "Unsafe link — not opened",
  altSaveFailed: "The alt text could not be saved.",

  menuEmpty: "No options",
  slashMenu: "Commands",
  slashEmpty: "No matching commands — press Esc to dismiss",
  /** Starts with the row's visible title, "Image". */
  slashUploadingRow: "Image (uploading…)",
  slashPosition: (title: string, index: number, total: number) => `${title}, ${index} of ${total}`,
  /** A swatch from outside the palette. The hex tells two of them apart. */
  customColor: (hex: string) => `Custom colour (${hex})`,

  copied: "Copied",
  copyFailed: "Could not copy",
  actionFailed: "Action could not be completed",

  tableUpdated: "Table updated.",
  tableBandInstruction: "Alt+Arrow moves this row or column; Enter opens its actions.",
  mergeSplitUnavailable: "Select several cells to merge, or one merged cell to split.",
  bandMoved: (side: "row" | "column") => `${band(side)} moved.`,
  /** Said once for each band a drag crosses: the drop preview is only painted. */
  bandDropTarget: (side: "row" | "column", index: number) => `${band(side)} ${index}`,
  bandEdge: (side: "row" | "column", edge: "start" | "end") =>
    `${band(side)} is already ${edge === "start" ? "first" : "last"}.`,

  /** Counts matches, not edits: replacing text with the same text still counts. */
  replaced: (n: number) => `Replaced ${n} ${count(n, "match", "matches")}.`,
  findInvalidPattern: "That pattern is not a valid regular expression.",
  /** Too long is never compiled, so it is not called invalid. */
  findPatternTooLong: "That pattern is too long to use as a regular expression.",
  findReplaceUnavailable: "Replacing unavailable — this editor has no replace command",
  findStepInvalidPattern: "Stepping unavailable until the pattern is valid",
  findStepNoTerm: "Stepping unavailable without a search term",
};

export type EditorMessages = {
  [K in keyof typeof defaults]: (typeof defaults)[K] extends string ? string : (typeof defaults)[K];
};

export const DEFAULT_MESSAGES: Readonly<EditorMessages> = Object.freeze(defaults);

/** The table with a host's own wording over it, read at each use so that a change shows. */
export function liveMessages(
  overrides: () => Partial<EditorMessages> | undefined,
): Readonly<EditorMessages> {
  const table = {} as EditorMessages;
  for (const key of Object.keys(DEFAULT_MESSAGES) as (keyof EditorMessages)[]) {
    Object.defineProperty(table, key, {
      enumerable: true,
      get: () => overrides()?.[key] ?? DEFAULT_MESSAGES[key],
    });
  }
  return table;
}
