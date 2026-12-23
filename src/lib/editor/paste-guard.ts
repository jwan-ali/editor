// Pasted and dropped slices reach the schema without passing the JSON ingest, and
// ProseMirror's `data-pm-slice` wrappers carry attributes no `parseHTML` saw.
// See docs/details/editor-safe-content.md §Pasted slices.

import { cellAttrRepairs, safeCodeLanguage } from "./safe-content";

type PastedNode = {
  type: { name: string; create: (attrs: unknown, content: unknown, marks: unknown) => PastedNode };
  attrs: Record<string, unknown>;
  marks: unknown;
  content: PastedFragment;
  copy: (content: PastedFragment) => PastedNode;
};

type PastedFragment = {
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

function attrRepairs({ type, attrs }: PastedNode): Record<string, unknown> | null {
  if (type.name === "tableCell" || type.name === "tableHeader") return cellAttrRepairs(attrs);
  const refused =
    type.name === "codeBlock" && attrs.language != null && !safeCodeLanguage(attrs.language);
  return refused ? { language: null } : null;
}

function repairNode(node: PastedNode): PastedNode {
  const content = repairFragment(node.content);
  const repairs = attrRepairs(node);
  if (repairs) return node.type.create({ ...node.attrs, ...repairs }, content, node.marks);
  return content === node.content ? node : node.copy(content);
}

/** `editorProps.transformPasted`: repairs a pasted or dropped slice. */
export function repairPastedSlice<T>(slice: T): T {
  const pasted = slice as { content: PastedFragment; openStart: number; openEnd: number };
  const content = repairFragment(pasted.content);
  if (content === pasted.content) return slice;
  const Slice = (slice as object).constructor as new (...args: unknown[]) => T;
  return new Slice(content, pasted.openStart, pasted.openEnd);
}
