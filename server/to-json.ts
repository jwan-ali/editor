// ---------------------------------------------------------------------------
// Markdown → ProseMirror JSON, server-side (Word and WordPress imports).
//
// The import pipeline converts source HTML to markdown (turndown), then must
// produce the JSON document the KB stores (see docs/frontend-conventions.md).
// The editor's own markdown parser (`@tiptap/markdown`'s MarkdownManager) runs
// headless — no DOM, no editor instance — so the conversion here uses the
// SAME extensions as the editor (via ../extensions.ts) to guarantee the
// produced node types and attrs match the editor's schema. Everything is
// dynamically imported so the ~200 KB of tiptap packages only load when an
// import actually runs, not at startup.
// ---------------------------------------------------------------------------

import type { MarkdownManager } from '@tiptap/markdown';
import type { Extensions } from '@tiptap/core';
import { createNodeFromContent, getSchema } from '@tiptap/core';
import { Fragment, Node, type MarkType, type NodeType, type Schema } from '@tiptap/pm/model';
import type { JSONContent } from '@tiptap/core';
import { MAX_CONTENT_WALK_DEPTH, hasSafeContentAttributes, isContentShape } from '../safe-content';
import { MAX_IMPORT_CONTENT_BYTES, oversizeMessage } from '../constants';

let managerPromise: Promise<MarkdownManager> | null = null;
let schemaPromise: Promise<Schema> | null = null;
// The extension SET, memoized once and shared. Building the manager and the
// validation schema from two separate `createImportExtensions()` calls makes
// `errorOnInvalidContent` validate against a DIFFERENT schema instance than the
// one that produced the document — invisible drift until `createServerExtensions`
// stops being deterministic. The dynamic import is cached by the bundler; the set
// construction is not, and now happens once.
let extensionsPromise: Promise<Extensions> | null = null;

function getImportExtensions(): Promise<Extensions> {
	extensionsPromise ??= import('../extensions')
		.then((m) => m.createImportExtensions())
		.catch((err) => {
			// Transient failure (chunk load, cold start) must not poison every
			// later import until restart — same reset pattern as
			// code-block-highlight's extrasPromise.
			extensionsPromise = null;
			throw err;
		});
	return extensionsPromise;
}

async function getImportSchema(): Promise<Schema> {
	schemaPromise ??= getImportExtensions()
		.then(getSchema)
		.catch((err) => {
			schemaPromise = null;
			throw err;
		});
	return schemaPromise;
}

async function getManager(): Promise<MarkdownManager> {
	managerPromise ??= Promise.all([import('@tiptap/markdown'), getImportExtensions()])
		.then(([{ MarkdownManager }, extensions]) => new MarkdownManager({ extensions }))
		.catch((err) => {
			managerPromise = null;
			throw err;
		});
	return managerPromise;
}

/**
 * Cap for markdown imports (bytes): the .docx import rejects inputs over
 * 50 MB, and the markdown path needs the same backstop so a pathological
 * input cannot OOM the parse. 10 MB of markdown is orders of magnitude
 * beyond a real document. Deep-import from
 * `$lib/editor/server/to-json` — `server/` has no barrel by intent (server
 * code must never leak into the client barrel).
 */
// Exported so `to-json.test.ts` can build a payload one byte over the cap
// without re-deriving it. `server/` has no barrel by design, so there is no
// rewiring seam behind the keyword — see the budget-block note in
// `server/word/convert.ts`. The alias itself is the point: it is what makes the
// markdown route and the .docx route quote the same number.
export const MAX_MARKDOWN_BYTES = MAX_IMPORT_CONTENT_BYTES;

