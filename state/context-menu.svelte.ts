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

	/**
	 * Open the shared link form anchored to the current selection (the one
	 * surface for both entry points: toolbar Link button and bubble Edit).
	 * Extends the selection to the whole link first so the mark edit range
	 * and the anchor coords cover it. The hover-preview card sets up its own
	 * contextMenu (with activeContextEl); this path has no hovered element.
	 */
	function openLinkForm() {
		const editor = opts.getEditor();
		if (!editor || opts.getReadonly()) return;
		editor.chain().focus().extendMarkRange('link').run();
		const { selection } = editor.state;
		const from = editor.view.coordsAtPos(selection.from);
		const to = editor.view.coordsAtPos(selection.to);
		const top = Math.min(from.top, to.top);
		const href = (editor.getAttributes('link').href as string | undefined) ?? '';
		activeContextEl = null;
		contextMenu = {
			type: 'link',
			x: (from.left + to.right) / 2,
			y: top < MENU_ABOVE_FLIP_PX ? Math.max(from.bottom, to.bottom) : top,
			below: top < MENU_ABOVE_FLIP_PX,
			el: opts.getContainerEl() as HTMLElement,
			href: href || undefined
		};
		contextLinkUrl = href;
		contextLinkOpen = true;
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
			return;
		}
		// Link form opened from the toolbar: re-anchor to the selection
		// (empty means the caret sits in a link — coords still resolve).
		if (contextMenu.type === 'link') {
			const editor = opts.getEditor();
			if (!editor) return;
			const { selection } = editor.state;
			const from = editor.view.coordsAtPos(selection.from);
			const to = editor.view.coordsAtPos(selection.to);
			const top = Math.min(from.top, to.top);
			contextMenu = {
				...contextMenu,
				x: (from.left + to.right) / 2,
				y: top < MENU_ABOVE_FLIP_PX ? Math.max(from.bottom, to.bottom) : top,
				below: top < MENU_ABOVE_FLIP_PX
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
		action.run?.({ editor, type: menu.type, el: menu.el, href: menu.href, src: menu.src });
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
		openLinkForm,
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
