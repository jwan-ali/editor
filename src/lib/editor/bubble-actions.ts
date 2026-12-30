// What the state of a bubble's button is: pressed, disabled and why, and which copy a flash belongs
// to. No runes and no browser here; what is reactive arrives as getters. See
// docs/details/editor-bubbles.md.

import type { Editor } from "@tiptap/core";
import type { MenuAction } from "./menu-actions";
import { actionHref, isRenderableHref } from "./link-url";
import { makeEditorSeam } from "./panel-focus";
import { headerAxisFor, mergeOrSplitEnabled } from "./table-commands";
import type { OpenBubble } from "./state/bubble-geometry";
import { runSignal } from "./run-signal.js";
import type { EditorMessages } from "./messages.js";

/** The fields of a menu action these predicates read. */
type ActionFacts = Pick<MenuAction, "id" | "pressed" | "needsSafeHref">;

/** The two axes a header toggle can report on — `headerAxisFor`'s answer. */
type HeaderAxis = "row" | "column";

/**
 * Does this action's state come from the EDITOR? It then changes with the caret, which Svelte does
 * not see, and its reader has to follow `caretTick`. Asked per action and not per target: a host
 * can put `bold` in the link menu.
 */
export function isEditorReadingAction(action: ActionFacts): boolean {
  return (
    headerAxisFor(action.id) !== null ||
    typeof action.pressed === "function" ||
    action.id === "mergeOrSplit"
  );
}

export function createBubbleActionPredicates(opts: {
  /** Checked here for being alive, so any accessor will do. */
  getEditor: () => Editor | null;
  messages: Readonly<EditorMessages>;
  /**
   * The header toggles' state, or `null` for a bubble without them. A getter, or it would go stale.
   */
  getHeaderState: () => Partial<Record<HeaderAxis, boolean>> | null;
  /** `''` is a target without a URL, which is not the same as an unsafe one. */
  getTargetUrl: () => string;
  /** Together, because the flash compares them as a pair. */
  getAnchor: () => { linkHref: string; menu: OpenBubble | null };
}) {
  // The one liveness-wrapped read every predicate below uses. See `getEditor`'s
  // note for why the check lives here rather than being the caller's job.
  const { activeEditor } = makeEditorSeam(opts.getEditor);

  /** Once per URL: it is asked per button on every caret move. */
  let hrefGate: { url: string; safe: boolean } | null = null;
  function hrefSafe(url: string): boolean {
    if (hrefGate?.url !== url) hrefGate = { url, safe: url === "" || isRenderableHref(url) };
    return hrefGate.safe;
  }

  /**
   * `aria-pressed`, or `undefined` for an action that is no toggle. The header toggles first, since
   * they read the table and not the caret.
   */
  function pressed(action: ActionFacts): boolean | undefined {
    const axis = headerAxisFor(action.id);
    if (axis) return opts.getHeaderState()?.[axis];
    if (typeof action.pressed !== "function") return undefined;
    // A destroyed editor, or a host's predicate that throws, reads as not pressed.
    try {
      const editor = activeEditor();
      const { menu, linkHref } = opts.getAnchor();
      if (!editor) return false;
      const type = menu?.type ?? "text";
      const href = actionHref(type === "link" ? linkHref || menu?.href : menu?.href);
      const signal = runSignal(editor);
      return action.pressed({ editor, type, el: menu?.el, href, src: menu?.src, signal }) === true;
    } catch {
      return false;
    }
  }

  /**
   * Whether the button is disabled: one answer for the attribute, the tip and the click. An unsafe
   * URL disables what opens it and also what copies it, and merge-or-split is disabled where it
   * would do nothing.
   */
  function disabled(action: ActionFacts): boolean {
    const url = opts.getTargetUrl();
    if (action.needsSafeHref) return !hrefSafe(url);
    if (action.id !== "mergeOrSplit") return false;
    try {
      const editor = activeEditor();
      return !editor || !mergeOrSplitEnabled(editor);
    } catch {
      // A destroyed editor has nothing to merge.
      return true;
    }
  }

  /**
   * Why it is disabled. For the TIP and never the name: "Open — unsafe link" would break voice
   * control. See docs/details/editor-accessibility.md.
   */
  function disabledReason(action: ActionFacts): string | null {
    // No url at all was never gated, so there is nothing to explain.
    if (action.needsSafeHref) return opts.getTargetUrl() === "" ? null : opts.messages.unsafeLink;
    if (action.id === "mergeOrSplit") return opts.messages.mergeSplitUnavailable;
    return null;
  }

  /**
   * Which target a copy belongs to, so that a late flash does not confirm another one: its URL,
   * else the range of its selection. The range the target was opened with, because the caret may
   * have moved on since.
   */
  function anchorExtra(anchor?: OpenBubble | null): string {
    const { linkHref, menu } = opts.getAnchor();
    const target = anchor === undefined ? menu : anchor;
    if (!target) return "";
    if (target.type === "link") return linkHref || target.href || "";
    if (target.src) return target.src;
    if (target.selFrom !== undefined && target.selTo !== undefined)
      return `${target.selFrom}:${target.selTo}`;
    try {
      const sel = activeEditor()?.state.selection;
      return sel ? `${sel.from}:${sel.to}` : target.type;
    } catch {
      // A destroyed editor has no selection.
      return target.type;
    }
  }

  /** Every per-action answer at once, from ONE `disabled` call: a surface renders a row from this,
   * and the click guard asks `disabled` alone. */
  function state(action: ActionFacts) {
    const off = disabled(action);
    return {
      pressed: pressed(action),
      disabled: off,
      reason: off ? disabledReason(action) : null,
    };
  }

  return { pressed, disabled, state, anchorExtra };
}
