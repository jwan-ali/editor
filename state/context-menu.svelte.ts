// Context menu state — floating bubbles for link/image hover, table caret,
// and text selection. Single slot `contextMenu`; the hover timers + grace
// choreography live in hover.ts.

import { tick } from 'svelte';
import type { Editor } from '@tiptap/core';
import type { ContextMenuAction, EditorMenusConfig } from '../editor-menus';
import type { MenuId } from './panel.svelte';
import {
	actionAllowedInReadonly,
	editorMenus,
	isCopyAction,
	lookupContextAction,
	sectionActionIds,
	warnOnce,
	contextActionFailedMessage
} from '../editor-menus';
import { runContextAction, settleActionResult } from '../actions';
import {
	anchorVisibleInContainer,
	CONTEXT_MENU_FLIP_PX,
	flipAboveBelow,
	rectMidX,
	REPOSITION_EPSILON_PX
} from '../placement';
import {
	composedElementFromEvent,
	focusedChain,
	isDetached,
	selectImageElement
} from '../menu-dom';
import { BUBBLE_ROVE_SELECTOR, focusEdge } from '../roving';
import { isSameLiveEditor, liveEditor, refocusIfSlotFree } from '../panel-focus';
// The find bar's seed cap, imported rather than restated: the two sites seed a
// text field from a SELECTION and the ceiling is one policy ("how much selected
// text may become a field's initial value"), so a second literal here would be a
// second spelling of it. A named-constant import across two stores, not a
// second copy — and no cycle, because `find.svelte.ts` does not import this one.
import { FIND_SEED_MAX_CHARS, SEED_POSITIONS_PER_CHAR } from './find.svelte';
import { createHoverTracker } from './hover';
import { createCaretTick } from './caret-tick.svelte';
import { createRafCoalescer } from './raf-coalesce';
import { fireAndForget } from './defer';
import { createLatch, createTimeout, reportDegradation } from './defer';

/** The identity half of a {@link ContextMenuTarget} — the fields that decide
 * whether two targets are the SAME bubble. Exported because the selection
 * bubble's flash predicate asks the same question from the component side. */
export type ContextMenuIdentity = Pick<ContextMenuTarget, 'type' | 'el'>;

/** One read of where the selection is, in both the shapes the two consumers
 * need: the box (for the visibility check and the vertical flip) and the range
 * (for the target's identity). Produced only by `readSelectionGeometry`, and
 * threaded by `repositionContextMenu` so a frame costs one `coordsAtPos` pair
 * rather than two. */
type SelectionGeometry = {
	box: { top: number; bottom: number; left: number; right: number };
	from: number;
	to: number;
};

/**
 * Is `a` the SAME bubble target as `b` — same type AND same element?
 *
 * FOUR call sites depend on this being ONE rule with opposite polarity —
 * `setMenu`'s `replacesTarget` (inverted), `runMenuAction`'s `finish`, the
 * editLink reseed, and `ContextBubble.runBubbleAction`'s flash guard — gating
 * two halves of a single invariant (reset the subordinate forms / keep the bubble
 * open). **Drop the `type` half and nothing fails** — it happens to agree today
 * only because a DOM element is either an `<a>` or an `<img>`, never both. That is
 * not a safety margin: a divergence is silent, with the bubble closing or the
 * flash not firing and no log line either way.
 *
 * Parameterized on the identity fields rather than the whole target, so a
 * caller holding only an anchor element — the editLink reseed, asking "is the
 * bubble still on THIS anchor?" — asks the same question as one holding a full
 * target. Geometry is deliberately NOT part of it: the bubble is repositioned
 * in place by `repositionContextMenu`, so including `x`/`y` would make "same
 * target" depend on scroll position.
 */
export function sameContextTarget(
	a: ContextMenuIdentity | null | undefined,
	b: ContextMenuIdentity | null | undefined
): boolean {
	if (!a || !b) return false;
	return a.type === b.type && a.el === b.el;
}

/**
 * Whether a freshly-placed selection target is indistinguishable from the live
 * one, so the `setMenu` write can be skipped.
 *
 * "Indistinguishable" is deliberately STRICTER than `sameContextTarget` (which
 * compares only `type` + `el` for the setMenu/editLink/flash question) and
 * stricter than `movedTo`'s epsilon (which exists to stop a bubble from
 * re-rendering on a sub-pixel scroll frame). All three fields that the bubble
 * derives from — the geometry, the anchor's `href`/`src`, and the selection's
 * own range — must match, because all three reach the template:
 * `clampedX`/`clampedY`/`below` for position, `href`/`src` for the Open/Copy
 * safety gate and the preview card, and the range for the copy-flash key
 * (`ContextBubble.anchorExtra`).
 *
 * The selection range is the field that makes this safe to skip at all: the
 * bubble's mark toggles are re-probed on every render, which only happens when
 * the identity changes, so a changed range must always go through `setMenu`.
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
		current.selTo === next.selTo
	);
}

export type ContextMenuTarget = {
	/** The bubble only ever targets link/image (hover + readonly click) or
	 * text (selection). There is no `'table'` target: the table UI is the
	 * Notion-style row/column handles (TableHandles.svelte), so the widened
	 * `MenuTargetType` survives only in the action registry's ctx shape. */
	type: 'text' | 'link' | 'image';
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
	 * confirmation is keyed on the selection range (`ContextBubble.anchorExtra`)
	 * so a stale timer cannot confirm a different range's copy, and the mark
	 * toggles are re-probed on every render — which happens only when the
	 * identity changes. `sameContextMenu` compares it, so a bubble whose
	 * selection genuinely moved always re-renders. A hover/anchor bubble has no
	 * selection and leaves both unset.
	 */
	selFrom?: number;
	selTo?: number;
};

