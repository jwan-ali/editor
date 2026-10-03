// Clipboard write with a shadow-root-safe fallback. Tiptap-free, DOM-free at
// import time, so it lives on the `pure.ts` path alongside the filename and
// markdown-download helpers.
//
// Extracted from `editor-menus.ts`, where the context-menu copy actions used a
// module-private copy, and `KbPageForm.svelte`, which grew a second
// implementation missing every guard the first one has: the shadow
// container seam (so the fallback textarea mounted outside the shadow root),
// the SSR guard, the `readonly`/`aria-hidden`/`tabIndex` trio (iOS popped a
// keyboard and AT could land on the transient field), and the `execCommand`
// result check.

import { composedActiveElement, isDetached, lastResortMount } from './menu-dom';

/** How long a "Copied" confirmation stays up. One home: this module. It sat
 * in `placement.ts`'s gap block, which is about geometry — this is a copy-UI
 * duration, and it was the one value there that no placement helper used. */
export const COPY_FLASH_MS = 1500;

/**
 * Copy `text` to the clipboard, falling back to a transient off-screen
 * textarea when the async Clipboard API is unavailable or rejects (older
 * WebKitGTK in Tauri, a non-secure context, a denied permission).
 *
 * `container` is where the fallback textarea mounts — pass the host's container
 * when the page runs inside a shadow root, since the body fallback would sit
 * outside it (same seam as `pickImageFile` / `openInNewTab` / the
 * markdown-download helper).
 *
 * Returns whether the text reached the clipboard: `false` for an empty string,
 * on the server, or when both paths fail.
 */
export async function copyText(
	text: string | null | undefined,
	container?: HTMLElement | DocumentFragment | null
): Promise<boolean> {
	if (!text) return false;
	if (typeof navigator === 'undefined' || typeof document === 'undefined') return false;
	try {
		await navigator.clipboard.writeText(text);
		return true;
	} catch {
		const ta = document.createElement('textarea');
		ta.value = text;
		// Position off-screen (not display:none): some browsers refuse to
		// select/copy from a non-rendered field. Readonly + unfocusable so
		// iOS never pops a keyboard and AT/tab order never lands on it.
		ta.style.position = 'fixed';
		ta.style.top = '0';
		ta.style.left = '0';
		ta.style.opacity = '0';
		ta.setAttribute('readonly', '');
		ta.setAttribute('aria-hidden', 'true');
		ta.tabIndex = -1;
		const target = lastResortMount(container);
		if (!target) return false;
		// The fallback steals focus: `select()` moves `activeElement` onto the
		// transient field, and removing it drops focus to `<body>`. Every call
		// site is a mid-edit action (the context bubble, the toolbar), so
		// losing the caret means the next keystrokes go nowhere until the user
		// clicks back in. Captured and restored in the `finally`.
		//
		// Composed, NOT `document.activeElement`: inside a shadow root the
		// ambient read is the shadow HOST, so this captured the host as
		// "previous" and the `finally` restored focus to it — the caret the
		// user was editing with was gone. A raw `document.activeElement` here is the
		// one focus read in the module outside the `composedActiveElement` seam
		// every other site uses. `menu-dom`'s only import is `import type`, so taking the seam
		// here keeps this module tiptap-free and DOM-free at import time.
		const previous = composedActiveElement() as HTMLElement | null;
		target.appendChild(ta);
		try {
			ta.select();
			// execCommand returns boolean in spec, undefined in older WebKit —
			// only an explicit `false` is a failure.
			return document.execCommand('copy') !== false;
		} catch {
			return false;
		} finally {
			ta.remove();
			// `isConnected` guards the case where the focus holder was itself
			// removed while the copy was in flight (a re-render that
			// replaced the caret's node).
			if (previous && !isDetached(previous)) previous.focus();
		}
	}
}
