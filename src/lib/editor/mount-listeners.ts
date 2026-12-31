// The DOM listeners of a mounted editor, which depend on its mode.

import { claimEscape } from "@ja/ui";
import type { Editor } from "@tiptap/core";
import { CODE_LANG_MENU_CLASS, EDITOR_OWNER_ATTR } from "./constants";
import { composedElementFromEvent } from "./dom";
import { closestEditorWrap } from "./editor-dom";
import type { EditorInstanceDeps, EditorMode } from "./mount-deps.js";
import {
  claimReadonlyOwner,
  createEditorKeydown,
  inTextField,
  isModCombo,
  releaseReadonlyOwner,
} from "./mount-keyboard.js";

type ModeListenerParts = {
  deps: EditorInstanceDeps;
  editor: Editor;
  /** The id on this editor's own DOM; `null` when it could not be written. */
  ownerId: string | null;
  /** Deliver a waiting `onchange` now. */
  flush: () => void;
};

export function createModeListeners({ deps, editor, ownerId, flush }: ModeListenerParts) {
  const { bubble, containerEl, find, panel, wrapEl } = deps;

  function openFindBar() {
    // The toolbar trigger anchors edit mode; wrapEl covers readonly (no
    // trigger) and the degenerate null — an unanchored panel would render
    // at the viewport default instead of near the editor.
    find.open(deps.getReadonly() ? wrapEl : (panel.getTrigger("find") ?? wrapEl));
  }

  // One signal for all of them, because they depend on the mode and are replaced as a set.
  let listeners: AbortController | null = null;
  const bind = (mode: EditorMode) => {
    listeners?.abort();
    listeners = new AbortController();
    const { signal } = listeners;
    const readonly = deps.getReadonly();
    if (!readonly) releaseReadonlyOwner(editor);
    if (!readonly) {
      // A file dropped on the editor's chrome would open in the browser and leave the page.
      const refuseFiles = (e: DragEvent) => {
        if (e.defaultPrevented || !e.dataTransfer?.types.includes("Files")) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "none";
      };
      wrapEl?.addEventListener("dragover", refuseFiles as EventListener, { signal });
    }
    if (mode === "disabled") return;
    // Read-only, the keys work from anywhere on the page. While editing, the wrapper covers the
    // toolbar, the panels and the text.
    const keydownTarget: Document | HTMLDivElement = readonly
      ? document
      : ((wrapEl ?? containerEl) as HTMLDivElement);
    // The keydown handler, built from the named set. The factory is
    // module-level, so the five bindings it owns are readable on their own
    // rather than as the interior of this function — and it is built HERE,
    // after the instance exists, because it reads the editor.
    const editorKeydown = createEditorKeydown({
      deps,
      editor,
      bubble,
      panel,
      readonly,
      containerEl,
      wrapEl,
      openFindBar,
    });
    keydownTarget.addEventListener("keydown", editorKeydown as EventListener, { signal });
    if (!readonly) {
      const flushWhenHidden = () => {
        if (document.visibilityState === "hidden") flush();
      };
      document.addEventListener("visibilitychange", flushWhenHidden, { signal });
      window.addEventListener("pagehide", flush, { signal });
    }
    // `const` inside the `if`, not a `let` outside it: the signal owns the
    // removal.
    if (readonly) {
      const rememberReadonlyOwner = (event: Event) => {
        if (closestEditorWrap(composedElementFromEvent(event)) === wrapEl) {
          claimReadonlyOwner(editor);
        }
      };
      document.addEventListener("pointerdown", rememberReadonlyOwner, { capture: true, signal });
      document.addEventListener("focusin", rememberReadonlyOwner, { capture: true, signal });
      const claimReadonlyEscape = (e: KeyboardEvent) => {
        if (e.key !== "Escape" || !(panel.openMenu || bubble.current)) return;
        const t = composedElementFromEvent(e);
        if (t && containerEl?.contains(t)) claimEscape(e);
      };
      document.addEventListener("keydown", claimReadonlyEscape, { capture: true, signal });
    }
    // The language menu sits on the body, outside the wrapper: this lets Ctrl+F in it open the find
    // bar. Only when the editor could mark the menu as its own, since the read below refuses an
    // unmarked one.
    if (!readonly && ownerId !== null) {
      const portalKeydown = (e: KeyboardEvent) => {
        if (!isModCombo(e, "f")) return;
        const t = composedElementFromEvent(e);
        const menu = t?.closest?.(`.${CODE_LANG_MENU_CLASS}`) as HTMLElement | null;
        if (!menu) return;
        const owner = menu.getAttribute(EDITOR_OWNER_ATTR);
        // An unmarked menu belongs to nobody. Otherwise two editors would both open their find bar.
        if (owner !== ownerId) return;
        if (inTextField(t)) return;
        e.preventDefault();
        e.stopPropagation();
        openFindBar();
      };
      document.addEventListener("keydown", portalKeydown as EventListener, {
        capture: true,
        signal,
      });
    }
  };

  return {
    /** Replace the listeners with those of `mode`. */
    bind,
    release() {
      // Synchronous and idempotent, and it cannot miss a listener the way a hand-written
      // removal can.
      listeners?.abort();
      releaseReadonlyOwner(editor);
    },
  };
}
