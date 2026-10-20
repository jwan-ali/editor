// Shared image upload for the editor — the single code path for toolbar,
// paste, drop and the slash palette.

import type { Editor } from '@tiptap/core';
import { isFetchableImageUrl } from './link-url';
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
	imageUploadHttpMessage
} from './constants';
import { SAFE_IMAGE_MIME_RE } from './safe-content';
import { liveEditor } from './panel-focus';
import { focusedChainIfFocused, lastResortMount } from './menu-dom';
import { callHostCallback, createTimeout } from './state/defer';

/**
 * Upload outcome: `{ url }` on success, `{ error }` on failure.
 *
 * The empty `error` is the ABORT/TEARDOWN sentinel, not the non-image path. The
 * docstring said otherwise ("an empty `error` string means 'silent reject'
 * (non-image file)"), and the code does the opposite: a non-image file is
 * REJECTED UP FRONT by `pickImageFile`/the picker with the non-empty
 * `NON_IMAGE_MESSAGE`, and `''` is produced only by the four abort paths — a
 * caller-cancelled transfer, a torn-down editor, or the `signal?.aborted` guards
 * in both transports.
 *
 * The distinction is load-bearing rather than cosmetic, because a host reading
 * this type takes "silent reject (non-image file)" at face value and writes a
 * branch the module never takes. `state/upload.svelte.ts` did exactly that: it
 * could not tell a reported failure from an unreported one through the boolean
 * `uploadAndInsertImage` returns, so it armed a retry set with no status row
 * behind it — a state the view cannot render. It now records whether its own
 * `onError` fired instead. See `state/upload.svelte.ts#uploadAndInsert`.
 */
export type UploadResult = { url: string } | { error: string };

/**
 * The log for an upload that failed for a reason the user is only told about
 * indirectly.
 *
 * ONE string for both paths that can produce it, and the `source` is what makes
 * it worth being a function: a network failure inside the built-in uploader and
 * a host `uploadImage` that THREW are different bugs with different fixes, but
 * both were logged as the same literal in two places in this file, so the
 * console could not tell them apart. Mirrors `contextActionFailedMessage` in
 * `editor-menus.ts`, for the same reason — and where that one IS cross-file, this
 * one's six call sites are all in this file, so it is exported only for
 * `upload.test.ts`, which asserts both dialects are distinguishable.
 */
export function uploadFailedMessage(source: 'fetch' | 'host-callback'): string {
	return `Editor: image upload failed (${source}).`;
}

// A returned `url` is inserted as an `<img src>`, i.e. a silent subresource
// fetch, so it must be an http(s) URL or a root-relative path — never
// protocol-relative, which would hand the reader's IP and Referer to a third
// party with no visible destination. The gate lives in `link-url.ts` next to
// `isSafeHref` because the two must answer "where does this URL point" the
// same way; only the protocol-relative allowance differs, and the reason is
// documented there (navigation vs. beacon). It is stricter than the *render*
// gate in `extensions.ts`, which also allows inert `data:` URLs.
function isUploadResult(value: unknown): value is UploadResult {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
	const result = value as Record<string, unknown>;
	// An ERROR result is a result, so it is checked FIRST and on its own value.
	//
	// Short-circuiting on `'url' in result` throws a sibling
	// `error` away: a host whose uploader returns the natural
	// `{ url: undefined, error: 'Image too large (6.0 MB — maximum 5 MB).' }`
	// failed the `url` string check and was reported as
	// `IMAGE_UPLOAD_BAD_RESPONSE_MESSAGE` — the size-specific message the user
	// needs discarded and replaced with "unexpected server response". The
	// converse discarded the error on `{ url: '/ok.png', error: '…' }` and
	// inserted the image.
	//
	// `Object.hasOwn`, not `in`: `in` walks the prototype chain, so a result
	// built on an object with an inherited `url` took the url branch.
	if (typeof result.error === 'string') return true;
	if (!Object.hasOwn(result, 'url')) return false;
	// `isFetchableImageUrl`, NOT the looser `isHttpOrRootRelativeUrl` this used
	// to call: that predicate admits a same-page `#fragment`, and an image `src`
	// of `#x` resolves against the document URL exactly as `<img src="">` does —
	// the browser re-requests the page the reader is on and tries to decode it as
	// an image. This is the only path that WRITES a server-returned string into
	// an image node, and it was the one image path using the looser gate:
	// `safe-content.ts`'s `isStorableImageSource`/`isSafeImageSource` already
	// use the strict one, so `{url:'#x'}` used to insert a broken image whose src
	// the renderer strips AND which then failed `hasSafeContentAttributes` at
	// save time — two unrelated-looking symptoms with nothing connecting them.
	return typeof result.url === 'string' && isFetchableImageUrl(result.url);
}

