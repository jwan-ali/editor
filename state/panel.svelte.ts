// Floating panel state — the single-slot anchor system that drives all
// toolbar and context palettes. One `openMenu` slot: opening one closes any
// other. Panels render at the component root (fixed-position) so they escape
// the toolbar scroller and editor card clip; `positionPanel` anchors them to
// their trigger. See Editor.svelte for lifecycle wiring.

import type { Action } from 'svelte/action';
import { isDetached, observeSize } from '../menu-dom';
import { handleMenuKeys, isTypingTarget, ROVE_BUTTON_SELECTOR } from '../roving';
import {
	attachBelowOrFlipAbove,
	clampLeft,
	getViewport,
	PANEL_GAP_PX,
	PANEL_UNANCHORED_BREAKPOINT_PX,
	PANEL_UNANCHORED_MARGIN_NARROW_PX,
	PANEL_UNANCHORED_MARGIN_WIDE_PX,
	PANEL_UNANCHORED_TOP_OFFSET_PX,
	READONLY_FIND_GAP_PX,
	rectMidX
} from '../placement';

/**
 * The palette subset of the panel vocabulary, as the single SOURCE rather than
 * a second list to keep in step: `MenuId` and `PaletteId` are both derived from
 * it, so adding a palette is a one-line change that every record keyed by
 * `MenuId` or `PaletteId` then fails to compile until it is handled.
 *
 * This has to be the source rather than `Extract<MenuId, 'color' | …>` plus a
 * hand-written `isPaletteMenu` body: `Extract` silently excludes a newly added
 * palette and the predicate body still type-checks while returning `false` for
 * it, so a fifth palette would compile and then never render, with no test
 * failure. That is exactly the drift the `isCtxPaletteMenu` docstring below
 * warns about, in the one predicate that had not been fixed.
 */
// Re-exported, not declared: `editor-menus.ts` types and validates a
// `ContextMenuAction.palette` against the same four names, and importing a
// `.svelte.ts` from there would put runes in a module that has none. The tuple
// lives in `constants.ts`; this is the same binding, so the two files cannot
// disagree and `internals.ts` needs no change.
import { PALETTE_IDS, type PaletteId } from '../constants';
import { callHostCallback, createLatch } from './defer';
export { PALETTE_IDS, type PaletteId };

// ('link' anchors the toolbar-opened LinkForm at its trigger — same chrome
// as find/align; the bubble's Edit renders the same shared form anchored at
// the link itself, via ContextBubble.) The palette members are spread from
// `PALETTE_IDS` rather than listed, so the two cannot disagree.
export type MenuId = 'blockType' | 'align' | 'link' | 'find' | 'table' | PaletteId;

/** Narrow `openMenu` to the palette subset when used as a palette key. */
export function isPaletteMenu(id: MenuId | null): id is PaletteId {
	return id != null && (PALETTE_IDS as readonly string[]).includes(id);
}

/**
 * The ARIA role a command-list panel renders for a given item count, and the
 * SINGLE source for both the panel's own `role` and the trigger's
 * `aria-haspopup`.
 *
 * These are one fact — "what kind of popup is this" — and they were computed
 * from two different inputs in two different files: `Toolbar`'s trigger decided
 * from a NAME list (`name !== 'blockType' && name !== 'align'`) while
 * `MenuPanel` decided from its DATA (`items.length === 0 ? 'dialog' : 'menu'`).
 * They agreed only because both catalogs are constants, so a zero-item
 * block-type menu could not be configured; when it could, the trigger would
 * promise `aria-haspopup="menu"` over a panel that is a `dialog` — the same
 * silently-labelled-popup shape the empty state was fixed for.
 *
 * The data is the honest input (it is what the panel actually renders) and it
 * is the one that stays right: a name list cannot know an item count, and it
 * rots the moment a host filters a catalog. It lives here rather than in
 * `MenuPanel.svelte` because `Toolbar` needs it too, and a runtime import of a
 * `.svelte` file's exports is not a supported Svelte 5 shape.
 */
export function menuPanelRole(itemCount: number): 'dialog' | 'menu' {
	return itemCount === 0 ? 'dialog' : 'menu';
}

