// The portable upload path: the picker, the ONE MIME/size ceiling, the two
// transports and the insert. See docs/details/editor-upload.md.

import { DEV } from "esm-env";
import type { Editor } from "@tiptap/core";
import { isFetchableImageUrl } from "./link-url";
import {
  MAX_IMAGE_BYTES,
  IMAGE_INSERT_FAILED_MESSAGE,
  IMAGE_UPLOAD_BAD_RESPONSE_MESSAGE,
  IMAGE_UPLOAD_FAILED_MESSAGE,
  IMAGE_UPLOAD_TIMEOUT_MESSAGE,
  NON_IMAGE_MESSAGE,
  SVG_NOT_SUPPORTED_MESSAGE,
  UNSUPPORTED_IMAGE_MESSAGE,
  UPLOAD_NOT_CONFIGURED_MESSAGE,
  imageTooLargeMessage,
  imageUploadHttpMessage,
} from "./constants";
import { SAFE_IMAGE_MIME_RE } from "./safe-content";
import { liveEditor } from "./panel-focus";
import { focusedChainIfFocused, lastResortMount } from "./menu-dom";
import { callHostCallback, createTimeout } from "./state/defer";

/**
 * Upload outcome: `{ url }` on success, `{ error }` on failure.
 *
 * The empty `error` is the ABORT/TEARDOWN sentinel, not the non-image path: a
 * non-image file is rejected up front by the picker with a non-empty
 * `NON_IMAGE_MESSAGE`, and `''` comes only from the abort paths — a cancelled
 * transfer, a torn-down editor, or the `signal?.aborted` guards in both
 * transports.
 *
 * The distinction is load-bearing: a host that reads `''` as "silent reject"
 * writes a branch the module never takes. `state/upload.svelte.ts` tells a
 * REPORTED failure from an unreported one by recording whether its own
 * `onError` fired. See docs/details/editor-upload.md.
 *
 * **The two fields may BOTH be present**, and the type says so rather than
 * leaving the runtime to discover it: a host whose uploader always sets
 * `error` — a natural shape when it spreads a default `{ error: '' }` into its
 * result — hands back the abort sentinel ALONGSIDE a good URL. The URL wins,
 * because the sentinel means "silent", not "failed". A URL beside a REAL
 * error message is the other way round: the uploader said something went
 * wrong, so the image is not inserted.
 */
export type UploadResult = { url: string; error?: "" } | { error: string; url?: string };

/**
 * The log for an upload that failed for a reason the user is only told about
 * indirectly.
 *
 * ONE string for all three paths, and the `source` is what makes it a function: a
 * network failure inside the built-in uploader (`fetch`, or XHR when it was
 * given a progress channel) and a host `uploadImage` that THREW are different
 * bugs with different fixes, and the console has to tell them apart — including
 * which of the two transports the built-in one actually took. Mirrors `contextActionFailedMessage` in `editor-menus.ts` for the
 * same reason; this one's six call sites are all in this file, so it is
 * exported only for `upload.dom.test.ts`.
 */
export function uploadFailedMessage(source: "fetch" | "xhr" | "host-callback"): string {
  return `Editor: image upload failed (${source}).`;
}

// A returned `url` is inserted as an `<img src>`, i.e. a silent subresource
// fetch, so it must be an http(s) URL or a root-relative path — never
// protocol-relative, which would hand the reader's IP and Referer to a third
// party with no visible destination. The gate lives in `link-url.ts` next to
// `isSafeHref` because the two must answer "where does this URL point" the
// same way, and it is stricter than the *render* gate in `extensions.ts`.
// See docs/details/editor-urls-and-content.md §Three href gates, read as a family.
/**
 * A result the module has ACCEPTED, as the three shapes it can take.
 *
 * The guard below returns this rather than a boolean, because a boolean type
 * guard over a union has to promise that BOTH arms hold — and the one that
 * does not is the point. A host's uploader may hand back
 * `{ url: undefined, error: '…' }`, which is not `{ url: string }`, so a
 * `value is UploadResult` predicate lies about the very case it exists to
 * accept, and the caller has to cast its way back to the truth. The
 * discriminated form says which arm it is, and the caller reads the value.
 *
 * `silent` is the third arm, and it is the ABORT/TEARDOWN sentinel:
 * `UploadResult`'s own docstring says the empty `error` string means "silent",
 * not "failed". It has to be its own arm because a host that spreads a default
 * `{ error: '' }` into its result hands back BOTH a URL and the sentinel, and
 * the URL must not be discarded.
 */
type AcceptedUploadResult =
  | { outcome: "error"; error: string }
  | { outcome: "silent" }
  | { outcome: "url"; url: string };

