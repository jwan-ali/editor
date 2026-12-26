// Makes the Markdown parser's JSON valid for the editor's schema. Shared by the server
// import (`server/to-json.ts`) and the paste conversion (`markdown-paste.ts`), which is why
// tiptap is types only here. See docs/details/editor-docx.md.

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
 * Normalise the markdown parser's JSON to the editor's schema, structurally.
 *
 * `@tiptap/markdown` builds JSON directly and so never runs ProseMirror's two
 * structural rules — a node type's content expression, and a mark's `excludes`
 * — on its own output, and it emits documents the editor's own schema rejects
 * for ordinary markdown. The fix is to normalise rather than to stop
 * validating: both rules are read FROM THE SCHEMA.
 *
 * `keep` names a mark that wins over one that excludes it: the import and the paste
 * conversion keep `link` over `code`.
 *
 * The shape gate is the FIRST line, before this function touches the node.
 * See docs/details/editor-docx.md.
 */
export function normaliseForSchema(
  node: unknown,
  schema: Schema,
  keep?: string,
  depth = 0,
): JSONContent[] {
  // Shape FIRST, before the depth cap and before any dereference. Ordering
  // against the cap does not matter here (both throw), but ordering against the
  // dereference is the whole fix: `isContentShape` is a shallow O(1) property
  // test, and past the cap the depth arm below throws before recursing anyway.
  if (!isContentShape(node)) throw malformedImport(node);
  // `MAX_CONTENT_WALK_DEPTH`, imported from `safe-content.ts` rather than
  // re-declared: this walker reads the SAME untrusted shape as that module's
  // three, so a second number here is a second answer to one question. The
  // check runs BEFORE the recursion, which is the whole point — a cap
  // enforced on the way back out has already paid for the stack overflow it
  // was meant to prevent.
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
    // A child can itself split, so each PIECE is placed independently: what a
    // grandchild hoisted out of the child has to be tested against THIS node,
    // not against the child it left.
    for (const piece of normaliseForSchema(raw, schema, keep, depth + 1)) {
      if (accepts(minimal, nodeTypeOf(piece, schema))) kept.push(piece);
      else hoisted.push(piece);
    }
  }

  // This node has no content, because the hoist emptied it or the parser gave it
  // none (`>`, `1. `). What happens next is a question only the schema can
  // answer, and it has TWO answers:
  //
  //   - the type ACCEPTS empty (`paragraph`, `heading` — `inline*`). Then an empty
  //     one is an artifact the source never had, and it is dropped: `# ![img]` is
  //     an image that happened to be a heading, not a heading with no title, and
  //     storing it would put an unlabelled entry in the AT navigation tree.
  //   - the type REQUIRES content (`listItem` is `paragraph block*`). Then the
  //     node cannot be dropped at all, and dropping its last child left it as
  //     `content: []` — the third shape this repair has to handle, and the one
  //     `Invalid content for node listItem: <>` is. It is REFILLED with the
  //     node type's own required content, which `createAndFill` is ProseMirror's
  //     own primitive for.
  //
  // Neither deletes authored content: a node is dropped only if the hoist emptied
  // it, and whatever the hoist removed is returned as siblings.
  if (kept.length === 0) {
    if (!acceptsEmpty(nodeType)) {
      node.content = fillFor(nodeType, node.attrs);
      return [node, ...hoisted];
    }
    if (node.content.length > 0) return hoisted;
  }
  // `kept` is non-empty but may still need a PREFIX: `listItem` is
  // `paragraph block*`, so an item whose only child is a hoisted image is
  // `[image]` — invalid, because the required leading `paragraph` went away with
  // the empty one, and the item then fails as `Invalid content for node
  // listItem`. `createAndFill` with the kept content is ProseMirror's own answer
  // to "make this valid around what you have", so the prefix is read from the
  // schema rather than hard-coded — and a type needing none pays nothing.
  if (kept.length) {
    node.content = fillWith(nodeType, node, kept, schema) ?? kept;
  } else {
    node.content = kept;
  }
  return [node, ...hoisted];
}

/**
 * `kept` wrapped in whatever the type requires around it, or `null` when it
 * cannot be built (an unknown child type, which the validator names better).
 *
 * `createAndFill` — not `create`, which does not fill, and not
 * `contentMatch.fillBefore`, which returns a Fragment whose `size` and `toJSON()`
 * disagree for the prefix-plus-content case this is asking about.
 */
