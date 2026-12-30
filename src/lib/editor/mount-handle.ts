// The handle a host drives the editor through (`EditorHandle`).

import { untrack } from "svelte";
import type { Editor } from "@tiptap/core";
import { editorMode, type EditorInstanceDeps } from "./mount-deps.js";
import { abortRuns } from "./run-signal.js";
import type { createUpdateDelivery } from "./state/update-delivery";
import { isBlankDocument, type createStoredDocument } from "./stored-document";
import type { EditorHandle } from "./types";

type EditorHandleParts = {
  deps: EditorInstanceDeps;
  /** The editor is built after its handle, which its `onUpdate` passes to the host. */
  getEditor: () => Editor;
  stored: ReturnType<typeof createStoredDocument>;
  updates: ReturnType<typeof createUpdateDelivery>;
  /** Gates writes only: reads stay open, so a host can still save from its `onDestroy`. */
  alive: () => boolean;
};

export function createEditorHandle(parts: EditorHandleParts): EditorHandle {
  const { deps, getEditor, stored, updates, alive } = parts;
  // True inside `setValue`: its handlers run before the document is swapped, so an image
  // they asked for would land in the incoming one.
  let replacing = false;
  return {
    getValue: () => {
      if (stored.held !== null) return stored.held;
      const editor = getEditor();
      return isBlankDocument(editor.state.doc) ? "" : JSON.stringify(editor.getJSON());
    },
    getMarkdown: () => getEditor().getMarkdown(),
    setValue: (json) => {
      if (!alive()) return;
      const editor = getEditor();
      const outer = replacing;
      replacing = true;
      try {
        // Uploads end first: a host that holds its save during one hears `false` while the
        // outgoing document can still be read. `untrack`: a caller's effect must not subscribe.
        untrack(deps.uploads.abandonUploads);
        if (!alive()) return;
        // Then report the outgoing edit.
        untrack(updates.flush);
        if (!alive()) return;
        // Last before the load, so it also reaches a run the handlers above started.
        untrack(() => abortRuns(editor));
        if (!alive()) return;
        // All of it: loading runs host callbacks and reads props.
        untrack(() => {
          deps.markdownOffer.dismiss();
          // These act on the old document, and would write its content into the new one.
          deps.panel.closeIfMenu("link");
          deps.bubble.dropDocument();
          stored.load(editor, json ?? "");
        });
      } finally {
        replacing = outer;
      }
    },
    insertImage: (file) => {
      const editable = alive() && editorMode(deps) === "edit" && stored.held === null;
      if (!editable || replacing) return Promise.resolve(false);
      // `untrack`: a caller's effect must not subscribe to the upload state.
      return untrack(() => deps.uploads.insertImage(file, getEditor()));
    },
    isEmpty: () => stored.held === null && isBlankDocument(getEditor().state.doc),
    focus: () => {
      if (!alive() || deps.getDisabled()) return;
      const editor = getEditor();
      // tiptap's command does not focus a surface that is not editable.
      if (editor.isEditable) editor.commands.focus();
      else editor.view.dom.focus();
    },
  };
}
