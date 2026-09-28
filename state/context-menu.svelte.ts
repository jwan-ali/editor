// Context menu state — floating bubbles for link/image hover, table caret,
// and text selection. Single slot `contextMenu`; the hover timers + grace
// choreography live in hover.ts.

import { tick } from 'svelte';
import type { Editor } from '@tiptap/core';
import type { ContextMenuAction, EditorMenusConfig } from '../editor-menus';
import type { MenuId } from './panel.svelte';
import {
	editorMenus,
	isCopyAction,
	lookupContextAction,
	contextActionFailedMessage
} from '../editor-menus';
import { isPromiseResult, runContextAction } from '../actions';
import {
	anchorVisibleInContainer,
	CONTEXT_MENU_FLIP_PX,
	flipAboveBelow,
	REPOSITION_EPSILON_PX
} from '../placement';
import { composedElementFromEvent, isDetached, selectImageElement } from '../menu-dom';
import { BUBBLE_ROVE_SELECTOR, roveFocus } from '../roving';
import { deferDocumentRefocus, isSameLiveEditor, liveEditor } from '../panel-focus';
import { createHoverTracker } from './hover';
import { createRafCoalescer } from './raf-coalesce';
import { createTimeout } from './defer';

/** The identity half of a {@link ContextMenuTarget} — the fields that decide
 * whether two targets are the SAME bubble. Exported because the selection
 * bubble's flash predicate asks the same question from the component side. */
export type ContextMenuIdentity = Pick<ContextMenuTarget, 'type' | 'el'>;

