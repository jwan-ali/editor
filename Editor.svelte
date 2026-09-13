<script module lang="ts">
	import type * as EditorTypes from './types';

	// Named exports must live in the module script — instance-script exports
	// are not importable (hosts do `import Editor, { type EditorFns } from …`).
	// (Type-aliased rather than re-exported: the svelte eslint parser
	// false-positives no-import-assign on a bare `export type { … } from`.)
	export type EditorFns = EditorTypes.EditorFns;
	export type HostProps = EditorTypes.HostProps;
</script>

<script lang="ts">
	import { onMount } from 'svelte';
	import { CircleAlert } from '@lucide/svelte';
	import { editorMenus } from './editor-menus';
	import { TEXT_COLORS, HIGHLIGHT_COLORS, IMAGE_UPLOAD_URL } from './constants';
	import { uploadImageFile, uploadAndInsertImage } from './upload';
	import { createPanelState, type MenuId } from './state/panel.svelte';
	import { createToolbarState } from './state/toolbar.svelte';
	import { createFindState } from './state/find.svelte';
	import { createContextMenuState } from './state/context-menu.svelte';
	import { createTooltipState } from './state/tooltip.svelte';
	import { createTableGridState } from './state/table-grid.svelte';
	import { contextMenuRegistry } from './editor-menus';
	import { attachDocListeners } from './doc-listeners';
	import { wireEditorInstance, type EditorInstance } from './mount-editor';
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

	// Props kept structurally in sync with HostProps in types.ts (the type is
	// split out so hosts can import it without touching the component file).
	// (Scoped through EditorTypes — the module script's alias.)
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
	}: EditorTypes.HostProps = $props();

	const doUpload = $derived(uploadImage ?? ((file: File) => uploadImageFile(file, uploadUrl)));

	let wrapEl: HTMLDivElement;
	let containerEl: HTMLDivElement;
	let imageInput: HTMLInputElement;
	// Plain (non-$state): a tiptap instance must not be wrapped in a reactive proxy.
	let ready = $state(false);
	let destroyed = false;
	let instance: EditorInstance | null = null;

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
	const toolbar = createToolbarState(() => instance?.editor ?? null);
	const find = createFindState(
		() => instance?.editor ?? null,
		() => containerEl,
		() => readonly,
		() => panel
	);
	panel.setPanelHooks(find.panelHooks);
	const ctx = createContextMenuState({
		getEditor: () => instance?.editor ?? null,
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
		() => instance?.editor ?? null,
		panel.closeMenu,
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

	function withEditor(fn: (editor: import('@tiptap/core').Editor) => void) {
		const editor = instance?.editor;
		if (editor) fn(editor);
	}

	function applyColor(hex: string | null) {
		panel.closeMenu();
		withEditor((editor) => {
			const chain = editor.chain().focus();
			if (hex) chain.setColor(hex).run();
			else chain.unsetColor().run();
		});
	}

	function applyHighlight(hex: string | null) {
		panel.closeMenu();
		withEditor((editor) => {
			const chain = editor.chain().focus();
			if (hex) chain.toggleHighlight({ color: hex }).run();
			else chain.unsetHighlight().run();
		});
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
		const editor = instance?.editor;
		if (action?.run && editor) action.run({ editor, type: 'table' });
	}

	function showImageStatus(message: string) {
		imageStatus = message;
		clearTimeout(imageStatusTimer);
		imageStatusTimer = setTimeout(() => (imageStatus = null), 5000);
	}

	// Upload glue owned here (spinner + status UI); the paste/drop/toolbar
	// paths call this via the mount wiring's onImageFile callback.
	async function uploadAndInsert(file: File) {
		const editor = instance?.editor;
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

	onMount(() => {
		// Synchronous part first: the pointer handlers must be live even while
		// the editor's dynamic imports are still loading (teardown unmounts them).
		const detachListeners = attachDocListeners({ panel, ctx, tooltip });

		let cancelled = false;

		wireEditorInstance({
			initialValue,
			readonly,
			menus,
			containerEl,
			wrapEl,
			panel,
			ctx,
			toolbar,
			find,
			onImageFile: (file) => void uploadAndInsert(file),
			isAlive: () => !destroyed && !cancelled,
			onUpdate,
			onReady,
			showImageStatus
		}).then((inst) => {
			if (cancelled && inst) {
				inst.teardown();
				return;
			}
			instance = inst;
			ready = inst !== null;
		});

		return () => {
			cancelled = true;
			detachListeners();
			instance?.teardown();
			instance = null;
			clearTimeout(imageStatusTimer);
			ctx.clearHoverTimers();
			tooltip.destroy();
		};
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
		<TableHandles getEditor={() => instance?.editor ?? null} runAction={runContextAction} />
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
