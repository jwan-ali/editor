// Makes the Markdown parser's JSON valid for the editor's schema, for the server import and for a
// paste. Tiptap is types only here. See docs/details/editor-docx.md.

import type { JSONContent } from "@tiptap/core";
import type { Fragment, MarkType, Node, NodeType, Schema } from "@tiptap/pm/model";
import { MAX_CONTENT_WALK_DEPTH, isContentShape, safeCodeLanguage } from "./safe-content.js";

/** Neighbouring inline nodes where only blocks may go, as one paragraph. */
export function wrapLoose(nodes: JSONContent[], schema: Schema): JSONContent[] {
  const blocks: JSONContent[] = [];
  let loose: JSONContent[] | null = null;
  for (const node of nodes) {
    if (!schema.nodes[node.type ?? ""]?.isInline) {
      blocks.push(node);
      loose = null;
    } else if (loose) loose.push(node);
    else blocks.push({ type: "paragraph", content: (loose = [node]) });
  }
  return blocks;
}

/**
 * The parser's JSON, changed to fit the schema: `@tiptap/markdown` applies neither a node's content
 * rule nor a mark's `excludes`. Both are read FROM THE SCHEMA.
 *
 * `keep` names a mark that wins over one that excludes it: a link over code.
 */
export function normaliseForSchema(
  node: unknown,
  schema: Schema,
  keep?: string,
  depth = 0,
): JSONContent[] {
  // Before anything reads the node.
  if (!isContentShape(node)) throw malformedImport(node);
  // BEFORE going deeper, or the stack has already overflowed.
  if (depth > MAX_CONTENT_WALK_DEPTH) {
    throw new Error("Imported markdown is nested too deeply.");
  }
  const nodeType = nodeTypeOf(node, schema);
  if (node.marks?.length) node.marks = normaliseMarks(node.marks, schema, keep);
  // A fence's info string may carry more than the language (`js {1,3}`). Keeping
  // the first word, or none, is what stops one label refusing the whole import.
  if (node.type === "codeBlock" && typeof node.attrs?.language === "string") {
    node.attrs.language = safeCodeLanguage(node.attrs.language.split(/\s/)[0]) || null;
  }
  // An unknown node type is left alone for the validator to name, rather than
  // guessed at here.
  if (!nodeType || !node.content) return [node];

  // A refused image leaves its description as text, where the parser had a block.
  const children = nodeType.inlineContent ? node.content : wrapLoose(node.content, schema);
  const kept: JSONContent[] = [];
  const hoisted: JSONContent[] = [];
  // Built ONCE, not per child: `nodeType` is fixed for the whole loop, so the
  // minimal valid content is too. See `minimalContentOf`.
  const minimal = minimalContentOf(nodeType);
  for (const raw of children) {
    // Each piece by itself: what came out of the child is tested against THIS node.
    for (const piece of normaliseForSchema(raw, schema, keep, depth + 1)) {
      if (accepts(minimal, nodeTypeOf(piece, schema))) kept.push(piece);
      else hoisted.push(piece);
    }
  }

  // Nothing is left in this node, or the parser gave it nothing. A type that may be empty is
  // dropped: `# ![img]` is an image and no heading. One that may not, such as a list item, gets the
  // content it requires. No written content is lost: what was taken out returns as siblings.
  if (kept.length === 0) {
    if (!acceptsEmpty(nodeType)) {
      node.content = fillFor(nodeType, node.attrs);
      return [node, ...hoisted];
    }
    if (node.content.length > 0) return hoisted;
  }
  // It may lack what has to come first: a list item needs a paragraph before its image.
  if (kept.length) {
    node.content = fillWith(nodeType, node, kept, schema) ?? kept;
  } else {
    node.content = kept;
  }
  return [node, ...hoisted];
}

/**
 * What the type requires around `kept`, or `null` when it cannot be built. `createAndFill`, because
 * `create` fills nothing.
 */
function fillWith(
  parent: NodeType,
  node: JSONContent,
  kept: JSONContent[],
  schema: Schema,
): JSONContent[] | null {
  try {
    // `nodeFromJSON`, which keeps each child's own content; `createAndFill` fills only one level.
    const nodes = kept.map((child) => schema.nodeFromJSON(child));
    const filled = parent.createAndFill(node.attrs ?? null, nodes, undefined);
    if (!filled) return null;
    // Only added children count. `createAndFill` also fills in default attributes, and applying
    // those would change documents that were fine.
    if (filled.childCount === nodes.length) return null;
    return filled.content.toJSON() as JSONContent[];
  } catch {
    // ProseMirror refused to build the node — an unknown child type, which
    // the validator names better than this helper could.
    return null;
  }
}