/**
 * Judge a host's uploader result, or return `null` when it is neither shape.
 *
 * `null` rather than `false`, because the caller then narrows on the arm
 * instead of casting.
 *
 * See docs/details/editor-upload.md §The format and size gates.
 */
function acceptUploadResult(value: unknown): AcceptedUploadResult | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const result = value as Record<string, unknown>;
  // An ERROR result is a result, so it is checked FIRST and on its own value.
  // A host whose uploader returns the natural
  // `{ url: undefined, error: 'Image too large (6.0 MB — maximum 5 MB).' }`
  // must not be reported as a bad response: the `url` string check would
  // discard the size-specific message the user needs.
  //
  // `Object.hasOwn`, not `in`, and it applies to BOTH keys: `in` walks the
  // prototype chain, so a result built on an object with an inherited `url` —
  // or an inherited `error` — takes the wrong branch. Reading `error` bare
  // here was the second half of that rule left unwritten: an inherited error
  // string beat the result's own good `url`, so a successful upload was
  // reported as a hard failure and the image was never inserted.
  //
  // The EMPTY error is the ABORT/TEARDOWN sentinel — `UploadResult`'s own
  // docstring says so — and it is SILENT rather than failed. It has to be
  // checked as its own shape rather than as an error, for two reasons:
  //
  //   - A host whose uploader always sets `error` (a natural shape when it
  //     spreads a default `{ error: '' }` into its result) hands back the
  //     sentinel ALONGSIDE a good URL. Treating it as an error discarded the
  //     URL AND reported nothing: the upload succeeded, the editor inserted
  //     nothing, and the user saw no message at all.
  //   - A genuine abort must stay SILENT, so it cannot fall through to the
  //     "bad response" arm either.
  if (Object.hasOwn(result, "error") && typeof result.error === "string") {
    if (result.error !== "") return { outcome: "error", error: result.error };
    if (typeof result.url === "string" && isFetchableImageUrl(result.url)) {
      return { outcome: "url", url: result.url };
    }
    return { outcome: "silent" };
  }
  if (!Object.hasOwn(result, "url")) return null;
  // `isFetchableImageUrl`, NOT the looser `isHttpOrRootRelativeUrl`: that
  // predicate admits a same-page `#fragment`, and an image `src` of `#x`
  // resolves against the document URL exactly as `<img src="">` does — the
  // browser re-requests the page the reader is on and tries to decode it as
  // an image.
  return typeof result.url === "string" && isFetchableImageUrl(result.url)
    ? { outcome: "url", url: result.url }
    : null;
}

/** The one server-RESPONSE gate, shared by both transports.
 *
 * One predicate for both, so the two transports cannot disagree about what a
 * good response is. Returns the accepted URL, or `null` when the body is not a
 * usable image destination — so the caller owns the one message it settles
 * with. See docs/details/editor-upload.md.
 */
function acceptedUploadUrl(body: unknown): string | null {
  if (!body || typeof body !== "object") return null;
  const url = (body as { url?: unknown }).url;
  if (typeof url !== "string" || !isFetchableImageUrl(url)) return null;
  return url;
}

/** Max alt-text length for inserted images (file names can be 255 chars). */
export const MAX_ALT_LENGTH = 100;

/** Trim + truncate to `MAX_ALT_LENGTH` code points — the ONE rule for both write
 * paths (`ImageForm` and `sanitizeImageAlt`). `Array.from`, never `slice`: a split
 * surrogate pair leaves a lone surrogate in the document. */
export function clampImageAlt(value: string): string {
  const chars = Array.from(value.trim());
  if (chars.length <= MAX_ALT_LENGTH) return chars.join("");
  return chars.slice(0, MAX_ALT_LENGTH).join("").trimEnd();
}

/** A file name as alt text: no extension, clamped, 'Image' when nothing is left. */
export function sanitizeImageAlt(name: string): string {
  return clampImageAlt(name.replace(/\.[^.]*$/, "")) || "Image";
}

/** Grace period after a refocus (or after the picker opens) for browsers that
 * fire neither `change` nor `cancel` when the picker closes empty (Safari and
 * older WebKit): wait this long for a late `change` before treating the close
 * as a cancel. Exported (like placement.ts's timing constants) so hosts and
 * tests can pin the contract instead of re-deriving it. */
export const FALLBACK_CANCEL_MS = 2000;

/** Delay after a window refocus before the empty-input check decides the
 * picker was closed without a selection (gives a late `change` event a tick
 * to settle first). */
export const FOCUS_GRACE_MS = 300;

