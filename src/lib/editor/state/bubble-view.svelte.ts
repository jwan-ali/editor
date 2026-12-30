// What the selection/link/image bubble shows, where, and what a press on it does.
//
// `context-menu.svelte.ts` owns the TARGET and the forms; this turns them into what
// `ContextBubble.svelte` renders: which surface, its rows, its clamped position and the copy
// flash. One per mounted bubble, created at component init because it registers effects.
//
// `contextMenu` is a `$state.raw` the caret replaces per transaction, so everything here reads it
// through a derived returning a PRIMITIVE, which is what stops a keystroke from resolving the
// rows again. See docs/details/editor-bubbles.md §The bubble's view state.

import type { Editor } from "@tiptap/core";
import { untrack } from "svelte";
import { createBubbleActionPredicates, isEditorReadingAction } from "../bubble-actions";
import { editorMenus, type EditorMenusConfig, type MenuAction } from "../editor-menus";
import type { LabelsContext } from "../labels-context";
import { composedActiveElement, isDetached } from "../menu-dom";
import { isNodeActive } from "../node-active";
import { makeEditorSeam } from "../panel-focus";
import { BUBBLE_GAP_PX, clampBubbleY, clampCenter } from "../placement";
import { BUBBLE_CARD_ROVE_SELECTOR, bubbleFocusLatchPair } from "../roving";
import { runSignal } from "../run-signal";
import { bubbleRowActions, sameContextTarget, type ContextMenuState } from "./context-menu.svelte";
import { createCopyFlash } from "./copy-flash.svelte";
import { fireAndForget } from "./defer";
import { followSize } from "./follow-size";
import { track } from "./track";
import { createViewportWatch } from "./viewport-watch.svelte";

/** One action as a surface renders it: the action row and the link card read the same rows. */
export type BubbleRow = {
  action: MenuAction;
  /** The accessible name. Stable across the copy flash, which the live region announces. */
  label: string;
  /** `undefined` for a button that is not a toggle. */
  pressed: boolean | undefined;
  disabled: boolean;
  /** Why it is disabled. Rides in the tip, never in the name (WCAG 2.5.3). */
  reason: string | null;
  copied: boolean;
};

type Surface = {
  kind: "image" | "link" | "card" | "actions";
  label: string;
  /** Names the FIELDS of a form; the shell already names the surface. */
  groupLabel?: string;
};

export type BubbleViewProps = {
  /** The selection/link/image bubble store. */
  bubble: ContextMenuState;
  readonly: boolean;
  /** The live editor INSTANCE, or `null` before it resolves: a value, because it is the reactive
   * edge. See docs/details/editor-focus.md. */
  editor?: Editor | null;
  menus?: EditorMenusConfig;
};

const UNMEASURED = { width: 0, height: 0 };

