// Shared image upload for the editor — single code path for toolbar, paste,
// drop and the slash palette (previously duplicated in Editor.svelte and
// slash-command.svelte.ts).

import type { Editor } from '@tiptap/core';
import { isHttpOrRootRelativeUrl } from './link-url';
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

/**
 * Upload outcome: `{ url }` on success, `{ error }` on failure. An empty
 * `error` string means "silent reject" (non-image file) — callers must not
 * show UI for it (see `uploadAndInsertImage`).
 */
export type UploadResult = { url: string } | { error: string };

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
	if ('url' in result) return typeof result.url === 'string' && isHttpOrRootRelativeUrl(result.url);
	return typeof result.error === 'string';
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
	container?: HTMLElement | DocumentFragment,
	signal?: AbortSignal
): Promise<File | null> {
	if (typeof document === 'undefined') return Promise.resolve(null);
	const target = container ?? document.body;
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
		// never restyled after this. Top-layer z-index so a host modal overlay
		// cannot paint over the (1px, transparent) activatable box on
		// hit-testing webviews.
		input.style.cssText =
			'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;pointer-events:none;z-index:2147483647;';
		input.setAttribute('aria-hidden', 'true');
		input.tabIndex = -1;
		let settled = false;
		let pickerBlurred = false;
		let focusGraceTimer: number | undefined;
		const settle = (file: File | null) => {
			if (settled) return;
			settled = true;
			window.clearTimeout(fallbackTimer);
			window.clearTimeout(ceilingTimer);
			window.clearTimeout(focusGraceTimer);
			window.removeEventListener('focus', onWindowFocus);
			window.removeEventListener('blur', onWindowBlur);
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
			window.clearTimeout(fallbackTimer);
			fallbackTimer = window.setTimeout(onFallbackTimer, FALLBACK_CANCEL_MS);
			window.clearTimeout(focusGraceTimer);
			focusGraceTimer = window.setTimeout(() => {
				if (!settled) settle(input.files?.[0] ?? null);
			}, FOCUS_GRACE_MS);
		};
		const onWindowBlur = () => {
			pickerBlurred = true;
			// Defuse while the native dialog is up (Chrome keeps timers
			// running behind it). The ceiling stays armed — it is the only
			// backstop in focus-swallowing webviews; normal browsers settle
			// via the re-armed fallback / focus-grace above.
			window.clearTimeout(fallbackTimer);
		};
		const onFallbackTimer = () => {
			if (!settled) settle(input.files?.[0] ?? null);
		};
		let fallbackTimer = window.setTimeout(onFallbackTimer, FALLBACK_CANCEL_MS);
		const ceilingTimer = window.setTimeout(() => settle(null), PICKER_CEILING_MS);
		window.addEventListener('blur', onWindowBlur);
		input.addEventListener('change', () => settle(input.files?.[0] ?? null));
		input.addEventListener('cancel', () => settle(null));
		window.addEventListener('focus', onWindowFocus);
		signal?.addEventListener('abort', onAbort, { once: true });
		target.appendChild(input);
		try {
			input.click();
		} catch {
			settle(null);
		}
	});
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
	signal?: AbortSignal
): Promise<UploadResult> {
	if (signal?.aborted) return { error: '' };
	if (!uploadUrl) return { error: UPLOAD_NOT_CONFIGURED_MESSAGE };
	// Empty `file.type` is common on some OS/browser combos for legitimate
	// images — accept it and let the server sniff; the client check is UX-only
	// (MIME is attacker-controlled either way).
	// SVG is rejected explicitly: inline SVG can carry scripts and the image
	// pipeline serves files without sanitization. The server enforces the
	// same rule; this is the early UX path, not the security boundary.
	const mime = file.type.toLowerCase();
	if (mime === 'image/svg+xml') return { error: SVG_NOT_SUPPORTED_MESSAGE };
	if (mime === 'image/gif') return { error: UNSUPPORTED_IMAGE_MESSAGE };
	if (mime && !mime.startsWith('image/')) return { error: NON_IMAGE_MESSAGE };
	if (file.size > MAX_IMAGE_BYTES) return { error: imageTooLargeMessage(file.size) };
	const requestController = new AbortController();
	let timedOut = false;
	const abortRequest = () => requestController.abort();
	signal?.addEventListener('abort', abortRequest, { once: true });
	const timeout = setTimeout(() => {
		timedOut = true;
		requestController.abort();
	}, UPLOAD_FETCH_TIMEOUT_MS);
	try {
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
			// string is announced in a polite live region.
			await res.json().catch(() => null);
			return { error: imageUploadHttpMessage(res.status) };
		}
		const body = (await res.json().catch(() => null)) as { url?: unknown } | null;
		if (!body || typeof body.url !== 'string' || !isHttpOrRootRelativeUrl(body.url)) {
			return { error: IMAGE_UPLOAD_BAD_RESPONSE_MESSAGE };
		}
		return { url: body.url };
	} catch (err) {
		const isAbortError = Boolean(
			err && typeof err === 'object' && 'name' in err && err.name === 'AbortError'
		);
		if (signal?.aborted && !timedOut) return { error: '' };
		if (timedOut || isAbortError) return { error: IMAGE_UPLOAD_TIMEOUT_MESSAGE };
		console.error('Editor: image upload failed.', err);
		return { error: IMAGE_UPLOAD_FAILED_MESSAGE };
	} finally {
		clearTimeout(timeout);
		signal?.removeEventListener('abort', abortRequest);
	}
}