/** The one server-RESPONSE gate, shared by both transports.
 *
 * `uploadImageFile`'s header claims "what the two paths SHARE is every gate
 * above the transport … so the choice of transport cannot change which files are
 * accepted" — true, and it hid that the response gate sat BELOW the transport
 * split and was written out twice. The header's claim is about ACCEPTED FILES;
 * this is about what counts as a good RESPONSE, and it was a duplicated
 * three-line rule where the two transports could disagree about what "good"
 * means (a change to the predicate usage, the `typeof` test, or the message
 * would land in one and miss the other).
 *
 * Returns the accepted URL, or `null` when the body is not a usable image
 * destination — so the caller owns the one message it settles with.
 */
function acceptedUploadUrl(body: unknown): string | null {
	if (!body || typeof body !== 'object') return null;
	const url = (body as { url?: unknown }).url;
	if (typeof url !== 'string' || !isFetchableImageUrl(url)) return null;
	return url;
}

/** Max alt-text length for inserted images (file names can be 255 chars). */
export const MAX_ALT_LENGTH = 100;

/**
 * Sanitize a file name into image alt text: strip the extension, trim, and
 * truncate to MAX_ALT_LENGTH. Falls back to 'Image' when nothing readable
 * remains. Self-contained (no host deps) so paste/drop/slash share it.
 */
