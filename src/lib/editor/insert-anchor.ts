// Where an uploaded image lands, and what happens to the caret.
// See docs/details/editor-upload.md §Where the image lands.

import { DEV } from "esm-env";
import type { Editor } from "@tiptap/core";
import type { EditorState, Transaction } from "@tiptap/pm/state";
import { focusedChainIfFocused } from "./selection-commands.js";

export type InsertAnchor = {
  /** Await before `insert`: loads what keeps the image its own undo step. */
  ready: Promise<void>;
  /** Insert at the anchor; a second call inserts after the first image. */
  insert: (attrs: { src: string; alt: string }) => boolean;
  release: () => void;
};

/** Take BEFORE the upload's first `await`: it records where the caret is now.
 * `target` is a drop point; without one the image goes to the caret. */
export function createInsertAnchor(editor: Editor, target?: number): InsertAnchor {
  /** Where the next image goes. */
  let at: number | null = null;
  /** The caret position that still counts as "has not moved". */
  let caret: number | null = null;
  try {
    const { from, empty } = editor.state.selection;
    const position = target ?? from;
    if (Number.isFinite(position)) {
      at = position;
      if (empty && from === position) caret = from;
    }
  } catch (error) {
    // A destroyed editor; `insert` then falls back to the selection at insert time.
    if (DEV) console.warn("Editor: could not capture the caret position for the upload.", error);
  }

  const remap = (position: number | null, transaction: Transaction) => {
    if (position === null) return null;
    const mapped = transaction.mapping.map(position, -1);
    return Number.isFinite(mapped) ? mapped : position;
  };
  const onTransaction = ({ transaction }: { transaction: Transaction }) => {
    at = remap(at, transaction);
    caret = remap(caret, transaction);
  };
  try {
    editor.on("transaction", onTransaction);
  } catch (error) {
    // Editor doubles have no event API. On a real editor the offset would go stale.
    if (DEV) console.warn("Editor: position remapping unavailable.", error);
  }

  // Dynamic: a static `@tiptap/*` value import would reach the eager barrel.
  let closeHistory: ((tr: EditorState["tr"]) => EditorState["tr"]) | null = null;
  const ready = import("@tiptap/pm/history").then(
    (history) => {
      closeHistory = history.closeHistory;
    },
    (error: unknown) => {
      if (DEV) console.warn("Editor: the image will share an undo step with typing.", error);
    },
  );

  /** Undo groups edits made close together, which would take typed text out with the image. */
  function closeUndoStep() {
    // Editor doubles have no transaction to mark.
    const tr = editor.state?.tr;
    if (tr && closeHistory) editor.view.dispatch(closeHistory(tr));
  }

  function insert(attrs: { src: string; alt: string }): boolean {
    closeUndoStep();
    const inserted = insertImage(attrs);
    if (inserted) closeUndoStep();
    return inserted;
  }

  function insertImage(attrs: { src: string; alt: string }): boolean {
    const chain = focusedChainIfFocused(editor);
    if (at === null) return chain.setImage(attrs).run() !== false;
    const position = Math.max(0, Math.min(at, editor.state.doc.content.size));
    const { empty, head } = editor.state.selection;
    const following = empty && head === caret;
    // Assigned after `run()`: the dispatch remaps `at` and `caret` on its way.
    let landed: { at: number; caret: number | null } | null = null;
    const inserted = chain
      .insertContentAt(
        { from: position, to: position },
        { type: "image", attrs },
        { updateSelection: false },
      )
      .command(({ tr, commands }) => {
        const end = imageEnd(tr, attrs.src);
        if (end === null) return true;
        landed = { at: end, caret: null };
        if (!following) return true;
        const $at = tr.before.resolve(position);
        // Between two images of a batch, the caret already heads the split-off text.
        const split = $at.parent.isTextblock
          ? $at.parentOffset < $at.parent.content.size
          : head === position + 1;
        const $end = tr.doc.resolve(end);
        const next = $end.nodeAfter;
        // Text is only typed into what the image split off, or into an empty line.
        if (!next?.isTextblock || (!split && next.content.size > 0)) {
          const paragraph = tr.doc.type.schema.nodes.paragraph!;
          if (!$end.parent.canReplaceWith($end.index(), $end.index(), paragraph)) return true;
          tr.insert(end, paragraph.create());
        }
        commands.setTextSelection(end + 1);
        landed.caret = end + 1;
        return true;
      })
      .run();
    if (inserted === false) return false;
    if (landed) ({ at, caret } = landed);
    return true;
  }

  return {
    ready,
    insert,
    release() {
      try {
        editor.off("transaction", onTransaction);
      } catch (error) {
        if (DEV) console.warn("Editor: could not release the transaction listener.", error);
      }
    },
  };
}

/** The position just past the image this transaction added. */
function imageEnd(tr: Transaction, src: string): number | null {
  let end: number | null = null;
  tr.mapping.maps.forEach((map, step) => {
    const rest = tr.mapping.slice(step + 1);
    map.forEach((_from, _to, from, to) => {
      tr.doc.nodesBetween(rest.map(from, -1), rest.map(to, 1), (node, position) => {
        if (node.type.name === "image" && node.attrs.src === src) end = position + node.nodeSize;
      });
    });
  });
  return end;
}
