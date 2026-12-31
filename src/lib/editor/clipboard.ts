// Copying text, also inside a shadow root and without the Clipboard API. No tiptap, and no DOM at
// import. See docs/details/editor-upload.md §Clipboard.

import { composedActiveElement, isDetached } from "./dom.js";
import { lastResortMount } from "./editor-dom.js";

/** How long a "Copied" confirmation stays up. One home: this module — a
 * copy-UI duration, not a placement one. */
export const COPY_FLASH_MS = 1500;

/**
 * Copy `text`, through a hidden text area when the Clipboard API is missing or refuses. `container`
 * is for a page inside a shadow root.
 *
 * Returns whether it was copied: `false` for an empty string, on the server, or when both ways
 * fail.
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
    // The text area takes the focus, so it is put back afterwards. Composed: inside a shadow root
    // `document.activeElement` is the HOST.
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
