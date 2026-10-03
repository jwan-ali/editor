<script lang="ts">
	import { onMount, tick, untrack } from 'svelte';
	import { CircleAlert } from '@lucide/svelte';
	import { editorMenus, menusEnableTableHandles } from './editor-menus';
	import { uploadImageFile, type UploadProgress } from './upload';
	import { COPY_MARKDOWN_DONE, UPLOAD_NOT_CONFIGURED_MESSAGE } from './constants';
	import { copyText } from './clipboard';
	import { createCopyFlash } from './state/copy-flash.svelte';
	import { fireAndForget } from './state/defer';
	import { createEditorShellState } from './state/shell.svelte';
	import { markPlatformReady } from './state/toolbar.svelte';
	import { MOUNT_WAIT_FRAMES } from './placement';
	import { editorMount, observeSize } from './menu-dom';
	import { focusEditor } from './panel-focus';
	import { createUploadState } from './state/upload.svelte';
	import type { EditorFns } from './types';
	import { attachDocListeners } from './doc-listeners';
	import { wireEditorInstance, type EditorInstance } from './mount-editor';
	import Toolbar from './components/Toolbar.svelte';
	import ImageStatusRow from './components/ImageStatusRow.svelte';
	import TableHandles from './components/TableHandles.svelte';
	import ContextBubble from './components/ContextBubble.svelte';
	import TooltipOverlay from './components/TooltipOverlay.svelte';
	import PanelSwitch from './components/PanelSwitch.svelte';
	import ReadonlyCopyBar from './components/ReadonlyCopyBar.svelte';
	import LiveRegion from './components/LiveRegion.svelte';
	// `tokens.css` reaches this component through the `editor.css` barrel
	// (first, so a module can never win a cascade against a token it reads).
	// `SlashCommandList.svelte` imports it directly instead, because the
	// body-portalled popup must not pull in the chrome — this component is not
	// that case.
	import './editor.css';
	import type { HostProps } from './types';

	// The `: HostProps` annotation below is the structural sync with types.ts —
	// a prop added there and not destructured here surfaces at svelte-check.
	// There is deliberately no `<script module>` re-exporting the two types:
	// every consumer reads them from the barrel. See
	// docs/details/editor-public-surface.md.
	let {
		initialValue = '',
		readonly = false,
		ariaLabel,
		ariaLabelledby,
		onReady,
		onUpdate,
		onFindOpen,
		onContentError,
		uploadImage,
		uploadUrl,
		menus = editorMenus,
		headerHeight,
		contentMaxHeight
	}: HostProps = $props();

	const mountReadonly = untrack(() => readonly);
	const mountInitialValue = untrack(() => initialValue);

	// Typed optional so the mount wiring's null path (`!containerEl`) is honest
	// instead of hidden; `bind:this` fills them.
	let wrapEl: HTMLDivElement | undefined;
	let containerEl: HTMLDivElement | undefined;

	// Portable upload: no baked-in endpoint. A host supplies `uploadUrl` or
	// `uploadImage`, and the third argument selects the XHR transport (fetch
	// cannot report progress). The not-configured message routes to the status
	// UI through `uploadAndInsertImage`'s onError in BOTH consumers, so no direct
	// status write is needed here; the session signal aborts the built-in fetch
	// on teardown. See docs/details/editor-upload.md.
	const doUpload = $derived(
		uploadImage ??
			((file: File, signal?: AbortSignal, onProgress?: (p: UploadProgress) => void) => {
				const url = uploadUrl;
				if (signal?.aborted) {
					return Promise.resolve({ error: '' });
				}
				if (!url) {
					return Promise.resolve({ error: UPLOAD_NOT_CONFIGURED_MESSAGE });
				}
				return uploadImageFile(file, url, signal, onProgress);
			})
	);

	let loadFailed = $state(false);
	// The `EditorFns` handoff, retained so the readonly copy control can read
	// the document. `getMarkdown` is a live read of the instance; re-deriving the
	// markdown path here would be a second serialization route. `$state.raw`:
	// replaced once, on `onReady`, and read imperatively by a click handler — a
	// deep proxy over an object of closures buys nothing and the functions close
	// over the ProseMirror view.
	let editorFns: EditorFns | null = $state.raw(null);
	// Owned here rather than in the upload status row because it is a DIFFERENT
	// row with a different lifetime: this one appears in readonly, where there is
	// no toolbar and no upload state at all. `valueFor('copy')` rather than
	// reading the value and comparing nothing — the store owns the ownership
	// test. See docs/details/editor-bubbles.md.
	const copyFlash = createCopyFlash<string>();
	const copyStatus = $derived(copyFlash.valueFor('copy'));
	/**
	 * Copy the article as markdown, and say so.
	 *
	 * The button's name is the ACTION and the row is the OUTCOME, so the two never
	 * fight over one string.
	 *
	 * A failure is not reported here. `copyText` resolves false only for a denied
	 * clipboard permission, for which readonly has no status row and no host
	 * callback to route to — and naming a permission the reader may not know they
	 * denied is worse than silence. The button simply does not confirm, which is
	 * the honest signal that nothing was copied.
	 */
	async function copyArticleMarkdown() {
		const fns = editorFns;
		if (!fns) return;
		const markdown = fns.getMarkdown();
		if (!markdown) return;
		copyFlash.clear();
		// `editorMount(editor)`, never `document.body`: the second argument is
		// where `copyText`'s off-screen fallback textarea mounts, and inside a
		// shadow root the body fallback would sit outside the editor's root. Every
		// `copyText` site passes the same seam. Null-safe — `editorMount` returns
		// null on the server, and this only runs from a click.
		const mount = instance ? editorMount(instance.editor) : null;
		if (!(await copyText(markdown, mount ?? document.body))) return;
		copyFlash.flash('copy', COPY_MARKDOWN_DONE);
	}
	// Retry seam: the template's Retry button re-runs the mount without a full
	// page reload, which would lose unsaved host form state. Assigned inside
	// onMount where `cancelled` lives; a no-op before mount.
	let retryMount: () => void = () => {};
	// The instance binding is state because `ready` below is `$derived` from it
	// and the template reads both; it is `$state.raw` so a deep proxy cannot
	// recurse into ProseMirror's circular document/view graph.
	let instance: EditorInstance | null = $state.raw(null);
	let toolbarEl: HTMLDivElement | null = $state(null);
	let toolbarHeight = $state(0);
	// `ready` is exactly "the async mount resolved", which is the same moment
	// `instance` is set — derived rather than mirrored.
	let ready = $derived(instance !== null);

	// Single normalization of the optional prop, so the shell's opt and the
	// `--ed-header-h` CSS var read the same value. Declared before the shell: its
	// getHeaderHeight closes over it lazily and an eager read would be a TDZ
	// throw. Clamped — negative/NaN chrome heights would push the toolbar
	// off-screen.
	const chromeHeight = $derived(
		Number.isFinite(headerHeight ?? 0) ? Math.max(0, headerHeight ?? 0) : 0
	);

	// One shell holds panel + toolbar + find + bubble + tooltip + tableGrid, the
	// palette map and the shared editor actions. Only the DOM bindings and the
	// mount lifecycle stay here. Stable getters (not inline per-render closures)
	// for the template + mount wiring so child props don't churn every render.
	const getEditor = () => instance?.editor ?? null;
	const getContainerEl = () => containerEl;
	const getWrapEl = () => wrapEl;
	const shell = createEditorShellState({
		getEditor,
		getReadonly: () => mountReadonly,
		getMenus: () => menus,
		getHeaderHeight: () => chromeHeight,
		getContainerEl,
		getWrapEl,
		onFindOpen: (open) => onFindOpen?.(open)
	});

	// Keep short local names used by the mount wiring + template (no API change).
	// (`bubble` — the selection/link/image bubble store — avoids colliding with
	// the dispatch-target `ctx` vocabulary in actions.ts.)
	const { panel, toolbar, find, bubble, tooltip, tableGrid, actions, palettes } = shell;
	const withEditor = actions.withEditor;
	const runContextAction = actions.runContextAction;

	// Upload glue (status line, spinner, picker→insert flow) lives in its own
	// state module — the shell stays props + template + mount. The status
	// timer is owned there; teardown clears it so a late-resolving upload
	// cannot re-arm a timer against the destroyed component.
	const uploadState = createUploadState({
		getEditor,
		// Read the derived at call time (not creation) so a live `uploadUrl`
		// swap is honored by uploads started after the change — and so a swap
		// AFTER an upload started does not retarget the in-flight one, because the
		// progress closure is bound per attempt inside the state.
		doUpload: (file, signal, onProgress) => doUpload(file, signal, onProgress),
		getWrapEl
	});
	// Does the document still have content BELOW the fold? The editor caps its own
	// scroller to the space under the sticky chrome, so "the article stops here"
	// is a real reading; the `.ed-scrollmore` hint is the module's to own because
	// the clamp is a prop it interprets. Read-only, so it cannot fight the find
	// bar's scroll or a user dragging the scrollbar. jsdom reports every
	// dimension as 0, which is why the guard is `> 1` rather than `> 0`. See
	// docs/details/editor-placement.md.
	let hasMoreBelow = $state(false);
	$effect(() => {
		const el = containerEl;
		if (!el || !ready) {
			hasMoreBelow = false;
			return;
		}
		const measure = () => {
			hasMoreBelow = el.scrollHeight - el.clientHeight - el.scrollTop > 1;
		};
		measure();
		// The signal, not a mirrored `removeEventListener` — the module's rule,
		// fenced by `doc-listeners.test.ts`. Writing the options object once is
		// the rest of it: `passive` and the signal cannot drift across an add and
		// a remove.
		const listeners = new AbortController();
		el.addEventListener('scroll', measure, { passive: true, signal: listeners.signal });
		// `extraTargets` is the load-bearing argument: the container's own observer
		// does not fire when the CONTENT grows without the box changing, and
		// `contentMaxHeight` depends on the content. `observeSize` takes the list
		// so the second `observe` cannot be forgotten at a site that watched two
		// nodes for one reason.
		const releaseSize = observeSize(
			el,
			measure,
			el.firstElementChild ? [el.firstElementChild] : []
		);
		return () => {
			listeners.abort();
			releaseSize();
		};
	});

	$effect(() => {
		const el = toolbarEl;
		if (!el) return;
		const measure = () => {
			toolbarHeight = el.getBoundingClientRect().height;
		};
		measure();
		return observeSize(el, measure);
	});

	const pickImage = uploadState.pickImage;
	const showImageStatus = uploadState.showImageStatus;

	async function focusEditorSurface(waitForMount = false) {
		if (waitForMount && typeof requestAnimationFrame === 'function') {
			// The mount is a deferred dynamic import, so the surface may not exist
			// on the frame the caller asks. Spin for a bounded number of frames
			// (MOUNT_WAIT_FRAMES) rather than a wall-clock deadline, and bail the
			// instant `ready`/`loadFailed` flips — a failed chunk load then hands
			// focus back immediately instead of burning the whole budget.
			for (let frame = 0; frame < MOUNT_WAIT_FRAMES && !ready && !loadFailed; frame++) {
				await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
			}
		}
		await tick();
		// `focusEditor(instance?.editor)`, NOT a raw `surface.focus()`: a DOM
		// `.focus()` takes the browser default, which scrolls the caret back into
		// view, and `panel-focus.ts#focusEditor` states that `scrollIntoView: false`
		// is a POLICY — the one place in the module that must not scroll. It also
		// carries the liveness check and the try/catch. See
		// docs/details/editor-focus.md.
		focusEditor(instance?.editor ?? null);
	}

	// Fire-and-forget focus reclaim. The handler is not redundant:
	// `focusEditorSurface` awaits `tick()`, which rejects when any `$effect`
	// throws, and there is no status row to report a failed focus reclaim.
	function reclaimFocus() {
		fireAndForget(focusEditorSurface());
	}

	function retryImageUpload() {
		uploadState.retryUpload();
		reclaimFocus();
	}

	function cancelImageUpload() {
		uploadState.cancelUpload();
		reclaimFocus();
	}

	function dismissImageStatus() {
		uploadState.clearImageStatus();
		reclaimFocus();
	}

	async function retryEditorLoad() {
		retryMount();
		await focusEditorSurface(true);
	}

	// Mount snapshot for the dev-only guard below: `readonly`/`initialValue` are
	// read once at mount (editable flag, keydown target, edit-only wiring; initial
	// document). The guard is dev-only — in production the prop change stays a
	// silent no-op, documented on `HostProps`.
	const mountSnapshot = {
		readonly: mountReadonly,
		initialValue: mountInitialValue
	};
	const warned = { readonly: false, initial: false };
	$effect(() => {
		// Read the props so this effect re-runs when either changes.
		const curReadonly = readonly;
		const curInitial = initialValue;
		if (import.meta.env.DEV && curReadonly !== mountSnapshot.readonly && !warned.readonly) {
			warned.readonly = true;
			console.warn(
				'Editor: `readonly` is read once at mount (instance, keydown target, shell state). Changing it after mount has no effect — remount with `{#key readonly}` instead. See docs/details/editor-public-surface.md.'
			);
		}
		if (import.meta.env.DEV && curInitial !== mountSnapshot.initialValue && !warned.initial) {
			warned.initial = true;
			console.warn(
				'Editor: `initialValue` is read once at mount. Changing it after mount has no effect — drive updates via `EditorFns.setJSON` instead.'
			);
		}
	});

	onMount(() => {
		markPlatformReady();
		// Synchronous part first: the pointer handlers must be live even while
		// the editor's dynamic imports are still loading (teardown unmounts them).
		const detachListeners = attachDocListeners({ panel, bubble, tooltip });

		let cancelled = false;
		let mountEpoch = 0;

		function startMount() {
			const epoch = ++mountEpoch;
			loadFailed = false;
			// Drop a previous instance before re-wiring (retry path): the
			// load-failed state never holds one, but the guard keeps a
			// double-retry from leaking.
			if (instance) {
				instance.teardown();
				instance = null;
			}
			wireEditorInstance({
				initialValue: mountInitialValue,
				readonly: mountReadonly,
				ariaLabel,
				ariaLabelledby,
				getMenus: () => menus,
				containerEl,
				wrapEl,
				panel,
				bubble,
				toolbar,
				find,
				// Live wrappers (not captured values): a host swapping callbacks
				// post-mount takes effect without remounting. onUpdate goes
				// one step further as a getter: presence is evaluated per
				// transaction, so adding a handler from `undefined` later
				// starts serialization without a remount, while an absent
				// handler keeps skipping it entirely.
				onImageFiles: (files) => {
					// `.catch` here rather than inside `uploadAndInsertFiles`: this is the
					// paste/drop path, and a `void promise` with no handler is an
					// unhandled-rejection seam — a future throw inside that function
					// would become a console error instead of a status row.
					fireAndForget(uploadState.uploadAndInsertFiles(files));
				},
				uploadImage: (file, signal, onProgress) => doUpload(file, signal, onProgress),
				isAlive: () => !cancelled && epoch === mountEpoch,
				getOnUpdate: () => (onUpdate ? (markdown) => onUpdate?.(markdown) : undefined),
				onReady: (fns) => {
					editorFns = fns;
					onReady?.(fns);
				},
				showImageStatus: (message) => showImageStatus(message),
				getOnContentError: () => onContentError
			})
				.then((inst) => {
					if (epoch !== mountEpoch) {
						inst?.teardown();
						return;
					}
					if (cancelled && inst) {
						inst.teardown();
						return;
					}
					if (!inst && !cancelled) loadFailed = true;
					instance = inst;
				})
				.catch((err: unknown) => {
					// The dynamic tiptap chunk failed to load (offline import, stale
					// deploy, CDN hiccup). Without this the promise rejects
					// unhandled and the skeleton spins forever.
					if (cancelled || epoch !== mountEpoch) return;
					loadFailed = true;
					console.error('Editor: failed to load the editor bundle.', err);
				});
		}

		retryMount = startMount;
		startMount();

		return () => {
			cancelled = true;
			mountEpoch++;
			retryMount = () => {};
			detachListeners();
			instance?.teardown();
			instance = null;
			uploadState.destroy();
			shell.destroy();
			copyFlash.destroy();
		};
	});
