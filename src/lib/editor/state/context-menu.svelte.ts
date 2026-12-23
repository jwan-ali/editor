// Context menu state — floating bubbles for link/image hover, table caret, and
// text selection. Single slot `contextMenu`; the hover timers + grace
// choreography live in hover.ts. See docs/details/editor-bubbles.md.

import { tick } from "svelte";
import type { Editor } from "@tiptap/core";
import type { ContextMenuAction, EditorMenusConfig, MenuTargetType } from "../editor-menus";
import {
  actionAllowedInReadonly,
  editorMenus,
  isCopyAction,
  lookupContextAction,
  resolveCodeBlockSelectionActions,
  resolveMenuActionsMemo,
  resolveSelectionTableActions,
  sectionActionIds,
  warnOnce,
  contextActionFailedMessage,
} from "../editor-menus";
import { runContextAction, settleActionResult } from "../actions";
import {
  anchorVisibleInContainer,
  CONTEXT_MENU_FLIP_PX,
  flipAboveBelow,
  rectMidX,
  REPOSITION_EPSILON_PX,
} from "../placement";
import { composedElementFromEvent, focusedChain, isDetached } from "../menu-dom";
import { isCellSelection, mergeOrSplitEnabled } from "../table-handles";
import { BUBBLE_ROVE_SELECTOR, focusEdge } from "../roving";
import { isSameLiveEditor, liveEditor, refocusIfSlotFree } from "../panel-focus";
import { createHoverTracker } from "./hover";
import { createImageAltFormState } from "./image-alt-form.svelte";
import { createLinkFormState } from "./link-form.svelte";
import { createCaretTick, type CaretTickStore } from "./caret-tick.svelte";
import { createRafCoalescer } from "./raf-coalesce";
import { createLatch, fireAndForget, reportDegradation } from "./defer";
import { createLiveMessage } from "./live-message.svelte";
import { FIND_SEED_MAX_CHARS } from "../constants";

/** The identity half of a {@link ContextMenuTarget} — the fields that decide
 * whether two targets are the SAME bubble. Exported because the selection
 * bubble's flash predicate asks the same question from the component side. */
export type ContextMenuIdentity = Pick<ContextMenuTarget, "type" | "el">;

/** One read of where the selection is, in both the shapes the two consumers
 * need: the box (visibility + the vertical flip) and the range (the target's
 * identity). Produced only by `readSelectionGeometry`, and threaded by
 * `repositionContextMenu` so a frame costs one `coordsAtPos` pair, not two. */
type SelectionGeometry = {
  box: { top: number; bottom: number; left: number; right: number };
  from: number;
  to: number;
};

/**
 * Is `a` the SAME bubble target as `b` — same type AND same element?
 *
 * IDENTITY, not observable identity: `sameContextMenu` is the stricter one. Four
 * call sites depend on this being ONE rule with opposite polarity — `setMenu`'s
 * `replacesTarget` (inverted), `runMenuAction`'s `finish`, the editLink reseed and
 * `ContextBubble.runBubbleAction`'s flash guard — gating two halves of one
 * invariant (reset the subordinate forms / keep the bubble open). **Dropping the
 * `type` half fails nothing today**, because a DOM element is either an `<a>` or
 * an `<img>` and never both — and that is not a safety margin: a divergence is
 * silent.
 *
 * Parameterized on the identity fields so a caller holding only an anchor element
 * asks the same question as one holding a full target. Geometry is deliberately
 * not part of it: the bubble is repositioned in place, so `x`/`y` would make "same
 * target" depend on scroll position.
 *
 * See docs/details/editor-bubbles.md §Two identities.
 */
export function sameContextTarget(
  a: ContextMenuIdentity | null | undefined,
  b: ContextMenuIdentity | null | undefined,
): boolean {
  if (!a || !b) return false;
  return a.type === b.type && a.el === b.el;
}

/**
 * Whether a freshly-placed selection target is indistinguishable from the live
 * one, so the `setMenu` write can be skipped.
 *
 * FULL OBSERVABLE IDENTITY, deliberately stricter than `sameContextTarget` and
 * than `movedTo`'s epsilon. All three groups the bubble derives from must match —
 * the geometry, the anchor's `href`/`src`, and the selection's own range — because
 * all three reach the template: the position, the Open/Copy safety gate and the
 * preview card, and the copy-flash key (`ContextBubble.anchorExtra`).
 *
 * The selection range is the field that makes this safe to skip at all: the
 * bubble's mark toggles are re-probed on every render, which only happens when
 * the identity changes, so a changed range must always go through `setMenu`.
 *
 * See docs/details/editor-bubbles.md §Two identities.
 */
function sameContextMenu(current: ContextMenuTarget | null, next: ContextMenuTarget): boolean {
  if (!current) return false;
  return (
    sameContextTarget(current, next) &&
    current.x === next.x &&
    current.y === next.y &&
    current.below === next.below &&
    current.href === next.href &&
    current.src === next.src &&
    current.selFrom === next.selFrom &&
    current.selTo === next.selTo &&
    current.tableMenu === next.tableMenu
  );
}

/**
 * The ONE guarded `isActive` probe behind every "is the caret inside <node>?"
 * question here.
 *
 * `isActive` reads ProseMirror state and throws once the instance is destroyed,
 * which a rAF-coalesced refresh or a `selectionUpdate` can land in — the reason
 * `bubble-actions.ts` wraps its identical call. Written once because the guard
 * (not the node name) is the thing worth keeping identical.
 */
function isNodeActive(editor: Editor | null | undefined, type: string): boolean {
  if (!editor || typeof editor.isActive !== "function") return false;
  try {
    return editor.isActive(type);
  } catch {
    // Torn-down instance: `isActive` read ProseMirror state that no longer exists.
    return false;
  }
}

/**
 * Is the caret inside a table? Every site that asks "table?" for the bubble goes
 * through here, so the store and the component cannot answer it differently.
 * (`TableHandles` and the press handler ask for their own purposes and never feed
 * this gate.)
 */
export function isTableActive(editor: Editor | null | undefined): boolean {
  return isNodeActive(editor, "table");
}

/** Is the caret inside a `codeBlock`? The table probe's guard, for the same reason. */
export function isCodeBlockActive(editor: Editor | null | undefined): boolean {
  return isNodeActive(editor, "codeBlock");
}

/**
 * Would a target of `type` render any row in the bubble's action row?
 *
 * THE one rule, shared by the store's open guard and `ContextBubble`'s render
 * gate. It used to exist twice — `selectionBubbleHasRows` here and
 * `surface.visible` in the component — so a host config that emptied a section
 * could be refused by one and accepted by the other.
 *
 * `inCodeBlock` / `tableMenu` are the CALLER's reads rather than an `editor`
 * parameter because the two reach the answer differently: the store asks
 * imperatively, while the component needs its `$derived` subscribed to
 * `caretTick`, which only the component can do.
 */
export function bubbleActionRowVisible(
  type: "text" | "link" | "image",
  menus: EditorMenusConfig,
  readonly: boolean,
  inCodeBlock: boolean,
  tableMenu = false,
): boolean {
  // The on-request table bubble renders the table group ALONE (its text rows are
  // suppressed), so the row question is asked of THAT list.
  if (type === "text" && tableMenu) {
    return !readonly && resolveSelectionTableActions(menus).length > 0;
  }
  // A code-block selection renders copy actions only (see
  // `resolveCodeBlockSelectionActions`), so the row question is asked of THAT
  // list — otherwise the store would open a target the component then hides.
  if (type === "text" && inCodeBlock) {
    return resolveCodeBlockSelectionActions(menus, readonly).length > 0;
  }
  return resolveMenuActionsMemo(type, readonly, menus).length > 0;
}

export type ContextMenuTarget = {
  /** The bubble only ever targets link/image (hover + readonly click) or
   * text (selection). There is no `'table'` target: the table UI is the
   * Notion-style row/column handles (TableHandles.svelte), so this stays a
   * strict subset of `MenuTargetType`, which types the action registry's ctx
   * shape and `runMenuAction`'s dispatched `actionType`. */
  type: "text" | "link" | "image";
  x: number;
  y: number;
  below: boolean;
  el: HTMLElement;
  href?: string;
  src?: string;
  /**
   * The selection this target was placed for, as a `from`/`to` pair.
   *
   * Part of the bubble's OBSERVABLE identity, not bookkeeping: the copy
   * confirmation is keyed on the range and the mark toggles are re-probed on
   * every render, so `sameContextMenu` compares it and a bubble whose selection
   * genuinely moved always re-renders. A hover/anchor bubble has no selection
   * and leaves both unset.
   */
  selFrom?: number;
  selTo?: number;
  /**
   * Opened ON REQUEST by `openTableMenu` (`Alt+Shift+T` / the ContextMenu key in a
   * table): the bubble carries the table group alone. The automatic selection
   * bubble never does — merge/split is on demand through `TableCellHandle`.
   */
  tableMenu?: boolean;
};