export function sanitizeImageAlt(name: string): string {
	const base = name.replace(/\.[^.]*$/, '').trim();
	if (!base) return 'Image';
	// Array.from (not slice): slicing UTF-16 can split a surrogate pair and
	// leave a lone surrogate in the alt (see filename.ts).
	const chars = Array.from(base);
	if (chars.length <= MAX_ALT_LENGTH) return base;
	return chars.slice(0, MAX_ALT_LENGTH).join('').trimEnd();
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

/** Status-row focus-guard re-arm cap: deferring the fade past a focused
 * Retry/Dismiss is correct, but an unbounded re-arm churns a timer every
 * IMAGE_STATUS_MS forever while a keyboard user sits on the row. Canonical
 * home (consumed by `state/upload.svelte.ts`); 12 rearms ≈ 60s, then the
 * row clears anyway so stale UI never outlives its relevance. */
export const MAX_STATUS_REARMS = 12;

/**
 * Open a native file picker and resolve with the chosen image file, or null
 * on cancel. `container` is where the transient input is mounted — pass the
 * host's container when the page runs inside a shadow root or a webview
 * shell, or the picker input would land outside it (defaults to body).
 *
 * Settlement paths, in order of preference:
 * 1. `change` / `cancel` events — every modern browser.
 * 2. The focus-grace check — no-`cancel`-event browsers: the picker's close
 *    refocuses the window and, 300ms later, an empty `input.files` means the
 *    user backed out.
 * 3. The fallback timer — covers closes that fire none of the above. It is
 *    DEFUSED while the window is blurred (the native dialog is up): Chrome
 *    keeps timers running behind its dialog, and a fixed timer would fire
 *    mid-browse and swallow the user's eventual selection. Blurring therefore
 *    pauses the fallback; if a close fires no event at all, the promise
 *    resolves at the next window focus (step 2) instead.
 *
 * `signal` aborts a pending pick (the upload state's `destroy()` uses it so
 * unmounting with the native dialog open releases the input + listeners
 * instead of waiting out the ceiling timer). Aborting settles `null`.
 */
export function pickImageFile(
	accept = 'image/*',
	// Nullable, because the callers pass `lastResortMount`'s answer and that can
	// be null on the server and in the window where `document.body` does not exist.
	// The signature says `null` as well, so the mount seam's honest return type
	// is representable at every call site — without it, three of them
	// reach for `?? document.body` and then a re-check, in two spellings.
	container?: HTMLElement | DocumentFragment | null,
	signal?: AbortSignal
): Promise<File | null> {
	if (typeof document === 'undefined') return Promise.resolve(null);
	const target = lastResortMount(container);
	if (!target) return Promise.resolve(null);
	if (signal?.aborted) return Promise.resolve(null);
	return new Promise((resolve) => {
		const input = document.createElement('input');
		input.type = 'file';
		input.accept = accept;
		// Visually hidden (not display:none): iOS Safari/webviews may refuse
		// programmatic click() on a non-rendered input; off-screen + transparent
		// keeps it activatable (same pattern as the clipboard fallback textarea).
		// One assignment (not six property writes): the input is transient and
		// never restyled after this.
		// `pointer-events:none` is the load-bearing part: this box sits at (0,0)
		// and would otherwise swallow the first click on the page. The `z-index`
		// is separate insurance — it lifts the transient element above any host
		// stacking context for the `click()` activation path and for
		// forced-colors rendering, on a node that exists for a few hundred
		// milliseconds.
		input.style.cssText =
			'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;pointer-events:none;z-index:2147483647;';
		input.setAttribute('aria-hidden', 'true');
		input.tabIndex = -1;
		let settled = false;
		let pickerBlurred = false;
		// `createTimeout` handles rather than raw ids — see `state/defer.ts`.
		// Beyond removing the repeated clear-then-reassign, this dissolves the
		// TDZ hazard the ids carried: `settle` and the handlers below close over
		// these, and arming any of them in place would have read `settle` before
		// its `const` initializer. A `let` here costs an `eslint-disable
		// prefer-const`; a handle has no initializer to
		// order, so the ordering constraint is simply gone.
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
			// statement. The `abort` listener stays hand-removed below because it
			// hangs off the CALLER's signal, not this one — a picker's job is to
			// stop listening to the caller's signal, and aborting a signal you did
			// not create is not this function's to do.
			pickListeners.abort();
			signal?.removeEventListener('abort', onAbort);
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
			// Give the `change` handler a tick to settle first. Re-arm (not
			// just defuse) the fallback: a focus without a file means the
			// dialog closed with no event — settle on the grace path, and
			// restart the fallback so a post-blur stall still has a backstop
			// short of the 5-minute ceiling.
			fallbackTimer.set(onFallbackTimer, FALLBACK_CANCEL_MS);
			focusGraceTimer.set(() => {
				if (!settled) settle(input.files?.[0] ?? null);
			}, FOCUS_GRACE_MS);
		};
		const onWindowBlur = () => {
			pickerBlurred = true;
			// Defuse while the native dialog is up (Chrome keeps timers
			// running behind it). The ceiling stays armed — it is the only
			// backstop in focus-swallowing webviews; normal browsers settle
			// via the re-armed fallback / focus-grace above.
			fallbackTimer.clear();
		};
		// Settles from whatever the input already holds, never from "there is
		// no file yet". That distinction is the whole reason this path exists:
		// settling `null` outright here is what cancels the pick mid-browse on a
		// webview that swallows `blur` while the native dialog is open — and
		// because `settle` removes the input, the user's
		// eventual `change` then has nothing left to read. The ceiling (5 min)
		// remains the only path that settles null with no selection.
		const onFallbackTimer = () => {
			if (!settled) settle(input.files?.[0] ?? null);
		};
		fallbackTimer.set(onFallbackTimer, FALLBACK_CANCEL_MS);
		ceilingTimer.set(() => settle(null), PICKER_CEILING_MS);
		// One controller for this pick's four listeners. They are all short-lived —
		// `settle` runs on selection, on ceiling, on abort, or on the fallback
		// timer — and a picker that has already settled must not be holding a
		// window listener. The controller is declared beside the timers because it
		// is the same kind of per-pick resource, and `settle` is a closure over
		// both.
		const pickListeners = new AbortController();
		window.addEventListener('blur', onWindowBlur, { signal: pickListeners.signal });
		input.addEventListener('change', () => settle(input.files?.[0] ?? null), {
			signal: pickListeners.signal
		});
		input.addEventListener('cancel', () => settle(null), { signal: pickListeners.signal });
		window.addEventListener('focus', onWindowFocus, { signal: pickListeners.signal });
		signal?.addEventListener('abort', onAbort, { once: true });
		target.appendChild(input);
		try {
			input.click();
		} catch (error) {
			// A webview that refuses a programmatic click on a 1px input would
			// otherwise report nothing at all — the picker silently no-ops.
			if (import.meta.env.DEV) console.warn('Editor: file picker click failed.', error);
			settle(null);
		}
	});
}

