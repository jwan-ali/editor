<script lang="ts">
	import { onMount, tick, untrack } from 'svelte';
	import { CircleAlert, CircleCheck, Copy } from '@lucide/svelte';
	import { editorMenus } from './editor-menus';
	import { uploadImageFile, type UploadProgress } from './upload';
	import {
		COPY_MARKDOWN_DONE,
		COPY_MARKDOWN_LABEL,
		UPLOAD_NOT_CONFIGURED_MESSAGE
	} from './constants';
	import { copyText, COPY_FLASH_MS } from './clipboard';
	import { createTimeout } from './state/defer';
	import { createEditorShellState } from './state/shell.svelte';
	import { markPlatformReady } from './state/toolbar.svelte';
	import { MOUNT_WAIT_FRAMES } from './placement';
	import { createUploadState } from './state/upload.svelte';
	import type { EditorFns } from './types';
	import { attachDocListeners } from './doc-listeners';
	import { wireEditorInstance, type EditorInstance } from './mount-editor';
	import Toolbar from './components/Toolbar.svelte';
	import TableHandles from './components/TableHandles.svelte';
	import ContextBubble from './components/ContextBubble.svelte';
	import TooltipOverlay from './components/TooltipOverlay.svelte';
	import PanelSwitch from './components/PanelSwitch.svelte';
	// `tokens.css` reaches this component through the `editor.css` barrel
	// (first, so a module can never win a cascade against a token it reads).
	// `SlashCommandList.svelte` imports it directly because the body-portalled
	// popup must not pull in the chrome — this component is not that case.
	import './editor.css';
	import type { HostProps } from './types';

	// Props kept structurally in sync with HostProps in types.ts (the type is
	// split out so hosts can import it without touching the component file).
	//
	// There is deliberately NO `<script module>` here re-exporting those two
	// types. It existed to make `import Editor, { type EditorFns } from
	// './Editor.svelte'` work, and nothing used it: every consumer reads them
	// from the barrel (`index.ts` re-exports them from `./types`), which is the
	// access route the module's own policy tells hosts to use anyway. Two
	// spellings of one type on a file the barrel already re-exports is the
	// ambiguity this module spends its fences removing — and the comment on the
	// old block was already wrong about its own purpose, claiming an alias the
	// instance script did not use.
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

	// HostProps sync is structural: the destructure's `: HostProps`
	// annotation surfaces drift at svelte-check time. See docs/editor.md.
	const mountReadonly = untrack(() => readonly);
	const mountInitialValue = untrack(() => initialValue);

	// Non-nullable until bind:this runs — typed optional so the mount wiring's
	// null path (`!containerEl`) is honest instead of hidden.
	let wrapEl: HTMLDivElement | undefined;
	let containerEl: HTMLDivElement | undefined;

	// Portable upload: no baked-in endpoint. WebLARS hosts pass
	// `uploadUrl={DEFAULT_WEBLARS_UPLOAD_URL}` explicitly (see KbPageForm);
	// a ported consumer must supply `uploadUrl` or `uploadImage` or the
	// upload path warns instead of POSTing to a WebLARS path. The
	// not-configured message routes to the status UI through
	// uploadAndInsertImage's onError in BOTH consumers (shell + slash), so
	// no direct status write is needed here. The session signal aborts the
	// built-in fetch on teardown; a custom `uploadImage` may ignore it
	// (its late result is still dropped silently by uploadAndInsertImage).
	// The third argument is the PROGRESS channel, and passing it is what selects
	// the XHR transport inside `uploadImageFile` — `fetch` cannot report outgoing
	// progress, so "show a bar" and "use XHR" are the same request. Omitting it
	// runs the `fetch` path unchanged, which is why a host that does not care
	// pays nothing for the capability.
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
	// The `EditorFns` handoff, retained so the READONLY copy control below can
	// read the document. It is not mirrored state: `getMarkdown` is a live read
	// of the instance, and holding the functions is the only thing the control
	// needs — re-deriving the markdown path here would be a second serialization
	// route with its own idea of the format.
	//
	// `$state.raw`: replaced once, on `onReady`, and read imperatively by a click
	// handler. A deep proxy over an object of closures buys nothing, and the
	// functions close over the editor's ProseMirror view.
	let editorFns: EditorFns | null = $state.raw(null);
	// The copy control's confirmation, and the timer that retires it. Owned here
	// rather than in the upload status row because it is a DIFFERENT row with a
	// different lifetime: this one appears in readonly, where there is no toolbar
	// and no upload state at all. `createTimeout` so teardown can latch it — the
	// `void promise → .catch` pair below is the module's rule for a fire-and-forget
	// whose rejection would otherwise be unhandled.
	const copyFlash = createTimeout();
	let copyStatus = $state<string | null>(null);
	/**
	 * Copy the article as markdown, and say so.
	 *
	 * The button's own name is the ACTION ("Copy article as Markdown") and the row
	 * is the OUTCOME, so the two never fight over one string: a screen reader
	 * hears the button and then the confirmation, and a sighted user sees the
	 * label flip to a check for a moment.
	 *
	 * A failure is not reported here. `copyText` resolves to a boolean and the
	 * only way it is false is a denied clipboard permission, for which there is no
	 * status row in readonly and no host callback to route it to — and a message
	 * that named a permission the reader may not know they denied would be worse
	 * than silence. The button simply does not confirm, which is the honest
	 * signal that nothing was copied.
	 */
	async function copyArticleMarkdown() {
		const fns = editorFns;
		if (!fns) return;
		const markdown = fns.getMarkdown();
		if (!markdown) return;
		copyFlash.clear();
		copyStatus = null;
		if (!(await copyText(markdown, document.body))) return;
		copyStatus = COPY_MARKDOWN_DONE;
		copyFlash.set(() => {
			copyStatus = null;
		}, COPY_FLASH_MS);
	}
	// Retry seam: the template's Retry button re-runs the mount without a
	// full page reload (which would lose unsaved host form state). Assigned
	// inside onMount where `cancelled` lives; defaults to a no-op so the
	// button (only rendered on load failure) never fires before mount.
	let retryMount: () => void = () => {};
	// Internal state, not a host prop — surfaces a failed tiptap chunk load
	// instead of spinning the skeleton forever.
	// The instance binding is state because `ready` below is `$derived` from it
	// and the template reads both; it is `$state.raw` because a deep proxy would
	// recurse into ProseMirror's circular document/view graph. (It was once
	// reactive for the slash-upload `$effect`, which re-ran on every prop change
	// with an equivalent closure and whose dep list was wrong in both
	// directions — `void uploadUrl` over-broad, `untrack(doUpload)` dropping a
	// real dependency. That effect is gone; see the note by its replacement
	// below.)
	let instance: EditorInstance | null = $state.raw(null);
	let toolbarEl: HTMLDivElement | null = $state(null);
	let toolbarHeight = $state(0);
	// Derived (not mirrored state): `ready` is exactly "the async mount
	// resolved", which is the same moment `instance` is set.
	let ready = $derived(instance !== null);

	// Single normalization of the optional prop — the shell opts and the
	// `--ed-header-h` CSS var read the same derived value and cannot drift.
	// Declared before the shell: the shell's getHeaderHeight closes over it
	// lazily, and an eager read before init would hit a TDZ throw. Clamped:
	// negative/NaN chrome heights would push the toolbar off-screen.
	const chromeHeight = $derived(
		Number.isFinite(headerHeight ?? 0) ? Math.max(0, headerHeight ?? 0) : 0
	);

	// One shell holds panel + toolbar + find + bubble + tooltip + tableGrid,
	// palette map and shared editor actions. Only the DOM bindings and the
	// mount lifecycle stay here — everything else is runes state wired
	// entirely via hooks (no $effect watching openMenu). See shell.svelte.ts.
	// Stable getters (not inline per-render closures) for the template +
	// mount wiring so child props don't churn every render.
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
	// Does the document still have content BELOW the fold?
	//
	// The editor caps its own scroller to the space under the sticky chrome, so a
	// long article is scrollable inside a box that looks like it ends — and on a
	// page with no other cue, "the article stops here" is a real reading. The
	// `.ed-scrollmore` hint is the smallest thing that says otherwise, and it is
	// the module's to own: the clamp is `contentMaxHeight`, a prop this editor
	// interprets, and a host that renders the fade itself would have to re-derive
	// the same "is there more below" question against a scroller it does not know
	// the height of.
	//
	// A scroll LISTENER rather than a ResizeObserver on the content: the question
	// flips on the container's own `scrollTop` reaching its end, and a resize of
	// the content only matters because it can change that. Both are covered by
	// reading the two numbers after either fires.
	//
	// Read-only: it never writes to the scroller, so it cannot fight the find
	// bar's `scrollToCurrentMatch` or a user dragging the scrollbar. jsdom reports
	// every dimension as 0, which is why the guard is `> 1` rather than `> 0` — a
	// zero-height scroller would otherwise report "there is more below" forever.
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
		// and `doc-listeners.test.ts` fences the alternative, which is how the
		// first version of this was caught. The options object is then written
		// once: `passive` and the signal cannot drift apart across an add and a
		// remove, and a hand-written pair is a place for them to.
		const listeners = new AbortController();
		el.addEventListener('scroll', measure, { passive: true, signal: listeners.signal });
		// `contentMaxHeight` is a prop and the content is the user's, so both can
		// change the answer while nothing is scrolling. `ResizeObserver` on the
		// CONTENT is the one that catches an edit; the container's own observer
		// would not fire when the box changes size without its content doing so.
		let ro: ResizeObserver | null = null;
		if (typeof ResizeObserver !== 'undefined') {
			ro = new ResizeObserver(measure);
			ro.observe(el);
			if (el.firstElementChild) ro.observe(el.firstElementChild);
		}
		return () => {
			listeners.abort();
			ro?.disconnect();
			ro = null;
		};
	});

	$effect(() => {
		const el = toolbarEl;
		if (!el) return;
		const measure = () => {
			toolbarHeight = el.getBoundingClientRect().height;
		};
		measure();
		if (typeof ResizeObserver === 'undefined') return;
		const observer = new ResizeObserver(measure);
		observer.observe(el);
		return () => observer.disconnect();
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
		const surface = containerEl?.querySelector<HTMLElement>('.tiptap');
		(surface ?? wrapEl)?.focus();
	}

	// Fire-and-forget focus reclaim. The trailing `.catch` is not redundant with
	// the `void`: `focusEditorSurface` awaits `tick()`, which rejects when any
	// `$effect` throws, and an unhandled rejection is a console error on a
	// button press that otherwise has nothing to report — there is no status row
	// for a failed focus reclaim. Same contract as the sibling
	// `uploadAndInsertFiles(files).catch(() => {})` below.
	function reclaimFocus() {
		void focusEditorSurface().catch(() => {});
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

	// The slash palette's upload handler is registered once, by
	// `mount-editor.ts`, from `deps.uploadImage` — which is
	// `(file, signal) => doUpload(file, signal)`. That closure dereferences
	// `doUpload` at CALL time, so a later `uploadUrl` / `uploadImage` swap is
	// already honored without re-registering. An `$effect` here used to
	// re-apply it on every prop change; it re-ran with an equivalent closure
	// and its dep list was wrong in both directions (`void uploadUrl`
	// over-broad, `untrack(doUpload)` dropping a real dependency).

	// Mount snapshot for the dev-only guard below: `readonly`/`initialValue`
	// are read once at mount (editable flag, keydown target, edit-only wiring;
	// initial document). untrack reads the props' current values outside any
	// reactive context — the named idiom for what a closure indirection used
	// to do by hand. The guard is dev-only: in production the prop change
	// stays a silent no-op (documented on HostProps).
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
				'Editor: `readonly` is read once at mount (instance, keydown target, shell state). Changing it after mount has no effect — remount with `{#key readonly}` instead. See docs/editor.md.'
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
					// `.catch` here rather than inside `uploadAndInsertFiles`:
					// this is the paste/drop path, it fires on every image paste,
					// and `void promise` with no handler is an unhandled-rejection
					// seam — a future edit inside that function's `try` would
					// silently turn a paste into an unhandled rejection instead
					// of a status row.
					void uploadState.uploadAndInsertFiles(files).catch(() => {});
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
			controls stay visible while the document scrolls beneath them.
			`top` comes from --ed-header-h (stacked sticky chrome; WebLARS passes
			112 on edit pages = NavHeader 56 + form bar 56, 56 on the view page,
			portable default 0). Needs an opaque
			background to cover content scrolling beneath, and self-rounded top
			corners because the editor card drops `overflow-clip` (it would
			break the stickiness).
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

		<!-- The KIND is part of the `{#if}`, not just read inside it. `role` is a
		     live-region SELECTOR, and this node persists while a message is on
		     screen: a success following a failure mutated `role` in place from
		     `alert` to `status`, which detaches and re-attaches the live-region
		     identity mid-announcement — the same "announced unreliably" hazard the
		     module's other live regions avoid by keying the block on the
		     announcement's own value (the slash palette's empty state, the find
		     bar's count). Keying here forces the re-mount `role="alert"` semantics
		     assume. -->
		{#if uploadState.imageStatus}
			{@const isSuccess = uploadState.imageStatusKind === 'success'}
			{#key isSuccess}
				<div
					class="ed-imgstatus"
					class:ed-imgok={isSuccess}
					role={isSuccess ? 'status' : 'alert'}
					aria-atomic="true"
					onfocusin={() => uploadState.pauseStatusExpiry()}
					onfocusout={() => uploadState.resumeStatusExpiry()}
				>
					{#if isSuccess}
						<CircleCheck class="ed-ic-s" aria-hidden="true"></CircleCheck>
					{:else}
						<CircleAlert class="ed-ic-s" aria-hidden="true"></CircleAlert>
					{/if}
					<span class="ed-grow">{uploadState.imageStatus}</span>
					<!-- The progress bar, and the two ways it is INDETERMINATE.
					     `uploadProgressKnown` is false when the browser will not
					     report a total — which is what most engines do for a
					     `FormData` body, and is why the bar is a moving sheen rather
					     than a percentage there. Both forms are the same element
					     with a different class, so the announcement (below) and the
					     shape cannot disagree about which is showing.

					     `role="progressbar"` with the ARIA value attributes, because
					     a plain styled div is a rectangle to a screen reader. The
					     INDETERMINATE form deliberately omits `aria-valuenow`: a
					     progressbar with no value is "indeterminate" by definition,
					     and reporting 0% for an upload already under way would be a
					     lie in the one place the user cannot see the sheen. -->
					{#if uploadState.uploadPercent !== null}
						<span
							class="ed-imgbar"
							role="progressbar"
							aria-label="Image upload progress"
							aria-valuemin="0"
							aria-valuemax="100"
							aria-valuenow={uploadState.uploadPercent}
						>
							<span class="ed-imgbar-fill" style:width="{uploadState.uploadPercent}%"></span>
						</span>
					{:else if uploadState.imageUploading}
						<span
							class="ed-imgbar ed-imgbar--indeterminate"
							role="progressbar"
							aria-label="Image upload in progress"
						>
							<span class="ed-imgbar-fill"></span>
						</span>
					{/if}
					{#if uploadState.canCancelUpload}
						<button
							type="button"
							class="ed-btn ed-btn--xs ed-btn--outline"
							onclick={cancelImageUpload}
						>
							Cancel
						</button>
					{/if}
					{#if uploadState.canRetryUpload}
						<button
							type="button"
							class="ed-btn ed-btn--xs ed-btn--outline"
							onclick={retryImageUpload}
						>
							Retry
						</button>
					{/if}
					<button
						type="button"
						class="ed-btn ed-btn--xs ed-btn--outline"
						aria-label={isSuccess ? 'Dismiss upload confirmation' : 'Dismiss upload error'}
						onclick={dismissImageStatus}
					>
						Dismiss
					</button>
				</div>
			{/key}
		{/if}
	{/if}

	{#if mountReadonly && ready}
		<!-- The READONLY affordances. A view page has no toolbar and no bubble
		     unless the pointer is over a link, so "get the document out of this
		     page" had no route at all — and for a knowledge-base article that is
		     the one thing a reader usually wants.

		     A single control rather than a set: every other action on a view page
		     belongs to the HOST (print, share, related links), and the module has
		     no way to know what they are. Copying the document is the one action
		     that is self-evidently the editor's, because the module is what holds
		     the document and what owns its markdown representation
		     (`EditorFns.getMarkdown` is on the public surface).

		     The live region is ALWAYS MOUNTED and only its body is conditional —
		     the module's rule, and the reason a copy confirmation is announced at
		     all. It is a SIBLING of the button rather than a child, because a
		     region inside a `role="toolbar"`-shaped row would be announced as part
		     of that row rather than on its own change. -->
		<div class="ed-viewbar">
			<button
				type="button"
				class="ed-btn ed-btn--sm ed-btn--outline"
				aria-label={copyStatus ? COPY_MARKDOWN_DONE : COPY_MARKDOWN_LABEL}
				onclick={() => void copyArticleMarkdown().catch(() => {})}
			>
				{#if copyStatus}
					<CircleCheck class="ed-ic-s" aria-hidden="true"></CircleCheck>
				{:else}
					<Copy class="ed-ic-s" aria-hidden="true"></Copy>
				{/if}
				{COPY_MARKDOWN_LABEL}
			</button>
			<span class="ed-sr-only" role="status" aria-atomic="true">{copyStatus ?? ''}</span>
		</div>
	{/if}

	{#if bubble.contextMenu && menus.enabled}
		<!-- `editor` is the same reactive edge `TableHandles` gets below: the
		     bubble's `tableActions` / `headerState` deriveds read the instance,
		     and the plain accessor closure over `$state.raw` is not a tracked
		     dependency. Both surfaces resolve it the same way now. -->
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

	{#if !mountReadonly && menus.enabled && menus.table?.event === 'handle'}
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
	     closes any other. The `MenuId` → component map and every panel's props
	     live in `PanelSwitch`, so this is one element rather than six arms that
	     each re-derived the same answer. -->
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
	     transparent-but-present host left a ~400px dead gap above the skeleton.
	     `class:is-loading` (not `class:hidden` — Svelte's `class:` toggles a
	     class, not the `hidden` attribute, so the UA rule never applied and it
	     resolved only through the host's Tailwind build); the rule lives in
	     editor-chrome.css beside the `min-height` it is protecting.
	     Hidden nodes are still bound via `bind:this`, so `containerEl` is ready
	     when the async imports resolve in `onMount`. -->
	<!-- contentMaxHeight: undefined keeps the CSS viewport clamp; null
	     uncaps the scroller (max-height:none) for hosts without docked
	     chrome; a string sets an explicit cap. Readonly has no scroller and
	     ignores it, so the style stays unset there even when a host passes
	     a cap meant for edit mode. -->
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
	     height-less too, so the skeleton reads as "loading" rather than a
	     blank card there as well). Must live inside .tiptap-wrap so the
	     CSS design tokens cascade to it. -->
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
	     indicator, not a control, and making it a button would imply a scroll it
	     does not perform.

	     It renders while the scroller HAS more below and disappears the moment it
	     does not, which is what makes it informative rather than decorative: a
	     static fade at the bottom of a box that has reached its end is a lie. -->
	{#if hasMoreBelow}
		<div class="ed-scrollmore" aria-hidden="true">
			<span class="ed-scrollmore-label">More below</span>
		</div>
	{/if}

	<!-- Load status lives OUTSIDE the `{:else if !ready}` branch, and the BRANCH
	     is what is conditional. A live region and its text mounting in the same
	     frame announce nothing: the region has to already exist when the text
	     arrives. So the always-mounted span carries a conditional body — the
	     same pattern as `FindPanel`'s `.ed-count` and the slash popup's
	     `.sc-live`, and the module states the rule three separate times after
	     getting it wrong three times. While this was inside the branch, a
	     screen-reader user got no "Loading editor…" at all on a cold tiptap
	     chunk load; the only signal was `aria-busy` on `.tiptap-wrap`, which
	     most AT treats as a wait hint rather than an announcement. Empty (not
	     `&nbsp;`) when ready — the span is `ed-sr-only`, so there is no layout
	     to hold. -->
	<span class="ed-sr-only" role="status" aria-atomic="true"
		>{#if !ready && !loadFailed}Loading editor…{/if}</span
	>

	<TooltipOverlay {tooltip} />
	<span class="ed-sr-only" aria-live="polite" aria-atomic="true">{bubble.liveMessage}</span>
</div>