/** Absolute ceiling for the picker promise: the blur-defuse + focus-settle
 * path can pend forever in webviews that swallow the focus event (Tauri) —
 * settle `null` instead of leaking the input + listeners.
 *
 * Timing homes: picker timers live here (the picker's contract);
 * IMAGE_STATUS_MS lives in constants.ts with the other upload values. */
export const PICKER_CEILING_MS = 5 * 60 * 1000;
export const UPLOAD_FETCH_TIMEOUT_MS = 30 * 1000;

/**
 * Open a native file picker and resolve with the chosen image file, or null
 * on cancel. `container` is where the transient input is mounted — pass the
 * host's container when the page runs inside a shadow root or a webview
 * shell, or the picker input would land outside it (defaults to body).
 *
 * Settlement is ordered: the `change` / `cancel` events first, then the
 * focus-grace check for browsers that fire no `cancel` event, then the
 * fallback timer, and finally the absolute ceiling for a webview that swallows
 * focus.
 *
 * `signal` aborts a pending pick (the upload state's `destroy()` uses it so
 * unmounting with the native dialog open releases the input + listeners
 * instead of waiting out the ceiling timer). Aborting settles `null`.
 * See docs/details/editor-upload.md §The picker.
 */
export function pickImageFile(
  accept = "image/*",
  // Nullable, because the callers pass `lastResortMount`'s answer and that can
  // be null on the server and in the window where `document.body` does not
  // exist — so the mount seam's honest return type is representable here.
  container?: HTMLElement | DocumentFragment | null,
  signal?: AbortSignal,
): Promise<File | null> {
  if (typeof document === "undefined") return Promise.resolve(null);
  const target = lastResortMount(container);
  if (!target) return Promise.resolve(null);
  if (signal?.aborted) return Promise.resolve(null);
  // Above any host stacking context, for the `click()` activation path and
  // forced-colors rendering. A sentinel rather than a token: this node is
  // body-portalled for a few hundred milliseconds and owns no design value.
  // Named so the number has one home.
  const PICKER_Z_INDEX = 2_147_483_647;
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = accept;
    // Visually hidden (not display:none): iOS Safari/webviews may refuse a
    // programmatic click() on a non-rendered input, so off-screen + transparent
    // keeps it activatable (same pattern as the clipboard fallback textarea).
    // One assignment (not six property writes): the input is transient and
    // never restyled after this.
    // `pointer-events:none` is the load-bearing part: this box sits at (0,0)
    // and would otherwise swallow the first click on the page. The `z-index`
    // is separate insurance — it lifts the transient element above any host
    // stacking context for the `click()` activation path and for
    // forced-colors rendering, on a node that exists for a few hundred
    // milliseconds. See docs/details/editor-upload.md §The picker.
    input.style.cssText = `position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;pointer-events:none;z-index:${PICKER_Z_INDEX};`;
    input.setAttribute("aria-hidden", "true");
    input.tabIndex = -1;
    let settled = false;
    let pickerBlurred = false;
    // `createTimeout` handles rather than raw ids — see `state/defer.ts`.
    // Beyond removing the repeated clear-then-reassign, a handle has no
    // initializer to order, so the TDZ hazard the ids carried is gone:
    // `settle` and the handlers below close over these, and arming any of
    // them in place would have read `settle` before its `const` initializer.
    // Declared WITH the timers, because `settle` (which the ceiling timer can
    // reach) dereferences it: a declaration further down is a TDZ hazard for
    // any path that settles before that line.
    const pickListeners = new AbortController();
    const focusGraceTimer = createTimeout();
    const fallbackTimer = createTimeout();
    const ceilingTimer = createTimeout();
    const settle = (file: File | null) => {
      if (settled) return;
      settled = true;
      fallbackTimer.clear();
      ceilingTimer.clear();
      focusGraceTimer.clear();
      // Releases the `focus`/`blur` pair and the two input listeners in one
      // statement. The `abort` listener stays hand-removed because it hangs
      // off the CALLER's signal, not this one — a picker's job is to stop
      // listening to the caller's signal, and aborting a signal it did not
      // create is not this function's to do.
      pickListeners.abort();
      signal?.removeEventListener("abort", onAbort);
      input.remove();
      resolve(file);
    };
    const onAbort = () => settle(null);
    // `{once:true}` would discard the focus listener after the first focus
    // (some browsers fire one when the picker opens), so the actual cancel —
    // which may be a second focus — would be missed. Keep it until
    // settlement.
    const onWindowFocus = () => {
      if (!pickerBlurred) return;
      pickerBlurred = false;
      // Give the `change` handler a tick to settle first. Arm the fallback
      // HERE — a focus without a file means the dialog closed with no event,
      // which is exactly what its window is for — and settle on the grace
      // path too, so a post-blur stall has a backstop short of the 5-minute
      // ceiling.
      fallbackTimer.set(onFallbackTimer, FALLBACK_CANCEL_MS);
      focusGraceTimer.set(() => {
        if (!settled) settle(input.files?.[0] ?? null);
      }, FOCUS_GRACE_MS);
    };
    const onWindowBlur = () => {
      pickerBlurred = true;
      // Defuse while the native dialog is up (Chrome keeps timers running
      // behind it). The ceiling stays armed — it is the only backstop in
      // focus-swallowing webviews; normal browsers settle via the re-armed
      // fallback / focus-grace above.
      fallbackTimer.clear();
    };
    // Settles from whatever the input already holds. **Armed only AFTER a
    // close** (`onWindowFocus` below), which is the one moment its window
    // means "the dialog closed and no `change` arrived".
    //
    // Arming it here, at OPEN, was the defect: in a webview that swallows
    // `blur` while the native dialog is up, there is no close signal to
    // defuse it, so 2 s in it settled the still-empty input to `null`, and
    // because `settle` removes the input the user's eventual `change` had
    // nothing left to read — a pick that silently discarded the file. The
    // ceiling is the only path that settles null with no selection. The
    // event-order comments above stay true: `change`/`cancel` settle first,
    // the focus grace covers a close with no event, and the ceiling covers a
    // picker whose window never comes back.
    const onFallbackTimer = () => {
      if (!settled) settle(input.files?.[0] ?? null);
    };
    ceilingTimer.set(() => settle(null), PICKER_CEILING_MS);
    // One controller for this pick's four listeners, declared above: they are
    // all short-lived, and a picker that has already settled must not be
    // holding a window listener.
    window.addEventListener("blur", onWindowBlur, { signal: pickListeners.signal });
    input.addEventListener("change", () => settle(input.files?.[0] ?? null), {
      signal: pickListeners.signal,
    });
    input.addEventListener("cancel", () => settle(null), { signal: pickListeners.signal });
    window.addEventListener("focus", onWindowFocus, { signal: pickListeners.signal });
    signal?.addEventListener("abort", onAbort, { once: true });
    target.appendChild(input);
    try {
      input.click();
    } catch (error) {
      // A webview that refuses a programmatic click on a 1px input would
      // otherwise report nothing at all — the picker silently no-ops.
      if (DEV) console.warn("Editor: file picker click failed.", error);
      settle(null);
    }
  });
}