/**
 * Normalise the markdown parser's JSON to the editor's schema, structurally.
 *
 * **The parser emits structurally invalid documents for ordinary markdown, and
 * the validator below is right to reject them.** `@tiptap/markdown` builds JSON
 * directly and so never runs ProseMirror's two structural rules — a node type's
 * content expression, and a mark's `excludes` — on its own output. Two ordinary
 * shapes break it, and both were skipping real KB posts in the WordPress import:
 *
 *   - a BLOCK node inside a text-flow block. Markdown puts an image in a heading
 *     (`# Titel ![a](x)`) and turndown emits `text\n![a](x)` with no blank line,
 *     so the parser nests an `image` inside a `paragraph` or `heading` — and
 *     `image` is a block here, which `inline*` does not admit. Also reachable via
 *     a table cell holding only an image, and via a blockquote.
 *   - an INCOMPATIBLE or REPEATED mark on one text node. `**bold \`code\`**` gives
 *     `[{bold},{code}]` and `code` has `excludes: '_'`; `****x****` gives
 *     `[{bold},{bold}]`. Both are invalid mark sets.
 *
 * So the fix is to normalise, not to stop validating: hoisting a block out of a
 * text flow and collapsing a mark set lose no information (the image is kept
 * verbatim, just at the right level; `bold,bold` is `bold`), and the two rules are
 * read FROM THE SCHEMA rather than hard-coded — `contentMatch.matchType` for the
 * first, `Mark.addToSet` for the second, which is ProseMirror's own implementation
 * of `excludes`. A fifth mark type or a different image grouping needs no change
 * here.
 *
 * Anything the repair cannot make valid still throws below, so this is not a
 * blanket accept: it fixes the two shapes and leaves every other rejection in
 * place.
 *
 * **The shape gate is the first line, and it runs before this function touches
 * the node.** `node.content` is dereferenced in the `for…of` below, so a
 * third-party parser emitting `{"type":"paragraph","content":42}` threw a raw
 * `TypeError: n.content is not iterable` — from inside the repair, ahead of the
 * `hasSafeContentAttributes` call that opens with `if (!isContentShape(node))`,
 * and outside the `try` in `markdownToPageContent` that exists to convert
 * third-party parse faults into this module's own dialect. `isContentShape` is
 * imported from `safe-content.ts` rather than re-spelled here for the reason its
 * own docstring gives: the audit's guard and this one must be the same answer.
 */
function normaliseForSchema(node: unknown, schema: Schema, depth = 0): JSONContent[] {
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
		throw new Error('Imported markdown is nested too deeply.');
	}
	const nodeType = nodeTypeOf(node, schema);
	if (node.marks?.length) node.marks = normaliseMarks(node.marks, schema);
	// An unknown node type is left alone for the validator to name, rather than
	// guessed at here.
	if (!nodeType || !node.content) return [node];

	const kept: JSONContent[] = [];
	const hoisted: JSONContent[] = [];
	// Built ONCE, not per child: `nodeType` is fixed for the whole loop, so the
	// minimal valid content is too. See `minimalContentOf`.
	const minimal = minimalContentOf(nodeType);
	for (const raw of node.content) {
		// A child can itself split, so each PIECE is placed independently: what a
		// grandchild hoisted out of the child has to be tested against THIS node,
		// not against the child it left.
		for (const piece of normaliseForSchema(raw, schema, depth + 1)) {
			if (accepts(minimal, nodeTypeOf(piece, schema))) kept.push(piece);
			else hoisted.push(piece);
		}
	}

	// The hoist emptied this node. What happens next is a question only the schema
	// can answer, and it has TWO answers:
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
	// Both sides keep this from being a way to delete authored content: `kept`
	// reaches zero only if `node.content` was non-empty when the loop started, and
	// whatever the hoist removed is returned as siblings rather than discarded.
	if (kept.length === 0 && node.content.length > 0) {
		if (acceptsEmpty(nodeType)) return hoisted;
		node.content = fillFor(nodeType, node.attrs);
		return [node, ...hoisted];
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
	schema: Schema
): JSONContent[] | null {
	try {
		// `Node.fromJSON` rather than `type.create(attrs)`, and the difference is
		// the whole bug this helper had: `create` with no content builds an EMPTY
		// child, so probing a `bulletList` whose child is a `listItem` handed
		// `createAndFill` a fragment that is already invalid one level down — and
		// `createAndFill` only fills the level it is asked about, so it returned
		// `{ type: 'listItem' }` with no content and the item failed as
		// `Invalid content for node listItem: <>` all the same. The child carries
		// its OWN already-repaired content here, so building it from that is both
		// correct and one line.
		const nodes = kept.map((child) => Node.fromJSON(schema, child));
		const filled = parent.createAndFill(node.attrs ?? null, Fragment.from(nodes), undefined);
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
		return null;
	}
}

