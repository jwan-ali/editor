// Tells a host's action or slash command that its document is gone or can no longer be edited.

import type { Editor } from "@tiptap/core";

const controllers = new WeakMap<Editor, AbortController>();

/** The signal for a run that starts now; the next `abortRuns` aborts it. */
export function runSignal(editor: Editor): AbortSignal {
  let controller = controllers.get(editor);
  if (!controller) controllers.set(editor, (controller = new AbortController()));
  return controller.signal;
}

export function abortRuns(editor: Editor): void {
  const controller = controllers.get(editor);
  // Dropped first, so a run started by an abort listener gets a fresh signal.
  controllers.delete(editor);
  controller?.abort();
}