/**
 * How much of an upload has actually left the client, for a caller that asked
 * to be told.
 *
 * `total` is `0` when the browser will not say — a `FormData` body has no known
 * content length to most engines. Callers must render an INDETERMINATE bar in
 * that case rather than dividing by it.
 */
export type UploadProgress = { loaded: number; total: number };

/**
 * True when the pair describes a measurable fraction (0 < total).
 *
 * `null` is accepted and answers `false`: "there is no progress" and "the progress
 * has no measurable total" are the same answer for every caller — a status row draws
 * an indeterminate bar in both cases — and accepting it here is what lets
 * `state/upload.svelte.ts`'s `uploadProgressKnown` read this field directly instead
 * of writing `Boolean(progress) &&` in front of a `progress!`. The parameter is
 * WIDENED, never narrowed, so every existing caller keeps compiling.
 */
export function progressIsMeasurable(p: UploadProgress | null): boolean {
  return p !== null && p.total > 0;
}

/** The percentage, or `null` when the total is unknown. */
export function progressPercent(p: UploadProgress): number | null {
  if (!progressIsMeasurable(p)) return null;
  return Math.max(0, Math.min(100, Math.round((p.loaded / p.total) * 100)));
}

/**
 * The XHR transport: `fetch` cannot report UPLOAD progress — it can only tell
 * you the response is still pending — so a caller that wants a real bar needs a
 * transport that emits `upload.onprogress`.
 *
 * It is opt-in, and `fetch` stays the default: `fetch` is what every test in
 * `upload.dom.test.ts` stubs, a host that supplies its own `uploadImage` gets no
 * progress at all, and a caller that does not want a bar should not pay for an
 * XHR. What the two paths SHARE, deliberately, is every gate above the
 * transport — the abort check, the MIME allow-list, the size ceiling — so the
 * choice of transport cannot change which files are accepted.
 * See docs/details/editor-upload.md §Progress, and why XHR.
 */
