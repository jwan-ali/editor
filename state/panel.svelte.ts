// Floating panel state — the single-slot anchor system that drives all
// toolbar and context palettes. One `openMenu` slot: opening one closes any
// other. Panels render at the component root (fixed-position) so they escape
// the toolbar scroller and editor card clip; `positionPanel` anchors them to
// their trigger. See Editor.svelte for lifecycle wiring.

import type { Action } from 'svelte/action';
import { handleMenuKeys, isTypingTarget } from '../roving';
import {
	attachBelowOrFlipAbove,
	clampLeft,
	getViewport,
	PANEL_GAP_PX,
	PANEL_UNANCHORED_BREAKPOINT_PX,
	PANEL_UNANCHORED_MARGIN_NARROW_PX,
	PANEL_UNANCHORED_MARGIN_WIDE_PX,
	PANEL_UNANCHORED_TOP_OFFSET_PX,
	READONLY_FIND_GAP_PX
} from '../placement';

// ('link' anchors the toolbar-opened LinkForm at its trigger — same chrome
// as find/align; the bubble's Edit renders the same shared form anchored at
// the link itself, via ContextBubble.)
export type MenuId =
	| 'blockType'
	| 'align'
	| 'color'
	| 'highlight'
	| 'link'
	| 'find'
	| 'table'
	| 'ctxColor'
	| 'ctxHighlight';

/** Palette panels share text/highlight configs under two MenuId aliases each. */
export type PaletteId = Extract<MenuId, 'color' | 'highlight' | 'ctxColor' | 'ctxHighlight'>;

/** Narrow `openMenu` to the palette subset when used as a palette key. */
export function isPaletteMenu(id: MenuId | null): id is PaletteId {
	return id === 'color' || id === 'highlight' || id === 'ctxColor' || id === 'ctxHighlight';
}

/** Which side of the trigger a panel anchors to; the rest is clamped on-screen. */
/** Rove selector for panel keydown: command rows plus palette swatches
 * (PalettePanel/Swatches render `.ed-sw` + `.ed-clear` radios, not `.ed-item`). */