export function createContextMenuState(opts: {
	getEditor: () => Editor | null;
	getContainerEl: () => HTMLElement | null | undefined;
	getReadonly: () => boolean;
	getOpenMenu: () => string | null;
	getMenus?: () => EditorMenusConfig;
	/**
	 * Closes the selection bubble's palette panels (ctxColor/ctxHighlight).
	 * Fired whenever the menu closes: palettes are subordinate to the text
	 * bubble and die with it, wherever it dies — selection change, outside
	 * press, blur, Escape, scroll-away.
	 */
	closeOrphanPalettes?: () => void;
}) {
	// `$state.raw`, not `$state`: the target is only ever REPLACED wholesale by
	// the `setMenu` funnel (never mutated field-wise), which is exactly what
	// raw is for. A deep proxy here was pure waste — and a fresh one per
	// replacement, since `repositionContextMenu` rewrites the same target on
	// every capture-phase window scroll, so an open link bubble allocated a
	// proxy per scroll event and every template read paid a `get` trap.
	let contextMenu = $state.raw<ContextMenuTarget | null>(null);
	//
	// ONE latch with a REASON, and the reason is the point rather than the
	// tidiness. There were two booleans meaning "no selection menu right now", in
	// different files, with different polarities, and — the part that mattered
	// — different release rules. `selectionPointerActive` (a plain `let`, set by an
	// in-container pointerdown) is released by `pointerup`/`pointercancel`.
	// `suppressSelectionMenu` (a `$state`, set by an outside press and by blur) is
	// released by `selectionUpdate`, which lives in `mount-editor.ts` and so could
	// only be cleared ACROSS a module boundary. Nothing said which latch a new
	// "don't show it" reason belonged in, and the two behave differently on
	// release: a `selectionUpdate` must NOT clear a drag in progress, which is
	// precisely why a `boolean` setter could not have expressed it.
	//
	// So each release names the reason it clears, and a release that does not
	// match is a no-op — which is the behaviour, not a comment about it. It stays
	// `$state` because `mount-editor.ts` reads it; a reason-carrying field has no
	// cheaper home.
	let selectionBlock = $state<'pointer' | 'outside' | null>(null);
	let contextLinkOpen = $state(false);
	let contextLinkUrl = $state('');
	let contextLinkInput = $state<HTMLInputElement | null>(null);
	// Display-text field of the two-field link dialog (bindable like the URL).
	let contextLinkText = $state('');
	let contextLinkTextInput = $state<HTMLInputElement | null>(null);
	let contextImageAltOpen = $state(false);
	let contextImageAlt = $state('');
	let contextImageAltInput = $state<HTMLInputElement | null>(null);
	let contextLinkHasLink = $state(false);
	// Mirror of the selection's link href for the toolbar-opened form: the
	// template must not read the editor instance, so the href is snapshotted
	// into state here when a menu opens. `$state` (not a plain variable) so the
	// bound inputs re-render when it changes.
	//
	// TWO SOURCES, TWO NAMED WRITERS (docs/details/editor-bubbles.md has the
	// full argument). The anchor ELEMENT answers on the open, the
	// scroll-driven reposition and the action dispatch; the DOCUMENT's link
	// mark answers on the form seeds and the form close. An anchor can carry an
	// href the mark does not have yet, and the mark one the attribute has
	// already lost — so the field is last-writer-wins WITHIN a source and free
	// to disagree ACROSS them.
	//
	// **The `setMenu` funnel DOES clear this field, through
	// `closeSubordinateForms` → `adoptLinkMirror('', false)` — but only on its three
	// arms** (`!menu`, `replacesTarget`, `formTakesOver`). This comment used to
	// claim the opposite flatly ("`linkHref` is deliberately NOT reset by the
	// `setMenu` funnel"), and four call sites were written against that claim.
	//
	// The claim was false in exactly those three cases and true everywhere else:
	// a GEOMETRY-IDENTICAL refresh is deliberately not one of the arms (keying
	// the reset on the incoming target is what stopped every scroll frame
	// dismissing the form being typed in), and neither is a bubble opening with no
	// prior bubble and no live form. So the invariant is the narrower true one —
	// every path that opens a NON-LINK surface clears the field by hand, and
	// every path that opens a link surface re-seeds it — and the four hand-written
	// `linkHref = …` writes below are that re-seeding, not a second spelling of a
	// clear the funnel already performs.
	let linkHref = $state('');

	/**
	 * The ONE place both mirror fields are written together. A verb rather than
	 * two setters, because they are one datum: a caller holding the href and the
	 * "the mark is actually there" answer has to set both or it has answered half
	 * a question, and `closeSubordinateForms` did exactly that until it routed
	 * through here.
	 *
	 * Deliberately not a `$derived` — the mirror is last-writer-wins ACROSS two
	 * sources that can legitimately disagree (`syncHrefFromAnchor` below
	 * deliberately does not clear; the exported verb WANTS `markHref`'s `''` to
	 * land), which is the opposite of what a derivation can express.
	 */
	function adoptLinkMirror(href: string, hasLink: boolean): void {
		linkHref = href;
		contextLinkHasLink = hasLink;
	}

	/**
	 * The ANCHOR side: read the element's own `href` and make it the field. The
	 * element is authoritative, so the chain is element → `menuHref` (the menu's
	 * own copy, which was itself seeded from the element) → the caller's tail.
	 *
	 * Returns the resolved value, because three of the four callers also need it
	 * for `placeAtAnchor` or the dispatch context. Writes only when something was
	 * resolved: "leave it alone" is a different instruction from "clear it", and
	 * the two are spelled differently on purpose.
	 */
	function syncHrefFromAnchor(
		el: HTMLElement | null | undefined,
		menuHref?: string | undefined
	): string | undefined {
		const next = el?.getAttribute('href') ?? menuHref;
		if (next !== undefined) linkHref = next;
		return next;
	}

	/**
	 * The MARK side: the document's link mark, guarded.
	 *
	 * A READER, not a writer, and deliberately: the two mark-side call sites have
	 * genuinely different write POLICIES, not different reads. `openLinkForm`
	 * always writes (`markHref() || seedHref` — a fresh form takes the seed), and
	 * the `editLink` reseed writes only on a non-empty mark, so a stale draft is
	 * not clobbered by an empty read. Both are commented where they happen. What
	 * they did NOT share was the read, and the read is where the drift lived:
	 * one site used `typeof href === 'string' && href`, the other
	 * `?.getAttributes('link').href || ''`, and each wrapped it in its own
	 * `try`/`catch` — so an editor torn down mid-read was handled twice, two
	 * ways, and one of them swallowed the `isActive` result with the href.
	 *
	 * Returns `''` on a throw rather than propagating: every caller is a form
	 * seed or a teardown, and there is nowhere to report a read that failed
	 * during one.
	 */
	function markHref(editor: Editor | null | undefined): string {
		try {
			return editor?.getAttributes('link').href || '';
		} catch (error) {
			// The editor was torn down between the liveness check and this read.
			// Recoverable by design — the seeds stay as they were opened and the
			// form still opens — but named, because the alternative is a form whose
			// URL silently differs from the mark it was seeded from.
			reportDegradation('link mark read failed — link form seeds unchanged.', error);
			return '';
		}
	}
	let contextMenuEl = $state<HTMLDivElement | null>(null);
	let activeContextEl: HTMLElement | null = null;
	let keepOpenForKeyboardFocus = false;
	// Whether the bubble currently holds DOM focus. Driven by the component's
	// `focusin`/`focusout` pair (focus EVENTS, never an `activeElement` read —
	// inside a shadow root that is the shadow HOST, and every `contains` test
	// fails). The close funnel reads it to decide whether a close that did not
	// come from a keydown has to hand the caret back.
	let bubbleFocused = false;
	/**
	 * The per-transaction counter the floating surface's editor-reading deriveds
	 * depend on — see `caret-tick.svelte.ts` for why an accident was not enough.
	 * Owned here rather than in the shell because this store is its only consumer,
	 * and `mount-editor.ts` already holds a `bubble` handle, so wiring it is one call
	 * inside the refresh it already runs.
	 */
	const caretTick = createCaretTick();

	// Teardown latch, declared with the rest of the module state rather than
	// next to the refresh coalescer below: `announce` reads it, and a
	// TDZ-looking reference 200 lines above its declaration reads as one.
	const latch = createLatch();
	// Generation guard for the shared link form (same pattern as find's
	// openEpoch): open A → quickly open B must not let A's tick reseed B.
	let linkFormEpoch = 0;
	type LinkDraftTarget = { anchor: HTMLElement | null; from: number | null; to: number | null };
	let linkDraftTarget: LinkDraftTarget | null = null;
	let liveMessage = $state('');
	// `createTimeout` — see `state/defer.ts`. This is a zero-delay repaint of
	// the live region, and it is REPLACED on every announce, so a burst of
	// announcements only speaks the last one.
	const liveTimer = createTimeout();

	function announce(message: string) {
		if (!latch.guard()) return;
		liveTimer.clear();
		liveMessage = '';
		liveTimer.set(() => {
			liveMessage = message;
		}, 0);
	}

	/**
	 * `editor` is PASSED rather than resolved here.
	 *
	 * Its only caller is `openLinkForm`, which has already resolved the live
	 * instance one line above — and the two resolutions can disagree, because
	 * `opts.getEditor()` is a getter a host can swap between them. The swap is
	 * exactly what this file reasons about everywhere else (`isSameLiveEditor`),
	 * so a second read here could build a draft target from a DIFFERENT editor
	 * than the mark it will commit to.
	 */
	function currentLinkDraftTarget(editor: Editor | null): LinkDraftTarget {
		if (contextMenu?.type === 'link') return { anchor: contextMenu.el, from: null, to: null };
		try {
			// `liveEditor`, like every decision point in this file: a destroyed
			// editor's `state` is a teardown artefact, and the alternative is a
			// draft target built from positions that no longer exist.
			const selection = editor?.state.selection;
			return {
				anchor: null,
				from: typeof selection?.from === 'number' ? selection.from : null,
				to: typeof selection?.to === 'number' ? selection.to : null
			};
		} catch {
			// Torn-down editor: there is no draft to keep, so the form opens empty
			// rather than pre-seeded from a stale range.
			return { anchor: null, from: null, to: null };
		}
	}

	function sameLinkDraftTarget(a: LinkDraftTarget | null, b: LinkDraftTarget): boolean {
		return Boolean(a && a.anchor === b.anchor && a.from === b.from && a.to === b.to);
	}

	// Hover choreography (arm-on-hover, grace-close) lives in its own module;
	// this state owns the bubble itself. The funnels below are passed in so
	// every write still goes through setMenu.
	const hover = createHoverTracker({
		getMenus: () => opts.getMenus?.() ?? editorMenus,
		getContainerEl: opts.getContainerEl,
		isFormOpen: () => contextLinkOpen || contextImageAltOpen,
		getMenu: () => contextMenu,
		getMenuEl: () => contextMenuEl,
		openMenu: (type, el) => openContextMenu(type, el),
		closeMenu: () => setMenu(null),
		refresh: () => refreshContextMenu()
	});

	function onWindowPointerMove(e: PointerEvent, openPanelEl: HTMLDivElement | null) {
		hover.onWindowPointerMove(e, openPanelEl);
	}

	//
	// Every write to `contextMenu` goes through this funnel. `null` closes
	// the menu and releases its anchor; the selection bubble's palettes
	// (ctxColor/ctxHighlight) are subordinate to the bubble and die with it —
	// wherever it dies (selection change, outside press, blur, Escape,
	// scroll-away) — so a stale open picker can never survive a menu re-open.
	// A null write on a *fully closed* state (no menu, link form closed) is a
	// no-op: outside presses and Escape funnel through here unconditionally.
	// When only the link form is open (the toolbar form lives in the panel
	// slot with contextMenu already null), the write must STILL run — the
	// reset below is what clears the stale flag that would otherwise gate
	// refreshContextMenu forever.
	//
	/**
	 * The funnel's THREE before-the-write predicates, read together and in one
	 * place.
	 *
	 * `setMenu` reads `replacesTarget` and `formTakesOver` before `contextMenu =
	 * menu` and needs both afterwards, sixty lines down. `repositionTextBubble`
	 * needed the same capture for the same reason and wrote it out a second time.
	 * Statement ORDER is the only thing enforcing the rule, so the failure mode is
	 * a silently inverted boolean rather than a type error — the predicates invert
	 * cleanly, so nothing would ever complain.
	 *
	 * One function makes the rule unrepresentable instead of remembered, and the
	 * name says what the block of values IS, so a caller reads `funnel.` rather
	 * than re-deriving the conditions from the module's current state.
	 *
	 * `noPriorBubble` is a LOCAL and is not returned. It was a field once, and
	 * this paragraph claimed `setMenu` read it — which is how a dead field came to
	 * look load-bearing, and how a reader auditing the funnel had to check three
	 * call sites to discover nothing consumed it. `formTakesOver` absorbed the
	 * condition when the predicate moved.
	 */
	function captureFunnelState(next: ContextMenuTarget | null): {
		replacesTarget: boolean;
		formTakesOver: boolean;
	} {
		const noPriorBubble = contextMenu === null;
		return {
			replacesTarget: next !== null && !noPriorBubble && !sameContextTarget(next, contextMenu!),
			formTakesOver: next !== null && noPriorBubble && (contextLinkOpen || contextImageAltOpen)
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
		if (menu === null && contextMenu === null && !contextLinkOpen && !contextImageAltOpen) return;
		// Both predicates are read BEFORE the write below, or they are
		// unreachable: `contextMenu = menu` a few lines on makes
		// `contextMenu === null` false for every non-null `menu`.
		const funnel = captureFunnelState(menu);
		if (funnel.replacesTarget) {
			hover.clearTimers();
			keepOpenForKeyboardFocus = false;
			closeSubordinateForms();
			opts.closeOrphanPalettes?.();
		}
		contextMenu = menu;
		if (!menu) {
			keepOpenForKeyboardFocus = false;
			// NOT `contextLinkHasLink = false` here. That line was a second,
			// unguarded spelling of a write the same function already makes 76
			// lines later: `!menu` satisfies the `closeSubordinateForms()` condition
			// at the tail of this function, and that verb routes the pair through
			// `adoptLinkMirror('', false)`. Two writers for one field is how a third
			// mirror field added later gets wired into the verb and missed at this
			// site — and both docstrings claim a single writer, so the code was the
			// bug.
			activeContextEl = null;
			opts.closeOrphanPalettes?.();
			// A close that walks away from live focus drops the caret on
			// `<body>` with the bubble gone. The Escape path reclaims for itself
			// (`handleBubbleKeys`); this is the half it never sees — a wheel
			// scroll, a scrollbar drag, a mobile-keyboard resize, a Tab that
			// moved focus off the last button, an outside press that landed on
			// nothing focusable. `deferDocumentRefocus` is the shared seam for
			// exactly this and self-suppresses when the browser already parked
			// focus somewhere real (the outside-press case). Mirrors
			// `TableHandles.closeBubble`, which has had it since its own audit.
			if (bubbleFocused) {
				bubbleFocused = false;
				refocusIfSlotFree({
					getEditor: opts.getEditor,
					// "Did a bubble re-open in the microtask?" — this module's own
					// slot, NOT `opts.getOpenMenu` (that is the PANEL slot: a
					// `find`/`link` panel opening there must not cancel a
					// reclaim, and a bubble re-opening must).
					getOccupied: () => (contextMenu ? 'ctx' : null)
				});
			}
		}
		// The shared link form lives inside the text/link bubble; the image-alt
		// form lives inside the image bubble. Both die with the bubble, and
		// both must be reset when an image target takes over — a stale
		// `contextLinkOpen` would gate refreshContextMenu and silence
		// selection menus forever.
		//
		// Keyed on the TARGET changing, never on the new menu's type: a
		// geometry-only refresh rebuilds the menu from the same anchor, and
		// keying on the type made every one of those writes dismiss the form
		// being typed in. The target change is already handled by the
		// `replacesTarget` branch above; the case it cannot cover is a bubble
		// opening with NO prior bubble — the panel-slot toolbar link form
		// sitting open behind it. `noPriorBubble` is read from before the write
		// for the same reason `replacesTarget` is.
		//
		// The `replacesTarget` arm is a RE-ASSERTION: the branch above already ran
		// the reset. It earns its place for a rewiring host, whose panel-slot
		// close hook can call this module's exported `openLinkForm` and set
		// `contextLinkOpen` synchronously between the two blocks. In the shipped
		// wiring nothing sets the flag there, so the arm is a no-op; deleting it
		// would trade a silent host-wiring bug for a documented one.
		// Keyed on "is a subordinate form LIVE", not on the incoming type. The rule
		// this comment states is type-agnostic — a bubble opening with NO prior
		// bubble, with the panel-slot toolbar link form sitting open behind it — but
		// the predicate it used to spell was `menu.type === 'image'`, which is
		// narrower than the rule in both directions.
		//
		// For a `text` or `link` target the forms were NOT reset, and
		// `ContextBubble`'s `showForm` is true for exactly those two types — so the
		// bubble rendered its own `LinkForm` while `PanelSwitch` still rendered the
		// panel-slot `BubbleLinkForm`. Both are `LinkForm`s with `bind:linkUrl` /
		// `bind:linkInput` / `bind:linkText` / `bind:linkTextInput` wired to the
		// same four store fields, which is precisely the state
		// `docs/details/editor-shell.md` declares IMPOSSIBLE: two visible "Edit
		// link" dialogs editing one URL, four `bind:`/`bind:this` targets bound
		// twice, and `openLinkForm`'s post-tick focus landing in an arbitrary one —
		// or nowhere, leaving the caret on `<body>`.
		//
		// Reachable through the `internals` rewire seam (where `setMenu`'s own
		// comment justifies the sibling re-assertion arm on precisely those grounds)
		// and through any host config where `openLinkForm`'s focus call lands on
		// nothing.
		//
		// Asking "is a form live" instead of "what type is this" also retires the
		// special case: the `image` arm was only correct by accident, since
		// `contextImageAltOpen` cannot be true without a prior menu — which is an
		// argument this comment never made and a reader could not have supplied.
		// `funnel.formTakesOver` alone — the `menu !== null &&` this used to carry
		// is already inside the predicate, and restating it here meant the call site
		// and the capture could disagree about the same condition.
		// `funnel.formTakesOver` inline, like `funnel.replacesTarget` two words
		// earlier. It had a local alias 85 lines below the capture that made it,
		// with a 60-line comment about the ORDER between them in between — so a
		// reader auditing the ordering could not see the condition it was guarding.
		if (!menu || funnel.replacesTarget || funnel.formTakesOver) {
			closeSubordinateForms();
		}
	}

	/**
	 * The ONE writer for the subordinate form flags, so the two conditions that
	 * reset them cannot disagree about the list.
	 *
	 * `contextLinkHasLink` is in here but the re-assertion above re-clears the
	 * whole set: a replacement target must not inherit the outgoing anchor's "has
	 * a link" answer, and `linkHref` is re-seeded by every path that can open a
	 * link surface — see its two writers above — so a stale one is unreachable
	 * rather than merely unlikely.
	 *
	 * **This verb is also how the `setMenu` funnel clears `linkHref`, and saying
	 * otherwise was a false claim this comment's neighbourhood repeated.** `setMenu`
	 * calls it on three arms — `!menu`, `replacesTarget`, `formTakesOver` — and
	 * `adoptLinkMirror('', false)` assigns `linkHref = ''`, so a close, a target
	 * replacement and a form takeover all clear the mirror without anyone writing
	 * the field. What the funnel does NOT cover is every case: a
	 * geometry-identical refresh reaches none of those arms by design, and neither
	 * does a bubble opening with no prior bubble and no live form — which is why
	 * the four hand-written `linkHref = …` writes (`openContextMenu`'s image arm,
	 * `openTableMenu`, `refreshContextMenu`, `openLinkForm`) are load-bearing
	 * re-seeds rather than a duplicate of a clear that happens elsewhere.
	 *
	 * The `linkHref` half goes through `adoptLinkMirror` rather than being set
	 * here, because this function used to clear ONLY the flag while the verb's
	 * docstring claimed both fields "move together in every in-module site". It
	 * is the one site that did not, so the mirror had two shapes at three sites
	 * and a future field added to it would have been added to the verb and to
	 * this — and the docstring would still have read as though it were one.
	 */
	function closeSubordinateForms(): void {
		contextLinkOpen = false;
		contextImageAltOpen = false;
		adoptLinkMirror('', false);
	}

	/** Close the menu (releasing its anchor and subordinates). */
	function close() {
		setMenu(null);
	}

	async function focusContextMenu() {
		if (!contextMenu || !latch.guard()) return;
		keepOpenForKeyboardFocus = true;
		try {
			await tick();
			// The state may have closed (or been torn down) across the tick;
			// roving a detached node would strand the keyboard.
			if (!latch.guard() || !contextMenu) return;
			// `focusEdge`, the shared seam — see the note on the other bubble's
			// focus-on-open. Both bubbles are the pair the module most wants
			// identical, and one of them was spelling this seam's body out inline.
			focusEdge(contextMenuEl, BUBBLE_ROVE_SELECTOR, 'first');
		} finally {
			queueMicrotask(() => {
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
		base: Omit<ContextMenuTarget, 'x' | 'y' | 'below'>
	): ContextMenuTarget {
		const { y, below } = flipAboveBelow(rect, CONTEXT_MENU_FLIP_PX);
		return { ...base, x: rectMidX(rect), y, below };
	}

	function openContextMenu(type: 'link' | 'image' | 'text', el: HTMLElement) {
		// `setMenu` latches too, but this opener writes `activeContextEl` and
		// `linkHref` BEFORE reaching the funnel — and `activeContextEl` is the
		// retained DOM node, which is the half teardown must not leave behind.
		if (!latch.guard()) return;
		const rect = el.getBoundingClientRect();
		activeContextEl = el;
		const href = type === 'link' ? (el.getAttribute('href') ?? undefined) : undefined;
		setMenu(
			placeAtAnchor(rect, {
				type,
				el,
				href,
				src: type === 'image' ? (el.getAttribute('src') ?? undefined) : undefined
			})
		);
		// The ANCHOR writer. `''` is the tail because a fresh open has no prior
		// menu to inherit a copy from, and a link with no `href` attribute must
		// still clear the field rather than leave the previous link's URL in it.
		if (type === 'link') syncHrefFromAnchor(el, '');
		// An image bubble is NOT the toolbar form's owner, so nothing needs
		// `linkHref` preserved for it — and leaving a previous link's href in
		// place made `ContextBubble`'s `liveHref`/`liveTargetUrl` resolve the
		// OLD link's URL for the image's Open/Copy safety gate.
		//
		// **Arm-independent, and that is the only property this claim can honestly
		// make.** When a prior bubble existed, the funnel's `replacesTarget` arm
		// has already cleared the mirror through `closeSubordinateForms`; when the
		// toolbar form was sitting open behind it, `formTakesOver` has. Neither
		// arm fires for a bubble opening with NO prior bubble and no live form — so
		// this write is what covers that gap, and it is a re-seed of a field the
		// funnel does not reliably reach rather than a second spelling of a clear
		// it does. (The paragraph that used to stand here justified the write by
		// claiming the `panelHooks.onClose` path "leaves `linkHref` alone", which
		// is about a different function entirely — one path's comment standing in
		// for two.)
		else if (type === 'image') linkHref = '';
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
					right: Math.max(start.right, end.right)
				},
				from,
				to
			};
		} catch {
			// Destroyed/detached view — the caller drops the bubble.
			return null;
		}
	}

	/** Geometry → bubble position, from a geometry the caller already holds. */
	function placeAtSelectionGeometry(
		geometry: SelectionGeometry,
		base: { type: 'text' | 'link' | 'image'; el: HTMLElement; href?: string; src?: string }
	): ContextMenuTarget {
		const { box, from, to } = geometry;
		const { y, below } = flipAboveBelow(box, CONTEXT_MENU_FLIP_PX);
		return {
			...base,
			x: rectMidX(box),
			y,
			below,
			selFrom: from,
			selTo: to
		};
	}

	/** Selection geometry → bubble position, for the open paths only.
	 * `repositionContextMenu` does NOT come through here: it reads the geometry
	 * itself so `anchorIsVisible` can share the same one. */
	function placeAtSelection(
		editor: Editor,
		base: { type: 'text' | 'link' | 'image'; el: HTMLElement; href?: string; src?: string }
	): ContextMenuTarget | null {
		const geometry = readSelectionGeometry(editor);
		if (!geometry) return null;
		return placeAtSelectionGeometry(geometry, base);
	}

	function openTableMenu(): boolean {
		// Same teardown latch as `openContextMenu`; the boolean is the contract
		// callers dispatch on, so a destroyed store reports "did not open".
		if (!latch.guard()) return false;
		const menus = opts.getMenus?.() ?? editorMenus;
		// `sectionActionIds`, not `menus.table.edit.length`. The old inline length
		// test optional-chained `menus.table?.event` and then dereferenced
		// `menus.table.edit` unguarded, three lines apart — so the one host config
		// the resolver exists to survive, `{ enabled: true, table: { event: 'handle' } }`,
		// threw `TypeError: Cannot read properties of undefined (reading 'length')`.
		// Reachable from two raw DOM keydown paths in `mount-editor.ts`, one of
		// which has already called `e.preventDefault()` — so the browser's own menu
		// was eaten and nothing opened. The resolver also carries the `warnOnce`
		// breadcrumb the inline test had none of.
		if (
			opts.getReadonly() ||
			!menus.enabled ||
			menus.table?.event !== 'handle' ||
			!sectionActionIds(menus.table, 'edit', 'table')?.length
		)
			return false;
		const editor = liveEditor(opts.getEditor());
		if (!editor || !editor.isActive('table')) return false;
		const containerEl = opts.getContainerEl();
		if (!containerEl) return false;
		// After the fallible placement, for the reason the same ordering note
		// gives in `refreshContextMenu`: clearing the anchor first stranded an
		// open link/image bubble on a null one whenever `coordsAtPos` threw.
		const menu = placeAtSelection(editor, { type: 'text', el: containerEl });
		if (!menu) return false;
		activeContextEl = null;
		// A text target carries no link URL, so the previous link's must not
		// survive into it — the same reason `openContextMenu` re-seeds the field
		// for an `image` target. `ContextBubble`'s `liveHref` is
		// `linkHref || contextMenu.href`, and a text menu has no `href`, so a
		// leftover value made the text bubble's Open/Copy safety gate evaluate
		// the PREVIOUS link's URL. Latent only because the shipped `text.edit`
		// omits `open`, and `'open'` is the first entry of `link.edit`.
		//
		// Written BEFORE `setMenu` on purpose, so it lands on the arm the funnel
		// does not cover: a table menu opening with no prior bubble and no live
		// form triggers neither `replacesTarget` nor `formTakesOver`, and that is
		// precisely the case the leftover survives.
		linkHref = '';
		setMenu(menu);
		return true;
	}

	/**
	 * The teardown latch, on the four entry points that used to rely on reaching
	 * an empty `$state` instead.
	 *
	 * `setMenu` (421), `openContextMenu` (580), `openTableMenu` (667),
	 * `openLinkForm` (1203) and `blockSelectionMenu` (1387) all guard, each with
	 * the reason that applies to it. These four did not, and they are NOT
	 * neutralised the way `runMenuAction` is:
	 *
	 *  - `refreshContextMenu` and `repositionContextMenu` write `activeContextEl`
	 *    and `linkHref` BEFORE the funnel refuses;
	 *  - `onDocPointerDown` writes `selectionBlock` on two arms — which the
	 *    `blockSelectionMenu` docstring calls out as a latch `destroy()` already
	 *    cleared;
	 *  - and the two reposition paths each pay two `coordsAtPos` layout reads per
	 *    keystroke, which is work against a destroyed store.
	 *
	 * **What this was actually fenced by.** `Editor.svelte`'s teardown order —
	 * `detachListeners()`, then `instance.teardown()`, then `shell.destroy()` —
	 * means the listeners are already gone and the editor already dead by the
	 * time the latch closes, so nothing reaches these in-repo. That is an accident
	 * of ORDER, and the module's own `editor-audit-lessons.md` §27 is the case
	 * record for the mistake (`find.svelte.ts` used an epoch where a latch was
	 * needed and every exported handler kept running after `destroy()`). It is
	 * reachable through the `internals` rewire seam, where a host owns the tiptap
	 * instance and calls `shell.destroy()` against a live editor. `surface.test.ts`
	 * fences ACCESSORS, not methods, so nothing caught it either.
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
		if (contextLinkOpen || contextImageAltOpen || opts.getOpenMenu() === 'find') return;
		// One branch, because the two latches it replaces are mutually exclusive in
		// practice (an in-container press cannot also be an outside one) and both
		// answered the same question. `pointer` is named rather than folded into
		// the guard above because it has a distinct consequence: a drag in progress
		// closes a TEXT bubble, because the caret is about to be somewhere else and
		// the menu is describing a position that no longer exists.
		if (selectionBlock) {
			if (selectionBlock === 'pointer' && contextMenu?.type === 'text') setMenu(null);
			return;
		}
		if (menus.text?.event === 'selection') {
			if (!editor.state.selection.empty) {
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
				const menu = placeAtSelection(editor, {
					type: 'text',
					el: containerEl
				});
				if (!menu) return;
				activeContextEl = null;
				// The layout read ABOVE is paid on every one of these calls, not only on a
				// replacement: `placeAtSelection` → `readSelectionGeometry` does two
				// `coordsAtPos`, and this runs per keystroke while a text bubble is
				// open. The `sameContextMenu` skip below is therefore a STATE-write
				// saving, not a layout one, and it is worth being exact about that
				// because the comment it used to carry claimed the opposite.
				//
				// **It cannot be hoisted above the placement, and the reason is the
				// next paragraph.** A cheaper pre-check would have to decide "is the
				// selection unchanged" before computing the thing the comparison is
				// made on, which is precisely the epsilon trade the note below
				// rejects: `ContextBubble.bubblePressed` re-probes
				// `editor.isActive(...)` because the menu's IDENTITY changed, so a
				// sub-epsilon suppression leaves the bubble's mark toggles stale
				// against the toolbar's own buttons — and staleness in a toggle is
				// worse than a redundant re-render. Two `coordsAtPos` per keystroke is
				// the price of not having that, and it is the right trade.
				//
				// A replacement, once we HAVE decided to make one, also costs a fresh
				// `$state.raw` identity, which invalidates the bubble's `actions` /
				// `tableActions` deriveds and `contentKey`. So a target IDENTICAL in
				// every observable field does not go through `setMenu` — a pure no-op
				// that also covers the double-fire of one keystroke (a `transaction`
				// and a `selectionUpdate` both reach here through the shared
				// coalescer).
				//
				// The epsilon guard `repositionContextMenu` uses (`movedTo`) is
				// deliberately NOT applied here, and must not be: that path only
				// moves a bubble whose *anchor* moved, while here the content is
				// the selection — `ContextBubble.bubblePressed` re-probes
				// `editor.isActive(...)` because the identity changed. Suppressing
				// a sub-epsilon change would leave the bubble's mark toggles stale
				// against the toolbar's own buttons, and staleness in a toggle is
				// worse than a redundant re-render.
				if (sameContextMenu(contextMenu, menu)) return;
				// `linkHref = ''` alongside `activeContextEl = null`, for the same
				// reason `openTableMenu` and `openContextMenu('image')` do it: a
				// text menu carries no link URL, so a leftover one would feed
				// `ContextBubble`'s `liveHref` / `unsafeOpen` — the bubble's Open
				// and Copy actions would then be gated on the PREVIOUS link's
				// address.
				//
				// **The comment that used to stand here claimed the funnel "cannot
				// do it", and that was false:** `setMenu` clears the mirror on its
				// `replacesTarget` arm, which a link → text bubble switch does fire.
				// What the funnel does not reach is the arm this write exists for —
				// a text bubble opening with NO prior bubble and no live form,
				// which triggers none of the three — so it is a re-seed for the
				// gap, not a duplicate of a clear that already happened.
				linkHref = '';
				setMenu(menu);
				return;
			}
		}
		if (contextMenu?.type === 'text') {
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
	 * `surface.test.ts`.
	 * Same shared `createRafCoalescer` as the toolbar — and, like it, ALLOCATED
	 * PER MOUNT whether or not anything calls it. That is one rAF handle and one
	 * closure per editor instance for a seam nothing in this repo drives, which is
	 * worth stating plainly: every OTHER store's coalescer backs a live path, so
	 * "allocated per mount" reads as a cost this one also pays rather than as an
	 * idle allocation. It is kept because it is a real seam (`internals`), it is
	 * unit-tested, and it is pinned as a name by `surface.test.ts` — but nobody
	 * should add a SECOND coalescing layer on top of it, which is the one mistake
	 * its existence invites.
	 *
	 * No latch check inside: the coalescer's own latch already refuses to run a
	 * queued frame after teardown, and `refreshContextMenu` guards its own entry.
	 * The store's latch still guards the immediate `announce` path. */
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
		anchorRect: DOMRect | null
	): boolean {
		const containerEl = opts.getContainerEl();
		const containerRect = containerEl?.getBoundingClientRect();
		if (!containerRect) return false;
		if (activeContextEl && activeContextEl !== containerEl) {
			return anchorRect ? anchorVisibleInContainer(anchorRect, containerRect) : true;
		}
		if (contextMenu?.type === 'text') {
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
		next: { x: number; y: number; below: boolean }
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
		if (contextMenu.type === 'text') {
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
			const href = syncHrefFromAnchor(activeContextEl, contextMenu.href);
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
		if (editor.state.selection.empty) {
			setMenu(null);
			return;
		}
		// Capture the OLD identity before the funnel write, same ordering
		// rule `setMenu` documents for its own predicates. `movedTo` takes both
		// sides as arguments rather than reading `contextMenu` itself: it used to
		// close over module state and assert `contextMenu!` three times, which
		// meant the comparison's second operand was invisible at the call site and
		// the function could only be exercised with a live menu mounted.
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
		closeMenu: () => void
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
			selectionBlock = 'pointer';
			if (contextMenu && (contextMenu.type === 'link' || contextMenu.type === 'image')) {
				setMenu(null);
			}
			return;
		}
		selectionBlock = 'outside';
		setMenu(null);
	}

	function onDocPointerUp() {
		if (!latch.guard()) return;
		// Releases ONLY the drag. An `outside` press is released by the next
		// `selectionUpdate` instead, because a press outside the editor is cleared
		// by the caret moving, not by the finger lifting — the two were separate
		// booleans precisely because their release events differ.
		if (selectionBlock !== 'pointer') return;
		selectionBlock = null;
		refreshContextMenu();
	}

	function runMenuAction(
		action: ContextMenuAction,
		actionType?: 'text' | 'link' | 'image' | 'table'
	): boolean | Promise<boolean> {
		const menu = contextMenu;
		const editor = liveEditor(opts.getEditor());
		if (!menu || !editor) return false;
		const targetType = actionType ?? menu.type;
		if (action.hook === 'editImage') {
			if (opts.getReadonly() || menu.type !== 'image' || !selectImageElement(editor, menu.el))
				return false;
			let alt: string;
			try {
				const attrs = editor.getAttributes('image');
				alt = typeof attrs.alt === 'string' ? attrs.alt : '';
			} catch {
				// Editor torn down between the liveness check and the read: there
				// is no image to retitle, so the action declines rather than
				// opening an alt form seeded from nothing.
				return false;
			}
			contextImageAlt = alt;
			contextImageAltOpen = true;
			// `tick()` rejects when any $effect throws, so the trailing catch
			// keeps a torn-down tick off the unhandled-rejection path — every
			// sibling async continuation in this file does the same.
			fireAndForget(
				tick().then(() => {
					if (contextImageAltOpen) contextImageAltInput?.focus();
				})
			);
			return true;
		}
		if (action.hook === 'bubbleLink' || action.hook === 'editLink') {
			// Opening the link form is an edit operation — never in view mode.
			if (opts.getReadonly()) return false;
			if (action.hook === 'editLink') {
				// Caret first, form second: the form seeds from the selection,
				// so moving before opening is what makes the seed post-move
				// correct. Opening first means re-seeding after the move instead.
				try {
					const pos = editor.view.posAtDOM(menu.el, 0);
					if (typeof pos !== 'number' || focusedChain(editor).setTextSelection(pos).run() === false)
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
				const seed = menu.href ?? '';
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
					openLinkForm(seed, 'accumulate').then((opened) => {
						// False covers declined (readonly/teardown), superseded by a
						// later open, and closed across the tick — all three mean
						// "this open must not seed anything".
						if (!opened) return;
						if (!contextLinkOpen) return;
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
						if (!sameContextTarget(contextMenu, { type: 'link', el: anchorEl })) return;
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
						const href = markHref(editor);
						if (href) {
							linkHref = href;
							if (!contextLinkUrl) contextLinkUrl = href;
						}
						const anchorText = menu.el.textContent ?? '';
						if (anchorText && !contextLinkText) contextLinkText = anchorText;
					})
				);
				return true;
			}
			// bubbleLink: fresh form for the selection under the bubble.
			// Fire-and-forget, same contract as the `editLink` branch above: the
			// form focuses after its own `tick`, and a rejection can only be a
			// torn-down tick or a throw from the seeding reads — which
			// `openLinkForm`'s internal guards already absorb. The form is open
			// either way, so there is nothing for the user to be told.
			fireAndForget(openLinkForm('', 'replace'));
			return true;
		}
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
			targetType === 'link' ? syncHrefFromAnchor(menu.el, menu.href ?? linkHref) : menu.href;
		const ctx = {
			type: targetType,
			el: menu.el,
			href: liveHref,
			src: menu.src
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
				// command had run. `run` is optional in the type,
				// `registerContextAction` rejects a list entry with no
				// implementation, and a host `menus` config is plain JS that
				// nothing type-checks: this store is where the two meet, so this
				// is where the invariant belongs (§21 — move the answer rather than
				// re-spell it).
				//
				// DEV-warn, never a silent no-op: the shape is a config fault, so
				// `warnOnce` is the module's existing answer rather than a fourth
				// logging dialect.
				if (typeof action.run !== 'function') {
					warnOnce(
						`unimplemented-action:${action.id}`,
						`Editor: context-menu action "${action.id}" has no run/hook/palette ` +
							`implementation, so pressing it did nothing.`
					);
					return false;
				}
				// Through `actionAllowedInReadonly`, not `!action.readonlySafe`. The
				// seam's docstring enumerates three other spellings of this gate and
				// warns that "a fourth spelling is a fourth place to forget the flag".
				// The difference is not cosmetic: the seam is a STRICT `=== true` and a
				// truthiness test is not, so a host registering an action with
				// `readonlySafe: 1` from plain JS has it dispatched HERE, refused by
				// `runContextAction` on the registered path, and dropped at render by
				// `resolveMenuActions` — three answers to one question, from one
				// module.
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
		// **This is the ONE application of the ladder for this dispatch.** It
		// returned an already-settled `boolean | Promise<boolean>`, and
		// `ContextBubble` fed that value back through `settleActionResult` a second
		// time — so the "did it work" contract was applied twice per click, the
		// outer application was the one that produced the announce, and the outer
		// one could never log (the inner had already folded the rejection to
		// `false`). One ladder, applied once, at the surface that owns the outcome.
		return settleActionResult(action.id, result, finish);
	}

	/**
	 * Opens the shared link form: sets the flag, seeds both inputs, focuses
	 * the field the user acts on next (the form only renders after the state
	 * change flushes). The one entry point for all three paths — bubbleLink
	 * (text menu), editLink (hovered-link card), the toolbar-opened form
	 * (panel hook) — and the preview card's Edit. Never in view mode.
	 *
	 * Seed modes: `replace` starts the form fresh at `seedHref` + the
	 * selection's text (bubble actions act on the target under the bubble);
	 * `accumulate` keeps drafts already typed into the form, falling back to the
	 * selection's own href/text (the toolbar form and the preview card's
	 * Edit survive re-opens that way).
	 *
	 * **Resolves `true` only if THIS open won and the form is live.** The
	 * supersede check is inside rather than left to a caller reading
	 * `linkFormEpoch` back out; see the note at the closing guards.
	 */
	async function openLinkForm(
		seedHref: string,
		mode: 'replace' | 'accumulate' = 'replace'
	): Promise<boolean> {
		// The form flags are written directly below rather than through
		// `setMenu`, so this opener needs its own teardown latch.
		if (!latch.guard()) return false;
		if (opts.getReadonly()) return false;
		const epoch = ++linkFormEpoch;
		// `liveEditor`, like every other read of the instance in this file. The
		// teardown latch above is the coarse guard; this is the one that catches a
		// destroy that lands between the latch and here, where the form would
		// otherwise seed itself from a destroyed editor's attributes.
		const editor = liveEditor(opts.getEditor());
		const target = currentLinkDraftTarget(editor);
		const keepDraft = mode === 'accumulate' && sameLinkDraftTarget(linkDraftTarget, target);
		// The MARK reader, and this site's write policy is UNCONDITIONAL: a fresh
		// form takes `seedHref` when the mark is empty, which is why the two
		// mark-side writes differ while sharing one read.
		const editorHref = markHref(editor);
		let hasLink: boolean;
		try {
			hasLink = Boolean(
				editorHref ||
				seedHref ||
				(typeof editor?.isActive === 'function' && editor.isActive('link'))
			);
		} catch {
			// Benign by design: the mark read raced a teardown between the
			// `liveEditor` above and this call, so `editor.isActive` threw on a
			// half-destroyed view. Recoverable — the seed is the fallback the form
			// uses for a selection that has no mark yet, which is exactly the state
			// a torn-down editor is indistinguishable from. No log: the panel it
			// would open against is the one being torn down.
			hasLink = Boolean(seedHref);
		}
		contextLinkOpen = true;
		// `adoptLinkMirror(linkHref, hasLink)`, not a bare field write: this is the
		// one site that knows BOTH halves at once, and it is what the verb exists
		// for. The href handed in is the CURRENT `linkHref`, deliberately
		// unchanged — the resolved value the form will commit is assigned to it
		// four lines below, so this call is a re-seed of the pair, not a write
		// that could disagree with what the bound `<input>` is about to show.
		// (The comment here used to name a different call, `adoptLinkMirror('',
		// hasLink)`, which is not what the next line does.)
		adoptLinkMirror(linkHref, hasLink);
		linkDraftTarget = target;
		// ONE resolver for both fields. They describe the same thing — "the URL
		// this link has" — and they used OPPOSITE precedence on the same two
		// inputs, so whenever the document's link MARK and the anchor ELEMENT's
		// `href` disagreed the mirror the bubble's preview card and `unsafeOpen`
		// gate read was a different string from the bound `<input>`, i.e. from
		// what the form commits.
		//
		// The mark wins for both. The form wraps or edits the document's link mark,
		// so the field must show what the document currently holds — which is also
		// what the next commit will write. The seed is the fallback for a
		// selection with no mark yet (the bubble's "add link" over plain text).
		const resolvedUrl = editorHref || seedHref;
		linkHref = resolvedUrl;
		// `accumulate` keeps what the user already typed, and only falls back to
		// the resolved URL when the draft is empty.
		contextLinkUrl = keepDraft ? contextLinkUrl || resolvedUrl : resolvedUrl;
		let selText = '';
		try {
			const sel = editor?.state.selection;
			// The pre-bound, and it is the same shape `find.svelte.ts#seedFromSelection`
			// uses after this defect was fixed there: the cap has to bound the WORK
			// `textBetween` does, not only the string it returns, so the range is
			// rejected before the read rather than truncated after it. `Ctrl+A` then
			// `Cmd+K` on a large document is the shape — the read walks the whole
			// doc, and the result is assigned into a `$state` that a bound `<input>`
			// holds. Four is generous enough that no selection of
			// `FIND_SEED_MAX_CHARS` is ever rejected, because ProseMirror positions
			// are not characters — which is what `SEED_POSITIONS_PER_CHAR` is for, and
			// it is imported rather than re-derived here.
			const tooWide = sel && sel.to - sel.from > FIND_SEED_MAX_CHARS * SEED_POSITIONS_PER_CHAR;
			if (sel && !sel.empty && !tooWide && typeof editor.state.doc?.textBetween === 'function')
				selText = editor.state.doc.textBetween(sel.from, sel.to, ' ') ?? '';
		} catch {
			// Range read failed (detached doc): keep the empty seed, so the form
			// opens blank rather than with a stale selection's text.
		}
		contextLinkText = keepDraft ? contextLinkText || selText : selText;
		await tick();
		// The supersede check lives HERE, beside the `++linkFormEpoch` that took
		// the ticket — there are two early returns above it, so a caller reading
		// the mutable field back would otherwise inherit the PREVIOUS open's
		// ticket and its own guards would pass for the wrong open.
		//
		// Resolving a BOOLEAN moves the whole question inside: the returned value
		// is "this open won and the form is live", and `false` covers the declined,
		// superseded and closed-across-the-tick cases without the caller
		// re-deriving any of them.
		if (epoch !== linkFormEpoch) return false;
		if (!contextLinkOpen) return false;
		// The SAME re-check the `editLink` continuation above carries, and for the
		// same stated reason: when the editor behind this form was replaced — the
		// load-failure Retry builds a new instance — the selection and the mark
		// read below belong to the OLD one. Without it the only protection is the
		// `catch`, which fires only because a replaced editor's `state` throws, and
		// focuses the URL field rather than the text field. That is a benign
		// outcome reached by accident, and the sibling arm already does it on
		// purpose; two continuations reading the same state across the same tick
		// should not differ on whether the instance behind it is still the one this
		// open seeded.
		if (!isSameLiveEditor(opts.getEditor, editor)) return false;
		try {
			const sel = editor?.state.selection;
			const empty = sel?.empty ?? true;
			const inLink =
				typeof editor?.isActive === 'function' ? (editor.isActive('link') ?? false) : false;
			if (empty && !inLink && !contextLinkText) contextLinkTextInput?.focus();
			else contextLinkInput?.focus();
		} catch {
			// Benign by construction: the selection read raced a detach between the
			// check above and here. Recoverable — the URL field is a valid focus
			// target for every state this form can be in, so the user loses nothing
			// but the intended default.
			contextLinkInput?.focus();
		}
		return true;
	}

	// Panel hooks for the toolbar-opened link form — same shape as
	// find.panelHooks so the shell can wire both uniformly via
	// panel.setPanelHooks(...). Open seeds the href and focuses the input
	// exactly like the bubble form; close hands focus back to the document
	// (the bubble form keeps its own closeEditForm path, which refocuses with
	// the selection it acts on still alive). Keeping choreography in hooks
	// (not $effects) is the load-bearing pattern in docs/editor.md.
	const panelHooks: {
		onOpen: (id: MenuId) => void;
		onClose: (id: MenuId) => void;
	} = {
		onOpen: (id) => {
			if (id !== 'link') return;
			// The bubble MUST close first, and the ORDER is load-bearing:
			// `setMenu(null)` is what clears `contextLinkOpen`, so closing
			// afterwards would leave the flag set and put us straight back here.
			//
			// There is one shared `LinkForm` behind two independent render gates —
			// this panel-slot one (`Editor.svelte`) and the bubble's own
			// (`ContextBubble.svelte`, on `contextLinkOpen`) — and both being true
			// at once meant two visible "Edit link" dialogs editing one URL, with
			// `BubbleLinkForm`'s bind targets bound twice.
			//
			// Reachable without a document `pointerdown` (which would have closed
			// the bubble for us): Ctrl/Cmd+K over a selection, or a tap on a link
			// while the toolbar link panel is already open.
			if (contextMenu) setMenu(null);
			// Fire-and-forget (focus lands after the tick); the catch keeps a
			// torn-down tick from rejecting unhandled.
			fireAndForget(openLinkForm('', 'accumulate'));
		},
		onClose: (id) => {
			// The flag always clears — a displacement (link → palette) must not
			// leak it and gate refreshContextMenu forever. Focus returns
			// only on explicit close (slot empty after closeHooks run during
			// displacement the slot already holds the new menu), and only
			// when focus didn't move to a host control meanwhile (outside
			// press) — see deferDocumentRefocus.
			if (id !== 'link') return;
			contextLinkOpen = false;
			contextLinkHasLink = false;
			refocusIfSlotFree({
				getEditor: opts.getEditor,
				getOccupied: opts.getOpenMenu
			});
		}
	};

	// `contextMenu`/`activeContextEl` are read-only outside the module: every
	// write must go through the setMenu funnel (see its invariant comment) —
	// a raw write would skip the subordinate resets that keep the bubble's
	// palettes and link form from outliving it.
	return {
		get liveMessage() {
			return liveMessage;
		},
		/**
		 * The per-transaction counter. Read inside a `$derived` to make that
		 * derivation re-run when the caret moves — see `caret-tick.svelte.ts`.
		 * `ContextBubble`'s `tableActions` and `headerState` both need it.
		 */
		get caretTick() {
			return caretTick.tick;
		},
		bumpCaretTick() {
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
		blockSelectionMenu(reason: 'outside') {
			// Driven by `mount-editor.ts`'s selection listener, which outlives this
			// store — so it can still fire after teardown and re-arm a latch
			// `destroy()` already cleared.
			if (!latch.guard()) return;
			selectionBlock = reason;
		},
		clearSelectionBlock(reason: 'outside') {
			if (!latch.guard()) return;
			if (selectionBlock !== reason) return;
			selectionBlock = null;
		},
		get selectionBlocked() {
			return selectionBlock;
		},
		get contextLinkOpen() {
			return contextLinkOpen;
		},
		set contextLinkOpen(v: boolean) {
			// Guarded, like every `bind:this` above: `editor-shell.md` states the
			// rule flatly — "every public accessor latches, including the
			// bindable ones" — and half this class did not. The omission is
			// invisible exactly because its siblings refuse: `ContextBubble`'s
			// `closeEditForm` writes this and `contextLinkText` from a component
			// unmount, and both landed on a torn-down store.
			if (!latch.guard()) return;
			contextLinkOpen = v;
		},
		get contextLinkUrl() {
			return contextLinkUrl;
		},
		set contextLinkUrl(v: string) {
			if (!latch.guard()) return;
			contextLinkUrl = v;
		},
		get contextLinkInput() {
			return contextLinkInput;
		},
		set contextLinkInput(v: HTMLInputElement | null) {
			// The teardown guard `table-grid.svelte.ts`'s `set tableGridEl`
			// documents at length, applied to every `bind:this` in this family.
			// `destroy()` nulls these four nodes and THEN closes the latch, so a
			// `bind:this` unmount write landing between those two statements was
			// accepted, leaving the store believing it owns a node that is no
			// longer in the document — the same stranded-anchor shape the
			// explicit nulling above exists to prevent, arriving through the
			// other door. The fix landed in that one sibling and not here, which
			// is exactly the drift the guard was added to stop.
			if (!latch.guard()) return;
			contextLinkInput = v;
		},
		get contextLinkText() {
			return contextLinkText;
		},
		set contextLinkText(v: string) {
			if (!latch.guard()) return;
			contextLinkText = v;
		},
		get contextLinkTextInput() {
			return contextLinkTextInput;
		},
		set contextLinkTextInput(v: HTMLInputElement | null) {
			// Guarded for the reason `contextLinkInput` above states, and this one
			// is the binding that reaches the store from TWO components
			// (`ContextBubble.svelte` and `Editor.svelte`) — so it has the most
			// unmount writes to refuse of the four.
			if (!latch.guard()) return;
			contextLinkTextInput = v;
		},
		get contextImageAltOpen() {
			return contextImageAltOpen;
		},
		set contextImageAltOpen(v: boolean) {
			if (!latch.guard()) return;
			contextImageAltOpen = v;
		},
		get contextImageAlt() {
			return contextImageAlt;
		},
		set contextImageAlt(v: string) {
			if (!latch.guard()) return;
			contextImageAlt = v;
		},
		get contextImageAltInput() {
			return contextImageAltInput;
		},
		set contextImageAltInput(v: HTMLInputElement | null) {
			// Guarded for the reason `contextLinkInput` above states.
			if (!latch.guard()) return;
			contextImageAltInput = v;
		},
		get linkHref() {
			return linkHref;
		},
		/**
		 * The ONE external write to the link mirror, and it is a verb rather
		 * than a setter for the reason the two writers above disagree.
		 *
		 * A bare property assignment would make the module's own "two sources,
		 * two named writers" claim three, with the third living outside the
		 * file that documents them and free to take the OPPOSITE policy:
		 * `syncHrefFromAnchor` deliberately does not clear when
		 * the anchor cannot be read, while this site WANTS `markHref`'s `''` to
		 * land when the editor tore down. A bare property handed the caller a
		 * policy question this module has already answered twice, in two
		 * directions.
		 *
		 * Both fields move together wherever the pair is REPLACED wholesale —
		 * `closeSubordinateForms` (which was the site that did not, and now routes
		 * through this same file-local function) and the close hook below. They do
		 * NOT move together where one field is deliberately left alone: `openLinkForm`
		 * clears the flag first and only overwrites `linkHref` once the mark and seed
		 * have been resolved, and the link-form close hook clears the flag WITHOUT
		 * touching `linkHref` — the preview card reads `linkHref` to decide whether
		 * the existing link is safe to open, so clearing it there would hide exactly
		 * the information the card exists to show. The invariant is therefore the
		 * weaker and more useful one: the verb exists so that replacing BOTH is one
		 * call, and a site that replaces only one is saying something deliberate.
		 *
		 * Deliberately not a `$derived` — see the file-local `adoptLinkMirror`,
		 * which carries that reasoning and the writes. This is a thin delegate:
		 * the returned object is built inside the factory, so `closeSubordinateForms`
		 * cannot reach a method literal and both have to go through the same
		 * local function for "one verb for both" to be true rather than claimed.
		 */
		adoptLinkMirror: (href: string, hasLink: boolean) => {
			if (!latch.guard()) return;
			adoptLinkMirror(href, hasLink);
		},
		markHref,
		get contextLinkHasLink() {
			return contextLinkHasLink;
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
			linkDraftTarget = null;
			// FIRST, before anything that could be observed: bump the epoch so an
			// `openLinkForm` still awaiting `tick()` resolves `false` instead of
			// reaching its focus call. This is `find.svelte.ts`'s `openEpoch++`,
			// and it was the one line the sibling guard was missing.
			//
			// It was working by accident. `destroy()` clears `contextLinkOpen`
			// indirectly, via `setMenu(null)` → `closeSubordinateForms()`, and the
			// post-tick `if (!contextLinkOpen)` check happened to notice. But that
			// couples "this form may not focus itself after teardown" to an
			// unrelated function's field list: change `closeSubordinateForms` to
			// leave `contextLinkOpen` alone for any path it does not own and the
			// continuation walks straight into `contextLinkInput?.focus()`.
			// The epoch is the gate that says what it means; the flag is state.
			linkFormEpoch++;
			refreshCoalescer.destroy();
			liveTimer.destroy();
			liveMessage = '';
			// `destroy`, not `clearTimers`: this is the tracker's teardown (the
			// tracker is an `internals` seam, so the public entry point should
			// be the exercised one).
			hover.destroy();
			caretTick.destroy();
			// LAST, through the funnel: `setMenu(null)` is what clears
			// `contextMenu`, `activeContextEl` (a retained DOM node), the
			// context-form FLAGS and `keepOpenForKeyboardFocus`. A hand-written
			// copy of those resets here would be invisible to a test that only
			// asserts the flags are false, so the funnel is the only writer.
			// `keepOpenForKeyboardFocus`, `selectionBlock`, `bubbleFocused` and
			// `linkDraftTarget` stay hand-written: the funnel clears
			// `keepOpenForKeyboardFocus` and `bubbleFocused` on the `!menu` path
			// but knows nothing of the other two, and duplicating only what the
			// funnel does not own is the whole point.
			//
			// The four `bind:this` nodes below are the funnel's business only in
			// the sense that it does NOT touch them, and Svelte's unmount nulls
			// them in the shipped path. They are nulled here explicitly anyway, so
			// a rewiring host driving this store without a component cannot strand
			// a detached node on a store whose handlers stay reachable. The list
			// has to be read off the `bind:` sites, not off the components:
			// `contextLinkTextInput` is bound in TWO places (`ContextBubble.svelte`
			// and `Editor.svelte`).
			contextMenuEl = null;
			contextLinkInput = null;
			contextLinkTextInput = null;
			contextImageAltInput = null;
			// …and the three user-entered DRAFTS, which no close clears on purpose and
			// which therefore survived teardown. `closeSubordinateForms` owns the form
			// FLAGS and the link mirror and deliberately leaves what the user TYPED
			// alone — `accumulate` mode depends on a draft surviving a re-open, so a
			// close must keep it. That is a correct answer for a close and the wrong
			// one for a TEARDOWN: there is nothing left to re-open into, and the
			// returned handlers stay reachable on an `internals` seam, so
			// `contextLinkUrl` / `contextLinkText` / `contextImageAlt` would hold a
			// URL, a label and an alt-text the user had typed into a component that no
			// longer exists. The asymmetry is the one `find.svelte.ts` had and no
			// longer does — a reported field nothing retires — so this is the same fix
			// in the sibling store.
			contextLinkUrl = '';
			contextLinkText = '';
			contextImageAlt = '';
			setMenu(null);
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
		 * `accumulate` vs `replace` seeding rule and the focus target. It is on
		 * the same grounds as the two `*Deferred` members above and unlike
		 * `flushFindTerm`, which had no host that wanted it either.
		 */
		openLinkForm,
		panelHooks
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
