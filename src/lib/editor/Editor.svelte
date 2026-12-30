<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import { editorMenus, menusEnableTableHandles, type ActiveMenus } from './menu-config';
	import { uploadImageFileWith, type UploadProgress } from './upload';
	import { createLabels, provideLabels } from './labels-context';
	import {
		CODE_LANG_MENU_CLASS,
		EDITOR_OWNER_ATTR
	} from './constants';
	import { callHostCallback, fireAndForget } from './state/defer';
	import { track } from './state/track';
	import { createEditorShellState } from './state/shell';
	import { createMountOnlyGuard, createSizeCapGuard } from './state/mount-props';
	import { chromeHeightPx, resolveContentCap } from './placement';
	import { createUploadState } from './state/upload.svelte';
	import { createMarkdownOfferState } from './state/markdown-offer.svelte';
	import { followSize } from './state/follow-size';
	import { createMoreBelow } from './state/more-below.svelte';
	import { createFocusReclaim } from './state/focus-reclaim';
	import { watchFieldsetDisabled } from './state/fieldset-disabled';
	import { focusIfIdle, watchFocusWithin } from './state/focus-within';
	import { attachDocListeners } from './doc-listeners';
	import { wireEditorInstance } from './mount-editor';
	import { createEditorMount } from './state/editor-mount.svelte';
	import { contributeFormValue } from './state/form-value';
	import Toolbar from './components/Toolbar.svelte';
	import LoadStatus from './components/LoadStatus.svelte';
	import ImageStatusRow from './components/ImageStatusRow.svelte';
	import MarkdownOffer from './components/MarkdownOffer.svelte';
	import TableHandles from './components/TableHandles.svelte';
	import TableCellHandle from './components/TableCellHandle.svelte';
	import ContextBubble from './components/ContextBubble.svelte';
	import TooltipOverlay from './components/TooltipOverlay.svelte';
	import PanelSwitch from './components/PanelSwitch.svelte';
	import LiveRegion from './components/LiveRegion.svelte';
	// First, so that no rule wins against a token it reads. Imported from JS and not from
	// `editor.css`: `SlashCommandList.svelte` needs it too, and only two JS imports are emitted
	// once.
	import './tokens.css';
	import './editor.css';
	import type { EditorProps } from './types';

	// Read as `props.x`, so that every read is live. No type exports from here: see
	// docs/details/editor-public-surface.md.
	const props: EditorProps = $props();
	const readonly = $derived(props.readonly ?? false);
	const labels = $derived(props.labels);

	const mountInitialValue = untrack(() => props.initialValue ?? '');
	let autofocusPending = untrack(() => props.autofocus ?? false);

	const dataAttributes = $derived(
		Object.fromEntries(Object.entries(props).filter(([key]) => key.startsWith('data-')))
	);

	// `$state`, so that an effect reading one runs again when `bind:this` writes it.
	let wrapEl = $state<HTMLDivElement | undefined>();
	let containerEl = $state<HTMLDivElement | undefined>();
	let tableHandles = $state<ReturnType<typeof TableHandles> | undefined>();

	// The wording, read at each use so that a new `labels` object shows.
	const wording = createLabels(() => labels);
	const { names, messages } = wording;
	provideLabels(wording);

	// `uploadUrl` or `uploadImage`; without either there are no image controls. The session's
	// signal ends an upload with the editor. See docs/details/editor-upload.md.
	const doUpload = $derived(
		props.uploadImage ??
			((file: File, signal?: AbortSignal, onProgress?: (p: UploadProgress) => void) =>
				uploadImageFileWith(
					file,
					props.uploadUrl ?? '',
					{ signal, onProgress, maxBytes: props.maxImageBytes },
					messages
				))
	);

	// With neither prop there is nowhere to send a file, so Image is not offered.
	const canUploadImage = $derived(Boolean(props.uploadImage || props.uploadUrl));

	// Per instance and stable over hydration, so two editors on one page share no id.
	const uid = $props.id();
	const tabExitHintId = $derived(`${uid}-tabexit`);
	let tabStuck = $state(false);
	const shortcutsHintId = $derived(`${uid}-shortcuts`);
	// A refused document: the editing controls go, as in readonly.
	let contentLocked = $state(false);
	const viewOnly = $derived(readonly || contentLocked);
	// A surrounding `<fieldset disabled>` counts as the `disabled` prop: see the watcher.
	let probeEl = $state<HTMLInputElement | undefined>();
	let fieldsetDisabled = $state(false);
	const isDisabled = $derived((props.disabled ?? false) || fieldsetDisabled);
	$effect(() => {
		const el = probeEl;
		if (el) return watchFieldsetDisabled(el, (value) => (fieldsetDisabled = value));
	});
	// The menus portalled to the body. Only the focused editor has a slash menu open; the
	// code-language menu names the editor it belongs to.
	const ownsPortal = (node: Element) => {
		if (node.closest('.sc-pop-wrap')) return true;
		const menu = node.closest(`.${CODE_LANG_MENU_CLASS}`);
		const owner = menu?.getAttribute(EDITOR_OWNER_ATTR);
		return !!owner && owner === instance?.editor.view.dom.getAttribute(EDITOR_OWNER_ATTR);
	};
	$effect(() => {
		const el = wrapEl;
		if (!el) return;
		return untrack(() =>
			watchFocusWithin(el, {
				owns: ownsPortal,
				// `untrack`: focus can move while an effect runs, which must not subscribe.
				onEnter: () =>
					untrack(() => {
						const current = instance;
						if (current) callHostCallback('onfocus handler', () => props.onfocus?.(current.handle));
						return current !== null;
					}),
				onLeave: () =>
					untrack(() => {
						const current = instance;
						if (!current) return;
						current.flush();
						callHostCallback('onblur handler', () => props.onblur?.(current.handle));
					})
			})
		);
	});
	// Disabled opens nothing: hover, press, context key and table handles all gate on this.
	const activeMenus = $derived.by((): ActiveMenus => {
		const menus = props.menus ?? editorMenus;
		// The same object unless something is added: its identity is what the actions are cached by.
		if (!props.actions?.length && !isDisabled) return menus;
		return { ...menus, hostActions: props.actions, enabled: menus.enabled && !isDisabled };
	});
	let toolbarEl: HTMLDivElement | null = $state(null);
	let toolbarHeight = $state(0);
	// For the CSS variable. The shell gets the raw prop and clamps it itself.
	const chromeHeight = $derived(chromeHeightPx(props.headerHeight));

	// The shell holds every store. The DOM bindings and the mount stay here.
	const getEditor = () => mount.instance?.editor ?? null;
	const getContainerEl = () => containerEl;
	const getWrapEl = () => wrapEl;
	const shell = createEditorShellState({
		getEditor,
		getReadonly: () => readonly,
		getMenus: () => activeMenus,
		getHeaderHeight: () => props.headerHeight ?? 0,
		getContainerEl,
		getWrapEl,
		onFindOpen: (open) => props.onfindopenchange?.(open),
		getLabels: () => labels,
		messages
	});

	const { panel, toolbar, find, bubble, caretTick, tooltip, tableGrid, actions, palettes } = shell;
	const withEditor = actions.withEditor;
	const runContextAction = actions.runContextAction;

	const uploadState = createUploadState({
		getEditor,
		// Read at the call, so that a changed `uploadUrl` counts for the next upload.
		doUpload: (file, signal, onProgress) => doUpload(file, signal, onProgress),
		canUpload: () => canUploadImage,
		onUploadingChange: (uploading) =>
			callHostCallback('onuploadingchange handler', () => props.onuploadingchange?.(uploading)),
		getMaxBytes: () => props.maxImageBytes,
		getWrapEl,
		messages
	});
	const markdownOffer = createMarkdownOfferState({ names });
	/** The attributes on the editing surface. `sync` re-applies them on any change. */
	const surface = $derived({
		id: props.id,
		ariaLabel: props['aria-label'],
		ariaLabelledby: props['aria-labelledby'],
		ariaDescribedby: props['aria-describedby'],
		ariaInvalid: props['aria-invalid'],
		required: props.required ?? false,
		tabExitHintId,
		shortcutsHintId
	});
	const hints = $derived({
		placeholder: props.placeholder,
		emptyDocument: labels?.emptyDocument
	});

	const mount = createEditorMount({
		wire: (isAlive) => {
			contentLocked = false;
			return wireEditorInstance({
				initialValue: mountInitialValue,
				getReadonly: () => readonly,
				getDisabled: () => isDisabled,
				getHints: () => hints,
				messages,
				getLabelsContext: () => wording,
				getSurface: () => surface,
				// Deferred: a removed editor blurs while Svelte is updating, where a write throws.
				onTabStuck: (stuck) => queueMicrotask(() => (tabStuck = stuck)),
				getMenus: () => activeMenus,
				getSlashCommands: () => props.slashCommands,
				canUploadImage: () => canUploadImage,
				containerEl,
				wrapEl,
				focusTableHandle: () => tableHandles?.focusCaretHandle() ?? false,
				panel,
				bubble,
				toolbar,
				find,
				uploads: uploadState,
				markdownOffer,
				isAlive,
				// The callbacks are read per event, so a host can swap one after mount.
				getOnChange: () => props.onchange,
				getChangeDebounceMs: () => props.changeDebounceMs ?? 0,
				onReady: (handle) => props.onready?.(handle),
				getOnContentError: () => props.oncontenterror,
				onLockChange: (locked) => (contentLocked = locked)
			});
		},
		onMounted: (mounted) => {
			// Only now can the toolbar read the editor.
			if (!readonly) toolbar.refreshToolbar();
			if (!autofocusPending) return;
			autofocusPending = false;
			focusIfIdle(wrapEl, mounted.handle.focus);
		}
	});
	const instance = $derived(mount.instance);
	const ready = $derived(mount.state === 'ready');

	// Returns the caret to the document, optionally waiting out the async mount. It
	// reads the mount's epoch to know whether the attempt it waits on is still the live one.
	const focusReclaim = createFocusReclaim({
		getMountState: () => mount.state,
		getEpoch: () => mount.epoch,
		getEditor
	});

	// A cap the browser could not use is refused here and reported below: passed on, it would
	// remove the minimum height too. Declared ABOVE its readers, because an effect may run during
	// init.
	const contentCapResolution = $derived(resolveContentCap(props.contentMaxHeight));
	const contentCap = $derived(contentCapResolution.cap);

	// The "more below" hint. After `contentCap`, which its effects read.
	const moreBelow = createMoreBelow({
		// Read inside the store's effect, so it re-arms when the element changes — which
		// only works because the binding is `$state`.
		getContainer: () => containerEl,
		isReady: () => ready,
		isReadonly: () => readonly,
		getCap: () => contentCap,
		// From the SHELL, not through `bubble`: the counter is the editor-wide signal.
		getTick: () => caretTick.tick,
		getDoc: () => instance?.editor.state.doc ?? null
	});

	// Whether it is open, and not on what: the target is replaced on every keystroke. See
	// docs/details/editor-bubbles.md §"One gate for the bubble's surface".
	const bubbleOpen = $derived(bubble.current !== null);

	$effect(() => {
		if (!activeMenus.enabled && bubbleOpen) bubble.close();
	});

	$effect(() => {
		if (toolbarEl) return followSize(toolbarEl, ({ height }) => (toolbarHeight = height));
	});

	$effect(() => uploadState.reportUploading());

	// Floated: the picker can reject, and the toolbar expects no promise.
	const pickImage = () => fireAndForget(uploadState.pickImage());

	function retryEditorLoad() {
		fireAndForget(mount.start());
		// Floated: `tick()` rejects when an effect throws, which is likely right after a failed
		// load.
		fireAndForget(focusReclaim.focus(true));
	}

	// Warns in DEV when a prop changes that is only read at the mount.
	const mountOnlyGuard = createMountOnlyGuard({
		initialValue: {
			snapshot: mountInitialValue,
			live: () => props.initialValue ?? '',
			message:
				'`initialValue` is read once at mount. Changing it after mount has no effect — drive updates via `EditorHandle.setValue` instead.'
		}
	});
	$effect(() => mountOnlyGuard.check());

	// The mode and the surface's attributes, applied to the live instance.
	$effect(() => {
		track([readonly, isDisabled, surface, hints, messages.editorLabel, labels?.codeBlock]);
		const current = instance;
		untrack(() => current?.sync());
	});

	// `name`: the document joins the data of the form around it.
	$effect(() => {
		if (!wrapEl || !props.name) return;
		return contributeFormValue(wrapEl, () => {
			// The probe is read here because the watcher hears of a fieldset a microtask late.
			if (!props.name || props.disabled || probeEl?.matches(':disabled')) return null;
			// Before the editor exists there is only what the host passed in, unchanged.
			return { name: props.name, value: instance?.handle.getValue() ?? mountInitialValue };
		});
	});

	const warnOfSizeCap = createSizeCapGuard();
	$effect(() => {
		warnOfSizeCap(contentCapResolution.invalid, props.contentMaxHeight);
	});

	onMount(() => {
		toolbar.markPlatformReady();
		// Synchronous part first: the pointer handlers must be live even while
		// the editor's dynamic imports are still loading (teardown unmounts them).
		const detachListeners = attachDocListeners({ panel, bubble, tooltip });

		fireAndForget(mount.start());

		return () => {
			detachListeners();
			// While the editor is still alive, so the host hears `false` before the pending
			// `onchange` that the mount's teardown delivers.
			uploadState.destroy();
			mount.destroy();
			moreBelow.destroy();
			markdownOffer.destroy();
			shell.destroy();
		};
	});
