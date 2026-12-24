// The slash palette's per-EDITOR image handler. Keyed by the editor instance, so two
// editors on one page keep their own, and `null` unregisters. This module is its
// canonical home. See docs/details/editor-public-surface.md.

import type { Editor } from "@tiptap/core";

/**
 * Pick an image and upload it. The palette runs inside the tiptap extension and cannot
 * reach the component-owned upload state, so the host hands its picker over.
 * `beforeUpload` runs once a file is chosen; answering `false` drops the file. The
 * promise settles when the upload is over.
 */
type SlashImageHandler = (beforeUpload: () => boolean) => Promise<void>;

const imageHandlers = new WeakMap<Editor, SlashImageHandler>();

export function setSlashImageHandler(editor: Editor, handler: SlashImageHandler | null): void {
  if (handler) imageHandlers.set(editor, handler);
  else imageHandlers.delete(editor);
}

export function getSlashImageHandler(editor: Editor): SlashImageHandler | undefined {
  return imageHandlers.get(editor);
}
