// The built-in image upload: what it accepts, how it sends, and what counts as an answer.
// See docs/details/editor-upload.md.

import { DEV } from "esm-env";
import { isFetchableImageUrl } from "./link-url.js";
import { MAX_IMAGE_BYTES, UPLOAD_NOT_CONFIGURED_HINT } from "./constants.js";
import { SAFE_IMAGE_MIME_RE } from "./safe-content.js";
import { createTimeout } from "./state/defer.js";
import { DEFAULT_MESSAGES, type EditorMessages } from "./messages.js";

/**
 * Upload outcome: `{ url }` on success, `{ error }` with the message to show on failure.
 *
 * `{ aborted: true }` is the silent one: no image and no message. A URL beside an error
 * message means the uploader said something went wrong, so the image is not inserted.
 */
export type UploadResult =
  | { url: string; error?: undefined }
  | { error: string; url?: string }
  | { aborted: true };

/** Bytes sent. `total` is `0` when the browser does not say: draw an indeterminate bar. */
export type UploadProgress = { loaded: number; total: number };

export type UploadImageOptions = {
  /** Aborting it stops the request, which then resolves to `{ aborted: true }`. */
  signal?: AbortSignal;
  /** Supplying it reports real progress, over XHR instead of `fetch`. */
  onProgress?: (p: UploadProgress) => void;
  /** The largest file accepted. Default 5 MB. */
  maxBytes?: number;
};

/** The DEV log for a failure the user sees only as "upload failed": which path it came from. */
export function uploadFailedMessage(source: "fetch" | "xhr" | "host-callback"): string {
  return `Editor: image upload failed (${source}).`;
}

export function warnUploadNotConfigured(): void {
  if (DEV) console.warn(UPLOAD_NOT_CONFIGURED_HINT);
}

/** Whether there is a fraction to draw. */
export function progressIsMeasurable(p: UploadProgress | null): boolean {
  return p !== null && p.total > 0;
}

/** The percentage, or `null` when the total is unknown. */
export function progressPercent(p: UploadProgress): number | null {
  if (!progressIsMeasurable(p)) return null;
  return Math.max(0, Math.min(100, Math.round((p.loaded / p.total) * 100)));
}

/**
 * The message that refuses `file`, or `null` when it is acceptable. Asked before any transport
 * runs, the host's included: afterwards the request has already cost bandwidth and storage.
 *
 * A file without a type is accepted, because some systems give none; the server decides.
 * See docs/details/editor-upload.md §The format and size gates.
 */
export function uploadRefusalFor(
  file: File,
  maxBytes = MAX_IMAGE_BYTES,
  messages: Readonly<EditorMessages> = DEFAULT_MESSAGES,
): string | null {
  const mime = file.type.toLowerCase();
  if (mime === "image/svg+xml") return messages.svgNotSupported;
  if (mime && !mime.startsWith("image/")) return messages.notAnImage;
  if (mime && !SAFE_IMAGE_MIME_RE.test(mime)) return messages.unsupportedImage;
  if (file.size > maxBytes) return messages.imageTooLarge(file.size, maxBytes);
  return null;
}

export const UPLOAD_FETCH_TIMEOUT_MS = 30 * 1000;

/**
 * One attempt's signal: aborted by the caller, or after {@link UPLOAD_FETCH_TIMEOUT_MS} of
 * silence. Each advance reported through `watch` starts the wait over, so a slow upload
 * survives and a stalled one does not. Call `end` when the attempt has settled.
 */
export function createUploadAttempt(caller: AbortSignal | undefined) {
  const controller = new AbortController();
  const silence = createTimeout();
  let timedOut = false;
  let sent = 0;
  const arm = () =>
    silence.set(() => {
      timedOut = true;
      controller.abort();
    }, UPLOAD_FETCH_TIMEOUT_MS);
  const stop = () => {
    silence.destroy();
    controller.abort();
  };
  caller?.addEventListener("abort", stop, { once: true });
  arm();
  return {
    signal: controller.signal,
    get timedOut() {
      return timedOut;
    },
    watch:
      (onProgress: (p: UploadProgress) => void) =>
      (p: UploadProgress): void => {
        if (p.loaded > sent) {
          sent = p.loaded;
          arm();
        }
        onProgress(p);
      },
    end() {
      silence.destroy();
      caller?.removeEventListener("abort", stop);
    },
  };
}

