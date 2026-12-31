// Where the focus goes when a floating surface opens and closes. See docs/details/editor-focus.md.
//
// A panel takes the focus on open only when it was opened from the keyboard, or has it already.
// After a click it stays on the trigger.

import { claimEscape } from "@ja/ui";
import type { Editor } from "@tiptap/core";
import { composedActiveElement, isDetached } from "./dom.js";
import { focusedChain } from "./selection-commands.js";
import { isComposing } from "./roving.js";
import { fireAndForget, reportDegradation } from "./state/defer.js";

/** Selectors already reported as matching nothing — one report per selector, not
 * one per panel open. */
const reportedMisses = new Set<string>();

export function focusPanelOnOpen(
  rootEl: HTMLElement | null,
  triggerEl: HTMLElement | null,
  selector: string,
): boolean {
  if (!rootEl || typeof document === "undefined") return false;
  let target: HTMLElement | null;
  try {
    target = rootEl.querySelector<HTMLElement>(selector);
  } catch (error) {
    // Reported: a misspelled selector leaves the panel without focus for good.
    reportDegradation(`panel focus selector is invalid — no focus moved. ${selector}`, error);
    return false;
  }
  if (!target) {
    // The same for a valid one that matches nothing, unless the panel is empty. Once per selector.
    if (rootEl.childElementCount > 0 && !reportedMisses.has(selector)) {
      reportedMisses.add(selector);
      reportDegradation(`panel focus selector matched nothing — no focus moved. ${selector}`);
    }
    return false;
  }
  if (target.hasAttribute("disabled")) {
    // The first enabled one, when the preferred row is disabled.
    const fallback = [...rootEl.querySelectorAll<HTMLElement>(selector)].find(
      (el) => !el.hasAttribute("disabled"),
    );
    if (!fallback) return false;
    target = fallback;
  }
  if (isDetached(target)) return false;
  const active = composedActiveElement();
  if (active && rootEl.contains(active)) {
    target.focus();
    return true;
  }
  try {
    if (triggerEl && triggerEl === active && triggerEl.matches(":focus-visible")) {
      target.focus();
      return true;
    }
  } catch {
    // An engine that does not know `:focus-visible` throws here: the mouse-open path keeps the
    // focus on the trigger.
  }
  return false;
}

/**
 * Put the caret back NOW, without scrolling to it. For a close from inside the surface: {@link
 * deferDocumentRefocus} would find the pressed button still there and stand down. See
 * docs/details/editor-focus.md §The seam: focusEditor and deferDocumentRefocus.
 */
export function focusEditor(editor: Editor | null | undefined): boolean {
  const target = liveEditor(editor);
  if (!target) return false;
  try {
    focusedChain(target, false).run();
    return true;
  } catch {
    // Destroyed between the check and the call — nothing to do.
    return false;
  }
}

/**
 * Put the caret back after a surface closes, unless the user has moved the focus or another surface
 * is open. One microtask late, so that a press or a Tab lands first. `getOccupied` is the caller's:
 * an open PANEL must not stop a bubble's reclaim, and a bubble that opened again must. Asked now and
 * on the microtask. See docs/details/editor-focus.md §Focus reclaim.
 */
export function deferDocumentRefocus(opts: {
  getEditor: () => Editor | null;
  /** What holds the slot this surface competes for. */
  getOccupied?: () => string | null | undefined;
}): void {
  if (opts.getOccupied?.()) return;
  const target = opts.getEditor();
  if (!target) return;
  fireAndForget(
    Promise.resolve().then(() => {
      if (opts.getOccupied?.()) return;
      // Against the editor of the moment it was scheduled: a new one must not take the caret for a
      // surface that belonged to the old.
      if (!isSameLiveEditor(opts.getEditor, target)) return;
      const active = composedActiveElement() as HTMLElement | null;
      // The focus is somewhere real, and the user put it there. It is lost only on the body or on
      // an element that is gone.
      if (active && active !== document.body && active.isConnected) return;
      focusEditor(target);
    }),
  );
}

/**
 * Closes a form on Escape, and keeps the key from the panel around it. `close` is a thunk, so that
 * a callback the parent has swapped is the one that runs.
 */
export function escapeToClose(close: () => void): (e: KeyboardEvent) => void {
  return (e) => {
    if (e.key !== "Escape") return;
    // Escape is the IME's cancel-candidate key, and the form has text fields. Closing the form mid-composition throws
    // away the word being typed — see `isComposing`.
    if (isComposing(e)) return;
    e.preventDefault();
    e.stopPropagation();
    claimEscape(e);
    close();
  };
}

/**
 * Is `e` still the editor the host points at, and alive? After a failed load, Retry builds another.
 * See docs/details/editor-focus.md §Liveness.
 */
export function isSameLiveEditor(getEditor: () => Editor | null, e: Editor | null): boolean {
  return !!e && !e.isDestroyed && getEditor() === e;
}

/**
 * The editor, or `null` when there is none to talk to. For one captured earlier, use {@link
 * isSameLiveEditor}.
 */
export function liveEditor(editor: Editor | null | undefined): Editor | null {
  return editor && !editor.isDestroyed ? editor : null;
}

/**
 * What a floating surface needs of the editor: read it, and put the caret back. A GETTER in,
 * because the instance changes. See docs/details/editor-focus.md §Reactivity: the accessor a
 * surface hands over.
 */
export function makeEditorSeam(getEditor: () => Editor | null): {
  activeEditor: () => Editor | null;
  focusDocument: () => void;
} {
  const activeEditor = () => liveEditor(getEditor());
  return { activeEditor, focusDocument: () => focusEditor(activeEditor()) };
}
