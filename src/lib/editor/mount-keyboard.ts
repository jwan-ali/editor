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
import {
  asElement,
  closestEditorWrap,
  composedElementFromEvent,
  enclosingModal,
  resolveBubbleTarget,
  type BubbleTarget,
} from "./menu-dom";
import { isNodeActive } from "./node-active";
import { mergeOrSplit } from "./table-commands";
import type { EditorInstanceDeps } from "./mount-deps.js";
import { pressBubbleTarget, PRESS_ANYWHERE } from "./mount-pointer.js";

/**
 * The READONLY editor that owns the PAGE-CHROME Ctrl+F.
 *
 * Readonly binds on `document`, so two readonly editors on one page would both
 * answer a single Ctrl+F. The arbitration is one slot, and it is STICKY: the
 * first instance whose listener sees a chrome press keeps it, so the user's
 * muscle memory lands on the same editor every time. The teardown releases it
 * (`lastReadonlyEditor === editor`), and the claim test below refuses a DEAD
 * owner — a host that destroys the editor without running the module's
 * teardown would otherwise leave the slot occupied by an editor that can never
 * answer again, and every later editor on the page would be refused.
 *
 * Module scope is LOAD-BEARING, not a leak: the arbitration is a question
 * about the PAGE, and a per-instance slot would answer "every readonly editor
 * owns the chrome press" instead — which is the defect the slot exists to
 * prevent.
 */
let lastReadonlyEditor: Editor | null = null;

export function claimReadonlyOwner(editor: Editor): void {
  lastReadonlyEditor = editor;
}

export function releaseReadonlyOwner(editor: Editor): void {
  if (lastReadonlyEditor === editor) lastReadonlyEditor = null;
}

/**
 * The bubble target under the caret, or `null` when there is none to read.
 *
 * Named cause, DEV-only breadcrumb: `domAtPos` throws on a detached or
 * destroyed VIEW, and `resolveBubbleTarget` reads `containerEl` off a DOM that
 * may have gone with it. Both are recoverable-by-design — the caller falls
 * through to `bubble.refresh()`, which is the correct answer for a
 * text bubble.
 *
 * It still earns a log, because the caller has ALREADY eaten the native menu by
 * the time this returns null (`e.preventDefault()` on the ContextMenu key runs
 * page-wide before the target is resolved). So the recovery is not free: the
 * user gets no browser menu at all, and the only trace is a null return in a
 * function whose other null answer — "the caret is on ordinary text" — is
 * entirely normal.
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
    // `asElement`, not `instanceof Element` — see `menu-dom.ts`'s note on
    // realms. In a cross-document editor the test was false for an
    // ordinary image node, so the fallback resolved the context target to
    // the PARAGRAPH and the ContextMenu key over an image opened nothing.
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
 * Whether the press landed in a text field. The three modifier-combo
 * branches below (Ctrl+K, Alt+Shift+T, Ctrl+F) plus the ContextMenu key
 * and the portal keydown bridge all need this half of the typing guard.
 * It tests the composed target, not `e.target` — this listener is
 * bound to the wrapper in edit mode but to `document` in readonly, and for
 * the latter the target is retargeted to the shadow HOST inside a shadow
 * root, so `e.target.closest(...)` never matches.
 *
 * ONE local, and all five sites below call it rather than re-deriving the
 * two lines. A seam its own callers duplicate is not a seam.
 *
 * It takes the RESOLVED TARGET rather than the event: three of the five call
 * sites already had the composed element in hand, and each was re-walking
 * `composedElementFromEvent` — a `composedPath()` walk — to ask this
 * question a second time.
 */
export function inTextField(target: Element | null | undefined): boolean {
  return Boolean(target?.closest?.(TEXT_FIELD_SELECTOR));
}

/**
 * "Is this the Cmd/Ctrl chord for `key`, with no other modifier down?"
 *
 * One function for the modifier half of all three bindings, because the POLICY
 * is worth stating once in a form that reads at a glance: a binding with
 * `shiftKey` or `altKey` is a DIFFERENT shortcut and must be registered as one
 * (Ctrl+Shift+F and Ctrl+Alt+F belong to other commands; `Ctrl+Alt+T` is a
 * host convention on some systems).
 *
 * Both accepted modifiers are correct and neither is canonical: macOS binds
 * Cmd, everything else Ctrl, and browsers deliver whichever the platform uses.
 * `key` is compared case-insensitively because the arming layout puts Shift on
 * the physical key, so an uppercase `e.key` is a Shift+K — already excluded by
 * the modifier test, but the lowercase form is what makes the comparison
 * robust to a webview that reports it uppercased.
 */
export function isModCombo(e: KeyboardEvent, key: string): boolean {
  return (
    (e.metaKey || e.ctrlKey) &&
    !e.shiftKey &&
    !e.altKey &&
    // `e.key` is typed non-optional, but this is a RAW DOM listener and a
    // synthetic event (or a non-browser host) can carry `key: undefined`.
    // `toLowerCase()` on that is a `TypeError` thrown inside the
    // listener, which escapes to `window.onerror` with no report — so the
    // guard reads the string rather than trusting the type.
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
 * The editor's own keys, outside what ProseMirror handles. In readonly the listener is on
 * `document`, so a key can come from anywhere on the page; otherwise it is on the wrapper, which
 * also holds the find bar and the forms.
 * See docs/details/editor-keyboard.md §`mount-keyboard.ts` keydown.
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
