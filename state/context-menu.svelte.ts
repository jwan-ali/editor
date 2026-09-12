// Context menu state — floating bubbles for link/image hover, table caret,
// and text selection. Single slot `contextMenu`; hover timers + grace.

import type { Editor } from '@tiptap/core';
import type { ContextMenuAction, EditorMenusConfig, MenuTargetType } from '../editor-menus';
import { editorMenus } from '../editor-menus';

const MENU_ABOVE_FLIP_PX = 140;

export type ContextMenuState = {
	type: MenuTargetType;
	x: number;
	y: number;
	below: boolean;
	el: HTMLElement;
	href?: string;
	src?: string;
};

// (The caret-triggered table bubble was replaced by the Notion-style
// row/column handles — see TableHandles.svelte + table-handles.ts.)

export function createContextMenuState(opts: {
	getEditor: () => Editor | null;
	getContainerEl: () => HTMLElement | null | undefined;
	getReadonly: () => boolean;
	getOpenMenu: () => string | null;
	getMenus?: () => EditorMenusConfig;
}) {
	let contextMenu = $state<ContextMenuState | null>(null);
	let suppressSelectionMenu = $state(false);
	let contextLinkOpen = $state(false);
	let contextLinkUrl = $state('');
	let contextLinkInput = $state<HTMLInputElement | null>(null);
	let contextMenuEl = $state<HTMLDivElement | null>(null);
	let activeContextEl: HTMLElement | null = null;
	let hoverTimer: ReturnType<typeof setTimeout> | undefined;
	let hoverTargetEl: HTMLElement | null = null;
	let closeGraceTimer: ReturnType<typeof setTimeout> | undefined;

	function openContextMenu(type: MenuTargetType, el: HTMLElement) {
		const rect = el.getBoundingClientRect();
		const x = rect.left + rect.width / 2;
		activeContextEl = el;
		contextMenu = {
			type,
			x,
			y: rect.top < MENU_ABOVE_FLIP_PX ? rect.bottom : rect.top,
			below: rect.top < MENU_ABOVE_FLIP_PX,
			el,
			href: type === 'link' ? (el.getAttribute('href') ?? undefined) : undefined,
			src: type === 'image' ? (el.getAttribute('src') ?? undefined) : undefined
		};
	}

	function refreshContextMenu() {
		const menus = opts.getMenus?.() ?? editorMenus;
		const editor = opts.getEditor();
		if (!editor || !menus.enabled) return;
		// The link form and the find bar suppress selection menus.
		if (contextLinkOpen || opts.getOpenMenu() === 'find') return;
		if (suppressSelectionMenu) return;
		if (menus.text.event === 'selection') {
			const { selection } = editor.state;
			if (!selection.empty) {
				const from = editor.view.coordsAtPos(selection.from);
				const to = editor.view.coordsAtPos(selection.to);
				const top = Math.min(from.top, to.top);
				activeContextEl = null;
				contextMenu = {
					type: 'text',
					x: (from.left + to.right) / 2,
					y: top < MENU_ABOVE_FLIP_PX ? Math.max(from.bottom, to.bottom) : top,
					below: top < MENU_ABOVE_FLIP_PX,
					el: opts.getContainerEl() as HTMLElement
				};
				return;
			}
		}
		if (contextMenu && (contextMenu.type === 'table' || contextMenu.type === 'text')) {
			contextMenu = null;
			activeContextEl = null;
		}
	}

	function repositionContextMenu() {
		if (!contextMenu) return;
		const containerEl = opts.getContainerEl();
		/**
		 * Floating surfaces may only follow their anchor while the anchor is
		 * visible inside the viewport AND the editor container. The viewport
		 * check alone is not enough: an ancestor scroller (the editor card's
		 * internal scroll area) clips the anchor without changing its rect,
		 * so a link scrolled out of the card can still sit in the viewport —
		 * there it must close, not float over the toolbar/chrome. Must be
		 * checked before any coords read, which is why every branch defers
		 * to it.
		 */
		function anchorIsVisible(): boolean {
			const containerRect = containerEl?.getBoundingClientRect();
			if (!containerRect) return false;
			const box =
				activeContextEl && activeContextEl !== containerEl
					? activeContextEl.getBoundingClientRect()
					: containerRect;
			return (
				// Intersects the viewport…
				box.bottom > 0 &&
				box.top < window.innerHeight &&
				box.right > 0 &&
				box.left < window.innerWidth &&
				// …and the editor container (clipping ancestors).
				box.bottom > containerRect.top &&
				box.top < containerRect.bottom &&
				box.right > containerRect.left &&
				box.left < containerRect.right
			);
		}
		if (!anchorIsVisible()) {
			contextMenu = null;
			activeContextEl = null;
			return;
		}
		if (contextMenu.type === 'text') {
			const editor = opts.getEditor();
			if (!editor) return;
			const { selection } = editor.state;
			if (selection.empty) {
				contextMenu = null;
				return;
			}
			const from = editor.view.coordsAtPos(selection.from);
			const to = editor.view.coordsAtPos(selection.to);
			const top = Math.min(from.top, to.top);
			contextMenu = {
				...contextMenu,
				x: (from.left + to.right) / 2,
				y: top < MENU_ABOVE_FLIP_PX ? Math.max(from.bottom, to.bottom) : top,
				below: top < MENU_ABOVE_FLIP_PX
			};
			return;
		}
		if (activeContextEl) {
			const rect = activeContextEl.getBoundingClientRect();
			contextMenu = {
				...contextMenu,
				x: rect.left + rect.width / 2,
				y: rect.top < MENU_ABOVE_FLIP_PX ? rect.bottom : rect.top,
				below: rect.top < MENU_ABOVE_FLIP_PX
			};
		}
	}

	function onWindowPointerMove(e: PointerEvent, openPanelEl: HTMLDivElement | null) {
		const t = e.target as HTMLElement;
		const containerEl = opts.getContainerEl();
		if (!contextLinkOpen && containerEl?.contains(t) && e.buttons === 0) {
			const link = t.closest('a');
			const img = t.closest('img');
			const el = (link ?? img) as HTMLElement | null;
			const type = link ? 'link' : img ? 'image' : null;
			const menus = opts.getMenus?.() ?? editorMenus;
			if (type && el && menus.enabled && menus[type as 'link' | 'image'].event === 'hover') {
				if (hoverTargetEl !== el) {
					clearTimeout(hoverTimer);
					hoverTargetEl = el;
					hoverTimer = setTimeout(() => {
						if (el.isConnected) openContextMenu(type as MenuTargetType, el);
					}, menus.showDelay);
				}
			} else {
				clearTimeout(hoverTimer);
				hoverTargetEl = null;
			}
		} else {
			clearTimeout(hoverTimer);
			hoverTargetEl = null;
		}
		if (contextMenu && (contextMenu.type === 'link' || contextMenu.type === 'image')) {
			if (contextLinkOpen) return;
			const under = document.elementFromPoint(e.clientX, e.clientY);
			if (
				under &&
				(contextMenuEl?.contains(under) ||
					contextMenu.el.contains(under) ||
					openPanelEl?.contains(under))
			) {
				clearTimeout(closeGraceTimer);
			} else {
				clearTimeout(closeGraceTimer);
				closeGraceTimer = setTimeout(() => {
					closeGraceTimer = undefined;
					contextMenu = null;
					activeContextEl = null;
					refreshContextMenu();
				}, 120);
			}
		}
	}

	function onDocPointerDown(
		e: PointerEvent,
		openPanelEl: HTMLDivElement | null,
		openTriggerEl: HTMLElement | null,
		closeMenu: () => void
	) {
		const t = e.target as HTMLElement;
		if (openPanelEl) {
			if (openPanelEl.contains(t)) return;
			if (!openTriggerEl?.contains(t)) closeMenu();
			else return;
		}
		if (contextMenuEl?.contains(t)) return;
		const containerEl = opts.getContainerEl();
		if (containerEl?.contains(t)) {
			if (contextMenu && (contextMenu.type === 'link' || contextMenu.type === 'image')) {
				contextMenu = null;
				activeContextEl = null;
			}
			return;
		}
		suppressSelectionMenu = true;
		contextMenu = null;
		activeContextEl = null;
	}

	function runMenuAction(action: ContextMenuAction) {
		const menu = contextMenu;
		const editor = opts.getEditor();
		if (!menu || !editor) return;
		if (action.hook === 'bubbleLink' || action.hook === 'editLink') {
			// Opening the link form is an edit operation — never in view mode.
			if (opts.getReadonly()) return;
			contextLinkOpen = true;
			if (action.hook === 'editLink') {
				const pos = editor.view.posAtDOM(menu.el, 0);
				if (typeof pos === 'number') editor.chain().focus().setTextSelection(pos).run();
				contextLinkUrl = menu.href ?? '';
			} else {
				contextLinkUrl = '';
			}
			return;
		}
		contextMenu = null;
		activeContextEl = null;
		// Spread the whole menu: it is already exactly the target shape
		// ({ type, el, href?, src? }), so every run gets its real anchor.
		action.run?.({ editor, ...menu });
	}

	function clearHoverTimers() {
		clearTimeout(hoverTimer);
		clearTimeout(closeGraceTimer);
	}

	return {
		get contextMenu() {
			return contextMenu;
		},
		set contextMenu(v: ContextMenuState | null) {
			contextMenu = v;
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
		get contextMenuEl() {
			return contextMenuEl;
		},
		set contextMenuEl(v: HTMLDivElement | null) {
			contextMenuEl = v;
		},
		get activeContextEl() {
			return activeContextEl;
		},
		set activeContextEl(v: HTMLElement | null) {
			activeContextEl = v;
		},
		openContextMenu,
		refreshContextMenu,
		repositionContextMenu,
		onWindowPointerMove,
		onDocPointerDown,
		runMenuAction,
		clearHoverTimers,
		get closeGraceTimer() {
			return closeGraceTimer;
		}
	};
}

export type ContextMenuStore = ReturnType<typeof createContextMenuState>;
