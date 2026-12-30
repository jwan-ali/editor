// The editor's own keydown listener, and which readonly editor owns page-chrome Ctrl+F.

import { claimEscape } from "@ja/ui";
import { DEV } from "esm-env";
import type { Editor } from "@tiptap/core";
import type { Node as ProseNode } from "@tiptap/pm/model";
import type { PanelState } from "./state/panel.svelte";
import type { ContextMenuState } from "./state/context-menu.svelte";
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
 * through to `bubble.refreshContextMenu()`, which is the correct answer for a
 * text bubble.
 *
 * It still earns a log, because the caller has ALREADY eaten the native menu by
 * the time this returns null (`e.preventDefault()` on the ContextMenu key runs
 * page-wide before the target is resolved). So the recovery is not free: the
 * user gets no browser menu at all, and the only trace is a null return in a
 * function whose other null answer — "the caret is on ordinary text" — is
 * entirely normal.
 */
function contextTargetAtSelection(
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
 * Whether this Escape is aimed at a floating surface that owns its OWN Escape.
 *
 * The surfaces — the panel slot, the selection bubble, and the forms inside
 * them — each close themselves and reclaim focus, and the editor's Escape arm
 * must not double-close them: Escape in the bubble's link form is meant to
 * dismiss the FORM, not to tear the whole bubble down.
 *
 * **`e.defaultPrevented` cannot answer that question, and the reason is the
 * framework's DELEGATION.** Svelte 5 delegates `keydown` — it is in the
 * framework's `DELEGATED_EVENTS` alongside `focusin`/`focusout`/`pointerdown`
 * — so every `onkeydown` in this module is dispatched from ONE root listener
 * on the app's mount target, which is ABOVE `.tiptap-wrap`, the element this
 * module's own listener is bound to. Native propagation runs
 * `input → … → .tiptap-wrap → app root`, so THIS listener runs FIRST, and
 * `defaultPrevented` is still `false` when the Escape arm reads it: the
 * surfaces' `preventDefault()` has not happened yet, and by the time it does
 * the editor has already closed them.
 *
 * The module had already recorded this shape for `pointerdown`
 * (`BubbleShell.svelte`'s `pointer` prop) without carrying it to `keydown`.
 *
 * So the ownership question is answered from the DOM instead: is the key aimed
 * at a surface that owns its own Escape? The surfaces are the panel's element
 * and the bubble's element, and both are DOM DESCENDANTS of `.tiptap-wrap` —
 * `position: fixed` moves a box, not a node — so `contains` is the answer.
 */
function escapeOwnedByFloatingSurface(
  e: KeyboardEvent,
  surfaces: readonly (HTMLElement | null | undefined)[],
): boolean {
  const t = composedElementFromEvent(e);
  if (!t) return false;
  return surfaces.some((el) => el?.contains(t));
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

/**
 * What the keydown handler needs, NAMED.
 *
 * The handler used to be a closure inside `wireEditorInstance`, so its
 * dependencies were whatever that function happened to have in scope — and it
 * was 145 lines of five bindings, two scoping regimes (document vs wrapper)
 * and the readonly arbitration, all reading each other's locals. Naming the
 * set makes it legible, and the handler a MODULE-LEVEL function rather than
 * the interior of a 500-line closure.
 */
type EditorKeydownCtx = {
  deps: EditorInstanceDeps;
  editor: Editor;
  bubble: ContextMenuState;
  panel: PanelState;
  readonly: boolean;
  containerEl: HTMLDivElement | undefined;
  wrapEl: HTMLDivElement | undefined;
  /**
   * Open the find bar. Anchored to the toolbar trigger in edit mode and to
   * the wrapper in readonly, which has no trigger — and a closure rather
   * than a flag, because the anchor is a READ of live state.
   */
  openFindBar: () => void;
};

export function createEditorKeydown(ctx: EditorKeydownCtx): (e: KeyboardEvent) => void {
  return (e: KeyboardEvent) => {
    // An IME owns every keystroke while it is composing, including the ones
    // below that call `preventDefault()`. This listener is on `document` (in
    // readonly) or the wrapper, NOT on the ProseMirror view, so the
    // `inOrNearComposition` early return upstream does not apply — and
    // `inTextField()` is no substitute, because the editor's own
    // `contenteditable` is deliberately exempt from it.
    if (isComposing(e)) return;
    // `e.shiftKey` on the `F10` half, because `Shift+F10` is the
    // Windows/Linux convention for this menu and is what a keyboard user on
    // those platforms actually presses. The dedicated `ContextMenu` key
    // covers macOS and the numeric keypad's contextual-menu key on Windows,
    // which is a different key with a different `key` value.
    const contextKey =
      e.key === "ContextMenu" || (e.key === "F10" && (e.shiftKey || e.location === 3));
    if (contextKey) {
      // The offer is what is new at the caret, so this key goes to it first.
      if (ctx.deps.markdownOffer?.focus()) {
        e.preventDefault();
        return;
      }
      // ONE read, and the decision made against THAT. `getMenus` is a live
      // swappable getter (`types.ts` documents the swap as taking effect
      // without a remount), and `pressBubbleTarget` reads it again for its
      // own `enabled` gate — so the decision here and the gate there must be
      // made against the same config. `pressBubbleTarget`'s docstring names
      // this exact split as the hazard it exists to prevent.
      const menus = ctx.deps.getMenus();
      if (!menus.enabled) return;
      const target = composedElementFromEvent(e);
      if (inTextField(target)) return;
      // **In readonly this listener is on `document`, so the key can come
      // from anywhere on the page**, and the two guards above only cover
      // text fields and a FOREIGN contenteditable. A press on a plain
      // button, a header link or any page chrome passed both, and then
      // `pressBubbleTarget`'s container scoping correctly returned null —
      // so the `?? contextTargetAtSelection(editor)` fallback read the
      // editor's ABANDONED caret and opened its bubble in the middle of
      // the document, while `preventDefault()` below ate the native
      // context menu page-wide. Chrome is only chrome when it is not ours;
      // in edit mode the listener is the wrapper, so everything that
      // reaches here IS ours and this is the inert no-op it looks like.
      if (ctx.readonly && target && !ctx.containerEl?.contains(target)) return;
      const editable = target?.closest?.(CONTENTEDITABLE_SELECTOR);
      if (editable && !ctx.containerEl?.contains(editable)) return;
      // No press-section gate here — see `pressBubbleTarget`: the keyboard
      // route to a bubble must not be closed off by the pointer config.
      const contextTarget =
        pressBubbleTarget(e, ctx.deps, PRESS_ANYWHERE, menus) ??
        contextTargetAtSelection(ctx.editor, ctx.containerEl);
      const inTable =
        !contextTarget && typeof ctx.editor.isActive === "function" && ctx.editor.isActive("table");
      const tableMenu = inTable && ctx.bubble.openTableMenu();
      if (inTable && !tableMenu && ctx.editor.state.selection.empty) return;
      e.preventDefault();
      if (contextTarget) ctx.bubble.openContextMenu(contextTarget.type, contextTarget.el);
      else if (!tableMenu) ctx.bubble.refreshContextMenu();
      // Fire-and-forget: the focus lands after a `tick`, so a rejection here
      // can only come from a torn-down tick or a host callback inside
      // `focusContextMenu`. The bubble's own guards already bail in those
      // cases, and there is no status row to put a focus failure into — the
      // cost of logging would be a console line on every teardown race.
      fireAndForget(ctx.bubble.focusContextMenu());
      return;
    }
    if (!ctx.readonly && ctx.editor.isEditable !== false && isModCombo(e, "k")) {
      if (inTextField(composedElementFromEvent(e))) return;
      e.preventDefault();
      ctx.panel.openMenuForced("link", ctx.panel.getTrigger("link"));
      return;
    }
    // `Mod+Shift+M` — merge the selected cells or split the caret's merged cell.
    // A raw-DOM arm: `extensions.ts` cannot statically reach `table-handles`.
    // See docs/details/editor-tables.md §Merge and split.
    if (
      !ctx.readonly &&
      (e.metaKey || e.ctrlKey) &&
      e.shiftKey &&
      !e.altKey &&
      typeof e.key === "string" &&
      e.key.toLowerCase() === "m"
    ) {
      // Same typing guard as Ctrl+K above: the wrapper contains the find bar
      // and the link form.
      if (inTextField(composedElementFromEvent(e))) return;
      try {
        // Only a dispatch that did something owns the key: outside a table, or
        // in an unmerged cell, the press falls through to the browser (and to
        // the host page's own binding).
        if (mergeOrSplit(ctx.editor)) e.preventDefault();
      } catch (error) {
        // NAMED cause: a teardown between the keydown and this dispatch leaves
        // `isActive` on a destroyed instance. RECOVERABLE: the shortcut is a
        // no-op then, and there is no status row to report it through.
        if (DEV) console.warn("Editor: merge/split shortcut threw.", error);
      }
      return;
    }
    if (
      !ctx.readonly &&
      ctx.editor.isEditable !== false &&
      e.altKey &&
      e.shiftKey &&
      isTableKey(e)
    ) {
      // Same guard as Ctrl+K above. In edit mode this listener is bound to
      // the wrapper, which CONTAINS the find bar and the link form, so
      // without it `Alt+Shift+T` typed into the find input opened the table
      // bubble mid-query. (The editor's own document is intentionally NOT
      // exempt here — unlike Ctrl+F, this branch has no document-side
      // handling to defer to.)
      if (inTextField(composedElementFromEvent(e))) return;
      if (ctx.bubble.openTableMenu()) {
        e.preventDefault();
        // Same fire-and-forget contract as the ContextMenu-key branch
        // above, and for the same reason: a focus failure has no status
        // row, and the bubble's guards already handle the torn-down case.
        fireAndForget(ctx.bubble.focusContextMenu());
        return;
      }
      // Nothing to merge or split: go to the handle that opens the row actions.
      if (ctx.deps.focusTableHandle?.()) {
        e.preventDefault();
        return;
      }
    }
    if (e.key === "Escape") {
      // Owned by floating surfaces first: a prevented press is already spent. Not in the
      // text, where ProseMirror prevents every Escape; the slash popup, the one surface
      // that answers from there, stops propagation instead.
      const inText = composedElementFromEvent(e)?.closest?.(CONTENTEDITABLE_SELECTOR);
      if (e.defaultPrevented && !inText) return;
      // …and the `defaultPrevented` check alone cannot SEE them, because
      // Svelte 5 delegates `keydown` and dispatches the surfaces' handlers
      // from the app root — ABOVE this listener — so they run after it and
      // `defaultPrevented` is still false here. The ownership question is
      // therefore answered from the DOM: is the key aimed at a surface that
      // owns its own Escape? See `escapeOwnedByFloatingSurface`.
      if (escapeOwnedByFloatingSurface(e, [ctx.panel.openPanelEl, ctx.bubble.contextMenuEl])) {
        return;
      }
      const offer = ctx.deps.markdownOffer;
      if (offer?.current) {
        e.preventDefault();
        claimEscape(e);
        if (offer.contains(composedElementFromEvent(e))) offer.dismissAndRefocus();
        else offer.dismiss();
        return;
      }
      // Scoped in readonly, because THIS listener is on `document` there
      // (the `keydownTarget` arm below) and so the key can arrive from
      // anywhere on the page. The ContextMenu branch guards with the same
      // `!containerEl?.contains(target)` test, and Ctrl+F with its own
      // two-arbitration block; Escape had neither, so a knowledge-base
      // page's own `<dialog>`, filter input or header link had its Escape
      // silently tear down this editor's find bar, link bubble and panel
      // slot. In EDIT mode the listener is the wrapper, so everything that
      // reaches here IS ours and this is the inert no-op it looks like.
      if (ctx.readonly) {
        const t = composedElementFromEvent(e);
        if (t && !ctx.containerEl?.contains(t)) return;
      }
      // bubble.close() (not a raw null): palettes and the shared link form
      // are subordinates that must die with the bubble.
      // Consumed only when there is something to close, so an idle Escape still
      // reaches the host (a Dialog around the editor).
      if (ctx.panel.openMenu || ctx.bubble.contextMenu) {
        e.preventDefault();
        claimEscape(e);
      }
      ctx.bubble.close();
      ctx.panel.closeMenu();
    }
    // Plain Ctrl/Cmd+F only: Ctrl+Shift+F / Ctrl+Alt+F belong to other
    // commands (IDE-style project search, locale input) and must keep
    // their native behavior.
    if (isModCombo(e, "f")) {
      // Never hijack browser find from another input: form fields and
      // foreign contenteditables keep their native find. The editor's own
      // document is exempt — it is contenteditable too, and matching it
      // here made Ctrl+F unreachable with the caret in the text. That
      // exemption is why the second check below exists rather than a call
      // to `isTypingTarget`; the selector lists themselves are shared with
      // it (see roving.ts) so the FLAVORS cannot drift.
      const t = composedElementFromEvent(e);
      if (inTextField(t)) return;
      const foreignEditable = t?.closest?.(CONTENTEDITABLE_SELECTOR) as HTMLElement | null;
      if (foreignEditable && !ctx.containerEl?.contains(foreignEditable)) return;
      const modal = enclosingModal(t);
      if (modal && ctx.containerEl && !modal.contains(ctx.containerEl)) return;
      // Readonly binds on `document` (shortcuts must work wherever focus
      // sits), so two readonly editors on one page would both answer a
      // single Ctrl+F. A press inside another editor's wrap belongs to
      // that instance — ignore it here (body/chrome focus still opens
      // this editor's bar; the other instance ignores us symmetrically).
      //
      // NO `try` around this, which the module's rule about swallowed catches
      // earns twice over. `closestEditorWrap` has its own internal catch and
      // cannot throw, and its body did the OPPOSITE of the two guarded lines
      // above it: those only claim ownership for a chrome press
      // (`!otherWrap`), while the catch claimed it unconditionally, so the one
      // input that could not happen was also the one that would have let two
      // editors both own the key.
      if (ctx.readonly) {
        const otherWrap = closestEditorWrap(t);
        // `otherWrap !== ctx.wrapEl`, NOT `otherWrap && ctx.wrapEl &&
        // otherWrap !== ctx.wrapEl`. The `ctx.wrapEl &&` conjunct made the
        // whole check conditional on the host supplying a wrapper: a host
        // that wires the instance through `internals` with no `.tiptap-wrap`
        // of its own has `wrapEl === undefined`, so the guard read as
        // false and BOTH readonly editors opened their find bar — the
        // exact defect the slot above exists to prevent.
        //
        // The bare comparison is right for a host with no wrap either: a
        // press inside SOME `.tiptap-wrap` when this instance owns none
        // belongs to another editor, and this one must ignore it.
        if (otherWrap && otherWrap !== ctx.wrapEl) return;
        // A chrome press. The slot decides, and a DEAD owner is not an
        // owner — the claim test refuses it rather than refusing this
        // editor forever.
        if (!otherWrap) {
          const owner = liveEditor(lastReadonlyEditor);
          if (owner && owner !== ctx.editor) return;
          lastReadonlyEditor = ctx.editor;
        }
      }
      e.preventDefault();
      ctx.openFindBar();
    }
  };
}