function uploadImageFileViaXhr(
  file: File,
  uploadUrl: string,
  signal: AbortSignal | undefined,
  timedOut: () => boolean,
  outerSignalAborted: () => boolean,
  onProgress: (p: UploadProgress) => void,
): Promise<UploadResult> {
  return new Promise<UploadResult>((resolve) => {
    const xhr = new XMLHttpRequest();
    // The SAME URL contract as the fetch path. `open` before any handler so a
    // throw below cannot leave a request in flight with nothing listening.
    xhr.open("POST", uploadUrl, true);
    xhr.responseType = "json";
    // `upload.onprogress` is the only progress signal a browser offers for an
    // outgoing body. `lengthComputable` is the guard that matters: it is false
    // for a `FormData` body in most engines, and a `total` of 0 there is what
    // `progressIsMeasurable` exists to detect.
    xhr.upload.onprogress = (e) => {
      onProgress({ loaded: e.loaded, total: e.lengthComputable ? e.total : 0 });
    };
    const finish = (result: UploadResult) => resolve(result);
    const onAbort = () => {
      xhr.abort();
      // Silent, matching the fetch path's `if (signal?.aborted) return { error: '' }`:
      // a teardown is not something to report to a user who is leaving.
      finish(outerSignalAborted() ? { error: "" } : { error: IMAGE_UPLOAD_TIMEOUT_MESSAGE });
    };
    if (signal) {
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });
    }
    xhr.onload = () => {
      signal?.removeEventListener("abort", onAbort);
      if (xhr.status >= 200 && xhr.status < 300) {
        const url = acceptedUploadUrl(xhr.response);
        if (url === null) {
          finish({ error: IMAGE_UPLOAD_BAD_RESPONSE_MESSAGE });
          return;
        }
        finish({ url });
        return;
      }
      // `0` is the network-failure status XHR reports, and `onload` still
      // fires for it — which is the one place the two transports disagree
      // about shape, and the reason this branch tests the status rather than
      // branching on the event.
      if (xhr.status === 0) {
        // DEV-only, per `state/defer.ts`'s console policy: the status row is
        // the user-facing report, and an upload failure is not the
        // silent-forever class `onError` exists for.
        if (DEV) console.error(uploadFailedMessage("xhr"), new Error("XHR status 0"));
        finish({ error: timedOut() ? IMAGE_UPLOAD_TIMEOUT_MESSAGE : IMAGE_UPLOAD_FAILED_MESSAGE });
        return;
      }
      finish({ error: imageUploadHttpMessage(xhr.status) });
    };
    xhr.onerror = () => {
      signal?.removeEventListener("abort", onAbort);
      if (DEV) console.error(uploadFailedMessage("xhr"), new Error("XHR network error"));
      finish({ error: timedOut() ? IMAGE_UPLOAD_TIMEOUT_MESSAGE : IMAGE_UPLOAD_FAILED_MESSAGE });
    };
    xhr.onabort = () => {
      signal?.removeEventListener("abort", onAbort);
      finish(outerSignalAborted() ? { error: "" } : { error: IMAGE_UPLOAD_TIMEOUT_MESSAGE });
    };
    try {
      const fd = new FormData();
      fd.set("image", file);
      xhr.send(fd);
    } catch (err) {
      signal?.removeEventListener("abort", onAbort);
      if (DEV) console.error(uploadFailedMessage("xhr"), err);
      finish({ error: IMAGE_UPLOAD_FAILED_MESSAGE });
    }
  });
}

/**
 * The client-side upload ceiling: the refusal message for `file`, or `null` when
 * it is acceptable.
 *
 * **ONE gate, above the transport split, so it covers every transport** — the
 * built-in one and the host's own `uploadImage` callback, which
 * `uploadAndInsertImage` prefers whenever one is supplied. Validating the
 * RESULT url is not a substitute: the request has already been made by then,
 * and the request is the part that costs the host bandwidth, their storage and
 * their quota.
 *
 * The checks: an empty `file.type` is accepted (the server sniffs; the client
 * MIME check is UX-only), the allow-list is the shared `SAFE_IMAGE_MIME_RE`
 * rather than a local deny-list, and SVG keeps its own message.
 * See docs/details/editor-upload.md §The format and size gates.
 */
function uploadRefusalFor(file: File): string | null {
  const mime = file.type.toLowerCase();
  if (mime === "image/svg+xml") return SVG_NOT_SUPPORTED_MESSAGE;
  if (mime && !mime.startsWith("image/")) return NON_IMAGE_MESSAGE;
  if (mime && !SAFE_IMAGE_MIME_RE.test(mime)) return UNSUPPORTED_IMAGE_MESSAGE;
  if (file.size > MAX_IMAGE_BYTES) return imageTooLargeMessage(file.size);
  return null;
}

/** Upload an image file and return the inserted URL or an error message.
 * `url` must be supplied by the host (no portable default). Passing an
 * empty string is treated as "not configured" by the editor's wrapper — this
 * function validates instead so a ported consumer calling it directly fails
 * loudly rather than POSTing to the current page. `signal` aborts the fetch
 * (upload-state teardown uses it so unmounting mid-upload stops the network
 * instead of merely ignoring the result); an abort settles silent (`{error:''}`). */
