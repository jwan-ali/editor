// The native file picker as a promise. See docs/details/editor-upload.md §The picker.

import { DEV } from "esm-env";
import { lastResortMount } from "./editor-dom.js";
import { createTimeout } from "./state/defer.js";

/** How long to wait for a late `change` after a refocus, for browsers that report no `cancel`
 * when the picker closes empty. */
const FALLBACK_CANCEL_MS = 2000;

/** Gives a `change` that follows the refocus time to arrive first. */
const FOCUS_GRACE_MS = 300;

/** The last resort for a webview that swallows the focus event: the pick settles `null`
 * instead of leaking its input and listeners. */
export const PICKER_CEILING_MS = 5 * 60 * 1000;

/** Above any host stacking context. The input is on the page only while the dialog is open,
 * so this is not a design value. */
const PICKER_Z_INDEX = 2_147_483_647;

/**
 * Open the file picker and resolve with the chosen file, or `null` when nothing was chosen.
 *
 * `container` is where the transient input goes: the host's own when the page is inside a
 * shadow root or a webview shell. Defaults to body. Aborting `signal` settles `null`.
 */
export function pickImageFile(
  accept = "image/*",
  container?: HTMLElement | DocumentFragment | null,
  signal?: AbortSignal,
): Promise<File | null> {
  if (typeof document === "undefined") return Promise.resolve(null);
  const target = lastResortMount(container);
  if (!target || signal?.aborted) return Promise.resolve(null);
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = accept;
    // Transparent, not `display: none`: iOS Safari and webviews may refuse a programmatic
    // `click()` on an input that is not rendered. `pointer-events: none`, or it would swallow
    // a click on the page's corner.
    input.style.cssText = `position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;pointer-events:none;z-index:${PICKER_Z_INDEX};`;
    input.setAttribute("aria-hidden", "true");
    input.tabIndex = -1;

    let settled = false;
    let blurred = false;
    const listeners = new AbortController();
    const focusGrace = createTimeout();
    const fallback = createTimeout();
    const ceiling = createTimeout();

    const settle = (file: File | null) => {
      if (settled) return;
      settled = true;
      for (const timer of [focusGrace, fallback, ceiling]) timer.destroy();
      listeners.abort();
      input.remove();
      resolve(file);
    };
    const cancel = () => settle(null);
    const settleFromInput = () => settle(input.files?.[0] ?? null);
    const on = { signal: listeners.signal };

    window.addEventListener(
      "blur",
      () => {
        blurred = true;
        // Chrome keeps timers running behind the dialog.
        fallback.clear();
      },
      on,
    );
    window.addEventListener(
      "focus",
      () => {
        // Some browsers focus the window once while the picker opens.
        if (!blurred) return;
        blurred = false;
        // Armed only once the dialog has closed. From the open, it would settle `null` under a
        // webview that sends no `blur`, and drop the file the user then picks.
        fallback.set(settleFromInput, FALLBACK_CANCEL_MS);
        focusGrace.set(settleFromInput, FOCUS_GRACE_MS);
      },
      on,
    );
    input.addEventListener("change", settleFromInput, on);
    input.addEventListener("cancel", cancel, on);
    signal?.addEventListener("abort", cancel, on);
    ceiling.set(cancel, PICKER_CEILING_MS);

    target.appendChild(input);
    try {
      input.click();
    } catch (error) {
      if (DEV) console.warn("Editor: file picker click failed.", error);
      cancel();
    }
  });
}
