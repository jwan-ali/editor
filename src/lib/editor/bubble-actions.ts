// The selection bubble's per-action PREDICATES — what a row's pressed state is,
// whether it is disabled, and the identity a copy flash is keyed on.
//
// The boundary is the one `table-handle-actions.svelte.ts` was cut on: **what
// moves is what has no browser in it.** `rowActions`, `actions` and
// `tableActions` stay in the component — they are `$derived`s over state the
// component owns, and a `$derived` that reads state it does not own does not
// belong in another module. The band's header state arrives the other way, as
// the `getHeaderState` GETTER: `ContextBubble` answers `null` (its table section
// holds no band action), and `TableHandles` supplies its own derived.
//
// Plain `.ts`, not `.svelte.ts`: nothing here uses runes. See `hover.ts`'s header
// for why that is a valid distinction rather than a naming inconsistency.
//
// See docs/details/editor-bubbles.md for the predicates' contract, and
// docs/details/editor-accessibility.md for the name/tip split they exist to keep.

import type { Editor } from "@tiptap/core";
import type { MenuAction } from "./editor-menus";
import { isRenderableHref } from "./link-url";
import { makeEditorSeam } from "./panel-focus";
import { headerAxisFor, mergeOrSplitEnabled } from "./table-handles";
import type { ContextMenuTarget } from "./state/context-menu.svelte";

/** The fields of a menu action these predicates read. */
type ActionFacts = Pick<MenuAction, "id" | "pressed" | "needsSafeHref">;

/** The two axes a header toggle can report on — `headerAxisFor`'s answer. */
type HeaderAxis = "row" | "column";

/**
 * Why an href-gated action is unavailable: the target's URL failed the
 * `isRenderableHref` gate, so opening or copying it would carry a scheme the module
 * refuses.
 *
 * ONE sentence, in one place: the link preview card and the bubble's action row
 * both render it, and two literals would drift.
 */
export const UNSAFE_TARGET_REASON = "Unsafe link — not opened";

/**
 * Why the merge/split action is unavailable: the current selection is neither
 * a multi-cell selection (to merge) nor a selection inside a cell that spans
 * (to split).
 *
 * The action's own LABEL is state-independent on purpose — "Merge or split
 * cells" — because the bubble cannot know the selection shape without a layout
 * read, and the action picks correctly at dispatch. So the reason is where the
 * state-dependent part of the sentence lives.
 */
export const MERGE_SPLIT_REASON = "Select several cells to merge, or one merged cell to split.";

/**
 * Does this action's answer come from the EDITOR rather than from Svelte state?
 *
 * The three kinds: a header toggle (`headerAxisFor`, which reads the table's
 * DOM), an action with its own `pressed` (the mark toggles ask `editor.isActive`), and
 * `mergeOrSplit` (which walks the selection). Their `aria-pressed` and their
 * disabled state change when the CARET moves, and nothing in Svelte's graph
 * changes with it — which is what `caret-tick.svelte.ts` exists to signal.
 *
 * A CALLER needs this to know whether to subscribe to that signal at all, and
 * the subscription must be gated on the ACTION rather than on the target: a
 * `menus` config can put `bold` in the link menu, whose `aria-pressed` then has
 * to re-derive on a transaction even though the bubble's target is an anchor.
 *
 * Lives beside `pressed` so the two definitions of "this row reads the editor"
 * cannot drift.
 */
export function isEditorReadingAction(action: ActionFacts): boolean {
  return (
    headerAxisFor(action.id) !== null ||
    typeof action.pressed === "function" ||
    action.id === "mergeOrSplit"
  );
}