export async function uploadImageFile(
  file: File,
  uploadUrl: string,
  signal?: AbortSignal,
  /** Supply this to get real upload progress, and the XHR transport with it.
   * Omit it and the `fetch` path below runs unchanged. */
  onProgress?: (p: UploadProgress) => void,
): Promise<UploadResult> {
  if (signal?.aborted) return { error: "" };
  if (!uploadUrl) return { error: UPLOAD_NOT_CONFIGURED_MESSAGE };
  const refused = uploadRefusalFor(file);
  if (refused) return { error: refused };
  const requestController = new AbortController();
  let timedOut = false;
  const abortRequest = () => requestController.abort();
  signal?.addEventListener("abort", abortRequest, { once: true });
  const uploadTimeout = createTimeout();
  uploadTimeout.set(() => {
    timedOut = true;
    requestController.abort();
  }, UPLOAD_FETCH_TIMEOUT_MS);
  // ONE release for both transports: a `finally` per arm is the same two
  // statements written twice in one function. The `removeEventListener` half is
  // the one that leaks — a caller-supplied signal that keeps a live listener
  // after the upload resolves holds `abortRequest`, which closes over
  // `requestController`, which closes over `timedOut`.
  const release = () => {
    uploadTimeout.clear();
    signal?.removeEventListener("abort", abortRequest);
  };
  try {
    if (onProgress) {
      // `requestController.signal`, NOT the caller's — and that distinction
      // is the whole timeout. The ceiling aborts the internal controller, so
      // the transport has to be listening to THAT one: abort the caller's
      // signal instead and `UPLOAD_FETCH_TIMEOUT_MS` fires against a
      // controller nothing is watching, so `timedOut` flips and no transfer
      // is ever cancelled — and `onProgress` is what SELECTS this arm.
      //
      // The two abort CAUSES stay distinguishable because the XHR's
      // `outerSignalAborted` still closes over the caller's signal: an outer
      // abort settles silent (`{error:''}`, the teardown owns the UI), while
      // the ceiling reports a timeout. That is what makes the timeout arm of
      // `onAbort`/`onabort` reachable at all: the only other caller of
      // `onAbort` is an outer abort, which never reports a timeout.
      return await uploadImageFileViaXhr(
        file,
        uploadUrl,
        requestController.signal,
        () => timedOut,
        () => Boolean(signal?.aborted),
        onProgress,
      );
    }
    const fd = new FormData();
    fd.set("image", file);
    const res = await fetch(uploadUrl, {
      method: "POST",
      body: fd,
      signal: requestController.signal,
    });
    if (!res.ok) {
      // Drain the body so the connection can be reused, but do NOT put it
      // in the message: it is unbounded server-controlled text and this
      // string is announced in a polite live region. The read is not
      // aborted, because cancelling it forfeits connection reuse — which is
      // the whole point of draining — and the upload timeout already bounds
      // it.
      await res.json().catch(() => null);
      return { error: imageUploadHttpMessage(res.status) };
    }
    const url = acceptedUploadUrl(await res.json().catch(() => null));
    if (url === null) return { error: IMAGE_UPLOAD_BAD_RESPONSE_MESSAGE };
    return { url };
  } catch (err) {
    const isAbortError = Boolean(
      err && typeof err === "object" && "name" in err && err.name === "AbortError",
    );
    // Abort wins over timeout, and the test is ordered accordingly: a
    // teardown that lands AFTER the 30s timeout has a real, already-in-
    // flight upload to explain, and reporting it as "timed out" puts a
    // message in a live region for work the user never sees.
    if (signal?.aborted) return { error: "" };
    if (timedOut || isAbortError) return { error: IMAGE_UPLOAD_TIMEOUT_MESSAGE };
    // DEV-only, like the XHR arm's three: the returned message IS the status row,
    // and an upload failure is not the silent-forever class `onError` exists for.
    if (DEV) console.error(uploadFailedMessage("fetch"), err);
    return { error: IMAGE_UPLOAD_FAILED_MESSAGE };
  } finally {
    release();
  }
}