</script>

<div
	bind:this={wrapEl}
	class="tiptap-wrap {mountReadonly ? 'tiptap-view' : 'tiptap-edit'}"
	tabindex="-1"
	style:--ed-header-h={chromeHeight + 'px'}
	style:--ed-toolbar-h={toolbarHeight ? `${toolbarHeight}px` : undefined}
	aria-busy={!ready && !loadFailed}
>
	{#if !mountReadonly}
		<!--
			Sits above the editor's internal scroll area, so the formatting
			controls stay visible while the document scrolls beneath them. `top`
			comes from --ed-header-h (the host's stacked sticky chrome; portable
			default 0). Needs an opaque background to cover content scrolling
			beneath, and self-rounded top corners because the editor card drops
			`overflow-clip` (it would break the stickiness).
		-->
		<Toolbar
			{panel}
			{toolbar}
			{withEditor}
			{pickImage}
			imageUploading={uploadState.imageUploading}
			{ready}
			bind:element={toolbarEl}
		/>

		<ImageStatusRow
			upload={uploadState}
			onRetry={retryImageUpload}
			onCancel={cancelImageUpload}
			onDismiss={dismissImageStatus}
		/>
	{/if}

	{#if mountReadonly && ready}
		<!-- The READONLY affordance. A view page has no toolbar and no bubble
	     unless the pointer is over a link, so "get the document out of this
	     page" had no route at all. A single control rather than a set: every
	     other action on a view page belongs to the HOST (print, share, related
	     links) and the module cannot know what they are. Copying the document is
	     the one action that is self-evidently the editor's — it holds the
	     document and owns its markdown representation. -->
		<ReadonlyCopyBar status={copyStatus} oncopy={() => fireAndForget(copyArticleMarkdown())} />
	{/if}

	{#if bubble.contextMenu && menus.enabled}
		<!-- `editor` is the same reactive edge `TableHandles` gets below: the
	     bubble's `tableActions` / `headerState` deriveds read the instance,
	     and the plain accessor closure over `$state.raw` is not a tracked
	     dependency. See docs/details/editor-focus.md. -->
		<ContextBubble
			{bubble}
			{panel}
			readonly={mountReadonly}
			{withEditor}
			{getEditor}
			editor={instance?.editor ?? null}
			{menus}
		/>
	{/if}

	{#if !mountReadonly && menusEnableTableHandles(menus)}
		<TableHandles
			{getEditor}
			editor={instance?.editor ?? null}
			runAction={runContextAction}
			{menus}
			{getContainerEl}
		/>
	{/if}

	<!-- Dropdown panels. Fixed-position at the component root: outside the
	     toolbar's horizontal scroller and the card's `overflow-clip`, anchored
	     to their trigger by use:panel. One slot (`panel.openMenu`) — opening one
	     closes any other, and the `MenuId` → component map lives in
	     `PanelSwitch`, so a missing panel is a compile error. -->
	<PanelSwitch
		{panel}
		{toolbar}
		{find}
		{tableGrid}
		{bubble}
		{palettes}
		{withEditor}
		readonly={mountReadonly}
	/>

	<!-- Hidden (not just transparent) while the editor JS loads: the editor is
	     the `.tiptap-editor` scroll container with a `min-height`, so a
	     transparent-but-present host left a dead gap above the skeleton.
	     `class:is-loading` (not `class:hidden` — Svelte's `class:` toggles a
	     CLASS, not the `hidden` attribute, so the UA rule never applied and it
	     resolved only through the host's Tailwind build); the rule lives in
	     editor-chrome.css beside the `min-height` it is protecting. Hidden
	     nodes are still bound via `bind:this`, so `containerEl` is ready when
	     the async imports resolve in `onMount`. -->
	<!-- contentMaxHeight: undefined keeps the CSS viewport clamp; null uncaps
	     the scroller (max-height:none) for hosts without docked chrome; a
	     string sets an explicit cap. Readonly has no scroller and ignores it,
	     so the style stays unset there even when a host passes an edit-mode
	     cap. See docs/details/editor-placement.md. -->
	<div
		bind:this={containerEl}
		class="tiptap-editor"
		class:is-loading={!ready && !mountReadonly}
		style:--ed-editor-min-height={contentMaxHeight && contentMaxHeight !== 'none'
			? `min(var(--ed-doc-min-h, 400px), ${contentMaxHeight})`
			: undefined}
		style:max-height={mountReadonly || contentMaxHeight === undefined
			? undefined
			: (contentMaxHeight ?? 'none')}
	></div>

	<!-- Skeleton shown while the editor JS loads (view mode's wrapper is
	     height-less too, so the skeleton reads as "loading" rather than a blank
	     card there as well). Must live inside .tiptap-wrap so the CSS design
	     tokens cascade to it. -->
	{#if loadFailed}
		<div class="ed-loadfail" role="alert">
			<CircleAlert class="ed-ic" aria-hidden="true"></CircleAlert>
			<span>The editor failed to load.</span>
			<button type="button" class="ed-btn ed-btn--sm ed-btn--outline" onclick={retryEditorLoad}>
				Retry
			</button>
		</div>
	{:else if !ready}
		<div class="ed-skel" aria-hidden="true">
			<div class="ed-skel-bar ed-skel-bar--lg ed-w-40"></div>
			<div class="ed-skel-bar ed-w-80"></div>
			<div class="ed-skel-bar ed-w-60"></div>
			<div class="ed-skel-bar ed-w-66"></div>
		</div>
	{/if}

	<!-- The "there is more below" hint. A sibling of the scroller rather than a
	     sticky element inside the wrap, and `aria-hidden` because it is a VISUAL
	     affordance: the same fact is available to a screen reader through the
	     document itself, and announcing "scroll for more" from a region the user
	     did not ask about is noise. It is not focusable either — it is an
	     indicator, not a control, and it renders only while the scroller HAS
	     more below, which is what makes it informative rather than decorative. -->
	{#if hasMoreBelow}
		<div class="ed-scrollmore" aria-hidden="true">
			<span class="ed-scrollmore-label">More below</span>
		</div>
	{/if}

	<!-- Load status lives OUTSIDE the `{:else if !ready}` branch, and the BRANCH
	     is what is conditional. A live region and its text mounting in the same
	     frame announce nothing: the region has to already exist when the text
	     arrives. So the always-mounted span carries a conditional body. Empty
	     (not `&nbsp;`) when ready — the span is `ed-sr-only`, so there is no
	     layout to hold. See docs/details/editor-accessibility.md. -->
	<span class="ed-sr-only" role="status" aria-atomic="true"
		>{#if !ready && !loadFailed}Loading editor…{/if}</span
	>

	<TooltipOverlay {tooltip} />
	<!-- `LiveRegion`, the module's one always-mounted polite region. The two
	     `role="status"` rows above are deliberately NOT this component: a
	     semantic ROLE is what a screen reader keys its announcement cadence off,
	     and `components/a11y.test.ts` pins those spellings. This one is already
	     the explicit `aria-live`/`aria-atomic` form, so it is the exact match. -->
	<LiveRegion message={bubble.liveMessage} />
</div>
