// The slash command's per-EDITOR host handlers: how an upload is performed and
// where an error message goes. Keyed by the editor instance, so two editors on
// one page keep their own pair, and a `null` handler unregisters. This module is
// the canonical home for them — the barrel re-exports it for module hygiene, not
// for bytes. See docs/details/editor-public-surface.md.

import type { Editor } from "@tiptap/core";
import type { UploadProgress, UploadResult } from "./upload";

type SlashErrorHandler = (message: string) => void;

/**
 * The slash palette's upload TRANSPORT, in the host's own shape.
 *
 * **The third argument is not optional decoration.** `uploadImageFile` reads
 * `onProgress` to CHOOSE its transport: with a channel it runs the XHR arm
 * (real progress, and the timeout ceiling bound to the internal controller);
 * without one it runs the `fetch` arm. So a seam that dropped the argument
 * did not just lose a progress bar — it ran a DIFFERENT transport, with
 * different cancel and timeout semantics, on one surface only.
 *
 * It is the same shape as `HostProps#uploadImage` on purpose: the palette
 * calls the host's transport, so it hands it the host's own channel.
 */
type SlashUploadHandler = (
  file: File,
  signal?: AbortSignal,
  onProgress?: (p: UploadProgress) => void,
) => Promise<UploadResult>;

/**
 * Where the palette's progress goes.
 *
 * A THIRD per-editor registry beside the error and upload ones, and the reason
 * is the same for all three: the palette runs inside the tiptap extension, and
 * the extension cannot reach the component-owned upload state. The palette
 * needs a CHANNEL to hand the transport, and the channel's sink lives in the
 * state — so the state has to hand the channel over.
 */
type SlashProgressHandler = (p: UploadProgress) => void;

const errorHandlers = new WeakMap<Editor, SlashErrorHandler>();
const uploadHandlers = new WeakMap<Editor, SlashUploadHandler>();
const progressHandlers = new WeakMap<Editor, SlashProgressHandler>();

export function setSlashErrorHandler(editor: Editor, handler: SlashErrorHandler | null): void {
  if (handler) errorHandlers.set(editor, handler);
  else errorHandlers.delete(editor);
}

export function setSlashUploadHandler(editor: Editor, handler: SlashUploadHandler | null): void {
  if (handler) uploadHandlers.set(editor, handler);
  else uploadHandlers.delete(editor);
}

export function setSlashProgressHandler(
  editor: Editor,
  handler: SlashProgressHandler | null,
): void {
  if (handler) progressHandlers.set(editor, handler);
  else progressHandlers.delete(editor);
}

export function getSlashErrorHandler(editor: Editor): SlashErrorHandler | undefined {
  return errorHandlers.get(editor);
}

export function getSlashUploadHandler(editor: Editor): SlashUploadHandler | undefined {
  return uploadHandlers.get(editor);
}

export function getSlashProgressHandler(editor: Editor): SlashProgressHandler | undefined {
  return progressHandlers.get(editor);
}
