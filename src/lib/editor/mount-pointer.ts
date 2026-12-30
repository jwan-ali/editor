// Which bubble a press opens, and the pointer half of the `editorProps`.

import type { EditorView } from "@tiptap/pm/view";
import type { EditorMenusConfig } from "./editor-menus";
import { createTabExit } from "./tab-exit";
import { composedElementFromEvent, resolveBubbleTarget, type BubbleTarget } from "./menu-dom";
import { sectionOpensOnPress } from "./editor-menus";
import { editorMode, type EditorInstanceDeps } from "./mount-deps.js";

/**
 * The link/image bubble a PRESS should open, or null when there is none.
 *
 * One resolver for the three press paths (`pointerup` on touch, `handleClick`,
 * and the ContextMenu key) plus the selection fallback. It reads the COMPOSED
 * target, not `event.target`: inside a shadow root the raw target is
 * retargeted to the shadow HOST, so `closest(...)` never matched and the whole
 * tiptap click path is inert in that topology.
 *
 * `scoped` says whether to require the target to sit inside this editor's
 * container. It must be set for a listener bound to `document`/`window` (the
 * ContextMenu key in readonly), whose target can be anywhere on the page; it
 * is redundant for the two tiptap `editorProps` handlers, which only ever fire
 * for events inside the view.
 *
 * `requirePressSection` is the config gate, and it is deliberately OFF for the
 * keyboard path: a section a host restricted to `hover`/`click` is still
 * reachable via the ContextMenu key, and a bubble reachable only by hovering
 * would leave a keyboard user with no route to it at all.
 */
export function pressBubbleTarget(
  event: Event,
  deps: EditorInstanceDeps,
  opts: { scoped: boolean; requirePressSection: boolean },
  /** The config the caller ALREADY read, when it read one.
   *
   * Optional because two of the three press paths have no config in hand; the
   * ContextMenu key does, because it has to check `menus.enabled` itself before
   * it is willing to swallow the browser's own menu with `preventDefault()`.
   *
   * It exists because the hazard is not a race but a DISAGREEMENT: the natural
   * Svelte implementation of a computed config — `getMenus: () => menus` over a
   * `$derived` — is exactly the case where two reads would differ. A seam its
   * own callers re-read is not a seam.
   */
  menusConfig?: EditorMenusConfig,
): BubbleTarget | null {
  // `enabled` belongs here rather than at each caller: all three press paths
  // want it. ONE read when the caller has none, and the two decisions both read
  // THAT.
  const menus = menusConfig ?? deps.getMenus();
  if (!menus.enabled) return null;
  const target = resolveBubbleTarget(
    composedElementFromEvent(event),
    opts.scoped ? deps.containerEl : null,
  );
  if (!target) return null;
  if (opts.requirePressSection && !sectionOpensOnPress(menus[target.type])) return null;
  return target;
}

/** A tiptap `editorProps` press: already scoped to the view by tiptap, so only
 * the pointer config decides whether it opens. */
const PRESS_IN_VIEW = { scoped: false, requirePressSection: true } as const;

/** The ContextMenu key: bound to `document`, so its target can be anywhere on
 * the page, and the pointer config must not close off the keyboard route. */
export const PRESS_ANYWHERE = { scoped: true, requirePressSection: false } as const;

