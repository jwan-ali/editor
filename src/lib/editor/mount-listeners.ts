// The DOM listeners of a mounted editor, which depend on its mode.

import { claimEscape } from "@ja/ui";
import type { Editor } from "@tiptap/core";
import { CODE_LANG_MENU_CLASS, EDITOR_OWNER_ATTR } from "./constants";
import { closestEditorWrap, composedElementFromEvent } from "./menu-dom";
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

  // The listeners depend on the mode, so `sync` replaces them as a set.
  // ONE `AbortController` for the set. A hand-written add/remove pair has to
  // repeat an option verbatim: `pointerdown`/`focusin` on `document` and the
  // portal `keydown` are all capture-phase, so `true` appears in the add AND in
  // the remove for each. A signal makes the two halves the same statement.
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
    // Readonly shortcuts must work wherever focus sits → document; while
    // editing, the wrapper covers the toolbar + panels + document (the
    // container alone misses toolbar/panel focus). Union-typed target loses
    // the mapped `keydown` overload, hence the EventListener casts.
    // containerEl is defined here: the !containerEl early-return above guards it.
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
        if (e.key !== "Escape" || !(panel.openMenu || bubble.contextMenu)) return;
        const t = composedElementFromEvent(e);
        if (t && containerEl?.contains(t)) claimEscape(e);
      };
      document.addEventListener("keydown", claimReadonlyEscape, { capture: true, signal });
    }
    // Body-portalled surfaces (the code-block language menu renders at
    // document.body, outside the wrapper) never see the wrapper listener.
    // The slash popup keeps DOM focus in the editor so it is already covered;
    // this bridge covers the language menu only: Ctrl+F there re-opens the
    // editor find instead of falling through to browser find. Escape stays
    // owned by the menu itself (its shared floating-menu contract refocuses
    // the trigger); edit mode is the only mode with the menu, so readonly
    // (document-bound above) needs no bridge. Removed on teardown below.
    // `const` inside the `if`, for the same reason as `rememberReadonlyOwner`
    // above: the signal owns the removal.
    //
    // `ownerId` is part of the guard because whether the stamp LANDED
    // decides whether this bridge can work at all: an editor that could not stamp
    // would install a document listener whose every invocation is a guaranteed
    // no-op, since the read below fails closed. Best-effort at the write,
    // fail-closed at the read.
    if (!readonly && ownerId !== null) {
      const portalKeydown = (e: KeyboardEvent) => {
        if (!isModCombo(e, "f")) return;
        const t = composedElementFromEvent(e);
        const menu = t?.closest?.(`.${CODE_LANG_MENU_CLASS}`) as HTMLElement | null;
        if (!menu) return;
        const owner = menu.getAttribute(EDITOR_OWNER_ATTR);
        // FAIL CLOSED, and the asymmetry with the write above is the whole
        // point. The stamp is best-effort (`stampOwner`), so "the attribute is
        // absent" is a reachable state with two very different meanings: this
        // editor never stamped (the attribute is missing because nothing wrote
        // it) or SOME OTHER editor stamped and the value did not survive.
        // Failing open would let every mounted editor's bridge claim Ctrl+F
        // from that menu, so two editors on one page both opened a find bar.
        //
        // The cost of failing closed here is the mirror image and much cheaper:
        // an editor that could not stamp simply does not bridge Ctrl+F out of a
        // portalled menu. The user gets the browser's own find, and nothing
        // happens twice.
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
