// Client-side markdown export for KB pages. The document is stored as
// ProseMirror JSON; markdown is a one-way serialization (`editor.getMarkdown()`),
// so exporting is a pure download — nothing round-trips back through markdown.

import { safeFilenameBase, stripOwnExtension } from "./filename.js";
import { clickTransientAnchor } from "./menu-dom.js";
import { deferOnce } from "./state/defer.js";

/** How long the blob URL lives before revocation (Firefox/mobile need a tick). */
export const REVOKE_OBJECT_URL_MS = 1000;

/**
 * Turns a page title into a safe download filename. The extension policy is
 * `filename.ts`'s `stripOwnExtension` — the same one the `.docx` endpoint uses —
 * so `notes.md` does not become `notes.md.md` from one route and
 * `Report.docx.docx` from the other. `.txt` is intentionally NOT stripped (a
 * `.txt` title is not a markdown stem), so `notes.txt` downloads as
 * `notes.txt.md`: the stem sanitizer replaces control characters, bidi
 * controls, `[\\/:*?"<>|]`, whitespace runs and `-` runs — and a `.` is in
 * none of those classes, so it survives verbatim. Nullish titles become
 * `'untitled'` (same as `safeFilenameBase` — a route handing `undefined` must
 * not throw).
 */
export function markdownFilename(title: string | null | undefined): string {
  return `${safeFilenameBase(stripOwnExtension((title ?? "").trim()))}.md`;
}

/**
 * Triggers a browser download of `markdown` as a .md file.
 *
 * **Returns whether the download was actually STARTED**, and every early exit is
 * `false`. Returning `void` would discard `clickTransientAnchor`'s own boolean,
 * so three genuinely different failures — a CSP that blocks the synthetic click,
 * a missing `document.body` to mount the anchor on, and a browser that refuses
 * the download — would be indistinguishable from success.
 *
 * `false` is a legitimate answer on the server — a barrel-exported helper an SSR
 * `load` may call — which is why it is a boolean rather than a throw.
 *
 * The first parameter is a TITLE, not a filename: nothing in the body can tell
 * the difference, and `markdownFilename` strips only this module's own
 * extensions, so a real filename would be mangled. Pass the title.
 *
 * `container` is where the transient anchor mounts — pass the host's container
 * when the page runs inside a shadow root (defaults to body, same seam as
 * `pickImageFile`).
 */
export function downloadMarkdownFile(
  title: string,
  markdown: string,
  container?: HTMLElement | DocumentFragment,
): boolean {
  if (typeof document === "undefined" || typeof URL === "undefined") return false;
  const a = document.createElement("a");
  const blob = new Blob([markdown], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  try {
    a.href = url;
    // Sanitize: the download attribute flows into the filesystem.
    // (`markdownFilename` strips this module's own trailing extension — pass the
    // raw title.)
    a.download = markdownFilename(title);
    // The shared transient-anchor seam, same as `openInNewTab`: attached for
    // the click (older WebKit ignores clicks on detached nodes) and removed
    // in a `finally`, so a throwing click cannot strand it in the DOM.
    return clickTransientAnchor(a, container);
  } finally {
    // Deferred: revoking synchronously can pull the URL before the browser
    // has taken its own reference for the download (notably Firefox/mobile).
    // In `finally` so a CSP-blocked click cannot leak the object URL.
    // `deferOnce`, not a bare `setTimeout`: this is the site that helper
    // exists for, and a raw timer here would leave the module's "timers live
    // in `state/defer.ts`" rule with no live example.
    deferOnce(REVOKE_OBJECT_URL_MS, () => URL.revokeObjectURL(url));
  }
}
