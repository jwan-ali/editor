// Escape, then Tab or Shift+Tab, takes focus out of the document. Without it Tab never leaves a
// code block or a table, where it indents or moves between cells (WCAG 2.1.2).
import { claimEscape } from "@ja/ui";
import type { EditorState } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { isComposing } from "./roving";

/** Whether Tab is the document's own here: every further press stays inside. */
function tabStaysInside(state: EditorState): boolean {
  const { $from } = state.selection;
  for (let depth = $from.depth; depth > 0; depth--) {
    const { spec } = $from.node(depth).type;
    if (spec.code || spec.tableRole) return true;
  }
  return false;
}

/** `onStuck` says whether the last key was a Tab the text kept where Tab never leaves it. */
export function createTabExit(onStuck: (stuck: boolean) => void = () => {}) {
  let armed = false;
  return {
    /** `true` keeps the key from ProseMirror, so the browser moves focus. */
    keydown(view: EditorView, event: KeyboardEvent): boolean {
      // Shift is half of Shift+Tab, and a composing input method owns its keys.
      if (event.key === "Shift" || isComposing(event)) return false;
      const wasArmed = armed;
      armed = event.key === "Escape";
      const inText = event.target === view.dom;
      const plain = !event.ctrlKey && !event.metaKey && !event.altKey;
      onStuck(
        event.key === "Tab" &&
          inText &&
          plain &&
          !wasArmed &&
          view.editable &&
          tabStaysInside(view.state),
      );
      if (event.key === "Tab") {
        // A control inside the document (a code block's frame, a task's box) has its own Tab:
        // the caret's keymap would indent or add rows while focus sat there.
        return !inText || (wasArmed && plain);
      }
      // Claimed once, so a kit dialog around the editor stays open for this press and
      // closes on the next.
      if (armed && !wasArmed && view.editable && tabStaysInside(view.state)) claimEscape(event);
      return false;
    },
    /** A press or a blur ends the sequence. */
    reset(): void {
      armed = false;
      onStuck(false);
    },
  };
}
