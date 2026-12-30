import type { Editor } from "@tiptap/core";
import { FIND_SEED_MAX_CHARS, SEED_POSITIONS_PER_CHAR } from "./constants.js";

/**
 * The selected text, to seed a form with: `""` for a range too wide to be worth
 * reading. The bound is on the RANGE, so select-all in a large document builds
 * no string. Positions are not characters, hence the factor.
 */
export function boundedSelectionText(editor: Editor): string {
  const { from, to, empty } = editor.state.selection;
  if (empty || to - from > FIND_SEED_MAX_CHARS * SEED_POSITIONS_PER_CHAR) return "";
  return editor.state.doc.textBetween(from, to, " ");
}
