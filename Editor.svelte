<script lang="ts">
	import { onMount, onDestroy, untrack } from 'svelte';
	import type { Editor, Extensions, JSONContent } from '@tiptap/core';
	import type { Component, Snippet } from 'svelte';
	import {
		AlignCenter,
		AlignJustify,
		AlignLeft,
		AlignRight,
		ArrowDown,
		ArrowUp,
		Ban,
		Bold,
		CaseSensitive,
		Check,
		ChevronDown,
		ChevronUp,
		CircleAlert,
		Code,
		Heading1,
		Heading2,
		Heading3,
		Heading4,
		Highlighter,
		Image as ImageIcon,
		ImageOff,
		Italic,
		Link,
		List,
		ListChecks,
		ListOrdered,
		Minus,
		Palette,
		Quote,
		Redo2,
		Regex,
		RemoveFormatting,
		Replace as ReplaceIcon,
		Search,
		SquareCode,
		Strikethrough,
		Table2,
		Type,
		Undo2,
		Unlink,
		WholeWord,
		X
	} from '@lucide/svelte';
	import { editorMenus, resolveMenuActions } from './editor-menus';
	import type { ContextMenuAction, MenuTargetType } from './editor-menus';

	export type EditorFns = {
		/** Serialized ProseMirror document (empty string when the doc is empty). */
		getJSON: () => string;
		/** Markdown serialization of the current document (source view / export). */
		getMarkdown: () => string;
		/** Replace the document from a serialized ProseMirror document. */
		setJSON: (json: string) => void;
	};

	let {
		initialValue = '',
		readonly = false,
		onReady,
		onUpdate,
		onFindOpen
	}: {
		initialValue?: string;
		readonly?: boolean;
		onReady?: (fns: EditorFns) => void;
		onUpdate?: (markdown: string) => void;
		onFindOpen?: (open: boolean) => void;
	} = $props();

	let wrapEl: HTMLDivElement;
	let containerEl: HTMLDivElement;
	let imageInput: HTMLInputElement;
	let linkInput = $state<HTMLInputElement | null>(null);
	let findInput = $state<HTMLInputElement | null>(null);
	let editor: Editor | null = null;
	let ready = $state(false);
	let destroyed = false;
	// Stored inside onMount so onDestroy can remove the right listener.
	let editorKeydownRef: ((e: KeyboardEvent) => void) | null = null;

	// Find & replace state. The search itself is the official Tiptap
	// FindAndReplace extension (matches live in its plugin state and are
	// recomputed on every document change); this is just the toolbar surface
	// (the bar itself lives in the shared `openMenu` slot as 'find').
	let findTerm = $state('');
	let findReplaceTerm = $state('');
	// Replace row starts folded; the chevron next to the navigation buttons
	// unfolds it, VS Code-style.
	let findReplaceOpen = $state(false);
	let findBarOpened = $state(false);
	let findIndex = $state(0);
	let findTotal = $state(0);
	// Search options mirrored from the FindAndReplace extension's storage
	// (case sensitivity / whole word / regex). Regex mode disables whole-word
	// matching inside the extension, so the toolbar disables that toggle too.
	let findCaseSensitive = $state(false);
	let findWholeWord = $state(false);
	let findRegex = $state(false);

	// Every menu attached to the toolbar — and the bubble's palette pickers —
	// is a fixed-position panel anchored to its trigger button (block type,
	// alignment, color, highlight, link, find & replace). The panels render at
	// the component root, outside the toolbar's horizontal scroller and the
	// editor card's `overflow-clip`, so no control ever reflows or replaces
	// the toolbar row. One open slot: opening one closes any other.
	type MenuId =
		| 'blockType'
		| 'align'
		| 'color'
		| 'highlight'
		| 'link'
		| 'find'
		| 'table'
		| 'ctxColor'
		| 'ctxHighlight';
	let openMenu = $state<MenuId | null>(null);
	// The trigger the open panel anchors to, and the panel element itself
	// (bound by use:panel once rendered). Both drive outside-press dismissal
	// and scroll/resize re-anchoring.
	let openTriggerEl: HTMLElement | null = null;
	let openPanelEl = $state<HTMLDivElement | null>(null);
	// Triggers register themselves so keyboard paths (Cmd+F → find bar) can
	// anchor a panel without a click event carrying the element.
	const menuTriggers: Partial<Record<MenuId, HTMLElement>> = {};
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
	function triggerAction(el: HTMLElement, id: MenuId) {
		menuTriggers[id] = el;
	}

	// use:panel — position a freshly-rendered panel under its trigger. Runs
	// after insertion, so offsetWidth is measurable; window scroll/resize
	// listeners registered in onMount call repositionPanels afterwards.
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
		// Readonly find bar: float above the content card — right of it
		// when the viewport has room, otherwise centred above it. The
		// anchor in readonly mode is `.tiptap-wrap` (the card surface),
		// and the bar sits `gap` px above the card's top edge so it
		// reads as hovering over it, not docked to it. Clamped so it
		// never slides under the sticky app header (h-14 ≈ 3.5rem).
		if (readonly && id === 'find') {
			const gap = 16;
			const headerH = 56; // h-14 sticky nav header
			const top = Math.max(headerH + gap, rect.top - el.offsetHeight - gap);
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

	// Keyboard inside an open panel: Escape closes and refocuses the
	// trigger; arrows rove focus across `.ed-item` rows. Inputs are skipped —
	// caret movement and their own Escape handlers must stay theirs.
	function panelKeys(e: KeyboardEvent) {
		if ((e.target as HTMLElement)?.tagName === 'INPUT') return;
		if (e.key === 'Escape') {
			const trg = openTriggerEl;
			closeMenu();
			trg?.focus();
			return;
		}
		if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
		e.preventDefault();
		const items = [...(openPanelEl?.querySelectorAll<HTMLButtonElement>('.ed-item') ?? [])];
		if (!items.length) return;
		const idx = items.indexOf(document.activeElement as HTMLButtonElement);
		const next =
			e.key === 'ArrowDown' ? (idx + 1) % items.length : (idx - 1 + items.length) % items.length;
		items[next]?.focus();
	}
	// Text colors and highlight tints chosen to read on both light and dark
	// backgrounds. JSON-stored marks with inline styles need no CSS.
	//
	// The two palettes are one hue ramp at two lightnesses (mid tones for
	// text, tints for highlight) and are aligned index for index, so both
	// popovers fill the same 7-column grid and a hue sits in the same cell
	// in each. Keep them the same length when editing either.
	const TEXT_COLORS = [
		'#ef4444',
		'#f97316',
		'#f59e0b',
		'#eab308',
		'#22c55e',
		'#10b981',
		'#14b8a6',
		'#3b82f6',
		'#6366f1',
		'#8b5cf6',
		'#a855f7',
		'#ec4899',
		'#f43f5e',
		'#6b7280'
	];
	const HIGHLIGHT_COLORS = [
		'#fecaca',
		// One notch darker than the rest of the ramp: this tint shipped
		// before, and dropping it would stop already-highlighted text from
		// lighting up its swatch.
		'#fdba74',
		'#fde68a',
		'#fef08a',
		'#bbf7d0',
		'#a7f3d0',
		'#99f6e4',
		'#bfdbfe',
		'#c7d2fe',
		'#ddd6fe',
		'#e9d5ff',
		'#fbcfe8',
		'#fecdd3',
		'#e5e7eb'
	];

	// Block type / alignment dropdown options. `key` doubles as the toolbar
	// state value (refreshToolbar sets it; the trigger label, icon and menu
	// checkmarks all read it back). Shortcuts are the Tiptap v3 defaults.
	const key = (keys: string[]) =>
		typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)
			? '⌘' + keys.map((k) => (k === 'Shift' ? '⇧' : k === 'Alt' ? '⌥' : k)).join('')
			: 'Ctrl+' + keys.join('+');

	const BLOCK_TYPES = [
		{
			key: 'paragraph',
			label: 'Paragraph',
			icon: Type,
			shortcut: key(['Alt', '0']),
			action: (e: Editor) => e.chain().focus().setParagraph().run()
		},
		{
			key: 'heading1',
			label: 'Heading 1',
			icon: Heading1,
			shortcut: key(['Alt', '1']),
			action: (e: Editor) => e.chain().focus().toggleHeading({ level: 1 }).run()
		},
		{
			key: 'heading2',
			label: 'Heading 2',
			icon: Heading2,
			shortcut: key(['Alt', '2']),
			action: (e: Editor) => e.chain().focus().toggleHeading({ level: 2 }).run()
		},
		{
			key: 'heading3',
			label: 'Heading 3',
			icon: Heading3,
			shortcut: key(['Alt', '3']),
			action: (e: Editor) => e.chain().focus().toggleHeading({ level: 3 }).run()
		},
		{
			key: 'heading4',
			label: 'Heading 4',
			icon: Heading4,
			shortcut: key(['Alt', '4']),
			action: (e: Editor) => e.chain().focus().toggleHeading({ level: 4 }).run()
		}
	] as const;

	const ALIGN_OPTIONS = [
		{
			key: 'left',
			label: 'Align left',
			icon: AlignLeft,
			action: (e: Editor) => e.chain().focus().setTextAlign('left').run()
		},
		{
			key: 'center',
			label: 'Align center',
			icon: AlignCenter,
			action: (e: Editor) => e.chain().focus().setTextAlign('center').run()
		},
		{
			key: 'right',
			label: 'Align right',
			icon: AlignRight,
			action: (e: Editor) => e.chain().focus().setTextAlign('right').run()
		},
		{
			key: 'justify',
			label: 'Align justify',
			icon: AlignJustify,
			action: (e: Editor) => e.chain().focus().setTextAlign('justify').run()
		}
	] as const;

	// Transient feedback for upload failures — shown under the toolbar because
	// the editor has no form surface to report through (the caller's banner
	// only knows about the form action it submits).
	let imageStatus = $state<string | null>(null);
	let imageStatusTimer: ReturnType<typeof setTimeout> | undefined;
	let imageUploading = $state(false);

	// Floating context menus (link/image hover, table caret, text selection).
	// All four targets share one state slot — opening one closes any other.
	// Positioned in viewport coordinates because the page scrolls while the
	// editor stays mounted. The action set comes from the global config
	// (src/lib/kb/editor-menus.ts), resolved per mode.
	let contextMenu = $state<{
		type: MenuTargetType;
		x: number;
		y: number;
		below: boolean;
		el: HTMLElement;
		href?: string;
		src?: string;
	} | null>(null);
	// Set when the editor loses focus (toolbar click, find/link bar, click
	// outside the page): selection-driven menus are dismissed and stay
	// dismissed until the next real selection change — otherwise the toolbar
	// action that stole the focus re-opens the bubble menu straight back
	// under the pointer (the old table-menu blur handler, generalized).
	let suppressSelectionMenu = $state(false);
	// The text menu's in-place link editor (its palettes live in the shared
	// `openMenu` slot as `ctxColor` / `ctxHighlight`). The link editor
	// replaces the whole button row while open.
	let contextLinkOpen = $state(false);
	let contextLinkUrl = $state('');
	let contextLinkInput = $state<HTMLInputElement | null>(null);
	// Leaving a menu that can host them (text for the palette popovers;
	// text + link for the in-place link editor) — closing it, or another
	// target replacing it — must not leave a stale popover or link form
	// open. Re-anchors of the same menu keep them open, so applying a
	// colour or link stays put.
	$effect(() => {
		const type = contextMenu?.type;
		if (!contextMenu || type !== 'text') {
			if (openMenu === 'ctxColor' || openMenu === 'ctxHighlight') closeMenu();
		}
		if (!contextMenu || (type !== 'text' && type !== 'link')) {
			contextLinkOpen = false;
		}
	});
	let contextMenuEl = $state<HTMLDivElement | null>(null);
	// The element the open menu anchors to (re-anchored on scroll); null for
	// the text menu, which re-reads the selection instead.
	let activeContextEl: HTMLElement | null = null;
	// Hover trigger tracking (link/image). The open timer fires after
	// `editorMenus.showDelay` ms of the pointer resting on one target; the
	// grace timer lets the pointer cross from the target onto the open menu
	// without closing it.
	let hoverTimer: ReturnType<typeof setTimeout> | undefined;
	let hoverTargetEl: HTMLElement | null = null;
	let closeGraceTimer: ReturnType<typeof setTimeout> | undefined;
	// Menus float above their anchor; when the anchor sits near the top of
	// the viewport they flip below it instead of clipping off-screen.
	const MENU_ABOVE_FLIP_PX = 140;

	// Toolbar state, refreshed on every transaction/selection change so the
	// active-button styling tracks the caret. Kept out of the editor's own
	// reactivity (Tiptap's editor instance is not a Svelte signal).
	let tb = $state({
		undo: false,
		redo: false,
		bold: false,
		italic: false,
		strike: false,
		code: false,
		link: false,
		quote: false,
		codeBlock: false,
		bulletList: false,
		orderedList: false,
		taskList: false,
		image: false,
		// null = no color/highlight on the selection; a hex = active tint.
		color: null as string | null,
		highlight: null as string | null,
		// The active dropdown option — block type and alignment menus read
		// these for their trigger labels/icons and item checkmarks.
		blockType: 'paragraph' as (typeof BLOCK_TYPES)[number]['key'],
		align: 'left' as (typeof ALIGN_OPTIONS)[number]['key']
	});

	// Current selections shown on the dropdown triggers.
	const currentBlock = $derived(BLOCK_TYPES.find((b) => b.key === tb.blockType) ?? BLOCK_TYPES[0]);
	const currentAlign = $derived(ALIGN_OPTIONS.find((a) => a.key === tb.align) ?? ALIGN_OPTIONS[0]);

	// Inline URL for the link panel (window.prompt is unavailable in Tauri's
	// WebKitGTK, so a link dialog cannot rely on it).
	let linkUrl = $state('');

	// Word-style table size picker: the toolbar's table trigger opens a
	// square grid of cells; hovering (or focus-moving) marks the rectangle
	// from the top-left corner to the cell under the pointer, and clicking
	// inserts a table of that size. The grid panel needs its own keyboard
	// handler because `panelKeys` roves `.ed-item` rows, which the grid has
	// none of.
	const TABLE_GRID_SIZE = 10;
	const TABLE_GRID_CELLS = Array.from({ length: TABLE_GRID_SIZE }, (_, i) => i);
	let tableGridEl = $state<HTMLDivElement | null>(null);
	// rows/cols of the currently highlighted rectangle; null = nothing
	// highlighted yet ("Choose a size").
	let tableHover = $state<{ rows: number; cols: number } | null>(null);

	function insertTableFromGrid() {
		if (!editor || !tableHover) return;
		const { rows, cols } = tableHover;
		closeMenu();
		editor.chain().focus().insertTable({ rows, cols, withHeaderRow: true }).run();
	}

	// Grid keys: arrows move the highlight (and the focus, so the rectangle
	// is visible without a mouse); Enter/Space insert; Escape closes the
	// panel and refocuses the trigger (same contract as `panelKeys`).
	function tableGridKeys(e: KeyboardEvent) {
		if (e.key === 'Escape') {
			const trg = openTriggerEl;
			closeMenu();
			trg?.focus();
			return;
		}
		if (e.key === 'Enter' || e.key === ' ') {
			e.preventDefault();
			insertTableFromGrid();
			return;
		}
		const step: Record<string, [number, number]> = {
			ArrowUp: [-1, 0],
			ArrowDown: [1, 0],
			ArrowLeft: [0, -1],
			ArrowRight: [0, 1]
		};
		const [dr, dc] = step[e.key] ?? [0, 0];
		if (!dr && !dc) return;
		e.preventDefault();
		const cell = (e.target as HTMLElement).closest('button') as HTMLElement | null;
		if (!cell) return;
		const r = Math.min(TABLE_GRID_SIZE, Math.max(1, Number(cell.dataset.row) + dr));
		const c = Math.min(TABLE_GRID_SIZE, Math.max(1, Number(cell.dataset.col) + dc));
		tableHover = { rows: r, cols: c };
		tableGridEl?.querySelector<HTMLButtonElement>(`[data-row="${r}"][data-col="${c}"]`)?.focus();
	}

	// ── Tooltips ──────────────────────────────────────────────────────────
	// One delegated singleton instead of per-control popovers: elements opt
	// in with `data-tip` (optional `data-kbd` shortcut badge) and a single
	// fixed overlay renders above/below them. Like the panels, the overlay
	// escapes the toolbar's horizontal scroller — pseudo-element tooltips
	// would clip there. Disabled buttons don't emit pointer events, so their
	// `data-tip` lives on an always-enabled wrapper span.
	let tip = $state<{
		label: string;
		kbd: string | null;
		x: number;
		y: number;
		below: boolean;
	} | null>(null);
	let tipTimer: ReturnType<typeof setTimeout> | undefined;
	let tipTarget: HTMLElement | null = null;
	const TOOLTIP_DELAY_MS = 450;
	const TOOLTIP_FLIP_PX = 70;

	function showTipFor(el: HTMLElement) {
		tipTarget = el;
		clearTimeout(tipTimer);
		tipTimer = setTimeout(() => {
			if (!tipTarget || !tipTarget.isConnected) return;
			const rect = tipTarget.getBoundingClientRect();
			const below = rect.top < TOOLTIP_FLIP_PX;
			tip = {
				label: tipTarget.dataset.tip ?? '',
				kbd: tipTarget.dataset.kbd ?? null,
				x: rect.left + rect.width / 2,
				y: below ? rect.bottom + 6 : rect.top - 6,
				below
			};
		}, TOOLTIP_DELAY_MS);
	}

	function hideTip() {
		clearTimeout(tipTimer);
		tipTimer = undefined;
		tipTarget = null;
		tip = null;
	}

	function onDocPointerOver(e: PointerEvent) {
		const el = (e.target as HTMLElement | null)?.closest?.('[data-tip]') as HTMLElement | null;
		if (el === tipTarget) return;
		hideTip();
		if (el) showTipFor(el);
	}

	function onDocFocusIn(e: FocusEvent) {
		const el = (e.target as HTMLElement | null)?.closest?.('[data-tip]') as HTMLElement | null;
		if (el && el !== tipTarget) showTipFor(el);
	}

	function onDocFocusOut(e: FocusEvent) {
		if (tipTarget?.contains(e.target as Node)) hideTip();
	}

	function refreshToolbar() {
		if (!editor) return;
		tb.undo = editor.can().chain().focus().undo().run();
		tb.redo = editor.can().chain().focus().redo().run();
		tb.bold = editor.isActive('bold');
		tb.italic = editor.isActive('italic');
		tb.strike = editor.isActive('strike');
		tb.code = editor.isActive('code');
		tb.link = editor.isActive('link');
		const ed = editor;
		const headingLevels = [
			['heading1', 1],
			['heading2', 2],
			['heading3', 3],
			['heading4', 4]
		] as const;
		tb.blockType =
			headingLevels.find(([, level]) => ed.isActive('heading', { level }))?.[0] ?? 'paragraph';
		tb.quote = ed.isActive('blockquote');
		tb.codeBlock = ed.isActive('codeBlock');
		tb.bulletList = ed.isActive('bulletList');
		tb.orderedList = ed.isActive('orderedList');
		tb.taskList = ed.isActive('taskList');
		tb.image = ed.isActive('image');
		const textStyle = ed.getAttributes('textStyle');
		tb.color = typeof textStyle.color === 'string' && textStyle.color ? textStyle.color : null;
		const hl = ed.getAttributes('highlight');
		tb.highlight = typeof hl.color === 'string' && hl.color ? hl.color : null;
		const aligns: (typeof ALIGN_OPTIONS)[number]['key'][] = ['justify', 'right', 'center', 'left'];
		tb.align = aligns.find((a) => ed.isActive({ textAlign: a })) ?? 'left';
	}

	// The table menu positions itself on the cell under the caret. The
	// selection's `$from` chain walks to the innermost table cell and its DOM
	// node — more reliable than `.selectedCell`, which only exists while cells
	// are actually selected, not when the caret simply sits inside a cell.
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

	// Open (or replace) the context menu anchored to a DOM element. The
	// element's `href`/`src` ride along so consuming actions (open/copy) work
	// without re-resolving the DOM.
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

	// Re-evaluate selection-driven menus (text bubble, table caret) on every
	// transaction/selection change. Hover menus are left alone here — they
	// live and die with the pointer. Skipped while the link bar is open: the
	// bar acts on the same selection, and applying a link would otherwise
	// pop the bubble menu right back under it.
	function refreshContextMenu() {
		if (!editor || !editorMenus.enabled || openMenu === 'link' || openMenu === 'find') return;
		if (suppressSelectionMenu) return;
		if (editorMenus.text.event === 'selection') {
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
					el: containerEl
				};
				return;
			}
		}
		// The editLink caret transaction runs while the in-place form is
		// already open (its contextLinkOpen guard); without this, placing
		// the caret on a link inside a table cell would flash the table
		// menu over the form.
		if (!readonly && editorMenus.table.event === 'caret' && !contextLinkOpen) {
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

	// Re-anchor the menu while the page scrolls (the target moves under it).
	// The text menu can't use a cached element — it re-reads the selection.
	function repositionContextMenu() {
		if (!contextMenu) return;
		if (contextMenu.type === 'text') {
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

	// ── Hover triggers (link / image) ─────────────────────────────────────
	// Window-level pointer tracking. Over the editor content it arms the open
	// timer for the element under the pointer; while a link/image menu is
	// open it keeps it open only while the pointer stays on the menu or its
	// anchor, with a short grace to cross the gap between the two.
	function onWindowPointerMove(e: PointerEvent) {
		const t = e.target as HTMLElement;
		// While the in-place link editor is open, hover detection is inert:
		// moving the pointer over other links must not replace the menu (and
		// yank the form away) mid-edit. It resumes once the form closes.
		if (!contextLinkOpen && containerEl.contains(t) && e.buttons === 0) {
			const link = t.closest('a');
			const img = t.closest('img');
			const el = link ?? img;
			const type = link ? 'link' : img ? 'image' : null;
			if (type && el && editorMenus.enabled && editorMenus[type].event === 'hover') {
				if (hoverTargetEl !== el) {
					clearTimeout(hoverTimer);
					hoverTargetEl = el;
					hoverTimer = setTimeout(() => {
						// The element may have been deleted (menu action, typed
						// over) while the timer was pending — opening on a
						// detached node would anchor the menu at (0,0).
						if (el.isConnected) openContextMenu(type, el);
					}, editorMenus.showDelay);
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
			// The in-place link editor must not close just because the
			// pointer drifts off the menu while typing a URL — same
			// exemption rationale as the palette popovers and blur.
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

	// Any press outside the menu and editor closes it. A press inside the
	// editor means "work on this" — it also dismisses hover menus (the
	// pointerdown is the click that puts the caret where the user wants);
	// selection-driven menus re-evaluate on the resulting selection change.
	function onDocPointerDown(e: PointerEvent) {
		const t = e.target as HTMLElement;
		hideTip();
		// A press closes any open dropdown panel — unless it lands inside the
		// panel (its own clicks act; picking a swatch must not count as
		// outside) or on its trigger (that click toggles the panel itself).
		if (openPanelEl) {
			if (openPanelEl.contains(t)) return;
			if (!openTriggerEl?.contains(t)) closeMenu();
			else return;
		}
		if (contextMenuEl?.contains(t)) return;
		if (containerEl.contains(t)) {
			// A click inside the editor dismisses hover menus in both modes.
			// In readonly the click's own handleClick re-opens one for a
			// link/image, so this only really hides it on empty content (the
			// old `!readonly` guard left a readonly hover menu stuck open
			// after any click inside the editor).
			if (contextMenu && (contextMenu.type === 'link' || contextMenu.type === 'image')) {
				contextMenu = null;
				activeContextEl = null;
			}
			return;
		}
		// Pressed outside the menu and editor: close it, and mark the
		// suppression so a toolbar action's refocusing transaction can't
		// re-pop the bubble (mirrors the blur handler, which only fires for
		// focus changes — a toolbar press closes the menu via this path even
		// when a palette popover has already claimed the focus).
		suppressSelectionMenu = true;
		contextMenu = null;
		activeContextEl = null;
	}

	// Runs a menu action. The link hooks (bubbleLink/editLink) keep the menu
	// open — the form replaces the button row. Other actions close the menu;
	// mutating ones re-open selection-driven menus through refreshContextMenu
	// (their transaction re-fires it), consuming ones (open/copy) stay closed.
	function runMenuAction(action: ContextMenuAction) {
		const menu = contextMenu;
		if (!menu || !editor) return;
		if (action.hook === 'bubbleLink' || action.hook === 'editLink') {
			// Transform the menu in place into the link editor — the menu
			// must stay open (the form replaces the button row). Set the
			// form state before the caret-placing transaction so
			// refreshContextMenu (its contextLinkOpen guard) skips it —
			// otherwise a link inside a table cell flashes the table menu
			// under the form.
			contextLinkOpen = true;
			if (action.hook === 'editLink') {
				// Place the caret on the hovered link so extendMarkRange (on
				// apply) covers it, not whatever the caret was on. Prefill
				// comes from the menu's own href — a caret here sits at the
				// mark boundary, where getAttributes('link') is empty.
				const pos = editor.view.posAtDOM(menu.el, 0);
				if (typeof pos === 'number') editor.chain().focus().setTextSelection(pos).run();
			}
			return;
		}
		contextMenu = null;
		activeContextEl = null;
		action.run?.({ editor, type: menu.type, el: menu.el, href: menu.href, src: menu.src });
	}

	function withEditor(fn: (editor: Editor) => void) {
		if (editor) fn(editor);
	}

	function applyLink() {
		if (!editor) return;
		const url = linkUrl.trim();
		if (url) {
			editor.chain().focus().extendMarkRange('link').setLink({ href: url }).run();
		} else {
			editor.chain().focus().extendMarkRange('link').unsetLink().run();
		}
		closeMenu();
	}

	// Same contract as the toolbar's applyLink, but for the bubble's inline
	// link editor: an empty URL removes the link (extendMarkRange covers the
	// selection's whole link, if any), otherwise it sets one.
	function applyContextLink() {
		if (!editor) return;
		const url = contextLinkUrl.trim();
		if (url) {
			editor.chain().focus().extendMarkRange('link').setLink({ href: url }).run();
		} else {
			editor.chain().focus().extendMarkRange('link').unsetLink().run();
		}
		contextLinkOpen = false;
	}

	// In readonly mode the find bar floats outside the editor card and the
	// parent page needs to blur everything else — fire the callback.
	$effect(() => {
		if (readonly) onFindOpen?.(openMenu === 'find');
	});

	// The link and find panels render at the component root, so their inputs
	// never share the page's focus chain — focus them explicitly when they open.
	$effect(() => {
		if (openMenu === 'link') {
			linkInput?.focus();
			// Prefill with the link on the current selection, if any — the bar
			// opens for both adding and editing, so this is what turns a click
			// on an existing link into an edit form.
			linkUrl = editor?.getAttributes('link').href ?? '';
		}
		if (contextLinkOpen) {
			// Same prefill + focus for the bubble's inline link editor. The
			// link menu carries the hovered link's href already; the text
			// menu reads the link on the live selection. (The caret placed by
			// editLink sits at the mark boundary, where getAttributes('link')
			// returns nothing — never prefill from it.)
			contextLinkInput?.focus();
			contextLinkUrl = contextMenu?.href ?? editor?.getAttributes('link').href ?? '';
		}
		if (openMenu === 'table') {
			// Fresh picker each open: a stale rectangle from the last
			// insertion would mislead about what a click will insert.
			tableHover = null;
		}
		if (openMenu === 'find' && findBarOpened) {
			findBarOpened = false;
			// Only initialize the find fields when the bar opens. Keeping this
			// work separate from the replace-row state is important: clicking
			// the replace chevron updates the component while the menu remains
			// open, and an effect that reacts to the whole find panel can then
			// accidentally reset/rebuild the panel before the row is painted.
			untrack(() => {
				const { from, to, empty } = editor?.state.selection ?? { from: 0, to: 0, empty: true };
				if (!empty) {
					const text = editor?.state.doc.textBetween(from, to, ' ').trim();
					if (text && text.length <= 100) findTerm = text;
				}
				applyFindTerm();
			});
			findInput?.focus();
		}
	});

	// ── Find & replace ─────────────────────────────────────────────────────
	function openFindBar() {
		if (!editor) return;
		openMenu = 'find';
		findBarOpened = true;
		// In readonly mode the toolbar (and its find trigger) doesn't
		// render, so anchor to the wrapper card instead.
		openTriggerEl = readonly ? wrapEl : (menuTriggers.find ?? null);
		openPanelEl = null;
	}

	function closeFindBar() {
		findBarOpened = false;
		closeMenu();
		if (!editor) return;
		editor.commands.clearSearch();
		editor.chain().focus().run();
	}

	function syncFindState() {
		if (!editor) return;
		const s = editor.storage.findAndReplace;
		findIndex = s.currentIndex ?? -1;
		findTotal = s.results.length;
		findCaseSensitive = s.caseSensitive;
		findWholeWord = s.wholeWord;
		findRegex = s.useRegex;
	}

	function applyFindTerm() {
		if (!editor) return;
		editor.commands.setSearchTerm(findTerm);
		syncFindState();
		scrollToCurrentMatch();
	}

	function setReplaceTerm(term: string) {
		if (!editor) return;
		editor.commands.setReplaceTerm(term);
	}

	// Toggle a search option. The FindAndReplace extension treats each flag's
	// meta as search-affecting (touchesSearch → refreshState), so setting one
	// re-runs the search — no need to re-apply the term.
	function toggleFindOption(option: 'case' | 'word' | 'regex') {
		if (!editor) return;
		if (option === 'case') {
			findCaseSensitive = !findCaseSensitive;
			editor.commands.setCaseSensitive(findCaseSensitive);
		} else if (option === 'word') {
			findWholeWord = !findWholeWord;
			editor.commands.setWholeWord(findWholeWord);
		} else {
			findRegex = !findRegex;
			editor.commands.setUseRegex(findRegex);
		}
		syncFindState();
		scrollToCurrentMatch();
	}

	function stepFind(dir: 1 | -1) {
		if (!editor) return;
		if (dir === 1) editor.commands.goToNextResult();
		else editor.commands.goToPreviousResult();
		syncFindState();
		scrollToCurrentMatch();
	}

	function replaceCurrent() {
		if (!editor) return;
		if (findTotal === 0) return;
		editor.commands.replace();
		syncFindState();
		scrollToCurrentMatch();
	}

	function replaceAll() {
		if (!editor) return;
		if (findTotal === 0) return;
		editor.commands.replaceAll();
		syncFindState();
	}

	// In edit mode the editor is its own scroll container (`.tiptap-edit
	// .tiptap-editor` has overflow-y: auto + max-height), so the match is
	// centered inside it. In readonly mode the page body scrolls, so we
	// use scrollIntoView with block:'nearest' — it only nudges the nearest
	// scrollable ancestor just enough to reveal the match.
	function scrollToCurrentMatch() {
		requestAnimationFrame(() => {
			const el = containerEl.querySelector('.find-and-replace-result-current');
			if (!el) return;
			if (readonly) {
				el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
				return;
			}
			const scrollerRect = containerEl.getBoundingClientRect();
			const elRect = el.getBoundingClientRect();
			containerEl.scrollTo({
				top:
					containerEl.scrollTop +
					elRect.top -
					scrollerRect.top -
					containerEl.clientHeight / 2 +
					elRect.height / 2,
				behavior: 'smooth'
			});
		});
	}

	// ── Color & highlight palettes ─────────────────────────────────────────
	function applyColor(hex: string | null) {
		closeMenu();
		if (!editor) return;
		const chain = editor.chain().focus();
		if (hex) chain.setColor(hex).run();
		else chain.unsetColor().run();
	}

	function applyHighlight(hex: string | null) {
		closeMenu();
		if (!editor) return;
		const chain = editor.chain().focus();
		// toggleHighlight removes the highlight when the same tint is already
		// active, so clicking the lit swatch again acts as "remove".
		if (hex) chain.toggleHighlight({ color: hex }).run();
		else chain.unsetHighlight().run();
	}

	function pickImage() {
		imageInput?.click();
	}

	// Images are uploaded to `/api/kb/images` (magic-byte sniffed, served from
	// `/uploads/…`) and inserted as URLs — the previous behaviour embedded the
	// file as a base64 data URL inside the stored ProseMirror document, so a
	// single screenshot ballooned the page row and every subsequent load.
	const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

	function showImageStatus(message: string) {
		imageStatus = message;
		clearTimeout(imageStatusTimer);
		imageStatusTimer = setTimeout(() => (imageStatus = null), 5000);
	}

	async function uploadAndInsert(file: File) {
		if (!editor || !file.type.startsWith('image/')) return;
		if (file.size > MAX_IMAGE_BYTES) {
			showImageStatus('Image too large. Maximum 5 MB.');
			return;
		}
		imageUploading = true;
		try {
			const fd = new FormData();
			fd.set('image', file);
			const res = await fetch('/api/kb/images', { method: 'POST', body: fd });
			if (!res.ok) {
				const body = (await res.json().catch(() => null)) as { message?: string } | null;
				showImageStatus(body?.message ?? 'Image upload failed.');
				return;
			}
			const { url } = (await res.json()) as { url: string };
			editor.chain().focus().setImage({ src: url, alt: file.name }).run();
		} catch {
			showImageStatus('Image upload failed.');
		} finally {
			imageUploading = false;
		}
	}

	async function onImagePicked() {
		const file = imageInput?.files?.[0];
		imageInput.value = '';
		if (file) await uploadAndInsert(file);
	}

	// The document is stored as a JSON string; parse it defensively so a
	// corrupt row degrades to an empty editor instead of crashing the page.
	function parseJsonContent(json: string): JSONContent {
		try {
			return JSON.parse(json);
		} catch {
			return {};
		}
	}

	// Shared scroll/resize work: floating menus and panels re-anchor (capture
	// phase catches the editor's own scrollers too), tooltips hide.
	function onWindowScrollOrResize() {
		repositionContextMenu();
		repositionPanels();
		hideTip();
	}

	onMount(async () => {
		// Context menus float in viewport coordinates, so they must track the
		// page scroll while open. Removed in onDestroy.
		window.addEventListener('scroll', onWindowScrollOrResize, true);
		window.addEventListener('resize', onWindowScrollOrResize);
		window.addEventListener('pointermove', onWindowPointerMove);
		document.addEventListener('pointerover', onDocPointerOver);
		document.addEventListener('focusin', onDocFocusIn);
		document.addEventListener('focusout', onDocFocusOut);
		document.addEventListener('pointerdown', onDocPointerDown);

		const [
			{ Editor },
			{ StarterKit },
			{ Markdown },
			{ Placeholder },
			{ Image },
			{ TableKit },
			{ TaskList },
			{ TaskItem },
			{ SlashCommand },
			{ CodeBlockHighlight },
			{ SafeLink },
			{ Color },
			{ TextStyle },
			{ Highlight },
			{ TextAlign },
			{ FindAndReplace }
		] = await Promise.all([
			import('@tiptap/core'),
			import('@tiptap/starter-kit'),
			import('@tiptap/markdown'),
			import('@tiptap/extension-placeholder'),
			import('@tiptap/extension-image'),
			import('@tiptap/extension-table'),
			import('@tiptap/extension-task-list'),
			import('@tiptap/extension-task-item'),
			import('./slash-command.svelte.ts'),
			import('./code-block-highlight.ts'),
			import('./safe-link'),
			import('@tiptap/extension-color'),
			import('@tiptap/extension-text-style'),
			import('@tiptap/extension-highlight'),
			import('@tiptap/extension-text-align'),
			import('@tiptap/extension-find-and-replace')
		]);

		// Guard against the race where the component is destroyed before the
		// async import resolves — without this the editor mounts into a
		// detached element and the caret never appears.
		if (destroyed || !containerEl) return;

		// The Link extension is the shared SafeLink (see ./safe-link.ts):
		// it guards typed/pasted URLs in the visual editor and, server-side,
		// the WordPress import's markdown→document parses.
		const extensions: Extensions = [
			// StarterKit's bundled Link and CodeBlock are disabled — a duplicate
			// name (SafeLink below, CodeBlockHighlight for the lowlight plugin)
			// is deduped inconsistently across the pre-bundled chunk graph and
			// crashes ProseMirror with "different instances of a keyed plugin".
			StarterKit.configure({ link: false, codeBlock: false }),
			SafeLink,
			// Raw HTML in stored content is never executed: the @tiptap/markdown
			// parser maps `html` tokens through the schema's own parseDOM rules,
			// so tags the schema does not know (script, div with onload, …) are
			// dropped or kept as literal text — see
			// docs/details/kb-wordpress-import.md.
			Markdown,
			Placeholder.configure({ placeholder: "Type '/' for commands…" }),
			Image,
			TableKit,
			TaskList,
			TaskItem.configure({ nested: true }),
			CodeBlockHighlight,
			// JSON-only formatting: color/highlight/alignment are stored in the
			// ProseMirror document and rendered inline; the markdown source view
			// and export simply drop them (markdown is one-way — see
			// docs/frontend-conventions.md). TextStyle must be registered
			// explicitly — Color's setColor command throws without it.
			// Registered in every mode so the readonly view renders the marks.
			TextStyle,
			Color,
			Highlight.configure({ multicolor: true }),
			TextAlign.configure({ types: ['heading', 'paragraph'] })
		];
		if (!readonly) {
			extensions.push(SlashCommand);
		}

		// FindAndReplace works in both edit and readonly modes so the
		// view page can search within article content via Cmd+F.
		extensions.push(FindAndReplace.configure({ searchDebounceMs: 0, injectCSS: false }));

		editor = new Editor({
			element: containerEl,
			extensions,
			// The document is stored as ProseMirror JSON (see
			// docs/frontend-conventions.md), so the initial value is parsed as
			// JSON — contentType 'json' needs an object, not a string. The
			// Markdown extension stays registered for `getMarkdown` only: the
			// form's markdown tab is a read-only source view and export, so
			// nothing ever parses markdown back into the document here
			// (WordPress imports do that server-side, in the converter).
			contentType: 'json',
			content: initialValue ? parseJsonContent(initialValue) : '',
			editable: !readonly,
			editorProps: {
				// Route pasted/dropped image files through the upload pipeline
				// instead of the default no-op (Tiptap's Image extension has no
				// clipboard handler of its own). Non-image drops fall through.
				handlePaste: (_view, event) => {
					if (readonly) return false;
					const file = [...(event.clipboardData?.files ?? [])].find((f) =>
						f.type.startsWith('image/')
					);
					if (file) {
						void uploadAndInsert(file);
						return true;
					}
					return false;
				},
				handleDrop: (_view, event, _slice, moved) => {
					if (readonly || moved) return false;
					const file = [...(event.dataTransfer?.files ?? [])].find((f) =>
						f.type.startsWith('image/')
					);
					if (file) {
						void uploadAndInsert(file);
						return true;
					}
					return false;
				},
				// Readonly view: the context menu is the only link/image
				// affordance (no toolbar), and touch devices have no hover —
				// so a click opens the menu instead of navigating away.
				handleClick: (_view, _pos, event) => {
					if (!readonly || !editorMenus.enabled) return false;
					const t = event.target as HTMLElement;
					const link = t.closest('a');
					const img = t.closest('img');
					const el = link ?? img;
					if (el) {
						event.preventDefault();
						openContextMenu(link ? 'link' : 'image', el);
						return true;
					}
					return false;
				}
			},
			// Fires on user edits only (never for the initial content), so it is
			// safe for the caller to track reactive state (word count,
			// unsaved-changes) without polling `getMarkdown`.
			onUpdate: ({ editor }) => onUpdate?.(editor.getMarkdown())
		});

		// Selection-driven menus run in both modes: edit gets the full text
		// menu, readonly just Copy (text.readonly) — in a non-editable view
		// ProseMirror still syncs DOM selections and fires selectionUpdate.
		editor.on('transaction', refreshContextMenu);
		// Real selection changes (clicking/typing in the editor) clear the
		// blur suppression; registered before refreshContextMenu so the
		// flag is clear by the time it re-evaluates the new selection.
		editor.on('selectionUpdate', () => (suppressSelectionMenu = false));
		editor.on('selectionUpdate', refreshContextMenu);
		if (!readonly) {
			editor.on('transaction', refreshToolbar);
			editor.on('selectionUpdate', refreshToolbar);
			editor.on('transaction', syncFindState);
			// Losing focus to the toolbar, the find/link bars or the page
			// dismisses selection-driven menus (the old table-menu blur
			// handler) and keeps them closed: the refocusing transaction from
			// a toolbar action would otherwise pop the bubble straight back.
			// Opening a palette panel must not count as dismissal (its
			// trigger's press is preventDefault'd by the bubble, but a focus
			// hand-off can still occur) — so the bubble stays open while
			// picking a swatch.
			editor.on('blur', () => {
				if (openMenu === 'ctxColor' || openMenu === 'ctxHighlight' || contextLinkOpen) return;
				contextMenu = null;
				activeContextEl = null;
				suppressSelectionMenu = true;
			});
			refreshToolbar();
		}

		// Cmd/Ctrl+F opens the find bar while the caret is in the editor; it
		// must swallow the browser's own find, or the two fight for focus.
		// Escape closes a floating context menu — and any dropdown panel
		// still open (panel-internal Escape is handled by panelKeys/inputs,
		// which never bubble here).
		//
		// In readonly mode the container isn't focusable, so the listener
		// goes on document instead — the view page has no other inputs to
		// compete for Ctrl+F.
		if (readonly) {
			document.addEventListener('keydown', editorKeydown);
		} else {
			containerEl.addEventListener('keydown', editorKeydown);
		}
		function editorKeydown(e: KeyboardEvent) {
			if (e.key === 'Escape') {
				contextMenu = null;
				activeContextEl = null;
				clearTimeout(closeGraceTimer);
				closeMenu();
			}
			if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f') {
				e.preventDefault();
				openFindBar();
			}
		}
		// Expose for cleanup.
		editorKeydownRef = editorKeydown;

		ready = true;
		// Local const so the closures below see a non-null editor.
		const ed = editor;
		onReady?.({
			getJSON: () => (ed.isEmpty ? '' : JSON.stringify(ed.getJSON())),
			getMarkdown: () => ed.getMarkdown(),
			setJSON: (json) => {
				// Same contract as the initial value: parse defensively so a
				// corrupt draft degrades to an empty document instead of
				// crashing ProseMirror.
				ed.commands.setContent(parseJsonContent(json), { emitUpdate: false });
			}
		});
	});

	onDestroy(() => {
		destroyed = true;
		clearTimeout(imageStatusTimer);
		clearTimeout(hoverTimer);
		clearTimeout(closeGraceTimer);
		// Counterparts to the onMount registrations — previously added and
		// removed inside onMount, which unregistered them immediately, so
		// hover menus, scroll repositioning and outside-click dismissal
		// never ran. Guarded: onDestroy also runs during SSR, where the
		// listeners were never added (onMount does not run there).
		if (typeof window !== 'undefined') {
			window.removeEventListener('scroll', onWindowScrollOrResize, true);
			window.removeEventListener('resize', onWindowScrollOrResize);
			window.removeEventListener('pointermove', onWindowPointerMove);
			document.removeEventListener('pointerover', onDocPointerOver);
			document.removeEventListener('focusin', onDocFocusIn);
			document.removeEventListener('focusout', onDocFocusOut);
			document.removeEventListener('pointerdown', onDocPointerDown);
			if (editorKeydownRef) document.removeEventListener('keydown', editorKeydownRef);
		}
		clearTimeout(tipTimer);
		editor?.destroy();
	});
</script>

{#snippet toolButton(
	Icon: Component,
	label: string,
	active: boolean,
	disabled: boolean,
	action: () => void,
	shortcut?: string
)}
	<!-- Wrapper carries `data-tip` because disabled buttons swallow pointer
	     events — the tooltip must still explain why the control is off. -->
	<span class="ed-tbc" data-tip={label} data-kbd={shortcut || null}>
		<button
			type="button"
			class="ed-tbb"
			class:is-on={active}
			{disabled}
			aria-label={label}
			aria-pressed={active}
			onclick={action}
		>
			<Icon class="ed-ic"></Icon>
		</button>
	</span>
{/snippet}

{#snippet findToggle(
	Icon: Component,
	label: string,
	active: boolean,
	disabled: boolean,
	action: () => void
)}
	<button
		type="button"
		class="ed-ftgl"
		class:is-on={active}
		{disabled}
		aria-label={label}
		aria-pressed={active}
		data-tip={label}
		onclick={action}
	>
		<Icon class="ed-ic-s"></Icon>
	</button>
{/snippet}

{#snippet toolDropdown(
	name: MenuId,
	label: string,
	active: boolean,
	children: Snippet,
	extraClass = '',
	shortcut = ''
)}
	<button
		type="button"
		use:triggerAction={name}
		class="ed-trig {extraClass}"
		class:is-on={active || openMenu === name}
		aria-expanded={openMenu === name}
		aria-haspopup="menu"
		data-tip={label}
		data-kbd={shortcut || null}
		onclick={(e) => toggleMenu(name, e.currentTarget)}
	>
		{@render children()}
	</button>
{/snippet}

{#snippet swatches(
	colors: readonly string[],
	current: string | null,
	pick: (hex: string | null) => void
)}
	<!-- One strip: the swatches overlap so the whole palette stays on a
	     single line, then "None" beside them. DOM order is the paint order,
	     so each swatch tucks under the one after it; hovering or selecting
	     one lifts it clear of both neighbours. -->
	<div class="ed-pal">
		<div class="ed-pal-grid">
			{#each colors as c (c)}
				<button
					type="button"
					class="ed-sw"
					class:is-on={current === c}
					style="background-color: {c};"
					aria-label={c}
					aria-pressed={current === c}
					data-tip={c}
					onclick={() => pick(c)}
				></button>
			{/each}
		</div>
		<span class="ed-vsep" aria-hidden="true"></span>
		<button type="button" class="ed-clear" onclick={() => pick(null)}>
			<Ban class="ed-ic"></Ban>
			None
		</button>
	</div>
{/snippet}

<div bind:this={wrapEl} class="tiptap-wrap {readonly ? 'tiptap-view' : 'tiptap-edit'}">
	{#if !readonly}
		<!--
			Sits above the editor's internal scroll area, so the formatting
			controls stay visible while the document scrolls beneath them.
			`top: 3.5rem` (tiled under the form's h-14 top bar — keep the two
			in sync) is a safety net should the content cap be lifted. Needs an
			opaque background to cover content scrolling beneath, and
			self-rounded top corners because the editor card drops
			`overflow-clip` (it would break the stickiness).
		-->
		<div class="ed-tb">
			{#snippet blockTypeChildren()}
				<currentBlock.icon class="ed-ic"></currentBlock.icon>
				{currentBlock.label}
				<ChevronDown class="ed-ic-s"></ChevronDown>
			{/snippet}
			{#snippet textColorChildren()}
				<Palette class="ed-ic"></Palette>
			{/snippet}
			{#snippet highlightChildren()}
				<Highlighter class="ed-ic"></Highlighter>
			{/snippet}
			{#snippet linkChildren()}
				<Link class="ed-ic"></Link>
			{/snippet}
			{#snippet alignChildren()}
				<currentAlign.icon class="ed-ic"></currentAlign.icon>
				<ChevronDown class="ed-ic-s"></ChevronDown>
			{/snippet}
			{#snippet findChildren()}
				<Search class="ed-ic"></Search>
			{/snippet}
			{#snippet tableChildren()}
				<Table2 class="ed-ic"></Table2>
			{/snippet}
			{@render toolButton(
				Undo2,
				'Undo',
				false,
				!tb.undo,
				() => withEditor((e) => e.chain().focus().undo().run()),
				key(['Z'])
			)}
			{@render toolButton(
				Redo2,
				'Redo',
				false,
				!tb.redo,
				() => withEditor((e) => e.chain().focus().redo().run()),
				key(['Shift', 'Z'])
			)}
			<span aria-hidden="true" class="ed-sep"></span>
			{@render toolDropdown(
				'blockType',
				'Block type',
				tb.blockType !== 'paragraph',
				blockTypeChildren,
				'ed-trig--lbl'
			)}
			{@render toolButton(
				Bold,
				'Bold',
				tb.bold,
				false,
				() => withEditor((e) => e.chain().focus().toggleBold().run()),
				key(['B'])
			)}
			{@render toolButton(
				Italic,
				'Italic',
				tb.italic,
				false,
				() => withEditor((e) => e.chain().focus().toggleItalic().run()),
				key(['I'])
			)}
			{@render toolButton(
				Strikethrough,
				'Strikethrough',
				tb.strike,
				false,
				() => withEditor((e) => e.chain().focus().toggleStrike().run()),
				key(['Shift', 'S'])
			)}
			{@render toolButton(
				Code,
				'Inline code',
				tb.code,
				false,
				() => withEditor((e) => e.chain().focus().toggleCode().run()),
				key(['E'])
			)}
			{@render toolDropdown('color', 'Text color', tb.color !== null, textColorChildren)}
			{@render toolDropdown('highlight', 'Highlight', tb.highlight !== null, highlightChildren)}
			{@render toolDropdown('link', 'Link', tb.link, linkChildren, '', key(['K']))}
			<span aria-hidden="true" class="ed-sep"></span>
			{@render toolButton(
				Quote,
				'Blockquote',
				tb.quote,
				false,
				() => withEditor((e) => e.chain().focus().toggleBlockquote().run()),
				key(['Shift', 'B'])
			)}
			{@render toolButton(
				SquareCode,
				'Code block',
				tb.codeBlock,
				false,
				() => withEditor((e) => e.chain().focus().toggleCodeBlock().run()),
				key(['Alt', 'C'])
			)}
			<span aria-hidden="true" class="ed-sep"></span>
			{@render toolDropdown(
				'align',
				'Align text',
				tb.align !== 'left',
				alignChildren,
				'ed-trig--lbl'
			)}
			<span aria-hidden="true" class="ed-sep"></span>
			{@render toolButton(
				List,
				'Bullet list',
				tb.bulletList,
				false,
				() => withEditor((e) => e.chain().focus().toggleBulletList().run()),
				key(['Shift', '8'])
			)}
			{@render toolButton(
				ListOrdered,
				'Numbered list',
				tb.orderedList,
				false,
				() => withEditor((e) => e.chain().focus().toggleOrderedList().run()),
				key(['Shift', '7'])
			)}
			{@render toolButton(ListChecks, 'Task list', tb.taskList, false, () =>
				withEditor((e) => e.chain().focus().toggleTaskList().run())
			)}
			{@render toolDropdown('table', 'Insert table', openMenu === 'table', tableChildren)}
			{@render toolButton(
				Minus,
				'Divider',
				false,
				false,
				() => withEditor((e) => e.chain().focus().setHorizontalRule().run()),
				key(['Alt', '-'])
			)}
			{@render toolButton(ImageIcon, 'Image', false, imageUploading, pickImage)}
			{@render toolButton(ImageOff, 'Remove image', tb.image, false, () =>
				withEditor((e) => e.chain().focus().deleteSelection().run())
			)}
			<span aria-hidden="true" class="ed-sep"></span>
			{@render toolButton(RemoveFormatting, 'Clear formatting', false, false, () =>
				withEditor((e) => e.chain().focus().unsetAllMarks().clearNodes().run())
			)}
			{@render toolDropdown(
				'find',
				'Find & replace',
				openMenu === 'find',
				findChildren,
				'',
				key(['F'])
			)}
		</div>

		{#if imageStatus}
			<div class="ed-imgerr" role="status">
				<CircleAlert class="ed-ic-s"></CircleAlert>
				{imageStatus}
			</div>
		{/if}
	{/if}

	{#if contextMenu && editorMenus.enabled}
		{@const actions = resolveMenuActions(contextMenu.type, readonly)}
		{#if actions.length > 0}
			<!-- One floating popover for every context menu (link/image hover,
			     table caret, text selection). Anchored to the target, flipped
			     below it when there is no room above. `onpointerdown`
			     preventDefault keeps the editor focused so the selection a
			     text menu acts on survives the button press; the palette
			     panels carry the same handler, so picking a swatch does not
			     blur the editor and close the bubble. Its own scope: these
			     plain buttons are component-scoped now, unlike the old
			     bits-ui triggers whose roots never received a scope class. -->
			<div
				bind:this={contextMenuEl}
				class="ed-bubble"
				class:below={contextMenu.below}
				style="left: {contextMenu.x}px; top: {contextMenu.y - (contextMenu.below ? 0 : 8)}px;"
				role="toolbar"
				aria-label="Editor actions"
				tabindex="-1"
				onpointerdown={(e) => e.preventDefault()}
			>
				{#if (contextMenu.type === 'text' || contextMenu.type === 'link') && contextLinkOpen}
					<!-- In-place link editor: replaces the button row while
					     active (text menu = create/edit the selection, link
					     menu = edit the hovered link). The input stops its
					     pointerdown from bubbling so the menu's preventDefault
					     can't block focus, and Enter/Escape apply/cancel like
					     the link panel. -->
					<form
						class="ed-form ed-form--ctx"
						onsubmit={(e) => {
							e.preventDefault();
							applyContextLink();
						}}
					>
						<input
							bind:this={contextLinkInput}
							bind:value={contextLinkUrl}
							placeholder="https://…"
							aria-label="Link URL"
							class="ed-in"
							onpointerdown={(e) => e.stopPropagation()}
							onkeydown={(e) => {
								if (e.key === 'Escape') {
									e.stopPropagation();
									contextLinkOpen = false;
									withEditor((ed) => ed.chain().focus().run());
								}
							}}
						/>
						<button type="submit" class="ed-btn ed-btn--sm">Apply</button>
						<button
							type="button"
							class="ed-btn ed-btn--sm ed-btn--ghost"
							onclick={() => {
								contextLinkOpen = false;
								withEditor((ed) => ed.chain().focus().run());
							}}>Cancel</button
						>
					</form>
				{:else}
					<div class="ed-row">
						{#each actions as action (action.id)}
							{#if action.id.startsWith('delete') || action.id.startsWith('remove')}
								<span aria-hidden="true" class="ed-sep ed-sep--tight"></span>
							{/if}
							{#if action.palette === 'color'}
								<button
									type="button"
									use:triggerAction={'ctxColor'}
									class="ed-cmb"
									class:is-active={openMenu === 'ctxColor' || tb.color}
									aria-label="Text color"
									aria-expanded={openMenu === 'ctxColor'}
									aria-haspopup="menu"
									data-tip="Text color"
									onclick={(e) => toggleMenu('ctxColor', e.currentTarget)}
								>
									<Palette class="ed-ic"></Palette>
								</button>
							{:else if action.palette === 'highlight'}
								<button
									type="button"
									use:triggerAction={'ctxHighlight'}
									class="ed-cmb"
									class:is-active={openMenu === 'ctxHighlight' || tb.highlight}
									aria-label="Highlight"
									aria-expanded={openMenu === 'ctxHighlight'}
									aria-haspopup="menu"
									data-tip="Highlight"
									onclick={(e) => toggleMenu('ctxHighlight', e.currentTarget)}
								>
									<Highlighter class="ed-ic"></Highlighter>
								</button>
							{:else}
								<button
									type="button"
									class="ed-cmb"
									aria-label={action.label}
									data-tip={action.label}
									onclick={() => runMenuAction(action)}
								>
									{#if action.icon}
										<action.icon class="ed-ic"></action.icon>
									{/if}
								</button>
							{/if}
						{/each}
					</div>
				{/if}
			</div>
		{/if}
	{/if}

	<!-- Dropdown panels. Fixed-position at the component root: outside the
	     toolbar's horizontal scroller and the card's `overflow-clip`, anchored
	     to their trigger by use:panel. One slot (`openMenu`) — opening one
	     closes any other. -->
	{#if openMenu === 'blockType'}
		<div
			class="ed-panel ed-panel--menu"
			role="menu"
			tabindex="-1"
			use:panelAction={'blockType'}
			onkeydown={panelKeys}
		>
			{#each BLOCK_TYPES as bt (bt.key)}
				{@const active = bt.key === tb.blockType}
				<button
					type="button"
					role="menuitem"
					class="ed-item"
					class:is-on={active}
					onclick={() => {
						closeMenu();
						withEditor(bt.action);
					}}
				>
					<bt.icon class="ed-ic ed-dim"></bt.icon>
					<span class="ed-item-lbl">{bt.label}</span>
					{#if active}
						<Check class="ed-ic"></Check>
					{:else}
						<span class="ed-ic-sp" aria-hidden="true"></span>
					{/if}
					<kbd class="ed-kbd">{bt.shortcut}</kbd>
				</button>
			{/each}
		</div>
	{/if}
	{#if openMenu === 'align'}
		<div
			class="ed-panel ed-panel--menu"
			role="menu"
			tabindex="-1"
			use:panelAction={'align'}
			onkeydown={panelKeys}
		>
			{#each ALIGN_OPTIONS as a (a.key)}
				{@const active = a.key === tb.align}
				<button
					type="button"
					role="menuitem"
					class="ed-item"
					class:is-on={active}
					onclick={() => {
						closeMenu();
						withEditor(a.action);
					}}
				>
					<a.icon class="ed-ic ed-dim"></a.icon>
					<span class="ed-item-lbl">{a.label}</span>
					{#if active}
						<Check class="ed-ic"></Check>
					{:else}
						<span class="ed-ic-sp" aria-hidden="true"></span>
					{/if}
				</button>
			{/each}
		</div>
	{/if}
	{#if openMenu === 'color'}
		<div
			class="ed-panel ed-panel--pal"
			role="dialog"
			aria-label="Text color"
			tabindex="-1"
			use:panelAction={'color'}
			onkeydown={panelKeys}
		>
			{@render swatches(TEXT_COLORS, tb.color, applyColor)}
		</div>
	{/if}
	{#if openMenu === 'highlight'}
		<div
			class="ed-panel ed-panel--pal"
			role="dialog"
			aria-label="Highlight"
			tabindex="-1"
			use:panelAction={'highlight'}
			onkeydown={panelKeys}
		>
			{@render swatches(HIGHLIGHT_COLORS, tb.highlight, applyHighlight)}
		</div>
	{/if}
	{#if openMenu === 'ctxColor'}
		<div
			class="ed-panel ed-panel--pal"
			role="dialog"
			aria-label="Text color"
			tabindex="-1"
			use:panelAction={'ctxColor'}
			onkeydown={panelKeys}
		>
			{@render swatches(TEXT_COLORS, tb.color, applyColor)}
		</div>
	{/if}
	{#if openMenu === 'ctxHighlight'}
		<div
			class="ed-panel ed-panel--pal"
			role="dialog"
			aria-label="Highlight"
			tabindex="-1"
			use:panelAction={'ctxHighlight'}
			onkeydown={panelKeys}
		>
			{@render swatches(HIGHLIGHT_COLORS, tb.highlight, applyHighlight)}
		</div>
	{/if}
	{#if openMenu === 'link'}
		<div
			class="ed-panel ed-panel--link"
			role="dialog"
			aria-label="Add or edit link"
			tabindex="-1"
			use:panelAction={'link'}
			onkeydown={panelKeys}
		>
			<form
				class="ed-form"
				onsubmit={(e) => {
					e.preventDefault();
					applyLink();
				}}
			>
				<input
					bind:this={linkInput}
					bind:value={linkUrl}
					placeholder="https://…"
					aria-label="Link URL"
					class="ed-in ed-grow"
					onkeydown={(e) => {
						if (e.key === 'Escape') {
							e.stopPropagation();
							closeMenu();
						}
					}}
				/>
				<button type="submit" class="ed-btn ed-btn--sm">Apply</button>
				{#if tb.link}
					<button
						type="button"
						class="ed-btn ed-btn--icon ed-danger"
						aria-label="Remove link"
						data-tip="Remove link"
						onclick={() => {
							closeMenu();
							withEditor((e) => e.chain().focus().unsetLink().run());
						}}
					>
						<Unlink class="ed-ic"></Unlink>
					</button>
				{/if}
				<button type="button" class="ed-btn ed-btn--sm ed-btn--ghost" onclick={() => closeMenu()}
					>Cancel</button
				>
			</form>
		</div>
	{/if}
	{#if openMenu === 'find'}
		<div
			class="ed-panel ed-panel--find"
			role="dialog"
			aria-label="Find and replace"
			tabindex="-1"
			use:panelAction={'find'}
			onkeydown={panelKeys}
		>
			<!-- Find field with the match counter beside it; the search
		     options sit inside the field itself along its right edge
		     (VS Code-style), so the row stays compact. Every row leads
		     with the same `.ed-lead` cell so the search icon, the fold
		     toggle and the replace icon share one centered column. -->
			<div class="ed-row ed-gap">
				<span class="ed-lead"><Search class="ed-ic ed-dim"></Search></span>
				<div class="ed-findbox ed-grow">
					<input
						bind:this={findInput}
						bind:value={findTerm}
						placeholder="Find…"
						aria-label="Find"
						class="ed-in"
						oninput={() => applyFindTerm()}
						onkeydown={(e) => {
							if (e.key === 'Enter' && e.shiftKey) {
								e.preventDefault();
								stepFind(-1);
							} else if (e.key === 'Enter') {
								e.preventDefault();
								stepFind(1);
							} else if (e.key === 'Escape') {
								e.stopPropagation();
								closeFindBar();
							}
						}}
					/>
					<span class="ed-row ed-findopts">
						{@render findToggle(CaseSensitive, 'Match case', findCaseSensitive, false, () =>
							toggleFindOption('case')
						)}
						{@render findToggle(WholeWord, 'Whole word', findWholeWord, findRegex, () =>
							toggleFindOption('word')
						)}
						{@render findToggle(Regex, 'Use regular expression', findRegex, false, () =>
							toggleFindOption('regex')
						)}
					</span>
				</div>
				{#if findTotal > 0}
					<span class="ed-count">{findIndex + 1}/{findTotal}</span>
				{:else if findTerm}
					<span class="ed-count ed-miss">No results</span>
				{/if}
			</div>
			<!-- Navigation row: fold toggle on the rail, match stepping and
		     close on the right. No `.ed-gap` — the icon cluster sits at the
		     row's tight 2px like the toolbar's, and the flexible spacer sets
		     the only gap that matters here. -->
			{#if !readonly}
				<div class="ed-row">
					<span class="ed-lead">
						<button
							type="button"
							class="ed-btn ed-btn--icon ed-btn--ghost"
							aria-label="Toggle replace"
							aria-pressed={findReplaceOpen}
							data-tip="Toggle replace"
							onclick={() => (findReplaceOpen = !findReplaceOpen)}
						>
							{#if findReplaceOpen}
								<ChevronUp class="ed-ic"></ChevronUp>
							{:else}
								<ChevronDown class="ed-ic"></ChevronDown>
							{/if}
						</button>
					</span>
					<span class="ed-grow" aria-hidden="true"></span>
					<button
						type="button"
						class="ed-btn ed-btn--icon ed-btn--ghost"
						aria-label="Previous match"
						data-tip="Previous match (⇧Enter)"
						onclick={() => stepFind(-1)}
					>
						<ArrowUp class="ed-ic"></ArrowUp>
					</button>
					<button
						type="button"
						class="ed-btn ed-btn--icon ed-btn--ghost"
						aria-label="Next match"
						data-tip="Next match (Enter)"
						onclick={() => stepFind(1)}
					>
						<ArrowDown class="ed-ic"></ArrowDown>
					</button>
					<span aria-hidden="true" class="ed-sep ed-sep--tight"></span>
					<button
						type="button"
						class="ed-btn ed-btn--icon ed-btn--ghost"
						aria-label="Close find and replace"
						data-tip="Close (Esc)"
						onclick={closeFindBar}
					>
						<X class="ed-ic"></X>
					</button>
				</div>
			{/if}
			{#if !readonly && findReplaceOpen}
				<!-- Replace field mirrors the find row's icon so both inputs
			     share the same left edge; buttons sit on the right. No divider
			     above it: unfolding then adds one row at the same gap as every
			     other, so the bar grows without a spacing step. -->
				<div class="ed-row ed-gap">
					<span class="ed-lead"><ReplaceIcon class="ed-ic ed-dim"></ReplaceIcon></span>
					<input
						bind:value={findReplaceTerm}
						placeholder="Replace…"
						aria-label="Replace with"
						class="ed-in ed-grow"
						oninput={() => setReplaceTerm(findReplaceTerm)}
						onkeydown={(e) => {
							if (e.key === 'Enter') {
								e.preventDefault();
								replaceCurrent();
							} else if (e.key === 'Escape') {
								e.stopPropagation();
								closeFindBar();
							}
						}}
					/>
					<button
						type="button"
						class="ed-btn ed-btn--find"
						disabled={findTotal === 0}
						aria-label="Replace current match"
						data-tip="Replace current match"
						data-kbd="Enter"
						onclick={replaceCurrent}
					>
						Replace
					</button>
					<button
						type="button"
						class="ed-btn ed-btn--find"
						disabled={findTotal === 0}
						aria-label="Replace all occurrences"
						data-tip="Replace all occurrences"
						onclick={replaceAll}
					>
						All
					</button>
				</div>
			{/if}
		</div>
	{/if}
	{#if openMenu === 'table'}
		<div
			bind:this={tableGridEl}
			class="ed-panel ed-panel--table"
			role="dialog"
			aria-label="Insert table"
			tabindex="-1"
			use:panelAction={'table'}
			onkeydown={tableGridKeys}
		>
			<!-- Word-style size picker: hovering/focusing a cell highlights
			     the rectangle from the top-left corner to it; clicking (or
			     Enter) inserts a table of that size. -->
			<div class="ed-tgrid" role="grid" aria-label="Table size">
				{#each TABLE_GRID_CELLS as r (r)}
					{#each TABLE_GRID_CELLS as c (c)}
						{@const rows = r + 1}
						{@const cols = c + 1}
						<button
							type="button"
							class="ed-tcell"
							class:is-on={tableHover !== null && r < tableHover.rows && c < tableHover.cols}
							data-row={rows}
							data-col={cols}
							role="gridcell"
							aria-label={`${rows} by ${cols} table`}
							onmouseenter={() => (tableHover = { rows, cols })}
							onfocus={() => (tableHover = { rows, cols })}
							onclick={() => insertTableFromGrid()}
						></button>
					{/each}
				{/each}
			</div>
			<div class="ed-tgrid-lbl" aria-live="polite">
				{#if tableHover}
					Insert {tableHover.rows} × {tableHover.cols} table
				{:else}
					Choose a size…
				{/if}
			</div>
		</div>
	{/if}

	<!-- Hidden (not just transparent) while the editor JS loads: the host is the
	     `.tiptap-editor` scroll container with `min-height: 400px`, so a
	     transparent-but-present host left a ~400px dead gap above the skeleton.
	     Hidden nodes are still bound via `bind:this`, so `containerEl` is ready
	     when the async imports resolve in `onMount`. -->
	<div bind:this={containerEl} class="tiptap-editor" class:hidden={!ready && !readonly}></div>
	<input
		bind:this={imageInput}
		type="file"
		accept="image/*"
		class="hidden"
		onchange={onImagePicked}
	/>

	<!-- Skeleton shown while the editor JS loads (view mode's wrapper is
	     height-less too, so the skeleton reads as "loading" rather than a
	     blank card there as well). Must live inside .tiptap-wrap so the
	     CSS design tokens cascade to it. -->
	{#if !ready}
		<div class="ed-skel" aria-hidden="true">
			<div class="ed-skel-bar ed-skel-bar--lg ed-w-40"></div>
			<div class="ed-skel-bar ed-w-80"></div>
			<div class="ed-skel-bar ed-w-60"></div>
			<div class="ed-skel-bar ed-w-66"></div>
		</div>
	{/if}

	{#if tip}
		<!-- The singleton delegated tooltip (see the script block). Fixed, so
		     it escapes the toolbar scroller and the card clip; flipped below
		     when the anchor sits near the viewport top. Must live inside
		     .tiptap-wrap so the CSS design tokens cascade to it. -->
		<div
			class="ed-tip"
			class:below={tip.below}
			role="tooltip"
			style="left: {tip.x}px; top: {tip.y}px;"
		>
			{tip.label}{#if tip.kbd}<kbd class="ed-tip-kbd">{tip.kbd}</kbd>{/if}
		</div>
	{/if}
</div>

<style>
	/* ── Design tokens ──────────────────────────────────────── */
	/* Self-contained neutral palette (the shadcn `neutral` scale this
	   component was themed with). Light values are the default; hosts flip to
	   dark with an ancestor `.dark` class, or the OS preference when the host
	   expresses no explicit choice (an explicit `.light` class therefore wins
	   over a dark OS setting — mode-watcher pins both classes). Everything
	   below consumes these vars only, so retuning the look is one block. */
	.tiptap-wrap {
		--ed-fg: #0a0a0a;
		--ed-muted-bg: #f5f5f5;
		--ed-muted-fg: #737373;
		--ed-border: #e5e5e5;
		--ed-accent-bg: #f5f5f5;
		--ed-accent-fg: #171717;
		--ed-primary: #171717;
		--ed-primary-fg: #fafafa;
		--ed-destructive: #dc2626;
		--ed-ring: #a3a3a3;
		--ed-popover-bg: #ffffff;
		--ed-popover-fg: #0a0a0a;
		--ed-amber: #f59e0b;
	}
	/* Dark mode: triggered by the `.dark` class on `<html>`, which is
	   set synchronously by the inline script in app.html (reads localStorage
	   + OS preference) before the first paint, then maintained by the
	   mode-watcher library. No @media (prefers-color-scheme: dark) fallback
	   — app.html's script already handles all four cases (explicit
	   light/dark/system-light/system-dark), so a media-query fallback
	   can only race against mode-watcher's own class management and apply
	   dark tokens to a page that the user configured as light. */
	:global(html.dark) .tiptap-wrap {
		--ed-fg: #ededed;
		--ed-muted-bg: #262626;
		--ed-muted-fg: #a3a3a3;
		--ed-border: rgb(255 255 255 / 0.14);
		--ed-accent-bg: #303030;
		--ed-accent-fg: #fafafa;
		--ed-primary: #ededed;
		--ed-primary-fg: #171717;
		--ed-destructive: #f87171;
		--ed-ring: rgb(255 255 255 / 0.45);
		--ed-popover-bg: #202020;
		--ed-popover-fg: #ededed;
		--ed-amber: #fbbf24;
	}

	/* ── Shared primitives ──────────────────────────────────── */
	.tiptap-wrap button {
		font: inherit;
		color: inherit;
		background: none;
		border: none;
		padding: 0;
		cursor: pointer;
	}
	.tiptap-wrap button:focus-visible,
	.tiptap-wrap input:focus-visible {
		outline: 2px solid var(--ed-ring);
		outline-offset: 1px;
	}
	/* Icon sizing must be :global under the wrap: the classes sit on lucide
	   <svg> roots, which never receive this component's scope class
	   (Svelte 5 does not propagate it across component boundaries). */
	.tiptap-wrap :global(.ed-ic) {
		width: 0.875rem;
		height: 0.875rem;
		flex-shrink: 0;
	}
	.tiptap-wrap :global(.ed-ic-s) {
		width: 0.75rem;
		height: 0.75rem;
		flex-shrink: 0;
	}
	.tiptap-wrap :global(.ed-dim) {
		color: var(--ed-muted-fg);
	}
	/* Placeholder spacer for menu items that lack a checkmark — same
	   dimensions as .ed-ic so the row stays aligned. */
	.ed-ic-sp {
		display: inline-block;
		width: 0.875rem;
		height: 0.875rem;
		flex-shrink: 0;
	}
	.hidden {
		display: none;
	}

	/* Toolbar buttons (1.75rem squares) and labeled dropdown triggers. */
	.ed-tbc {
		display: inline-flex;
	}
	.ed-tbb,
	.ed-trig {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 1.75rem;
		height: 1.75rem;
		border-radius: 0.375rem;
		color: var(--ed-muted-fg);
		transition:
			background-color 120ms,
			color 120ms;
	}
	.ed-trig--lbl {
		width: auto;
		gap: 0.25rem;
		padding: 0 0.375rem;
		font-size: 0.75rem;
		line-height: 1rem;
		font-weight: 500;
	}
	.ed-tbb:hover,
	.ed-trig:hover,
	.ed-tbb.is-on,
	.ed-trig.is-on {
		background: var(--ed-accent-bg);
		color: var(--ed-accent-fg);
	}
	.ed-tbb:disabled {
		opacity: 0.4;
		pointer-events: none;
	}

	/* Generic buttons (panels/forms). */
	.ed-btn {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: 0.375rem;
		line-height: 1rem;
		border-radius: 0.375rem;
		font-weight: 500;
		white-space: nowrap;
		transition:
			background-color 120ms,
			color 120ms,
			border-color 120ms;
	}
	.ed-btn--sm {
		height: 2rem;
		padding: 0 0.75rem;
		font-size: 0.8125rem;
		background: var(--ed-primary);
		color: var(--ed-primary-fg);
	}
	.ed-btn--sm:hover {
		background: color-mix(in srgb, var(--ed-primary) 88%, transparent);
	}
	.ed-btn--xs {
		height: 1.625rem;
		padding: 0 0.5rem;
		font-size: 0.75rem;
		background: var(--ed-primary);
		color: var(--ed-primary-fg);
	}
	.ed-btn--xs:hover {
		background: color-mix(in srgb, var(--ed-primary) 88%, transparent);
	}
	.ed-btn--xs.ed-btn--outline {
		border: 1px solid color-mix(in srgb, var(--ed-muted-fg) 60%, transparent);
		color: var(--ed-fg);
		background: var(--ed-accent-bg);
	}
	.ed-btn--xs.ed-btn--outline:hover {
		background: color-mix(in srgb, var(--ed-accent-bg) 80%, var(--ed-fg));
	}
	.ed-btn--xs.ed-btn--outline:disabled {
		background: transparent;
		opacity: 0.35;
	}
	.ed-btn--ghost {
		background: transparent;
		color: var(--ed-muted-fg);
	}
	.ed-btn--ghost:hover {
		background: var(--ed-accent-bg);
		color: var(--ed-accent-fg);
	}
	.ed-btn--outline {
		border: 1px solid var(--ed-border);
		color: var(--ed-fg);
		background: transparent;
	}
	.ed-btn--outline:hover {
		background: var(--ed-accent-bg);
	}
	/* Replace/All buttons in the find & replace bar: outlined controls sized
	   to the replace input beside them, so each reads as its own button
	   instead of the two labels running together as one "Replace All" string.
	   `button.` prefix: the `.tiptap-wrap button` reset (border/background/
	   padding/`font: inherit`) out-specifies a bare class and would strip all
	   of this back to plain text — same trick as `button.ed-tcell`. */
	button.ed-btn--find {
		height: 2rem;
		min-width: 3.25rem;
		flex-shrink: 0;
		padding: 0 0.625rem;
		font-size: 0.8125rem;
		font-weight: 500;
		border: 1px solid var(--ed-border);
		color: var(--ed-fg);
		background: transparent;
	}
	button.ed-btn--find:hover {
		border-color: var(--ed-ring);
		background: var(--ed-accent-bg);
		color: var(--ed-accent-fg);
	}
	.ed-btn--icon {
		width: 2rem;
		height: 2rem;
		padding: 0;
		color: var(--ed-muted-fg);
		background: none;
	}
	.ed-btn--icon:hover {
		background: var(--ed-accent-bg);
		color: var(--ed-accent-fg);
	}
	.ed-btn:disabled {
		opacity: 0.5;
		cursor: default;
		pointer-events: none;
	}
	.ed-danger {
		color: var(--ed-destructive);
	}

	/* Text inputs. */
	.ed-in {
		height: 2rem;
		min-width: 0;
		border: 1px solid var(--ed-border);
		border-radius: 0.375rem;
		padding: 0 0.5rem;
		font-size: 0.875rem;
		background: transparent;
		color: var(--ed-fg);
	}
	.ed-in::placeholder {
		color: var(--ed-muted-fg);
	}

	/* ── Layout ─────────────────────────────────────────────── */
	.tiptap-wrap {
		width: 100%;
		min-width: 0;
	}
	.tiptap-editor {
		outline: none;
	}
	.tiptap-edit .tiptap-editor {
		min-height: 400px;
		/* The document scrolls inside the editor itself — the content area
		   is capped to the space under the sticky bars (form top bar + this
		   toolbar), so editing and find & replace move the editor's scroll
		   position, never the page's. */
		max-height: calc(100vh - 8rem);
		overflow-y: auto;
		overscroll-behavior: contain;
		padding: 0.75rem 0.875rem;
	}
	.tiptap-view .tiptap-editor {
		padding: 0;
	}
	.ed-tb {
		position: sticky;
		top: 3.5rem;
		z-index: 20;
		display: flex;
		align-items: center;
		gap: 2px;
		overflow-x: auto;
		border-bottom: 1px solid var(--ed-border);
		background: var(--ed-muted-bg);
		padding: 0.375rem 0.5rem;
		box-shadow: 0 1px 2px 0 rgb(0 0 0 / 0.05);
		border-radius: calc(0.5rem - 1px) calc(0.5rem - 1px) 0 0;
	}
	.ed-sep {
		flex-shrink: 0;
		margin: 0 0.25rem;
		height: 1rem;
		width: 1px;
		background: var(--ed-border);
	}
	.ed-sep--tight {
		margin: 0 2px;
	}

	/* Image upload feedback. */
	.ed-imgerr {
		display: flex;
		align-items: center;
		gap: 0.375rem;
		padding: 0.375rem 0.5rem 2px;
		font-size: 0.75rem;
		color: var(--ed-destructive);
	}

	/* ── Prose area ────────────────────────────────────────── */
	:global(.tiptap-wrap .tiptap) {
		/* The contenteditable is the `.tiptap` child, not `.tiptap-editor` —
		   the parent's `outline: none` does not cascade to it, and the base
		   layer paints every element's outline with the ring color. */
		outline: none;
		font-family:
			ui-sans-serif,
			system-ui,
			-apple-system,
			BlinkMacSystemFont,
			'Segoe UI',
			Roboto,
			Helvetica,
			Arial,
			sans-serif;
		color: var(--ed-fg);
		line-height: 1.7;
		word-break: break-word;
	}
	:global(.tiptap-wrap .tiptap h1) {
		font-size: 1.875rem;
		font-weight: 700;
		line-height: 1.25;
		margin-top: 2rem;
		margin-bottom: 0.75rem;
	}
	:global(.tiptap-wrap .tiptap h2) {
		font-size: 1.5rem;
		font-weight: 600;
		line-height: 1.3;
		margin-top: 1.75rem;
		margin-bottom: 0.5rem;
	}
	:global(.tiptap-wrap .tiptap h3) {
		font-size: 1.25rem;
		font-weight: 600;
		line-height: 1.4;
		margin-top: 1.5rem;
		margin-bottom: 0.5rem;
	}
	:global(.tiptap-wrap .tiptap p) {
		margin-top: 0;
		margin-bottom: 0.75rem;
	}
	:global(.tiptap-wrap .tiptap hr) {
		border: none;
		border-top: 1px solid var(--ed-border);
		margin: 1.5rem 0;
	}
	:global(.tiptap-wrap .tiptap blockquote) {
		border-left: 3px solid var(--ed-border);
		padding-left: 1rem;
		color: var(--ed-muted-fg);
		margin: 1rem 0;
	}
	:global(.tiptap-wrap .tiptap ul) {
		list-style: disc;
		padding-left: 1.5rem;
		margin: 0.5rem 0 1rem;
	}
	:global(.tiptap-wrap .tiptap ol) {
		list-style: decimal;
		padding-left: 1.5rem;
		margin: 0.5rem 0 1rem;
	}
	:global(.tiptap-wrap .tiptap li) {
		margin: 0.25rem 0;
	}
	:global(.tiptap-wrap .tiptap li > p) {
		margin-bottom: 0;
	}
	:global(.tiptap-wrap .tiptap a) {
		color: var(--ed-primary);
		text-decoration: underline;
		text-underline-offset: 2px;
	}
	:global(.tiptap-wrap .tiptap code) {
		background: var(--ed-muted-bg);
		border-radius: 0.375rem;
		padding: 0.125rem 0.375rem;
		font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, 'Courier New', monospace;
		font-size: 0.85em;
	}
	:global(.tiptap-wrap .tiptap pre) {
		background: var(--ed-muted-bg);
		border-radius: 0.5rem;
		padding: 1rem;
		overflow-x: auto;
		margin: 1rem 0;
	}
	:global(.tiptap-wrap .tiptap pre code) {
		background: transparent;
		padding: 0;
		font-size: 0.875rem;
	}

	/* ── Code block language selector (node view) ───── */
	:global(.tiptap-wrap .tiptap .code-block-node) {
		position: relative;
	}
	:global(.tiptap-wrap .tiptap .code-block-lang) {
		position: absolute;
		top: 0.375rem;
		right: 0.5rem;
		opacity: 0;
		pointer-events: none;
		transition: opacity 120ms;
		font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, 'Courier New', monospace;
		font-size: 0.75rem;
		color: var(--ed-muted-fg);
		background: var(--ed-popover-bg);
		border: 1px solid var(--ed-border);
		border-radius: 0.375rem;
		padding: 0.125rem 0.375rem;
	}
	:global(.tiptap-wrap .tiptap .code-block-node:hover .code-block-lang),
	:global(.tiptap-wrap .tiptap .code-block-node:focus-within .code-block-lang) {
		opacity: 1;
		pointer-events: auto;
	}

	/* ── Code token colors (highlight.js classes) ────────── */
	/* GitHub-style palettes, keyed to the component's dark/light themes. */
	:global(.tiptap-wrap .tiptap pre code .hljs-comment),
	:global(.tiptap-wrap .tiptap pre code .hljs-quote) {
		color: #6e7781;
		font-style: italic;
	}
	:global(.tiptap-wrap .tiptap pre code .hljs-keyword),
	:global(.tiptap-wrap .tiptap pre code .hljs-selector-tag),
	:global(.tiptap-wrap .tiptap pre code .hljs-doctag),
	:global(.tiptap-wrap .tiptap pre code .hljs-name) {
		color: #cf222e;
	}
	:global(.tiptap-wrap .tiptap pre code .hljs-string),
	:global(.tiptap-wrap .tiptap pre code .hljs-regexp),
	:global(.tiptap-wrap .tiptap pre code .hljs-addition) {
		color: #0a3069;
	}
	:global(.tiptap-wrap .tiptap pre code .hljs-number),
	:global(.tiptap-wrap .tiptap pre code .hljs-symbol),
	:global(.tiptap-wrap .tiptap pre code .hljs-bullet),
	:global(.tiptap-wrap .tiptap pre code .hljs-literal) {
		color: #0550ae;
	}
	:global(.tiptap-wrap .tiptap pre code .hljs-title),
	:global(.tiptap-wrap .tiptap pre code .hljs-section),
	:global(.tiptap-wrap .tiptap pre code .hljs-function) {
		color: #8250df;
	}
	:global(.tiptap-wrap .tiptap pre code .hljs-attr),
	:global(.tiptap-wrap .tiptap pre code .hljs-variable),
	:global(.tiptap-wrap .tiptap pre code .hljs-template-variable),
	:global(.tiptap-wrap .tiptap pre code .hljs-params),
	:global(.tiptap-wrap .tiptap pre code .hljs-attribute) {
		color: #953800;
	}
	:global(.tiptap-wrap .tiptap pre code .hljs-built_in),
	:global(.tiptap-wrap .tiptap pre code .hljs-type),
	:global(.tiptap-wrap .tiptap pre code .hljs-meta) {
		color: #116329;
	}
	:global(.tiptap-wrap .tiptap pre code .hljs-deletion) {
		color: #82071e;
	}
	:global(.tiptap-wrap .tiptap pre code .hljs-emphasis) {
		font-style: italic;
	}
	:global(.tiptap-wrap .tiptap pre code .hljs-strong) {
		font-weight: 700;
	}
	:global(.dark .tiptap-wrap .tiptap pre code .hljs-comment),
	:global(.dark .tiptap-wrap .tiptap pre code .hljs-quote) {
		color: #8b949e;
	}
	:global(.dark .tiptap-wrap .tiptap pre code .hljs-keyword),
	:global(.dark .tiptap-wrap .tiptap pre code .hljs-selector-tag),
	:global(.dark .tiptap-wrap .tiptap pre code .hljs-doctag),
	:global(.dark .tiptap-wrap .tiptap pre code .hljs-name) {
		color: #ff7b72;
	}
	:global(.dark .tiptap-wrap .tiptap pre code .hljs-string),
	:global(.dark .tiptap-wrap .tiptap pre code .hljs-regexp),
	:global(.dark .tiptap-wrap .tiptap pre code .hljs-addition) {
		color: #a5d6ff;
	}
	:global(.dark .tiptap-wrap .tiptap pre code .hljs-number),
	:global(.dark .tiptap-wrap .tiptap pre code .hljs-bullet),
	:global(.dark .tiptap-wrap .tiptap pre code .hljs-symbol),
	:global(.dark .tiptap-wrap .tiptap pre code .hljs-literal) {
		color: #79c0ff;
	}
	:global(.dark .tiptap-wrap .tiptap pre code .hljs-title),
	:global(.dark .tiptap-wrap .tiptap pre code .hljs-section),
	:global(.dark .tiptap-wrap .tiptap pre code .hljs-function) {
		color: #d2a8ff;
	}
	:global(.dark .tiptap-wrap .tiptap pre code .hljs-attr),
	:global(.dark .tiptap-wrap .tiptap pre code .hljs-variable),
	:global(.dark .tiptap-wrap .tiptap pre code .hljs-template-variable),
	:global(.dark .tiptap-wrap .tiptap pre code .hljs-params),
	:global(.dark .tiptap-wrap .tiptap pre code .hljs-attribute) {
		color: #ffa657;
	}
	:global(.dark .tiptap-wrap .tiptap pre code .hljs-built_in),
	:global(.dark .tiptap-wrap .tiptap pre code .hljs-type),
	:global(.dark .tiptap-wrap .tiptap pre code .hljs-meta) {
		color: #ffa657;
	}
	:global(.dark .tiptap-wrap .tiptap pre code .hljs-deletion) {
		color: #ffa198;
	}
	:global(.tiptap-wrap .tiptap img) {
		max-width: 100%;
		border-radius: 0.5rem;
	}
	:global(.tiptap-wrap .tiptap table) {
		width: 100%;
		border-collapse: collapse;
		margin: 1rem 0;
		font-size: 0.875rem;
	}
	:global(.tiptap-wrap .tiptap th),
	:global(.tiptap-wrap .tiptap td) {
		border: 1px solid var(--ed-border);
		padding: 0.5rem 0.75rem;
		text-align: left;
		vertical-align: top;
	}
	:global(.tiptap-wrap .tiptap th) {
		background: var(--ed-muted-bg);
		font-weight: 600;
	}
	:global(.tiptap-wrap .tiptap .selectedCell::after) {
		content: '';
		position: absolute;
		inset: 0;
		pointer-events: none;
		background: var(--ed-primary);
		opacity: 0.15;
	}

	/* ── Task lists (GFM checkboxes) ───────────────────────── */
	:global(.tiptap-wrap .tiptap ul[data-type='taskList']) {
		list-style: none;
		padding-left: 0;
	}
	:global(.tiptap-wrap .tiptap li[data-type='taskItem']) {
		display: flex;
		align-items: flex-start;
		gap: 0.5rem;
	}
	:global(.tiptap-wrap .tiptap li[data-type='taskItem'] > div) {
		min-width: 0;
	}
	:global(.tiptap-wrap .tiptap li[data-type='taskItem']::before) {
		content: '';
		width: 1rem;
		height: 1rem;
		margin-top: 0.25rem;
		flex-shrink: 0;
		border: 1.5px solid var(--ed-border);
		border-radius: 0.25rem;
		background: transparent;
		transition: background-color 0.15s ease;
	}
	:global(.tiptap-wrap .tiptap li[data-type='taskItem'][data-checked='true']::before) {
		background: var(--ed-primary);
		border-color: var(--ed-primary);
	}

	/* ── Placeholder (empty editor) ────────────────────────── */
	:global(.tiptap-edit .tiptap p.is-editor-empty:first-child::before) {
		content: attr(data-placeholder);
		float: left;
		height: 0;
		pointer-events: none;
		color: var(--ed-muted-fg);
	}

	/* ── Find & replace highlights ──────────────────────────── */
	/* Decorations from the FindAndReplace extension; amber = any match,
	   deeper = current. */
	:global(.tiptap-wrap .find-and-replace-result) {
		border-radius: 0.125rem;
		background: rgb(245 158 11 / 0.35);
		box-shadow: 0 0 0 1px rgb(245 158 11 / 0.45);
	}
	:global(.tiptap-wrap .find-and-replace-result-current) {
		border-radius: 0.125rem;
		background: rgb(245 158 11 / 0.7);
		box-shadow: 0 0 0 1px rgb(245 158 11 / 0.85);
	}

	/* ── Dropdown panels ────────────────────────────────────── */
	.ed-panel {
		position: fixed;
		z-index: 70;
		max-height: calc(100vh - 1rem);
		overflow-y: auto;
		background: var(--ed-popover-bg);
		color: var(--ed-popover-fg);
		border: 1px solid var(--ed-border);
		border-radius: 0.5rem;
		padding: 0.5rem;
		box-shadow:
			0 10px 15px -3px rgb(0 0 0 / 0.1),
			0 4px 6px -4px rgb(0 0 0 / 0.1);
	}
	.ed-panel--menu {
		min-width: 11rem;
		padding: 0.25rem;
	}
	.ed-panel--link {
		width: 20rem;
		max-width: calc(100vw - 2rem);
	}
	/* Find & replace bar. A flex column owns *all* vertical rhythm: every row
	   is spaced by this one gap (matching `.ed-gap` horizontally), so folding
	   the replace row in and out cannot introduce a step the other rows do
	   not have. Nothing inside the panel sets its own margin. */
	.ed-panel--find {
		display: flex;
		width: min(27rem, calc(100vw - 2rem));
		flex-direction: column;
		gap: 0.375rem;
		padding: 0.5rem 0.625rem;
	}
	/* Every control in the bar runs one notch under the 2rem panel default,
	   so all three rows are the same height and the bar stays compact. The
	   fold toggle keeps `.ed-lead`'s smaller size — it sits in the rail. */
	.ed-panel--find .ed-in,
	.ed-panel--find button.ed-btn--find,
	.ed-panel--find .ed-btn--icon {
		height: 1.75rem;
	}
	.ed-panel--find .ed-btn--icon {
		width: 1.75rem;
	}
	.ed-panel--pal {
		width: fit-content;
		max-width: calc(100vw - 2rem);
	}
	/* Word-style table size picker: a square grid whose highlighted
	   rectangle previews the inserted table. */
	.ed-panel--table {
		width: fit-content;
		max-width: calc(100vw - 2rem);
	}
	.ed-tgrid {
		display: grid;
		/* Fixed tracks (not 1fr): the panel is `width: fit-content`, where
		   fr tracks resolve against an indefinite container size. */
		grid-template-columns: repeat(10, 1.125rem);
		gap: 2px;
		padding: 2px;
	}
	/* `button.` prefix: the `.tiptap-wrap button` base reset (border/background
	   none) out-specifies a bare `.ed-tcell` class, which would render the
	   grid as invisible empty squares — same trick as `button.ed-ftgl`. */
	button.ed-tcell {
		width: 1.125rem;
		height: 1.125rem;
		border: 1px solid var(--ed-border);
		border-radius: 0.125rem;
		background: var(--ed-accent-bg);
		transition:
			background-color 120ms,
			border-color 120ms;
	}
	button.ed-tcell:hover,
	button.ed-tcell:focus-visible {
		border-color: var(--ed-ring);
	}
	/* The highlighted rectangle from the top-left corner to the hovered
	   cell — the "selection" previewing the table that will be inserted. */
	button.ed-tcell.is-on {
		background: color-mix(in srgb, var(--ed-primary) 18%, transparent);
		border-color: color-mix(in srgb, var(--ed-primary) 45%, transparent);
	}
	.ed-tgrid-lbl {
		margin-top: 0.375rem;
		padding-top: 0.375rem;
		border-top: 1px solid var(--ed-border);
		text-align: center;
		font-size: 0.75rem;
		line-height: 1rem;
		color: var(--ed-muted-fg);
	}
	.ed-item {
		display: flex;
		width: 100%;
		align-items: center;
		gap: 0.5rem;
		border-radius: 0.375rem;
		padding: 0.375rem 0.5rem;
		font-size: 0.875rem;
		line-height: 1.25rem;
		text-align: left;
		transition: background-color 120ms;
	}
	.ed-item:hover {
		background: var(--ed-accent-bg);
		color: var(--ed-accent-fg);
	}
	.ed-item-lbl {
		flex: 1;
	}
	.ed-kbd {
		margin-left: auto;
		font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
		font-size: 0.75rem;
		letter-spacing: 0.1em;
		opacity: 0.6;
	}
	.ed-pal {
		display: flex;
		align-items: center;
		gap: 0.375rem;
	}
	/* How far each swatch tucks under the next. Overlapping is what keeps
	   all fourteen on one line: at this step the strip is ~13rem instead of
	   the ~26rem an evenly spaced row would need. */
	.ed-pal-grid {
		--sw-overlap: 0.6rem;
		display: flex;
		align-items: center;
	}
	.ed-pal-grid .ed-sw + .ed-sw {
		margin-left: calc(var(--sw-overlap) * -1);
	}
	/* `button.` prefix throughout: the `.tiptap-wrap button` reset
	   out-specifies a bare class and was dropping the swatch border and the
	   whole of `.ed-clear`'s box — same trick as `button.ed-tcell`. */
	button.ed-sw {
		position: relative;
		width: 1.5rem;
		height: 1.5rem;
		border-radius: 9999px;
		/* Two rings, both needed by the stack: the inset one bounds a pale
		   highlight tint from the inside (a border would eat into the color),
		   and the outer one in the panel's own background is the gap between
		   overlapping swatches — without it, neighbouring hues merge. */
		box-shadow:
			inset 0 0 0 1px rgb(0 0 0 / 0.16),
			0 0 0 2px var(--ed-popover-bg);
		transition: box-shadow 120ms;
	}
	/* Lift out of the stack so the ring is not clipped by the swatch painted
	   after it — the whole circle has to be visible to judge the color. */
	button.ed-sw:hover,
	button.ed-sw.is-on {
		z-index: 1;
	}
	button.ed-sw:hover {
		box-shadow:
			inset 0 0 0 1px rgb(0 0 0 / 0.16),
			0 0 0 2px var(--ed-popover-bg),
			0 0 0 3px var(--ed-ring);
	}
	/* Selection reads as a ring in the panel's own background, so it stays
	   visible over any swatch color. Not `outline` — that is spoken for by
	   the shared `:focus-visible` ring, and the two would stack. */
	button.ed-sw.is-on {
		box-shadow:
			inset 0 0 0 1px rgb(0 0 0 / 0.16),
			0 0 0 2px var(--ed-popover-bg),
			0 0 0 3.5px var(--ed-fg);
	}
	.ed-vsep {
		width: 1px;
		height: 1.25rem;
		background: var(--ed-border);
	}
	button.ed-clear {
		display: flex;
		height: 1.75rem;
		flex-shrink: 0;
		align-items: center;
		gap: 0.375rem;
		border-radius: 0.375rem;
		padding: 0 0.5rem;
		font-size: 0.75rem;
		line-height: 1rem;
		color: var(--ed-muted-fg);
		transition:
			background-color 120ms,
			color 120ms;
	}
	button.ed-clear:hover {
		background: var(--ed-accent-bg);
		color: var(--ed-accent-fg);
	}

	/* Panel/form internals. */
	.ed-form {
		display: flex;
		align-items: center;
		gap: 0.375rem;
	}
	.ed-form .ed-in {
		flex: 1;
		min-width: 0;
	}
	.ed-form > .ed-btn {
		flex-shrink: 0;
	}
	.ed-form--ctx .ed-in {
		height: 1.75rem;
	}
	.ed-form--ctx {
		width: 18rem;
		max-width: calc(100vw - 2rem);
	}
	.ed-row {
		display: flex;
		align-items: center;
		gap: 2px;
	}
	.ed-gap {
		gap: 0.375rem;
	}
	.ed-grow {
		flex: 1;
	}
	.ed-count {
		flex-shrink: 0;
		font-size: 0.75rem;
		color: var(--ed-muted-fg);
		font-variant-numeric: tabular-nums;
	}
	/* Find field: the option toggles float inside the field's right edge
	   (VS Code-style); the input pads right so typed text never slides
	   under them. */
	.ed-findbox {
		position: relative;
		display: flex;
		align-items: center;
	}
	.ed-findbox .ed-in {
		width: 100%;
		/* Clears the three toggles (3 × 1.375rem + gaps + right offset). */
		padding-right: 5rem;
	}
	.ed-findopts {
		position: absolute;
		top: 50%;
		right: 0.375rem;
		gap: 2px;
		transform: translateY(-50%);
	}
	/* Left rail of the find bar: search icon, fold toggle and replace
	   icon share this fixed-width centered cell so all three line up. */
	.ed-lead {
		display: flex;
		width: 1.5rem;
		flex-shrink: 0;
		align-items: center;
		justify-content: center;
	}
	.ed-lead .ed-btn--icon {
		width: 1.5rem;
		height: 1.5rem;
	}
	.ed-miss {
		font-weight: 500;
		color: var(--ed-amber);
	}
	/* Sized to sit inside the 1.75rem find field with clearance on both
	   sides, so the toggles never crowd the field's border. */
	button.ed-ftgl {
		display: inline-flex;
		height: 1.375rem;
		align-items: center;
		justify-content: center;
		border: 1px solid transparent;
		border-radius: 0.375rem;
		padding: 0 0.25rem;
		font-size: 11px;
		line-height: 1rem;
		font-weight: 500;
		color: var(--ed-muted-fg);
		transition:
			background-color 120ms,
			color 120ms,
			border-color 120ms;
	}
	button.ed-ftgl:hover {
		border-color: var(--ed-border);
		background: var(--ed-accent-bg);
	}
	/* A pressed find option gets a solid fill so it is unmistakable
	     against the hover state (hover is only a faint accent wash listed
	     above). Default fill: --ed-primary background + --ed-primary-fg
	     icon, which inverts in dark mode just like a pressed toolbar key. */
	button.ed-ftgl.is-on {
		border-color: var(--ed-primary);
		background: var(--ed-primary);
		color: var(--ed-primary-fg);
	}
	button.ed-ftgl:disabled {
		opacity: 0.4;
		pointer-events: none;
	}

	/* ── Floating context-menu bubble ───────────────────────── */
	.ed-bubble {
		position: fixed;
		z-index: 50;
		transform: translate(-50%, -100%);
		border-radius: 0.375rem;
		border: 1px solid var(--ed-border);
		background: var(--ed-popover-bg);
		color: var(--ed-popover-fg);
		padding: 0.25rem;
		box-shadow:
			0 10px 15px -3px rgb(0 0 0 / 0.1),
			0 4px 6px -4px rgb(0 0 0 / 0.1);
	}
	.ed-bubble.below {
		transform: translate(-50%, 0);
	}
	.ed-cmb {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 1.75rem;
		height: 1.75rem;
		border-radius: 0.375rem;
		color: var(--ed-muted-fg);
		transition:
			background-color 120ms,
			color 120ms;
	}
	.ed-cmb:hover,
	.ed-cmb.is-active {
		background: var(--ed-accent-bg);
		color: var(--ed-accent-fg);
	}

	/* ── Skeleton ───────────────────────────────────────────── */
	.ed-skel {
		display: flex;
		min-height: 400px;
		flex-direction: column;
		gap: 0.75rem;
		border-radius: 0.5rem;
		border: 1px solid var(--ed-border);
		background: color-mix(in srgb, var(--ed-muted-bg) 30%, transparent);
		padding: 1.5rem;
	}
	.ed-skel-bar {
		height: 1rem;
		border-radius: 0.25rem;
		background: var(--ed-muted-bg);
		animation: ed-pulse 2s cubic-bezier(0.4, 0, 0.6, 1) infinite;
	}
	.ed-skel-bar--lg {
		height: 1.75rem;
	}
	.ed-w-40 {
		width: 40%;
	}
	.ed-w-60 {
		width: 60%;
	}
	.ed-w-66 {
		width: 66%;
	}
	.ed-w-80 {
		width: 80%;
	}
	@keyframes ed-pulse {
		50% {
			opacity: 0.5;
		}
	}

	/* ── Tooltip ────────────────────────────────────────────── */
	/* Styled like the shadcn tooltip it replaces: primary-coloured pill,
	   small fade/zoom entrance. */
	.ed-tip {
		position: fixed;
		z-index: 90;
		transform: translate(-50%, -100%);
		border-radius: 0.375rem;
		background: var(--ed-primary);
		color: var(--ed-primary-fg);
		/* Hairline border in the pill's own foreground keeps the container
		   readable when it floats over a surface close to its own colour. */
		border: 1px solid color-mix(in srgb, var(--ed-primary-fg) 22%, transparent);
		padding: 0.25rem 0.625rem;
		font-size: 0.75rem;
		line-height: 1.125rem;
		font-weight: 500;
		white-space: nowrap;
		pointer-events: none;
		box-shadow:
			0 10px 15px -3px rgb(0 0 0 / 0.25),
			0 4px 6px -4px rgb(0 0 0 / 0.2);
		animation: ed-tip-in 130ms ease-out;
	}
	.ed-tip.below {
		transform: translate(-50%, 0);
	}
	@keyframes ed-tip-in {
		from {
			opacity: 0;
			scale: 0.95;
		}
	}
	.ed-tip-kbd {
		margin-left: 0.375rem;
		border-radius: 0.25rem;
		padding: 0 0.25rem;
		font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
		font-size: 10px;
		background: color-mix(in srgb, var(--ed-primary-fg) 18%, transparent);
	}
</style>