/** A minimal valid content for a type that REQUIRES content and has none. */
function fillFor(parent: NodeType, attrs: Record<string, unknown> | undefined) {
  const filled = parent.createAndFill(attrs ?? null);
  // Only the content: the filled node has lost the attributes, such as a task's `checked`.
  return (filled?.content.toJSON() as JSONContent[] | undefined) ?? [];
}

/**
 * The node's type, or `undefined` for one the schema does not know, which is left for the validator
 * to name.
 */
function nodeTypeOf(node: JSONContent, schema: Schema): NodeType | undefined {
  return typeof node.type === "string" ? schema.nodes[node.type] : undefined;
}

/**
 * Can this type hold this child ANYWHERE? `contentMatch.matchType` answers for the FIRST place
 * only, and a list item starts with a paragraph. So it is asked after the type's own minimal
 * content.
 */
function accepts(minimal: Node | null, child: NodeType | undefined): boolean {
  if (!child) return true;
  // One that cannot be built is left to the validator.
  if (!minimal) return true;
  return minimal.contentMatchAt(minimal.childCount).matchType(child) !== null;
}

/**
 * The type's minimal content, built once per node and not per child: an import can have hundreds of
 * thousands.
 */
function minimalContentOf(nodeType: NodeType): Node | null {
  return nodeType.createAndFill();
}

/**
 * May this type be empty? `matchType(null)` says no for every type, and `validContent` repairs
 * instead of answering.
 */
function acceptsEmpty(type: NodeType): boolean {
  try {
    // `checkContent` is what `NodeType.check` calls; the public types leave it out.
    const empty = type.create().content;
    (type as unknown as { checkContent(content: Fragment): void }).checkContent(empty);
    return true;
  } catch {
    // The throw IS the answer: `checkContent` rejects empty content for the
    // types that require it.
    return false;
  }
}

/**
 * The marks the schema allows together, whatever their order. ProseMirror only sorts them, and
 * `Mark.addToSet` depends on the order.
 *
 * - A repeated type keeps its FIRST mark.
 * - Of two where one excludes the other, the one that excludes stays.
 * - Two that exclude EACH OTHER both stay, and the validator reports them: there is no right
 *   answer.
 *
 * With an unknown type the marks stay as they are, for the validator to name.
 */
function normaliseMarks(
  marks: NonNullable<JSONContent["marks"]>,
  schema: Schema,
  keep?: string,
): JSONContent["marks"] {
  // With the type beside the JSON: the exclusion is read from the type, and the JSON has only its
  // name.
  type MarkJson = { type: string; attrs?: Record<string, unknown> };
  const entries: { json: MarkJson; type: MarkType }[] = [];
  for (const m of marks as MarkJson[]) {
    if (typeof m.type !== "string") return marks;
    const type = schema.marks[m.type];
    // Unknown mark type: return the input untouched so the validator names it.
    if (!type) return marks;
    // Collapse repeats, keeping the first occurrence, so the attrs the parser
    // put first are the ones kept and the result is order-stable.
    if (entries.some((e) => e.type.name === type.name)) continue;
    entries.push({ json: m, type });
  }

  // `code` excludes everything and wins over `bold`, in either order.
  const wanted = entries.find((e) => e.type.name === keep);
  const allowed = wanted
    ? entries.filter((e) => e === wanted || !excludes(e.type, wanted.type))
    : entries;
  const kept = allowed.filter((entry, i) =>
    allowed.every((other, j) => {
      if (i === j) return true;
      return !(excludes(other.type, entry.type) && !excludes(entry.type, other.type));
    }),
  );

  // Valid marks stay as they are: building them again would add their default attributes.
  if (
    sameShape(
      kept.map((e) => e.json),
      marks,
    )
  )
    return marks;
  return kept.map((e) => e.json);
}

/** ProseMirror's own `excludes` rule, read off the mark type's spec. */
function excludes(a: MarkType, b: MarkType): boolean {
  const value = (a.spec as { excludes?: string | MarkType | boolean }).excludes;
  if (value === undefined || value === "" || value === false) return false;
  // `_` is the "excludes every other mark" sentinel; anything else is either a
  // type name or, in newer ProseMirror, the type.
  if (value === "_" || value === true) return true;
  return typeof value === "string" ? value === b.name : value === b;
}

/** The same types in the same order. For marks; nodes are compared differently below. */
function sameShape(present: { type: string }[], input: { type?: string }[]): boolean {
  return present.length === input.length && present.every((m, i) => m.type === input[i]!.type);
}

/** What was thrown, by the name of its class. A parser can throw anything. */
export function describe(error: unknown): string {
  if (error instanceof Error) return error.name;
  return typeof error;
}

/**
 * The error for a tree that cannot be read, for its root and for every node. The node is the
 * `cause`.
 */
export function malformedImport(node: unknown): Error {
  return new Error(`Imported markdown produced a malformed node (${describe(node)}).`, {
    cause: node,
  });
}