/**
 * How much of an upload has actually left the client, for a caller that asked
 * to be told.
 *
 * `total` is `0` when the browser will not say — a `FormData` body has no known
 * content length to most engines, and the multipart encoder computes it after
 * the fact. Callers must render an INDETERMINATE bar in that case rather than
 * dividing by it, and `uploadProgressMessage` below is what turns the pair into
 * the two strings a status row shows.
 */
export type UploadProgress = { loaded: number; total: number };

/**
 * True when the pair describes a measurable fraction (0 < total).
 *
 * `null` is accepted and answers `false`: "there is no progress" and "the progress
 * has no measurable total" are the same answer for every caller — a status row draws
 * an indeterminate bar in both cases — and accepting it here is what lets
 * `state/upload.svelte.ts`'s `uploadProgressKnown` read this field directly instead
 * of writing `Boolean(progress) &&` in front of a `progress!`. That combination was
 * safe only through the short-circuit: the `!` asserted rather than narrowed, so the
 * fact that the value was non-null lived in the operator that happened to precede it
 * rather than in a type. The parameter is WIDENED, never narrowed, so every existing
 * caller keeps compiling.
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
 * `fetch` cannot report UPLOAD progress — it can only tell you the response is
 * still pending — so a caller that wants a real bar needs a transport that
 * emits `upload.onprogress`. That is `XMLHttpRequest`, and it is opt-in: the
 * `fetch` path below is the DEFAULT and is byte-for-byte what it always was, so
 * nothing about the tested network path changes. The XHR path is a SECOND
 * implementation of the same contract, and the reasons it is not the only one
 * are worth stating, because "rewrite the uploader on XHR" is the obvious
 * suggestion and it would have been wrong:
 *
 *  - `fetch` is what every test in `upload.test.ts` stubs, and the abort /
 *    timeout / bad-response ordering those tests pin is subtle (see the
 *    `timedOut` comment below) — swapping transports re-opens all of it.
 *  - A host that supplies its own `uploadImage` gets no progress at all, and
 *    making progress a hard requirement would have made that extension point
 *    second-class.
 *  - A caller that does not want a bar should not pay for an XHR.
 *
 * What the two paths SHARE, deliberately, is every gate above the transport:
 * the abort check, the MIME allow-list, the size ceiling. So the choice of
 * transport cannot change which files are accepted.
 */
