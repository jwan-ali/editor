// Pasted and dropped slices reach the schema without passing the JSON ingest, and
// ProseMirror's `data-pm-slice` wrappers carry attributes no `parseHTML` saw.
// See docs/details/editor-stored-documents.md §Pasted slices.

import type { Node } from "@tiptap/pm/model";
import { TEXT_ALIGNMENTS, cellAttrRepairs, safeCodeLanguage } from "./safe-content";
import { regularTable } from "./table-repair";

/** The `type` values HTML gives an `<ol>`. */
const LIST_TYPES: ReadonlySet<unknown> = new Set(["1", "a", "A", "i", "I"]);

type PastedNode = {
  type: { name: string; create: (attrs: unknown, content: unknown, marks: unknown) => PastedNode };
  attrs: Record<string, unknown>;
  marks: unknown;
  content: PastedFragment;
  copy: (content: PastedFragment) => PastedNode;
};

type PastedFragment = {
  childCount: number;
  forEach: (fn: (node: PastedNode, offset: number, index: number) => void) => void;
  replaceChild: (index: number, node: PastedNode) => PastedFragment;
};

function repairFragment(fragment: PastedFragment): PastedFragment {
  let repaired = fragment;
  fragment.forEach((node, _offset, index) => {
    const next = repairNode(node);
    if (next !== node) repaired = repaired.replaceChild(index, next);
  });
  return repaired;
}

/** A heading level or list numbering the renderer would not honour. */
function blockRepairs({ type, attrs }: PastedNode): Record<string, unknown> {
  const repairs: Record<string, unknown> = {};
  const { textAlign, level, start } = attrs;
  if (textAlign != null && !TEXT_ALIGNMENTS.has(textAlign as string)) repairs.textAlign = null;
  // `1` is what an unknown level already renders as.
  if (
    type.name === "heading" &&
    !(Number.isInteger(level) && Number(level) >= 1 && Number(level) <= 6)
  )
    repairs.level = 1;
  if (type.name === "orderedList") {
    if (start != null && !Number.isSafeInteger(start)) repairs.start = 1;
    if (attrs.type != null && !LIST_TYPES.has(attrs.type)) repairs.type = null;
  }
  return repairs;
}

function attrRepairs(node: PastedNode): Record<string, unknown> | null {
  const { type, attrs } = node;
  if (type.name === "tableCell" || type.name === "tableHeader") return cellAttrRepairs(attrs);
  if (type.name === "codeBlock") {
    return attrs.language != null && !safeCodeLanguage(attrs.language) ? { language: null } : null;
  }
  if (type.name === "taskItem") {
    // Anything truthy draws as checked, `"false"` included.
    const { checked } = attrs;
    return typeof checked === "boolean" ? null : { checked: checked === "true" };
  }
  const repairs = blockRepairs(node);
  return Object.keys(repairs).length > 0 ? repairs : null;
}

function repairNode(node: PastedNode): PastedNode {
  const content = repairFragment(node.content);
  const repairs = attrRepairs(node);
  if (repairs) return node.type.create({ ...node.attrs, ...repairs }, content, node.marks);
  return content === node.content ? node : node.copy(content);
}

/** Makes each table a rectangle, except one an open end of the slice cuts through. */
function regularTables(fragment: PastedFragment, openStart: number, openEnd: number) {
  let repaired = fragment;
  fragment.forEach((node, _offset, index) => {
    const start = index === 0 ? openStart : 0;
    const end = index === fragment.childCount - 1 ? openEnd : 0;
    const content = regularTables(node.content, Math.max(start - 1, 0), Math.max(end - 1, 0));
    let next = content === node.content ? node : node.copy(content);
    if (!start && !end && (next as unknown as Node).type.spec.tableRole === "table")
      next = regularTable(next as unknown as Node) as unknown as PastedNode;
    if (next !== node) repaired = repaired.replaceChild(index, next);
  });
  return repaired;
}

/** `editorProps.transformPasted`: repairs a pasted or dropped slice. */
export function repairPastedSlice<T>(slice: T): T {
  const pasted = slice as { content: PastedFragment; openStart: number; openEnd: number };
  const content = regularTables(repairFragment(pasted.content), pasted.openStart, pasted.openEnd);
  if (content === pasted.content) return slice;
  const Slice = (slice as object).constructor as new (...args: unknown[]) => T;
  return new Slice(content, pasted.openStart, pasted.openEnd);
}
