// Clipboard write with a shadow-root-safe fallback. Tiptap-free and DOM-free at
// import time, so it lives on the `pure.ts` path alongside the filename and
// markdown-download helpers.
//
// The guards a call site inherits HERE — the shadow container seam, the SSR
// guard, the `readonly`/`aria-hidden`/`tabIndex` trio and the `execCommand`
// result check — are the reason the copy helper is ONE helper.
// See docs/details/editor-upload.md §Clipboard.

import { composedActiveElement, isDetached, lastResortMount } from "./menu-dom.js";

/** How long a "Copied" confirmation stays up. One home: this module — a
 * copy-UI duration, not a placement one. */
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
 * See docs/details/editor-upload.md §Clipboard.
 */
export async function copyText(
  text: string | null | undefined,
  container?: HTMLElement | DocumentFragment | null,
): Promise<boolean> {
  if (!text) return false;
  if (typeof navigator === "undefined" || typeof document === "undefined") return false;
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    // Position off-screen (not display:none): some browsers refuse to
    // select/copy from a non-rendered field. Readonly + unfocusable so
    // iOS never pops a keyboard and AT/tab order never lands on it.
    ta.style.position = "fixed";
    ta.style.top = "0";
    ta.style.left = "0";
    ta.style.opacity = "0";
    ta.setAttribute("readonly", "");
    ta.setAttribute("aria-hidden", "true");
    ta.tabIndex = -1;
    const target = lastResortMount(container);
    if (!target) return false;
    // The fallback steals focus: `select()` moves `activeElement` onto the
    // transient field and removing it drops focus to `<body>`, so the caret
    // the user was editing with is gone until they click back in. Captured
    // and restored in the `finally`.
    //
    // Composed, NOT `document.activeElement`: inside a shadow root the
    // ambient read is the shadow HOST, so the capture would take the host as
    // "previous" and the `finally` would restore focus to it. `menu-dom`'s
    // only import is `import type`, so taking the seam keeps this module
    // tiptap-free and DOM-free at import time.
    const previous = composedActiveElement() as HTMLElement | null;
    target.appendChild(ta);
    try {
      ta.select();
      // execCommand returns boolean in spec, undefined in older WebKit —
      // only an explicit `false` is a failure.
      return document.execCommand("copy") !== false;
    } catch {
      return false;
    } finally {
      ta.remove();
      // The focus holder may itself have been removed while the copy was in
      // flight (a re-render that replaced the caret's node).
      if (previous && !isDetached(previous)) previous.focus();
    }
  }
}
