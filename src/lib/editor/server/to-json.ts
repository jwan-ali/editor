// Markdown to the editor's stored JSON, on the server, for the imports. With the editor's own
// parser and extensions, so that the result fits its schema. Loaded with the first import. See
// docs/details/editor-docx.md.

import { createNodeFromContent, getSchema } from "@tiptap/core";
import type { JSONContent } from "@tiptap/core";
import { hasSafeContentAttributes, isContentShape } from "../safe-content.js";
import { describe, malformedImport, normaliseForSchema, wrapLoose } from "../schema-repair.js";
import { MAX_IMPORT_CONTENT_BYTES, oversizeMessage } from "../constants.js";
import { retryable } from "../retryable.js";

// One extension set for the parser and for the schema that validates its output.
const getExtensions = retryable(async () =>
  (await import("../extensions.js")).createContentExtensions(),
);
const getImportSchema = retryable(async () => getSchema(await getExtensions()));
const getManager = retryable(async () => {
  const [{ MarkdownManager }, extensions] = await Promise.all([
    import("@tiptap/markdown"),
    getExtensions(),
  ]);
  return new MarkdownManager({ extensions });
});

/** The largest Markdown accepted, in bytes, so that an import cannot use up the memory. */
// Shared with the .docx import, so that both name the same limit. Exported for its test.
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
 * Convert imported Markdown to the stored JSON. `''` for an empty document, as `getValue()` gives.
 */
export async function markdownToPageContent(markdown: string): Promise<string> {
  const bytes =
    typeof Buffer !== "undefined" ? Buffer.byteLength(markdown, "utf8") : markdown.length * 3;
  if (bytes > MAX_MARKDOWN_BYTES) {
    throw new Error(oversizeMessage("Import", bytes, MAX_MARKDOWN_BYTES));
  }
  const manager = await getManager();
  const schema = await getImportSchema();
  // `marked` is recursive: about 3 KB of nested quotes overflow the stack, far below the size cap.
  // Caught here, so that both imports can say why.
  let parsed: JSONContent;
  try {
    parsed = manager.parse(markdown) as JSONContent;
  } catch (error) {
    // Named only when it is known: a `RangeError` is the overflow. Any other error keeps its own
    // message, and the original is always the `cause`.
    throw new Error(
      error instanceof RangeError
        ? "Imported markdown could not be parsed — it is nested too deeply."
        : `Imported markdown could not be parsed (${describe(error)}).`,
      { cause: error },
    );
  }
  // Before anything reads the tree, its root included.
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
