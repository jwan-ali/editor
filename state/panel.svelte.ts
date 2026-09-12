// Floating panel state — the single-slot anchor system that drives all
// toolbar and context palettes. One `openMenu` slot: opening one closes any
// other. Panels render at the component root (fixed-position) so they escape
// the toolbar scroller and editor card clip; `positionPanel` anchors them to
// their trigger. See Editor.svelte for lifecycle wiring.

import type { Action } from 'svelte/action';
import { handleEscape, roveFocus } from '../roving';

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
	getWrapEl: () => HTMLElement | null | undefined;
	getReadonly: () => boolean;
	/** App chrome height for readonly find-bar clamp (default 56 = h-14). Pass a getter to stay reactive to prop changes. */
	headerHeight?: number | (() => number);
}) {
	const headerH = () =>
		(typeof opts.headerHeight === 'function' ? opts.headerHeight() : opts.headerHeight) ?? 56;
	let openMenu = $state<MenuId | null>(null);
	let openTriggerEl = $state<HTMLElement | null>(null);
	let openPanelEl = $state<HTMLDivElement | null>(null);

	const menuTriggers: Partial<Record<MenuId, HTMLElement>> = {};

	function toggleMenu(id: MenuId, el: HTMLElement) {
		if (openMenu === id) {
			closeMenu();
			return;
		}
		openMenu = id;
		openTriggerEl = el;
		openPanelEl = null;
	}

	function closeMenu() {
		openMenu = null;
		openTriggerEl = null;
		openPanelEl = null;
	}

	// use:trigger — remember a trigger button for keyboard-opened panels.
	const triggerAction: Action<HTMLElement, MenuId> = (el, id) => {
		menuTriggers[id] = el;
	};

	// use:panel — position a freshly-rendered panel under its trigger.
	function panelAction(el: HTMLDivElement, _id: MenuId) {
		openPanelEl = el;
		positionPanel(el);
	}

	function positionPanel(el: HTMLDivElement) {
		const anchor = openTriggerEl;
		const id = openMenu;
		if (!anchor || !id) return;
		const rect = anchor.getBoundingClientRect();
		const width = el.offsetWidth;
		if (opts.getReadonly() && id === 'find') {
			const gap = 16;
			const top = Math.max(headerH() + gap, rect.top - el.offsetHeight - gap);
			if (window.innerWidth - rect.right >= width + gap * 2) {
				el.style.left = `${Math.max(gap, rect.right + gap)}px`;
				el.style.top = `${top}px`;
			} else {
				el.style.left = `${Math.max(gap, rect.left + rect.width / 2 - width / 2)}px`;
				el.style.top = `${top}px`;
			}
			return;
		}
		let left = PANEL_ALIGN[id] === 'end' ? rect.right - width : rect.left;
		left = Math.max(8, Math.min(left, window.innerWidth - width - 8));
		el.style.left = `${left}px`;
		el.style.top = `${rect.bottom + 12}px`;
	}

	function repositionPanels() {
		if (openMenu && openPanelEl) positionPanel(openPanelEl);
	}

	function panelKeys(e: KeyboardEvent) {
		if ((e.target as HTMLElement)?.tagName === 'INPUT') return;
		if (handleEscape(e, closeMenu, openTriggerEl)) return;
		if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
		e.preventDefault();
		roveFocus(openPanelEl, '.ed-item', document.activeElement, e.key === 'ArrowDown' ? 1 : -1);
	}

	return {
		get openMenu() {
			return openMenu;
		},
		set openMenu(v: MenuId | null) {
			openMenu = v;
		},
		get openTriggerEl() {
			return openTriggerEl;
		},
		set openTriggerEl(v: HTMLElement | null) {
			openTriggerEl = v;
		},
		get openPanelEl() {
			return openPanelEl;
		},
		set openPanelEl(v: HTMLDivElement | null) {
			openPanelEl = v;
		},
		menuTriggers,
		toggleMenu,
		closeMenu,
		triggerAction,
		panelAction,
		positionPanel,
		repositionPanels,
		panelKeys
	};
}

export type PanelState = ReturnType<typeof createPanelState>;