/** A minimal valid content for a type that REQUIRES content and has none. */
function fillFor(parent: NodeType, attrs: Record<string, unknown> | undefined) {
	const filled = parent.createAndFill(attrs ?? null);
	// The ORIGINAL attrs, not the filled node's: a task-list item carries `checked`,
	// and `createAndFill()` with no attrs would answer `false` for a checked item
	// that only ever had a checkbox in it. Only the content is taken.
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
	return typeof node.type === 'string' ? schema.nodes[node.type] : undefined;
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
 * The minimal valid content for a node type, built ONCE per node rather than once
 * per CHILD.
 *
 * `accepts` took a `NodeType` and called `createAndFill()` itself, which is
 * loop-invariant: `normaliseForSchema` resolves `nodeType` once and then asks the
 * same question about every piece of every child. `createAndFill()` allocates a
 * `Node` plus a `Fragment` — and for a `listItem`, a whole `paragraph` — so the
 * original spelling spent hundreds of thousands of throwaway node constructions on
 * a 10 MB `MAX_MARKDOWN_BYTES` import, on an AUTHENTICATED route.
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
		(type as unknown as { checkContent(content: Fragment): void }).checkContent(Fragment.empty);
		return true;
	} catch {
		return false;
	}
}

/**
 * Resolve a mark set to something the schema accepts, order-independently.
 *
 * **ProseMirror does not do this for us, and that is the whole finding.** Its own
 * text-node constructor calls `Mark.setFrom`, which only SORTS by rank — it
 * neither collapses repeats nor applies `excludes`. It then lets `check()` throw,
 * which is exactly the failure being fixed here. And `Mark.addToSet` is not a
 * substitute: it asks only whether the ADDED mark excludes the ones already
 * present, so `[{code},{bold}]` survives intact (`bold` does not exclude `code`)
 * while `[{bold},{code}]` would collapse to `[code]` (`code` excludes everything).
 * A repair that depended on the parser's mark order would fix half the posts.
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
	marks: NonNullable<JSONContent['marks']>,
	schema: Schema
): JSONContent['marks'] {
	// The mark's NodeType travels WITH its JSON, because `JSONContent['type']` on a
	// mark is a STRING and the exclusion rule is read off the type. Keeping the
	// two in one record is what stops `excludes()` from being handed a string and
	// answering "excludes nothing" for every mark — which is a repair that repairs
	// nothing and still reads as if it ran.
	type MarkJson = { type: string; attrs?: Record<string, unknown> };
	const entries: { json: MarkJson; type: MarkType }[] = [];
	for (const m of marks as MarkJson[]) {
		if (typeof m.type !== 'string') return marks;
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
	const kept = entries.filter((entry, i) =>
		entries.every((other, j) => {
			if (i === j) return true;
			return !(excludes(other.type, entry.type) && !excludes(entry.type, other.type));
		})
	);

	// A repair is a no-op on content that is already valid. This is not merely
	// tidiness: rebuilding a Mark fills in its type's DEFAULT attrs, so a
	// round-tripped `[link]` would grow `class: null, rel, target` the source
	// never had, and every already-clean post would be re-stored in a new shape.
	if (
		sameShape(
			kept.map((e) => e.json),
			marks
		)
	)
		return marks;
	return kept.map((e) => e.json);
}

/** ProseMirror's own `excludes` rule, read off the mark type's spec. */
function excludes(a: MarkType, b: MarkType): boolean {
	const value = (a.spec as { excludes?: string | MarkType | boolean }).excludes;
	if (value === undefined || value === '' || value === false) return false;
	// `_` (and the legacy `true`) is the "excludes every other mark" sentinel;
	// anything else is either a type name or, in newer ProseMirror, the type.
	if (value === '_' || value === true) return true;
	return typeof value === 'string' ? value === b.name : value === b;
}

/**
 * Same node TYPES, same order, same length — the mark-set comparison.
 *
 * The node comparison below is deliberately not this one, and the difference is
 * load-bearing in both directions; see each call site.
 */
function sameShape(present: { type: string }[], input: { type?: string }[]): boolean {
	return present.length === input.length && present.every((m, i) => m.type === input[i].type);
}

/**
 * Convert imported markdown to the stored JSON document. Empty documents
 * serialize to '' to match the editor's `getJSON()` convention.
 */
/** The constructor name of a thrown value, for a message that must not
 * guess. `Error` instances name themselves; anything thrown by a third-party
 * parser that is not an `Error` at all gets a stable stand-in rather than
 * `String(value)`, which for a plain object is `[object Object]` and for a
 * string is the message with no indication of what threw. */
function describe(error: unknown): string {
	if (error instanceof Error) return error.name;
	return typeof error;
}

/**
 * The module's import failure for a tree the walker cannot read, in the same
 * dialect as the parse arm below: what failed, the kind of thing that failed, and
 * the offending value as `cause` so a log can see it.
 *
 * ONE constructor for both the root gate in {@link markdownToPageContent} and the
 * per-node gate at the head of {@link normaliseForSchema}, because two spellings
 * of "the parser handed us a tree we cannot walk" is two answers to one question —
 * and a caller that matched on the root's message would silently miss the child's.
 * The `cause` is the NODE rather than a message we invented: it is the actual
 * evidence, and it is bounded because the input was already capped at
 * {@link MAX_MARKDOWN_BYTES} before anything parsed it.
 */
