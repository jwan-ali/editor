// The selection bubble's per-action PREDICATES — what a row's pressed state is,
// whether it is disabled, and the identity a copy flash is keyed on.
//
// It was ~55 lines inside `ContextBubble.svelte`, the module's second-largest
// component, and none of it could be exercised without mounting that component:
// `bubblePressed`, `isActionDisabled` and `anchorExtra` answer questions about the
// editor and the anchor, so every case needed a bubble opened on a real anchor
// plus a stub editor that answered whatever the case was about — and the three
// answers are independent, so a single mount carried one assertion.
//
// This is the same boundary `table-handle-actions.svelte.ts` was cut on, and the
// 22nd pass's own statement of it: **what moves is what has no browser in it.**
// `rowActions`, `headerState`, `actions` and `tableActions` stay in the component
// — they are `$derived`s over state the component owns, and a `$derived` that
// reads state it does not own does not belong in another module (the rule
// `table-handle-actions.svelte.ts` records as a scar).
//
// Plain `.ts`, not `.svelte.ts`: nothing here uses runes. See `hover.ts`'s header
// for why that is a valid distinction rather than a naming inconsistency.

import type { Editor } from '@tiptap/core';
import { isHrefGatedAction, isToggleAction } from './editor-menus';
import { isSafeHref } from './link-url';
import { makeEditorSeam } from './panel-focus';
import { headerAxisFor, mergeOrSplitEnabled } from './table-handles';
import type { ContextMenuTarget } from './state/context-menu.svelte';

/** The two axes a header toggle can report on — `headerAxisFor`'s answer. */
type HeaderAxis = 'row' | 'column';

export function createBubbleActionPredicates(opts: {
	/**
	 * The editor accessor, read at call time.
	 *
	 * This module applies the LIVENESS CHECK ITSELF rather than trusting the
	 * caller to have applied it, and that is not defensiveness for its own sake:
	 * a parameter named `getEditor` reads as the shell's raw accessor, so a caller
	 * that passed one got a dead instance read as "no editor" with no error — the
	 * quiet degradation `panel-focus.ts` exists to prevent, and the one its fence
	 * walks the module for. `makeEditorSeam` is the module's own seam for exactly
	 * this (a getter in, a `liveEditor`-wrapped accessor out), so the check has one
	 * home and this module is a second CALLER of it rather than a second
	 * implementation.
	 *
	 * `ContextBubble` passes its already-wrapped `activeEditor`, which is harmless:
	 * `liveEditor` on a live instance is the identity.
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
	 * url" — conflating them disabled controls that were never gated, which is
	 * how the link card once disabled `editLink` and `removeLink`, the only
	 * in-place routes to fixing an unsafe link.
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

	/**
	 * `aria-pressed` for an action, or `undefined` for "not a toggle" (which
	 * renders no attribute at all).
	 *
	 * The header toggles answer FIRST because they are band-scoped and read the
	 * table's DOM rather than the caret's marks — which is the ordering
	 * `TableHandles` already gets from `headerAxisFor`, and the reason this is a
	 * call rather than a second hand-written axis chain.
	 */
	function pressed(id: string): boolean | undefined {
		const axis = headerAxisFor(id);
		if (axis) return opts.getHeaderState()?.[axis];
		if (!isToggleAction(id)) return undefined;
		// A dead editor reads as unpressed: `isActive` throws on a destroyed
		// instance, and a transaction or rAF can land in that window.
		try {
			return activeEditor()?.isActive(id) ?? false;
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
	 * looking live. `HREF_GATED_ACTION_IDS` rather than an `id === 'open'` test,
	 * because `copy` gates on `isSafeHref` in the registry too (an unsafe href on
	 * the clipboard executes elsewhere) and is exactly the id a one-off equality
	 * would miss.
	 *
	 * `mergeOrSplit` is the other half and the reason this is not a table: it
	 * no-ops over a text selection inside one cell, so the button disables there
	 * rather than swallowing the click. Live, because the bubble re-renders per
	 * selection refresh.
	 */
	function disabled(id: string): boolean {
		const url = opts.getTargetUrl();
		if (isHrefGatedAction(id)) return url !== '' && !isSafeHref(url);
		if (id !== 'mergeOrSplit') return false;
		try {
			const editor = activeEditor();
			return !editor || !mergeOrSplitEnabled(editor);
		} catch {
			return true;
		}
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
	 * Falls back to the target's `type` when the editor cannot be read: a torn
	 * -down editor has no range, and a stable per-type string is better than an
	 * empty one (which would make every same-type anchor look like the same
	 * flash).
	 *
	 * **The default argument and the `link` branch read `opts.getAnchor()` as two
	 * SEPARATE calls, which is precisely what the single-getter seam exists to
	 * prevent** — see its docstring: *"the flash compares them as a PAIR, and a
	 * signature that took them separately would let a caller read the href from
	 * one frame and the menu from another."* Called with no argument it read the
	 * pair twice; called with an explicit anchor (which is what both production
	 * callers do) only `linkHref` was read, so it could come from a different
	 * frame than the `anchor` handed in — the named failure, one level in.
	 *
	 * So the pair is read ONCE, at the top, and only the `menu` half is
	 * overridable. A caller that passes an anchor is still saying "use this
	 * element"; it is not licensing a second, unpaired read of the mirror.
	 */
	function anchorExtra(anchor?: ContextMenuTarget | null): string {
		const { linkHref, menu } = opts.getAnchor();
		const target = anchor === undefined ? menu : anchor;
		if (!target) return '';
		if (target.type === 'link') return linkHref || target.href || '';
		if (target.src) return target.src;
		try {
			const sel = activeEditor()?.state.selection;
			return sel ? `${sel.from}:${sel.to}` : target.type;
		} catch {
			return target.type;
		}
	}

	return { pressed, disabled, anchorExtra };
}
