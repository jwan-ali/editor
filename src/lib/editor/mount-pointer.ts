// Which bubble a press opens, and the pointer half of the `editorProps`.

import type { EditorView } from "@tiptap/pm/view";
import type { ActiveMenus } from "./menu-config";
import { createTabExit } from "./tab-exit";
import { composedElementFromEvent } from "./dom";
import { resolveBubbleTarget, type BubbleTarget } from "./editor-dom";
import { sectionOpensOnPress } from "./menu-config";
import { editorMode, type EditorInstanceDeps } from "./mount-deps.js";

/**
 * The link or image a PRESS should open the bubble for, or null. For a tap, a click and the
 * ContextMenu key. Composed: inside a shadow root the raw target is the HOST.
 *
 * `scoped` asks for a target inside this editor, for a listener on the document.
 * `requirePressSection` applies the host's config and is off for the keyboard, which cannot hover.
 */
export function pressBubbleTarget(
  event: Event,
  deps: EditorInstanceDeps,
  opts: { scoped: boolean; requirePressSection: boolean },
  /** The config the caller has read, so that both decide on the same one. */
  menusConfig?: ActiveMenus,
): BubbleTarget | null {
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
  // The link whose press opened the bubble, and whose `click` must not follow it.
  //
  // ProseMirror calls `handleClick` on MOUSEUP, where `preventDefault()` does not stop a link: only
  // the `click` handler below can. The claim is cleared by the next press and not by a timer,
  // because a microtask runs BEFORE the click.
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
        // A new press. It also clears a claim whose click never came.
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
        bubble.open(target.type, target.el);
        return true;
      },
      click: (_view: unknown, event: MouseEvent) => {
        // Disabled: the surface is not editable, so a link would be followed.
        if (deps.getDisabled()) {
          event.preventDefault();
          return true;
        }
        // Two clicks end here instead of following the link:
        // - the one of a press that opened the bubble;
        // - one from the KEYBOARD, which has no mouseup, so `handleClick` never sees it. A
        //   read-only link is reached only through its bubble.
        const target = pressBubbleTarget(event, deps, PRESS_IN_VIEW);
        if (!target) return false;
        const claimed = claimedEl;
        const keyboard = event.detail === 0;
        if (claimed) {
          // Only the claimed element's click is ours: a click
          // elsewhere in the same frame must dispatch normally.
          if (target.el !== claimed) return false;
        } else if (keyboard) {
          // While editing, a keyboard click is the editor's.
          if (!deps.getReadonly()) return false;
        } else {
          // A pointer click nothing claimed: the browser's.
          return false;
        }
        if (!claimed) bubble.open(target.type, target.el);
        claimedEl = null;
        event.preventDefault();
        return true;
      },
    },
    handleClick: (_view: unknown, _pos: unknown, event: MouseEvent) => {
      // On mouseup, so always from a pointer. The tap has already opened the bubble.
      if (claimedEl) {
        const guarded = claimedEl;
        if (pressBubbleTarget(event, deps, PRESS_IN_VIEW)?.el !== guarded) return false;
        return true;
      }
      // While editing, a click places the caret.
      if (!deps.getReadonly()) return false;
      const target = pressBubbleTarget(event, deps, PRESS_IN_VIEW);
      if (!target) return false;
      // For the `click` that follows.
      claimedEl = target.el;
      bubble.open(target.type, target.el);
      return true;
    },
  };
}
