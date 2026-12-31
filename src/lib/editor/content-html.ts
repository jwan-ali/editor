// A stored string as HTML, without the editor. No Svelte, so it loads in Node; `@tiptap/html` and
// `happy-dom` load on the first call. See docs/details/editor-stored-documents.md.

import { createContentExtensions } from "./extensions.js";
import { checkStoredContent, parseStored } from "./load-check.js";

/**
 * A `getValue()` string as HTML, unsafe URLs and styles dropped; `''` and `null` give `''`.
 * Rejects with the `checkStoredContent` error. On a server, install `happy-dom`.
 */
export async function contentToHtml(json: string | null): Promise<string> {
  const refusal = await checkStoredContent(json);
  if (refusal) throw refusal;
  if (!json?.trim()) return "";
  const [{ generateHTML }, extensions] = await Promise.all([
    import("@tiptap/html"),
    createContentExtensions(),
  ]);
  return generateHTML(parseStored(json).doc, extensions);
}
