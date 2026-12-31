// The editor's own keydown listener, and which readonly editor owns page-chrome Ctrl+F.

import { claimEscape } from "@ja/ui";
import { DEV } from "esm-env";
import type { Editor } from "@tiptap/core";
import type { Node as ProseNode } from "@tiptap/pm/model";
import type { PanelState } from "./state/panel.svelte";
import type { BubbleState } from "./state/bubble.svelte";
import { fireAndForget } from "./state/defer";
import { CONTENTEDITABLE_SELECTOR, isComposing, TEXT_FIELD_SELECTOR } from "./roving";
import { liveEditor } from "./panel-focus";
import { asElement, composedElementFromEvent } from "./dom";
import {
  closestEditorWrap,
  enclosingModal,
  resolveBubbleTarget,
  type BubbleTarget,
} from "./editor-dom";
import { isNodeActive } from "./node-active";
import { mergeOrSplit } from "./table-commands";
import type { EditorInstanceDeps } from "./mount-deps.js";
import { pressBubbleTarget, PRESS_ANYWHERE } from "./mount-pointer.js";

/**
 * The READ-ONLY editor that answers Ctrl+F from the page around it. With two of them on a page, the
 * first to see one keeps it. Module state, because this is a question about the PAGE. Released at
 * teardown, and a destroyed owner does not count.
 */
let lastReadonlyEditor: Editor | null = null;

export function claimReadonlyOwner(editor: Editor): void {
  lastReadonlyEditor = editor;
}

export function releaseReadonlyOwner(editor: Editor): void {
  if (lastReadonlyEditor === editor) lastReadonlyEditor = null;
}

/**
 * The link or image under the caret, or `null`. A view that is torn down is reported in DEV,
 * because the browser's own menu is already gone by then; the caller opens the text menu instead.
 */
function bubbleTargetAtCaret(
  ed: Editor,
  containerEl: HTMLDivElement | undefined,
): BubbleTarget | null {
  try {
    // A selected image is a node selection, and `domAtPos` answers with its parent.
    const { from, node: selected } = ed.state.selection as { from: number; node?: ProseNode };
    const node =
      selected?.type.name === "image"
        ? (ed.view.nodeDOM(from) as Node)
        : ed.view.domAtPos(from).node;
    // Not `instanceof`, which fails for a node of another document.
    const element = asElement(node) ?? node.parentElement;
    return resolveBubbleTarget(element, containerEl);
  } catch (error) {
    if (DEV) {
      console.warn("Editor: could not resolve a context target at the caret.", error);
    }
    return null;
  }
}

/** `Alt+Shift+T`. macOS Option types a symbol in `key`, so there `code` answers. */
function isTableKey(e: KeyboardEvent): boolean {
  if (typeof e.key !== "string") return false;
  return (
    e.key.toLowerCase() === "t" || (e.code === "KeyT" && !e.ctrlKey && !/^[a-z]$/i.test(e.key))
  );
}

/**
 * Is the target in a text field? Pass the composed one: for a listener on the document, a target
 * inside a shadow root is the HOST.
 */
export function inTextField(target: Element | null | undefined): boolean {
  return Boolean(target?.closest?.(TEXT_FIELD_SELECTOR));
}

/** Cmd or Ctrl with `key`, and nothing else: with Shift or Alt it is another shortcut. */
export function isModCombo(e: KeyboardEvent, key: string): boolean {
  return (
    (e.metaKey || e.ctrlKey) &&
    !e.shiftKey &&
    !e.altKey &&
    // A synthetic event can come without a `key`.
    typeof e.key === "string" &&
    e.key.toLowerCase() === key
  );
}

type EditorKeydownCtx = {
  deps: EditorInstanceDeps;
  editor: Editor;
  bubble: BubbleState;
  panel: PanelState;
  readonly: boolean;
  containerEl: HTMLDivElement | undefined;
  wrapEl: HTMLDivElement | undefined;
  /** At the toolbar's button, or at the wrapper in readonly, which has no toolbar. */
  openFindBar: () => void;
};

/** `Shift+F10` is the Windows and Linux key for it; 3 is the numeric keypad. */
const isMenuKey = (e: KeyboardEvent): boolean =>
  e.key === "ContextMenu" || (e.key === "F10" && (e.shiftKey || e.location === 3));

const isMergeKey = (e: KeyboardEvent): boolean =>
  (e.metaKey || e.ctrlKey) && e.shiftKey && !e.altKey && e.key?.toLowerCase() === "m";

/**
 * The editor's own keys, besides ProseMirror's. When read-only it listens on the document, else on
 * the wrapper, which also holds the find bar and the forms. See docs/details/editor-keyboard.md
 * §`mount-keyboard.ts` keydown.
 */
