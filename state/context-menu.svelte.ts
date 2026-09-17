// Context menu state — floating bubbles for link/image hover, table caret,
// and text selection. Single slot `contextMenu`; hover timers + grace.

import { tick } from 'svelte';
import type { Editor } from '@tiptap/core';
import type { ContextMenuAction, EditorMenusConfig, MenuTargetType } from '../editor-menus';
import type { MenuId } from './panel.svelte';
import { editorMenus } from '../editor-menus';
import {
	anchorVisibleInContainer,
	CONTEXT_MENU_FLIP_PX,
	flipAboveBelow,
	HOVER_CLOSE_GRACE_MS
} from '../placement';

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
	/**
	 * Closes the selection bubble's palette panels (ctxColor/ctxHighlight).
	 * Fired whenever the menu closes: palettes are subordinate to the text
	 * bubble and die with it, wherever it dies — selection change, outside
	 * press, blur, Escape, scroll-away.
	 */
	closeOrphanPalettes?: () => void;
}) {
	let contextMenu = $state<ContextMenuState | null>(null);
	let suppressSelectionMenu = $state(false);
	let contextLinkOpen = $state(false);
	let contextLinkUrl = $state('');
	let contextLinkInput = $state<HTMLInputElement | null>(null);
	// Mirror of the selection's link href for the toolbar-opened form: the
	// template must not read the editor instance (deliberately a plain,
	// non-$state variable in Editor.svelte).
	let linkHref = $state('');
	let contextMenuEl = $state<HTMLDivElement | null>(null);
	let activeContextEl: HTMLElement | null = null;
	let hoverTimer: ReturnType<typeof setTimeout> | undefined;
	let hoverTargetEl: HTMLElement | null = null;
	let closeGraceTimer: ReturnType<typeof setTimeout> | undefined;

	//
	// Every write to `contextMenu` goes through this funnel. `null` closes
	// the menu and releases its anchor; the selection bubble's palettes
	// (ctxColor/ctxHighlight) are subordinate to the bubble and die with it —
	// wherever it dies (selection change, outside press, blur, Escape,
	// scroll-away) — so a stale open picker can never survive a menu re-open.
	//
	function setMenu(menu: ContextMenuState | null) {
		contextMenu = menu;
		if (!menu) {
			activeContextEl = null;
			opts.closeOrphanPalettes?.();
		}
		// The shared link form lives inside the text/link bubble; it dies
		// with the bubble, or when a table/image target replaces it. The
		// reset is load-bearing: a stale `contextLinkOpen` would gate
		// refreshContextMenu and silence selection menus forever.
		if (!menu || (menu.type !== 'text' && menu.type !== 'link')) {
			contextLinkOpen = false;
		}
	}

	/** Close the menu (releasing its anchor and subordinates). */
	function close() {
		setMenu(null);
	}

	function openContextMenu(type: MenuTargetType, el: HTMLElement) {
		const rect = el.getBoundingClientRect();
		const x = rect.left + rect.width / 2;
		activeContextEl = el;
		const { y, below } = flipAboveBelow(rect, CONTEXT_MENU_FLIP_PX);
		setMenu({
			type,
			x,
			y,
			below,
			el,
			href: type === 'link' ? (el.getAttribute('href') ?? undefined) : undefined,
			src: type === 'image' ? (el.getAttribute('src') ?? undefined) : undefined
		});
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
				const { y, below } = flipAboveBelow(
					{ top, bottom: Math.max(from.bottom, to.bottom) },
					CONTEXT_MENU_FLIP_PX
				);
				activeContextEl = null;
				setMenu({
					type: 'text',
					x: (from.left + to.right) / 2,
					y,
					below,
					el: opts.getContainerEl() as HTMLElement
				});
				return;
			}
		}
		if (contextMenu && (contextMenu.type === 'table' || contextMenu.type === 'text')) {
			setMenu(null);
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
		 * to it. (The check itself lives in placement.ts.)
		 */
		function anchorIsVisible(): boolean {
			const containerRect = containerEl?.getBoundingClientRect();
			if (!containerRect) return false;
			const box =
				activeContextEl && activeContextEl !== containerEl
					? activeContextEl.getBoundingClientRect()
					: containerRect;
			return anchorVisibleInContainer(box, containerRect);
		}
		if (!anchorIsVisible()) {
			setMenu(null);
			return;
		}
		if (contextMenu.type === 'text') {
			const editor = opts.getEditor();
			if (!editor) return;
			const { selection } = editor.state;
			if (selection.empty) {
				setMenu(null);
				return;
			}
			const from = editor.view.coordsAtPos(selection.from);
			const to = editor.view.coordsAtPos(selection.to);
			// Shared bubble rule (placement.ts): sit above, flip below near the top.
			const { y, below } = flipAboveBelow(
				{ top: Math.min(from.top, to.top), bottom: Math.max(from.bottom, to.bottom) },
				CONTEXT_MENU_FLIP_PX
			);
			setMenu({ ...contextMenu, x: (from.left + to.right) / 2, y, below });
			return;
		}
		if (activeContextEl) {
			const rect = activeContextEl.getBoundingClientRect();
			const { y, below } = flipAboveBelow(rect, CONTEXT_MENU_FLIP_PX);
			setMenu({
				...contextMenu,
				x: rect.left + rect.width / 2,
				y,
				below
			});
		}
	}

	// Hover tracking: arm the open timer for the link/image under the pointer.
	// Skipped while a drag is in progress (e.buttons), while the link form is
	// open, or when the pointer is outside the editor container.
	function trackHoverTarget(
		t: HTMLElement,
		containerEl: HTMLElement | null | undefined,
		e: PointerEvent
	) {
		if (contextLinkOpen || !containerEl?.contains(t) || e.buttons !== 0) {
			clearTimeout(hoverTimer);
			hoverTargetEl = null;
			return;
		}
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
	}

	// Grace close: an open link/image hover menu stays open only while the
	// pointer is over the menu, its anchor or an open panel — with a grace
	// period for the gap between them.
	function graceCloseHoverMenu(e: PointerEvent, openPanelEl: HTMLDivElement | null) {
		if (!contextMenu || (contextMenu.type !== 'link' && contextMenu.type !== 'image')) return;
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
				setMenu(null);
				refreshContextMenu();
			}, HOVER_CLOSE_GRACE_MS);
		}
	}

	function onWindowPointerMove(e: PointerEvent, openPanelEl: HTMLDivElement | null) {
		trackHoverTarget(e.target as HTMLElement, opts.getContainerEl(), e);
		graceCloseHoverMenu(e, openPanelEl);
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
				setMenu(null);
			}
			return;
		}
		suppressSelectionMenu = true;
		setMenu(null);
	}

	function runMenuAction(action: ContextMenuAction) {
		const menu = contextMenu;
		const editor = opts.getEditor();
		if (!menu || !editor) return;
		if (action.hook === 'bubbleLink' || action.hook === 'editLink') {
			// Opening the link form is an edit operation — never in view mode.
			if (opts.getReadonly()) return;
			// Flag first: the editLink caret transaction below must not
			// re-trigger menu detection while the form opens
			// (refreshContextMenu gates on the flag).
			void openLinkForm(action.hook === 'editLink' ? (menu.href ?? '') : '');
			if (action.hook === 'editLink') {
				const pos = editor.view.posAtDOM(menu.el, 0);
				if (typeof pos === 'number') editor.chain().focus().setTextSelection(pos).run();
			}
			return;
		}
		// Spread the whole menu: it is already exactly the target shape
		// ({ type, el, href?, src? }), so every run gets its real anchor.
		setMenu(null);
		action.run?.({ editor, ...menu });
	}

	/**
	 * Opens the shared link form: sets the flag, seeds the input, focuses it
	 * next tick (the form only renders after the state change flushes). The
	 * one entry point for all three paths — bubbleLink (text menu), editLink
	 * (hovered-link card), the toolbar-opened form (panel hook) — and the
	 * preview card's Edit. Never in view mode.
	 *
	 * Seed modes: `replace` starts the form fresh at `seedHref` (bubble
	 * actions act on the target under the bubble); `accumulate` keeps a draft
	 * already typed into the form, falling back to the selection's own href
	 * (the toolbar form and the preview card's Edit survive re-opens that
	 * way — the historical behavior of the $effect this replaces).
	 */
	async function openLinkForm(seedHref: string, mode: 'replace' | 'accumulate' = 'replace') {
		if (opts.getReadonly()) return;
		contextLinkOpen = true;
		const editorHref = opts.getEditor()?.getAttributes('link').href || '';
		// The "open current link" affordance always shows the selection's real
		// href, independent of the draft in the input.
		linkHref = editorHref;
		contextLinkUrl = mode === 'accumulate' ? contextLinkUrl || seedHref || editorHref : seedHref;
		await tick();
		contextLinkInput?.focus();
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
			if (id === 'link') void openLinkForm('', 'accumulate');
		},
		onClose: (id) => {
			if (id === 'link') opts.getEditor()?.chain().focus().run();
		}
	};

	function clearHoverTimers() {
		clearTimeout(hoverTimer);
		clearTimeout(closeGraceTimer);
	}

	// `contextMenu`/`activeContextEl` are read-only outside the module: every
	// write must go through the setMenu funnel (see its invariant comment) —
	// a raw write would skip the subordinate resets that keep the bubble's
	// palettes and link form from outliving it.
	return {
		get contextMenu() {
			return contextMenu;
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
		get linkHref() {
			return linkHref;
		},
		set linkHref(v: string) {
			linkHref = v;
		},
		get contextMenuEl() {
			return contextMenuEl;
		},
		set contextMenuEl(v: HTMLDivElement | null) {
			contextMenuEl = v;
		},
		openContextMenu,
		close,
		refreshContextMenu,
		repositionContextMenu,
		onWindowPointerMove,
		onDocPointerDown,
		runMenuAction,
		openLinkForm,
		panelHooks,
		clearHoverTimers
	};
}

export type ContextMenuStore = ReturnType<typeof createContextMenuState>;