/**
 * Is `a` the SAME bubble target as `b` — same type AND same element?
 *
 * FOUR call sites depend on this being ONE rule with opposite polarity —
 * `setMenu`'s `replacesTarget` (inverted), `runMenuAction`'s `finish`, the
 * editLink reseed, and `ContextBubble.runBubbleAction`'s flash guard — gating
 * two halves of a single invariant (reset the subordinate forms / keep the bubble
 * open). Three of the four once dropped the `type` half. That is safe today only
 * because a DOM element is either an `<a>` or an `<img>`, never both, so the
 * looser form happens to agree; a divergence is silent, with the bubble closing
 * or the flash not firing and no log line either way.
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
	 * text (selection). The caret-triggered `'table'` bubble was replaced by the
	 * Notion-style handles (TableHandles.svelte) — the widened
	 * MenuTargetType survives only in the action registry's ctx shape. */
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
	let suppressSelectionMenu = $state(false);
	// Read imperatively only (the in-container pointerdown latch), never by
	// a derived or the template — a plain `let` keeps the write off the proxy
	// without losing anything. `suppressSelectionMenu` above is read by
	// `mount-editor.ts`, so that one must stay `$state`.
	let selectionPointerActive = false;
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
	let linkHref = $state('');
	let contextMenuEl = $state<HTMLDivElement | null>(null);
	let activeContextEl: HTMLElement | null = null;
	let keepOpenForKeyboardFocus = false;
	// Whether the bubble currently holds DOM focus. Driven by the component's
	// `focusin`/`focusout` pair (focus EVENTS, never an `activeElement` read —
	// inside a shadow root that is the shadow HOST, and every `contains` test
	// fails). The close funnel reads it to decide whether a close that did not
	// come from a keydown has to hand the caret back.
	let bubbleFocused = false;
	// Teardown latch, declared with the rest of the module state rather than
	// next to the refresh coalescer below: `announce` reads it, and a reader
	// hitting a TDZ-looking reference 200 lines above its declaration is a
	// trap this file has already paid for once.
	let destroyed = false;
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
		if (destroyed) return;
		liveTimer.clear();
		liveMessage = '';
		liveTimer.set(() => {
			liveMessage = message;
		}, 0);
	}

	function currentLinkDraftTarget(): LinkDraftTarget {
		if (contextMenu?.type === 'link') return { anchor: contextMenu.el, from: null, to: null };
		try {
			const selection = opts.getEditor()?.state.selection;
			return {
				anchor: null,
				from: typeof selection?.from === 'number' ? selection.from : null,
				to: typeof selection?.to === 'number' ? selection.to : null
			};
		} catch {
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
		if (destroyed) return;
		if (menu === null) hover.clearTimers();
		if (menu === null && contextMenu === null && !contextLinkOpen && !contextImageAltOpen) return;
		// Both predicates are read BEFORE the write below, or they are
		// unreachable: `contextMenu = menu` a few lines on makes
		// `contextMenu === null` false for every non-null `menu`.
		const noPriorBubble = contextMenu === null;
		const replacesTarget =
			menu !== null && contextMenu !== null && !sameContextTarget(menu, contextMenu);
		if (replacesTarget) {
			hover.clearTimers();
			keepOpenForKeyboardFocus = false;
			contextLinkOpen = false;
			contextImageAltOpen = false;
			contextLinkHasLink = false;
			opts.closeOrphanPalettes?.();
		}
		contextMenu = menu;
		if (!menu) {
			keepOpenForKeyboardFocus = false;
			contextLinkHasLink = false;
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
				deferDocumentRefocus({
					getEditor: opts.getEditor,
					// "Did a bubble re-open in the microtask?" — this module's own
					// slot, NOT `opts.getOpenMenu` (that is the PANEL slot: a
					// `find`/`link` panel opening there must not cancel a
					// reclaim, and a bubble re-opening must).
					getOpenMenu: () => (contextMenu ? 'ctx' : null)
				});
			}
		}
		// The shared link form lives inside the text/link bubble; the image-alt
		// form lives inside the image bubble. Both die with the bubble, and
		// both must be reset when an image target takes over — a stale
		// `contextLinkOpen` would gate refreshContextMenu and silence
		// selection menus forever.
		//
		// The reset is keyed on the TARGET changing, never on the new menu's
		// type alone. A geometry-only refresh — `repositionContextMenu` on
		// every scroll/resize, `refreshContextMenu` on selection churn —
		// rebuilds the menu from the same anchor, and keying on the type made
		// every one of those writes dismiss the form being typed in. The
		// target change is already handled by the `replacesTarget` branch
		// above; the one case it cannot cover is a bubble opening with no
		// prior bubble, which is the panel-slot toolbar link form sitting
		// open behind it. Reads the pre-write `noPriorBubble` for the same
		// reason `replacesTarget` does — after line 159 this is always false.
		const imageTakesOver = menu !== null && noPriorBubble && menu.type === 'image';
		if (!menu || replacesTarget || imageTakesOver) {
			contextLinkOpen = false;
			contextImageAltOpen = false;
		}
	}

	/** Close the menu (releasing its anchor and subordinates). */
	function close() {
		setMenu(null);
	}

	async function focusContextMenu() {
		if (!contextMenu || destroyed) return;
		keepOpenForKeyboardFocus = true;
		try {
			await tick();
			// The state may have closed (or been torn down) across the tick;
			// roving a detached node would strand the keyboard.
			if (destroyed || !contextMenu) return;
			roveFocus(contextMenuEl, BUBBLE_ROVE_SELECTOR, null, 1);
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
		return { ...base, x: rect.left + rect.width / 2, y, below };
	}

	function openContextMenu(type: 'link' | 'image' | 'text', el: HTMLElement) {
		// `setMenu` latches too, but this opener writes `activeContextEl` and
		// `linkHref` BEFORE reaching the funnel — and `activeContextEl` is the
		// retained DOM node, which is the half teardown must not leave behind.
		if (destroyed) return;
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
		if (type === 'link') linkHref = href ?? '';
		// An image bubble is NOT the toolbar form's owner, so nothing needs
		// `linkHref` preserved for it — and leaving a previous link's href in
		// place made `ContextBubble`'s `liveHref`/`liveTargetUrl` resolve the
		// OLD link's URL for the image's Open/Copy safety gate. Cleared, not
		// blanked wholesale: the toolbar form reads this field directly.
		else if (type === 'image') linkHref = '';
	}

	/** Selection geometry → bubble position: shared by the open path
	 * (refreshContextMenu) and the reposition path (repositionContextMenu) —
	 * coords read, midpoint x, and the flipAboveBelow rule live here once. */
	function placeAtSelection(
		editor: Editor,
		base: { type: 'text' | 'link' | 'image'; el: HTMLElement; href?: string; src?: string }
	): ContextMenuTarget | null {
		const { selection } = editor.state;
		let from;
		let to;
		try {
			from = editor.view.coordsAtPos(selection.from);
			to = editor.view.coordsAtPos(selection.to);
		} catch {
			// Destroyed/detached view — the caller drops the bubble.
			return null;
		}
		const { y, below } = flipAboveBelow(
			{ top: Math.min(from.top, to.top), bottom: Math.max(from.bottom, to.bottom) },
			CONTEXT_MENU_FLIP_PX
		);
		// The selection range rides along as part of the target's identity —
		// see `ContextMenuTarget.selFrom` and `sameContextMenu`.
		return {
			...base,
			x: (from.left + to.right) / 2,
			y,
			below,
			selFrom: selection.from,
			selTo: selection.to
		};
	}

	function openTableMenu(): boolean {
		// Same teardown latch as `openContextMenu`; the boolean is the contract
		// callers dispatch on, so a destroyed store reports "did not open".
		if (destroyed) return false;
		const menus = opts.getMenus?.() ?? editorMenus;
		if (
			opts.getReadonly() ||
			!menus.enabled ||
			menus.table?.event !== 'handle' ||
			menus.table.edit.length === 0
		)
			return false;
		const editor = liveEditor(opts.getEditor());
		if (!editor || !editor.isActive('table')) return false;
		const containerEl = opts.getContainerEl();
		if (!containerEl) return false;
		activeContextEl = null;
		const menu = placeAtSelection(editor, { type: 'text', el: containerEl });
		if (!menu) return false;
		setMenu(menu);
		return true;
	}

	function refreshContextMenu() {
		const menus = opts.getMenus?.() ?? editorMenus;
		const editor = liveEditor(opts.getEditor());
		if (!editor) return;
		if (!menus.enabled) {
			if (contextMenu) setMenu(null);
			return;
		}
		// Context forms and the find bar suppress selection menus.
		if (contextLinkOpen || contextImageAltOpen || opts.getOpenMenu() === 'find') return;
		if (suppressSelectionMenu) return;
		if (selectionPointerActive) {
			if (contextMenu?.type === 'text') setMenu(null);
			return;
		}
		if (menus.text?.event === 'selection') {
			if (!editor.state.selection.empty) {
				const containerEl = opts.getContainerEl();
				if (!containerEl) return;
				activeContextEl = null;
				// Destroyed view: coordsAtPos fails inside rAF — drop the bubble.
				const menu = placeAtSelection(editor, {
					type: 'text',
					el: containerEl
				});
				if (!menu) return;
				// A replacement here costs two forced layouts above plus a fresh
				// `$state.raw` identity, and every replacement invalidates the
				// bubble's `actions` / `tableActions` deriveds (two arrays and
				// two `Set`s, plus the registry lookup) and `contentKey`. So a
				// target that is IDENTICAL in every observable field does not go
				// through `setMenu` — which is a pure no-op with no behaviour
				// change, and covers the double-fire of one keystroke (a
				// `transaction` and a `selectionUpdate` both reach here through
				// the shared coalescer) and any no-op transaction.
				//
				// **The epsilon guard `repositionContextMenu` uses (`movedTo`) is
				// deliberately NOT applied here, and must not be.** That one is
				// safe because the reposition path only moves a bubble whose
				// *anchor* moved — its content-dependent state did not change.
				// Here the content is the selection: `ContextBubble.bubblePressed`
				// re-probes `editor.isActive(...)` on every render, so it re-runs
				// *because* the identity changed. Suppressing a sub-epsilon
				// identity change would leave the bubble's Bold / Italic / strike
				// toggles showing the state before the keystroke while the
				// toolbar's own (separately refreshed) buttons show the new one.
				// Staleness in a toggle is worse than a redundant re-render, so
				// this compares the full identity and nothing less.
				if (sameContextMenu(contextMenu, menu)) return;
				setMenu(menu);
				return;
			}
		}
		// Nothing else keeps the bubble alive: a collapsed selection closes it.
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
	 * Same shared `createRafCoalescer` as the toolbar. No `destroyed` check
	 * inside: the coalescer's own latch already refuses to run a queued frame
	 * after teardown. The module-level `destroyed` flag still guards the
	 * immediate `announce` path. */
	function refreshContextMenuDeferred() {
		refreshCoalescer.schedule(refreshContextMenu);
	}

	/** Floating surfaces may only follow their anchor while the anchor is
	 * visible inside the viewport AND the editor container. The viewport check
	 * alone is not enough: an ancestor scroller (the editor card's internal
	 * scroll area) clips the anchor without changing its rect, so a link
	 * scrolled out of the card can still sit in the viewport — there it must
	 * close, not float over the toolbar/chrome. (The check itself lives in
	 * placement.ts.) Two rect reads per call, both inside the
	 * `repositionContextMenu` caller's coalesced frame. */
	function anchorIsVisible(): boolean {
		const containerEl = opts.getContainerEl();
		const containerRect = containerEl?.getBoundingClientRect();
		if (!containerRect) return false;
		if (activeContextEl && activeContextEl !== containerEl) {
			return anchorVisibleInContainer(activeContextEl.getBoundingClientRect(), containerRect);
		}
		const editor = opts.getEditor();
		if (contextMenu?.type === 'text' && editor) {
			try {
				const { from, to } = editor.state.selection;
				const start = editor.view.coordsAtPos(from);
				const end = editor.view.coordsAtPos(to);
				return anchorVisibleInContainer(
					{
						top: Math.min(start.top, end.top),
						bottom: Math.max(start.bottom, end.bottom),
						left: Math.min(start.left, end.left),
						right: Math.max(start.right, end.right)
					},
					containerRect
				);
			} catch {
				return false;
			}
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
	 * The rendered position is unaffected: below the epsilon the old value was
	 * already within a half-pixel of the new one. */
	function movedTo(next: { x: number; y: number; below: boolean }): boolean {
		return (
			Math.abs(next.x - contextMenu!.x) > REPOSITION_EPSILON_PX ||
			Math.abs(next.y - contextMenu!.y) > REPOSITION_EPSILON_PX ||
			next.below !== contextMenu!.below
		);
	}

	function repositionContextMenu() {
		if (!contextMenu) return;
		if (!anchorIsVisible()) {
			setMenu(null);
			return;
		}
		if (contextMenu.type === 'text') {
			const editor = liveEditor(opts.getEditor());
			if (!editor) return;
			if (editor.state.selection.empty) {
				setMenu(null);
				return;
			}
			// Shared bubble rule (placement.ts): sit above, flip below near the top.
			// A null placement (destroyed view) drops the bubble.
			const next = placeAtSelection(editor, contextMenu);
			if (!next) {
				setMenu(null);
				return;
			}
			// Capture the OLD identity before the funnel write, same ordering
			// rule `setMenu` documents for its own predicates.
			if (!movedTo(next)) return;
			setMenu(next);
			return;
		}
		if (activeContextEl) {
			// Detached anchor (row deleted under an open bubble): close instead
			// of jumping to 0,0.
			if (isDetached(activeContextEl)) {
				setMenu(null);
				return;
			}
			const rect = activeContextEl.getBoundingClientRect();
			const href = activeContextEl.getAttribute('href') ?? contextMenu.href;
			if (href !== undefined) linkHref = href;
			const next = { ...placeAtAnchor(rect, contextMenu), href };
			if (!movedTo(next)) return;
			setMenu(next);
		}
	}

	function onDocPointerDown(
		e: PointerEvent,
		openPanelEl: HTMLDivElement | null,
		openTriggerEl: HTMLElement | null,
		closeMenu: () => void
	) {
		const t = composedElementFromEvent(e);
		if (openPanelEl) {
			if (openPanelEl.contains(t)) return;
			if (!openTriggerEl?.contains(t)) closeMenu();
			else return;
		}
		if (contextMenuEl?.contains(t)) return;
		const containerEl = opts.getContainerEl();
		if (containerEl?.contains(t)) {
			selectionPointerActive = true;
			if (contextMenu && (contextMenu.type === 'link' || contextMenu.type === 'image')) {
				setMenu(null);
			}
			return;
		}
		suppressSelectionMenu = true;
		setMenu(null);
	}

	function onDocPointerUp() {
		if (!selectionPointerActive) return;
		selectionPointerActive = false;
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
				return false;
			}
			contextImageAlt = alt;
			contextImageAltOpen = true;
			// `tick()` rejects when any $effect throws, so the trailing catch
			// keeps a torn-down tick off the unhandled-rejection path — every
			// sibling async continuation in this file does the same.
			void tick()
				.then(() => {
					if (contextImageAltOpen) contextImageAltInput?.focus();
				})
				.catch(() => {});
			return true;
		}
		if (action.hook === 'bubbleLink' || action.hook === 'editLink') {
			// Opening the link form is an edit operation — never in view mode.
			if (opts.getReadonly()) return false;
			if (action.hook === 'editLink') {
				// Caret first, form second: the form seeds from the selection,
				// so moving before opening makes the seed post-move correct
				// (the old order opened first and re-seeded after).
				try {
					const pos = editor.view.posAtDOM(menu.el, 0);
					if (
						typeof pos !== 'number' ||
						editor.chain().focus().setTextSelection(pos).run() === false
					)
						return false;
				} catch {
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
				// the trailing catch keeps a torn-down tick from rejecting
				// into an unhandled rejection — the guards inside still bail.
				const promise = openLinkForm(seed, 'accumulate');
				const epoch = linkFormEpoch;
				void promise
					.then(() => {
						// `openLinkForm` bumps `linkFormEpoch` synchronously
						// before its first await, so reading it right after the
						// call yields the ticket this open is about to take.
						// A superseded open (A → quickly B on another anchor)
						// must not seed A's href/text into B's form.
						if (epoch !== linkFormEpoch) return;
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
						// Read first, write second: a throw from `getAttributes`
						// (editor torn down mid-open) must not leave the form
						// half-seeded with a URL but no display text.
						let href = '';
						try {
							href = editor.getAttributes('link').href;
						} catch {
							// Editor torn down mid-open — seeds stay as opened.
						}
						if (typeof href === 'string' && href) {
							linkHref = href;
							if (!contextLinkUrl) contextLinkUrl = href;
						}
						const anchorText = menu.el.textContent ?? '';
						if (anchorText && !contextLinkText) contextLinkText = anchorText;
					})
					.catch(() => {});
				return true;
			}
			// bubbleLink: fresh form for the selection under the bubble.
			// Fire-and-forget, same contract as the `editLink` branch above: the
			// form focuses after its own `tick`, and a rejection can only be a
			// torn-down tick or a throw from the seeding reads — which
			// `openLinkForm`'s internal guards already absorb. The form is open
			// either way, so there is nothing for the user to be told.
			void openLinkForm('', 'replace').catch(() => {});
			return true;
		}
		// `isCopyAction`, not a local `=== 'copy' || === 'copyText'`: this
		// `keepOpen` and `ContextBubble`'s flash predicate are two halves of ONE
		// rule, and when they disagree the bubble closes with no Check icon
		// while `announce('Copied')` still fires. See `COPY_ACTION_IDS`.
		const keepOpen = isCopyAction(action.id);
		const liveHref =
			targetType === 'link' ? (menu.el.getAttribute('href') ?? menu.href ?? linkHref) : menu.href;
		if (targetType === 'link' && typeof liveHref === 'string') linkHref = liveHref;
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
				if (editor.isEditable === false && !action.readonlySafe) return false;
				result = action.run?.({ editor, ...ctx });
			}
		} catch (error) {
			console.error(contextActionFailedMessage(action.id), error);
			return false;
		}
		const finish = (ok: boolean) => {
			if (ok && !keepOpen && sameContextTarget(contextMenu, menu)) {
				setMenu(null);
			}
			return ok;
		};
		// A REJECTION is a fault, not a decline, so it is logged — byte-for-byte
		// the shape `actions.ts`'s `runContextAction` had, where a silent fold to
		// `false` made a host-registered async action's failure indistinguishable
		// from a declined one. Same shared string, so both dispatch surfaces and
		// both timings report in one dialect.
		if (isPromiseResult(result)) {
			return Promise.resolve(result).then(
				(value) => finish(value !== false),
				(error: unknown) => {
					console.error(contextActionFailedMessage(action.id), error);
					return false;
				}
			);
		}
		return finish(result !== false);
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
	 * `accumulate` keeps drafts already typed into the form, falling back to
	 * the selection's own href/text (the toolbar form and the preview card's
	 * Edit survive re-opens that way — the historical behavior of the
	 * $effect this replaces).
	 */
	async function openLinkForm(seedHref: string, mode: 'replace' | 'accumulate' = 'replace') {
		// The form flags are written directly below rather than through
		// `setMenu`, so this opener needs its own teardown latch.
		if (destroyed) return;
		if (opts.getReadonly()) return;
		const epoch = ++linkFormEpoch;
		const editor = opts.getEditor();
		const target = currentLinkDraftTarget();
		const keepDraft = mode === 'accumulate' && sameLinkDraftTarget(linkDraftTarget, target);
		let editorHref = '';
		let hasLink: boolean;
		try {
			editorHref = editor?.getAttributes('link').href || '';
			hasLink = Boolean(
				editorHref ||
				seedHref ||
				(typeof editor?.isActive === 'function' && editor.isActive('link'))
			);
		} catch {
			hasLink = Boolean(seedHref);
		}
		contextLinkOpen = true;
		contextLinkHasLink = hasLink;
		linkHref = editorHref || seedHref;
		linkDraftTarget = target;
		contextLinkUrl = keepDraft ? contextLinkUrl || seedHref || editorHref : seedHref || editorHref;
		let selText = '';
		try {
			const sel = editor?.state.selection;
			if (sel && !sel.empty && typeof editor.state.doc?.textBetween === 'function')
				selText = editor.state.doc.textBetween(sel.from, sel.to, ' ') ?? '';
		} catch {
			// Range read failed (detached doc): keep the empty seed, so the form
			// opens blank rather than with a stale selection's text.
		}
		contextLinkText = keepDraft ? contextLinkText || selText : selText;
		await tick();
		if (!contextLinkOpen) return;
		if (epoch !== linkFormEpoch) return;
		try {
			const sel = editor?.state.selection;
			const empty = sel?.empty ?? true;
			const inLink =
				typeof editor?.isActive === 'function' ? (editor.isActive('link') ?? false) : false;
			if (empty && !inLink && !contextLinkText) contextLinkTextInput?.focus();
			else contextLinkInput?.focus();
		} catch {
			contextLinkInput?.focus();
		}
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
			// Fire-and-forget (focus lands after the tick); the catch keeps a
			// torn-down tick from rejecting unhandled.
			if (id === 'link') void openLinkForm('', 'accumulate').catch(() => {});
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
			if (opts.getOpenMenu()) return;
			deferDocumentRefocus({
				getEditor: opts.getEditor,
				getOpenMenu: opts.getOpenMenu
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
		announce,
		get contextMenu() {
			return contextMenu;
		},
		get shouldKeepOpenOnBlur() {
			return keepOpenForKeyboardFocus;
		},
		get suppressSelectionMenu() {
			return suppressSelectionMenu;
		},
		set suppressSelectionMenu(v: boolean) {
			suppressSelectionMenu = v;
		},
		get contextLinkOpen() {
			return contextLinkOpen;
		},
		set contextLinkOpen(v: boolean) {
			contextLinkOpen = v;
		},
		get contextLinkUrl() {
			return contextLinkUrl;
		},
		set contextLinkUrl(v: string) {
			contextLinkUrl = v;
		},
		get contextLinkInput() {
			return contextLinkInput;
		},
		set contextLinkInput(v: HTMLInputElement | null) {
			contextLinkInput = v;
		},
		get contextLinkText() {
			return contextLinkText;
		},
		set contextLinkText(v: string) {
			contextLinkText = v;
		},
		get contextLinkTextInput() {
			return contextLinkTextInput;
		},
		set contextLinkTextInput(v: HTMLInputElement | null) {
			contextLinkTextInput = v;
		},
		get contextImageAltOpen() {
			return contextImageAltOpen;
		},
		set contextImageAltOpen(v: boolean) {
			contextImageAltOpen = v;
		},
		get contextImageAlt() {
			return contextImageAlt;
		},
		set contextImageAlt(v: string) {
			contextImageAlt = v;
		},
		get contextImageAltInput() {
			return contextImageAltInput;
		},
		set contextImageAltInput(v: HTMLInputElement | null) {
			contextImageAltInput = v;
		},
		get linkHref() {
			return linkHref;
		},
		set linkHref(v: string) {
			linkHref = v;
		},
		get contextLinkHasLink() {
			return contextLinkHasLink;
		},
		set contextLinkHasLink(v: boolean) {
			contextLinkHasLink = v;
		},
		get contextMenuEl() {
			return contextMenuEl;
		},
		set contextMenuEl(v: HTMLDivElement | null) {
			contextMenuEl = v;
		},
		/**
		 * Focus latch, written by the component's `focusin`/`focusout` pair and
		 * read only by the close funnel. Not a bindable `$state` field: nothing
		 * in a template renders from it, so it must stay off the proxy — only
		 * the imperative read inside `setMenu` needs to see it.
		 */
		set bubbleFocused(v: boolean) {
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
			selectionPointerActive = false;
			contextLinkOpen = false;
			contextImageAltOpen = false;
			contextLinkHasLink = false;
			bubbleFocused = false;
			linkDraftTarget = null;
			refreshCoalescer.destroy();
			liveTimer.destroy();
			liveMessage = '';
			// `destroy`, not `clearTimers`: this is the tracker's teardown (the
			// tracker is an `internals` seam, so the public entry point should
			// be the exercised one).
			hover.destroy();
			// LAST, through the funnel: `setMenu(null)` is what clears
			// `contextMenu`, `activeContextEl` (a retained DOM node), the
			// context-form FLAGS and `keepOpenForKeyboardFocus`. `destroy()` used
			// to hand-write the flags and stop there, so a rewiring host —
			// `createContextMenuState` is an `internals` seam, and
			// `repositionContextMenu`/`onDocPointerUp`/`refreshContextMenu` all
			// stay reachable on the returned object — could still drive a live
			// `$state` write and hold a detached anchor after teardown. Routing
			// through `setMenu` means the subordinate resets cannot be bypassed
			// here either.
			//
			// It does NOT clear the component's own DOM — the funnel has no business
			// knowing about it. Those fields are written only by the template's
			// `bind:this`, and Svelte's unmount nulls them, so nothing is retained in
			// the shipped path. They are nulled here explicitly anyway, so a
			// rewiring host that drives this store without a component (and so never
			// runs the `bind:this` teardown) cannot strand a detached node on a store
			// whose handlers stay reachable. A previous version of this comment
			// claimed the funnel cleared them, and `context-menu.test.ts` "pinned"
			// that by asserting the fields were null — in a test that never bound
			// one, so every assertion was vacuous.
			//
			// All FOUR, not three: `contextLinkTextInput` is bound too, in two
			// places (`ContextBubble.svelte` and `Editor.svelte`, for the two
			// surfaces that host the link form), and a fifth field added later would
			// fail the same way — silently, since the test binds the same four. It
			// was missed because the list was written from the components rather than
			// from the `bind:` sites.
			contextMenuEl = null;
			contextLinkInput = null;
			contextLinkTextInput = null;
			contextImageAltInput = null;
			setMenu(null);
			// The teardown latch goes LAST, after the funnel's own final write:
			// it is what makes the funnel refuse, so setting it any earlier
			// strands `contextMenu` and the anchor node this call exists to
			// release. Every step above is synchronous and nothing observes
			// `destroyed` in between, so the window is a statement, not a race.
			destroyed = true;
		},
		repositionContextMenu,
		onWindowPointerMove,
		onDocPointerDown,
		onDocPointerUp,
		runMenuAction,
		openLinkForm,
		panelHooks
	};
}

/** The store — `ContextMenuState` like every other `create*(…)` return in the
 * `state/` family, and `ContextMenuTarget` above is the bubble descriptor it
 * holds. The data shape used to own the `State` name, which forced this one to
 * be called `ContextMenuStore`; that collision then leaked into `internals.ts`,
 * which could re-export the return type but not the descriptor `createHoverTracker`
 * requires — so a rewiring host had to deep-import this module, the exact thing
 * the seam exists to prevent. Both names ship from `internals.ts` now. */
export type ContextMenuState = ReturnType<typeof createContextMenuState>;
