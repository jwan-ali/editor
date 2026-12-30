// One image from file to document, through any transport.

import { DEV } from "esm-env";
import type { Editor } from "@tiptap/core";
import { MAX_IMAGE_BYTES } from "./constants.js";
import { altFromFileName } from "./image-alt.js";
import { createInsertAnchor, type InsertAnchor } from "./insert-anchor.js";
import { isFetchableImageUrl } from "./link-url.js";
import { DEFAULT_MESSAGES, type EditorMessages } from "./messages.js";
import { liveEditor } from "./panel-focus.js";
import { callHostCallback } from "./state/defer.js";
import {
  createUploadAttempt,
  uploadFailedMessage,
  uploadRefusalFor,
  type UploadProgress,
  type UploadResult,
} from "./upload.js";

/**
 * What a host's uploader answered, whatever that was: the URL, the message to show, or `null`
 * for an abort.
 *
 * `Object.hasOwn`, because an inherited `error` must not hide the result's own good `url`. The
 * URL gate is the image one: a `#fragment` is a safe link, but as an image it requests the page
 * itself. See docs/details/editor-upload.md §The format and size gates.
 */
function readUploadResult(
  value: unknown,
  messages: Readonly<EditorMessages>,
): { url: string } | { error: string } | null {
  const own = (key: string): unknown =>
    value && typeof value === "object" && Object.hasOwn(value, key)
      ? (value as Record<string, unknown>)[key]
      : undefined;
  if (own("aborted") === true) return null;
  const [url, error] = [own("url"), own("error")];
  if (typeof error === "string" && error !== "") return { error };
  if (typeof url === "string" && isFetchableImageUrl(url)) return { url };
  return { error: error === "" ? messages.uploadFailed : messages.uploadBadResponse };
}

type UploadAndInsertOptions = {
  /** The transport, with the same arguments as the `uploadImage` prop. */
  upload: (
    file: File,
    signal?: AbortSignal,
    onProgress?: (p: UploadProgress) => void,
  ) => Promise<UploadResult>;
  /** Receives the message to show when nothing was inserted, except after an abort. */
  onError: (message: string) => void;
  signal?: AbortSignal;
  /** Passed on to `upload`. */
  onProgress?: (p: UploadProgress) => void;
  /** The largest file accepted. Default 5 MB. */
  maxBytes?: number;
  messages?: Readonly<EditorMessages>;
};

/**
 * Upload `file` and insert the image where the caret was. Resolves to whether it was inserted;
 * never rejects. An abort, or an editor that has gone, ends it without a message.
 */
export async function uploadAndInsertImageAt(
  editor: Editor,
  file: File,
  {
    upload,
    onError,
    signal,
    onProgress,
    maxBytes = MAX_IMAGE_BYTES,
    messages = DEFAULT_MESSAGES,
  }: UploadAndInsertOptions,
  /** Shared by a batch, so its images keep their order. The caller releases it. */
  shared?: InsertAnchor,
): Promise<boolean> {
  if (signal?.aborted) return false;
  const fail = (message: string): false => {
    callHostCallback("image upload error handler", () => onError(message));
    return false;
  };
  const refused = uploadRefusalFor(file, maxBytes, messages);
  if (refused) return fail(refused);

  const anchor = shared ?? createInsertAnchor(editor);
  try {
    const attempt = createUploadAttempt(signal);
    let result: unknown;
    try {
      // A host's uploader may ignore the signal, so the wait ends with the attempt.
      const stopped = new Promise<void>((resolve) =>
        attempt.signal.addEventListener("abort", () => resolve(), { once: true }),
      );
      const progress = onProgress && attempt.watch(onProgress);
      result = await Promise.race([upload(file, attempt.signal, progress), stopped]);
    } catch (error) {
      if (DEV) console.error(uploadFailedMessage("host-callback"), error);
      result = { error: messages.uploadFailed };
    } finally {
      attempt.end();
    }
    // The uploader may settle its own abort first, and that answer is a silent one.
    if (attempt.timedOut) result = { error: messages.uploadTimedOut };
    // Before the liveness check, so nothing can tear down between it and the insert.
    await anchor.ready;
    if (signal?.aborted || !liveEditor(editor)) return false;

    const accepted = readUploadResult(result, messages);
    if (!accepted) return false;
    if ("error" in accepted) return fail(accepted.error);
    try {
      return (
        anchor.insert({ src: accepted.url, alt: altFromFileName(file.name) }) ||
        fail(messages.imageInsertFailed)
      );
    } catch (error) {
      if (signal?.aborted || !liveEditor(editor)) return false;
      if (DEV) console.error("Editor: image insertion failed.", error);
      return fail(messages.imageInsertFailed);
    }
  } finally {
    if (!shared) anchor.release();
  }
}
