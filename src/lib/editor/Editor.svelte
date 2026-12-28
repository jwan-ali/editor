<script lang="ts">
	import { Button, Skeleton } from '@ja/ui';
	import { DEV } from 'esm-env';
	import { onMount, untrack } from 'svelte';
	import { CircleAlert } from '@lucide/svelte';
	import { editorMenus, menusEnableTableHandles, withHostActions } from './editor-menus';
	import { uploadImageFileWith, type UploadProgress } from './upload';
	import { liveMessages } from './messages';
	import { provideLabels } from './labels-context';
	import {
		BUTTON_PROPS,
		EDITOR_LOAD_FAILED_MESSAGE,
		EDITOR_LOADING_MESSAGE,
		EDITOR_MORE_BELOW_LABEL,
		EDITOR_RETRY_LABEL,
		EDITOR_MENU_SHORTCUT_HINT,
		EDITOR_TABLE_SHORTCUT_HINT,
		EDITOR_TAB_EXIT_HINT,
		UPLOAD_NOT_CONFIGURED_HINT,
		CODE_LANG_MENU_CLASS,
		EDITOR_OWNER_ATTR
	} from './constants';
	import {
		callHostCallback,
		fireAndForget,
		reportDegradation
	} from './state/defer';
	import { track } from './state/track';
	import { createEditorShellState } from './state/shell';
	import {
		assertPropsCovered,
		createMountOnlyGuard
	} from './state/mount-props';
	import { chromeHeightPx, resolveContentCap } from './placement';
	import { observeSize } from './menu-dom';
	import { createUploadState } from './state/upload.svelte';
	import { createMarkdownOfferState } from './state/markdown-offer.svelte';
	import { createRafCoalescer } from './state/raf-coalesce';
	import { createMoreBelow } from './state/more-below.svelte';
	import { createFocusReclaim } from './state/focus-reclaim';
	import { watchFieldsetDisabled } from './state/fieldset-disabled';
	import { focusIfIdle, watchFocusWithin } from './state/focus-within';
	import { attachDocListeners } from './doc-listeners';
	import { wireEditorInstance, type EditorInstance } from './mount-editor';
	import Toolbar from './components/Toolbar.svelte';
	import ImageStatusRow from './components/ImageStatusRow.svelte';
	import MarkdownOffer from './components/MarkdownOffer.svelte';
	import TableHandles from './components/TableHandles.svelte';
	import TableCellHandle from './components/TableCellHandle.svelte';
	import ContextBubble from './components/ContextBubble.svelte';
	import TooltipOverlay from './components/TooltipOverlay.svelte';
	import PanelSwitch from './components/PanelSwitch.svelte';
	import LiveRegion from './components/LiveRegion.svelte';
	// `tokens.css` is imported HERE, as a JS-side import, and BEFORE the
	// barrel — so a module can never win a cascade against a token it reads.
	//
	// **Not from inside `editor.css`.** A CSS-native `@import` is INLINED by
	// the CSS pipeline, while `SlashCommandList.svelte`'s `import '../tokens.css'`
	// is a JS-side import — and the two cannot be deduplicated, so the built
	// client carried the whole token block TWICE: once in the editor's CSS chunk
	// and once in the slash chunk's, and the slash chunk's copy landed AFTER
	// chrome/prose/floating in the document — which breaks the "tokens first"
	// order `editor.css` exists to establish, and ships ~6.5 kB for nothing.
	//
	// Two JS-side imports of the SAME file DO deduplicate, so the token block is
	// emitted once and stays first.
	import './tokens.css';
	import './editor.css';
	import type { EditorProps } from './types';

	// The `: EditorProps` annotation below is HALF a structural sync with types.ts:
	// it checks that every name destructured here exists on the type, not that
	// every prop on the type is destructured here. `EditorProps` is all-optional, so
	// the reverse direction needs the explicit check under the destructure.
	// There is deliberately no `<script module>` re-exporting the two types:
	// every consumer reads them from the barrel. See
	// docs/details/editor-public-surface.md.
	let {
		initialValue = '',
		readonly = false,
		disabled = false,
		id,
		name,
		required = false,
		'aria-describedby': ariaDescribedby,
		'aria-invalid': ariaInvalid,
		class: className,
		'aria-label': ariaLabel,
		'aria-labelledby': ariaLabelledby,
		onready,
		onchange,
		changeDebounceMs = 0,
		onfindopenchange,
		oncontenterror,
		onuploadingchange,
		uploadImage,
		uploadUrl,
		labels,
		menus = editorMenus,
		actions: hostActions,
		slashCommands,
		placeholder,
		maxImageBytes,
		headerHeight,
		contentMaxHeight,
		onfocus,
		onblur,
		autofocus = false,
		...rest
	}: EditorProps = $props();

	// The other half of the `EditorProps` sync: every prop the type declares must be
	// named here. `untrack` because this is a list of NAMES — reading a prop in
	// the component body would otherwise be the `state_referenced_locally` shape.
	// `assertPropsCovered` is the check: a prop added to the type and not named in
	// this object is a compile error at this call.
	assertPropsCovered<EditorProps>(
		untrack(() => ({
			initialValue,
			readonly,
			disabled,
			id,
			name,
			required,
			'aria-describedby': ariaDescribedby,
			'aria-invalid': ariaInvalid,
			class: className,
			'aria-label': ariaLabel,
			'aria-labelledby': ariaLabelledby,
			onready,
			onchange,
			changeDebounceMs,
			onfindopenchange,
			oncontenterror,
			onuploadingchange,
			uploadImage,
			uploadUrl,
			labels,
			menus,
			actions: hostActions,
			slashCommands,
			placeholder,
			maxImageBytes,
			headerHeight,
			contentMaxHeight,
			onfocus,
			onblur,
			autofocus
		}))
	);

	const mountInitialValue = untrack(() => initialValue ?? '');
	let autofocusPending = untrack(() => autofocus);

	const dataAttributes = $derived(
		Object.fromEntries(Object.entries(rest).filter(([key]) => key.startsWith('data-')))
	);

	// Typed optional so the mount wiring's null path (`!containerEl`) is honest
	// instead of hidden; `bind:this` fills them.
	//
	// `$state`, and that is load-bearing rather than stylistic. A `bind:this`
	// assignment WRITES the variable, and behind `$state` that write is a signal
	// write — which is what makes the binding itself the dependency. On a plain
	// `let` there is no signal for the write to invalidate: the compiler emits
	// `non_reactive_update`, and an `$effect` that reads one of these is
	// subscribed to nothing the binding changes, so it runs once on mount and
	// never again. That is
	// currently correct by accident: the two divs are unconditional, so the
	// bindings never change. Making either div conditional must not become a
	// silent re-measure bug.
	let wrapEl = $state<HTMLDivElement | undefined>();
	let containerEl = $state<HTMLDivElement | undefined>();
	let tableHandles = $state<ReturnType<typeof TableHandles> | undefined>();

	// The wording, read at each use so that a new `labels` object shows.
	const messages = liveMessages(() => labels?.messages);
	const labelsContext = { labels: () => labels, messages };
	provideLabels(labelsContext);

	// Portable upload: no baked-in endpoint. A host supplies `uploadUrl` or
	// `uploadImage`, and passing `onProgress` selects the XHR transport (fetch
	// cannot report progress). With neither, `canUploadImage` below takes the
	// Image controls away and refuses pasted files. The session signal aborts the
	// built-in fetch on teardown. See docs/details/editor-upload.md.
	// ONE call: `uploadImageFile` already owns the abort sentinel, the
	// not-configured message and every refusal gate, so restating them here was a
	// second copy of the same contract (and the copy is the one that would rot).
	// `uploadUrl` is read at CALL time, so a live swap is honored by uploads
	// started after it.
	const doUpload = $derived(
		uploadImage ??
			((file: File, signal?: AbortSignal, onProgress?: (p: UploadProgress) => void) =>
				uploadImageFileWith(
					file,
					uploadUrl ?? '',
					{ signal, onProgress, maxBytes: maxImageBytes },
					messages
				))
	);

	// With neither prop there is nowhere to send a file, so Image is not offered.
	const canUploadImage = $derived(Boolean(uploadImage || uploadUrl));

	// The mount's failure as ONE value: `null` is "no failure", and the object
	// carries the message the Retry row shows. Two fields (`mountFailed` beside a
	// detail string) could spell "failed with no reason" — reachable, because the
	// `!inst` path below fails without an error — and the template then rendered a
	// Retry row with no title and no description at all.
	//
	// The visible sentence stays generic (it is announcement text, not a
	// diagnosis), but a host debugging an offline chunk or a stale deploy needs
	// the message itself.
	let mountFailure = $state<{ detail: string } | null>(null);
	// What the Retry row's `title` and description read. `''` is a failure that
	// carries no message — the one "no detail" answer, rather than a second flag.
	const loadErrorDetail = $derived(mountFailure?.detail ?? '');
	// Hydration-stable per-instance id for the detail's node: two editors on one
	// page must not describe their Retry buttons with each other's error.
	const uid = $props.id();
	const loadErrorId = $derived(`${uid}-loaderr`);
	const tabExitHintId = $derived(`${uid}-tabexit`);
	let tabStuck = $state(false);
	const shortcutsHintId = $derived(`${uid}-shortcuts`);
	// Retry seam: the template's Retry button re-runs the mount without a full
	// page reload, which would lose unsaved host form state. Assigned inside
	// onMount where `cancelled` lives; a no-op before mount.
	//
	// `$state`, like `instance` and the two element bindings above: the template
	// reads it through a click handler, so today it would work as a plain `let`
	// — but only because the Retry row cannot render before the assignment has
	// happened. That ordering is a property of the current template, not of the
	// contract, and a future "still loading" row would silently get a no-op.
	let retryMount = $state<() => void>(() => {});
	// The instance binding is state because `ready` below is `$derived` from it
	// and the template reads both; it is `$state.raw` so a deep proxy cannot
	// recurse into ProseMirror's circular document/view graph.
	let instance: EditorInstance | null = $state.raw(null);
	// A refused document: the editing controls go, as in readonly.
	let contentLocked = $state(false);
	const viewOnly = $derived(readonly || contentLocked);
	// A surrounding `<fieldset disabled>` counts as the `disabled` prop: see the watcher.
	let probeEl = $state<HTMLInputElement | undefined>();
	let fieldsetDisabled = $state(false);
	const isDisabled = $derived(disabled || fieldsetDisabled);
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
						if (current) callHostCallback('onfocus handler', () => onfocus?.(current.handle));
						return current !== null;
					}),
				onLeave: () =>
					untrack(() => {
						const current = instance;
						if (!current) return;
						current.flush();
						callHostCallback('onblur handler', () => onblur?.(current.handle));
					})
			})
		);
	});
	// Disabled opens nothing: hover, press, context key and table handles all gate on this.
	const activeMenus = $derived.by(() => {
		const own = hostActions?.length ? withHostActions(menus, hostActions) : menus;
		return isDisabled ? { ...own, enabled: false } : own;
	});
	let toolbarEl: HTMLDivElement | null = $state(null);
	let toolbarHeight = $state(0);
	// One rAF per resize burst rather than one layout read per ResizeObserver
	// callback — the height is a style input, so measuring inside the observer's
	// own frame is the write-then-read inversion `state/raf-coalesce.ts` exists
	// to stop.
	const toolbarSize = createRafCoalescer();
	/**
	 * The mount as ONE value. `instance` wins the derivation, so a stale failure
	 * flag can never claim failure over a live editor.
	 */
	let mountState = $derived<'loading' | 'ready' | 'failed'>(
		instance ? 'ready' : mountFailure ? 'failed' : 'loading'
	);
	// `ready` is exactly "the async mount resolved", which is the same moment
	// `instance` is set — derived rather than mirrored.
	let ready = $derived(mountState === 'ready');

	// The `--ed-header-h` CSS var's value, clamped once here. The shell is handed
	// the RAW prop instead (see `getHeaderHeight` below): it applies the same
	// `chromeHeightPx` clamp to whatever it receives, so passing this derivation
	// would clamp one number twice and give the clamp two enforcement points.
	//
	// Declared before the shell for the CSS var; an eager read of the prop in the
	// shell options would be the `state_referenced_locally` shape.
	const chromeHeight = $derived(chromeHeightPx(headerHeight));

	// One shell holds panel + toolbar + find + bubble + caretTick + tooltip +
	// tableGrid, the palette map and the shared editor actions. Only the DOM
	// bindings and the mount lifecycle stay here. Stable getters (not inline
	// per-render closures) for the template + mount wiring so child props don't
	// churn every render.
	const getEditor = () => instance?.editor ?? null;
	const getContainerEl = () => containerEl;
	const getWrapEl = () => wrapEl;
	const shell = createEditorShellState({
		getEditor,
		getReadonly: () => readonly,
		getMenus: () => activeMenus,
		// The RAW prop: `chromeHeightPx` runs once, in the panel's `headerH`.
		// `?? 0` only satisfies the getter's number type — an invalid value still
		// reaches the clamp, which is what refuses it.
		getHeaderHeight: () => headerHeight ?? 0,
		getContainerEl,
		getWrapEl,
		onFindOpen: (open) => onfindopenchange?.(open),
		getLabels: () => labels,
		messages
	});

	// Keep short local names used by the mount wiring + template (no API change).
	// (`bubble` — the selection/link/image bubble store — avoids colliding with
	// the dispatch-target `ctx` vocabulary in actions.ts.)
	const { panel, toolbar, find, bubble, caretTick, tooltip, tableGrid, actions, palettes } = shell;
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
		getMaxBytes: () => maxImageBytes,
		getWrapEl,
		messages
	});
	const markdownOffer = createMarkdownOfferState({ getLabels: () => labels });
	// The ONE liveness fact for the async mount, at COMPONENT scope so the mount
	// wiring and `focusReclaim` (which lives outside `onMount`) read the
	// same value. Every teardown bumps it and every retry takes a new ticket, so a
	// continuation from a superseded attempt — unmount OR retry — sees
	// `epoch !== mountEpoch` and drops. A plain `let` on purpose: it is liveness,
	// not state, and nothing renders from it.
	let mountEpoch = 0;
	// Returns the caret to the document, optionally waiting out the async mount. It
	// reads the epoch above to know whether the attempt it waits on is still the live one.
	const focusReclaim = createFocusReclaim({
		getMountState: () => mountState,
		getEpoch: () => mountEpoch,
		getEditor
	});

	// ONE normalization of the size cap, so the template and the DEV guard below
	// read the same decision. `resolveContentCap` owns the interpretation: a
	// NUMBER becomes pixels (`style:max-height={12}` emits `max-height: 12`,
	// which the browser drops SILENTLY), and a value this property cannot use —
	// a non-finite number, a negative one, a bare `-12px` — comes back as
	// `undefined` so the stylesheet's clamp stays in force. Emitting it instead
	// was worse than a no-op: the negative value also collapses the
	// `min(var(--ed-doc-min-h), …)` floor, so one bad prop removed both limits.
	// The resolution carries `invalid`, which is what the guard below reports;
	// reading only the cap could not tell "not passed" from "refused".
	//
	// ABOVE ITS READERS: both effects below guard on it (`null` disables the
	// scroll observers), and a derived read before its declaration is a TDZ error
	// the moment an effect flushes synchronously during init.
	const contentCapResolution = $derived(resolveContentCap(contentMaxHeight));
	const contentCap = $derived(contentCapResolution.cap);

	// The `.ed-scrollmore` hint. Created AFTER `contentCap` (above), the one value its
	// effects read that is declared late: a derived read before its declaration is a TDZ
	// error the moment an effect flushes synchronously during init.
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

	// The STORE owns "a bubble is open", so the render gate below reads it alone.
	// `menus.enabled` is an EVENT-time question (the funnel, `refreshContextMenu`,
	// `hover.ts`), and this close is its only render-driving writer.
	// docs/details/editor-bubbles.md §"One gate for the bubble's surface".
	// OPEN-NESS, not the target: `contextMenu` is one `$state.raw` the caret
	// replaces on every transaction, so reading it here subscribed this effect to
	// every keystroke for an answer that only changes on open/close — and the
	// template gate below to the same. A `$derived` boolean re-runs its readers
	// only when the boolean moves. `ContextBubble`'s `hasMenu` is the same seam.
	const bubbleOpen = $derived(bubble.contextMenu !== null);

	$effect(() => {
		if (!activeMenus.enabled && bubbleOpen) bubble.close();
	});

	$effect(() => {
		const el = toolbarEl;
		if (!el) return;
		const measure = () => {
			toolbarHeight = el.getBoundingClientRect().height;
		};
		// The first paint measures synchronously (the token is needed on the same
		// frame); everything after it is coalesced.
		measure();
		const release = observeSize(el, () => toolbarSize.schedule(measure));
		return () => {
			release();
			// `cancel`, not `destroy`: this effect re-runs when the element changes.
			toolbarSize.cancel();
		};
	});

	// Edges only, so a host can count on `true` and `false` alternating.
	let reportedUploading = false;
	const reportUploading = (uploading: boolean) => {
		if (uploading === reportedUploading) return;
		reportedUploading = uploading;
		callHostCallback('onuploadingchange handler', () => onuploadingchange?.(uploading));
	};
	$effect(() => {
		const uploading = uploadState.imageUploading;
		untrack(() => reportUploading(uploading));
	});
	// Reported here and now: the effect above would tell the host only after the pending
	// `onchange` had gone out.
	const abandonUploads = () => {
		uploadState.abandonUploads();
		reportUploading(false);
	};

	// Floated here, not dropped: `pickImage` is `async`, and `Toolbar` takes it
	// as a `() => void` action. The store guards its own insert call, but the
	// picker/lease half runs outside that guard — so this is the one press whose
	// rejection had no handler at all.
	const pickImage = () => fireAndForget(uploadState.pickImage());
	const showImageStatus = uploadState.showImageStatus;

	/** For a file that arrives with nowhere to send it: pasted, dropped or passed in. */
	const refuseUnconfigured = () => {
		if (DEV) console.warn(UPLOAD_NOT_CONFIGURED_HINT);
		showImageStatus(messages.uploadNotConfigured);
	};

	/**
	 * A status-row verb plus the focus reclaim every one of them ends with — one
	 * shape, so a fourth verb cannot arrive without it.
	 *
	 * The reclaim is not optional: these three controls live under the toolbar and
	 * dismissing one must put the caret back where the author left it, which is
	 * the same reason the row is focus-tracked at all.
	 */
	const statusAction = (verb: () => void) => () => {
		verb();
		focusReclaim.reclaim();
	};
	const retryImageUpload = statusAction(() => uploadState.retryUpload());
	const cancelImageUpload = statusAction(() => uploadState.cancelUpload());
	const dismissImageStatus = statusAction(() => uploadState.clearImageStatus());

	function retryEditorLoad() {
		retryMount();
		// Floated with its handler, like `reclaim`: `focus` awaits `tick()`, which rejects
		// when any `$effect` throws, and Retry on the `role="alert"` row is exactly when
		// effects churn. There is no status row to report a failed reclaim.
		fireAndForget(focusReclaim.focus(true));
	}

	// The DEV guard for the one mount-read prop. In production a change stays a
	// silent no-op, documented on `EditorProps`. The latch and the unconditional
	// read are in `state/mount-props.ts`.
	const mountOnlyGuard = createMountOnlyGuard({
		initialValue: {
			snapshot: mountInitialValue,
			live: () => initialValue ?? '',
			message:
				'`initialValue` is read once at mount. Changing it after mount has no effect — drive updates via `EditorHandle.setValue` instead.'
		}
	});
	$effect(() => mountOnlyGuard.check());

	// The mode and the surface's attributes, applied to the live instance.
	$effect(() => {
		track(readonly);
		track(isDisabled);
		track(id);
		track(required);
		track(ariaDescribedby);
		track(messages.editorLabel);
		track(labels?.codeBlock);
		track(ariaInvalid);
		track(ariaLabel);
		track(ariaLabelledby);
		track(placeholder);
		track(labels?.emptyDocument);
		const current = instance;
		untrack(() => current?.sync());
	});

	// `name`: the document joins the form's data when the browser collects it
	// (submit, or `new FormData(form)`), so nothing is serialized while typing.
	// Listening on the root, not the form, follows an editor that is moved.
	$effect(() => {
		const el = wrapEl;
		if (!el || !name) return;
		const listeners = new AbortController();
		el.getRootNode().addEventListener(
			'formdata',
			(event) => {
				// The probe is read here because the watcher hears of a fieldset a microtask late.
				const off = disabled || probeEl?.matches(':disabled');
				if (off || !name || event.target !== el.closest('form')) return;
				// Before the editor exists there is only what the host passed in, unchanged.
				(event as FormDataEvent).formData.append(
					name,
					instance ? instance.handle.getValue() : mountInitialValue
				);
			},
			{ signal: listeners.signal }
		);
		return () => listeners.abort();
	});

	// The DEV guard for the SIZE CAP, and a separate one from the table above
	// because `contentMaxHeight` is NOT mount-only — the template reads it live,
	// so a change takes effect on the next render. An unparseable STRING is
	// still dropped by the browser silently, which is what this exists to
	// surface — and so is every value `resolveContentCap` refuses.
	//
	// The READ is unconditional, for the reason the mount-only guard states:
	// `DEV` folds to `false` in a production build, and a guarded
	// read would leave the effect with no sources at all.
	let warnedContentCap = false;
	$effect(() => {
		// The resolution, not the normalized string: a REFUSED value is
		// `undefined` there, so a guard reading the cap alone would stay silent
		// about exactly the values it exists to report (a `NaN` from
		// `height - 100`, a negative cap).
		const { invalid } = contentCapResolution;
		if (!DEV) return;
		// Per REGRESSION, not per mount: a fixed-then-rebroken value warns again,
		// while a value that stays invalid still reports once.
		if (!invalid) {
			warnedContentCap = false;
			return;
		}
		if (warnedContentCap) return;
		warnedContentCap = true;
		// The seam, not a bare console call — see `checkUpdateCost`.
		reportDegradation(
			`contentMaxHeight ("${contentMaxHeight}") is not a usable size cap — the editor keeps its default scroll clamp.`
		);
	});

	onMount(() => {
		// Per-INSTANCE: `platformReady` is this editor's own `$state`, so mounting a
		// second editor does not invalidate this one's toolbar. It also sets the
		// module-level browser-wide flag the `kbShortcut`/`ariaShortcut` defaults
		// read, in the same call.
		toolbar.markPlatformReady();
		// Synchronous part first: the pointer handlers must be live even while
		// the editor's dynamic imports are still loading (teardown unmounts them).
		const detachListeners = attachDocListeners({ panel, bubble, tooltip });

		function startMount() {
			const epoch = ++mountEpoch;
			mountFailure = null;
			contentLocked = false;
			// Drop a previous instance before re-wiring (retry path): the
			// load-failed state never holds one, but the guard keeps a
			// double-retry from leaking.
			if (instance) {
				instance.teardown();
				instance = null;
			}
			wireEditorInstance({
				initialValue: mountInitialValue,
				getReadonly: () => readonly,
				getDisabled: () => isDisabled,
				getHints: () => ({ placeholder, emptyDocument: labels?.emptyDocument }),
				messages,
				getLabelsContext: () => labelsContext,
				getSurface: () => ({
					id,
					ariaLabel,
					ariaLabelledby,
					ariaDescribedby,
					ariaInvalid,
					required,
					tabExitHintId,
					shortcutsHintId
				}),
				// Deferred: a removed editor blurs while Svelte is updating, where a write throws.
				onTabStuck: (stuck) => queueMicrotask(() => (tabStuck = stuck)),
				getMenus: () => activeMenus,
				getSlashCommands: () => slashCommands,
				canUploadImage: () => canUploadImage,
				containerEl,
				wrapEl,
				focusTableHandle: () => tableHandles?.focusCaretHandle() ?? false,
				panel,
				bubble,
				toolbar,
				find,
				// Live wrappers (not captured values): a host swapping callbacks
				// post-mount takes effect without remounting. onchange goes one
				// step further as a getter: presence is evaluated per delivery.
				onImageFiles: (files, at, skipped) => {
					if (!canUploadImage) {
						refuseUnconfigured();
						return;
					}
					// `.catch` here rather than inside `uploadAndInsertFiles`: this is
					// the paste/drop path, and a `void promise` with no handler is an
					// unhandled-rejection seam — a future throw inside that function
					// would become a console error instead of a status row.
					fireAndForget(uploadState.uploadAndInsertFiles(files, at, skipped));
				},
				onDocumentReplace: abandonUploads,
				insertImage: (file, editor) => {
					if (canUploadImage) return uploadState.insertImage(file, editor);
					refuseUnconfigured();
					return Promise.resolve(false);
				},
				markdownOffer,
				pickImage: (beforeUpload) => uploadState.pickImage(beforeUpload),
				isAlive: () => epoch === mountEpoch,
				getOnChange: () => (onchange ? (handle) => onchange?.(handle) : undefined),
				onLeaveEdit: abandonUploads,
				// LIVE, like every other optional prop the instance reads per event:
				// a host that raises the debounce while the editor is mounted gets it
				// on the next transaction, and the default 0 keeps the existing
				// per-frame behaviour byte-for-byte.
				getChangeDebounceMs: () => changeDebounceMs,
				onReady: (handle) => {
					onready?.(handle);
				},
				showImageStatus: (message) => showImageStatus(message),
				getOnContentError: () => oncontenterror,
				onLockChange: (locked) => (contentLocked = locked)
			})
				.then((inst) => {
					// Superseded by a retry or by teardown — both bumped the epoch.
					if (epoch !== mountEpoch) {
						inst?.teardown();
						return;
					}
					if (!inst) mountFailure = { detail: '' };
					instance = inst;
					// Only now can the toolbar read the editor.
					if (inst && !readonly) toolbar.refreshToolbar();
					if (inst && autofocusPending) {
						autofocusPending = false;
						focusIfIdle(wrapEl, inst.handle.focus);
					}
				})
				.catch((err: unknown) => {
					// The dynamic tiptap chunk failed to load (offline import, stale
					// deploy, CDN hiccup). Without this the promise rejects
					// unhandled and the skeleton spins forever.
					//
					// Through `reportDegradation`, not a bare `console.error`: this is
					// the module's most user-visible failure, and the one a host
					// monitoring `onEditorError` could previously not see at all (the console
					// half of the seam stays DEV-only).
					if (epoch !== mountEpoch) return;
					mountFailure = { detail: err instanceof Error ? err.message : String(err) };
					reportDegradation('failed to load the editor bundle.', err);
				});
		}

		retryMount = startMount;
		startMount();

		return () => {
			// The epoch is what makes every in-flight continuation (the mount
			// promise, the focus spin) see a superseded attempt.
			mountEpoch++;
			retryMount = () => {};
			detachListeners();
			// Uploads end while the editor is still alive, so the host hears `false` before
			// the pending `onchange` that `teardown` delivers.
			uploadState.destroy();
			reportUploading(false);
			instance?.teardown();
			instance = null;
			moreBelow.destroy();
			toolbarSize.destroy();
			markdownOffer.destroy();
			shell.destroy();
		};
	});
