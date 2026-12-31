// What a user does with a link: open it, and apply the link form.

import type { Editor, JSONContent } from "@tiptap/core";
import { isRenderableHref, safeHrefOrNull } from "./link-url.js";
import { clickTransientAnchor } from "./editor-dom.js";
import { focusedChain } from "./selection-commands.js";
import { reportDegradation } from "./state/defer.js";

/**
 * Open `url` in a new tab, unless it is unsafe. Inside a shadow root, pass the container for the
 * anchor.
 */
export function openInNewTab(
  url: string | null | undefined,
  container?: HTMLElement | DocumentFragment | null,
): void {
  if (!url || !isRenderableHref(url)) return;
  if (typeof document === "undefined") return;
  const a = document.createElement("a");
  a.href = url;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  clickTransientAnchor(a, container);
}

/** For comparing display texts, never for storing one. */
function collapseWS(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

/**
 * Apply the link dialog's text and URL:
 *
 * - no URL: remove the link;
 * - a caret outside a link: INSERT linked text. `setLink` there would link everything typed next;
 * - a changed text: replace the selection, or the whole link the caret is in;
 * - otherwise: set the link on what is there.
 */
export function applyLink(
  editor: Editor,
  rawUrl: string | null | undefined,
  rawText: string | null | undefined,
): "applied" | "removed" | "failed" {
  // An empty field and a refused URL alike.
  const removeLink = (): "removed" | "failed" =>
    focusedChain(editor).extendMarkRange("link").unsetLink().run() === false ? "failed" : "removed";
  // `insertContent` bypasses tiptap's own filter, so this is the gate.
  const url = safeHrefOrNull(rawUrl);
  if (!url) return removeLink();
  const text = rawText?.trim() ?? "";
  const sel = editor.state.selection;
  const inLink = editor.isActive("link");
  if (sel.empty && !inLink) {
    const display = text || url;
    return focusedChain(editor)
      .insertContent({
        type: "text",
        text: display,
        marks: [{ type: "link", attrs: { href: url } }],
      })
      .run() === false
      ? "failed"
      : "applied";
  }
  // Compared without regard to whitespace: `textBetween` joins blocks with spaces, and the dialog
  // holds line breaks.
  if (text) {
    // A caret in a link targets ALL of it. Compared as "", the label would lose its formatting.
    if (sel.empty && focusedChain(editor).extendMarkRange("link").run() === false) return "failed";
    const target = editor.state.selection;
    let current = "";
    if (!target.empty) {
      try {
        current = editor.state.doc.textBetween(target.from, target.to, " ");
      } catch (error) {
        // Reported, because it changes what is written: "text unchanged" sets the link instead of
        // replacing the text.
        reportDegradation("could not read the selection text while applying a link.", error);
        current = "";
      }
    }
    if (collapseWS(text) !== collapseWS(current)) {
      if (focusedChain(editor).extendMarkRange("link").run() === false) return "failed";
      const { from, to } = editor.state.selection;
      const content: JSONContent = {
        type: "text",
        text,
        marks: [{ type: "link", attrs: { href: url } }],
      };
      const inserted =
        from === to
          ? focusedChain(editor).insertContent(content).run()
          : focusedChain(editor).insertContentAt({ from, to }, content).run();
      return inserted === false ? "failed" : "applied";
    }
  }
  const chain = focusedChain(editor).extendMarkRange("link").setLink({ href: url });
  // Extending selected the link; a caret goes back where it was.
  return (sel.empty ? chain.setTextSelection(sel.from) : chain).run() === false
    ? "failed"
    : "applied";
}