/**
 * The `aria-haspopup` a trigger must promise for a panel of this size — the SAME
 * answer as {@link menuPanelRole}, under the name the trigger site reads it by.
 *
 * The pair existed because "a trigger promising a popup kind is a distinct
 * statement from a container declaring a role", which is true of the ATTRIBUTE
 * but not of the value: the function returned `menuPanelRole` verbatim, so the
 * module carried two spellings of one answer — and the module's own rule is "one
 * answer per question … a second spelling of an answer is a defect, not a
 * variation". It is on the `internals` seam, so a host could call either and get
 * the same value from two names.
 *
 * `ARIA_HASPOPUP` is the ARIA ATTRIBUTE TOKEN itself, so the site that writes
 * `aria-haspopup={…}` reads it by that name and the relationship is stated once,
 * here, rather than restated per call site.
 *
 * There was a THIRD spelling here — `export const ROLE = menuPanelRole` — with
 * zero callers in the module, zero in the tests, and no place on the `internals`
 * export list. Under this file's own rule it was not a variation either: it was
 * a name that existed only to be a second answer, so it is gone rather than
 * documented.
 */
export const ARIA_HASPOPUP = menuPanelRole;

/**
 * Whether `id` is a palette subordinate to the selection bubble. Prefix-
 * matched, NOT enumerated against the `PaletteId` union, so a future `ctx*`
 * palette orphans with the bubble without anyone updating this predicate.
 * Lives here because `panel.svelte.ts` owns the `MenuId` vocabulary — two
 * string-literal copies of this rule is how they drift.
 */
export function isCtxPaletteMenu(id: MenuId | null | undefined): boolean {
	return Boolean(id?.startsWith('ctx'));
}

/** Rove selector for panel keydown: every focusable control a panel can host.
 * This is the ONLY arrow/Home/End handler a panel's contents need — a nested
 * component adding its own would double-step, because the event still bubbles
 * to here after the inner handler has already moved focus once.
 *
 * Three groups, one per kind of panel the slot names:
 *
 * - `.ed-item` (MenuPanel's command rows) and `.ed-sw` / `.ed-clear`
 *   (PalettePanel / Swatches' radios, which are not `.ed-item`).
 * - `button` and `.ed-tbc[tabindex="0"]` — the two form panels, `link` and
 *   `find`, whose controls are `.ed-btn` / `.ed-in` / `.ed-ftgl` and the
 *   `TipWrap` proxy span a disabled control leaves behind. `.ed-tbc[tabindex="0"]`
 *   is the same token `ROVE_BUTTON_SELECTOR` and `BUBBLE_ROVE_SELECTOR` already
 *   carry for the toolbar and the bubbles; the list is a comma union, so an
 *   element matching two selectors is still collected once. It is COMPOSED from
 *   `ROVE_BUTTON_SELECTOR` below rather than re-spelled: hand-copying that
 *   constant's two tokens leaves the panel's arrow keys on the old token set,
 *   reporting "handled" while moving no focus — which is exactly the defect
 *   widening the list exists to repair.
 *
 * `button` is here rather than left to `handleMenuKeys`' empty-set guard
 * because that guard is deliberately narrow: a MOUNTED panel with no rows yet
 * still owns the key (swallowing Home there would break the browser's
 * document-end jump). `link` and `find` are empty PERMANENTLY without
 * `button`, so every arrow key in them is consumed having moved nothing. */
const PANEL_ROVE_SELECTOR = `.ed-item, .ed-sw, .ed-clear, ${ROVE_BUTTON_SELECTOR}`;

/** Which side of the trigger a panel anchors to; the rest is clamped on-screen. */
const PANEL_ALIGN: Record<MenuId, 'start' | 'end'> = {
	blockType: 'start',
	align: 'start',
	color: 'start',
	highlight: 'start',
	link: 'start',
	find: 'end',
	table: 'start',
	ctxColor: 'start',
	ctxHighlight: 'start'
};

