// What a stored string may become: a document, or a refusal that keeps the string and
// locks the editor. See docs/details/editor-stored-documents.md §Refused documents.

import type { Editor, EditorOptions, Extension, JSONContent } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { Plugin } from "@tiptap/pm/state";
import { untrack } from "svelte";
import { NOT_LOADABLE, parseStored, schemaFault } from "./load-check";
import { emptyDoc } from "./safe-content";

// Hosts render these verbatim.
const NOT_APPLIED = "Stored content could not be loaded — showing an empty, read-only document.";

/** One paragraph with nothing in or on it: the only document that saves as `''`. */
export function isBlankDocument(doc: ProseMirrorNode): boolean {
  const only = doc.firstChild;
  return (
    doc.childCount === 1 &&
    only?.type.name === "paragraph" &&
    only.content.size === 0 &&
    Object.values(only.attrs).every((value) => value == null)
  );
}

/** Empties undo and redo: what the old document left there would apply to the new one. */
function forgetHistory(editor: Editor): void {
  const { plugins } = editor.state;
  editor.unregisterPlugin("history");
  // Registered again, in its place, it starts empty.
  const history = plugins.find((plugin) => !editor.state.plugins.includes(plugin));
  if (history) editor.registerPlugin(history, () => [...plugins]);
}

type DocumentHost = {
  /** Whether the mode lets an unlocked document be edited. */
  editable: () => boolean;
  /** A string was refused: `message` is for the host's user, `fault` for the console. */
  onRefused: (message: string, fault?: unknown) => void;
  /** The editor became locked or unlocked after it was built. */
  onLockChange: (locked: boolean) => void;
};

/** One editor's loading: the constructor's content, later replacements and the lock. */
export function createStoredDocument(host: DocumentHost) {
  // The refused string. While it is held nothing may change the document.
  let held: string | null = null;
  let loading = false;

  return {
    /** What `getValue` must hand back instead of the document, or `null`. */
    get held() {
      return held;
    },

    /** `editable: false` stops typing only, so changes by commands are refused here. */
    lockExtension(extension: typeof Extension, plugin: typeof Plugin) {
      return extension.create({
        name: "edDocumentLock",
        addProseMirrorPlugins: () => [
          new plugin({
            // While loading only the load itself passes; otherwise only an editable document
            // changes, so a late command cannot write into a readonly or disabled one.
            filterTransaction: (tr) =>
              !tr.docChanged || (loading ? tr.getMeta("edLoad") === true : host.editable()),
          }),
        ],
        dispatchTransaction({ transaction, next }) {
          if (held !== null && transaction.docChanged) return;
          // A load is not an edit: what a plugin appends to it (links, table repairs) is refused.
          if (loading) transaction.setMeta("edLoad", true).setMeta("addToHistory", false);
          // Listeners write state, and a removed editor blurs while Svelte is updating.
          untrack(() => next(transaction));
        },
      });
    },

    /** Constructor options for `json`. The schema exists only in `onBeforeCreate`. */
    options(json: string): Partial<EditorOptions> {
      const { doc, refusal } = parseStored(json);
      if (refusal) {
        held = json;
        host.onRefused(refusal);
      }
      return {
        content: doc,
        editable: host.editable() && held === null,
        onBeforeCreate: ({ editor }) => {
          const fault = held === null ? schemaFault(doc, editor.schema) : null;
          if (fault) {
            held = json;
            host.onRefused(NOT_LOADABLE, fault);
          }
          if (held === null) return;
          editor.options.content = emptyDoc();
          editor.options.editable = false;
        },
      };
    },

    /** Replace a live editor's document with `json`. */
    load(editor: Editor, json: string): void {
      const { doc, refusal } = parseStored(json);
      let fault = refusal ? null : schemaFault(doc, editor.schema);
      let message = refusal ?? (fault ? NOT_LOADABLE : null);
      const show = (content: JSONContent): boolean => {
        try {
          editor.commands.setContent(content, { emitUpdate: false, errorOnInvalidContent: true });
          return true;
        } catch (error) {
          fault ??= error;
          return false;
        }
      };
      const previous = held;
      held = null;
      untrack(() => forgetHistory(editor));
      loading = true;
      // A plugin or node view can throw on a document the schema accepts.
      if (!message && !show(doc)) message = NOT_APPLIED;
      if (message) show(emptyDoc());
      loading = false;
      // A refusal locks even when the empty document could not be shown.
      held = message ? json : null;
      if ((previous === null) !== (held === null)) {
        editor.setEditable(held === null && host.editable(), false);
        host.onLockChange(held !== null);
      }
      if (message) host.onRefused(message, fault);
    },
  };
}