export function createEditorKeydown(ctx: EditorKeydownCtx): (e: KeyboardEvent) => void {
  const { deps, editor, bubble, panel, readonly } = ctx;
  const editing = () => !readonly && editor.isEditable !== false;
  const inContent = (el: Element | null) => Boolean(el && ctx.containerEl?.contains(el));
  const isPageChrome = (target: Element | null) =>
    readonly && target !== null && !inContent(target);
  /** Someone else's text: a `contenteditable` that is not this editor's. */
  const inForeignText = (target: Element | null) => {
    const editable = target?.closest?.(CONTENTEDITABLE_SELECTOR) ?? null;
    return editable !== null && !inContent(editable);
  };

  function openMenu(e: KeyboardEvent, target: Element | null) {
    // The offer is what is new at the caret, so this key goes to it first.
    if (deps.markdownOffer.focus()) {
      e.preventDefault();
      return;
    }
    // Read once: `pressBubbleTarget` must decide by the same config.
    const menus = deps.getMenus();
    if (!menus.enabled) return;
    if (inTextField(target) || isPageChrome(target) || inForeignText(target)) return;
    const anchor =
      pressBubbleTarget(e, deps, PRESS_ANYWHERE, menus) ??
      bubbleTargetAtCaret(editor, ctx.containerEl);
    const inTable = !anchor && isNodeActive(editor, "table");
    const tableMenu = inTable && bubble.openTableMenu();
    // Nothing of ours to show: leave the browser's own menu.
    if (inTable && !tableMenu && editor.state.selection.empty) return;
    e.preventDefault();
    if (anchor) bubble.open(anchor.type, anchor.el);
    else if (!tableMenu) bubble.refresh();
    fireAndForget(bubble.focus());
  }

  function escape(e: KeyboardEvent, target: Element | null) {
    // A prevented press is spent. Not in the text, where ProseMirror prevents every Escape; the
    // slash popup, which answers from there, stops propagation instead.
    if (e.defaultPrevented && !target?.closest?.(CONTENTEDITABLE_SELECTOR)) return;
    // A form in a panel or bubble closes itself. Its handler has not run yet, because Svelte
    // delegates `keydown` to the app's root, so `defaultPrevented` cannot say so.
    if (target && [panel.openPanelEl, bubble.el].some((el) => el?.contains(target))) return;
    const offer = deps.markdownOffer;
    if (offer?.current) {
      e.preventDefault();
      claimEscape(e);
      if (offer.contains(target)) offer.dismissAndRefocus();
      else offer.dismiss();
      return;
    }
    if (isPageChrome(target)) return;
    // With nothing to close, the key still reaches a dialog around the editor.
    if (panel.openMenu || bubble.current) {
      e.preventDefault();
      claimEscape(e);
    }
    bubble.close();
    panel.closeMenu();
  }

  function mergeOrSplitCells(e: KeyboardEvent) {
    try {
      // With nothing to merge or split, the key is the page's.
      if (mergeOrSplit(editor)) e.preventDefault();
    } catch (error) {
      if (DEV) console.warn("Editor: merge/split shortcut threw.", error); // torn down meanwhile
    }
  }

  function openTableActions(e: KeyboardEvent) {
    if (bubble.openTableMenu()) {
      e.preventDefault();
      fireAndForget(bubble.focus());
    } else if (deps.focusTableHandle()) {
      // Nothing to merge or split: the handle opens the row actions.
      e.preventDefault();
    }
  }

  /** Whether this editor answers a find key pressed at `target`. Several readonly editors listen
   * on one document: the one it was pressed in answers, else the one that did before. */
  function ownsFind(target: Element | null): boolean {
    if (inForeignText(target)) return false;
    const modal = enclosingModal(target);
    if (modal && ctx.containerEl && !modal.contains(ctx.containerEl)) return false;
    if (!readonly) return true;
    const wrap = closestEditorWrap(target);
    if (wrap) return wrap === ctx.wrapEl;
    const owner = liveEditor(lastReadonlyEditor);
    if (owner && owner !== editor) return false;
    lastReadonlyEditor = editor;
    return true;
  }

  return (e) => {
    // An input method owns every key while it is composing.
    if (isComposing(e)) return;
    const target = composedElementFromEvent(e);
    if (isMenuKey(e)) return openMenu(e, target);
    if (e.key === "Escape") return escape(e, target);
    // Every other key is for typing in a field: the find bar and the forms are inside the wrapper.
    if (inTextField(target)) return;
    if (editing() && isModCombo(e, "k")) {
      e.preventDefault();
      panel.openMenuForced("link", panel.getTrigger("link"));
    } else if (!readonly && isMergeKey(e)) {
      mergeOrSplitCells(e);
    } else if (editing() && e.altKey && e.shiftKey && isTableKey(e)) {
      openTableActions(e);
    } else if (isModCombo(e, "f") && ownsFind(target)) {
      e.preventDefault();
      ctx.openFindBar();
    }
  };
}
