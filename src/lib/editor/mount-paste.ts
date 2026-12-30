// Paste and drop: which images upload and which text is left to the default.

import { DEV } from "esm-env";
import type { EditorView } from "@tiptap/pm/view";
import { callHostCallback } from "./state/defer";
import { repairPastedSlice } from "./paste-guard";
import { cleanPastedHtml, countRefusedImages, isOfficeHtml } from "./paste-cleanup";
import { DEFAULT_MESSAGES } from "./messages.js";
import { editorMode, type EditorInstanceDeps } from "./mount-deps.js";

/** Image files in a paste/drop payload. Every image in the payload is queued
 * for sequential insert (one lock for the whole batch, so files in the same
 * paste don't trip the single-flight guard against each other). A concurrent
 * upload from another surface still reports via UPLOAD_IN_FLIGHT_MESSAGE.
 * Empty `file.type` is accepted (same contract as the picker in upload.ts:
 * some OS/browser combos report no MIME for legitimate images — the server
 * sniffs; the client check is UX-only). */
function imageFiles(list: FileList | null | undefined): File[] {
  return [...(list ?? [])].filter((f) => !f.type || f.type.toLowerCase().startsWith("image/"));
}

/** Mixed clipboard (images + text/html): uploading the images must not eat
 * the text. Returns true when the payload also carries text, so callers can
 * queue the upload yet let the default paste/drop insert the text.
 *
 * **Two failures, two answers, and neither of them is "no text".**
 *
 *  - The PARSER failed (`DOMParser` present but `parseFromString` threw): the
 *    regex branch answers instead, which is exactly why that branch exists —
 *    so the answer does not depend on the parser being PRESENT. The old code
 *    wrapped the whole body in one `try`, so a parser that threw skipped the
 *    fallback entirely and the answer became "no text".
 *  - The PAYLOAD could not be READ (`getData` threw): the answer is "has
 *    text", so `takeImagePayload` returns false and ProseMirror's default
 *    paste runs. The opposite answer is the one that LOSES DATA: a
 *    mixed image+text paste answered "no text" looks images-only, the
 *    default paste is suppressed, and the text the user pasted is dropped
 *    with no record outside a DEV breadcrumb.
 */
function hasTextPayload(data: DataTransfer | null | undefined): boolean {
  if (!data) return false;
  try {
    const plain = data.getData?.("text/plain") ?? "";
    if (plain && plain.trim()) return true;
    const html = data.getData?.("text/html") ?? "";
    if (!html || !html.trim()) return false;
    if (typeof DOMParser !== "undefined") {
      try {
        const body = new DOMParser().parseFromString(html, "text/html").body;
        // ONE read on the root. `textContent` is TRANSITIVE — the aggregate of
        // the whole subtree — so a per-node descent could only ever re-derive
        // the answer the first read already had, and a depth cap defends the
        // wrong axis: the cheap way to make this payload expensive is BREADTH
        // (N shallow reps, N reads), not depth. `mount-editor.dom.test.ts` pins the
        // read count at 1.
        return Boolean(body.textContent?.trim());
      } catch (error) {
        // NAMED cause: the parser is present but unusable (an older webview,
        // a polyfill that throws). RECOVERABLE — the regex branch below
        // answers without the parser, which is the whole reason it exists.
        if (DEV) {
          console.warn("Editor: could not parse the pasted HTML; falling back.", error);
        }
      }
    }
    return /\S/.test(html.replace(/<img\b[^>]*>/gi, "").replace(/<[^>]+>/g, ""));
  } catch (error) {
    // NAMED cause: the clipboard refused to hand over its payload. The answer
    // is "has text" — the safe direction, because the consequence of the other
    // one is silent data loss.
    if (DEV) {
      console.warn("Editor: could not read the pasted payload.", error);
    }
    return true;
  }
}

/** Hand a paste/drop payload's images to the host, once, and answer tiptap's
 * "did I handle this" question.
 *
 * The clipboard contract for BOTH `handlePaste` and `handleDrop`, which are
 * otherwise ten-line twins differing only in which `DataTransfer` property they
 * read and whether a within-document move short-circuits. Two hand-copies of
 * the mixed-payload rule meant a fix to one side would be silent data loss in
 * one direction only.
 *
 * Returns true when this call consumed the event (images only), false when the
 * default paste/drop should run — no images, or a mixed payload. */
function takeImagePayload(
  data: DataTransfer | null | undefined,
  deps: EditorInstanceDeps,
  at?: number,
): boolean {
  const images = imageFiles(data?.files);
  if (!images[0]) return false;
  const text = hasTextPayload(data);
  // Office's bitmap is a picture of the text being pasted, not a second thing.
  if (text && isOffice(data)) return false;
  // The WHOLE batch, at once: one upload lock for the batch is the point.
  // `callHostCallback`, like every other host callback in this file: this is
  // third-party code by definition, and a host handler written `async` would
  // have its rejection escape as an unhandled rejection. `onchange` and
  // `oncontenterror` are both guarded; this one was the odd member out.
  const skipped = (data?.files.length ?? 0) - images.length;
  callHostCallback("image-files handler", () => deps.onImageFiles(images, at, skipped));
  return !text;
}

function isOffice(data: DataTransfer | null | undefined): boolean {
  try {
    return isOfficeHtml(data?.getData?.("text/html") ?? "");
  } catch {
    // Named cause: an unreadable clipboard, which `hasTextPayload` has already reported.
    return false;
  }
}

/** Say so when a paste is about to leave images behind. */
function reportRefusedImages(data: DataTransfer | null, deps: EditorInstanceDeps): void {
  if (!data) return;
  // Image files on the clipboard are the images and upload, Office's bitmap aside.
  if (imageFiles(data.files).length && !(isOffice(data) && hasTextPayload(data))) return;
  const count = countRefusedImages(cleanPastedHtml(data.getData?.("text/html") ?? ""));
  if (count) deps.showImageStatus((deps.messages ?? DEFAULT_MESSAGES).imagesDropped(count));
}

/** The paste and drop contract, as tiptap `editorProps`. */
export function createClipboardHandlers(deps: EditorInstanceDeps) {
  const viewing = () => editorMode(deps) !== "edit";
  return {
    transformPastedHTML: cleanPastedHtml,
    transformPasted: repairPastedSlice,
    handlePaste: (_view: unknown, event: ClipboardEvent) => {
      if (viewing()) return false;
      reportRefusedImages(event.clipboardData, deps);
      const taken = takeImagePayload(event.clipboardData, deps);
      if (!taken) deps.markdownOffer?.paste(event.clipboardData);
      return taken;
    },
    handleDrop: (view: unknown, event: DragEvent, _slice: unknown, moved: boolean) => {
      // `moved`: tiptap reports a drag WITHIN the document as a drop
      // too, and re-uploading the moved slice's files would be wrong.
      if (viewing() || moved) return false;
      const data = event.dataTransfer;
      // Consumed, or the browser opens the file and leaves the page.
      if (data?.files.length && !imageFiles(data.files).length && !hasTextPayload(data)) {
        deps.showImageStatus((deps.messages ?? DEFAULT_MESSAGES).notAnImage);
        return true;
      }
      const point = { left: event.clientX, top: event.clientY };
      const at = (view as Partial<EditorView> | undefined)?.posAtCoords?.(point)?.pos;
      return takeImagePayload(data, deps, at);
    },
  };
}
