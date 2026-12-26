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
//
// See docs/details/editor-docx.md.
// ---------------------------------------------------------------------------

import type { MarkdownManager } from "@tiptap/markdown";
import type { Extensions } from "@tiptap/core";
import { createNodeFromContent, getSchema } from "@tiptap/core";
import type { Schema } from "@tiptap/pm/model";
import type { JSONContent } from "@tiptap/core";
import { hasSafeContentAttributes, isContentShape } from "../safe-content.js";
import { describe, malformedImport, normaliseForSchema, wrapLoose } from "../schema-repair.js";
import { MAX_IMPORT_CONTENT_BYTES, oversizeMessage } from "../constants.js";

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
  extensionsPromise ??= import("../extensions.js")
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
  managerPromise ??= Promise.all([import("@tiptap/markdown"), getImportExtensions()])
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

/** The address of a linked image, as the text link written under it. */
function linkCaption(href: string, mark: object): JSONContent {
  return { type: "paragraph", content: [{ type: "text", text: href, marks: [mark as never] }] };
}

/** Whether `node` is the address written under the image `previous`. */
export function isImageLinkCaption(node: JSONContent, previous?: JSONContent): boolean {
  const [text, ...rest] = node.content ?? [];
  return (
    previous?.type === "image" &&
    node.type === "paragraph" &&
    rest.length === 0 &&
    !!text?.marks?.some((mark) => mark.type === "link" && mark.attrs?.href === text.text)
  );
}

/** An image takes no link, so the address it was linked to goes under it. */
function captionLinkedImages(node: JSONContent): JSONContent {
  if (!node.content) return node;
  const content = node.content.flatMap((child) => {
    if (child.type !== "image" || !child.marks) return [captionLinkedImages(child)];
    const { marks, ...image } = child;
    const link = marks.find((mark) => mark.type === "link");
    return link ? [image, linkCaption(link.attrs!.href as string, link)] : [image];
  });
  return { ...node, content };
}

/**
 * Convert imported markdown to the stored JSON document. Empty documents
 * serialize to '' to match the editor's `getValue()` convention.
 */
export async function markdownToPageContent(markdown: string): Promise<string> {
  const bytes =
    typeof Buffer !== "undefined" ? Buffer.byteLength(markdown, "utf8") : markdown.length * 3;
  if (bytes > MAX_MARKDOWN_BYTES) {
    throw new Error(oversizeMessage("Import", bytes, MAX_MARKDOWN_BYTES));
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
    // **The message names the cause only when it knows it.** `marked`'s
    // recursion is one of several things that throws out of `manager.parse` —
    // a `@tiptap/markdown` parser fault, an extension's `parseMarkdown`
    // throwing, a plain `TypeError` — and both callers (the WordPress
    // importer's per-post log and the `.docx` route's 400) would otherwise
    // report a false root cause.
    //
    // `RangeError` is the signature of a stack overflow and is what the note
    // above measured, so it keeps its specific message; anything else keeps its
    // OWN, because relabelling it would be the guess this arm exists to stop.
    // `cause` is preserved either way, so the original is never lost.
    throw new Error(
      error instanceof RangeError
        ? "Imported markdown could not be parsed — it is nested too deeply."
        : `Imported markdown could not be parsed (${describe(error)}).`,
      { cause: error },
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
  const doc = captionLinkedImages(
    (parsed.content?.length
      ? {
          ...parsed,
          // A link outlives the code style it cannot share text with.
          content: wrapLoose(parsed.content, schema).flatMap((n) =>
            normaliseForSchema(n, schema, "link"),
          ),
        }
      : parsed) as JSONContent,
  );
  if (doc.content && doc.content.length > 0) {
    try {
      createNodeFromContent(doc, schema, { errorOnInvalidContent: true });
    } catch (error) {
      throw new Error("Imported markdown produced invalid editor content.", { cause: error });
    }
  }
  if (!hasSafeContentAttributes(doc)) {
    throw new Error("Imported markdown contained unsafe editor content.");
  }
  return doc.content && doc.content.length > 0 ? JSON.stringify(doc) : "";
}
