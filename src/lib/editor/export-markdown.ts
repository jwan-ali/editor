// Client-side markdown export for KB pages. The document is stored as
// ProseMirror JSON; markdown is a one-way serialization (`editor.getMarkdown()`),
// so exporting is a pure download — nothing round-trips back through markdown.

import { safeFilenameBase, stripOwnExtension } from "./filename.js";
import { clickTransientAnchor } from "./editor-dom.js";
import { deferOnce } from "./state/defer.js";

/** How long the blob URL lives before revocation (Firefox/mobile need a tick). */
export const REVOKE_OBJECT_URL_MS = 1000;

/**
 * A page title as the name of a .md file. An extension this module adds is not doubled; `notes.txt`
 * becomes `notes.txt.md`.
 */
export function markdownFilename(title: string | null | undefined): string {
  return `${safeFilenameBase(stripOwnExtension((title ?? "").trim()))}.md`;
}

/**
 * Download `markdown` as a file. Returns whether the download STARTED: `false` on the server,
 * without a body, or when the browser refuses.
 *
 * Pass the page's TITLE, not a file name. `container` is for a page inside a shadow root.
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
    // Later: a browser may still need the URL right after the click. In `finally`, so that a
    // blocked click does not leak it.
    deferOnce(REVOKE_OBJECT_URL_MS, () => URL.revokeObjectURL(url));
  }
}