const PANEL_ROVE_SELECTOR = '.ed-item, .ed-sw, .ed-clear';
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
	const headerH = () =>
		(typeof opts.headerHeight === 'function' ? opts.headerHeight() : opts.headerHeight) ?? 0;
	let openMenu = $state<MenuId | null>(null);
	let openTriggerEl = $state<HTMLElement | null>(null);
	let openPanelEl = $state<HTMLDivElement | null>(null);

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
		const samePanel = openMenu === id;
		openMenu = id;
		openTriggerEl = triggerEl;
		if (!samePanel) openPanelEl = null;
		if (displaced) for (const h of [...closeHooks]) safeCallHook(h, displaced);
		for (const h of [...openHooks]) safeCallHook(h, id);
		if (samePanel && openPanelEl) positionPanel(openPanelEl);
	}

	function safeCallHook(h: (id: MenuId) => void, id: MenuId) {
		try {
			h(id);
		} catch (err) {
			console.error('Editor: panel hook failed.', err);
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
		for (const h of [...closeHooks]) safeCallHook(h, closing);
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
		if (hooks.onOpen) openHooks.push(hooks.onOpen);
		if (hooks.onClose) closeHooks.push(hooks.onClose);
		return () => {
			if (hooks.onOpen) {
				const i = openHooks.indexOf(hooks.onOpen);
				if (i !== -1) openHooks.splice(i, 1);
			}
			if (hooks.onClose) {
				const i = closeHooks.indexOf(hooks.onClose);
				if (i !== -1) closeHooks.splice(i, 1);
			}
		};
	}

	// use:trigger — remember a trigger button for keyboard-opened panels.
	// Only 'find' is ever read back (Ctrl+F's anchor, see mount-editor); other
	// menus are always opened by their own trigger's click, which supplies the
	// anchor directly. Storing anything else would be dead retention.
	let findTriggerEl: HTMLElement | null = null;

	const triggerAction: Action<HTMLElement, MenuId> = (el, id) => {
		if (id === 'find') findTriggerEl = el;
		return {
			update: (next: MenuId) => {
				if (next === 'find') findTriggerEl = el;
				else if (findTriggerEl === el) findTriggerEl = null;
			},
			destroy: () => {
				if (findTriggerEl === el) findTriggerEl = null;
			}
		};
	};

	function getFindTrigger(): HTMLElement | null {
		// A remounted toolbar leaves a detached anchor — positioning off a
		// dead rect. Drop it instead of returning a detached node.
		if (
			findTriggerEl &&
			typeof findTriggerEl.isConnected === 'boolean' &&
			!findTriggerEl.isConnected
		) {
			findTriggerEl = null;
			return null;
		}
		return findTriggerEl;
	}

	// use:panel — position a freshly-rendered panel under its trigger. The
	// menu id is not needed: the slot (openMenu) already carries it.
	// Repositions on content-size change (palette swap, font load) via
	// ResizeObserver so the anchor never drifts.
	function panelAction(el: HTMLDivElement) {
		openPanelEl = el;
		positionPanel(el);
		let ro: ResizeObserver | null = null;
		if (typeof ResizeObserver !== 'undefined') {
			ro = new ResizeObserver(() => {
				if (openPanelEl === el) positionPanel(el);
			});
			ro.observe(el);
		}
		return {
			destroy: () => {
				ro?.disconnect();
				ro = null;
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
		if (!anchor) {
			el.style.left = `${getViewport().width > PANEL_UNANCHORED_BREAKPOINT_PX ? PANEL_UNANCHORED_MARGIN_WIDE_PX : PANEL_UNANCHORED_MARGIN_NARROW_PX}px`;
			el.style.top = `${headerH() + PANEL_UNANCHORED_TOP_OFFSET_PX}px`;
			return;
		}
		const rect = anchor.getBoundingClientRect();
		const width = el.offsetWidth;
		if (opts.getReadonly() && id === 'find') {
			const gap = READONLY_FIND_GAP_PX;
			const top = Math.max(headerH() + gap, rect.top - el.offsetHeight - gap);
			const viewportWidth = getViewport().width;
			let left: number;
			if (viewportWidth - rect.right >= width + gap * 2) {
				left = Math.max(gap, rect.right + gap);
			} else {
				left = Math.max(gap, rect.left + rect.width / 2 - width / 2);
			}
			el.style.left = `${clampLeft(left, width, viewportWidth)}px`;
			el.style.top = `${top}px`;
			return;
		}
		const left = clampLeft(
			PANEL_ALIGN[id] === 'end' ? rect.right - width : rect.left,
			width,
			getViewport().width
		);
		el.style.left = `${left}px`;
		// Flip above when the panel would spill past the viewport bottom
		// (same shared math as the code-language menu); otherwise attach below.
		el.style.top = `${attachBelowOrFlipAbove(rect, el.offsetHeight, getViewport().height, PANEL_GAP_PX)}px`;
	}

	function repositionPanels() {
		if (openMenu && openPanelEl) positionPanel(openPanelEl);
	}

	function panelKeys(e: KeyboardEvent) {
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
			closeMenu();
			if (closing !== 'find' && closing !== 'link') trigger?.focus();
			return;
		}
		// Skip while typing in editable fields — shared predicate with the
		// mount keydown (see `isTypingTarget` in roving.ts), so new
		// contenteditable flavors cannot drift between the two sites.
		const t = e.target as HTMLElement | null;
		if (isTypingTarget(t)) return;
		handleMenuKeys(e, {
			container: openPanelEl,
			itemSelector: PANEL_ROVE_SELECTOR,
			close: closeMenu,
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
		toggleMenu,
		openMenuForced,
		closeMenu,
		closeIfMenu,
		setPanelHooks,
		triggerAction,
		panelAction,
		repositionPanels,
		panelKeys
	};
}

export type PanelState = ReturnType<typeof createPanelState>;
