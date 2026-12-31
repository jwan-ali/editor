// From an element to the caret. An action on a link or an image means the element under the bubble,
// not the caret, so the caret is placed on it first.

import type { Editor } from "@tiptap/core";
import { reportDegradation } from "./state/defer.js";

/**
 * The focus command, and the one place that says whether it scrolls: a command the user asked for
 * shows them the caret, and handing the caret back (`false`) does not. See
 * docs/details/editor-focus.md §The three focus policies.
 */
export function focusedChain(editor: Editor, scrollIntoView = true): ReturnType<Editor["chain"]> {
  return editor.chain().focus(undefined, { scrollIntoView });
}

/**
 * A chain that focuses only an editor that still has the focus: an upload that finishes late must
 * not pull the user back. A double without `isFocused` counts as focused.
 */
export function focusedChainIfFocused(editor: Editor): ReturnType<Editor["chain"]> {
  if (editor.isFocused === false) return editor.chain();
  return focusedChain(editor);
}

/** The position of `el` in the document, or null when it is detached. */
function posOfElement(editor: Editor, el: HTMLElement): number | null {
  try {
    return editor.view.posAtDOM(el, 0);
  } catch {
    return null;
  }
}

/** The end of the document, or `undefined` when it cannot be read. */
function docSize(editor: Editor): number | undefined {
  try {
    const size = (editor.state.doc as { content?: { size?: number } }).content?.size;
    return typeof size === "number" ? size : undefined;
  } catch (error) {
    // A test double, or an editor mid-teardown. A missing bound is not a
    // reason to refuse the action, so this degrades to "no check".
    reportDegradation("could not read the document size.", error);
    return undefined;
  }
}

/** Is `pos` inside the document? An unknown size is no reason to refuse. */
function positionInDoc(size: number | undefined, pos: number): boolean {
  return size === undefined || (pos >= 0 && pos <= size);
}

/**
 * `pos`, or the first text position after it. `posAtDOM` of a table cell is BEFORE its paragraph,
 * where a text cursor cannot stand.
 */
function textPosition(editor: Editor, pos: number): number {
  // Optional for the reason `docSize` gives: a test double may have no document.
  const $pos = (editor.state as Editor["state"] | undefined)?.doc?.resolve?.(pos);
  if (!$pos || $pos.parent.inlineContent) return pos;
  let found: number | null = null;
  $pos.parent.descendants((node, offset) => {
    if (found !== null) return false;
    const at = $pos.start() + offset;
    if (node.inlineContent && at >= pos) found = at + 1;
    return !node.inlineContent;
  });
  return found ?? pos;
}

export const selectElement = (editor: Editor, el: HTMLElement, warn = true): boolean => {
  // The anchor can detach between the bubble opening and the click. `warn: false` for a caller that
  // expects it.
  const pos = posOfElement(editor, el);
  if (pos === null) {
    if (warn) reportDegradation("context-menu anchor detached — action skipped.");
    return false;
  }
  if (!positionInDoc(docSize(editor), pos)) return false;
  try {
    return focusedChain(editor).setTextSelection(textPosition(editor, pos)).run() !== false;
  } catch (error) {
    reportDegradation("caret placement failed.", error);
    return false;
  }
};

/**
 * Select the image at `el`. A leaf node reports its position one step after its start, hence the
 * second try.
 */
export const selectImageElement = (
  editor: Editor,
  el: HTMLElement,
  warn = true,
  takeFocus = true,
): boolean => {
  const pos0 = posOfElement(editor, el);
  if (pos0 === null) {
    if (warn) reportDegradation("context-menu image anchor detached — action skipped.");
    return false;
  }
  try {
    let pos = pos0;
    let node = editor.state.doc.nodeAt(pos);
    if (!node || node.type.name !== "image") {
      pos += 1;
      node = editor.state.doc.nodeAt(pos);
    }
    if (!node || node.type.name !== "image") return false;
    if (!positionInDoc(docSize(editor), pos)) return false;
    const chain = takeFocus ? focusedChain(editor) : editor.chain();
    return chain.setNodeSelection(pos).run() !== false;
  } catch (error) {
    reportDegradation("image selection failed.", error);
    return false;
  }
};

/** Delete the image at `el`. Returns whether one was deleted. */
export const deleteImageAtElement = (editor: Editor, el: HTMLElement): boolean => {
  // `warn: false`: one fault, one line.
  if (!selectImageElement(editor, el, false)) {
    reportDegradation("image anchor unavailable — action skipped.");
    return false;
  }
  try {
    return editor.chain().deleteSelection().run() !== false;
  } catch (error) {
    reportDegradation("image deletion failed.", error);
    return false;
  }
};
