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

function tableCellElement(editor: Editor): HTMLElement | null {
	const { selection } = editor.state;
	const from = selection.$from;
	for (let depth = from.depth; depth >= 0; depth--) {
		const node = from.node(depth);
		if (node.type.name === 'tableCell' || node.type.name === 'tableHeaderCell') {
			const dom = editor.view.nodeDOM(from.before(depth));
			return dom instanceof HTMLElement ? dom : null;
		}
	}
	return null;
}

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
		// Link/find panels suppress selection menus.
		if (opts.getOpenMenu() === 'link' || opts.getOpenMenu() === 'find') return;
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
		if (!opts.getReadonly() && menus.table.event === 'caret' && !contextLinkOpen) {
			const cell = tableCellElement(editor);
			if (cell) {
				openContextMenu('table', cell);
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
			const menus2 = opts.getMenus?.() ?? editorMenus;
			if (type && el && menus2.enabled && menus2[type as 'link' | 'image'].event === 'hover') {
				if (hoverTargetEl !== el) {
					clearTimeout(hoverTimer);
					hoverTargetEl = el;
					hoverTimer = setTimeout(() => {
						if (el.isConnected) openContextMenu(type as MenuTargetType, el);
					}, menus2.showDelay);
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
			}
			return;
		}
		contextMenu = null;
		activeContextEl = null;
		action.run?.({ editor, type: menu.type, el: menu.el, href: menu.href, src: menu.src } as never);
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
