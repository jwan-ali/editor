<script lang="ts">
	import { onMount, onDestroy } from 'svelte';
	import type { Editor, JSONContent } from '@tiptap/core';
	import { CircleAlert } from '@lucide/svelte';
	import { editorMenus, type EditorMenusConfig } from './editor-menus';
	import { TEXT_COLORS, HIGHLIGHT_COLORS, IMAGE_UPLOAD_URL } from './constants';
	import { uploadImageFile, uploadAndInsertImage } from './upload';
	import { setSlashErrorHandler } from './slash-command.svelte';
	import { createPanelState, type MenuId } from './state/panel.svelte';
	import { createToolbarState } from './state/toolbar.svelte';
	import { createFindState } from './state/find.svelte';
	import { createContextMenuState } from './state/context-menu.svelte';
	import { createTooltipState } from './state/tooltip.svelte';
	import { createTableGridState } from './state/table-grid.svelte';
	import { contextMenuRegistry } from './editor-menus';
	import Toolbar from './components/Toolbar.svelte';
	import LinkForm from './components/LinkForm.svelte';
	import TableHandles from './components/TableHandles.svelte';
	import ContextBubble from './components/ContextBubble.svelte';
	import FindPanel from './components/FindPanel.svelte';
	import TableGrid from './components/TableGrid.svelte';
	import TooltipOverlay from './components/TooltipOverlay.svelte';
	import MenuPanel from './components/MenuPanel.svelte';
	import PalettePanel from './components/PalettePanel.svelte';
	import './tokens.css';
	import './editor.css';

	export type EditorFns = {
		getJSON: () => string;
		getMarkdown: () => string;
		setJSON: (json: string) => void;
	};

	let {
		initialValue = '',
		readonly = false,
		onReady,
		onUpdate,
		onFindOpen,
		uploadImage,
		uploadUrl = IMAGE_UPLOAD_URL,
		menus = editorMenus,
		headerHeight = 56
	}: {
		initialValue?: string;
		readonly?: boolean;
		onReady?: (fns: EditorFns) => void;
		onUpdate?: (markdown: string) => void;
		onFindOpen?: (open: boolean) => void;
		/** Override image upload (receives uploadUrl via closure if you need it). */
		uploadImage?: (file: File) => Promise<{ url: string } | { error: string }>;
		/** Upload endpoint for the default uploader (ignored when `uploadImage` is provided). */
		uploadUrl?: string;
		/** Context-menu config (defaults to global `editorMenus` for backwards compat). */
		menus?: EditorMenusConfig;
		/** App chrome height for readonly find-bar clamp (default 56 = h-14). */
		headerHeight?: number;
	} = $props();

	const doUpload = $derived(uploadImage ?? ((file: File) => uploadImageFile(file, uploadUrl)));

	let wrapEl: HTMLDivElement;
	let containerEl: HTMLDivElement;
	let imageInput: HTMLInputElement;
	// Plain (non-$state): a tiptap instance must not be wrapped in a reactive proxy.
	let editor: Editor | null = null;
	let ready = $state(false);
	let destroyed = false;
	let editorKeydownRef: ((e: KeyboardEvent) => void) | null = null;
	// Which target the keydown listener was added to (document in readonly —
	// it must work wherever focus sits — the container while editing), so
	// teardown removes it from the same one.
	let editorKeydownTarget: Document | HTMLDivElement | null = null;
	let onPointerMove: ((e: PointerEvent) => void) | null = null;
	let onPointerDown: ((e: PointerEvent) => void) | null = null;

	// Creation order matters twice: ctx needs a lazy `getOpenMenu` handle on
	// the panel, and its link-form choreography registers onto the panel via
	// setPanel once both exist. The panel hooks then carry ALL open/close
	// choreography — find (seed/focus/clear), the toolbar link form, the
	// host's onFindOpen mirror — with no $effect watching `openMenu`.
	const panel = createPanelState({
		getWrapEl: () => wrapEl,
		getReadonly: () => readonly,
		headerHeight: () => headerHeight
	});
	const toolbar = createToolbarState(() => editor);
	const find = createFindState(
		() => editor,
		() => containerEl,
		() => readonly,
		() => panel
	);
	panel.setPanelHooks(find.panelHooks);
	const ctx = createContextMenuState({
		getEditor: () => editor,
		getContainerEl: () => containerEl,
		getReadonly: () => readonly,
		getOpenMenu: () => panel.openMenu,
		getMenus: () => menus,
		// Palettes opened from the selection bubble are subordinate to it:
		// when the bubble dies (any path — selection change, outside press,
		// blur, Escape, scroll-away), its ctxColor/ctxHighlight panel dies
		// with it. This replaced an $effect watching the menu.
		closeOrphanPalettes: () => {
			panel.closeIfMenu('ctxColor');
			panel.closeIfMenu('ctxHighlight');
		}
	});
	ctx.setPanel(panel);
	// Readonly host mirror: onFindOpen fires on find-bar transitions (the
	// host blurs surrounding chrome while the bar is up). `readonly` is read
	// inside the closures so a prop change is honored, not just the initial
	// value.
	panel.setPanelHooks({
		onOpen: (id) => {
			if (id === 'find' && readonly) onFindOpen?.(true);
		},
		onClose: (id) => {
			if (id === 'find' && readonly) onFindOpen?.(false);
		}
	});
	const tooltip = createTooltipState();
	const tableGrid = createTableGridState(
		() => editor,
		() => panel.closeMenu,
		() => panel.openTriggerEl
	);
	// Re-opening the grid starts with a fresh hover: the hover survives the
	// panel being closed (Escape mid-hover), and the old $effect used to
	// reset it on open.
	panel.setPanelHooks({
		onOpen: (id) => {
			if (id === 'table') tableGrid.tableHover = null;
		}
	});

	// Shortcut labels (toolbar + block-type menu) come from the platform-aware
	// default formatter in state/toolbar.svelte.ts; setShortcutFormatter can
	// override it if a host ever needs a different style.

	let imageStatus = $state<string | null>(null);
	let imageStatusTimer: ReturnType<typeof setTimeout> | undefined;
	let imageUploading = $state(false);

	function withEditor(fn: (editor: Editor) => void) {
		if (editor) fn(editor);
	}

	function applyColor(hex: string | null) {
		panel.closeMenu();
		if (!editor) return;
		const chain = editor.chain().focus();
		if (hex) chain.setColor(hex).run();
		else chain.unsetColor().run();
	}

	function applyHighlight(hex: string | null) {
		panel.closeMenu();
		if (!editor) return;
		const chain = editor.chain().focus();
		if (hex) chain.toggleHighlight({ color: hex }).run();
		else chain.unsetHighlight().run();
	}

	// Palette panel configs — the toolbar and the selection bubble open the
	// same palette under different MenuId slots (color/ctxColor,
	// highlight/ctxHighlight), so four render blocks collapse into one map
	// lookup below. `current` is a getter: the template must read
	// `toolbar.tb.*` on every evaluation or the active swatch stops tracking
	// the caret's color.
	type PaletteConfig = {
		label: string;
		colors: readonly string[];
		current: () => string | null;
		pick: (hex: string | null) => void;
	};
	const TEXT_PALETTE: PaletteConfig = {
		label: 'Text color',
		colors: TEXT_COLORS,
		current: () => toolbar.tb.color,
		pick: applyColor
	};
	const HIGHLIGHT_PALETTE: PaletteConfig = {
		label: 'Highlight',
		colors: HIGHLIGHT_COLORS,
		current: () => toolbar.tb.highlight,
		pick: applyHighlight
	};
	const PALETTES: Partial<Record<MenuId, PaletteConfig>> = {
		color: TEXT_PALETTE,
		ctxColor: TEXT_PALETTE,
		highlight: HIGHLIGHT_PALETTE,
		ctxHighlight: HIGHLIGHT_PALETTE
	};

	function pickImage() {
		imageInput?.click();
	}

	// Dispatches a context-menu registry action (id) against the current
	// editor — shared by the selection bubble and the table handle bubble.
	// Caret-driven dispatches (the table handle bubble's header toggles,
	// delete-table, merge/split) act through the editor alone and carry no
	// menu anchor: `el`/`href`/`src` stay unset, and every registry `run`
	// that reads them guards on that.
	function runContextAction(id: string) {
		const action = contextMenuRegistry[id];
		if (action?.run && editor) action.run({ editor, type: 'table' });
	}

	function showImageStatus(message: string) {
		imageStatus = message;
		clearTimeout(imageStatusTimer);
		imageStatusTimer = setTimeout(() => (imageStatus = null), 5000);
	}

	async function uploadAndInsert(file: File) {
		if (!editor) return;
		imageUploading = true;
		try {
			await uploadAndInsertImage(editor, file, doUpload, (msg) => showImageStatus(msg));
		} finally {
			imageUploading = false;
		}
	}

	async function onImagePicked() {
		const file = imageInput?.files?.[0];
		imageInput.value = '';
		if (file) await uploadAndInsert(file);
	}

	function parseJsonContent(json: string): JSONContent {
		try {
			return JSON.parse(json) as JSONContent;
		} catch {
			// {} is not a valid ProseMirror doc; fall back to an empty one.
			return { type: 'doc', content: [] };
		}
	}

	function onWindowScrollOrResize() {
		ctx.repositionContextMenu();
		panel.repositionPanels();
		tooltip.hideTip();
	}

	function openFindBar() {
		if (!editor) return;
		find.open(readonly ? wrapEl : (panel.menuTriggers.find ?? null));
	}

	onMount(async () => {
		window.addEventListener('scroll', onWindowScrollOrResize, true);
		window.addEventListener('resize', onWindowScrollOrResize);
		onPointerMove = (e: PointerEvent) => ctx.onWindowPointerMove(e, panel.openPanelEl);
		onPointerDown = (e: PointerEvent) => {
			tooltip.hideTip();
			ctx.onDocPointerDown(e, panel.openPanelEl, panel.openTriggerEl, panel.closeMenu);
		};
		window.addEventListener('pointermove', onPointerMove);
		document.addEventListener('pointerover', tooltip.onDocPointerOver);
		document.addEventListener('focusin', tooltip.onDocFocusIn);
		document.addEventListener('focusout', tooltip.onDocFocusOut);
		document.addEventListener('pointerdown', onPointerDown);

		const [{ Editor }, { createClientExtensions }] = await Promise.all([
			import('@tiptap/core'),
			import('./extensions')
		]);

		if (destroyed || !containerEl) return;

		const extensions = await createClientExtensions({ withSlash: !readonly });

		editor = new Editor({
			element: containerEl,
			extensions,
			contentType: 'json',
			content: initialValue ? parseJsonContent(initialValue) : '',
			editable: !readonly,
			editorProps: {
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
				handleClick: (_view, _pos, event) => {
					if (!readonly || !menus.enabled) return false;
					const t = event.target as HTMLElement;
					const link = t.closest('a');
					const img = t.closest('img');
					const el = (link ?? img) as HTMLElement | null;
					if (el) {
						event.preventDefault();
						ctx.openContextMenu(link ? 'link' : 'image', el);
						return true;
					}
					return false;
				}
			},
			onUpdate: ({ editor }) => onUpdate?.(editor.getMarkdown())
		});

		// Route slash-palette upload failures to this editor's own status UI.
		setSlashErrorHandler(editor, (msg) => showImageStatus(msg));

		editor.on('transaction', ctx.refreshContextMenu);
		editor.on('selectionUpdate', () => (ctx.suppressSelectionMenu = false));
		editor.on('selectionUpdate', ctx.refreshContextMenu);
		if (!readonly) {
			editor.on('transaction', toolbar.refreshToolbar);
			editor.on('selectionUpdate', toolbar.refreshToolbar);
			editor.on('transaction', find.syncFindState);
			editor.on('blur', () => {
				if (
					panel.openMenu === 'ctxColor' ||
					panel.openMenu === 'ctxHighlight' ||
					ctx.contextLinkOpen
				)
					return;
				// ctx.close() (not a raw null): subordinates die with the bubble.
				ctx.close();
				ctx.suppressSelectionMenu = true;
			});
			toolbar.refreshToolbar();
		}

		function editorKeydown(e: KeyboardEvent) {
			if (e.key === 'Escape') {
				// ctx.close() (not a raw null assignment): palettes and the shared
				// link form are subordinates that must die with the bubble.
				ctx.close();
				panel.closeMenu();
			}
			if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f') {
				e.preventDefault();
				openFindBar();
			}
		}
		editorKeydownRef = editorKeydown;
		// Union-typed target loses the mapped `keydown` overload, hence the
		// EventListener casts (same idiom as the pointer listeners below).
		editorKeydownTarget = readonly ? document : containerEl;
		editorKeydownTarget.addEventListener('keydown', editorKeydown as EventListener);

		ready = true;
		const ed = editor;
		// These closures live as long as the host keeps its `editorFns` handle,
		// which can outlast the editor (form unmount, mode swap). A call after
		// teardown must be a silent no-op, not a throw on a destroyed editor.
		const alive = () => !destroyed && !ed.isDestroyed;
		onReady?.({
			getJSON: () => (alive() ? (ed.isEmpty ? '' : JSON.stringify(ed.getJSON())) : ''),
			getMarkdown: () => (alive() ? ed.getMarkdown() : ''),
			setJSON: (json) => {
				if (alive()) ed.commands.setContent(parseJsonContent(json), { emitUpdate: false });
			}
		});
	});

	onDestroy(() => {
		destroyed = true;
		if (editor) setSlashErrorHandler(editor, null);
		clearTimeout(imageStatusTimer);
		ctx.clearHoverTimers();
		if (typeof window !== 'undefined') {
			window.removeEventListener('scroll', onWindowScrollOrResize, true);
			window.removeEventListener('resize', onWindowScrollOrResize);
			if (onPointerMove) window.removeEventListener('pointermove', onPointerMove as EventListener);
			if (onPointerDown)
				document.removeEventListener('pointerdown', onPointerDown as EventListener);
			document.removeEventListener('pointerover', tooltip.onDocPointerOver);
			document.removeEventListener('focusin', tooltip.onDocFocusIn);
			document.removeEventListener('focusout', tooltip.onDocFocusOut);
			if (editorKeydownRef && editorKeydownTarget)
				editorKeydownTarget.removeEventListener('keydown', editorKeydownRef as EventListener);
		}
		tooltip.destroy();
		editor?.destroy();
	});