/** The `editorProps` that open the link and image bubble from a press. */
export function createPressHandlers(deps: EditorInstanceDeps) {
  const viewing = () => editorMode(deps) !== "edit";
  const bubble = deps.bubble;
  // The element the bubble has CLAIMED: the press that opened it, whose
  // `click` must not also activate the link.
  //
  // **The claim is consumed by the CLICK, not by the mouseup.** Two facts
  // force that, and the first one is the reason the guard used to be dead:
  //
  //  1. ProseMirror delivers the `handleClick` prop from its MOUSEUP
  //     handler — `MouseDown.up()` → `handleSingleClick` →
  //     `view.someProp('handleClick', …)` — and there is NO `click`
  //     listener anywhere in prosemirror-view. So a `preventDefault()`
  //     inside `handleClick` lands on the MOUSEUP, and the mouseup's
  //     default action is not link activation. The navigation is the
  //     CLICK's default action, and only a `preventDefault()` on the click
  //     cancels it — so the guard belongs in the `click` DOM handler below.
  //  2. A keyboard activation dispatches a `click` with NO mouseup at all,
  //     so the `handleClick` prop never sees one. The `detail === 0` test
  //     that was in it could therefore never be true, and the arm it
  //     guarded was unreachable.
  //
  // **The slot is cleared by a NEW GESTURE, never by a timer.** A microtask
  // reset is not "soon enough": HTML performs a microtask checkpoint whenever
  // the JS stack empties after a listener callback returns, and the
  // compatibility `click` is a SEPARATE dispatch, so the reset always ran
  // BEFORE the click and the guard was dead in every browser. A
  // `pointerdown` is the one signal that is (a) guaranteed to precede the
  // click it invalidates and (b) independent of whether the browser puts the
  // two dispatches in one task or two, which is not specified.
  let claimedEl: HTMLElement | null = null;
  const tabExit = createTabExit(deps.onTabStuck);
  return {
    handleDOMEvents: {
      // Before every keymap, and without preventing Tab: see `tab-exit.ts`.
      keydown: (view: EditorView, event: KeyboardEvent) => tabExit.keydown(view, event),
      blur: () => {
        tabExit.reset();
        return false;
      },
      pointerdown: () => {
        tabExit.reset();
        // A new gesture invalidates the previous press's claim (see
        // the `claimedEl` declaration). This is also the ONLY thing
        // that clears a claim whose click never arrived, so it
        // doubles as the teardown for the pointercancel /
        // element-removed cases a timer would otherwise have
        // covered.
        claimedEl = null;
        return false;
      },
      pointerup: (_view: unknown, event: Event) => {
        if (viewing() || (event as PointerEvent).pointerType !== "touch") return false;
        const target = pressBubbleTarget(event, deps, PRESS_IN_VIEW);
        if (!target) return false;
        // Best-effort only — the click guard below is what actually
        // stops the navigation.
        event.preventDefault();
        claimedEl = target.el;
        bubble.openContextMenu(target.type, target.el);
        return true;
      },
      click: (_view: unknown, event: MouseEvent) => {
        // Disabled: the surface is not editable, so a link would be followed.
        if (deps.getDisabled()) {
          event.preventDefault();
          return true;
        }
        // The CLICK is the event whose default action is the link
        // navigation, so this is where the guard belongs — the
        // `handleClick` prop cannot do it, because ProseMirror
        // delivers that from its MOUSEUP handler (see the
        // `claimedEl` declaration).
        //
        // Two ways in:
        //
        //  - a pointer click whose press the bubble CLAIMED (the
        //    touch path above, or the mouseup below): swallow it, or
        //    the link is followed and the bubble — with whatever
        //    the user had typed into it — is discarded.
        //  - a KEYBOARD activation (`detail === 0`), which
        //    dispatches a click with no mouseup: the `handleClick`
        //    prop never sees it. In READONLY the bubble is the only
        //    link affordance, and a keyboard activation used to
        //    navigate away instead of opening it.
        const target = pressBubbleTarget(event, deps, PRESS_IN_VIEW);
        if (!target) return false;
        const claimed = claimedEl;
        const keyboard = event.detail === 0;
        if (claimed) {
          // Only the claimed element's click is ours: a click
          // elsewhere in the same frame must dispatch normally.
          if (target.el !== claimed) return false;
        } else if (keyboard) {
          // No claim and a keyboard activation: only READONLY
          // opens a bubble here. In EDIT the click is left
          // exactly as it was — the editor owns the document, and
          // swallowing it would change behaviour this fix is not
          // about.
          if (!deps.getReadonly()) return false;
        } else {
          // A pointer click nothing claimed: the browser's.
          return false;
        }
        if (!claimed) bubble.openContextMenu(target.type, target.el);
        claimedEl = null;
        event.preventDefault();
        return true;
      },
    },
    handleClick: (_view: unknown, _pos: unknown, event: MouseEvent) => {
      // Delivered from ProseMirror's MOUSEUP handler (see the
      // `claimedEl` declaration), so this is a POINTER press: a
      // keyboard activation dispatches a `click` with no mouseup,
      // and the `click` DOM handler above is where that case lives.
      //
      // The claim the touch path left: this press is the one the tap
      // claimed, so the bubble is ALREADY open and the pending click
      // is the `click` handler's to swallow.
      if (claimedEl) {
        const guarded = claimedEl;
        if (pressBubbleTarget(event, deps, PRESS_IN_VIEW)?.el !== guarded) return false;
        return true;
      }
      // In EDIT mode a mouse press does not open the bubble: there the
      // bubble is a hover/touch affordance and the press belongs to
      // the caret.
      if (!deps.getReadonly()) return false;
      const target = pressBubbleTarget(event, deps, PRESS_IN_VIEW);
      if (!target) return false;
      // The claim outlives this handler on purpose: the navigation
      // is the CLICK's default action, so the guard is the click
      // handler's, and it needs to know which element was claimed.
      claimedEl = target.el;
      bubble.openContextMenu(target.type, target.el);
      return true;
    },
  };
}
