<script lang="ts">
	import { Button, Skeleton } from '@ja/ui';
	import { DEV } from 'esm-env';
	import { onMount, untrack } from 'svelte';
	import { CircleAlert } from '@lucide/svelte';
	import { editorMenus, menusEnableTableHandles } from './editor-menus';
	import { uploadImageFile, type UploadProgress } from './upload';
	import {
		BUTTON_PROPS,
		EDITOR_LOAD_FAILED_MESSAGE,
		EDITOR_LOADING_MESSAGE,
		EDITOR_MORE_BELOW_LABEL,
		EDITOR_RETRY_LABEL
	} from './constants';
	import {
		callHostCallback,
		fireAndForget,
		installDegradationSink,
		reportDegradation
	} from './state/defer';
	import { track } from './state/track';
	import { createEditorShellState } from './state/shell.svelte';
	import {
		assertPropsCovered,
		createMountOnlyGuard,
		createUpdateCostGuard
	} from './state/mount-props';
	import { chromeHeightPx, resolveContentCap } from './placement';
	import { observeSize } from './menu-dom';
	import { createUploadState } from './state/upload.svelte';
	import { createRafCoalescer } from './state/raf-coalesce';
	import { createMoreBelow } from './state/more-below.svelte';
	import { createFocusReclaim } from './state/focus-reclaim';
	import { attachDocListeners } from './doc-listeners';
	import { wireEditorInstance, type EditorInstance } from './mount-editor';
	import Toolbar from './components/Toolbar.svelte';
	import ImageStatusRow from './components/ImageStatusRow.svelte';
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
	// the CSS pipeline, while `SlashCommandList.svelte`'s `import './tokens.css'`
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
	import type { HostProps } from './types';

	// The `: HostProps` annotation below is HALF a structural sync with types.ts:
	// it checks that every name destructured here exists on the type, not that
	// every prop on the type is destructured here. `HostProps` is all-optional, so
	// the reverse direction needs the explicit check under the destructure.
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
		onUpdateDebounceMs = 0,
		onFindOpen,
		onError,
		onContentError,
		onUploadingChange,
		uploadImage,
		uploadUrl,
		labels,
		menus = editorMenus,
		headerHeight,
		contentMaxHeight
	}: HostProps = $props();

	// The other half of the `HostProps` sync: every prop the type declares must be
	// named here. `untrack` because this is a list of NAMES — reading a prop in
	// the component body would otherwise be the `state_referenced_locally` shape.
	// `assertPropsCovered` is the check: a prop added to the type and not named in
	// this object is a compile error at this call.
	assertPropsCovered<HostProps>(
		untrack(() => ({
			initialValue,
			readonly,
			ariaLabel,
			ariaLabelledby,
			onReady,
			onUpdate,
			onUpdateDebounceMs,
			onFindOpen,
			onError,
			onContentError,
			onUploadingChange,
			uploadImage,
			uploadUrl,
			labels,
			menus,
			headerHeight,
			contentMaxHeight
		}))
	);

	const mountReadonly = untrack(() => readonly);
	const mountInitialValue = untrack(() => initialValue);
	// The same mount-only contract as the two props above, for the pair that
	// NAMES the editor surface: `buildEditorOptions` reads both once, when it
	// builds `editorProps.attributes`, so a post-mount change leaves the
	// accessible name stale. `?? null` rather than `?? ''` so "passed as an empty
	// string" and "not passed" stay distinguishable in the snapshot, exactly as
	// `buildEditorOptions`' own `||` test treats them.
	const mountAriaLabel = untrack(() => ariaLabel ?? null);
	const mountAriaLabelledby = untrack(() => ariaLabelledby ?? null);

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

	// Portable upload: no baked-in endpoint. A host supplies `uploadUrl` or
	// `uploadImage`, and the third argument selects the XHR transport (fetch
	// cannot report progress). The not-configured message routes to the status
	// UI through `uploadAndInsertImage`'s onError in BOTH consumers, so no direct
	// status write is needed here; the session signal aborts the built-in fetch
	// on teardown. See docs/details/editor-upload.md.
	// ONE call: `uploadImageFile` already owns the abort sentinel, the
	// not-configured message and every refusal gate, so restating them here was a
	// second copy of the same contract (and the copy is the one that would rot).
	// `uploadUrl` is read at CALL time, so a live swap is honored by uploads
	// started after it.
	const doUpload = $derived(
		uploadImage ??
			((file: File, signal?: AbortSignal, onProgress?: (p: UploadProgress) => void) =>
				uploadImageFile(file, uploadUrl ?? '', signal, onProgress))
	);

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
	const viewOnly = $derived(mountReadonly || contentLocked);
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
		getReadonly: () => mountReadonly,
		getMenus: () => menus,
		// The RAW prop: `chromeHeightPx` runs once, in the panel's `headerH`.
		// `?? 0` only satisfies the getter's number type — an invalid value still
		// reaches the clamp, which is what refuses it.
		getHeaderHeight: () => headerHeight ?? 0,
		getContainerEl,
		getWrapEl,
		onFindOpen: (open) => onFindOpen?.(open)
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
		getWrapEl
	});
	/** DEV guardrail for the default `onUpdate` cost — see
	 * docs/details/editor-audit-lessons.md §15. */
	const updateCostGuard = createUpdateCostGuard({ hasOnUpdate: () => !!onUpdate });
	// The GROWTH edge: `caretTick` is the module's "the document moved" signal (one
	// bump per coalesced transaction) and `instance` is tracked so a retry re-arms
	// the guard.
	$effect(() => {
		if (!DEV) return;
		track(caretTick.tick);
		updateCostGuard.check(instance);
	});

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
		isReadonly: () => mountReadonly,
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
		if (!menus.enabled && bubbleOpen) bubble.close();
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
		callHostCallback('onUploadingChange handler', () => onUploadingChange?.(uploading));
	};
	$effect(() => {
		const uploading = uploadState.imageUploading;
		untrack(() => reportUploading(uploading));
	});

	// Floated here, not dropped: `pickImage` is `async`, and `Toolbar` takes it
	// as a `() => void` action. The store guards its own insert call, but the
	// picker/lease half runs outside that guard — so this is the one press whose
	// rejection had no handler at all.
	const pickImage = () => fireAndForget(uploadState.pickImage());
	const showImageStatus = uploadState.showImageStatus;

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

	/**
	 * The DEV guard for the four mount-read props, as ONE table.
	 *
	 * `readonly`/`initialValue` are read once at mount (editable flag, keydown
	 * target, edit-only wiring; initial document), and `ariaLabel`/
	 * `ariaLabelledby` are read once when `editorProps.attributes` is built
	 * (see `mount-editor.ts#buildEditorOptions`). The guard is dev-only — in
	 * production the prop change stays a silent no-op, documented on
	 * `HostProps`.
	 *
	 * The table IS the whole story about each prop — its snapshot, its live
	 * value and its message — and the once-only latch lives inside the guard
	 * rather than in a second record beside it. The shape this replaces kept
	 * three parallel structures for one fact (a snapshot record, a `warned`
	 * record and a rows table), and a fifth mount-read prop had to be added to
	 * all three with nothing checking that they agreed.
	 *
	 * The two properties that make it work are in `state/mount-props.ts`,
	 * beside the mechanism: the read is UNCONDITIONAL (it is what registers
	 * this effect's dependency) and the latch is per prop.
	 */
	const mountOnlyGuard = createMountOnlyGuard({
		readonly: {
			snapshot: mountReadonly,
			live: () => readonly,
			message:
				'`readonly` is read once at mount (instance, keydown target, shell state). Changing it after mount has no effect — remount with `{#key readonly}` instead. See docs/details/editor-public-surface.md.'
		},
		initialValue: {
			snapshot: mountInitialValue,
			live: () => initialValue,
			message:
				'`initialValue` is read once at mount. Changing it after mount has no effect — drive updates via `EditorFns.setJSON` instead.'
		},
		ariaLabel: {
			snapshot: mountAriaLabel,
			live: () => ariaLabel ?? null,
			message:
				"`ariaLabel` is read once at mount (it becomes the surface's aria-label). Changing it after mount has no effect — remount, or set the attribute on the surface yourself."
		},
		ariaLabelledby: {
			snapshot: mountAriaLabelledby,
			live: () => ariaLabelledby ?? null,
			message:
				"`ariaLabelledby` is read once at mount (it becomes the surface's aria-labelledby). Changing it after mount has no effect — remount, or set the attribute on the surface yourself."
		}
	});
	$effect(() => mountOnlyGuard.check());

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
		// The host's degradation channel, installed UNCONDITIONALLY: the sink reads
		// `onError` live, so a handler a host adds later takes effect without a
		// remount, and a host with no handler pays an optional call. The registry
		// keeps ONE entry per mounted editor and the release is ownership-checked,
		// so neither a second editor's mount nor its unmount can mute this one.
		const releaseDegradationSink = installDegradationSink((message, error) =>
			onError?.(message, error)
		);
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
				readonly: mountReadonly,
				// The MOUNT SNAPSHOTS, not the live props. `startMount` re-runs on
				// retry (`retryEditorLoad`), so reading the props here would make the
				// retry path the one place the mount-only contract leaked: change
				// `ariaLabel` after mount and a retry silently applied it, while the
				// DEV warning above insists the prop is read once and a change is a
				// no-op. `mountReadonly` and `mountInitialValue` are already read
				// this way, so the four are one decision rather than two.
				ariaLabel: mountAriaLabel ?? undefined,
				ariaLabelledby: mountAriaLabelledby ?? undefined,
				getMenus: () => menus,
				containerEl,
				wrapEl,
				focusTableHandle: () => tableHandles?.focusCaretHandle() ?? false,
				panel,
				bubble,
				toolbar,
				find,
				// Live wrappers (not captured values): a host swapping callbacks
				// post-mount takes effect without remounting. onUpdate goes one
				// step further as a getter: presence is evaluated per
				// transaction, so adding a handler from `undefined` later starts
				// serialization without a remount, while an absent handler keeps
				// skipping it entirely.
				onImageFiles: (files, at) => {
					// `.catch` here rather than inside `uploadAndInsertFiles`: this is
					// the paste/drop path, and a `void promise` with no handler is an
					// unhandled-rejection seam — a future throw inside that function
					// would become a console error instead of a status row.
					fireAndForget(uploadState.uploadAndInsertFiles(files, at));
				},
				onDocumentReplace: () => uploadState.abandonUploads(),
				pickImage: (beforeUpload) => uploadState.pickImage(beforeUpload),
				isAlive: () => epoch === mountEpoch,
				getOnUpdate: () => (onUpdate ? (markdown) => onUpdate?.(markdown) : undefined),
				// LIVE, like every other optional prop the instance reads per event:
				// a host that raises the debounce while the editor is mounted gets it
				// on the next transaction, and the default 0 keeps the existing
				// per-frame behaviour byte-for-byte.
				getUpdateDebounceMs: () => onUpdateDebounceMs,
				onReady: (fns) => {
					onReady?.(fns);
				},
				showImageStatus: (message) => showImageStatus(message),
				getOnContentError: () => onContentError,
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
				})
				.catch((err: unknown) => {
					// The dynamic tiptap chunk failed to load (offline import, stale
					// deploy, CDN hiccup). Without this the promise rejects
					// unhandled and the skeleton spins forever.
					//
					// Through `reportDegradation`, not a bare `console.error`: this is
					// the module's most user-visible failure, and the one a host
					// monitoring `onError` could previously not see at all (the console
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
			instance?.teardown();
			instance = null;
			// After the teardown: it delivers a last `onUpdate`, whose throw must reach `onError`.
			releaseDegradationSink();
			moreBelow.destroy();
			toolbarSize.destroy();
			uploadState.destroy();
			reportUploading(false);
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
	bind:this={wrapEl}
	class="tiptap-wrap {mountReadonly ? 'tiptap-view' : 'tiptap-edit'}"
	tabindex="-1"
	style:--ed-header-h={chromeHeight + 'px'}
	style:--ed-toolbar-h={toolbarHeight ? `${toolbarHeight}px` : undefined}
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
			imageUploading={uploadState.imageUploading}
			{ready}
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
			{menus}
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
		class:is-loading={!ready && !mountReadonly}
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
		style:max-height={mountReadonly || contentCap === undefined
			? undefined
			: (contentCap ?? 'none')}
	></div>

	<!-- Table handles, deliberately AFTER the document host: the band's buttons
	     are the last thing in TAB and reading order instead of the first. It is
	     free visually — each handle is `position: fixed`, so a fixed box takes no
	     space and is not painted by DOM order among z-indexed siblings — and it
	     fixes the one thing the group label could not: a keyboard user no longer
	     meets eight "Row N actions" buttons before the article. -->
	{#if !viewOnly && menusEnableTableHandles(menus)}
		<TableHandles
			bind:this={tableHandles}
			editor={instance?.editor ?? null}
			runAction={runContextAction}
			{menus}
			{labels}
			{getContainerEl}
			announce={shell.announceBand}
		/>
		<!-- The merge/split handle: a sibling surface, not a third band — see its
		     header comment. Mounted under the same gate as the band handles. -->
		<TableCellHandle
			editor={instance?.editor ?? null}
			runAction={runContextAction}
			{menus}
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
			<span>{EDITOR_LOAD_FAILED_MESSAGE}</span>
			{#if loadErrorDetail}
				<span id={loadErrorId} class="ed-sr-only">{loadErrorDetail}</span>
			{/if}
			<Button
				{...BUTTON_PROPS.compact}
				type="button"
				aria-describedby={loadErrorDetail ? loadErrorId : undefined}
				onclick={retryEditorLoad}
			>
				{EDITOR_RETRY_LABEL}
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
			<span class="ed-scrollmore-label">{EDITOR_MORE_BELOW_LABEL}</span>
		</div>
	{/if}

	<!-- Load status lives OUTSIDE the `{:else if !ready}` branch, and the BRANCH
	     is what is conditional. A live region and its text mounting in the same
	     frame announce nothing: the region has to already exist when the text
	     arrives. So the always-mounted span carries a conditional body. Empty
	     (not `&nbsp;`) when ready — the span is `ed-sr-only`, so there is no
	     layout to hold. See docs/details/editor-accessibility.md. -->
	<span class="ed-sr-only" role="status" aria-atomic="true"
		>{#if mountState === 'loading'}{EDITOR_LOADING_MESSAGE}{/if}</span
	>

	<!-- The failure message's ANNOUNCER. Always mounted, for the reason the
	     loading region above states: a region and its text entering the tree in
	     the same frame announce nothing reliably. The visible row is content;
	     this span is the channel. -->
	<span class="ed-sr-only" role="alert" aria-atomic="true"
		>{#if mountState === 'failed'}{EDITOR_LOAD_FAILED_MESSAGE}{/if}</span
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
</div>
