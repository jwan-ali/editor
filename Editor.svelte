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
	import { pickImageFile, uploadImageFile, uploadAndInsertImage } from './upload';
	import { createEditorShellState } from './state/shell.svelte';
	import { isPaletteMenu } from './state/panel.svelte';
	import { attachDocListeners } from './doc-listeners';
	import { wireEditorInstance, type EditorInstance } from './mount-editor';
	import { setSlashUploadHandler } from './slash-command.svelte';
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
		onContentError,
		uploadImage,
		uploadUrl,
		menus = editorMenus,
		headerHeight
	}: EditorTypes.HostProps = $props();

	// Compile-time fence: HostProps is structurally the *actual* $props type
	// (see the `= $props()` above). This assertion stays `never`-checked if
	// someone duplicates HostProps keys inline without updating types.ts — the
	// spread keeps every prop involved in the type so a forgotten key surfaces
	// as an unused-prop diagnostic at the destructure instead of silent drift.
	// The runtime bag is never materialised; only the type matters.
	type _HostProps = EditorTypes.HostProps;
	const _propsSpotCheck: _HostProps = {
		initialValue,
		readonly,
		onReady,
		onUpdate,
		onFindOpen,
		onContentError,
		uploadImage,
		uploadUrl,
		menus,
		headerHeight
	};
	void _propsSpotCheck;

	// Portable upload: no baked-in endpoint. WebLARS hosts pass
	// `uploadUrl={DEFAULT_WEBLARS_UPLOAD_URL}` explicitly (see KbPageForm);
	// a ported consumer must supply `uploadUrl` or `uploadImage` or the
	// upload path warns instead of POSTing to a WebLARS path.
	const doUpload = $derived(
		uploadImage ??
			((file: File) => {
				const url = uploadUrl;
				if (!url) {
					const msg = 'Image upload not configured — provide uploadUrl or uploadImage.';
					showImageStatus(msg);
					return Promise.resolve({ error: msg });
				}
				return uploadImageFile(file, url);
			})
	);

	let wrapEl: HTMLDivElement;
	let containerEl: HTMLDivElement;
	// The instance binding is state so the slash-upload $effect re-runs after
	// the async Editor mounts; the editor itself is $state.raw — a deep proxy
	// would recurse into ProseMirror's circular document/view graph.
	let ready = $state(false);
	let destroyed = false;
	let instance: EditorInstance | null = $state.raw(null);

	// One shell holds panel + toolbar + find + ctx + tooltip + tableGrid,
	// palette map and shared editor actions. Only the DOM bindings and the
	// mount lifecycle stay here — everything else is runes state wired
	// entirely via hooks (no $effect watching openMenu). See shell.svelte.ts.
	const shell = createEditorShellState({
		getEditor: () => instance?.editor ?? null,
		getReadonly: () => readonly,
		getMenus: () => menus,
		getHeaderHeight: () => headerHeight ?? 0,
		getWrapEl: () => wrapEl,
		getContainerEl: () => containerEl,
		onFindOpen: (open) => onFindOpen?.(open)
	});

	// Keep short local names used by the mount wiring + template (no API change).
	const { panel, toolbar, find, ctx, tooltip, tableGrid, actions, palettes } = shell;
	const withEditor = actions.withEditor;
	const runContextAction = actions.runContextAction;

	// Shortcut labels (toolbar + block-type menu) come from the platform-aware
	// default formatter in state/toolbar.svelte.ts; setShortcutFormatter can
	// override it if a host ever needs a different style.

	let imageStatus = $state<string | null>(null);
	let imageStatusTimer: ReturnType<typeof setTimeout> | undefined;
	let imageUploading = $state(false);

	async function pickImage() {
		const file = await pickImageFile('image/*', wrapEl);
		if (file) await uploadAndInsert(file);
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

	// Keep slash palette's upload handler in sync when the host changes
	// uploadUrl / uploadImage after mount. The initial wiring lives in
	// mount-editor; this $effect re-applies `doUpload` on every change
	// without recreating the editor. Track `instance` (now $state.raw) so
	// this runs again after the async mount even if uploadUrl never changed.
	$effect(() => {
		const editor = instance?.editor;
		const handler = doUpload;
		if (editor && !editor.isDestroyed) setSlashUploadHandler(editor, handler);
	});

	// Dev-only guard: `readonly` is read once at mount (editable flag,
	// keydown target, edit-only wiring). Flipping it without remounting
	// does nothing — warn instead of silently ignoring the change.
	const initialReadonly = readonly;
	$effect(() => {
		// Access `readonly` so this effect re-runs when the prop changes.
		const cur = readonly;
		if (cur !== initialReadonly) {
			console.warn(
				'Editor: `readonly` is read once at mount. Changing it after mount has no effect — remount with `{#key readonly}` instead. See docs/editor.md.'
			);
		}
	});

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
			uploadImage: doUpload,
			isAlive: () => !destroyed && !cancelled,
			onUpdate,
			onReady,
			showImageStatus,
			onContentError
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
			find.destroy();
		};
	});
</script>

<div
	bind:this={wrapEl}
	class="tiptap-wrap {readonly ? 'tiptap-view' : 'tiptap-edit'}"
	style:--ed-header-h={(headerHeight ?? 0) + 'px'}
>
	{#if !readonly}
		<!--
			Sits above the editor's internal scroll area, so the formatting
			controls stay visible while the document scrolls beneath them.
			`top` comes from --ed-header-h (host header height; WebLARS passes
			56 for its h-14 top bar, portable default 0). Needs an opaque
			background to cover content scrolling beneath, and self-rounded top
			corners because the editor card drops `overflow-clip` (it would
			break the stickiness).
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
	{#if isPaletteMenu(panel.openMenu)}
		{@const palette = palettes[panel.openMenu]!}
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