type Reply = { status: number; body: unknown };

async function sendWithFetch(url: string, form: FormData, signal: AbortSignal): Promise<Reply> {
  const response = await fetch(url, { method: "POST", body: form, signal });
  // Read whatever the status, so that the connection can be reused.
  const body: unknown = await response.json().catch((error: unknown) => {
    if (signal.aborted) throw error;
    return null;
  });
  return { status: response.status, body };
}

/** `fetch` cannot report how much of the body has been sent; XHR can. */
function sendWithXhr(
  url: string,
  form: FormData,
  signal: AbortSignal,
  onProgress: (p: UploadProgress) => void,
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const aborted = () => reject(new DOMException("The upload was aborted.", "AbortError"));
    xhr.open("POST", url, true);
    xhr.responseType = "json";
    xhr.upload.onprogress = (e) =>
      onProgress({ loaded: e.loaded, total: e.lengthComputable ? e.total : 0 });
    // Status 0 is a network failure that some browsers deliver as a load.
    xhr.onload = () =>
      xhr.status === 0
        ? reject(new Error("XHR status 0"))
        : resolve({ status: xhr.status, body: xhr.response });
    xhr.onerror = () => reject(new Error("XHR network error"));
    xhr.onabort = aborted;
    signal.addEventListener(
      "abort",
      () => {
        xhr.abort();
        aborted();
      },
      { once: true },
    );
    xhr.send(form);
  });
}

/**
 * Upload an image to `uploadUrl` as the form field `image`, and return the URL the server
 * answered with. Never rejects.
 */
export function uploadImageFile(
  file: File,
  uploadUrl: string,
  options: UploadImageOptions = {},
): Promise<UploadResult> {
  return uploadImageFileWith(file, uploadUrl, options, DEFAULT_MESSAGES);
}

/** `uploadImageFile` in the wording of one editor's `labels`. */
export async function uploadImageFileWith(
  file: File,
  uploadUrl: string,
  { signal, onProgress, maxBytes = MAX_IMAGE_BYTES }: UploadImageOptions,
  messages: Readonly<EditorMessages>,
): Promise<UploadResult> {
  if (signal?.aborted) return { aborted: true };
  // An empty URL would post to the page itself.
  if (!uploadUrl) {
    warnUploadNotConfigured();
    return { error: messages.uploadNotConfigured };
  }
  const refused = uploadRefusalFor(file, maxBytes, messages);
  if (refused) return { error: refused };

  const attempt = createUploadAttempt(signal);
  try {
    const form = new FormData();
    form.set("image", file);
    const { status, body } = onProgress
      ? await sendWithXhr(uploadUrl, form, attempt.signal, attempt.watch(onProgress))
      : await sendWithFetch(uploadUrl, form, attempt.signal);
    // The status alone: the body is the server's own text, and this message is read aloud.
    if (status < 200 || status >= 300) return { error: messages.uploadHttpError(status) };
    const url = (body as { url?: unknown } | null)?.url;
    return typeof url === "string" && isFetchableImageUrl(url)
      ? { url }
      : { error: messages.uploadBadResponse };
  } catch (error) {
    // The caller's abort first: it may come after the time limit, and nobody is left to tell.
    if (signal?.aborted) return { aborted: true };
    if (attempt.timedOut || (error as Error | null)?.name === "AbortError")
      return { error: messages.uploadTimedOut };
    if (DEV) console.error(uploadFailedMessage(onProgress ? "xhr" : "fetch"), error);
    return { error: messages.uploadFailed };
  } finally {
    attempt.end();
  }
}
