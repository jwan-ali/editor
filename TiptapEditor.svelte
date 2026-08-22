<script lang="ts">
	import { onMount, onDestroy } from 'svelte';
	import type { Editor, Extensions, JSONContent } from '@tiptap/core';
	import type { Component, Snippet } from 'svelte';
	import { Input } from '$lib/components/ui/input';
	import { Button } from '$lib/components/ui/button';
	import * as DropdownMenu from '$lib/components/ui/dropdown-menu';
	import * as Tooltip from '$lib/components/ui/tooltip';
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
		Eraser,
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

	export type TiptapEditorFns = {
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
		onUpdate
	}: {
		initialValue?: string;
		readonly?: boolean;
		onReady?: (fns: TiptapEditorFns) => void;
		onUpdate?: (markdown: string) => void;
	} = $props();

	let containerEl: HTMLDivElement;
	let imageInput: HTMLInputElement;
	let linkInput = $state<HTMLInputElement | null>(null);
	let findInput = $state<HTMLInputElement | null>(null);
	let editor: Editor | null = null;
	let ready = $state(false);
	let destroyed = false;

	// Find & replace bar state. The search itself is the official Tiptap
	// FindAndReplace extension (matches live in its plugin state and are
	// recomputed on every document change); this is just the toolbar surface.
	let findBarOpen = $state(false);
	let findTerm = $state('');
	let findReplaceTerm = $state('');
	// Replace row starts folded; the chevron next to the navigation buttons
	// unfolds it, VS Code-style.
	let findReplaceOpen = $state(false);
	let findIndex = $state(0);
	let findTotal = $state(0);
	// Search options mirrored from the FindAndReplace extension's storage
	// (case sensitivity / whole word / regex). Regex mode disables whole-word
	// matching inside the extension, so the toolbar disables that toggle too.
	let findCaseSensitive = $state(false);
	let findWholeWord = $state(false);
	let findRegex = $state(false);

	// Every menu attached to the toolbar is a portaled dropdown / popover
	// (block type, alignment, color, highlight, link, find & replace) — the
	// portal escapes the editor card's `overflow-clip`, so no control ever
	// reflows or replaces the toolbar row. Opening one closes any other.
	let colorMenuOpen = $state(false);
	let highlightMenuOpen = $state(false);
	// Text colors and highlight tints chosen to read on both light and dark
	// backgrounds. JSON-stored marks with inline styles need no CSS.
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
		'#fef08a',
		'#fdba74',
		'#bbf7d0',
		'#99f6e4',
		'#bfdbfe',
		'#e9d5ff',
		'#fbcfe8',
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
	// The text menu's color/highlight palette popovers and its in-place link
	// editor. Their own open state (the toolbar's colorMenuOpen etc. are
	// bound to the toolbar's dropdowns); the two popovers are mutually
	// exclusive, and the link editor replaces the whole button row.
	let contextColorOpen = $state(false);
	let contextHighlightOpen = $state(false);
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
			contextColorOpen = false;
			contextHighlightOpen = false;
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

	// Inline URL bar for links (window.prompt is unavailable in Tauri's
	// WebKitGTK, so a link dialog cannot rely on it).
	let linkBarOpen = $state(false);
	let linkUrl = $state('');

	// Tooltips on the dropdown triggers are themed like the rest of the
	// toolbar's (no raw HTML tooltips). Only one is open at a time, and a
	// click closes it so it never lingers over the menu it opened.
	let openTip = $state<string | null>(null);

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
		if (!editor || !editorMenus.enabled || linkBarOpen || findBarOpen) return;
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
			if (under && (contextMenuEl?.contains(under) || contextMenu.el.contains(under))) {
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
		if (contextMenuEl?.contains(t)) return;
		// The palette popovers portal outside the menu; a press inside one
		// belongs to the bubble (picking a swatch must not count as outside).
		if (t.closest('[data-context-popover]')) return;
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
		linkBarOpen = false;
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

	// The link and find popovers portal out of the card, so their inputs never
	// share the page's focus chain — focus them explicitly when they open.
	$effect(() => {
		if (linkBarOpen) {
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
		if (findBarOpen) {
			// Pre-fill from the current selection — "find what I selected".
			const { from, to, empty } = editor?.state.selection ?? { from: 0, to: 0, empty: true };
			if (!empty) {
				const text = editor?.state.doc.textBetween(from, to, ' ').trim();
				if (text && text.length <= 100) findTerm = text;
			}
			applyFindTerm();
			findInput?.focus();
		}
	});

	// ── Find & replace ─────────────────────────────────────────────────────
	function openFindBar() {
		if (!editor) return;
		colorMenuOpen = false;
		highlightMenuOpen = false;
		linkBarOpen = false;
		findBarOpen = true;
	}

	function closeFindBar() {
		findBarOpen = false;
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

	// The editor's content area is its own scroll container (see the
	// `.tiptap-edit .tiptap-editor` rules below), so the current match is
	// centered by scrolling that container alone. `scrollIntoView` would
	// scroll every scrollable ancestor — including the page — and
	// `block: 'center'` scrolls even when the match is already visible,
	// so opening the bar or stepping a match yanked the page around.
	function scrollToCurrentMatch() {
		requestAnimationFrame(() => {
			const el = containerEl.querySelector('.find-and-replace-result-current');
			if (!el) return;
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
		colorMenuOpen = false;
		contextColorOpen = false;
		if (!editor) return;
		const chain = editor.chain().focus();
		if (hex) chain.setColor(hex).run();
		else chain.unsetColor().run();
	}

	function applyHighlight(hex: string | null) {
		highlightMenuOpen = false;
		contextHighlightOpen = false;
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

	onMount(async () => {
		// Context menus float in viewport coordinates, so they must track the
		// page scroll while open (capture-phase: the editor's own scrollers
		// too). Removed in onDestroy.
		window.addEventListener('scroll', repositionContextMenu, true);
		window.addEventListener('pointermove', onWindowPointerMove);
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
			// Official Tiptap find & replace. Search side only gets wired in
			// edit mode — the readonly view has no toolbar to drive it. The
			// extension's own injected highlight CSS is disabled because the
			// amber search styling lives in this file's own style section
			// (svelte2tsx misparses a literal style tag in a script comment).
			extensions.push(
				SlashCommand,
				FindAndReplace.configure({ searchDebounceMs: 0, injectCSS: false })
			);
		}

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
			// Opening a palette popover also steals focus (bits-ui autofocuses
			// the portaled content) — that is not dismissal, so the bubble
			// stays open while picking a swatch.
			editor.on('blur', () => {
				if (contextColorOpen || contextHighlightOpen || contextLinkOpen) return;
				contextMenu = null;
				activeContextEl = null;
				suppressSelectionMenu = true;
			});
			refreshToolbar();
		}

		// Cmd/Ctrl+F opens the find bar while the caret is in the editor; it
		// must swallow the browser's own find, or the two fight for focus.
		// Escape closes a floating context menu.
		containerEl.addEventListener('keydown', (e) => {
			if (e.key === 'Escape') {
				contextMenu = null;
				activeContextEl = null;
				clearTimeout(closeGraceTimer);
			}
			if (readonly) return;
			if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f') {
				e.preventDefault();
				openFindBar();
			}
		});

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
			window.removeEventListener('scroll', repositionContextMenu, true);
			window.removeEventListener('pointermove', onWindowPointerMove);
			document.removeEventListener('pointerdown', onDocPointerDown);
		}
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
	<Tooltip.Root delayDuration={120}>
		<Tooltip.Trigger
			aria-label={label}
			class="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-40 {active
				? 'bg-accent text-foreground'
				: ''}"
			{disabled}
			onclick={action}
		>
			<Icon class="size-3.5"></Icon>
		</Tooltip.Trigger>
		<Tooltip.Content>
			{label}
			{#if shortcut}
				<kbd data-slot="kbd" class="ml-1 rounded-sm bg-background/20 px-1 font-mono text-[10px]"
					>{shortcut}</kbd
				>
			{/if}
		</Tooltip.Content>
	</Tooltip.Root>
{/snippet}

{#snippet findToggle(
	Icon: Component,
	label: string,
	active: boolean,
	disabled: boolean,
	action: () => void
)}
	<Tooltip.Root delayDuration={120}>
		<Tooltip.Trigger
			aria-label={label}
			class="inline-flex h-6 items-center justify-center rounded-md border px-1.5 text-[11px] font-medium transition-colors hover:border-border hover:bg-accent disabled:pointer-events-none disabled:opacity-40 {active
				? 'border-primary/35 bg-primary/10 text-primary'
				: 'border-transparent text-muted-foreground'}"
			{disabled}
			onclick={action}
		>
			<Icon class="size-3"></Icon>
		</Tooltip.Trigger>
		<Tooltip.Content>{label}</Tooltip.Content>
	</Tooltip.Root>
{/snippet}

{#snippet toolDropdown(
	name: string,
	label: string,
	active: boolean,
	children: Snippet,
	extraClass = '',
	shortcut = '',
	onclick?: () => void
)}
	<Tooltip.Root
		delayDuration={120}
		open={openTip === name}
		onOpenChange={(o) => (openTip = o ? name : null)}
	>
		<Tooltip.Trigger>
			{#snippet child({ props })}
				<DropdownMenu.Trigger
					{...props}
					aria-label={label}
					onclick={() => {
						openTip = null;
						onclick?.();
					}}
					class="inline-flex items-center justify-center rounded-md transition-colors hover:bg-accent hover:text-foreground {active
						? 'bg-accent text-foreground'
						: 'text-muted-foreground'} {extraClass}"
				>
					{@render children()}
				</DropdownMenu.Trigger>
			{/snippet}
		</Tooltip.Trigger>
		<Tooltip.Content>
			{label}
			{#if shortcut}
				<kbd data-slot="kbd" class="ml-1 rounded-sm bg-background/20 px-1 font-mono text-[10px]"
					>{shortcut}</kbd
				>
			{/if}
		</Tooltip.Content>
	</Tooltip.Root>
{/snippet}

<div class="tiptap-wrap {readonly ? 'tiptap-view' : 'tiptap-edit'}">
	{#if !readonly}
		<!--
			Sits above the editor's internal scroll area, so the formatting
			controls stay visible while the document scrolls beneath them.
			`sticky top-14` (tiled under the form's `h-14` top bar — keep the
			two in sync) is a safety net should the content cap be lifted.
			Needs an opaque background to cover content scrolling beneath, and
			self-rounded top corners because the editor card drops
			`overflow-clip` (it would break the stickiness).
		-->
		<div
			class="sticky top-14 z-20 flex items-center gap-0.5 overflow-x-auto rounded-t-[calc(0.5rem-1px)] border-b bg-muted px-2 py-1.5 shadow-sm"
		>
			{#snippet blockTypeChildren()}
				<currentBlock.icon class="size-3.5"></currentBlock.icon>
				{currentBlock.label}
				<ChevronDown class="size-3"></ChevronDown>
			{/snippet}
			{#snippet textColorChildren()}
				<Palette class="size-3.5"></Palette>
			{/snippet}
			{#snippet highlightChildren()}
				<Highlighter class="size-3.5"></Highlighter>
			{/snippet}
			{#snippet linkChildren()}
				<Link class="size-3.5"></Link>
			{/snippet}
			{#snippet alignChildren()}
				<currentAlign.icon class="size-3.5"></currentAlign.icon>
				<ChevronDown class="size-3"></ChevronDown>
			{/snippet}
			{#snippet findChildren()}
				<Search class="size-3.5"></Search>
			{/snippet}
			<Tooltip.Provider>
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
				<span aria-hidden="true" class="mx-1 h-4 w-px bg-border"></span>
				<DropdownMenu.Root>
					{@render toolDropdown(
						'blockType',
						'Block type',
						tb.blockType !== 'paragraph',
						blockTypeChildren,
						'h-7 gap-1 px-1.5 text-xs font-medium'
					)}
					<DropdownMenu.Content align="start" class="min-w-44">
						{#each BLOCK_TYPES as bt (bt.key)}
							{@const active = bt.key === tb.blockType}
							<DropdownMenu.Item onSelect={() => withEditor(bt.action)}>
								<bt.icon class="size-3.5 text-muted-foreground"></bt.icon>
								{bt.label}
								{#if active}
									<Check class="size-3.5 text-foreground"></Check>
								{:else}
									<span class="size-3.5" aria-hidden="true"></span>
								{/if}
								<DropdownMenu.Shortcut>{bt.shortcut}</DropdownMenu.Shortcut>
							</DropdownMenu.Item>
						{/each}
					</DropdownMenu.Content>
				</DropdownMenu.Root>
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
				<DropdownMenu.Root bind:open={colorMenuOpen}>
					{@render toolDropdown(
						'textColor',
						'Text color',
						colorMenuOpen || tb.color !== null,
						textColorChildren,
						'size-7',
						'',
						() => (highlightMenuOpen = false)
					)}
					<DropdownMenu.Content align="start" class="w-fit max-w-[calc(100vw-2rem)] p-2">
						<div class="flex items-stretch gap-1.5">
							<div class="flex max-w-full flex-wrap items-center gap-1.5">
								{#each TEXT_COLORS as c (c)}
									{@const active = tb.color === c}
									<Tooltip.Root delayDuration={120}>
										<Tooltip.Trigger>
											{#snippet child({ props })}
												<button
													{...props}
													type="button"
													aria-label={c}
													class="-mx-1 size-6 rounded-full border border-ring/40 transition-transform first:mx-0 hover:scale-110 {active
														? 'ring-2 ring-foreground/70 ring-offset-1'
														: ''}"
													style="background-color: {c};"
													onclick={() => applyColor(c)}
												></button>
											{/snippet}
										</Tooltip.Trigger>
										<Tooltip.Content>{c}</Tooltip.Content>
									</Tooltip.Root>
								{/each}
							</div>
							<span aria-hidden="true" class="my-0.5 w-px bg-border"></span>
							<button
								type="button"
								class="flex shrink-0 items-center gap-1 rounded-md px-2 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
								onclick={() => applyColor(null)}
							>
								<Ban class="size-3.5"></Ban>
								None
							</button>
						</div>
					</DropdownMenu.Content>
				</DropdownMenu.Root>
				<DropdownMenu.Root bind:open={highlightMenuOpen}>
					{@render toolDropdown(
						'highlight',
						'Highlight',
						highlightMenuOpen || tb.highlight !== null,
						highlightChildren,
						'size-7',
						'',
						() => (colorMenuOpen = false)
					)}
					<DropdownMenu.Content align="start" class="w-fit max-w-[calc(100vw-2rem)] p-2">
						<div class="flex items-stretch gap-1.5">
							<div class="flex max-w-full flex-wrap items-center gap-1.5">
								{#each HIGHLIGHT_COLORS as c (c)}
									{@const active = tb.highlight === c}
									<Tooltip.Root delayDuration={120}>
										<Tooltip.Trigger>
											{#snippet child({ props })}
												<button
													{...props}
													type="button"
													aria-label={c}
													class="-mx-1 size-6 rounded-full border border-ring/40 transition-transform first:mx-0 hover:scale-110 {active
														? 'ring-2 ring-foreground/70 ring-offset-1'
														: ''}"
													style="background-color: {c};"
													onclick={() => applyHighlight(c)}
												></button>
											{/snippet}
										</Tooltip.Trigger>
										<Tooltip.Content>{c}</Tooltip.Content>
									</Tooltip.Root>
								{/each}
							</div>
							<span aria-hidden="true" class="my-0.5 w-px bg-border"></span>
							<button
								type="button"
								class="flex shrink-0 items-center gap-1 rounded-md px-2 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
								onclick={() => applyHighlight(null)}
							>
								<Eraser class="size-3.5"></Eraser>
								None
							</button>
						</div>
					</DropdownMenu.Content>
				</DropdownMenu.Root>
				<DropdownMenu.Root bind:open={linkBarOpen}>
					{@render toolDropdown(
						'link',
						'Link',
						tb.link || linkBarOpen,
						linkChildren,
						'size-7',
						key(['K']),
						() => {
							// Always open the bar — never remove the link on click.
							// With a link active the bar opens prefilled so the URL
							// can be edited; removal is the explicit button below.
							colorMenuOpen = false;
							highlightMenuOpen = false;
						}
					)}
					<DropdownMenu.Content align="start" class="w-80 p-2">
						<form
							class="flex items-center gap-1.5"
							onsubmit={(e) => {
								e.preventDefault();
								applyLink();
							}}
						>
							<Input
								bind:ref={linkInput}
								bind:value={linkUrl}
								placeholder="https://…"
								aria-label="Link URL"
								onkeydown={(e) => {
									if (e.key === 'Escape') linkBarOpen = false;
								}}
							/>
							<Button type="submit" size="sm">Apply</Button>
							{#if tb.link}
								<Tooltip.Root delayDuration={120}>
									<Tooltip.Trigger>
										{#snippet child({ props })}
											<Button
												{...props}
												type="button"
												variant="ghost"
												size="icon"
												class="size-8 text-destructive hover:text-destructive"
												aria-label="Remove link"
												onclick={() => {
													linkBarOpen = false;
													withEditor((e) => e.chain().focus().unsetLink().run());
												}}
											>
												<Unlink class="size-3.5" />
											</Button>
										{/snippet}
									</Tooltip.Trigger>
									<Tooltip.Content>Remove link</Tooltip.Content>
								</Tooltip.Root>
							{/if}
							<Button type="button" size="sm" variant="ghost" onclick={() => (linkBarOpen = false)}
								>Cancel</Button
							>
						</form>
					</DropdownMenu.Content>
				</DropdownMenu.Root>
				<span aria-hidden="true" class="mx-1 h-4 w-px bg-border"></span>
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
				<span aria-hidden="true" class="mx-1 h-4 w-px bg-border"></span>
				<DropdownMenu.Root>
					{@render toolDropdown(
						'align',
						'Align text',
						tb.align !== 'left',
						alignChildren,
						'h-7 gap-0.5 px-1.5'
					)}
					<DropdownMenu.Content align="start" class="min-w-40">
						{#each ALIGN_OPTIONS as a (a.key)}
							{@const active = a.key === tb.align}
							<DropdownMenu.Item onSelect={() => withEditor(a.action)}>
								<a.icon class="size-3.5 text-muted-foreground"></a.icon>
								{a.label}
								{#if active}
									<Check class="size-3.5 text-foreground"></Check>
								{:else}
									<span class="size-3.5" aria-hidden="true"></span>
								{/if}
							</DropdownMenu.Item>
						{/each}
					</DropdownMenu.Content>
				</DropdownMenu.Root>
				<span aria-hidden="true" class="mx-1 h-4 w-px bg-border"></span>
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
				{@render toolButton(Table2, 'Insert table', false, false, () =>
					withEditor((e) =>
						e.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()
					)
				)}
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
				<span aria-hidden="true" class="mx-1 h-4 w-px bg-border"></span>
				{@render toolButton(RemoveFormatting, 'Clear formatting', false, false, () =>
					withEditor((e) => e.chain().focus().unsetAllMarks().clearNodes().run())
				)}
				<DropdownMenu.Root bind:open={findBarOpen}>
					{@render toolDropdown(
						'find',
						'Find & replace',
						findBarOpen,
						findChildren,
						'size-7',
						key(['F']),
						() => {
							colorMenuOpen = false;
							highlightMenuOpen = false;
							linkBarOpen = false;
						}
					)}
					<DropdownMenu.Content align="end" class="w-[29rem] max-w-[calc(100vw-2rem)] p-2.5">
						<!-- Find field with the search options clustered right of the
				     counter; the replace toggle and navigation sit on the row
				     underneath, the toggle directly under the search icon. -->
						<div class="flex items-center gap-1.5">
							<Search class="size-3.5 shrink-0 text-muted-foreground" />
							<Input
								bind:ref={findInput}
								bind:value={findTerm}
								placeholder="Find…"
								aria-label="Find"
								class="h-8 flex-1"
								oninput={() => applyFindTerm()}
								onkeydown={(e) => {
									if (e.key === 'Enter' && e.shiftKey) {
										e.preventDefault();
										stepFind(-1);
									} else if (e.key === 'Enter') {
										e.preventDefault();
										stepFind(1);
									} else if (e.key === 'Escape') {
										closeFindBar();
									}
								}}
							/>
							{#if findTotal > 0}
								<span class="shrink-0 text-xs text-muted-foreground tabular-nums"
									>{findIndex + 1}/{findTotal}</span
								>
							{:else if findTerm}
								<span class="shrink-0 text-xs font-medium text-amber-500 dark:text-amber-400"
									>No results</span
								>
							{/if}
							<span class="ml-1 flex items-center gap-0.5">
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
						<!-- Replace toggle under the search icon on the left; navigation
				     on the right -->
						<div class="mt-1.5 flex items-center gap-0.5">
							<Tooltip.Root delayDuration={120}>
								<Tooltip.Trigger>
									{#snippet child({ props })}
										<Button
											{...props}
											type="button"
											variant="ghost"
											size="icon"
											class="size-8"
											aria-label="Toggle replace"
											onclick={() => (findReplaceOpen = !findReplaceOpen)}
										>
											{#if findReplaceOpen}
												<ChevronUp class="size-3.5" />
											{:else}
												<ChevronDown class="size-3.5" />
											{/if}
										</Button>
									{/snippet}
								</Tooltip.Trigger>
								<Tooltip.Content>Toggle replace</Tooltip.Content>
							</Tooltip.Root>
							<span class="flex-1" aria-hidden="true"></span>
							<Tooltip.Root delayDuration={120}>
								<Tooltip.Trigger>
									{#snippet child({ props })}
										<Button
											{...props}
											type="button"
											variant="ghost"
											size="icon"
											class="size-8"
											aria-label="Previous match"
											onclick={() => stepFind(-1)}
										>
											<ArrowUp class="size-3.5" />
										</Button>
									{/snippet}
								</Tooltip.Trigger>
								<Tooltip.Content>Previous match (Shift+Enter)</Tooltip.Content>
							</Tooltip.Root>
							<Tooltip.Root delayDuration={120}>
								<Tooltip.Trigger>
									{#snippet child({ props })}
										<Button
											{...props}
											type="button"
											variant="ghost"
											size="icon"
											class="size-8"
											aria-label="Next match"
											onclick={() => stepFind(1)}
										>
											<ArrowDown class="size-3.5" />
										</Button>
									{/snippet}
								</Tooltip.Trigger>
								<Tooltip.Content>Next match (Enter)</Tooltip.Content>
							</Tooltip.Root>
							<span aria-hidden="true" class="mx-0.5 h-4 w-px bg-border"></span>
							<Tooltip.Root delayDuration={120}>
								<Tooltip.Trigger>
									{#snippet child({ props })}
										<Button
											{...props}
											type="button"
											variant="ghost"
											size="icon"
											class="size-8"
											aria-label="Close find and replace"
											onclick={closeFindBar}
										>
											<X class="size-3.5" />
										</Button>
									{/snippet}
								</Tooltip.Trigger>
								<Tooltip.Content>Close (Esc)</Tooltip.Content>
							</Tooltip.Root>
						</div>
						{#if findReplaceOpen}
							<span aria-hidden="true" class="my-2 block h-px bg-border"></span>
							<!-- Replace field mirrors the find row's icon so both inputs
					     share the same left edge; buttons sit on the right. -->
							<div class="flex items-center gap-1.5">
								<ReplaceIcon class="size-3.5 shrink-0 text-muted-foreground" />
								<Input
									bind:value={findReplaceTerm}
									placeholder="Replace…"
									aria-label="Replace with"
									class="h-8 flex-1"
									oninput={() => setReplaceTerm(findReplaceTerm)}
									onkeydown={(e) => {
										if (e.key === 'Enter') {
											e.preventDefault();
											replaceCurrent();
										} else if (e.key === 'Escape') {
											closeFindBar();
										}
									}}
								/>
								<Button
									type="button"
									size="sm"
									class="h-8"
									disabled={findTotal === 0}
									onclick={replaceCurrent}
								>
									Replace
								</Button>
								<Tooltip.Root delayDuration={120}>
									<Tooltip.Trigger>
										{#snippet child({ props })}
											<Button
												{...props}
												type="button"
												variant="outline"
												size="sm"
												class="h-8"
												disabled={findTotal === 0}
												aria-label="Replace all occurrences"
												onclick={replaceAll}
											>
												All
											</Button>
										{/snippet}
									</Tooltip.Trigger>
									<Tooltip.Content>Replace all occurrences</Tooltip.Content>
								</Tooltip.Root>
							</div>
						{/if}
					</DropdownMenu.Content>
				</DropdownMenu.Root>
			</Tooltip.Provider>
		</div>

		{#if imageStatus}
			<div class="flex items-center gap-1.5 px-2 pt-1.5 pb-0.5 text-xs text-destructive">
				<CircleAlert class="size-3" />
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
			     text menu acts on survives the button press; the color /
			     highlight palette popovers portal out and carry the same
			     handler, so picking a swatch does not blur the editor and
			     close the bubble. Its own Tooltip.Provider: bits-ui v2
			     tooltips require one, and the toolbar's provider does not
			     cover this subtree. -->
			<Tooltip.Provider>
				<div
					bind:this={contextMenuEl}
					class="fixed z-50 -translate-x-1/2 rounded-md border bg-background p-1 shadow-lg {contextMenu.below
						? ''
						: 'translate-y-[-100%]'}"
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
						     the toolbar's bar. -->
						<form
							class="flex w-72 items-center gap-1.5"
							onsubmit={(e) => {
								e.preventDefault();
								applyContextLink();
							}}
						>
							<Input
								bind:ref={contextLinkInput}
								bind:value={contextLinkUrl}
								placeholder="https://…"
								aria-label="Link URL"
								class="h-7 flex-1"
								onpointerdown={(e) => e.stopPropagation()}
								onkeydown={(e) => {
									if (e.key === 'Escape') {
										contextLinkOpen = false;
										withEditor((ed) => ed.chain().focus().run());
									}
								}}
							/>
							<Button type="submit" size="sm">Apply</Button>
							<Button
								type="button"
								size="sm"
								variant="ghost"
								onclick={() => {
									contextLinkOpen = false;
									withEditor((ed) => ed.chain().focus().run());
								}}>Cancel</Button
							>
						</form>
					{:else}
						<div class="flex items-center gap-0.5">
							{#each actions as action (action.id)}
								{#if action.id.startsWith('delete') || action.id.startsWith('remove')}
									<span aria-hidden="true" class="mx-0.5 h-4 w-px bg-border"></span>
								{/if}
								{#if action.palette === 'color'}
									<DropdownMenu.Root bind:open={contextColorOpen}>
										<Tooltip.Root delayDuration={120}>
											<Tooltip.Trigger>
												{#snippet child({ props })}
													<DropdownMenu.Trigger
														{...props}
														aria-label="Text color"
														class="context-menu-btn {contextColorOpen || tb.color
															? 'is-active'
															: ''}"
														onclick={() => (contextHighlightOpen = false)}
													>
														<Palette class="size-3.5"></Palette>
													</DropdownMenu.Trigger>
												{/snippet}
											</Tooltip.Trigger>
											<Tooltip.Content>Text color</Tooltip.Content>
										</Tooltip.Root>
										<DropdownMenu.Content
											align="start"
											class="w-fit max-w-[calc(100vw-2rem)] p-2"
											data-context-popover="true"
											onpointerdown={(e) => e.preventDefault()}
										>
											<div class="flex items-stretch gap-1.5">
												<div class="flex max-w-full flex-wrap items-center gap-1.5">
													{#each TEXT_COLORS as c (c)}
														{@const active = tb.color === c}
														<Tooltip.Root delayDuration={120}>
															<Tooltip.Trigger>
																{#snippet child({ props })}
																	<button
																		{...props}
																		type="button"
																		aria-label={c}
																		class="-mx-1 size-6 rounded-full border border-ring/40 transition-transform first:mx-0 hover:scale-110 {active
																			? 'ring-2 ring-foreground/70 ring-offset-1'
																			: ''}"
																		style="background-color: {c};"
																		onclick={() => applyColor(c)}
																	></button>
																{/snippet}
															</Tooltip.Trigger>
															<Tooltip.Content>{c}</Tooltip.Content>
														</Tooltip.Root>
													{/each}
												</div>
												<span aria-hidden="true" class="my-0.5 w-px bg-border"></span>
												<button
													type="button"
													class="flex shrink-0 items-center gap-1 rounded-md px-2 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
													onclick={() => applyColor(null)}
												>
													<Ban class="size-3.5"></Ban>
													None
												</button>
											</div>
										</DropdownMenu.Content>
									</DropdownMenu.Root>
								{:else if action.palette === 'highlight'}
									<DropdownMenu.Root bind:open={contextHighlightOpen}>
										<Tooltip.Root delayDuration={120}>
											<Tooltip.Trigger>
												{#snippet child({ props })}
													<DropdownMenu.Trigger
														{...props}
														aria-label="Highlight"
														class="context-menu-btn {contextHighlightOpen || tb.highlight
															? 'is-active'
															: ''}"
														onclick={() => (contextColorOpen = false)}
													>
														<Highlighter class="size-3.5"></Highlighter>
													</DropdownMenu.Trigger>
												{/snippet}
											</Tooltip.Trigger>
											<Tooltip.Content>Highlight</Tooltip.Content>
										</Tooltip.Root>
										<DropdownMenu.Content
											align="start"
											class="w-fit max-w-[calc(100vw-2rem)] p-2"
											data-context-popover="true"
											onpointerdown={(e) => e.preventDefault()}
										>
											<div class="flex items-stretch gap-1.5">
												<div class="flex max-w-full flex-wrap items-center gap-1.5">
													{#each HIGHLIGHT_COLORS as c (c)}
														{@const active = tb.highlight === c}
														<Tooltip.Root delayDuration={120}>
															<Tooltip.Trigger>
																{#snippet child({ props })}
																	<button
																		{...props}
																		type="button"
																		aria-label={c}
																		class="-mx-1 size-6 rounded-full border border-ring/40 transition-transform first:mx-0 hover:scale-110 {active
																			? 'ring-2 ring-foreground/70 ring-offset-1'
																			: ''}"
																		style="background-color: {c};"
																		onclick={() => applyHighlight(c)}
																	></button>
																{/snippet}
															</Tooltip.Trigger>
															<Tooltip.Content>{c}</Tooltip.Content>
														</Tooltip.Root>
													{/each}
												</div>
												<span aria-hidden="true" class="my-0.5 w-px bg-border"></span>
												<button
													type="button"
													class="flex shrink-0 items-center gap-1 rounded-md px-2 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
													onclick={() => applyHighlight(null)}
												>
													<Eraser class="size-3.5"></Eraser>
													None
												</button>
											</div>
										</DropdownMenu.Content>
									</DropdownMenu.Root>
								{:else}
									<Tooltip.Root delayDuration={120}>
										<Tooltip.Trigger>
											{#snippet child({ props })}
												<button
													{...props}
													type="button"
													aria-label={action.label}
													class="context-menu-btn"
													onclick={() => runMenuAction(action)}
												>
													{#if action.icon}
														<action.icon class="size-3.5"></action.icon>
													{/if}
												</button>
											{/snippet}
										</Tooltip.Trigger>
										<Tooltip.Content>{action.label}</Tooltip.Content>
									</Tooltip.Root>
								{/if}
							{/each}
						</div>
					{/if}
				</div>
			</Tooltip.Provider>
		{/if}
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
</div>

<!-- Skeleton shown while the editor JS loads (view mode's wrapper is height-less
     too, so the skeleton reads as "loading" rather than a blank card there as
     well) -->
{#if !ready}
	<div class="flex min-h-[400px] flex-col gap-3 rounded-lg border bg-muted/30 p-6">
		<div class="h-7 w-2/5 animate-pulse rounded bg-muted"></div>
		<div class="h-4 w-4/5 animate-pulse rounded bg-muted"></div>
		<div class="h-4 w-3/5 animate-pulse rounded bg-muted"></div>
		<div class="h-4 w-4/6 animate-pulse rounded bg-muted"></div>
	</div>
{/if}

<style>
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
		color: var(--foreground);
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
		border-top: 1px solid var(--border);
		margin: 1.5rem 0;
	}
	:global(.tiptap-wrap .tiptap blockquote) {
		border-left: 3px solid var(--border);
		padding-left: 1rem;
		color: var(--muted-foreground);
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
		color: var(--primary);
		text-decoration: underline;
		text-underline-offset: 2px;
	}
	:global(.tiptap-wrap .tiptap code) {
		background: var(--muted);
		border-radius: 0.375rem;
		padding: 0.125rem 0.375rem;
		font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, 'Courier New', monospace;
		font-size: 0.85em;
	}
	:global(.tiptap-wrap .tiptap pre) {
		background: var(--muted);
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
		color: var(--muted-foreground);
		background: var(--background);
		border: 1px solid var(--border);
		border-radius: 0.375rem;
		padding: 0.125rem 0.375rem;
	}
	:global(.tiptap-wrap .tiptap .code-block-node:hover .code-block-lang),
	:global(.tiptap-wrap .tiptap .code-block-node:focus-within .code-block-lang) {
		opacity: 1;
		pointer-events: auto;
	}

	/* ── Code token colors (highlight.js classes) ────────── */
	/* GitHub-style palettes, keyed to the app's dark/light themes. */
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
	:global(.dark .tiptap-wrap .tiptap pre code .hljs-symbol),
	:global(.dark .tiptap-wrap .tiptap pre code .hljs-bullet),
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
		border: 1px solid var(--border);
		padding: 0.5rem 0.75rem;
		text-align: left;
		vertical-align: top;
	}
	:global(.tiptap-wrap .tiptap th) {
		background: var(--muted);
		font-weight: 600;
	}
	:global(.tiptap-wrap .tiptap .selectedCell::after) {
		content: '';
		position: absolute;
		inset: 0;
		pointer-events: none;
		background: var(--primary);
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
		border: 1.5px solid var(--border);
		border-radius: 0.25rem;
		background: transparent;
		transition: background-color 0.15s ease;
	}
	:global(.tiptap-wrap .tiptap li[data-type='taskItem'][data-checked='true']::before) {
		background: var(--primary);
		border-color: var(--primary);
	}

	/* ── Context menus (link/image hover, table caret, text selection) ── */
	/* Global: the palette popover triggers are bits-ui child components,
	   whose root buttons never receive this component's scope class, so a
	   scoped selector would leave them unstyled. The class name is unique to
	   this file. */
	:global(.context-menu-btn) {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 1.75rem;
		height: 1.75rem;
		border-radius: 0.375rem;
		color: var(--muted-foreground);
		transition:
			background-color 120ms,
			color 120ms;
	}
	:global(.context-menu-btn:hover),
	:global(.context-menu-btn.is-active) {
		background: var(--accent);
		color: var(--foreground);
	}

	/* ── Placeholder (empty editor) ────────────────────────── */
	:global(.tiptap-edit .tiptap p.is-editor-empty:first-child::before) {
		content: attr(data-placeholder);
		float: left;
		height: 0;
		pointer-events: none;
		color: var(--muted-foreground);
	}

	/* ── Find & replace highlights ──────────────────────────── */
	/* Decorations from the FindAndReplace extension; amber = any match,
	   deeper = current. */
	:global(.tiptap-wrap .find-and-replace-result) {
		border-radius: 0.125rem;
		background: rgba(245, 158, 11, 0.35);
		box-shadow: 0 0 0 1px rgba(245, 158, 11, 0.45);
	}
	:global(.tiptap-wrap .find-and-replace-result-current) {
		border-radius: 0.125rem;
		background: rgba(245, 158, 11, 0.7);
		box-shadow: 0 0 0 1px rgba(245, 158, 11, 0.85);
	}
</style>
