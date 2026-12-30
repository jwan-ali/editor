// Paste and drop: which images upload and which text is left to the default.

import { DEV } from "esm-env";
import type { EditorView } from "@tiptap/pm/view";
import { fireAndForget } from "./state/defer";
import { repairPastedSlice } from "./paste-guard";
import { cleanPastedHtml, countRefusedImages, isOfficeHtml } from "./paste-cleanup";
import { editorMode, type EditorInstanceDeps } from "./mount-deps.js";

/**
 * The images in a paste or a drop. A file without a type counts too: some systems give none, and
 * the server decides.
 */
function imageFiles(list: FileList | null | undefined): File[] {
  return [...(list ?? [])].filter((f) => !f.type || f.type.toLowerCase().startsWith("image/"));
}

/**
 * Does it carry text as well? The images are then uploaded and the text still goes in.
 *
 * A parser that throws falls back to the pattern. A payload that cannot be READ counts as having
 * text, because the other answer would lose it.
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
        // One read: `textContent` covers the whole tree. `mount-editor.dom.test.ts` pins the count.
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

/**
 * Upload the images of a paste or a drop. `true` when that was all of it, `false` when the editor
 * should go on with its own paste or drop.
 */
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
  const skipped = (data?.files.length ?? 0) - images.length;
  fireAndForget(deps.uploads.uploadAndInsert(images, { at, skipped }));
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
  if (count) deps.uploads.showImageStatus(deps.messages.imagesDropped(count));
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
      if (!taken) deps.markdownOffer.paste(event.clipboardData);
      return taken;
    },
    handleDrop: (view: unknown, event: DragEvent, _slice: unknown, moved: boolean) => {
      // `moved`: tiptap reports a drag WITHIN the document as a drop
      // too, and re-uploading the moved slice's files would be wrong.
      if (viewing() || moved) return false;
      const data = event.dataTransfer;
      // Consumed, or the browser opens the file and leaves the page.
      if (data?.files.length && !imageFiles(data.files).length && !hasTextPayload(data)) {
        deps.uploads.showImageStatus(deps.messages.notAnImage);
        return true;
      }
      const point = { left: event.clientX, top: event.clientY };
      const at = (view as Partial<EditorView> | undefined)?.posAtCoords?.(point)?.pos;
      return takeImagePayload(data, deps, at);
    },
  };
}