</script>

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
		<Toolbar {panel} {toolbar} {withEditor} {pickImage} {imageUploading} />

		{#if imageStatus}
			<div class="ed-imgerr" role="status">
				<CircleAlert class="ed-ic-s"></CircleAlert>
				{imageStatus}
			</div>
		{/if}
	{/if}

	{#if ctx.contextMenu && menus.enabled}
		<ContextBubble {ctx} {panel} {readonly} {withEditor} />
	{/if}

	{#if !readonly && menus.enabled}
		<TableHandles getEditor={() => editor} runAction={runContextAction} />
	{/if}

	<!-- Dropdown panels. Fixed-position at the component root: outside the
	     toolbar's horizontal scroller and the card's `overflow-clip`, anchored
	     to their trigger by use:panel. One slot (`panel.openMenu`) — opening one
	     closes any other. -->
	{#if panel.openMenu === 'blockType'}
		<MenuPanel
			{panel}
			id="blockType"
			items={toolbar.blockTypeItems}
			activeKey={toolbar.tb.blockType}
			{withEditor}
		/>
	{/if}
	{#if panel.openMenu === 'align'}
		<MenuPanel
			{panel}
			id="align"
			items={toolbar.alignItems}
			activeKey={toolbar.tb.align}
			{withEditor}
		/>
	{/if}
	{#if panel.openMenu && PALETTES[panel.openMenu]}
		{@const palette = PALETTES[panel.openMenu]!}
		<PalettePanel
			{panel}
			id={panel.openMenu}
			label={palette.label}
			colors={palette.colors}
			current={palette.current()}
			pick={palette.pick}
		/>
	{/if}
	{#if panel.openMenu === 'link'}
		<!-- Toolbar-opened link form: anchored at its trigger like Find/Align,
		     but rendering the SAME shared LinkForm (state lives in ctx). -->
		<div
			class="ed-panel ed-panel--link"
			role="dialog"
			aria-label="Add or edit link"
			tabindex="-1"
			use:panel.panelAction={'link'}
			onkeydown={panel.panelKeys}
		>
			<LinkForm
				{panel}
				bind:linkUrl={ctx.contextLinkUrl}
				bind:linkInput={ctx.contextLinkInput}
				hasLink={toolbar.tb.link}
				href={toolbar.tb.link ? ctx.linkHref : ''}
				{withEditor}
			/>
		</div>
	{/if}
	{#if panel.openMenu === 'find'}
		<FindPanel {panel} {find} {readonly} closeFindBar={find.close} />
	{/if}
	{#if panel.openMenu === 'table'}
		<TableGrid {panel} grid={tableGrid} />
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

	<TooltipOverlay {tooltip} />
</div>