export function createContextMenuState(opts: {
  getEditor: () => Editor | null;
  getContainerEl: () => HTMLElement | null | undefined;
  getReadonly: () => boolean;
  getOpenMenu: () => string | null;
  getMenus?: () => EditorMenusConfig;
  /**
   * The per-transaction counter, OWNED BY THE SHELL — see `caret-tick.svelte.ts`.
   *
   * It used to be created here, and that coupling was the defect: the counter is
   * an EDITOR-WIDE "the document or caret moved" signal (the layout hint in
   * `Editor.svelte` reads it too), while this store is one of its consumers. The
   * shell owns the editor-wide graph, so it owns the counter and its teardown;
   * the accessors below are a forwarding seam for the surfaces mounted through
   * this store. See docs/details/editor-bubbles.md §The caret tick.
   *
   * Optional because this store is also on the `internals` seam, where a host can
   * drive it with no shell at all — and a bubble mounted that way still needs the
   * edge. Omitted, the store creates its own and releases it in `destroy()`;
   * supplied, the counter outlives this store, which is the point.
   */
  caretTick?: CaretTickStore;
  /**
   * Closes the selection bubble's palette panels (ctxColor/ctxHighlight).
   * Fired whenever the menu closes: palettes are subordinate to the text
   * bubble and die with it, wherever it dies — selection change, outside
   * press, blur, Escape, scroll-away.
   */
  closeOrphanPalettes?: () => void;
}) {
  // `$state.raw`: the target is only ever REPLACED wholesale by the `setMenu`
  // funnel, never mutated field-wise — a deep proxy would be a fresh one per
  // scroll-frame replacement. See docs/details/editor-bubbles.md.
  let contextMenu = $state.raw<ContextMenuTarget | null>(null);
  //
  // ONE latch with a REASON, and the reason is the point rather than the
  // tidiness: each release names the reason it clears, and a release that does
  // not match is a no-op. A `selectionUpdate` must NOT clear a drag in
  // progress, which is precisely what a `boolean` setter cannot express. It
  // stays `$state` because `mount-editor.ts` reads it.
  //
  // See docs/details/editor-bubbles.md §"No selection menu right now".
  let selectionBlock = $state<"pointer" | "outside" | null>(null);
  let contextMenuEl = $state<HTMLDivElement | null>(null);

  let activeContextEl: HTMLElement | null = null;
  let keepOpenForKeyboardFocus = false;
  // The ticket for `focusContextMenu`'s continuation. It and the flag above are
  // SHARED, and two opens can be in flight at once (`tick()` resolves for both
  // in one flush), so without it the first open's `finally` cleared the latch
  // the second had just set. A plain counter, not `$state`: nothing renders
  // from it, and it is a ticket like `panel.svelte.ts`'s `openEpoch`.
  let focusMenuEpoch = 0;
  // Whether the bubble currently holds DOM focus. Driven by the component's
  // `focusin`/`focusout` pair (focus EVENTS, never an `activeElement` read —
  // inside a shadow root that is the shadow HOST, and every `contains` test
  // fails). The close funnel reads it to decide whether a close that did not
  // come from a keydown has to hand the caret back.
  let bubbleFocused = false;
  // The counter comes IN from the shell in the shipped wiring — see the opt for
  // why it is the shell's rather than this store's. Both accessors below forward
  // it, so a surface wired through this store keeps one handle for the bubble and
  // its palettes. The fallback owns only what it created: `destroy()` must not end
  // a signal whose other consumers are still mounted.
  const ownsCaretTick = opts.caretTick === undefined;
  const caretTick = opts.caretTick ?? createCaretTick();

  /**
   * The shared LINK FORM, in its own store — see `state/link-form.svelte.ts`.
   *
   * It is a CHILD of this one, and the relationship is deliberate in both
   * directions: the bubble DRIVES the form's lifecycle (the funnel clears its
   * flags, the image and text arms re-seed its mirror, the panel's close hook
   * focuses the document back), and the form reads the bubble for exactly one
   * thing — whether the current target is a LINK, which is what decides the
   * draft target it commits to.
   *
   * The form's OWN state — the drafts, the two bound elements, the mirror and
   * the epoch — is not here, and nothing in this file writes it. The accessors
   * further down delegate, so the components bind one surface and the state
   * has one home.
   */
  const link = createLinkFormState({
    getEditor: () => opts.getEditor(),
    getReadonly: () => opts.getReadonly(),
    getContextTarget: () => contextMenu,
    // The bubble MUST close before the panel's link form opens: there is one
    // shared form behind two render gates, and both being live at once means
    // two visible "Edit link" dialogs editing one URL, with the same bind
    // targets bound twice.
    onBeforeOpen: () => {
      if (contextMenu) setMenu(null);
    },
    // The panel's close hands the caret back to the document; the bubble's own
    // close path keeps the selection it acts on.
    onAfterClose: () => {
      refocusIfSlotFree({
        getEditor: opts.getEditor,
        getOccupied: opts.getOpenMenu,
      });
    },
  });

  /**
   * The IMAGE bubble's alt-text form, in its own store — the sibling of `link`
   * above, and the same division of labour: the bubble drives the form's
   * lifecycle (the funnel closes it whenever the bubble dies, `runEditImageHook`
   * opens it), and the form's state has one home.
   *
   * No `getContextTarget`: unlike the link form it has no draft-target question,
   * because its opener has already parked the selection on the image it edits.
   */
  const imageAlt = createImageAltFormState({ getReadonly: () => opts.getReadonly() });

  // Teardown latch, declared with the rest of the module state rather than
  // next to the refresh coalescer below: `announce` reads it, and a
  // TDZ-looking reference far above its declaration reads as one.
  const latch = createLatch();
  // The blank-then-write channel, shared with the panel family
  // (`state/live-message.svelte.ts`): a region speaks a text CHANGE, so a
  // repeated sentence has to leave it empty for one task first. `announce` keeps
  // its local name because the whole store calls it, and the channel's own latch
  // is what refuses a write after teardown.
  const live = createLiveMessage();
  const announce = live.announce;

  // Hover choreography (arm-on-hover, grace-close) lives in its own module;
  // this state owns the bubble itself. The funnels below are passed in so
  // every write still goes through setMenu.
  const hover = createHoverTracker({
    getMenus: () => opts.getMenus?.() ?? editorMenus,
    getContainerEl: opts.getContainerEl,
    isFormOpen: () => link.contextLinkOpen || imageAlt.open,
    getMenu: () => contextMenu,
    getMenuEl: () => contextMenuEl,
    openMenu: (type, el) => openContextMenu(type, el),
    closeMenu: () => setMenu(null),
    refresh: () => refreshContextMenu(),
  });

  function onWindowPointerMove(e: PointerEvent, openPanelEl: HTMLDivElement | null) {
    hover.onWindowPointerMove(e, openPanelEl);
  }

  //
  // Every write to `contextMenu` goes through this funnel. `null` closes the
  // menu and releases its anchor; the bubble's palettes are subordinate to it
  // and die with it. A null write on a *fully closed* state is a no-op — but
  // when only the link form is open the write must STILL run: the reset
  // clears the stale flag that would otherwise gate `refreshContextMenu`
  // forever. See docs/details/editor-bubbles.md §The funnel.
  /**
   * The funnel's THREE before-the-write predicates, read together in one
   * place: ORDER is the only thing enforcing the rule, so one function makes
   * it unrepresentable. `noPriorBubble` is a LOCAL and is not returned.
   */
  function captureFunnelState(next: ContextMenuTarget | null): {
    replacesTarget: boolean;
    formTakesOver: boolean;
  } {
    const noPriorBubble = contextMenu === null;
    return {
      replacesTarget: next !== null && !noPriorBubble && !sameContextTarget(next, contextMenu!),
      formTakesOver: next !== null && noPriorBubble && (link.contextLinkOpen || imageAlt.open),
    };
  }

  function setMenu(menu: ContextMenuTarget | null) {
    // Teardown latch, and it belongs on the FUNNEL rather than on each
    // opener: `announce` and `focusContextMenu` already carry one, but every
    // write to `contextMenu` and to the form flags goes through here, so this
    // is the single place that has to refuse. Without it a post-teardown
    // `openContextMenu`/`openTableMenu`/`openLinkForm` resurrected the store —
    // a live `$state.raw` write plus a retained anchor DOM node — which is
    // exactly the outcome `destroy()` ends with `setMenu(null)` to prevent.
    // `destroyed` means "not reachable from a live editor", so the
    // `menu === null` writes below are equally unwanted here.
    if (!latch.guard()) return;
    if (menu === null) hover.clearTimers();
    else {
      // A bubble that opened AFTER the hover armed its timer must not be
      // REPLACED by that timer when it fires.
      //
      // The hover arms for one element and opens a bubble for it after
      // `showDelay`; anything that opens a bubble for a DIFFERENT element
      // in that window — a keyboard selection opening the text bubble, the
      // table bubble — is the newer surface, and the armed timer would
      // take it over. The hover's OWN fire is not affected: its timer has
      // already dropped itself, so `pendingTarget()` reads null.
      const pendingHover = hover.pendingTarget();
      if (pendingHover && pendingHover !== menu.el) hover.cancelPendingOpen();
    }
    if (menu === null && contextMenu === null && !link.contextLinkOpen && !imageAlt.open) return;
    // Both predicates are read BEFORE the write below, or they are
    // unreachable: `contextMenu = menu` a few lines on makes
    // `contextMenu === null` false for every non-null `menu`.
    const funnel = captureFunnelState(menu);
    // The LINK MIRROR belongs to a LINK bubble, and this is where the two are
    // kept in step: the bubble reads `linkHref || contextMenu.href`
    // (`ContextBubble.liveHref`), which cannot tell a live mirror from a
    // leftover one — so a target that carries no link of its own must leave the
    // field empty.
    //
    // HERE, rather than at each opener, because the opener cannot answer the
    // question: `closeSubordinateForms` runs on three arms of this funnel
    // (`!menu`, `replacesTarget`, `formTakesOver`) and a non-link bubble opening
    // with NO prior bubble and no live form reaches none of them, so
    // `openContextMenu`, `openTableMenu` and `refreshContextMenu` each used to
    // hand-write this clear for that gap. A fourth opener would have had to
    // re-derive it; `setMenu` owns `contextMenu`, so it owns the mirror that
    // describes it. Ordering: the link arm's own re-seed (`syncHrefFromAnchor`)
    // runs AFTER this returns, so no seed is undone by it. The `null` arm is
    // `closeSubordinateForms`'s, whose verb clears the pair — the guard here
    // says "a target that is not a link", which is a different question.
    if (menu && menu.type !== "link") link.setMirrorHref("");
    if (funnel.replacesTarget) {
      hover.clearTimers();
      keepOpenForKeyboardFocus = false;
      closeSubordinateForms();
      opts.closeOrphanPalettes?.();
    }
    contextMenu = menu;
    if (!menu) {
      keepOpenForKeyboardFocus = false;
      // NOT `contextLinkHasLink = false` here: `!menu` satisfies the
      // `closeSubordinateForms()` condition at the tail of this function, and
      // that verb owns the pair through `adoptLinkMirror('', false)`. Two
      // writers for one field is how a third mirror field added later gets
      // wired into the verb and missed at this site.
      activeContextEl = null;
      opts.closeOrphanPalettes?.();
      // A close that walks away from live focus drops the caret on
      // `<body>` with the bubble gone. The Escape path reclaims for itself
      // (`handleBubbleKeys`); this is the half it never sees — a wheel
      // scroll, a scrollbar drag, a mobile-keyboard resize, a Tab that
      // moved focus off the last button, an outside press that landed on
      // nothing focusable. `deferDocumentRefocus` is the shared seam for
      // exactly this and self-suppresses when the browser already parked
      // focus somewhere real (the outside-press case).
      if (bubbleFocused) {
        bubbleFocused = false;
        refocusIfSlotFree({
          getEditor: opts.getEditor,
          // "Did a bubble re-open in the microtask?" — this module's own
          // slot, NOT `opts.getOpenMenu` (that is the PANEL slot: a
          // `find`/`link` panel opening there must not cancel a
          // reclaim, and a bubble re-opening must).
          getOccupied: () => (contextMenu ? "ctx" : null),
        });
      }
    }
    // The shared link form lives inside the text/link bubble; the image-alt
    // form lives inside the image bubble. Both die with the bubble, and a stale
    // `contextLinkOpen` would gate refreshContextMenu and silence selection
    // menus forever.
    //
    // Keyed on "is a subordinate form LIVE", never on the incoming type: a
    // geometry-only refresh rebuilds the menu from the same anchor, and keying
    // on the type dismissed the form being typed in on every scroll frame.
    // The target change is already handled by the `replacesTarget` branch
    // above; the case it cannot cover is a bubble opening with NO prior bubble
    // — the panel-slot toolbar link form sitting open behind it — which is
    // `formTakesOver`.
    //
    // The `replacesTarget` arm is a RE-ASSERTION: the branch above already ran
    // the reset. It earns its place for a rewiring host, whose panel-slot
    // close hook can call this module's exported `openLinkForm` and set
    // `contextLinkOpen` synchronously between the two blocks. In the shipped
    // wiring nothing sets the flag there, so the arm is a no-op; deleting it
    // would trade a silent host-wiring bug for a documented one.
    if (!menu || funnel.replacesTarget || funnel.formTakesOver) {
      closeSubordinateForms();
    }
  }

  /**
   * The bubble's subordinate forms, closed — the ONE writer for the flags on the
   * FUNNEL's close paths, so the conditions that reset them cannot disagree
   * about the list. A form's OWN close (`ContextBubble`'s `closeEditForm` /
   * `closeImageForm`) writes its own flag directly: it closes one surface, not
   * the pair, and the link arm deliberately keeps `linkHref` for the preview
   * card the close returns to.
   *
   * BOTH halves belong to their own stores (`state/link-form.svelte.ts`,
   * `state/image-alt-form.svelte.ts`): the bubble owns the funnel's decision of
   * WHEN to close a form, and each store owns what closing means for its state.
   *
   * **The `linkHref` half is a side effect here, and the funnel does not rely on
   * it.** `setMenu` clears the mirror itself, through `setMirrorHref('')`, for
   * any target it installs that is not a link — so which of its arms reach this
   * verb is no longer a question the mirror's correctness turns on. This call is
   * the shared form's reset, and the mirror goes with it because the link store
   * keeps the two fields in one verb.
   */
  function closeSubordinateForms(): void {
    link.closeSubordinateForms();
    imageAlt.close();
  }

  /** Close the menu (releasing its anchor and subordinates). */
  function close() {
    setMenu(null);
  }

  async function focusContextMenu() {
    if (!contextMenu || !latch.guard()) return;
    // This open's ticket. The check below and the one in `finally` both need
    // it: a newer open owns the latch now, and this continuation must neither
    // rove the older surface nor retire the newer open's suppression.
    const epoch = ++focusMenuEpoch;
    keepOpenForKeyboardFocus = true;
    try {
      await tick();
      // The state may have closed (or been torn down) across the tick;
      // roving a detached node would strand the keyboard.
      if (epoch !== focusMenuEpoch || !latch.guard() || !contextMenu) return;
      // `focusEdge`, the shared seam — see the note on the other bubble's
      // focus-on-open. Both bubbles are the pair the module most wants
      // identical.
      focusEdge(contextMenuEl, BUBBLE_ROVE_SELECTOR, "first");
    } finally {
      queueMicrotask(() => {
        // Latch-guarded like every other write in this store: this runs a
        // microtask later, so a teardown can land between the open and it.
        // Ticket-guarded for the sibling case: a newer open's continuation
        // may have armed the same flag after this one took its ticket, and
        // clearing it here would let a `focusout` from that open's own
        // `focusEdge` close the bubble the keyboard had just entered.
        if (epoch !== focusMenuEpoch || !latch.guard()) return;
        keepOpenForKeyboardFocus = false;
      });
    }
  }

  /** Element-anchor geometry → bubble position: the counterpart of
   * `placeAtSelection` below, shared by the open path (`openContextMenu`)
   * and the reposition path (`repositionContextMenu`) so the midpoint-x rule
   * and `CONTEXT_MENU_FLIP_PX` live here once. */
  function placeAtAnchor(
    rect: DOMRect,
    base: Omit<ContextMenuTarget, "x" | "y" | "below">,
  ): ContextMenuTarget {
    const { y, below } = flipAboveBelow(rect, CONTEXT_MENU_FLIP_PX);
    return { ...base, x: rectMidX(rect), y, below };
  }

  function openContextMenu(type: "link" | "image" | "text", el: HTMLElement) {
    // `setMenu` latches too, but this opener writes `activeContextEl` BEFORE
    // reaching the funnel — and `activeContextEl` is the retained DOM node,
    // which is the half teardown must not leave behind.
    if (!latch.guard()) return;
    const rect = el.getBoundingClientRect();
    activeContextEl = el;
    const href = type === "link" ? (el.getAttribute("href") ?? undefined) : undefined;
    setMenu(
      placeAtAnchor(rect, {
        type,
        el,
        href,
        src: type === "image" ? (el.getAttribute("src") ?? undefined) : undefined,
      }),
    );
    // The ANCHOR writer, and the ONLY mirror write an opener still owns: `''` is
    // the tail because a fresh open has no prior menu to inherit a copy from,
    // and a link with no `href` attribute must still clear the field rather
    // than leave the previous link's URL in it.
    //
    // The other two target types write nothing here. A bubble that is not a
    // link carries no URL of its own, and that clear belongs to the funnel
    // (`setMenu`), which is the one place that knows every target this store
    // can install — including the ones whose arm reaches neither
    // `replacesTarget` nor `formTakesOver`.
    if (type === "link") link.syncHrefFromAnchor(el, "");
  }

  /** The selection's on-screen box plus the range it came from, or `null`
   * when the view cannot produce one (destroyed/detached).
   *
   * Its own function because TWO decisions need it and `coordsAtPos` is the
   * layout-forcing read: "is the anchor still visible" and "where does the
   * bubble go". `repositionContextMenu` runs from the capture-phase window
   * scroll/resize bundle — once per frame for as long as a text bubble is open,
   * on every scroller on the page — so the two callers share one read rather
   * than taking two. The range rides along because it is part of the target's
   * identity (`selFrom`/`selTo`, `sameContextMenu`). */
  function readSelectionGeometry(editor: Editor): SelectionGeometry | null {
    try {
      const { from, to } = editor.state.selection;
      const start = editor.view.coordsAtPos(from);
      const end = editor.view.coordsAtPos(to);
      return {
        box: {
          top: Math.min(start.top, end.top),
          bottom: Math.max(start.bottom, end.bottom),
          left: Math.min(start.left, end.left),
          right: Math.max(start.right, end.right),
        },
        from,
        to,
      };
    } catch {
      // Destroyed/detached view — the caller drops the bubble.
      return null;
    }
  }

  /** Geometry → bubble position, from a geometry the caller already holds. */
  function placeAtSelectionGeometry(
    geometry: SelectionGeometry,
    base: { type: "text" | "link" | "image"; el: HTMLElement; href?: string; src?: string },
  ): ContextMenuTarget {
    const { box, from, to } = geometry;
    const { y, below } = flipAboveBelow(box, CONTEXT_MENU_FLIP_PX);
    return {
      ...base,
      x: rectMidX(box),
      y,
      below,
      selFrom: from,
      selTo: to,
    };
  }

  /** Selection geometry → bubble position, for the open paths only.
   * `repositionContextMenu` does NOT come through here: it reads the geometry
   * itself so `anchorIsVisible` can share the same one. */
  function placeAtSelection(
    editor: Editor,
    base: { type: "text" | "link" | "image"; el: HTMLElement; href?: string; src?: string },
  ): ContextMenuTarget | null {
    const geometry = readSelectionGeometry(editor);
    if (!geometry) return null;
    return placeAtSelectionGeometry(geometry, base);
  }

  function canMergeOrSplit(editor: Editor): boolean {
    try {
      return mergeOrSplitEnabled(editor);
    } catch {
      return false; // a torn-down editor has no cell to act on
    }
  }

  function openTableMenu(): boolean {
    // Same teardown latch as `openContextMenu`; the boolean is the contract
    // callers dispatch on, so a destroyed store reports "did not open".
    if (!latch.guard()) return false;
    const menus = opts.getMenus?.() ?? editorMenus;
    // `sectionActionIds`, not `menus.table.edit.length`: the resolver is what
    // survives the one host config the resolver exists for —
    // `{ enabled: true, table: { event: 'handle' } }` — which has no `edit`
    // list at all. Reachable from two raw DOM keydown paths in
    // `mount-editor.ts`, one of which has already called `e.preventDefault()`,
    // so the browser's own menu was eaten and nothing opened. The resolver
    // also carries the `warnOnce` breadcrumb.
    if (
      opts.getReadonly() ||
      !menus.enabled ||
      menus.table?.event !== "handle" ||
      !sectionActionIds(menus.table, "edit", "table")?.length
    )
      return false;
    if (!bubbleActionRowVisible("text", menus, false, false, true)) return false;
    const editor = liveEditor(opts.getEditor());
    if (!editor || !isTableActive(editor) || !canMergeOrSplit(editor)) return false;
    const containerEl = opts.getContainerEl();
    if (!containerEl) return false;
    // After the fallible placement, for the reason the same ordering note
    // gives in `refreshContextMenu`: clearing the anchor first stranded an
    // open link/image bubble on a null one whenever `coordsAtPos` threw.
    const placed = placeAtSelection(editor, { type: "text", el: containerEl });
    if (!placed) return false;
    const menu: ContextMenuTarget = { ...placed, tableMenu: true };
    activeContextEl = null;
    // No mirror write: a text target carries no link URL, and `setMenu` clears
    // the field for every target that is not a link — including this one, whose
    // arm (no prior bubble, no live form) is exactly the one the funnel's three
    // `closeSubordinateForms` arms do not reach.
    setMenu(menu);
    return true;
  }

  /**
   * The teardown latch, on the entry points that write state before the funnel
   * could refuse.
   *
   * `setMenu`, `openContextMenu`, `openTableMenu`, `openLinkForm` and
   * `blockSelectionMenu` all guard, each with the reason that applies to it.
   * These are NOT neutralised the way `runMenuAction` is:
   *
   *  - `refreshContextMenu` writes `activeContextEl`, and `repositionContextMenu`
   *    writes it and the link mirror, BEFORE the funnel refuses;
   *  - `onDocPointerDown` writes `selectionBlock` on two arms — which the
   *    `blockSelectionMenu` docstring calls out as a latch `destroy()` already
   *    cleared;
   *  - and the two reposition paths each pay two `coordsAtPos` layout reads per
   *    keystroke, which is work against a destroyed store.
   *
   * In-repo the listeners are already gone and the editor already dead by the
   * time the latch closes, so nothing reaches these — that is an accident of
   * ORDER, and `docs/details/editor-audit-lessons.md` §27 is the case record for
   * the mistake. It is reachable through the `internals` rewire seam, where a
   * host owns the tiptap instance and calls `shell.destroy()` against a live
   * editor. `surface.dom.test.ts` fences ACCESSORS, not methods.
   */
  function refreshContextMenu() {
    if (!latch.guard()) return;
    const menus = opts.getMenus?.() ?? editorMenus;
    const editor = liveEditor(opts.getEditor());
    if (!editor) return;
    if (!menus.enabled) {
      if (contextMenu) setMenu(null);
      return;
    }
    if (link.contextLinkOpen || imageAlt.open || opts.getOpenMenu() === "find") return;
    // One branch, because the two latches it replaces are mutually exclusive in
    // practice (an in-container press cannot also be an outside one) and both
    // answered the same question. `pointer` is named rather than folded into
    // the guard above because it has a distinct consequence: a drag in progress
    // closes a TEXT bubble, because the caret is about to be somewhere else and
    // the menu is describing a position that no longer exists.
    if (selectionBlock) {
      if (selectionBlock === "pointer" && contextMenu?.type === "text") setMenu(null);
      return;
    }
    if (
      contextMenu?.tableMenu &&
      contextMenu.selFrom === editor.state.selection.from &&
      contextMenu.selTo === editor.state.selection.to &&
      canMergeOrSplit(editor)
    )
      return;
    if (menus.text?.event === "selection") {
      // A multi-cell (or merged-cell) `CellSelection` is not a text selection: its
      // actions live on `TableCellHandle`, which the user asks for. Opening the
      // text bubble over it popped a formatting pill the moment a drag across
      // cells ended, and again right after every merge (the merged cell stays
      // selected).
      if (!editor.state.selection.empty && !isCellSelection(editor)) {
        // Bail BEFORE the two `coordsAtPos` layout reads below. A section
        // that resolves to no rows (an empty or typo'd list, a
        // readonly-filtered one) has no surface to place, and this store
        // used to install a target anyway: two forced layouts per keystroke,
        // plus a `contextMenu` that said "open" with no DOM behind it, so
        // `ContextBubble`'s gate hid everything while the hover/grace and
        // focus bookkeeping treated an invisible bubble as live.
        //
        // The close is scoped and matches the arm below: a text bubble that
        // is already up must go when its last row does.
        if (!bubbleActionRowVisible("text", menus, opts.getReadonly(), isCodeBlockActive(editor))) {
          if (contextMenu?.type === "text") setMenu(null);
          return;
        }
        const containerEl = opts.getContainerEl();
        if (!containerEl) return;
        // Destroyed view: `coordsAtPos` fails inside rAF, so the
        // placement cannot produce a target — and an ALREADY-OPEN bubble is
        // left alone rather than closed. That is deliberate and is the safe
        // direction: this method is a REFRESH, and a refresh that cannot
        // compute a position should not destroy the surface it was trying to
        // update.
        //
        // The anchor is cleared AFTER the placement. `placeAtSelection` can
        // return null, and clearing first left an OPEN link/image bubble with a
        // nulled `activeContextEl` — which inverts both guards that key on that
        // field: `anchorIsVisible` skips its container-clipping check, and
        // `repositionContextMenu` runs neither branch, so the bubble freezes and
        // never closes on a detached anchor. A write that has to be paired with
        // a fallible call belongs after it — which is the half of this note that
        // `openTableMenu` below cites as its authority for the same ordering.
        // The RANGE pre-check, before the placement. A text target's position
        // is a function of `from`/`to` (plus layout) and every other field of
        // the target is constant for this branch, so a refresh whose selection
        // is IDENTICAL cannot produce a different answer — and an integer
        // compare is what lets both `coordsAtPos` reads be skipped rather than
        // paid and then discarded by the compare below. The calls that used to
        // pay them for nothing: the second half of one keystroke's double fire
        // (`transaction` + `selectionUpdate` land in one coalesced frame, so
        // the second call sees the same range), and every command that leaves
        // the selection alone.
        //
        // NOT `movedTo`'s epsilon suppression: this comparison is exact, on
        // the field the position is derived from, and a selection that
        // genuinely moved takes the placement below — so the bubble's mark
        // toggles are never stale.
        if (
          contextMenu?.type === "text" &&
          contextMenu.selFrom === editor.state.selection.from &&
          contextMenu.selTo === editor.state.selection.to
        ) {
          // No fallible call between here and the write, so the invariant the
          // note below protects (a text bubble retains no anchor) is safe to
          // keep explicit rather than deferred.
          activeContextEl = null;
          return;
        }
        const menu = placeAtSelection(editor, {
          type: "text",
          el: containerEl,
        });
        if (!menu) return;
        activeContextEl = null;
        // The STATE-write saving, on top of the layout one the range
        // pre-check already took: an identical target must not go through
        // `setMenu`, because a fresh `$state.raw` identity invalidates the
        // bubble's deriveds (`actions`, `tableActions`, `contentKey`). This
        // arm also catches a moved range that lands on the same position.
        //
        // `movedTo`'s epsilon guard is deliberately NOT applied here: that
        // path moves a bubble whose ANCHOR moved; here the content is the
        // selection. See docs/details/editor-bubbles.md §Two identities.
        if (sameContextMenu(contextMenu, menu)) return;
        // No mirror write alongside `activeContextEl = null`: `setMenu` clears
        // the field itself for a target that is not a link, and this arm — a
        // text bubble opening with NO prior bubble and no live form — is one
        // of the cases the funnel's own resets do not reach.
        setMenu(menu);
        return;
      }
    }
    if (contextMenu?.type === "text") {
      setMenu(null);
    }
  }

  const refreshCoalescer = createRafCoalescer();

  /** Coalesced to next frame — the rewiring seam for a host that wires the
   * per-keystroke read itself. NO production caller: `mount-editor.ts`
   * coalesces `transaction`/`selectionUpdate` through its own shared
   * `scheduleUiRefresh`, which calls the IMMEDIATE `refreshContextMenu` so
   * the bubble read and the toolbar read land in the same frame. It is kept
   * for the host that replaces the shell, and it is pinned as a name by
   * `surface.dom.test.ts`.
   *
   * Same shared `createRafCoalescer` as the toolbar — and, like it, ALLOCATED
   * PER MOUNT whether or not anything calls it. Every OTHER store's coalescer
   * backs a live path, so nobody should add a SECOND coalescing layer on top
   * of this one, which is the one mistake its existence invites.
   *
   * No latch check inside: the coalescer's own latch already refuses to run a
   * queued frame after teardown, and `refreshContextMenu` guards its own entry. */
  function refreshContextMenuDeferred() {
    refreshCoalescer.schedule(refreshContextMenu);
  }

  /**
   * Floating surfaces may only follow their anchor while the anchor is
   * visible inside the viewport AND the editor container. The viewport check
   * alone is not enough: an ancestor scroller (the editor card's internal
   * scroll area) clips the anchor without changing its rect, so a link
   * scrolled out of the card can still sit in the viewport — there it must
   * close, not float over the toolbar/chrome. (The check itself lives in
   * placement.ts.)
   *
   * **BOTH rects are the caller's, and that is the whole signature.** Each
   * caller needs the same one twice — once to answer "is the anchor still
   * visible" and once to place the bubble — so a caller that had no slot to
   * pass them through was re-reading, at three forced layouts per frame
   * against the text path's two.
   *
   * `null` in either slot is a specific answer, not a default: a null
   * `textGeometry` (the view could not produce one) is a CLOSE for a text
   * bubble — named at the read that failed, rather than swallowed by a
   * `catch { return false }` at the call — while a null `anchorRect` on the
   * element path means the caller had nothing to measure and the answer is
   * the permissive one the tail returns.
   */
  function anchorIsVisible(
    textGeometry: SelectionGeometry | null,
    anchorRect: DOMRect | null,
  ): boolean {
    const containerEl = opts.getContainerEl();
    const containerRect = containerEl?.getBoundingClientRect();
    if (!containerRect) return false;
    if (activeContextEl && activeContextEl !== containerEl) {
      return anchorRect ? anchorVisibleInContainer(anchorRect, containerRect) : true;
    }
    if (contextMenu?.type === "text") {
      if (!textGeometry) return false;
      return anchorVisibleInContainer(textGeometry.box, containerRect);
    }
    return true;
  }

  /** Did the geometry change enough to be worth a new `contextMenu` identity?
   *
   * `contextMenu` is one `$state.raw` signal, and every replacement
   * invalidates the bubble's `actions` / `tableActions` deriveds (which
   * allocate two arrays plus two `Set`s and re-run the registry lookup) and
   * `contentKey` (four `map`/`join` results). Sub-pixel scroll and resize
   * frames produce an identical shape, so they paid all of that for nothing.
   * The rendered position is unaffected: below the epsilon the two values are
   * already within a half-pixel of each other. */
  function movedTo(
    prev: { x: number; y: number; below: boolean },
    next: { x: number; y: number; below: boolean },
  ): boolean {
    return (
      Math.abs(next.x - prev.x) > REPOSITION_EPSILON_PX ||
      Math.abs(next.y - prev.y) > REPOSITION_EPSILON_PX ||
      next.below !== prev.below
    );
  }

  function repositionContextMenu() {
    if (!latch.guard()) return;
    if (!contextMenu) return;
    if (contextMenu.type === "text") {
      repositionTextBubble();
      return;
    }
    if (activeContextEl) {
      // Detached anchor (row deleted under an open bubble): close instead
      // of jumping to 0,0. Read BEFORE the visibility check, so the one
      // rect this frame needs is taken once and shared with both decisions.
      if (isDetached(activeContextEl)) {
        setMenu(null);
        return;
      }
      const rect = activeContextEl.getBoundingClientRect();
      if (!anchorIsVisible(null, rect)) {
        setMenu(null);
        return;
      }
      // The ANCHOR writer again, mid-scroll: the menu's own copy is the
      // fallback because the bubble is open and already carries the href it
      // was opened with, and re-reading a detached anchor is the case the
      // `isDetached` guard two lines above already excluded.
      const href = link.syncHrefFromAnchor(activeContextEl, contextMenu.href);
      const prev = contextMenu;
      const next = { ...placeAtAnchor(rect, prev), href };
      if (!movedTo(prev, next)) return;
      setMenu(next);
      return;
    }
    // No anchor element for a non-text target. Unreachable from the shipped
    // wiring — `openContextMenu` sets `activeContextEl` for both link and
    // image, and a text target went to `repositionTextBubble` above — but the
    // container check is NOT skipped for it, and must not be: folding the rect
    // read inward is only safe if the container-clipping test comes with it,
    // or a bubble whose container has gone away stops closing.
    if (!anchorIsVisible(null, null)) setMenu(null);
  }

  /**
   * The text-selection bubble's reposition — its own function so the ONE
   * selection read can be threaded through both decisions, and so it is only
   * read for a target that needs it: a link/image bubble is anchored to an
   * element and takes none of this.
   */
  function repositionTextBubble() {
    // A destroyed or missing editor means no geometry, and a missing geometry
    // is a close — named at the read that failed rather than at each consumer.
    const editor = liveEditor(opts.getEditor());
    const geometry = editor ? readSelectionGeometry(editor) : null;
    if (!anchorIsVisible(geometry, null)) {
      setMenu(null);
      return;
    }
    // `anchorIsVisible` returns false for a text bubble without a geometry,
    // so the two are in lockstep past this point.
    if (!editor || !geometry) return;
    // An empty selection closes the bubble.
    if (editor.state.selection.empty && !contextMenu?.tableMenu) {
      setMenu(null);
      return;
    }
    // Capture the OLD identity before the funnel write, same ordering
    // rule `setMenu` documents for its own predicates. `movedTo` takes both
    // sides as arguments rather than reading `contextMenu` itself, so the
    // comparison's second operand is visible at the call site.
    //
    // The guard replaces that assertion. `repositionContextMenu` has already
    // returned on a null menu, so this is unreachable — but "unreachable" was
    // exactly what the `!` asserted, and a checked read costs nothing next to
    // `readSelectionGeometry`'s `nodesBetween` walk above.
    const prev = contextMenu;
    if (!prev) return;
    const next = placeAtSelectionGeometry(geometry, prev);
    if (!movedTo(prev, next)) return;
    setMenu(next);
  }

  function onDocPointerDown(
    e: PointerEvent,
    openPanelEl: HTMLDivElement | null,
    openTriggerEl: HTMLElement | null,
    closeMenu: () => void,
  ) {
    if (!latch.guard()) return;
    const t = composedElementFromEvent(e);
    if (openPanelEl) {
      if (openPanelEl.contains(t)) return;
      if (!openTriggerEl?.contains(t)) closeMenu();
      else return;
    }
    if (contextMenuEl?.contains(t)) return;
    const containerEl = opts.getContainerEl();
    if (containerEl?.contains(t)) {
      selectionBlock = "pointer";
      if (contextMenu && (contextMenu.type === "link" || contextMenu.type === "image")) {
        setMenu(null);
      }
      return;
    }
    selectionBlock = "outside";
    setMenu(null);
  }

  function onDocPointerUp() {
    if (!latch.guard()) return;
    // Releases ONLY the drag. An `outside` press is released by the next
    // `selectionUpdate` instead, because a press outside the editor is cleared
    // by the caret moving, not by the finger lifting — the two releases
    // answer different events.
    if (selectionBlock !== "pointer") return;
    selectionBlock = null;
    refreshContextMenu();
  }

  /** `hook: 'editImage'` — open the image bubble's alt-text form.
   *
   * A thin adapter now that the form's state has its own store: the hook owns
   * the dispatch decision, and `openForm` owns the selection move, the draft
   * seed and the focus continuation.
   */
  function runEditImageHook(editor: Editor, menu: ContextMenuTarget): boolean {
    return imageAlt.openForm(editor, menu);
  }

  /**
   * `hook: 'bubbleLink' | 'editLink'` — open the shared link form, for the
   * selection (`bubbleLink`) or for the anchor (`editLink`).
   *
   * The `editLink` branch is this file's most delicate async path: it parks the
   * caret, opens the form, then re-seeds from the mark only while the bubble and
   * the editor behind it are still the same two objects. It reads as its own
   * procedure; it is not registry dispatch.
   */
  function runLinkHook(
    editor: Editor,
    menu: ContextMenuTarget,
    hook: "bubbleLink" | "editLink",
  ): boolean {
    // Opening the link form is an edit operation — never in view mode.
    if (opts.getReadonly()) return false;
    if (hook === "editLink") {
      // Caret first, form second: the form seeds from the selection,
      // so moving before opening is what makes the seed post-move
      // correct. Opening first means re-seeding after the move instead.
      try {
        const pos = editor.view.posAtDOM(menu.el, 0);
        if (typeof pos !== "number" || focusedChain(editor).setTextSelection(pos).run() === false)
          return false;
      } catch {
        // `posAtDOM` throws on a detached DOM, and the chain throws on a
        // destroyed editor — both mean the caret could not be parked on
        // the anchor, so the link form must not open (it would seed from
        // a selection that is not where the link is).
        return false;
      }
      hover.clearTimers();
      // Flag-first open is handled inside openLinkForm; re-seed the
      // anchor's href/text when the form holds no draft. Guarded:
      // the form may have closed during the tick (Escape), and the
      // reseed must not pollute the next open.
      const seed = menu.href ?? "";
      const anchorEl = menu.el;
      // Fire-and-forget by design (the form focuses after its tick);
      // `fireAndForget` keeps a torn-down tick from rejecting into an
      // unhandled rejection — the guards inside still bail.
      //
      // `opened`, not a ticket read back out of `linkFormEpoch`: the
      // supersede check lives inside `openLinkForm`, next to the
      // increment that took the ticket, because the two early returns
      // above it mean "whatever the counter holds after the call" is
      // not reliably this open's. See its docstring.
      fireAndForget(
        link.openLinkForm(seed, "accumulate").then((opened) => {
          // False covers declined (readonly/teardown), superseded by a
          // later open, and closed across the tick — all three mean
          // "this open must not seed anything".
          if (!opened) return;
          if (!link.contextLinkOpen) return;
          // The bubble must still be open AND still be the one
          // this form belongs to. A null `contextMenu` is a
          // FAILURE, not a pass: the bubble closed and the
          // panel-slot toolbar form took the slot over, and the
          // remaining guards (`contextLinkOpen`,
          // `isSameLiveEditor`) are both true for that surface —
          // so a closed bubble's anchor text would be written
          // into the live toolbar form.
          // `sameContextTarget`, so the "still the one this form
          // belongs to" test cannot drift from `setMenu`'s
          // `replacesTarget` (the same rule, opposite polarity).
          if (!sameContextTarget(contextMenu, { type: "link", el: anchorEl })) return;
          // …and when the editor behind this form was replaced
          // (the load-failure Retry builds a new instance). Reading
          // `getAttributes` off the old one would write the detached
          // document's href into the live form. This is the same
          // identity + destroyed pair `panel-focus.ts` checks.
          if (!isSameLiveEditor(opts.getEditor, editor)) return;
          // The MARK reader. Read first, write second, so a throw from
          // `getAttributes` (editor torn down mid-open) cannot leave the
          // form half-seeded with a URL but no display text. The write is
          // CONDITIONAL — a non-empty mark only — which is this site's own
          // policy and not the one `openLinkForm` uses; see `markHref`.
          const href = link.markHref(editor);
          if (href) {
            link.setMirrorHref(href);
            if (!link.contextLinkUrl) link.contextLinkUrl = href;
          }
          // Capped like every other seed. The anchor's text is arbitrary
          // document content, and it is written into a `$state` a bound
          // `<input>` holds — the same ceiling `openLinkForm` puts on its own
          // selection seed, so a pasted link wrapping a large block cannot put
          // a multi-megabyte string on the form.
          // `Array.from` then slice, never `String#slice`: a UTF-16 cut can
          // split a surrogate pair and put a lone surrogate into the field —
          // the same hazard `ImageForm`'s `clampedAlt` and `sanitizeImageAlt`
          // are written around.
          const anchorChars = Array.from((menu.el.textContent ?? "").trim());
          const anchorText =
            anchorChars.length <= FIND_SEED_MAX_CHARS
              ? anchorChars.join("")
              : anchorChars.slice(0, FIND_SEED_MAX_CHARS).join("").trimEnd();
          if (anchorText && !link.contextLinkText) link.contextLinkText = anchorText;
        }),
      );
      return true;
    }
    // bubbleLink: fresh form for the selection under the bubble.
    // Fire-and-forget, same contract as the `editLink` branch above: the
    // form focuses after its own `tick`, and a rejection can only be a
    // torn-down tick or a throw from the seeding reads — which
    // `openLinkForm`'s internal guards already absorb. The form is open
    // either way, so there is nothing for the user to be told.
    fireAndForget(link.openLinkForm("", "replace"));
    return true;
  }

  /**
   * The bubble's dispatch: the declarative HOOKS first (each now its own
   * function above), then the registry / `action.run` path and its one
   * `settleActionResult` ladder.
   */
  function runMenuAction(
    action: ContextMenuAction,
    /** `MenuTargetType`, not a copy of it: this is the value handed to
     * `runContextAction`, so the two vocabularies must be the SAME type or a
     * new target type reaches one and is refused by the other. */
    actionType?: MenuTargetType,
  ): boolean | Promise<boolean> {
    const menu = contextMenu;
    const editor = liveEditor(opts.getEditor());
    if (!menu || !editor) return false;
    const targetType = actionType ?? menu.type;
    if (action.hook === "editImage") return runEditImageHook(editor, menu);
    if (action.hook === "bubbleLink" || action.hook === "editLink")
      return runLinkHook(editor, menu, action.hook);
    // `isCopyAction`, not a local `=== 'copy' || === 'copyText'`: this
    // `keepOpen` and `ContextBubble`'s flash predicate are two halves of ONE
    // rule, and when they disagree the bubble closes with no Check icon
    // while `announce('Copied')` still fires. See `COPY_ACTION_IDS`.
    const keepOpen = isCopyAction(action.id);
    // The ANCHOR writer's deepest chain, and the only site that needs all
    // three rungs: the element, the menu's copy, then the field itself. Passed
    // as the tail rather than spelled here so this stays the ONE place the
    // chain exists.
    const liveHref =
      targetType === "link"
        ? link.syncHrefFromAnchor(menu.el, menu.href ?? link.linkHref)
        : menu.href;
    const ctx = {
      type: targetType,
      el: menu.el,
      href: liveHref,
      src: menu.src,
    };
    const registered = lookupContextAction(action.id);
    let result: void | boolean | Promise<boolean>;
    try {
      if (registered && action === registered) {
        result = runContextAction(editor, action.id, ctx);
      } else {
        // An action with NO `run` has nothing to dispatch, and must not
        // report that it worked. `action.run?.()` would yield
        // `undefined`, and `settleActionResult` folds that as
        // `raw !== false` — i.e. SUCCESS — so the bubble closed as if the
        // command had run. `run` is optional in the type and a host `menus`
        // config is plain JS that nothing type-checks: this store is where
        // the two meet, so this is where the invariant belongs.
        //
        // DEV-warn, never a silent no-op: the shape is a config fault, so
        // `warnOnce` is the module's existing answer rather than a fourth
        // logging dialect.
        if (typeof action.run !== "function") {
          warnOnce(
            `unimplemented-action:${action.id}`,
            `Editor: context-menu action "${action.id}" has no run/hook/palette ` +
              `implementation, so pressing it did nothing.`,
          );
          return false;
        }
        // Through `actionAllowedInReadonly`, not `!action.readonlySafe`. The
        // seam is a STRICT `=== true` and a truthiness test is not, so a
        // host registering an action with `readonlySafe: 1` from plain JS
        // has it dispatched HERE, refused by `runContextAction` on the
        // registered path, and dropped at render by `resolveMenuActions` —
        // three answers to one question, from one module.
        if (editor.isEditable === false && !actionAllowedInReadonly(action)) return false;
        result = action.run?.({ editor, ...ctx });
      }
    } catch (error) {
      reportDegradation(contextActionFailedMessage(action.id), error);
      return false;
    }
    const finish = (ok: boolean) => {
      if (ok && !keepOpen && sameContextTarget(contextMenu, menu)) {
        setMenu(null);
      }
      return ok;
    };
    // A REJECTION is a fault, not a decline, so it is logged — the same
    // `settleActionResult` ladder `actions.ts`'s `runContextAction` uses, shared
    // string and all, so both dispatch surfaces and both timings report in one
    // dialect. `finish` is the `onOk` continuation, so it runs on the resolved
    // path only — a rejection must not close the bubble.
    //
    // This is the ONE application of the ladder for this dispatch: it returns
    // an already-settled `boolean | Promise<boolean>`, and the surface awaits
    // it directly. One ladder, applied once, at the surface that owns the
    // outcome.
    return settleActionResult(action.id, result, finish);
  }

  // `contextMenu`/`activeContextEl` are read-only outside the module: every
  // write must go through the setMenu funnel (see its invariant comment) —
  // a raw write would skip the subordinate resets that keep the bubble's
  // palettes and link form from outliving it.
  return {
    get liveMessage() {
      return live.message;
    },
    /**
     * The per-transaction counter, forwarded from the shell's store. Read inside
     * a `$derived` to make that derivation re-run when the caret moves — see
     * `caret-tick.svelte.ts`. `ContextBubble`'s `tableActions` and `rowStates`
     * both need it; an editor-wide consumer reads `shell.caretTick` directly.
     */
    get caretTick() {
      return caretTick.tick;
    },
    bumpCaretTick() {
      // Latch-guarded like every other exported writer: this store is reached
      // from `mount-editor.ts`'s coalesced refresh, which outlives it — so a
      // bump after teardown must refuse rather than write.
      if (!latch.guard()) return;
      caretTick.bump();
    },
    announce,
    get contextMenu() {
      return contextMenu;
    },
    get shouldKeepOpenOnBlur() {
      return keepOpenForKeyboardFocus;
    },
    /**
     * Suppress the selection menu for a NAMED reason, and clear exactly that
     * one. `mount-editor.ts` is the only external caller and it is the module
     * that observes a `selectionUpdate`, so it owns the `outside` half; a
     * reason it does not name is left alone, which is what keeps a drag in
     * progress from being cancelled by a caret move.
     */
    blockSelectionMenu(reason: "outside") {
      // Driven by `mount-editor.ts`'s selection listener, which outlives this
      // store — so it can still fire after teardown and re-arm a latch
      // `destroy()` already cleared.
      if (!latch.guard()) return;
      selectionBlock = reason;
    },
    clearSelectionBlock(reason: "outside") {
      if (!latch.guard()) return;
      if (selectionBlock !== reason) return;
      selectionBlock = null;
    },
    get selectionBlocked() {
      return selectionBlock;
    },
    /**
     * The link form's surface, DELEGATED.
     *
     * The form's state lives in its own store (`state/link-form.svelte.ts`),
     * and these accessors are how the components reach it without knowing
     * that. The delegation is deliberate rather than a prop drilling: the
     * components bind FOUR of these fields, and a bubble store that owned
     * them as its own would be the second home for one form's state.
     */
    get contextLinkOpen() {
      return link.contextLinkOpen;
    },
    set contextLinkOpen(v: boolean) {
      link.contextLinkOpen = v;
    },
    get contextLinkUrl() {
      return link.contextLinkUrl;
    },
    set contextLinkUrl(v: string) {
      link.contextLinkUrl = v;
    },
    get contextLinkInput() {
      return link.contextLinkInput;
    },
    set contextLinkInput(v: HTMLInputElement | null) {
      link.contextLinkInput = v;
    },
    get contextLinkText() {
      return link.contextLinkText;
    },
    set contextLinkText(v: string) {
      link.contextLinkText = v;
    },
    get contextLinkTextInput() {
      return link.contextLinkTextInput;
    },
    set contextLinkTextInput(v: HTMLInputElement | null) {
      link.contextLinkTextInput = v;
    },
    /**
     * The image-alt form's surface, DELEGATED — the link form's accessors
     * above are the same seam for the same reason: the components bind one
     * object and the state (with its teardown guards) has one home.
     */
    get contextImageAltOpen() {
      return imageAlt.open;
    },
    set contextImageAltOpen(v: boolean) {
      imageAlt.open = v;
    },
    get contextImageAlt() {
      return imageAlt.alt;
    },
    set contextImageAlt(v: string) {
      imageAlt.alt = v;
    },
    get contextImageAltInput() {
      return imageAlt.input;
    },
    set contextImageAltInput(v: HTMLInputElement | null) {
      imageAlt.input = v;
    },
    get linkHref() {
      return link.linkHref;
    },
    /**
     * The ONE external write to the link mirror, and it is a verb rather
     * than a setter for the reason the two writers above disagree.
     *
     * A bare property assignment would make the module's own "two sources,
     * two named writers" claim three, with the third living outside the
     * file that documents them and free to take the OPPOSITE policy:
     * `syncHrefFromAnchor` deliberately does not clear when the anchor
     * cannot be read, while this site WANTS `markHref`'s `''` to land when
     * the editor tore down.
     *
     * The pair moves together wherever it is REPLACED wholesale, and does
     * NOT move together where one field is deliberately left alone:
     * `openLinkForm` clears the flag first and only overwrites `linkHref`
     * once the mark and seed have been resolved, and the link-form close
     * hook clears the flag WITHOUT touching `linkHref` — the preview card
     * reads `linkHref` to decide whether the existing link is safe to open.
     * The invariant is therefore the weaker and more useful one: the verb
     * exists so that replacing BOTH is one call, and a site that replaces
     * only one is saying something deliberate.
     *
     * Deliberately not a `$derived` — see the file-local `adoptLinkMirror`.
     * This is a thin delegate: the returned object is built inside the
     * factory, so `closeSubordinateForms` cannot reach a method literal and
     * both have to go through the same local function for "one verb for
     * both" to be true rather than claimed.
     */
    adoptLinkMirror: (href: string, hasLink: boolean) => {
      link.adoptLinkMirror(href, hasLink);
    },
    markHref: link.markHref,
    get contextLinkHasLink() {
      return link.contextLinkHasLink;
    },
    get contextMenuEl() {
      return contextMenuEl;
    },
    set contextMenuEl(v: HTMLDivElement | null) {
      // Guarded for the reason `contextLinkInput` below states. This is the
      // one that mattered most: the anchor node every close path releases,
      // and a value accepted during teardown is a detached node the store
      // still believes it owns.
      if (!latch.guard()) return;
      contextMenuEl = v;
    },
    /**
     * Focus latch, written by the component's `focusin`/`focusout` pair and
     * read only by the close funnel. Not a bindable `$state` field: nothing
     * in a template renders from it, so it must stay off the proxy — only
     * the imperative read inside `setMenu` needs to see it.
     */
    set bubbleFocused(v: boolean) {
      // The component's focusin/focusout pair. A blur that lands during
      // teardown must not re-arm a flag the close funnel just read, so
      // this carries the latch like the rest of the class.
      if (!latch.guard()) return;
      bubbleFocused = v;
    },
    /**
     * Drop the focus latch without closing the bubble.
     *
     * The one caller is `ContextBubble.svelte`'s teardown, which is the only
     * place that can see the bubble going away WITHOUT a close: `menus` is a
     * live host prop, so setting `enabled = false` while the link form is open
     * unmounts the component with the latch still `true` — and the next close
     * then takes `refocusIfSlotFree`'s reclaim and yanks the caret into a host
     * control the user just clicked.
     *
     * A named verb rather than the component writing `bubbleFocused` directly,
     * because the latch is this store's invariant: both close paths read it,
     * and a view writing a store field it does not own is the shape that grows
     * a second writer the next time a surface is added.
     */
    releaseFocusLatch() {
      if (!latch.guard()) return;
      bubbleFocused = false;
    },
    openContextMenu,
    focusContextMenu,
    close,
    openTableMenu,
    refreshContextMenu,
    refreshContextMenuDeferred,
    destroy() {
      keepOpenForKeyboardFocus = false;
      selectionBlock = null;
      bubbleFocused = false;
      // FIRST, before anything that could be observed: the link form's own
      // teardown, whose first act is to bump its epoch so an `openLinkForm`
      // still awaiting `tick()` resolves `false` instead of reaching its
      // focus call.
      //
      // The epoch is the gate that says what it means; the flag is state.
      // The teardown also clears `contextLinkOpen` indirectly, via
      // `setMenu(null)` → `closeSubordinateForms()`, and the post-tick
      // `if (!contextLinkOpen)` check would notice — but that couples "this
      // form may not focus itself after teardown" to an unrelated function's
      // field list.
      //
      // It also releases the form's bound nodes and its DRAFTS, which no
      // close clears on purpose: `accumulate` depends on a draft surviving
      // a re-open, so a close must keep it. That is a correct answer for a
      // close and the wrong one for a TEARDOWN.
      link.beginTeardown();
      imageAlt.beginTeardown();
      refreshCoalescer.destroy();
      // The channel's own teardown drops a queued repaint and blanks the region,
      // so nothing it queued can outlive the store whose region reads it.
      live.destroy();
      // `destroy`, not `clearTimers`: this is the tracker's teardown (the
      // tracker is an `internals` seam, so the public entry point should
      // be the exercised one).
      hover.destroy();
      // Only the counter this store created: the shell's is released by the
      // shell, after this call, so a second consumer — `Editor.svelte`'s layout
      // hint — keeps a live edge for as long as the editor does.
      if (ownsCaretTick) caretTick.destroy();
      // LAST, through the funnel: `setMenu(null)` is what clears
      // `contextMenu`, `activeContextEl` (a retained DOM node), the
      // context-form FLAGS and `keepOpenForKeyboardFocus`. A hand-written
      // copy of those resets here would be invisible to a test that only
      // asserts the flags are false, so the funnel is the only writer.
      // `keepOpenForKeyboardFocus`, `selectionBlock` and `bubbleFocused` stay
      // hand-written: the funnel clears `keepOpenForKeyboardFocus` and
      // `bubbleFocused` on the `!menu` path but knows nothing of the other,
      // and duplicating only what the funnel does not own is the whole point.
      //
      // The `bind:this` nodes below are the funnel's business only in the
      // sense that it does NOT touch them, and Svelte's unmount nulls them in
      // the shipped path. They are nulled here explicitly anyway, so a
      // rewiring host driving this store without a component cannot strand a
      // detached node on a store whose handlers stay reachable. The list has
      // to be read off the `bind:` sites, not off the components — and the
      // forms' bound nodes are their stores', released by their own teardowns
      // above.
      contextMenuEl = null;
      setMenu(null);
      // The forms' latches, closed AFTER the funnel: the funnel clears their
      // flags through the same verbs the live paths use, and a closed latch
      // would refuse it.
      link.destroy();
      imageAlt.destroy();
      // The teardown latch goes LAST, after the funnel's own final write:
      // it is what makes the funnel refuse, so closing it any earlier
      // strands `contextMenu` and the anchor node this call exists to
      // release. Every step above is synchronous and nothing observes the
      // latch in between, so the window is a statement, not a race.
      latch.close();
    },
    repositionContextMenu,
    onWindowPointerMove,
    onDocPointerDown,
    onDocPointerUp,
    runMenuAction,
    /**
     * The rewire seam for the shared link form: the toolbar trigger, the
     * preview card's Edit and the two registry actions all reach it INDIRECTLY
     * (through `runMenuAction`'s `editLink` / `link` branches), so nothing in
     * this repo calls it by name — but a host replacing `Editor.svelte` and
     * wiring its own trigger needs exactly this entry point, and a
     * hand-rolled equivalent would have to re-derive the epoch guard, the
     * `accumulate` vs `replace` seeding rule and the focus target.
     */
    openLinkForm: link.openLinkForm,
    /** The href a link surface should show, from the mirror and the target's
     * own copy — ONE precedence rule, in the store that owns the mirror. See
     * `state/link-form.svelte.ts#resolveDisplayHref`. */
    resolveDisplayHref: link.resolveDisplayHref,
    panelHooks: link.panelHooks,
  };
}

/** The store — `ContextMenuState` like every other `create*(…)` return in the
 * `state/` family, and `ContextMenuTarget` above is the bubble descriptor it
 * holds. The name is `ContextMenuState` and NOT `ContextMenuStore` because the
 * data shape above already owns `State`: a collision leaks into `internals.ts`,
 * which can then re-export the return type but not the descriptor
 * `createHoverTracker` requires — and a rewiring host deep-importing this
 * module is the exact thing the seam exists to prevent. */
export type ContextMenuState = ReturnType<typeof createContextMenuState>;
