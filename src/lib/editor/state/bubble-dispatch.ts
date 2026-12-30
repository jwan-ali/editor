// What a press on one of the bubble's buttons does.

import type { Editor } from "@tiptap/core";
import { runContextAction, settleActionResult } from "../actions";
import { FIND_SEED_MAX_CHARS, SEED_POSITIONS_PER_CHAR } from "../constants";
import { actionHref } from "../link-url";
import {
  actionAllowedInReadonly,
  contextActionFailedMessage,
  lookupContextAction,
  type MenuAction,
} from "../menu-actions";
import { isSameLiveEditor, liveEditor } from "../panel-focus";
import { runSignal } from "../run-signal";
import { warnOnce } from "../warn-once";
import { sameTarget, type OpenBubble } from "./bubble-geometry";
import { fireAndForget, reportDegradation } from "./defer";
import type { ImageAltFormState } from "./image-alt-form.svelte";
import type { LinkFormState } from "./link-form.svelte";

export function createBubbleDispatch(opts: {
  getEditor: () => Editor | null;
  getReadonly: () => boolean;
  getCurrent: () => OpenBubble | null;
  close: () => void;
  /** Drops the hover's pending open and close, for a form that takes the bubble over. */
  cancelHover: () => void;
  link: LinkFormState;
  imageAlt: ImageAltFormState;
}) {
  const { link, imageAlt } = opts;

  /** Opens the link form for the link the bubble is on. */
  function editLink(editor: Editor, bubble: OpenBubble): boolean {
    // Caret first, because the form reads the selection. One position in: at the link's start the
    // caret is outside it, and Apply would insert a second link.
    try {
      const pos = editor.view.posAtDOM(bubble.el, 0);
      // Without `focus()`, which lands a frame later and would take focus from the form.
      const moved = editor
        .chain()
        .setTextSelection(pos + 1)
        .run();
      if (typeof pos !== "number" || moved === false) return false;
    } catch {
      return false; // the link or the editor is gone
    }
    opts.cancelHover();
    fireAndForget(
      link.openLinkForm(bubble.href ?? "", "accumulate").then((opened) => {
        // Only while the form is still this link's, in this editor: another surface or a rebuilt
        // editor may own it by now.
        if (!opened || !link.open) return;
        if (!sameTarget(opts.getCurrent(), { type: "link", el: bubble.el })) return;
        if (!isSameLiveEditor(opts.getEditor, editor)) return;
        const href = link.markHref(editor);
        if (href) {
          link.setMirrorHref(href);
          if (!link.url) link.url = href;
        }
        // Whole or not at all: Apply writes a changed text back, so a shortened one would cut the
        // link. Empty means "keep the text".
        const text = (bubble.el.textContent ?? "").trim();
        const fits = text.length <= FIND_SEED_MAX_CHARS * SEED_POSITIONS_PER_CHAR;
        if (fits && !link.text) link.text = text;
      }),
    );
    return true;
  }

  /** The button's own `run`, or the registry's for a built-in. `false` when there is none. */
  function dispatch(
    editor: Editor,
    action: MenuAction,
    ctx: Omit<Parameters<NonNullable<MenuAction["run"]>>[0], "editor" | "signal">,
    signal: AbortSignal,
  ): void | boolean | Promise<void | boolean> {
    if (action === lookupContextAction(action.id)) return runContextAction(editor, action.id, ctx);
    // A plain-JS host can leave `run` out, and a missing result would count as success.
    if (typeof action.run !== "function") {
      warnOnce(
        `unimplemented-action:${action.id}`,
        `Editor: context-menu action "${action.id}" has no run/hook/palette ` +
          `implementation, so pressing it did nothing.`,
      );
      return false;
    }
    if (editor.isEditable === false && !actionAllowedInReadonly(action)) return false;
    return action.run({ editor, ...ctx, signal });
  }

  /** Runs `action` on the open bubble and closes it, except after a copy, which is confirmed on
   * the button. Resolves to whether it worked. */
  return function runAction(action: MenuAction): boolean | Promise<boolean> {
    const bubble = opts.getCurrent();
    const editor = liveEditor(opts.getEditor());
    if (!bubble || !editor) return false;
    if (action.hook === "editImage") return imageAlt.openForm(editor, bubble);
    if (action.hook) {
      if (opts.getReadonly()) return false;
      if (action.hook === "editLink") return editLink(editor, bubble);
      fireAndForget(link.openLinkForm("", "replace"));
      return true;
    }
    const href =
      bubble.type === "link"
        ? link.syncHrefFromAnchor(bubble.el, bubble.href ?? link.href)
        : bubble.href;
    const ctx = { type: bubble.type, el: bubble.el, href: actionHref(href), src: bubble.src };
    const signal = runSignal(editor);
    let result: ReturnType<typeof dispatch>;
    try {
      result = dispatch(editor, action, ctx, signal);
    } catch (error) {
      reportDegradation(contextActionFailedMessage(action.id), error);
      return false;
    }
    const finish = (ok: boolean) => {
      const stillOpen = !signal.aborted && sameTarget(opts.getCurrent(), bubble);
      if (ok && action.copies !== true && stillOpen) opts.close();
      return ok;
    };
    return settleActionResult(action.id, result, finish, signal);
  };
}
