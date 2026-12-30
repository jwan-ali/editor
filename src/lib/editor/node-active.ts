import type { Editor } from "@tiptap/core";

/**
 * Is the caret inside this node or mark? `false` for a missing or destroyed editor:
 * `isActive` reads ProseMirror state, so it throws once the instance is torn down, and a
 * coalesced refresh or an async continuation can land there.
 */
export function isNodeActive(editor: Editor | null | undefined, type: string): boolean {
  if (typeof editor?.isActive !== "function") return false;
  try {
    return editor.isActive(type);
  } catch {
    return false;
  }
}