</script>

<!-- `aria-busy` is on the content below: a live region inside a busy element is not announced. -->
<div
	{...dataAttributes}
	bind:this={wrapEl}
	class={[
		'tiptap-wrap',
		readonly ? 'tiptap-view' : 'tiptap-edit',
		props.class,
		isDisabled && 'is-disabled'
	]}
	tabindex="-1"
	style:--ed-header-h={chromeHeight + 'px'}
	style:--ed-toolbar-h={toolbarHeight && !viewOnly ? `${toolbarHeight}px` : undefined}
>
	{#if !viewOnly}
		<!-- Above the part that scrolls, below the host's own sticky header (`--ed-header-h`). -->
		<Toolbar
			{panel}
			{toolbar}
			{withEditor}
			{pickImage}
			{canUploadImage}
			imageUploading={uploadState.imageUploading}
			{ready}
			disabled={isDisabled}
			bind:element={toolbarEl}
		/>

		<ImageStatusRow upload={uploadState} onaction={focusReclaim.reclaim} />
	{/if}

	{#if bubbleOpen}
		<!-- The instance itself, because the bubble has to follow it. See
		     docs/details/editor-focus.md. -->
		<ContextBubble
			{bubble}
			{panel}
			readonly={viewOnly}
			{withEditor}
			editor={instance?.editor ?? null}
			menus={activeMenus}
			{palettes}
		/>
	{/if}

	<!-- The toolbar's panels, at the root so that nothing clips them. -->
	<PanelSwitch
		{panel}
		{toolbar}
		{find}
		{tableGrid}
		{bubble}
		{palettes}
		{withEditor}
		readonly={viewOnly}
	/>

	<!-- Hidden while loading, or its minimum height would leave a gap over the skeleton. By a class,
	     and still bound, so the mount finds it. -->
	<!-- `undefined` keeps the stylesheet's cap, `null` removes it. A read-only editor does not scroll
	     and ignores both. See docs/details/editor-placement.md. -->
	<div
		bind:this={containerEl}
		class={['tiptap-editor', !ready && !readonly && 'is-loading']}
		aria-busy={mount.state === 'loading'}
		style:--ed-editor-min-height={contentCap && contentCap !== 'none'
			? // No `, 400px` fallback. This inline style lands on a node INSIDE
				`min(var(--ed-doc-min-h), ${contentCap})`
			: undefined}
		style:max-height={readonly || contentCap === undefined
			? undefined
			: (contentCap ?? 'none')}
	></div>

	<!-- After the document host too, so Tab from the text goes forward into it. -->
	{#if !viewOnly}
		<MarkdownOffer
			offer={markdownOffer}
			{getContainerEl}
			getToolbarEl={() => toolbarEl}
		/>
	{/if}

	<!-- After the document, so that the keyboard reaches the text before eight row handles. -->
	{#if !viewOnly && menusEnableTableHandles(activeMenus)}
		<TableHandles
			bind:this={tableHandles}
			editor={instance?.editor ?? null}
			menus={activeMenus}
			{getContainerEl}
			announce={shell.announceBand}
		/>
		<!-- The merge/split handle: a sibling surface, not a third band — see its
		     header comment. Mounted under the same gate as the band handles. -->
		<TableCellHandle
			editor={instance?.editor ?? null}
			runAction={runContextAction}
			menus={activeMenus}
			{getContainerEl}
			announce={shell.announceBand}
		/>
	{/if}

	<!-- Inside `.tiptap-wrap`, so that the design tokens reach it. -->
	<LoadStatus {mount} onretry={retryEditorLoad} />

	<!-- Hidden from a screen reader, which reads the document itself. -->
	{#if moreBelow.visible}
		<div class="ed-scrollmore" aria-hidden="true">
			<span class="ed-scrollmore-label">{names.moreBelow}</span>
		</div>
	{/if}

	<TooltipOverlay {tooltip} />
	<!-- `LiveRegion`, the module's one always-mounted polite region. -->
	<LiveRegion message={bubble.liveMessage} />
	<!-- One region per speaker, so that none cuts another off. Not inside the panels: a region that
	     mounts with its text says nothing. -->
	<LiveRegion message={panel.liveMessage} />
	<LiveRegion message={shell.bandLiveMessage} />
	<LiveRegion message={markdownOffer.liveMessage} />

	<!-- The shortcuts nothing else announces, for the surface's description. Only those that
	     open something: an app can turn the menus off. -->
	<span id={shortcutsHintId} hidden
		>{[
			activeMenus.enabled && names.menuShortcutHint,
			menusEnableTableHandles(activeMenus) && names.tableShortcutHint
		]
			.filter(Boolean)
			.join(' ')}</span
	>

	<!-- Asks the browser whether a fieldset disables the editor. Unnamed, so never submitted. -->
	<input type="hidden" bind:this={probeEl} />

	<!-- How to Tab out: the surface's description, and shown once a Tab has been kept. Last, so
	     that it sticks to the bottom edge and paints over `.ed-scrollmore`. -->
	<div class="ed-tabhint">
		<span id={tabExitHintId} hidden={!tabStuck || viewOnly}
			>{names.tabExitHint}</span
		>
	</div>
</div>