function uploadImageFileViaXhr(
	file: File,
	uploadUrl: string,
	signal: AbortSignal | undefined,
	timedOut: () => boolean,
	outerSignalAborted: () => boolean,
	onProgress: (p: UploadProgress) => void
): Promise<UploadResult> {
	return new Promise<UploadResult>((resolve) => {
		const xhr = new XMLHttpRequest();
		// The SAME URL contract as the fetch path. `open` before any handler so a
		// throw below cannot leave a request in flight with nothing listening.
		xhr.open('POST', uploadUrl, true);
		xhr.responseType = 'json';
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
			finish(outerSignalAborted() ? { error: '' } : { error: IMAGE_UPLOAD_TIMEOUT_MESSAGE });
		};
		if (signal) {
			if (signal.aborted) {
				onAbort();
				return;
			}
			signal.addEventListener('abort', onAbort, { once: true });
		}
		xhr.onload = () => {
			signal?.removeEventListener('abort', onAbort);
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
				console.error(uploadFailedMessage('fetch'), new Error('XHR status 0'));
				finish({ error: timedOut() ? IMAGE_UPLOAD_TIMEOUT_MESSAGE : IMAGE_UPLOAD_FAILED_MESSAGE });
				return;
			}
			finish({ error: imageUploadHttpMessage(xhr.status) });
		};
		xhr.onerror = () => {
			signal?.removeEventListener('abort', onAbort);
			console.error(uploadFailedMessage('fetch'), new Error('XHR network error'));
			finish({ error: timedOut() ? IMAGE_UPLOAD_TIMEOUT_MESSAGE : IMAGE_UPLOAD_FAILED_MESSAGE });
		};
		xhr.onabort = () => {
			signal?.removeEventListener('abort', onAbort);
			finish(outerSignalAborted() ? { error: '' } : { error: IMAGE_UPLOAD_TIMEOUT_MESSAGE });
		};
		try {
			const fd = new FormData();
			fd.set('image', file);
			xhr.send(fd);
		} catch (err) {
			signal?.removeEventListener('abort', onAbort);
			console.error(uploadFailedMessage('fetch'), err);
			finish({ error: IMAGE_UPLOAD_FAILED_MESSAGE });
		}
	});
}

/**
 * The client-side upload ceiling: the refusal message for `file`, or `null` when
 * it is acceptable.
 *
 * **ONE gate, above the transport split, so it covers every transport.**
 *
 * These checks used to live inside `uploadImageFile`, which is the built-in
 * `fetch`/XHR path — so they covered that path and nothing else.
 * `uploadAndInsertImage` takes an ARBITRARY host callback, and `Editor.svelte`
 * prefers the host's `uploadImage` over the built-in one whenever it is supplied:
 * a host using the documented extension point therefore got no `MAX_IMAGE_BYTES`
 * and no `SAFE_IMAGE_MIME_RE` check at all, and a 500 MB GIF went straight to
 * their callback. The RESULT is still validated (`acceptedUploadUrl`), so this is
 * not a hole in what the editor renders — it is an unbounded REQUEST.
 *
 * The result URL being validated is not a substitute: the request has already
 * been made by then, which is the part that costs the host bandwidth, their
 * storage and their quota.
 *
 * The checks themselves are unchanged:
 *
 * - Empty `file.type` is common on some OS/browser combos for legitimate images,
 *   so it is accepted and the server sniffs; the client MIME check is UX-only
 *   either way (MIME is attacker-controlled).
 * - The allow-list is the SHARED one (`SAFE_IMAGE_MIME_RE`, the same
 *   `png|jpe?g|webp` alternation `safe-content.ts` uses for stored inline images
 *   and that `content.test.ts` pins against the server's `ACCEPTED_IMAGE_MIMES`),
 *   not a local deny-list. It was a deny-list of svg + gif, which let
 *   `image/bmp`, `image/avif`, `image/tiff` and `image/heic` past the client,
 *   through a POST, and back as a generic 415 — three spellings of one allow-list
 *   with the client's the odd one out.
 * - `SVG_NOT_SUPPORTED_MESSAGE` stays reserved for SVG, which has its own
 *   explanation to give the user.
 *
 * A host that genuinely needs a different ceiling overrides `MAX_IMAGE_BYTES` at
 * their own transport; what they cannot do is bypass the check by accident,
 * which is what a seam that only covered one of two paths made the default.
 */