</script>

<!-- `aria-busy` rides on the CONTENT HOST below, not on this wrapper. The
     wrapper also contains the always-mounted `role="status"` region, and a live
     region inside an `aria-busy="true"` subtree has its announcement deferred —
     which is the one thing that region exists to deliver. The host is also the
     honest subject: it is the element whose content is loading. -->
<div
	{...dataAttributes}
	bind:this={wrapEl}
	class="tiptap-wrap {readonly ? 'tiptap-view' : 'tiptap-edit'} {className ?? ''}"
	class:is-disabled={isDisabled}
	tabindex="-1"
	style:--ed-header-h={chromeHeight + 'px'}
	style:--ed-toolbar-h={toolbarHeight && !viewOnly ? `${toolbarHeight}px` : undefined}
>
	{#if !viewOnly}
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
			{canUploadImage}
			imageUploading={uploadState.imageUploading}
			{ready}
			disabled={isDisabled}
			label={labels?.toolbar}
			{labels}
			bind:element={toolbarEl}
		/>

		<ImageStatusRow
			upload={uploadState}
			{labels}
			onRetry={retryImageUpload}
			onCancel={cancelImageUpload}
			onDismiss={dismissImageStatus}
		/>
	{/if}

	{#if bubbleOpen}
		<!-- `editor` is the same reactive edge `TableHandles` gets below, and it is
		     the bubble's ONLY editor input: the `tableActions` / `rowStates`
		     deriveds read the instance, and a plain accessor closure over
		     `$state.raw` is not the tracked edge they need. See
		     docs/details/editor-focus.md. -->
		<ContextBubble
			{bubble}
			{panel}
			readonly={viewOnly}
			{withEditor}
			editor={instance?.editor ?? null}
			menus={activeMenus}
			{labels}
			{palettes}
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
		{labels}
		readonly={viewOnly}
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
		class:is-loading={!ready && !readonly}
		aria-busy={mountState === 'loading'}
		style:--ed-editor-min-height={contentCap && contentCap !== 'none'
			? // No `, 400px` fallback. This inline style lands on a node INSIDE
				// `.tiptap-wrap`, and `tokens.css` declares `--ed-doc-min-h` on that
				// class — so the token is always in scope and the fallback can only
				// ever disagree with it. It was the third copy of the same fallback
				// in the module (the other two are the `min-height` rules), which is
				// how changing the token's default starts requiring a find.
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

	<!-- Table handles, deliberately AFTER the document host: the band's buttons
	     are the last thing in TAB and reading order instead of the first. It is
	     free visually — each handle is `position: fixed`, so a fixed box takes no
	     space and is not painted by DOM order among z-indexed siblings — and it
	     fixes the one thing the group label could not: a keyboard user no longer
	     meets eight "Row N actions" buttons before the article. -->
	{#if !viewOnly && menusEnableTableHandles(activeMenus)}
		<TableHandles
			bind:this={tableHandles}
			editor={instance?.editor ?? null}
			runAction={runContextAction}
			menus={activeMenus}
			{labels}
			{getContainerEl}
			announce={shell.announceBand}
		/>
		<!-- The merge/split handle: a sibling surface, not a third band — see its
		     header comment. Mounted under the same gate as the band handles. -->
		<TableCellHandle
			editor={instance?.editor ?? null}
			runAction={runContextAction}
			menus={activeMenus}
			{labels}
			{getContainerEl}
			announce={shell.announceBand}
		/>
	{/if}

	<!-- Skeleton shown while the editor JS loads (view mode's wrapper is
	     height-less too, so the skeleton reads as "loading" rather than a blank
	     card there as well). Must live inside .tiptap-wrap so the CSS design
	     tokens cascade to it. -->
	{#if mountState === 'failed'}
		<!-- The live region is the MESSAGE, not the row: an `aria-atomic="true"`
		region reads out its whole content, so a row whose region held the
		Retry button announced "The editor failed to load. Retry" and the
		user could not tell which words were the message and which were the
		control. The announcer itself is ALWAYS MOUNTED below — a region that
		enters the tree with its text announces nothing reliably — and this
		row's message is plain text. The module's own rule, stated for the popup in
		     `state/panel.svelte.ts#announce` and for every dispatch surface in
		     `docs/details/editor-accessibility.md`. -->
		<!-- The failure detail rides on the ROW, not on the alert span: the span is
		     the announcement text and `a11y.dom.test.ts` reads its markup, while a host
		     debugging an offline chunk or a stale deploy needs the message somewhere
		     visible-hoverable. A `title` on the row is that somewhere. -->
		<!-- The detail rides on the row's `title` and on the Retry button's
		     DESCRIPTION: a `title` is a hover-only channel and the row is not
		     focusable, so the same string reaches AT through the one control. -->
		<div class="ed-loadfail" title={loadErrorDetail || undefined}>
			<CircleAlert class="ed-ic" aria-hidden="true"></CircleAlert>
			<span>{labels?.loadFailed ?? EDITOR_LOAD_FAILED_MESSAGE}</span>
			{#if loadErrorDetail}
				<span id={loadErrorId} class="ed-sr-only">{loadErrorDetail}</span>
			{/if}
			<Button
				{...BUTTON_PROPS.compact}
				type="button"
				aria-describedby={loadErrorDetail ? loadErrorId : undefined}
				onclick={retryEditorLoad}
			>
				{labels?.retry ?? EDITOR_RETRY_LABEL}
			</Button>
		</div>
	{:else if mountState === 'loading'}
		<div class="ed-skel" aria-hidden="true">
			<Skeleton width="40%" height="var(--space-6)" />
			<Skeleton width="80%" />
			<Skeleton width="60%" />
			<Skeleton width="66%" />
		</div>
	{/if}

	<!-- The "there is more below" hint. A sibling of the scroller rather than a
	     sticky element inside the wrap, and `aria-hidden` because it is a VISUAL
	     affordance: the same fact is available to a screen reader through the
	     document itself, and announcing "scroll for more" from a region the user
	     did not ask about is noise. It is not focusable either — it is an
	     indicator, not a control, and it renders only while the scroller HAS
	     more below, which is what makes it informative rather than decorative. -->
	{#if moreBelow.visible}
		<div class="ed-scrollmore" aria-hidden="true">
			<span class="ed-scrollmore-label">{labels?.moreBelow ?? EDITOR_MORE_BELOW_LABEL}</span>
		</div>
	{/if}

	<!-- Load status lives OUTSIDE the `{:else if !ready}` branch, and the BRANCH
	     is what is conditional. A live region and its text mounting in the same
	     frame announce nothing: the region has to already exist when the text
	     arrives. So the always-mounted span carries a conditional body. Empty
	     (not `&nbsp;`) when ready — the span is `ed-sr-only`, so there is no
	     layout to hold. See docs/details/editor-accessibility.md. -->
	<span class="ed-sr-only" role="status" aria-atomic="true"
		>{#if mountState === 'loading'}{labels?.loading ?? EDITOR_LOADING_MESSAGE}{/if}</span
	>

	<!-- The failure message's ANNOUNCER. Always mounted, for the reason the
	     loading region above states: a region and its text entering the tree in
	     the same frame announce nothing reliably. The visible row is content;
	     this span is the channel. -->
	<span class="ed-sr-only" role="alert" aria-atomic="true"
		>{#if mountState === 'failed'}{labels?.loadFailed ?? EDITOR_LOAD_FAILED_MESSAGE}{/if}</span
	>

	<TooltipOverlay {tooltip} />
	<!-- `LiveRegion`, the module's one always-mounted polite region. The two
	     `role="status"` rows above are deliberately NOT this component: a
	     semantic ROLE is what a screen reader keys its announcement cadence off,
	     and `components/a11y.dom.test.ts` pins those spellings. This one is already
	     the explicit `aria-live`/`aria-atomic` form, so it is the exact match. -->
	<LiveRegion message={bubble.liveMessage} />
	<!-- The PANEL and BAND channels, each separate from the bubble's: the speeches
	     differ, and one shared region would let either surface retire the other's.
	     The band's carries a drag's drop target (a painted div cannot); the panel's
	     reaches a menu that OPENED empty, which a region inside it could never do. -->
	<LiveRegion message={panel.liveMessage} />
	<LiveRegion message={shell.bandLiveMessage} />
	<LiveRegion message={markdownOffer.liveMessage} />

	<!-- The shortcuts nothing else announces, for the surface's description. Only those that
	     open something: an app can turn the menus off. -->
	<span id={shortcutsHintId} hidden
		>{[
			activeMenus.enabled && (labels?.menuShortcutHint ?? EDITOR_MENU_SHORTCUT_HINT),
			menusEnableTableHandles(activeMenus) &&
				(labels?.tableShortcutHint ?? EDITOR_TABLE_SHORTCUT_HINT)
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
			>{labels?.tabExitHint ?? EDITOR_TAB_EXIT_HINT}</span
		>
	</div>
</div>
