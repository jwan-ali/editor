// Where the bubble is, and whether two of them are the same one.
// See docs/details/editor-bubbles.md §Two identities.

import type { Editor } from "@tiptap/core";
import type { BubbleTargetType } from "../menu-config";
import {
  CONTEXT_MENU_FLIP_PX,
  flipAboveBelow,
  rectMidX,
  REPOSITION_EPSILON_PX,
} from "../placement";

export type OpenBubble = {
  type: BubbleTargetType;
  x: number;
  y: number;
  below: boolean;
  /** The link or image; the editor's container for a text selection. */
  el: HTMLElement;
  href?: string;
  src?: string;
  /** The selection it was placed for. Unset on a link or image. */
  selFrom?: number;
  selTo?: number;
  /** Opened on request in a table (`Alt+Shift+T`, the ContextMenu key): the table actions alone. */
  tableMenu?: boolean;
};

type Box = { top: number; bottom: number; left: number; right: number };
type SelectionGeometry = { box: Box; from: number; to: number };

/** The same anchor. Not its position: the bubble moves with the page and stays the same one. */
export function sameTarget(
  a: Pick<OpenBubble, "type" | "el"> | null | undefined,
  b: Pick<OpenBubble, "type" | "el"> | null | undefined,
): boolean {
  return Boolean(a && b && a.type === b.type && a.el === b.el);
}

/** The same in every field that is rendered, so replacing it would change nothing. The range is
 * one of them: the mark buttons are read again when the selection changes. */
export function sameBubble(a: OpenBubble | null, b: OpenBubble): boolean {
  if (!a || !sameTarget(a, b)) return false;
  const fields = ["x", "y", "below", "href", "src", "selFrom", "selTo", "tableMenu"] as const;
  return fields.every((field) => a[field] === b[field]);
}

/** Moved far enough to render again: a scroll reports many sub-pixel steps. */
export function hasMoved(from: OpenBubble, to: OpenBubble): boolean {
  return (
    Math.abs(to.x - from.x) > REPOSITION_EPSILON_PX ||
    Math.abs(to.y - from.y) > REPOSITION_EPSILON_PX ||
    to.below !== from.below
  );
}

/** Reads the layout twice, so a caller that needs it for two answers reads it once. `null` when
 * the view is gone. */
export function readSelectionGeometry(editor: Editor): SelectionGeometry | null {
  try {
    const { from, to } = editor.state.selection;
    const start = editor.view.coordsAtPos(from);
    const end = editor.view.coordsAtPos(to);
    return {
      box: {
        top: Math.min(start.top, end.top),
        bottom: Math.max(start.bottom, end.bottom),
        left: Math.min(start.left, end.left),
        right: Math.max(start.right, end.right),
      },
      from,
      to,
    };
  } catch {
    return null; // a view torn down between the frame and this read
  }
}

/** The bubble centred on `box`: below it when there is no room above. */
export function placeAt<T extends Omit<OpenBubble, "x" | "y" | "below">>(
  box: Box,
  bubble: T,
): T & Pick<OpenBubble, "x" | "y" | "below"> {
  return { ...bubble, x: rectMidX(box), ...flipAboveBelow(box, CONTEXT_MENU_FLIP_PX) };
}