/**
 * Upload `file` and insert the resulting image at the caret. Shared core of
 * the editor's toolbar/paste/drop path and the slash palette's Image item —
 * both wrap it with their own status/spinner glue. Upload failures are routed
 * to `onError`; an ABORTED or torn-down attempt returns `{ error: '' }` and
 * stays silent — a non-image file never reaches here, because the picker
 * rejects it with the non-empty `NON_IMAGE_MESSAGE` before an upload starts.
 *
 * The contract for `upload` is a resolved `UploadResult`, but a host-supplied
 * `uploadImage` that *throws* must not escape as an unhandled rejection — a
 * throw is folded into the same `onError` path. `signal` makes teardown
 * silent: an abort before or during the upload returns false with no `onError`
 * and no insert.
 *
 * A host callback is bounded by the same ceiling the built-in fetch is, and
 * `detach()` runs in a `finally` either way — without both, a callback that
 * never settles leaves `imageUploading` pinned true for the editor's lifetime.
 * See docs/details/editor-upload.md.
 */
export async function uploadAndInsertImage(
  editor: Editor,
  file: File,
  /**
   * The transport. It takes the progress channel as its THIRD argument, which
   * is the same slot `HostProps#uploadImage` uses — so a host that wired a
   * three-argument `uploadImage` to this module gets progress for free, and
   * one that did not is unaffected.
   */
  upload: (
    file: File,
    signal?: AbortSignal,
    onProgress?: (p: UploadProgress) => void,
  ) => Promise<UploadResult>,
  onError: (message: string) => void,
  signal?: AbortSignal,
  /** Forwarded to `upload` verbatim. `undefined` means the caller wants no bar,
   * and the built-in uploader then runs its `fetch` path unchanged. */
  onProgress?: (p: UploadProgress) => void,
): Promise<boolean> {
  if (signal?.aborted) return false;
  // The ceiling, applied to the HOST's transport too. This is the half
  // `uploadImageFile` could never cover: `upload` here is whatever the host
  // supplied, and `Editor.svelte` PREFERS a host `uploadImage` over the
  // built-in uploader whenever one is passed. The result URL is still
  // validated below; this bounds the REQUEST, which is the part that costs
  // the host bandwidth, storage and quota.
  // See docs/details/editor-upload.md §The format and size gates.
  const refused = uploadRefusalFor(file);
  if (refused) {
    // Through the SAME guarded call every other error path below uses:
    // `onError` is a HOST callback — third-party code by definition — and a
    // host handler that throws must not take down the editor.
    callHostCallback("image upload error handler", () => onError(refused));
    return false;
  }
  let insertAt: number | null = null;
  try {
    const from = editor.state.selection.from;
    if (typeof from === "number" && Number.isFinite(from)) insertAt = from;
  } catch (error) {
    // Named cause, and it is NOT the benign one it looks like. `editor.state`
    // throws once the instance is destroyed, and a destroyed editor can still
    // be reached here — the caller resolved it before the `signal` check.
    //
    // `insertAt = null` is the right RECOVERY (it routes to the
    // `position === null` branch below, which re-reads the selection at insert
    // time), but it is indistinguishable from "the caret was already past the
    // end", so the fact that a position could not be captured is worth a DEV
    // breadcrumb: an upload landing at a different place than the one the
    // user picked at is otherwise invisible.
    if (DEV) {
      console.warn("Editor: could not capture the caret position for the upload.", error);
    }
    insertAt = null;
  }
  const onTransaction = (payload: {
    transaction: { mapping: { map: (pos: number, assoc?: number) => number } };
  }) => {
    if (insertAt === null) return;
    // The initial value is `Number.isFinite`-checked; every remap must be
    // too. A `NaN` reaches `insertContentAt` as a position — the clamp is
    // `Math.max(0, Math.min(NaN, size))`, which is `NaN` — and the blanket
    // catch would report a misleading `IMAGE_INSERT_FAILED` for what is not
    // an error.
    const mapped = payload.transaction.mapping.map(insertAt, -1);
    if (Number.isFinite(mapped)) insertAt = mapped;
  };
  try {
    editor.on("transaction", onTransaction);
  } catch (error) {
    // Named benign cause: minimal editor doubles may not expose event APIs.
    // That is the ONLY case this guard exists for — a registration failure
    // on a real editor means `insertAt` is captured once and never remapped,
    // so an upload the user keeps typing through lands at a stale offset:
    // the wrong paragraph, or past the end, where `insertContentAt` throws
    // and gets reported as a misleading IMAGE_INSERT_FAILED. A degradation
    // that misplaces content earns a DEV breadcrumb, not a silent
    // degradation.
    if (DEV) {
      console.warn(
        "Editor: position remapping unavailable; inserting at the captured caret.",
        error,
      );
    }
  }
  const detach = () => {
    try {
      editor.off("transaction", onTransaction);
    } catch (error) {
      // The editor may already be torn down. A registration/deregistration
      // asymmetry is invisible otherwise, so it gets the same DEV breadcrumb
      // as the register half.
      if (DEV) {
        console.warn("Editor: could not release the transaction listener.", error);
      }
    }
  };
  // Untrusted until the guard below: the host's callback is third-party code
  // that may resolve with anything at all, whatever its TypeScript signature
  // says. `unknown` is the honest type for a value from that boundary, and it
  // is what lets the guard narrow instead of the caller casting.
  let result: unknown;
  try {
    // Bounded like the built-in fetch, so a host callback that ignores the
    // signal (custom `uploadImage` props are free to) cannot pin the
    // upload state forever.
    //
    // The ATTEMPT's own controller, because the caller's `signal` is an
    // `AbortSignal` and there is no `abort()` on one: the ceiling could not
    // cancel anything through it. The host's upload kept running, the user
    // was told "Image upload timed out.", and the file could still land in
    // the host's storage with nothing inserted. A derived controller makes
    // the ceiling a real CANCELLATION: the caller's abort still propagates
    // into it, and the ceiling's abort propagates out to the transport.
    const attempt = new AbortController();
    const onCallerAbort = () => attempt.abort();
    if (signal) {
      if (signal.aborted) attempt.abort();
      else signal.addEventListener("abort", onCallerAbort, { once: true });
    }
    // The flag, because the ORDER of the two resolutions is not something
    // to rely on: aborting the attempt can settle the upload's promise
    // before the ceiling's own resolution is observed, and the upload's
    // answer is the ABORT sentinel — which is SILENT. The timeout has to
    // be the answer the user is told about.
    let timedOut = false;
    const ceiling = createTimeout();
    const bounded = new Promise<unknown>((resolve) => {
      ceiling.set(() => {
        timedOut = true;
        attempt.abort();
        resolve({ error: IMAGE_UPLOAD_TIMEOUT_MESSAGE });
      }, UPLOAD_FETCH_TIMEOUT_MS);
    });
    try {
      result = await Promise.race([upload(file, attempt.signal, onProgress), bounded]);
      if (timedOut) result = { error: IMAGE_UPLOAD_TIMEOUT_MESSAGE };
    } finally {
      ceiling.clear();
      // The listener half of the release: a caller-supplied signal that
      // keeps a live listener after the upload resolves holds
      // `onCallerAbort`, which closes over the attempt's controller.
      signal?.removeEventListener("abort", onCallerAbort);
    }
  } catch (err) {
    // A host `uploadImage` that throws — the built-in uploader catches its own
    // network errors, so reaching here means the callback itself faulted.
    // Logged, not folded into a silent status row: this is a bug in the host's
    // callback, and the user-facing message below cannot distinguish it from
    // a plain failure.
    if (DEV) console.error(uploadFailedMessage("host-callback"), err);
    result = { error: IMAGE_UPLOAD_FAILED_MESSAGE };
  } finally {
    // Every exit path releases the transaction listener, including one
    // that never reaches the awaits below.
    detach();
  }
  if (signal?.aborted || !liveEditor(editor)) {
    return false;
  }
  const reportError = (message: string) =>
    callHostCallback("image upload error handler", () => onError(message));
  // The guard answers with the arm it accepted, so the caller reads the
  // value instead of casting it: an error result short-circuits, which is the
  // precedence a host's `{url, error}` deserves — it said something went
  // wrong, so the image is not inserted.
  const accepted = acceptUploadResult(result);
  if (!accepted) {
    reportError(IMAGE_UPLOAD_BAD_RESPONSE_MESSAGE);
    return false;
  }
  // The ABORT sentinel: no image, and NO message. A cancelled transfer or a
  // torn-down editor is not a failure to report — the module's own rule says
  // a swallowed cause has to be a named benign one, and this is it.
  if (accepted.outcome === "silent") {
    return false;
  }
  if (accepted.outcome === "error") {
    if (accepted.error) reportError(accepted.error);
    return false;
  }
  const url = accepted.url;
  try {
    const position =
      insertAt === null ? null : Math.max(0, Math.min(insertAt, editor.state.doc.content.size));
    const insertionChain = focusedChainIfFocused(editor);
    const inserted =
      position === null
        ? insertionChain.setImage({ src: url, alt: sanitizeImageAlt(file.name) }).run()
        : insertionChain
            .insertContentAt(
              { from: position, to: position },
              { type: "image", attrs: { src: url, alt: sanitizeImageAlt(file.name) } },
            )
            .run();
    if (inserted === false) {
      reportError(IMAGE_INSERT_FAILED_MESSAGE);
      return false;
    }
    return true;
  } catch (error) {
    if (!signal?.aborted && liveEditor(editor)) {
      if (DEV) console.error("Editor: image insertion failed.", error);
      reportError(IMAGE_INSERT_FAILED_MESSAGE);
    }
    return false;
  }
}