export function createPanelState(opts: {
	getReadonly: () => boolean;
	/** App chrome height for the sticky offset + readonly find-bar clamp (default 0 — pass the stacked sticky sum, e.g. 112 for NavHeader 56 + form bar 56). Pass a getter to stay reactive to prop changes. */
	headerHeight?: number | (() => number);
}) {
	// The function-or-number shape is RESOLVED once, here, rather than branched
	// per read. `headerH` is called twice inside `positionPanel`, which runs on
	// every reposition frame, so resolving per read is a `typeof` check and a
	// call twice per frame to read one number. Resolving at construction keeps
	// the call sites
	// as one call each and still honours a GETTER — which is the whole reason the
	// option is a union, since `headerHeight` is a host prop and a number
	// captured here would freeze it.
	const headerHeight = typeof opts.headerHeight === 'function' ? opts.headerHeight : null;
	const headerH = () =>
		(headerHeight ? headerHeight() : (opts.headerHeight as number | undefined)) ?? 0;
	let openMenu = $state<MenuId | null>(null);
	let openTriggerEl = $state<HTMLElement | null>(null);
	let openPanelEl = $state<HTMLDivElement | null>(null);

	// Teardown latch, the shared `createLatch` — every store in this family has
	// one. Without it, `destroy()` cleared the registries but left `setSlot` /
	// `toggleMenu` / `openMenuForced` / `panelAction` live, so a rewiring host
	// calling the documented teardown verb and then driving a trigger could
	// repopulate the slot AND `openPanelEl` with both hook arrays empty — so
	// find's `afterClosed`, the bubble's link-form reset and the host's
	// `onFindOpen` mirror all stopped firing SILENTLY, and `panelAction` could
	// install a `ResizeObserver` nothing would ever release.
	// `createPanelState` is on the `internals` seam, so this is reachable from
	// outside the tree.
	const latch = createLatch();

	// Open/close choreography hooks. `openMenu`/`closeMenu` stay the single
	// slot authority; the hooks let domain states (find, the bubble's link form)
	// react without Editor.svelte $effects watching `openMenu`. Registrations
	// accumulate (find, the bubble and the editor each own their concern); dispatch
	// iterates in registration order. Called AFTER the slot is set/cleared.
	// onOpen fires only for open transitions (not re-opens of the same
	// panel); onClose gets the id of the menu that was closed.
	const openHooks: ((id: MenuId) => void)[] = [];
	const closeHooks: ((id: MenuId) => void)[] = [];

	/** The one slot write: set id+trigger, drop the stale panel el, run the
	 * displaced-close then open hooks in registration order. Both toggleMenu
	 * and openMenuForced land here. */
	function setSlot(id: MenuId, triggerEl: HTMLElement | null, displaced: MenuId | null) {
		if (!latch.guard()) return;
		const samePanel = openMenu === id;
		openMenu = id;
		openTriggerEl = triggerEl;
		if (!samePanel) openPanelEl = null;
		if (displaced) dispatchHooks(closeHooks, displaced);
		dispatchHooks(openHooks, id);
		if (samePanel && openPanelEl) positionPanel(openPanelEl);
	}

	/**
	 * Iterate a SNAPSHOT of the hook list, guarding each call.
	 *
	 * Both halves were re-typed at the three dispatch sites — `[...hooks]`, then
	 * the per-hook guard — so the contract `docs/editor.md` states ("registrations
	 * accumulate, dispatch over a snapshot in registration order, each hook
	 * guarded") had three homes and a fourth dispatch site would have had to
	 * remember both halves rather than one call.
	 *
	 * The snapshot is the load-bearing part and is not a micro-optimisation: a hook
	 * that registers or disposes another (which `shell.svelte.ts`'s own teardown
	 * does) would otherwise mutate the array mid-iteration and skip a hook. The
	 * guard is the other half: one hook throwing must not starve the rest, or a
	 * find hook that throws costs the bubble's own close choreography.
	 */
	function dispatchHooks(hooks: ((id: MenuId) => void)[], id: MenuId) {
		for (const h of [...hooks]) {
			callHostCallback('panel hook', () => h(id));
		}
	}

	function toggleMenu(id: MenuId, el: HTMLElement) {
		if (openMenu === id) {
			closeMenu();
			return;
		}
		setSlot(id, el, openMenu);
	}

	// Force-open for keyboard paths (Ctrl/Cmd+F → find) that must open — and
	// re-seed/re-focus — even when the panel is already open, unlike
	// toggleMenu's close-on-second-click. Always fires onOpen.
	function openMenuForced(id: MenuId, triggerEl: HTMLElement | null) {
		setSlot(id, triggerEl, openMenu === id ? null : openMenu);
	}

	function closeMenu() {
		if (!openMenu) return;
		const closing = openMenu;
		openMenu = null;
		openTriggerEl = null;
		openPanelEl = null;
		dispatchHooks(closeHooks, closing);
	}

	/** Close the slot only if `id` owns it; silent no-op otherwise. */
	function closeIfMenu(id: MenuId): boolean {
		if (openMenu !== id) return false;
		closeMenu();
		return true;
	}

	// Register choreography hooks. Multiple registrations accumulate — each
	// domain state owns its own reaction (find seeds/focuses, the bubble's link
	// form seeds/focuses, the editor mirrors host callbacks). Returns an
	// unsubscribe so a remounted host can cleanly detach without leaking.
	function setPanelHooks(hooks: { onOpen?: (id: MenuId) => void; onClose?: (id: MenuId) => void }) {
		// Refuse after teardown. This is the one registration a rewiring host can
		// make post-destroy (the shell wires five during construction, but a host
		// rewiring a surface can add one later), and without this it pushed into
		// registries `destroy()` had just emptied: the hook was silently dead and
		// its disposer spliced from an array nothing dispatches.
		if (!latch.guard()) return () => {};
		if (hooks.onOpen) openHooks.push(hooks.onOpen);
		if (hooks.onClose) closeHooks.push(hooks.onClose);
		// The returned disposer is for a caller that wants to detach EARLY. There
		// is deliberately no second list of disposers here to make "forgetting it"
		// harmless: `destroy()` empties both registries directly, so a registration
		// whose disposer was dropped IS released by teardown.
		const dispose = () => {
			if (hooks.onOpen) {
				const i = openHooks.indexOf(hooks.onOpen);
				if (i !== -1) openHooks.splice(i, 1);
			}
			if (hooks.onClose) {
				const i = closeHooks.indexOf(hooks.onClose);
				if (i !== -1) closeHooks.splice(i, 1);
			}
		};
		return dispose;
	}

	// use:trigger — remember trigger buttons for keyboard-opened panels.
	//
	// A PLAIN `Map`, deliberately not a `SvelteMap` (hence the disable): the
	// reactive-collection rule is right by default and wrong here. `getTrigger`
	// is read from exactly two places, both imperative keydown handlers in
	// `mount-editor.ts`; nothing reads this in a template, a `$derived` or an
	// effect. A `SvelteMap` would build a source per key and fire version
	// notifications into a void — and its `set` runs from a Svelte action body,
	// which is outside any tracking context, so those notifications are pure
	// overhead with nothing to invalidate. `get`/`set`/`delete`/`clear` are
	// otherwise API-identical. (Contrast `state/upload.svelte.ts`, whose lease
	// map IS read by a `$derived` and is correctly a `SvelteMap`.)
	// eslint-disable-next-line svelte/prefer-svelte-reactivity
	const triggerEls = new Map<MenuId, HTMLElement>();

	const triggerAction: Action<HTMLElement, MenuId> = (el, id) => {
		let currentId = id;
		triggerEls.set(currentId, el);
		return {
			update: (next: MenuId) => {
				if (triggerEls.get(currentId) === el) triggerEls.delete(currentId);
				currentId = next;
				triggerEls.set(currentId, el);
			},
			destroy: () => {
				if (triggerEls.get(currentId) === el) triggerEls.delete(currentId);
			}
		};
	};

	function getTrigger(id: MenuId): HTMLElement | null {
		const el = triggerEls.get(id) ?? null;
		if (el && isDetached(el)) {
			triggerEls.delete(id);
			return null;
		}
		return el;
	}

	function getFindTrigger(): HTMLElement | null {
		return getTrigger('find');
	}

	// use:panel — position a freshly-rendered panel under its trigger. The
	// menu id is not needed: the slot (openMenu) already carries it.
	// Repositions on content-size change (palette swap, font load) via
	// ResizeObserver so the anchor never drifts.
	function panelAction(el: HTMLDivElement) {
		// Latched like `setSlot`: an action applied after `destroy()` would
		// otherwise adopt the element AND install the `ResizeObserver` below,
		// which nothing can release because teardown has already run.
		if (!latch.guard()) return;
		openPanelEl = el;
		positionPanel(el);
		// `observeSize` rather than an inline observer: the identity check and the
		// disconnect are the two halves of one binding, and a Svelte action's
		// `destroy` is a separate statement from its setup, which is exactly the
		// shape where the two drift — an observer left watching a node the slot no
		// longer points at still repositions whatever it measures.
		const release = observeSize(el, (observed) => {
			if (openPanelEl === observed) positionPanel(observed);
		});
		return {
			destroy: () => {
				release();
				if (openPanelEl === el) openPanelEl = null;
			}
		};
	}

	function positionPanel(el: HTMLDivElement) {
		const anchor = openTriggerEl;
		const id = openMenu;
		// Unanchored open (openMenuForced('find', null)): pin to the
		// viewport default margin instead of rendering at the CSS top-left.
		if (!id) return;
		// ONE snapshot per pass. `getViewport()` re-reads window.visualViewport
		// and re-rounds every call, so three calls could disagree mid
		// keyboard-animation — a panel clamped against one width and placed
		// against another.
		const viewport = getViewport();
		if (!anchor) {
			el.style.left = `${viewport.width > PANEL_UNANCHORED_BREAKPOINT_PX ? PANEL_UNANCHORED_MARGIN_WIDE_PX : PANEL_UNANCHORED_MARGIN_NARROW_PX}px`;
			el.style.top = `${headerH() + PANEL_UNANCHORED_TOP_OFFSET_PX}px`;
			return;
		}
		// ONE layout read per pass, in ONE clean batch, and always BEFORE any
		// style write. Reading `offsetWidth`/`offsetHeight` after assigning
		// `style.left` is a write→read inversion: the browser must flush style
		// and layout synchronously to answer the read, so every scroll frame
		// and every ResizeObserver tick paid a forced layout of the panel —
		// immediately after the coalescer was added specifically to stop
		// redundant reposition work. `position: fixed` makes the box
		// position-independent, so a single clean read gives the same numbers.
		const rect = anchor.getBoundingClientRect();
		const width = el.offsetWidth;
		const height = el.offsetHeight;
		if (opts.getReadonly() && id === 'find') {
			const gap = READONLY_FIND_GAP_PX;
			const top = Math.max(headerH() + gap, rect.top - height - gap);
			let left: number;
			if (viewport.width - rect.right >= width + gap * 2) {
				left = Math.max(gap, rect.right + gap);
			} else {
				left = Math.max(gap, rectMidX(rect) - width / 2);
			}
			el.style.left = `${clampLeft(left, width, viewport.width)}px`;
			el.style.top = `${top}px`;
			return;
		}
		const left = clampLeft(
			PANEL_ALIGN[id] === 'end' ? rect.right - width : rect.left,
			width,
			viewport.width
		);
		el.style.left = `${left}px`;
		// Flip above when the panel would spill past the viewport bottom
		// (same shared math as the code-language menu); otherwise attach below.
		el.style.top = `${attachBelowOrFlipAbove(rect, height, viewport.height, PANEL_GAP_PX)}px`;
	}

	function repositionPanels() {
		if (openMenu && openPanelEl) positionPanel(openPanelEl);
	}

	function panelKeys(e: KeyboardEvent, arrows: 'vertical' | 'both' | 'horizontal' = 'vertical') {
		// Tab, above the typing guard for the same reason Escape is handled
		// separately below: the guard is about ARROWS, and it used to swallow Tab
		// too, so tabbing out of the panel-slot LINK form left focus somewhere
		// unknown with the panel still open. Dismissing is the contract
		// (`roving.ts#handleDismissKeys`), so this is that policy, not a second
		// spelling of it.
		//
		// NO trigger refocus, unlike the Escape arm: the browser is already moving
		// focus forward, and pulling it back to the toolbar button would undo the
		// Tab. NO preventDefault for the same reason. The scoped close is kept —
		// a keydown can arrive a frame after the slot changed hands.
		if (e.key === 'Tab') {
			const owner = openMenu;
			if (owner) closeIfMenu(owner);
			return;
		}
		// Escape always closes (even from inputs — the find bar's own inputs
		// stopPropagation their own Escape first, so this is the fallback for
		// every other panel input). All other keys skip while typing.
		if (e.key === 'Escape') {
			// Owned by floating surfaces first: preventDefault so the
			// wrapper/document handler in mount-editor skips its own
			// bubble.close + closeMenu instead of double-closing.
			e.preventDefault();
			// The find bar and the toolbar link form refocus the document
			// themselves in their close hooks (find.afterClosed, the bubble's
			// link onClose) — a trigger refocus after close would steal it
			// back. Every other panel follows the shared contract (close +
			// refocus trigger).
			const trigger = openTriggerEl;
			const closing = openMenu;
			// Scoped, not a bare `closeMenu()`: a keydown can arrive in the
			// frame after the slot changed hands (Svelte unmounts the displaced
			// panel asynchronously), and an unscoped close would shut whatever
			// panel owns the slot.
			if (closing) closeIfMenu(closing);
			if (closing !== 'find' && closing !== 'link') trigger?.focus();
			return;
		}
		// Skip while typing in editable fields — shared predicate with the
		// mount keydown (see `isTypingTarget` in roving.ts), so new
		// contenteditable flavors cannot drift between the two sites.
		const t = e.target;
		if (isTypingTarget(t)) return;
		// Same scoping for the roving path: capture the owner now and only
		// close if it still holds the slot when the key resolves.
		const owner = openMenu;
		handleMenuKeys(e, {
			container: openPanelEl,
			itemSelector: PANEL_ROVE_SELECTOR,
			// The surface's own axis, declared next to its `role` in the markup
			// (`PanelShell`'s `arrows` prop) and threaded here. `'vertical'` is
			// right for a list-shaped panel; it is WRONG for the swatch palettes,
			// which are a `flex-wrap` ROW carrying `role="radiogroup"` — so
			// ArrowLeft/ArrowRight were neither consumed nor acted on there while
			// ArrowUp/ArrowDown stepped along a horizontal strip, inverting the
			// spatial mapping ARIA expects. A radiogroup must be navigable on all
			// four arrows in its orientation.
			arrows,
			close: () => {
				if (owner) closeIfMenu(owner);
			},
			trigger: openTriggerEl
		});
	}

	// Read-only slot access: every write goes through toggleMenu /
	// openMenuForced / closeMenu / closeIfMenu so the open/close hooks and
	// slot invariants can't be bypassed (openPanelEl is set by use:panel).
	return {
		get openMenu() {
			return openMenu;
		},
		get openTriggerEl() {
			return openTriggerEl;
		},
		get openPanelEl() {
			return openPanelEl;
		},
		getFindTrigger,
		getTrigger,
		toggleMenu,
		openMenuForced,
		closeMenu,
		closeIfMenu,
		setPanelHooks,
		triggerAction,
		panelAction,
		repositionPanels,
		panelKeys,
		/** The other states in this family all take a `destroy()`; the panel
		 * holds the same kind of resources (the trigger map and both hook
		 * registries, which five call sites register into) and clears them the
		 * same way. Idempotent, and it CLOSES the slot through `closeMenu()` on
		 * its way out, so a host that tears down without a prior `closeMenu()`
		 * still gets its `onClose` choreography. */
		destroy() {
			// Through `closeMenu`, not by hand: the hand-written reset could not
			// dispatch `closeHooks`, because emptying the registry is what it
			// would have done first — so the shipped path was safe only because
			// `state/shell.svelte.ts` happened to call `closeMenu()` first, an
			// ordering enforced by prose across two files. Nothing throws and
			// nothing fails when it is skipped: find's decorations outlive the bar,
			// the bubble's link-form flag gates `refreshContextMenu` forever.
			//
			// The ORDER is the load-bearing half: clearing the registries first
			// would make the dispatch a no-op and reproduce the original bug
			// through the new spelling.
			closeMenu();
			openHooks.length = 0;
			closeHooks.length = 0;
			triggerEls.clear();
			// Last, so the `closeMenu()` above still dispatches.
			latch.close();
		}
	};
}

export type PanelState = ReturnType<typeof createPanelState>;