export function uploadRefusalFor(file: File): string | null {
	const mime = file.type.toLowerCase();
	if (mime === 'image/svg+xml') return SVG_NOT_SUPPORTED_MESSAGE;
	if (mime && !mime.startsWith('image/')) return NON_IMAGE_MESSAGE;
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
	onProgress?: (p: UploadProgress) => void
): Promise<UploadResult> {
	if (signal?.aborted) return { error: '' };
	if (!uploadUrl) return { error: UPLOAD_NOT_CONFIGURED_MESSAGE };
	const refused = uploadRefusalFor(file);
	if (refused) return { error: refused };
	const requestController = new AbortController();
	let timedOut = false;
	const abortRequest = () => requestController.abort();
	signal?.addEventListener('abort', abortRequest, { once: true });
	const uploadTimeout = createTimeout();
	uploadTimeout.set(() => {
		timedOut = true;
		requestController.abort();
	}, UPLOAD_FETCH_TIMEOUT_MS);
	// ONE release for both transports. A `finally` per arm is the same two
	// statements written twice in one function, and `state/defer.ts`'s header
	// names that shape as the thing
	// its helper exists to remove: "they are the same code written twice in the
	// same scope, so a fix to one is a silent miss on the other". The
	// `removeEventListener` half is the one that leaks: a caller-supplied signal
	// that keeps a live listener after the upload resolves holds `abortRequest`,
	// which closes over `requestController`, which closes over `timedOut`.
	const release = () => {
		uploadTimeout.clear();
		signal?.removeEventListener('abort', abortRequest);
	};
	try {
		if (onProgress) {
			// `requestController.signal`, NOT the caller's — and that distinction
			// is the whole timeout. Abort the caller's signal and the controller
			// the ceiling aborts is one nothing is listening to:
			// `UPLOAD_FETCH_TIMEOUT_MS` fires, `timedOut` flips, and no transfer
			// is ever cancelled. Since `onProgress` is what SELECTS this arm, and
			// production always supplies one, that would leave the transport the
			// app actually uses with no ceiling — a caller could wait indefinitely,
			// and the editor's outer race reported "timed out" over a POST still
			// streaming (so a retry uploaded the same bytes twice).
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
				onProgress
			);
		}
		const fd = new FormData();
		fd.set('image', file);
		const res = await fetch(uploadUrl, {
			method: 'POST',
			body: fd,
			signal: requestController.signal
		});
		if (!res.ok) {
			// Drain the body so the connection can be reused, but do NOT put it
			// in the message: it is unbounded server-controlled text and this
			// string is announced in a polite live region. The same bound
			// applies to memory — a large HTML error page is fully buffered
			// before `json()` rejects — but the read is not aborted here,
			// because cancelling it forfeits connection reuse, which is the
			// whole point of draining. The upload timeout already bounds it.
			await res.json().catch(() => null);
			return { error: imageUploadHttpMessage(res.status) };
		}
		const url = acceptedUploadUrl(await res.json().catch(() => null));
		if (url === null) return { error: IMAGE_UPLOAD_BAD_RESPONSE_MESSAGE };
		return { url };
	} catch (err) {
		const isAbortError = Boolean(
			err && typeof err === 'object' && 'name' in err && err.name === 'AbortError'
		);
		// Abort wins over timeout, and the test is ordered accordingly: a
		// teardown that lands AFTER the 30s timeout has a real, already-in-
		// flight upload to explain, and reporting it as "timed out" puts a
		// message in a live region for work the user never sees. `timedOut`
		// alone as the guard reported that case.
		if (signal?.aborted) return { error: '' };
		if (timedOut || isAbortError) return { error: IMAGE_UPLOAD_TIMEOUT_MESSAGE };
		console.error(uploadFailedMessage('fetch'), err);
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
 * stays silent — a non-image file never reaches here, because the picker rejects
 * it with the non-empty `NON_IMAGE_MESSAGE` before an upload starts.
 *
 * The contract for `upload` is a resolved `UploadResult`, but a host-supplied
 * `uploadImage` that *throws* must not escape as an unhandled rejection (the
 * built-in uploader catches its own network errors; only a custom callback is
 * exposed) — a throw is folded into the same `onError` path. `signal`
 * makes teardown silent: an abort before or during the upload returns false
 * with no `onError` and no insert (the teardown already owns the UI).
 *
 * A host callback is also bounded by the same ceiling the built-in fetch is,
 * and `detach()` runs in a `finally` either way. Without both, a callback that
 * never settles (or that ignores the signal, which a custom callback is free
 * to do) leaves `imageUploading` pinned true for the editor's lifetime — every
 * later image reports `UPLOAD_IN_FLIGHT_MESSAGE` until a remount — and leaks
 * one `transaction` listener per hang, since the detach only ran after the
 * awaited promise resolved.
 */
export async function uploadAndInsertImage(
	editor: Editor,
	file: File,
	/**
	 * The transport. It takes the progress channel as its THIRD argument, which
	 * is the same slot `HostProps#uploadImage` uses — so a host that wired a
	 * three-argument `uploadImage` to this module gets progress for free, and one
	 * that did not is unaffected. Declared with the optional third parameter
	 * rather than a separate overload because the channel is only ever forwarded.
	 */
	upload: (
		file: File,
		signal?: AbortSignal,
		onProgress?: (p: UploadProgress) => void
	) => Promise<UploadResult>,
	onError: (message: string) => void,
	signal?: AbortSignal,
	/** Forwarded to `upload` verbatim. `undefined` means the caller wants no bar,
	 * and the built-in uploader then runs its `fetch` path unchanged. */
	onProgress?: (p: UploadProgress) => void
): Promise<boolean> {
	if (signal?.aborted) return false;
	// The ceiling, applied to the HOST's transport too. This is the half
	// `uploadImageFile` could never cover: `upload` here is whatever the host
	// supplied, and `Editor.svelte` PREFERS a host `uploadImage` over the
	// built-in uploader whenever one is passed — so without this, using the
	// documented extension point silently opted out of the size cap and the MIME
	// allow-list entirely, and a 500 MB GIF went straight out. The result URL is
	// still validated below; this bounds the REQUEST, which is the part that costs
	// the host bandwidth, storage and quota.
	const refused = uploadRefusalFor(file);
	if (refused) {
		// Through the SAME guarded call every other error path below uses.
		// `onError` is a HOST callback — third-party code by definition — and a
		// host handler that throws must not take down the editor: this
		// function's own contract is that a failing upload never escapes as an
		// unhandled rejection.
		//
		// The refusal path was the one that called `onError` raw, so a host
		// handler that threw rejected `uploadAndInsertImage` — the exact
		// failure the guarded path exists to prevent, on the one path where
		// the failure is most likely (an oversized file is the easiest thing
		// for a host to mishandle).
		callHostCallback('image upload error handler', () => onError(refused));
		return false;
	}
	let insertAt: number | null = null;
	try {
		const from = editor.state.selection.from;
		if (typeof from === 'number' && Number.isFinite(from)) insertAt = from;
	} catch (error) {
		// Named cause, and it is NOT the benign one it looks like. `editor.state`
		// throws once the instance is destroyed, and a destroyed editor can still
		// be reached here — the caller resolved it before the `signal` check.
		//
		// `insertAt = null` is the right RECOVERY (it routes to the
		// `position === null` branch below, which re-reads the selection at insert
		// time), but it is indistinguishable from "the caret was already past the
		// end", so the fact that a position could not be captured is worth a
		// DEV breadcrumb: an upload landing at a different place than the one the
		// user picked at is otherwise invisible.
		if (import.meta.env.DEV) {
			console.warn('Editor: could not capture the caret position for the upload.', error);
		}
		insertAt = null;
	}
	const onTransaction = (payload: {
		transaction: { mapping: { map: (pos: number, assoc?: number) => number } };
	}) => {
		if (insertAt === null) return;
		// The initial value is `Number.isFinite`-checked; every remap must be
		// too. A `NaN` here reached `Math.max(0, Math.min(NaN, size))` →
		// `insertContentAt({ from: NaN })`, which only the blanket catch
		// stopped — and it then reported a misleading IMAGE_INSERT_FAILED for
		// what is not an error. (Negative results are clamped; NaN was the
		// asymmetry that gave it away.)
		const mapped = payload.transaction.mapping.map(insertAt, -1);
		if (Number.isFinite(mapped)) insertAt = mapped;
	};
	try {
		editor.on('transaction', onTransaction);
	} catch (error) {
		// Minimal editor doubles may not expose event APIs — that is the benign
		// case this guard exists for, and it is the ONLY case. A registration
		// failure on a real editor means `insertAt` is captured once and never
		// remapped, so an upload the user keeps typing through lands at a stale
		// offset: the wrong paragraph, or past the end, where `insertContentAt`
		// throws and gets reported as a misleading IMAGE_INSERT_FAILED. Silent in
		// production is the wrong answer for a degradation that misplaces content,
		// so this logs in DEV — the test-double path stays quiet for the same
		// reason every other DEV-warn in the module does.
		if (import.meta.env.DEV) {
			console.warn(
				'Editor: position remapping unavailable; inserting at the captured caret.',
				error
			);
		}
	}
	const detach = () => {
		try {
			editor.off('transaction', onTransaction);
		} catch (error) {
			// The editor may already be torn down. A registration/deregistration
			// asymmetry is invisible otherwise, so it gets the same DEV breadcrumb
			// as the register half.
			if (import.meta.env.DEV) {
				console.warn('Editor: could not release the transaction listener.', error);
			}
		}
	};
	let result: UploadResult;
	try {
		// Bounded like the built-in fetch, so a host callback that ignores the
		// signal (custom `uploadImage` props are free to) cannot pin the
		// upload state forever. The losing promise is intentionally NOT
		// cancelled — a callback that settles later is harmless here, because
		// `signal?.aborted` / the `result` check below drop a stale answer, and
		// `finally` has already detached the listener by then.
		const ceiling = createTimeout();
		const bounded = new Promise<UploadResult>((resolve) => {
			ceiling.set(() => resolve({ error: IMAGE_UPLOAD_TIMEOUT_MESSAGE }), UPLOAD_FETCH_TIMEOUT_MS);
		});
		try {
			result = await Promise.race([upload(file, signal, onProgress), bounded]);
		} finally {
			ceiling.clear();
		}
	} catch (err) {
		// A host `uploadImage` that throws — the built-in uploader catches its own
		// network errors, so reaching here means the callback itself faulted.
		// Logged, not folded into a silent status row: this is a bug in the host's
		// callback, and the user-facing message below cannot distinguish it from
		// a plain failure.
		console.error(uploadFailedMessage('host-callback'), err);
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
		callHostCallback('image upload error handler', () => onError(message));
	if (!isUploadResult(result)) {
		reportError(IMAGE_UPLOAD_BAD_RESPONSE_MESSAGE);
		return false;
	}
	// Read the VALUES rather than testing for a key, so the same answer comes out
	// whichever way the object was built. `isUploadResult` already established
	// that an error is a non-empty-shaped string, so an error result short-
	// circuits here — which is the precedence a host's `{url, error}` deserves:
	// it said something went wrong, so the image is not inserted.
	const asError = result as { error?: unknown; url?: unknown };
	if (typeof asError.error === 'string') {
		if (asError.error) reportError(asError.error);
		return false;
	}
	const url = asError.url as string;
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
							{ type: 'image', attrs: { src: url, alt: sanitizeImageAlt(file.name) } }
						)
						.run();
		if (inserted === false) {
			reportError(IMAGE_INSERT_FAILED_MESSAGE);
			return false;
		}
		return true;
	} catch (error) {
		if (!signal?.aborted && liveEditor(editor)) {
			console.error('Editor: image insertion failed.', error);
			reportError(IMAGE_INSERT_FAILED_MESSAGE);
		}
		return false;
	}
}
