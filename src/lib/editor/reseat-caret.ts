// Chrome types at the old spot after a block lands above the caret's own block, although the
// selection it reports is right. Setting that selection again refreshes it.

import type { Editor } from "@tiptap/core";

/** Call after a transaction that changed the document. */
export function reseatCaret(editor: Editor): void {
  const { doc, selection } = editor.state ?? {};
  if (!selection) return;
  const { $head, empty } = selection;
  if (!empty || $head.depth === 0 || $head.parentOffset > 0) return;
  // Only under an image or a divider.
  if (!doc.resolve($head.before()).nodeBefore?.isAtom) return;
  const { view } = editor;
  if (!view.hasFocus() || view.composing) return;
  const native = (view.root as Document).getSelection();
  if (native?.isCollapsed && native.anchorNode)
    native.collapse(native.anchorNode, native.anchorOffset);
}