/**
 * Upload `file` and insert the resulting image at the caret. Shared core of
 * the editor's toolbar/paste/drop path and the slash palette's Image item —
 * both wrap it with their own status/spinner glue. Upload failures are routed
 * to `onError`; a rejected non-image file (empty message) stays silent.
 *
 * The contract for `upload` is a resolved `UploadResult`, but a host-supplied
 * `uploadImage` that *throws* must not escape as an unhandled rejection (the
 * built-in uploader catches its own network errors; only a custom callback is
 * exposed) — a throw is folded into the same `onError` path. `signal`
 * makes teardown silent: an abort before or during the upload returns false
 * with no `onError` and no insert (the teardown already owns the UI).
 */
export async function uploadAndInsertImage(
	editor: Editor,
	file: File,
	upload: (file: File, signal?: AbortSignal) => Promise<UploadResult>,
	onError: (message: string) => void,
	signal?: AbortSignal
): Promise<boolean> {
	if (signal?.aborted) return false;
	let insertAt: number | null = null;
	try {
		const from = editor.state.selection.from;
		if (typeof from === 'number' && Number.isFinite(from)) insertAt = from;
	} catch {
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
	} catch {
		// Minimal editor doubles may not expose event APIs.
	}
	const detach = () => {
		try {
			editor.off('transaction', onTransaction);
		} catch {
			// The editor may already be torn down.
		}
	};
	let result: UploadResult;
	try {
		result = await upload(file, signal);
	} catch (err) {
		console.error('Editor: image upload failed.', err);
		result = { error: IMAGE_UPLOAD_FAILED_MESSAGE };
	}
	if (signal?.aborted || editor.isDestroyed) {
		detach();
		return false;
	}
	const reportError = (message: string) => {
		try {
			onError(message);
		} catch (error) {
			console.error('Editor: image upload error handler failed.', error);
		}
	};
	if (!isUploadResult(result)) {
		reportError(IMAGE_UPLOAD_BAD_RESPONSE_MESSAGE);
		detach();
		return false;
	}
	if ('error' in result) {
		if (result.error) reportError(result.error);
		detach();
		return false;
	}
	try {
		const position =
			insertAt === null ? null : Math.max(0, Math.min(insertAt, editor.state.doc.content.size));
		const chain = editor.chain();
		const insertionChain = editor.isFocused !== false ? chain.focus() : chain;
		const inserted =
			position === null
				? insertionChain.setImage({ src: result.url, alt: sanitizeImageAlt(file.name) }).run()
				: insertionChain
						.insertContentAt(
							{ from: position, to: position },
							{ type: 'image', attrs: { src: result.url, alt: sanitizeImageAlt(file.name) } }
						)
						.run();
		if (inserted === false) {
			reportError(IMAGE_INSERT_FAILED_MESSAGE);
			return false;
		}
		return true;
	} catch (error) {
		if (!signal?.aborted && !editor.isDestroyed) {
			console.error('Editor: image insertion failed.', error);
			reportError(IMAGE_INSERT_FAILED_MESSAGE);
		}
		return false;
	} finally {
		detach();
	}
}