export function createBubbleView(options: {
  /** The component's props, read at each use so that a changed prop is seen. */
  getProps: () => BubbleViewProps;
  labels: LabelsContext;
}) {
  const { getProps } = options;
  const { names, messages, actionName } = options.labels;
  // The shell creates one bubble store per editor, so the prop never changes.
  const { bubble } = getProps();
  const { activeEditor, focusDocument } = makeEditorSeam(() => getProps().editor ?? null);

  const viewport = createViewportWatch();
  // The payload is the anchor's identity, so a late timer cannot confirm another link's copy.
  const copyFlash = createCopyFlash<{ el: HTMLElement | null; extra: string }>();

  const type = $derived(bubble.contextMenu?.type ?? null);
  const hasMenu = $derived(bubble.contextMenu !== null);
  const tableMenu = $derived(bubble.contextMenu?.tableMenu === true);
  const inCodeBlock = $derived.by(() => {
    track(bubble.caretTick);
    return isNodeActive(activeEditor(), "codeBlock");
  });
  const rowActions = $derived.by(() => {
    if (!type) return [];
    const { menus = editorMenus, readonly } = getProps();
    return bubbleRowActions(type, menus, readonly, inCodeBlock, tableMenu);
  });

  /**
   * WHICH surface, and its name: one decision, in the order the template renders.
   * `ContextBubble.dom.test.ts` reads this ladder by matching `if (…) { return { kind: … }`, so a
   * guard holds no nested parens.
   */
  const surface = $derived.by((): Surface => {
    const linkLike = type === "text" || type === "link";
    if (type === "image" && bubble.imageAlt.open) {
      return { kind: "image", label: names.imageForm, groupLabel: names.imageFormGroup };
    }
    if (linkLike && bubble.link.open) {
      return { kind: "link", label: names.linkForm, groupLabel: names.linkFormGroup };
    }
    if (type === "link") {
      return { kind: "card", label: names.linkPreview };
    }
    return { kind: "actions", label: names.bubbleActions };
  });
  // Named for the ROLE it selects: the link card is a labelled popup too, not only the forms.
  const isDialog = $derived(surface.kind !== "actions");
  const visible = $derived(hasMenu && (isDialog || rowActions.length > 0));

  // A target with nothing to render is not an open bubble: `menus` is a live host prop, and one
  // emptied under an open bubble would leave Escape with nothing to dismiss.
  $effect(() => {
    if (hasMenu && !visible) untrack(() => bubble.close());
  });

  // The `{#key view.isDialog}` remount replaces the subtree that may hold focus, and a removed
  // focused node does not reliably fire `focusout`. The cleanup also runs at teardown, so this is
  // the latch's one release.
  $effect(() => {
    track(isDialog);
    return () => bubble.releaseFocusLatch();
  });

  // --- Placement ---------------------------------------------------------------------------------

  let size = $state.raw(UNMEASURED);
  /** Everything the measured size depends on. Ids AND labels: a `menus` swap can keep the ids and
   * change the wording. An icon cannot change it, because every glyph is the same square. */
  const contentKey = $derived(
    JSON.stringify([surface.kind, ...rowActions.map((action) => [action.id, actionName(action)])]),
  );
  $effect(() => {
    if (!hasMenu) {
      size = UNMEASURED;
      return;
    }
    track(contentKey);
    const el = bubble.contextMenuEl;
    if (!el) return;
    return followSize(el, (next) => (size = next));
  });

  const below = $derived(bubble.contextMenu?.below ?? false);
  // Both halves fall back to the raw anchor while unmeasured (`clampBubbleY` does so itself).
  const left = $derived.by(() => {
    const x = bubble.contextMenu?.x ?? 0;
    return size.width > 0 ? clampCenter(x, size.width, viewport.width) : x;
  });
  const top = $derived(
    clampBubbleY(bubble.contextMenu?.y ?? 0, below, size.height, viewport.height, BUBBLE_GAP_PX),
  );

  // --- Rows --------------------------------------------------------------------------------------

  const href = $derived(bubble.link.resolveDisplayHref(bubble.contextMenu?.href));
  const predicates = createBubbleActionPredicates({
    messages,
    getEditor: activeEditor,
    // The header toggles are band actions and never appear in this bubble.
    getHeaderState: () => null,
    // An image target carries `src` and no link, so this is where the two shapes meet.
    getTargetUrl: () => href || bubble.contextMenu?.src || "",
    getAnchor: () => ({ linkHref: bubble.link.href, menu: bubble.contextMenu }),
  });

  const anchorEl = $derived(bubble.contextMenu?.el ?? null);
  const anchorExtra = $derived(predicates.anchorExtra());
  const flashIsHere = (flash: { el: HTMLElement | null; extra: string }) =>
    flash.el === anchorEl && flash.extra === anchorExtra;

  const rows = $derived.by((): BubbleRow[] => {
    // Gated on the ROWS, not on the target type: a host's toggle on a link menu moves with the
    // caret too. See `isEditorReadingAction`.
    if (rowActions.some(isEditorReadingAction)) track(bubble.caretTick);
    return rowActions.map((action) => ({
      action,
      label: actionName(action),
      ...predicates.state(action),
      copied: action.copies === true && copyFlash.valueFor(action.id, flashIsHere) !== null,
    }));
  });

  // --- Actions -----------------------------------------------------------------------------------

  async function runBubbleAction(action: MenuAction): Promise<void> {
    // The predicate behind the button's `disabled`, so the guard and the attribute cannot drift.
    if (action.needsSafeHref && predicates.disabled(action)) return;
    // Read BEFORE the await: the caret and every scroll replace `contextMenu`.
    const target = bubble.contextMenu;
    const extra = predicates.anchorExtra(target);
    const stillOnTarget = () =>
      sameContextTarget(bubble.contextMenu, target) && predicates.anchorExtra(target) === extra;

    // By keyboard the pressed button holds focus, and the bubble unmounts under it. The action may
    // open a dialog, so the text gets focus back BEFORE it runs: a closing bubble's own reclaim
    // lands a frame late and would take focus from that dialog. A `copies` action keeps its
    // bubble, and a `hook` opens a form of its own.
    const editor = activeEditor();
    const held = action.copies || action.hook ? null : composedActiveElement();
    const pressed = held && bubble.contextMenuEl?.contains(held) ? (held as HTMLElement) : null;
    if (pressed) editor?.view?.focus();

    // Read after that focus move, which may run host code that tears the editor down.
    const live = activeEditor();
    const signal = live ? runSignal(live) : undefined;
    const ok = await bubble.runMenuAction(action);
    // Aborted: this may be a new bubble on the same target, which the run is not about.
    if (signal?.aborted) return;
    // BOTH outcomes: the live region outlives the bubble, so a late "Could not copy" would be
    // spoken against a selection the user never tried to copy.
    if (!stillOnTarget()) return;
    if (!ok) {
      // The bubble stays, so the button gets focus back, unless focus has moved on.
      if (!isDetached(pressed) && composedActiveElement() === editor?.view?.dom) pressed?.focus();
      bubble.announce(action.copies ? messages.copyFailed : messages.actionFailed);
    } else if (action.copies) {
      copyFlash.flash(action.id, { el: target?.el ?? null, extra });
      bubble.announce(messages.copied);
    }
  }

  const focusLatch = bubbleFocusLatchPair(
    () => bubble.contextMenuEl,
    (focused) => (bubble.bubbleFocused = focused),
  );

  /** `BubbleShell`'s keyboard options. The card takes its own two: it is not the action row, and
   * it is the one two-dimensional surface. */
  const keys = $derived({
    container: bubble.contextMenuEl,
    close: () => bubble.close(),
    focusDocument,
    ...(surface.kind === "card" && {
      itemSelector: BUBBLE_CARD_ROVE_SELECTOR,
      arrows: "both" as const,
    }),
  });

  return {
    get visible() {
      return visible;
    },
    get surface() {
      return surface;
    },
    get isDialog() {
      return isDialog;
    },
    get rows() {
      return rows;
    },
    /** The URL the card shows and the form opens on: the mirror, then the target's own. */
    get href() {
      return href;
    },
    get left() {
      return left;
    },
    get top() {
      return top;
    },
    get below() {
      return below;
    },
    get keys() {
      return keys;
    },
    onFocusIn: focusLatch.onFocusIn,
    onFocusOut: focusLatch.onFocusOut,
    run(action: MenuAction) {
      fireAndForget(runBubbleAction(action));
    },
    // The bubble's own form closes. They hand focus back here rather than leave it to
    // `bubble.close()`'s deferral, which stands down while the bubble is still mounted.
    closeLinkForm() {
      bubble.link.closeToCard();
      focusDocument();
    },
    closeImageForm() {
      bubble.imageAlt.open = false;
      focusDocument();
    },
    destroy() {
      copyFlash.destroy();
      viewport.destroy();
    },
  };
}