function fillWith(
  parent: NodeType,
  node: JSONContent,
  kept: JSONContent[],
  schema: Schema,
): JSONContent[] | null {
  try {
    // `nodeFromJSON` rather than `type.create(attrs)`, and the difference is
    // the whole bug this helper had: `create` with no content builds an EMPTY
    // child, so probing a `bulletList` whose child is a `listItem` handed
    // `createAndFill` a fragment that is already invalid one level down — and
    // `createAndFill` only fills the level it is asked about, so it returned
    // `{ type: 'listItem' }` with no content and the item failed as
    // `Invalid content for node listItem: <>` all the same. The child carries
    // its OWN already-repaired content here, so building it from that is both
    // correct and one line.
    const nodes = kept.map((child) => schema.nodeFromJSON(child));
    const filled = parent.createAndFill(node.attrs ?? null, nodes, undefined);
    if (!filled) return null;
    // Did the schema INSERT anything? That is the only part of the result worth
    // applying, and asking it precisely is what keeps the repair a no-op
    // everywhere else: `createAndFill` also fills in each child's DEFAULT attrs,
    // so applying its result whenever it merely DIFFERS put `width`/`height` on
    // an image and `class`/`rel`/`target` on a link, and an already-valid
    // document comes back in a new shape. A prefix shows up as more children
    // than were handed in, and nothing else counts.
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
  // The attrs passed in, not the filled node's: a task-list item carries
  // `checked`, and `createAndFill()` with no attrs would answer `false` for a
  // checked item that only ever had a checkbox in it. Only the content is taken.
  return (filled?.content.toJSON() as JSONContent[] | undefined) ?? [];
}

/**
 * The node type for a `JSONContent`, or `undefined` when it has no `type` or the
 * schema has no such node.
 *
 * `JSONContent['type']` is `string | undefined` in tiptap's own types, and a
 * `JSONContent` with no `type` at all reaches here from a third-party parser. Both
 * are left for the validator to name rather than guessed at: `accepts` treats an
 * unknown child as acceptable, so the repair leaves it in place and the
 * `createNodeFromContent` call reports it.
 */
function nodeTypeOf(node: JSONContent, schema: Schema): NodeType | undefined {
  return typeof node.type === "string" ? schema.nodes[node.type] : undefined;
}

/**
 * "Can this node type hold this child ANYWHERE?", asked of the schema.
 *
 * **Not** `parent.contentMatch.matchType(child)`, which is the obvious call and
 * answers a different question: "can this be the FIRST child". For `listItem`
 * (`paragraph block*`) that is `false` for an `image`, so the repair hoisted a
 * list item's only image out to the LIST level and left the item empty — an
 * unlabelled bullet the author never wrote, with the image beside it. `fillBefore`
 * is no better; it answers "what must precede this", not "does this fit".
 *
 * The question is whether some valid sequence reaches a state that admits the
 * child, and the schema already knows one such sequence: the node type's own
 * minimal valid content. `createAndFill()` builds it, `contentMatchAt` walks to
 * the state after it, and `matchType` asks the real question there. All three
 * are public API, and the answers are the ones that matter — `listItem <- image`
 * fits, `paragraph <- image` does not.
 */
function accepts(minimal: Node | null, child: NodeType | undefined): boolean {
  if (!child) return true;
  // A type that cannot be built at all (no minimal form) is left to the
  // validator; treating it as "holds anything" keeps the repair a no-op there
  // rather than guessing a placement.
  if (!minimal) return true;
  return minimal.contentMatchAt(minimal.childCount).matchType(child) !== null;
}

/**
 * The minimal valid content for a node type, built ONCE per node rather than
 * once per CHILD.
 *
 * `accepts` took a `NodeType` and called `createAndFill()` itself, which is
 * loop-invariant: `normaliseForSchema` resolves `nodeType` once and then asks
 * the same question about every piece of every child. `createAndFill()`
 * allocates a `Node` plus a `Fragment` — and for a `listItem`, a whole
 * `paragraph` — so building it per CHILD would spend hundreds of thousands of
 * throwaway node constructions on a 10 MB `MAX_MARKDOWN_BYTES` import, on an
 * AUTHENTICATED route.
 *
 * Splitting construction from the question is what makes the hoist possible, and
 * the accept set is unchanged because `minimal` was already invariant across the
 * loop: same object, same `contentMatchAt` state, same answers.
 */
function minimalContentOf(nodeType: NodeType): Node | null {
  return nodeType.createAndFill();
}

/**
 * Whether a node type tolerates no content at all.
 *
 * `checkContent(Fragment.empty)` is the right question and the right method: it is
 * the same one `NodeType.check` — the frame in the stack trace of every one of
 * these failures — uses, and it answers for the distinction that matters here. A
 * `paragraph`/`heading` (`inline*`) accepts empty; a `tableCell`/`blockquote`
 * (`block+`) does not, and dropping one of those instead of reporting it would
 * make the cell invalid rather than fix it.
 *
 * `contentMatch.matchType(null)` looks like the same question and is not: it
 * answers `false` for every type tested here, including `paragraph`, so the first
 * version of this dropped nothing at all. `validContent` is worse still — it
 * REPAIRS rather than rejects, so it never says no.
 */
function acceptsEmpty(type: NodeType): boolean {
  try {
    // `checkContent` is the method `NodeType.check` calls — the frame at the
    // bottom of every one of these stack traces — but it is not in the public
    // `.d.ts`, so the cast is load-bearing rather than a shortcut. `validContent`
    // is the tempting neighbour and is wrong: it REPAIRS rather than rejects, so
    // it never says no.
    // A node created with no content holds the empty fragment.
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
 * Resolve a mark set to something the schema accepts, order-independently.
 *
 * **ProseMirror does not do this for us.** Its own text-node constructor calls
 * `Mark.setFrom`, which only SORTS by rank — it neither collapses repeats nor
 * applies `excludes` — and then lets `check()` throw, which is exactly the
 * failure being fixed here. And `Mark.addToSet` is not a substitute: it asks
 * only whether the ADDED mark excludes the ones already present, so
 * `[{code},{bold}]` survives intact (`bold` does not exclude `code`) while
 * `[{bold},{code}]` would collapse to `[code]` (`code` excludes everything). A
 * repair that depended on the parser's mark order would fix half the posts.
 *
 * So the rule is resolved here, and read from the schema rather than named:
 * `excludes: '_'` (or a specific type name) comes off the mark's own spec.
 *
 *   - a repeat of one type collapses to its FIRST occurrence, so the attrs the
 *     parser put first are the ones kept and the document is order-stable;
 *   - a mark is dropped when some OTHER mark's spec excludes it and its own spec
 *     does not exclude that other — an ASYMMETRIC pair, so exactly one survives;
 *   - when the exclusion is MUTUAL, neither is dropped, because there is no valid
 *     mark set and inventing one would lose formatting. The validator reports it.
 *
 * An unknown mark type returns the input untouched, so the validator names it
 * rather than this discarding it.
 */
function normaliseMarks(
  marks: NonNullable<JSONContent["marks"]>,
  schema: Schema,
  keep?: string,
): JSONContent["marks"] {
  // The mark's NodeType travels WITH its JSON, because `JSONContent['type']` on a
  // mark is a STRING and the exclusion rule is read off the type. Keeping the
  // two in one record is what stops `excludes()` from being handed a string and
  // answering "excludes nothing" for every mark — which is a repair that repairs
  // nothing and still reads as if it ran.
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

  // Resolve ASYMMETRIC exclusions, so exactly one of a pair survives: `code`
  // (`excludes: '_'`) beats `bold` (excludes nothing), and the reverse order
  // gives the same answer. A MUTUAL pair drops neither — there is no valid mark
  // set and inventing one would lose formatting, so the validator reports it.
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

  // A repair is a no-op on content that is already valid. This is not merely
  // tidiness: rebuilding a Mark fills in its type's DEFAULT attrs, so a
  // round-tripped `[link]` would grow `class: null, rel, target` the source
  // never had, and every already-clean post would be re-stored in a new shape.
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

/**
 * Same node TYPES, same order, same length — the mark-set comparison.
 *
 * The node comparison below is deliberately not this one, and the difference is
 * load-bearing in both directions; see each call site.
 */
function sameShape(present: { type: string }[], input: { type?: string }[]): boolean {
  return present.length === input.length && present.every((m, i) => m.type === input[i]!.type);
}

/** The constructor name of a thrown value, for a message that must not
 * guess. `Error` instances name themselves; anything thrown by a third-party
 * parser that is not an `Error` at all gets a stable stand-in rather than
 * `String(value)`, which for a plain object is `[object Object]` and for a
 * string is the message with no indication of what threw. */
export function describe(error: unknown): string {
  if (error instanceof Error) return error.name;
  return typeof error;
}

/**
 * The module's import failure for a tree the walker cannot read, in the same
 * dialect as the parse arm below: what failed, the kind of thing that failed, and
 * the offending value as `cause` so a log can see it.
 *
 * ONE constructor for both the root gate in `server/to-json.ts#markdownToPageContent` and the
 * per-node gate at the head of {@link normaliseForSchema}, because two spellings
 * of "the parser handed us a tree we cannot walk" is two answers to one question —
 * and a caller that matched on the root's message would silently miss the child's.
 * The `cause` is the NODE rather than an invented message: it is the actual
 * evidence, and it is bounded because both callers cap their input before
 * anything parses it.
 */
export function malformedImport(node: unknown): Error {
  return new Error(`Imported markdown produced a malformed node (${describe(node)}).`, {
    cause: node,
  });
}
