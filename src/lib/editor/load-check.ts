// Whether a stored string loads: one answer for the editor (`stored-document.ts`) and for a
// server that asks without one (`checkStoredContent`). No Svelte, and tiptap is types only.
// See docs/details/editor-safe-content.md §Refused documents.

import type { JSONContent } from "@tiptap/core";
import type { Schema } from "@tiptap/pm/model";
import { clampTableSpans, emptyDoc, isRecord } from "./safe-content.js";

// Hosts render these verbatim.
const NOT_JSON = "Stored content is not valid JSON — showing an empty, read-only document.";
const NOT_A_DOC = "Stored content is not a valid document — showing an empty, read-only document.";
export const NOT_LOADABLE =
  "Stored content failed schema validation — showing an empty, read-only document.";

/** `json` parsed. An empty string and a bare doc with no content are empty, not faults. */
export function parseStored(json: string): { doc: JSONContent; refusal: string | null } {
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

let schemaPromise: Promise<Schema> | null = null;

function loadSchema(): Promise<Schema> {
  schemaPromise ??= Promise.all([import("@tiptap/core"), import("./extensions.js")])
    .then(async ([{ getSchema }, m]) => getSchema(await m.createImportExtensions()))
    .catch((error) => {
      // A failed chunk load is not cached.
      schemaPromise = null;
      throw error;
    });
  return schemaPromise;
}

/**
 * Why the editor would refuse `json`, or `null` when it loads. The message is the one
 * `oncontenterror` gets; `cause` holds what the schema said, when it was the schema.
 * For checking stored documents before an upgrade, without mounting an editor.
 */
export async function checkStoredContent(json: string | null): Promise<Error | null> {
  const { doc, refusal } = parseStored(json ?? "");
  if (refusal) return new Error(refusal);
  const fault = schemaFault(doc, await loadSchema());
  return fault ? new Error(NOT_LOADABLE, { cause: fault }) : null;
}
