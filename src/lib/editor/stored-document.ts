// What a stored string may become: a document, or a refusal that keeps the string and
// locks the editor. See docs/details/editor-safe-content.md §Refused documents.

import type { Editor, EditorOptions, Extension, JSONContent } from "@tiptap/core";
import type { Node as ProseMirrorNode, Schema } from "@tiptap/pm/model";
import { untrack } from "svelte";
import { clampTableSpans, emptyDoc, isRecord } from "./safe-content";

// Hosts render these verbatim.
const NOT_JSON = "Stored content is not valid JSON — showing an empty, read-only document.";
const NOT_A_DOC = "Stored content is not a valid document — showing an empty, read-only document.";
const NOT_LOADABLE =
  "Stored content failed schema validation — showing an empty, read-only document.";
const NOT_APPLIED = "Stored content could not be loaded — showing an empty, read-only document.";

/** `json` parsed. An empty string and a bare doc with no content are empty, not faults. */
function parseStored(json: string): { doc: JSONContent; refusal: string | null } {
  const empty = (refusal: string | null) => ({ doc: emptyDoc(), refusal });
  if (!json || !json.trim()) return empty(null);
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return empty(NOT_JSON);
  }
  if (!isRecord(parsed) || parsed.type !== "doc") return empty(NOT_A_DOC);
  const bare = Object.keys(parsed).every((key) => key === "type" || key === "content");
  const { content } = parsed;
  if (bare && (content === undefined || (Array.isArray(content) && !content.length)))
    return empty(null);
  // Here, because `TableView` loops over a span on the first paint.
  clampTableSpans(parsed);
  return { doc: parsed as JSONContent, refusal: null };
}

/** The first key holding a value that `known` does not name. */
function unknownKey(values: unknown, known: object = {}): string | undefined {
  if (values == null) return;
  if (!isRecord(values)) return "attrs";
  return Object.keys(values).find((key) => values[key] != null && !Object.hasOwn(known, key));
}

/** A field with a value that loading would silently drop, as `type.field`. */
function unsavedField(root: JSONContent, schema: Schema): string | null {
  const pending: JSONContent[] = [root];
  while (pending.length > 0) {
    const node = pending.pop()!;
    const { type, attrs, content, marks, text, ...rest } = node;
    const isText = type === "text";
    let lost =
      unknownKey(rest) ??
      unknownKey(attrs, schema.nodes[type!]!.spec.attrs) ??
      (isText && content?.length ? "content" : undefined) ??
      (!isText && text != null ? "text" : undefined);
    for (const { type: mark, attrs: markAttrs, ...markRest } of marks ?? []) {
      lost ??= unknownKey(markRest) ?? unknownKey(markAttrs, schema.marks[mark]!.spec.attrs);
    }
    if (lost) return `${type}.${lost}`;
    for (const child of content ?? []) pending.push(child);
  }
  return null;
}

/** Why `doc` would not survive a load and a save unchanged, or `null`. */
export function schemaFault(doc: JSONContent, schema: Schema): unknown {
  try {
    schema.nodeFromJSON(doc).check();
    const lost = unsavedField(doc, schema);
    return lost ? new Error(`The schema has no field ${lost}.`) : null;
  } catch (error) {
    return error;
  }
}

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

    /** `editable: false` stops typing only, so commands are refused here. */
    lockExtension(extension: typeof Extension) {
      return extension.create({
        name: "edDocumentLock",
        dispatchTransaction({ transaction, next }) {
          if (held !== null && transaction.docChanged) return;
          // A load is not an edit: autolink would turn its text into links.
          if (loading) transaction.setMeta("preventAutolink", true).setMeta("addToHistory", false);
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