function malformedImport(node: unknown): Error {
	return new Error(`Imported markdown produced a malformed node (${describe(node)}).`, {
		cause: node
	});
}

export async function markdownToPageContent(markdown: string): Promise<string> {
	const bytes =
		typeof Buffer !== 'undefined' ? Buffer.byteLength(markdown, 'utf8') : markdown.length * 3;
	if (bytes > MAX_MARKDOWN_BYTES) {
		throw new Error(oversizeMessage('Import', bytes, MAX_MARKDOWN_BYTES));
	}
	const manager = await getManager();
	const schema = await getImportSchema();
	// Normalise BEFORE validating, and always — not only on a failure — so the
	// STORED shape is the repaired one and a re-import of the same input produces
	// the same document.
	// `marked`'s own nesting limit, and the reason this try exists. It is a
	// RECURSIVE-descent lexer: `'>'.repeat(3114)` is 3,119 bytes — about 3,300x under
	// `MAX_MARKDOWN_BYTES` — and overflows the stack inside `marked.lexer` with a raw
	// `RangeError`. Measured against the pinned `marked@17.0.6`, which is what
	// `@tiptap/markdown` resolves to. Two reasons the catch is here and not only
	// around `normaliseForSchema`:
	//
	//  - `marked` trips FIRST (fails around depth 3,114 where the walker below
	//    survives to 3,281), so a cap on the walker alone would never be reached by
	//    this input.
	//  - a `RangeError` is not one of this module's own import failures, so it
	//    escapes as an unclassified throw: the WordPress importer catches per-post and
	//    logs, the .docx route returns a 400, and neither can say why.
	//
	// It is a `catch` on a THIRD-PARTY parse rather than a swallowed error: the
	// cause is named (`RangeError` from a stack overflow), the message is this
	// module's own import-failure dialect, and the `cause` is preserved for the log.
	let parsed: JSONContent;
	try {
		parsed = manager.parse(markdown) as JSONContent;
	} catch (error) {
		// **The message names the cause only when it knows it.** This used to
		// assert "it is nested too deeply" for EVERY failure out of `manager.parse`,
		// which is the wrong-but-plausible default: `marked`'s recursion is one of
		// several things that throws here — a `@tiptap/markdown` parser fault, an
		// extension's `parseMarkdown` throwing, a plain `TypeError` — and both
		// callers (the WordPress importer's per-post log and the `.docx` route's
		// 400) then reported a false root cause.
		//
		// `RangeError` is the signature of a stack overflow and is what the note
		// above measured, so it keeps its specific message; anything else keeps its
		// OWN, because relabelling it would be the guess this arm exists to stop.
		// `cause` is preserved either way, so the original is never lost.
		throw new Error(
			error instanceof RangeError
				? 'Imported markdown could not be parsed — it is nested too deeply.'
				: `Imported markdown could not be parsed (${describe(error)}).`,
			{ cause: error }
		);
	}
	// The shape gate on the PARSED tree, BEFORE the repair and before the audit.
	// `hasSafeContentAttributes` eight lines below opens with the same
	// `isContentShape` guard, but by then `normaliseForSchema` has already run
	// `for (const raw of node.content)` — and this line, `parsed.content?.length`,
	// is itself a dereference, which is why the ROOT is gated too rather than
	// relying on the children's. Same dialect as the parse arm above, for the same
	// reason it has one: a third-party fault must leave as an import failure both
	// callers can report, not as `TypeError: n.content is not iterable` from
	// somewhere they have no message for.
	if (!isContentShape(parsed)) throw malformedImport(parsed);
	const doc = (
		parsed.content?.length
			? { ...parsed, content: parsed.content.flatMap((n) => normaliseForSchema(n, schema)) }
			: parsed
	) as JSONContent;
	if (doc.content && doc.content.length > 0) {
		try {
			createNodeFromContent(doc, schema, { errorOnInvalidContent: true });
		} catch (error) {
			throw new Error('Imported markdown produced invalid editor content.', { cause: error });
		}
	}
	if (!hasSafeContentAttributes(doc)) {
		throw new Error('Imported markdown contained unsafe editor content.');
	}
	return doc.content && doc.content.length > 0 ? JSON.stringify(doc) : '';
}