export function createBubbleActionPredicates(opts: {
  /**
   * The editor accessor, read at call time.
   *
   * This module applies the LIVENESS CHECK ITSELF rather than trusting the
   * caller to have applied it: a parameter named `getEditor` reads as the
   * shell's raw accessor, so a caller that passed one got a dead instance read
   * as "no editor" with no error — the quiet degradation `panel-focus.ts`
   * exists to prevent. `makeEditorSeam` is the module's own seam for exactly
   * this, so the check has one home and this module is a second CALLER of it
   * rather than a second implementation.
   */
  getEditor: () => Editor | null;
  /**
   * The band's header-toggled state, or `null` when this bubble has no table
   * section. A GETTER because it is a `$derived` that must stay with the state
   * it derives from; reading it at call time is what keeps this module free of
   * the staleness `table-handle-actions.svelte.ts` documents.
   */
  getHeaderState: () => Partial<Record<HeaderAxis, boolean>> | null;
  /**
   * The href (or `src`) the target's safety gate judges. `''` means "this
   * target carries no url at all", which is a DIFFERENT answer from "an unsafe
   * url" — conflating them disabled controls that were never gated.
   */
  getTargetUrl: () => string;
  /**
   * The link mirror plus the live menu, for the copy flash's anchor identity.
   * One getter rather than two because the flash compares them as a PAIR, and a
   * signature that took them separately would let a caller read the href from
   * one frame and the menu from another.
   */
  getAnchor: () => { linkHref: string; menu: ContextMenuTarget | null };
}) {
  // The one liveness-wrapped read every predicate below uses. See `getEditor`'s
  // note for why the check lives here rather than being the caller's job.
  const { activeEditor } = makeEditorSeam(opts.getEditor);

  /** The href gate, once per DISTINCT url: `isRenderableHref` is pure, and {@link state}
   * asks it per gated id on a bubble that re-derives per caret tick. Keyed on the
   * url, so it cannot describe a different target. */
  let hrefGate: { url: string; safe: boolean } | null = null;
  function hrefSafe(url: string): boolean {
    if (hrefGate?.url !== url) hrefGate = { url, safe: url === "" || isRenderableHref(url) };
    return hrefGate.safe;
  }

  /**
   * `aria-pressed` for an action, or `undefined` for "not a toggle" (which
   * renders no attribute at all).
   *
   * The header toggles answer FIRST because they are band-scoped and read the
   * table's DOM rather than the caret's marks — which is the ordering
   * `TableHandles` already gets from `headerAxisFor`, and the reason this is a
   * call rather than a second hand-written axis chain.
   */
  function pressed(action: ActionFacts): boolean | undefined {
    const axis = headerAxisFor(action.id);
    if (axis) return opts.getHeaderState()?.[axis];
    if (typeof action.pressed !== "function") return undefined;
    // A dead editor reads as unpressed: `isActive` throws on a destroyed
    // instance, and a transaction or rAF can land in that window. A host's own
    // predicate that throws reads the same way.
    try {
      const editor = activeEditor();
      const { menu, linkHref } = opts.getAnchor();
      if (!editor) return false;
      const type = menu?.type ?? "text";
      const href = type === "link" ? linkHref || menu?.href : menu?.href;
      return action.pressed({ editor, type, el: menu?.el, href, src: menu?.src }) === true;
    } catch {
      return false;
    }
  }

  /**
   * Whether an action renders disabled.
   *
   * ONE predicate, because the answer is needed in three places that must agree
   * — the `disabled` attribute, the tip that explains WHY, and the click guard —
   * and disagreement is silent: the guard refuses and the button sits there
   * looking live. The action's `needsSafeHref` rather than an `id === 'open'` test,
   * because `copy` gates on `isRenderableHref` in the registry too (an unsafe href on
   * the clipboard executes elsewhere) and is exactly the id a one-off equality
   * would miss.
   *
   * `mergeOrSplit` is the other half and the reason this is not a table: it
   * no-ops on a selection that is neither several cells nor inside a spanning
   * cell, so the button disables there rather than swallowing the click. Live,
   * because the bubble re-renders per selection refresh.
   */
  function disabled(action: ActionFacts): boolean {
    const url = opts.getTargetUrl();
    if (action.needsSafeHref) return !hrefSafe(url);
    if (action.id !== "mergeOrSplit") return false;
    try {
      const editor = activeEditor();
      return !editor || !mergeOrSplitEnabled(editor);
    } catch {
      // NAMED cause: `mergeOrSplitEnabled` reads the editor's table state,
      // which throws on a destroyed instance — a transaction or a rAF can
      // land in that window. RECOVERABLE: the answer "disabled" is the
      // safe one, because the merge/split command would fail on the same
      // dead editor. No log: the editor being torn down is the
      // recoverability.
      return true;
    }
  }

  /**
   * WHY a DISABLED action is disabled — split out of `disabledReason` so
   * {@link state} can answer both halves from one `disabled()` call.
   *
   * `url === ''` answers `null` on purpose: a gated id with no url at all was
   * never gated, so there is nothing to explain.
   */
  function reasonWhenDisabled(action: ActionFacts): string | null {
    const url = opts.getTargetUrl();
    if (action.needsSafeHref) return url === "" ? null : UNSAFE_TARGET_REASON;
    if (action.id === "mergeOrSplit") return MERGE_SPLIT_REASON;
    // A disabled action with no named reason: the state alone is the
    // information, and inventing a sentence for it would be noise.
    return null;
  }

  /**
   * WHY an action is disabled — the tip that explains it, or `null` when the
   * action is live (or when it is disabled for a reason worth no sentence).
   *
   * A disabled control with no reason is a dead end for a screen-reader user:
   * the accessible name says what the control is and the state says it is
   * unavailable; nothing says what would make it available.
   *
   * The reason rides in the TIP and never in the accessible NAME (WCAG 2.5.3,
   * Label in Name): naming a button "Open — unsafe link" breaks voice control
   * ("click Open" no longer matches) and leaves AT announcing a label with no
   * visible counterpart. The visible label stays the action's own. See
   * docs/details/editor-accessibility.md.
   */
  function disabledReason(action: ActionFacts): string | null {
    return disabled(action) ? reasonWhenDisabled(action) : null;
  }

  /**
   * The copy-flash identity of an anchor.
   *
   * The URL string alone collides when two anchors share one href, and the
   * container element alone collides across text selections — a stale timer
   * must not confirm the wrong row. So the identity is the URL where there is
   * one and the SELECTION RANGE for a text target, which is the only thing that
   * distinguishes two selections over the same element.
   *
   * The range is the one the TARGET records, not a live read of the caret: a
   * click can land before the coalesced refresh replaces the target, and a live
   * read there would give one target two identities. A target that carries no
   * range (a host-built one) falls back to the editor's selection, then to its
   * `type` when the editor cannot be read: a torn-down editor has no range, and
   * a stable per-type string is better than an empty one (which would make
   * every same-type anchor look like the same flash).
   *
   * The pair is read ONCE, at the top, and only the `menu` half is overridable:
   * a caller that passes an anchor is still saying "use this element"; it is
   * not licensing a second, unpaired read of the mirror.
   */
  function anchorExtra(anchor?: ContextMenuTarget | null): string {
    const { linkHref, menu } = opts.getAnchor();
    const target = anchor === undefined ? menu : anchor;
    if (!target) return "";
    if (target.type === "link") return linkHref || target.href || "";
    if (target.src) return target.src;
    // The selection the target was PLACED for, when it records one. This is
    // the identity `sameContextMenu` compares (`selFrom`/`selTo`), so it must
    // be the identity the flash uses too: a click can land in the coalesced
    // window between a caret move and the refresh that replaces `contextMenu`,
    // and reading the live selection there gave ONE target two keys — the
    // click stored one, `copiedFor` compared the other, and a successful copy
    // flashed nothing. Falls through for a target with no recorded range.
    if (target.selFrom !== undefined && target.selTo !== undefined)
      return `${target.selFrom}:${target.selTo}`;
    try {
      const sel = activeEditor()?.state.selection;
      return sel ? `${sel.from}:${sel.to}` : target.type;
    } catch {
      // NAMED cause: `editor.state` throws once the instance is
      // destroyed, and a bubble refresh can land in that window.
      // RECOVERABLE: the per-type fallback is the same answer this
      // function already gives when there is no selection, and it is
      // stable enough to tell two same-type anchors apart by element.
      // No log: the editor being torn down is the recoverability.
      return target.type;
    }
  }

  /**
   * Every per-action answer at once, from ONE pass.
   *
   * A row needs `pressed`, `disabled` and the reason for the tip, and the tip
   * predicate used to re-ask `disabled` — so a six-row bubble parsed the
   * target's href (`isRenderableHref`) up to eighteen times per caret tick, while
   * open, because the row, the shared button snippet and the reason each
   * spelled the question separately. The row builds this map once per render
   * instead; the individual predicates stay for the card and the click guard,
   * which ask about a single id.
   */
  function state(action: ActionFacts) {
    const off = disabled(action);
    return {
      pressed: pressed(action),
      disabled: off,
      reason: off ? reasonWhenDisabled(action) : null,
    };
  }

  return { pressed, disabled, disabledReason, state, anchorExtra };
}
