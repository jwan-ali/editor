// Status and error sentences, all here so that `labels.messages` reaches each one.

import {
  ACTION_FAILED_MESSAGE,
  bandDropTargetMessage,
  bandEdgeMessage,
  bandMovedMessage,
  BAND_ACTION_DONE_MESSAGE,
  COPY_DONE_MESSAGE,
  COPY_FAILED_MESSAGE,
  customColorLabel,
  droppedImagesMessage,
  FIND_PATTERN_INVALID_MESSAGE,
  FIND_PATTERN_TOO_LONG_MESSAGE,
  FIND_REPLACE_UNAVAILABLE_REASON,
  FIND_STEP_INVALID_PATTERN_REASON,
  FIND_STEP_NO_TERM_REASON,
  IMAGE_ALT_SAVE_FAILED_MESSAGE,
  IMAGE_INSERTED_MESSAGE,
  IMAGE_INSERT_FAILED_MESSAGE,
  IMAGE_PROGRESS_INDETERMINATE_LABEL,
  IMAGE_PROGRESS_LABEL,
  IMAGE_UPLOAD_BAD_RESPONSE_MESSAGE,
  IMAGE_UPLOAD_FAILED_MESSAGE,
  IMAGE_UPLOAD_TIMEOUT_MESSAGE,
  imagesInsertedMessage,
  imageTooLargeMessage,
  imageUploadHttpMessage,
  LINK_APPLY_FAILED_MESSAGE,
  LINK_REMOVE_FAILED_MESSAGE,
  LINK_SCHEME_BLOCKED_MESSAGE,
  LINK_URL_REQUIRED_MESSAGE,
  MENU_EMPTY_MESSAGE,
  MERGE_SPLIT_REASON,
  NON_IMAGE_MESSAGE,
  partialImagesInsertedMessage,
  PICKER_OPEN_MESSAGE,
  replaceAllMessage,
  retryPendingMessage,
  skippedFilesMessage,
  SLASH_EMPTY_MESSAGE,
  SLASH_MENU_LABEL,
  slashPositionMessage,
  SVG_NOT_SUPPORTED_MESSAGE,
  TABLE_BAND_INSTRUCTION,
  TOOLBAR_REDO_UNAVAILABLE_REASON,
  TOOLBAR_REMOVE_IMAGE_UNAVAILABLE_REASON,
  TOOLBAR_UNDO_UNAVAILABLE_REASON,
  UNSAFE_TARGET_REASON,
  UNSUPPORTED_IMAGE_MESSAGE,
  UPLOADING_IMAGE_MESSAGE,
  UPLOADING_IMAGE_ROW_LABEL,
  UPLOAD_CANCELLED_MESSAGE,
  UPLOAD_IN_FLIGHT_MESSAGE,
  UPLOAD_NOT_CONFIGURED_MESSAGE,
  EDITOR_SURFACE_LABEL,
  activeControlLabel,
} from "./constants.js";

const defaults = {
  /** The text area's name when neither `aria-label` nor `aria-labelledby` is set. */
  editorLabel: EDITOR_SURFACE_LABEL,
  /** A pressed toolbar button that is not a toggle. */
  activeControl: activeControlLabel,
  nothingToUndo: TOOLBAR_UNDO_UNAVAILABLE_REASON,
  nothingToRedo: TOOLBAR_REDO_UNAVAILABLE_REASON,
  noImageSelected: TOOLBAR_REMOVE_IMAGE_UNAVAILABLE_REASON,

  uploadNotConfigured: UPLOAD_NOT_CONFIGURED_MESSAGE,
  uploadInFlight: UPLOAD_IN_FLIGHT_MESSAGE,
  uploadCancelled: UPLOAD_CANCELLED_MESSAGE,
  uploadFailed: IMAGE_UPLOAD_FAILED_MESSAGE,
  uploadHttpError: imageUploadHttpMessage,
  uploadTimedOut: IMAGE_UPLOAD_TIMEOUT_MESSAGE,
  uploadBadResponse: IMAGE_UPLOAD_BAD_RESPONSE_MESSAGE,
  uploadingImage: UPLOADING_IMAGE_MESSAGE,
  uploadProgress: IMAGE_PROGRESS_LABEL,
  uploadProgressUnknown: IMAGE_PROGRESS_INDETERMINATE_LABEL,
  pickerOpen: PICKER_OPEN_MESSAGE,
  imageInserted: IMAGE_INSERTED_MESSAGE,
  imagesInserted: imagesInsertedMessage,
  partialImagesInserted: partialImagesInsertedMessage,
  retryPending: retryPendingMessage,
  filesSkipped: skippedFilesMessage,
  imagesDropped: droppedImagesMessage,
  imageInsertFailed: IMAGE_INSERT_FAILED_MESSAGE,
  notAnImage: NON_IMAGE_MESSAGE,
  svgNotSupported: SVG_NOT_SUPPORTED_MESSAGE,
  unsupportedImage: UNSUPPORTED_IMAGE_MESSAGE,
  imageTooLarge: imageTooLargeMessage as (bytes: number, maxBytes: number) => string,

  linkSchemeBlocked: LINK_SCHEME_BLOCKED_MESSAGE,
  linkUrlRequired: LINK_URL_REQUIRED_MESSAGE,
  linkApplyFailed: LINK_APPLY_FAILED_MESSAGE,
  linkRemoveFailed: LINK_REMOVE_FAILED_MESSAGE,
  unsafeLink: UNSAFE_TARGET_REASON,
  altSaveFailed: IMAGE_ALT_SAVE_FAILED_MESSAGE,

  menuEmpty: MENU_EMPTY_MESSAGE,
  slashMenu: SLASH_MENU_LABEL,
  slashEmpty: SLASH_EMPTY_MESSAGE,
  slashUploadingRow: UPLOADING_IMAGE_ROW_LABEL,
  slashPosition: slashPositionMessage,
  customColor: customColorLabel,

  copied: COPY_DONE_MESSAGE,
  copyFailed: COPY_FAILED_MESSAGE,
  actionFailed: ACTION_FAILED_MESSAGE,

  tableUpdated: BAND_ACTION_DONE_MESSAGE,
  tableBandInstruction: TABLE_BAND_INSTRUCTION,
  mergeSplitUnavailable: MERGE_SPLIT_REASON,
  bandMoved: bandMovedMessage,
  bandDropTarget: bandDropTargetMessage,
  bandEdge: bandEdgeMessage,

  replaced: replaceAllMessage,
  findInvalidPattern: FIND_PATTERN_INVALID_MESSAGE,
  findPatternTooLong: FIND_PATTERN_TOO_LONG_MESSAGE,
  findReplaceUnavailable: FIND_REPLACE_UNAVAILABLE_REASON,
  findStepInvalidPattern: FIND_STEP_INVALID_PATTERN_REASON,
  findStepNoTerm: FIND_STEP_NO_TERM_REASON,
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
