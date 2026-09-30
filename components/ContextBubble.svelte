<script lang="ts">
	import type { Editor } from '@tiptap/core';
	import type { WithEditor } from '../actions';
	import { Check, Highlighter, Palette } from '@lucide/svelte';
	import { onDestroy, type Component, type Snippet } from 'svelte';
	import type { ContextMenuState } from '../state/context-menu.svelte';
	import { sameContextTarget } from '../state/context-menu.svelte';
	import type { PanelState } from '../state/panel.svelte';
	import type { PaletteId } from '../constants';
	import { createRafCoalescer } from '../state/raf-coalesce';
	import { createTimeout } from '../state/defer';
	import {
		editorMenus,
		isCopyAction,
		isToggleAction,
		resolveMenuActions,
		type ContextMenuAction,
		type EditorMenusConfig
	} from '../editor-menus';
	import { isSafeHref } from '../link-url';
	import {
		bubbleFocusLatch,
		handleBubbleKeys,
		BUBBLE_CARD_ROVE_SELECTOR,
		CONTENTEDITABLE_SELECTOR,
		TEXT_FIELD_SELECTOR
	} from '../roving';
	import { focusEditor, resolveActiveEditor } from '../panel-focus';
	import { COPY_FLASH_MS } from '../clipboard';
	import { BUBBLE_GAP_PX, VIEWPORT_MARGIN_PX, clampCenter } from '../placement';
	import { createViewportWatch } from '../state/viewport-watch.svelte';
	import ImageForm from './ImageForm.svelte';
	import BubbleLinkForm from './BubbleLinkForm.svelte';
	import TipWrap from './TipWrap.svelte';
	import BubbleButton from './BubbleButton.svelte';
	import { mergeOrSplitEnabled, caretHeaderPressedState } from '../table-handles';
	import { settleActionResult } from '../actions';

	let {
		bubble,
		panel,
		readonly,
		withEditor,
		getEditor,
		editor = null,
		menus = editorMenus
	}: {
		/** The selection/link/image bubble store. */
		bubble: ContextMenuState;
		panel: PanelState;
		readonly: boolean;
		withEditor: WithEditor;
		/** Editor accessor for the in-table check (keyboard table section). */
		getEditor: () => Editor | null;
		/**
		 * The live editor INSTANCE, or `null` before it resolves. The reactive
		 * edge: `getEditor` is a plain closure over the shell's `$state.raw`, and
		 * a `$derived` reading through a plain function does not track the value
		 * behind it. Omit it and the deriveds fall back to the getter (correct
		 * but untracked) — the same split `TableHandles.svelte` documents, which
		 * is why this is a prop rather than a local `$effect` workaround.
		 */
		editor?: Editor | null;
		menus?: EditorMenusConfig;
	} = $props();

	// The prop (the live instance) or the getter, through the shared seam — the
	// same one `TableHandles` reads, so the two floating surfaces cannot drift on
	// the liveness half. It USED to be spelled out in both files, byte-identical,
	// under comments in each arguing they could not drift; a claim about a copy is
	// not a seam. See `panel-focus.ts#resolveActiveEditor` for why the prop is the
	// reactive edge and the getter the fallback rather than the pair being
	// redundant.
	const activeEditor = (): Editor | null => resolveActiveEditor(editor, getEditor);
	// The value form, for the `$derived` dependency (see the prop's doc).
	const rawEditor = $derived(editor);

	// Derived at component scope (not {@const} in the {#if}) so the
	// top-level snippets below can read them; $derived caches per change.
	const actions = $derived(
		bubble.contextMenu ? resolveMenuActions(bubble.contextMenu.type, readonly, menus) : []
	);
	// The liveness seam on every read of the instance in this file, per the module's
	// liveness vocabulary: a transaction or rAF can land after editor teardown
	// but before shell teardown, and a destroyed instance must read as "no
	// editor" rather than as a state snapshot. `?.` alone does not cover it —
	// the instance is non-null then, just dead.
	//
	// The reactivity, and it is the same argument `TableHandles.svelte` makes
	// for its `editor` prop: `getEditor` is a plain closure over the shell's
	// `$state.raw` instance (`Editor.svelte:130`), and a `$derived` that reads
	// through a plain function is not tracking the value behind it. So these
	// two deriveds evaluate against `null` on first render and only recompute
	// when `bubble.contextMenu` / `readonly` / `menus` move. It self-heals
	// today only because every caret move that could change the answer also
	// rewrites `contextMenu` — an accident of the dependency set rather than a
	// property of the code, and the panel-focus seam's whole argument is that
	// "it happens to work" is not a contract. The reactive edge is the raw
	// VALUE; the getter stays as the fallback for a host that passes neither,
	// which is what `TableHandles.activeEditor` already models.
	const tableActions = $derived(
		!readonly &&
			bubble.contextMenu?.type === 'text' &&
			(resolveActiveEditor(rawEditor, getEditor)?.isActive('table') ?? false)
			? resolveMenuActions('table', false, menus)
			: []
	);
	const isLink = $derived(bubble.contextMenu?.type === 'link');
	const isImage = $derived(bubble.contextMenu?.type === 'image');
	// The link PREVIEW card: a link target whose edit form is not open. It was a
	// template `{@const}` only, which meant `bubbleKeys` (script scope) could
	// not ask which surface it was on — and the card needs a different roving
	// selector from the action row. Hoisted so both the template and the key
	// handler read one definition.
	const showCard = $derived(isLink && !bubble.contextLinkOpen);
	const liveHref = $derived(bubble.linkHref || bubble.contextMenu?.href || '');
	const liveTargetUrl = $derived(liveHref || bubble.contextMenu?.src || '');
	// ONE definition of "may this target be opened", because the answer is
	// needed in three places — the click guard, the button's `disabled`, and the
	// tip that explains WHY it is disabled — and the first two had to agree or
	// the button would render enabled and then silently do nothing (or the
	// reverse: disabled while the registry would have allowed it). It is a
	// `$derived` rather than a helper so all three read the same memoized value
	// within a render.
	/**
	 * Which palette panel a `ContextMenuAction.palette` opens FROM THE BUBBLE,
	 * and with which icon.
	 *
	 * This was two `{#if action.palette === '…'}` arms naming the TOOLBAR ids
	 * (`color`/`highlight`) and opening the `ctx*` ones, so the mapping from
	 * "what the host registered" to "what the bubble opens" lived in a render
	 * ladder that could not be read as data. It is a record now, which is what
	 * makes the type widening real rather than nominal: a host can register
	 * `ctxColor` and this maps it. A `PaletteId` with no entry here is the
	 * compile-time-visible half of a mistake, so the arms fall through to a
	 * plain button rather than rendering nothing.
	 */
	type CtxPaletteId = 'ctxColor' | 'ctxHighlight';
	const ctxPalette: Partial<Record<PaletteId, { id: CtxPaletteId; icon: typeof Palette }>> = {
		color: { id: 'ctxColor', icon: Palette },
		highlight: { id: 'ctxHighlight', icon: Highlighter },
		ctxColor: { id: 'ctxColor', icon: Palette },
		ctxHighlight: { id: 'ctxHighlight', icon: Highlighter }
	};

	const unsafeOpen = $derived(!isSafeHref(liveTargetUrl));
	// `editLink` now comes from the SAME registry as every other bubble action
	// (it renders inside the shared `{#each}` with no bespoke button), so a host
	// that relabels it via `menus.link.edit` or overrides it through
	// `registerContextAction` is honored. A hand-built literal outside the loop
	// would silently ignore both.

	// Viewport clamping for the centered bubble: the template anchors it at
	// the midpoint and centers via translate(-50%), so an edge anchor would
	// push half the bubble off-screen. Panels solve this by measuring in
	// positionPanel; the bubble measures its own width after render and
	// clamps the center through the same `clampCenter` primitive. A
	// ResizeObserver keeps the width current across content swaps the
	// width-affecting inputs don't track (e.g. the keyboard table section
	// appearing when the caret moves into a table); the manual voids cover
	// jsdom/no-RO. Unmeasured (first frame, jsdom) falls back to the raw
	// anchor. The viewport comes from `viewport` below, as reactive state: a
	// resize with the bubble open must re-clamp, and a `$derived` cannot track a
	// plain function call.
	let bubbleW = $state(0);
	let bubbleH = $state(0);
	// The viewport, as REACTIVE state — a `$derived` cannot track the plain
	// `getViewport()` call the clamp below needs.
	//
	// The subscription, the snapshot, and the rAF-coalesced read all live in
	// `state/viewport-watch.svelte.ts`, which `TableHandles` also uses. They were
	// ~40 lines written out twice — a `vw`/`vh` pair, a `window.resize` listener,
	// a `listenOnVisualViewport` pair, a coalescer and an `AbortController` — and
	// the two had already diverged in the one part that is genuinely per-surface
	// (this one clamps Y against the height, the table bubble does not), which is
	// the clearest sign the shared part had no home.
	const viewport = createViewportWatch();
	// Measurement reads (getBoundingClientRect forces layout) are coalesced to
	// one rAF per burst: content swaps (card ↔ form ↔ action row) and the
	// ResizeObserver can otherwise fire several synchronous reads per frame.
	// Uses the module's shared `createRafCoalescer` like every other per-frame
	// site. One rect read (not offsetWidth + offsetHeight): two property reads
	// force two layouts back-to-back.
	const measureCoalescer = createRafCoalescer();
	function scheduleMeasure(el: HTMLDivElement) {
		measureCoalescer.schedule(() => {
			if (bubble.contextMenuEl === el) {
				const r = el.getBoundingClientRect();
				bubbleW = r.width;
				bubbleH = r.height;
			}
		});
	}
	// One content key instead of a hand-maintained `void` list: the old list
	// missed any `menus` change that kept the action count identical, and every
	// content swap tore down + rebuilt the ResizeObserver and cancelled the
	// pending measure frame.
	//
	// What it does and does not cover, stated exactly: it joins action IDS, so
	// it catches a `menus` change that adds or removes an action, and it does
	// NOT catch one that keeps the same ids and swaps a label or an icon. That
	// case self-heals through the ResizeObserver below (a wider label changes
	// the measured width) in any environment that has one; where
	// `ResizeObserver` is undefined the effect returns early and a label-only
	// swap would leave the cached `bubbleW` stale. Widening the key to the
	// labels and icons is the fix if that ever matters; quoting it as "catches
	// any `menus` change" is not true, and this comment used to.
	const contentKey = $derived(
		[
			isLink,
			isImage,
			bubble.contextLinkOpen,
			bubble.contextImageAltOpen,
			actions.map((a) => a.id).join(','),
			tableActions.map((a) => a.id).join(',')
		].join('|')
	);
	$effect(() => {
		void contentKey;
		const el = bubble.contextMenuEl;
		// Sync on open (one rect read — first paint must clamp correctly), rAF
		// for the resize bursts after it.
		if (el) {
			const r = el.getBoundingClientRect();
			bubbleW = r.width;
			bubbleH = r.height;
		}
		if (!el || typeof ResizeObserver === 'undefined') return;
		const ro = new ResizeObserver(() => {
			if (bubble.contextMenuEl === el) scheduleMeasure(el);
		});
		ro.observe(el);
		return () => {
			ro.disconnect();
			// `cancel`, NOT `destroy`: this is a re-init (the effect re-runs on
			// every content swap and on every open), and `destroy` is a
			// permanent latch — one card↔form swap would leave the coalescer
			// dead for the rest of the component's life and every later
			// ResizeObserver fire would measure nothing. Teardown of the
			// coalescer itself is `onDestroy` below.
			measureCoalescer.cancel();
		};
	});
	// The viewport listener itself is `createViewportWatch`'s (declared above) —
	// it owns BOTH halves, because an iOS keyboard resizes `visualViewport`
	// without a `window.resize` and the pair has to be released together.
	//
	// What stays here is the CLAMP: unmeasured (first frame, jsdom) falls back to
	// the raw anchor, which is a per-surface decision about when an unmeasured
	// pill is better than a wrongly-clamped one.
	const clampedX = $derived.by(() => {
		const menu = bubble.contextMenu;
		if (!menu || bubbleW <= 0) return menu?.x ?? 0;
		return clampCenter(menu.x, bubbleW, viewport.width);
	});
	// Y-clamp for tall surfaces (link card + edit form): the flip decides
	// above/below, but a tall bubble near the edge would still overflow.
	// Above occupies [top-H, top], below occupies [top, top+H] — clamp the
	// edge so the whole pill stays inside the viewport margin. Unmeasured
	// (first frame, jsdom) falls back to the raw anchor.
	const clampedY = $derived.by(() => {
		const menu = bubble.contextMenu;
		if (!menu) return 0;
		const raw = menu.y + (menu.below ? BUBBLE_GAP_PX : -BUBBLE_GAP_PX);
		if (bubbleH <= 0) return raw;
		const available = Math.max(0, viewport.height - VIEWPORT_MARGIN_PX * 2);
		const height = Math.min(bubbleH, available);
		if (menu.below) {
			return Math.min(
				Math.max(raw, VIEWPORT_MARGIN_PX),
				Math.max(VIEWPORT_MARGIN_PX, viewport.height - height - VIEWPORT_MARGIN_PX)
			);
		}
		return Math.min(
			Math.max(raw, VIEWPORT_MARGIN_PX + height),
			viewport.height - VIEWPORT_MARGIN_PX
		);
	});

	// LinkForm's Escape/Cancel/Apply routes here instead of panel.closeMenu,
	// which does not apply to the bubble.
	function closeEditForm() {
		// The MARK side of `linkHref`, read through the store's own reader so a
		// third copy of "read the link mark" cannot exist. This site wrote the pair
		// itself, with its own `typeof === 'string'` test and its own `try` — the
		// same two shapes `openLinkForm` and the `editLink` reseed each spelled
		// differently. `markHref` is exported for exactly this: it guards the read
		// and returns `''` on a torn-down editor, so the teardown below only has to
		// decide what the form does next, not how the href was obtained.
		const ed = activeEditor();
		const href = bubble.markHref(ed);
		// `isActive` is a SEPARATE probe and can throw on its own (a destroyed
		// editor throws there before `getAttributes` would), so it keeps the guard
		// rather than joining the reader.
		// Assigned in BOTH arms, so there is no initializer to write: a
		// `let active = false` here was dead the moment the catch also assigned it.
		let active: boolean;
		try {
			active = typeof ed?.isActive === 'function' && ed.isActive('link');
		} catch {
			active = false;
		}
		bubble.linkHref = href;
		bubble.contextLinkHasLink = Boolean(href || active);
		bubble.contextLinkOpen = false;
		focusEditor(getEditor());
	}

	function closeImageForm() {
		bubble.contextImageAltOpen = false;
		focusEditor(getEditor());
	}

	// role="toolbar" implies arrow-key navigation (roving.ts is the single
	// source): arrows move among the bubble buttons (horizontal toolbar, so
	// Up/Down mirror Left/Right), Home/End jump to first/last, Escape closes
	// and refocuses the document. Link-card actions use .ed-linkcard-act, so
	// both selectors rove (roveFocus skips disabled/hidden itself, but lands
	// on TipWrap proxies so disabled tips stay reachable).
	//
	// `focusEditor` is the shared reclaim seam, and the callback is here rather
	// than left to `bubble.close()`'s own `deferDocumentRefocus` because that
	// deferral self-suppresses while this bubble is still mounted — Svelte
	// unmounts asynchronously, so the deferred check runs too early and the
	// caret would land on `<body>`. See `focusEditor`.
	function bubbleKeys(e: KeyboardEvent) {
		handleBubbleKeys(e, {
			container: bubble.contextMenuEl,
			close: () => bubble.close(),
			focusDocument: () => focusEditor(getEditor()),
			// The card is not the action row: it leads with the link, and the
			// default selector has no `a` in it, so arrows walked the action
			// buttons and skipped the URL the card exists to show.
			itemSelector: showCard ? BUBBLE_CARD_ROVE_SELECTOR : undefined
		});
	}

	// The focus latch is `bubbleFocusLatch`'s (see roving.ts) — the two bubbles
	// each had a byte-identical copy of this handler, and both `setMenu` and
	// `closeBubble` gate their `deferDocumentRefocus` reclaim on the value it
	// writes, so a divergence strands the caret on <body> or steals it back.
	const onBubbleFocusOut = bubbleFocusLatch(
		() => bubble.contextMenuEl,
		(v) => (bubble.bubbleFocused = v)
	);

	// Mark toggles mirror the toolbar's aria-pressed (toolbar.tb.* equivalent
	// via isActive — the bubble has no tb snapshot, so probe directly; a dead
	// editor reads as unpressed).
	//
	// The two header toggles are included: this bubble renders the table
	// actions for KEYBOARD users — the selection-driven route into the table
	// UI, alongside the handle bubbles, which are ordinary tab stops and DO have
	// a keyboard path of their own (a `detail === 0` activation focuses the
	// bubble's first row). Both routes existed; this one used to render the
	// toggles with no state at all, so "Toggle header row" was indistinguishable
	// from a header row that was already on. Caret-scoped, not band-scoped: a
	// bubble has no handle, and the dispatch below acts on the caret's
	// row/column, so the walk is `table-handles.ts`'s `caretHeaderPressedState`.
	const headerState = $derived.by(() => {
		if (!tableActions.length) return null;
		const ed = activeEditor();
		return ed ? caretHeaderPressedState(ed) : null;
	});

	function bubblePressed(id: string): boolean | undefined {
		if (id === 'toggleHeaderRow') return headerState?.row;
		if (id === 'toggleHeaderColumn') return headerState?.column;
		// `isToggleAction`, the SHARED rule (`editor-menus.ts#TOGGLE_ACTION_IDS`) —
		// the same move as `isCopyAction` a few lines below, for the same reason.
		// This was a hand-written chain of four string comparisons sitting in the
		// middle of a component, so a host registering its own toggle through
		// `registerContextAction` (the documented extension point) got a button
		// that rendered and dispatched but carried no pressed state, with nothing
		// failing. The header toggles answer first because they are band-scoped and
		// read the table's DOM rather than the caret's marks.
		if (!isToggleAction(id)) return undefined;
		try {
			return activeEditor()?.isActive(id) ?? false;
		} catch {
			return false;
		}
	}

	// Inline copy confirmation: the registry keeps the bubble open for
	// copy/copyText so this can flash without a toast system. Single object
	// (not three parallel states): keyed by action + anchor element +
	// anchor-specific extra (href/src for link/image, the selection range
	// for text): the URL string alone collides when two anchors share one
	// href, and the container element alone collides across text selections —
	// a stale timer must not confirm the wrong row. Element + range are
	// stable across scroll-repositions (which only move x/y), so a legit
	// flash survives scrolling but never leaks onto a new anchor.
	type CopiedFlash = { id: string; el: HTMLElement | null; extra: string };
	// `$state.raw`: replaced wholesale on every flash and never field-written.
	// A plain `$state` would deep-proxy the literal, so the read in `copiedFor`
	// would cost a `get` trap on the bubble's hottest render path.
	//
	// The count used to be quoted as "three times PER ACTION PER RENDER", which
	// is what a reader would size a performance decision on. `copiedFor`
	// short-circuits on `copied?.id !== actionId` before its only remaining
	// read, so it costs AT MOST one read per call. The `raw` choice is right for
	// the reason above either way; the stated measurement was not, and a wrong
	// number in a comment about a hot path is worse than none.
	let copied = $state.raw<CopiedFlash | null>(null);
	// `createTimeout` — see `state/defer.ts`. `flashCopied` REPLACES the flash
	// window on every copy (a second copy of a different action restarts the
	// first one's fade), which is a replace, not a coalesce.
	const copiedTimer = createTimeout();
	function anchorExtra(anchor = bubble.contextMenu): string {
		if (!anchor) return '';
		if (anchor.type === 'link') return bubble.linkHref || anchor.href || '';
		if (anchor.src) return anchor.src;
		try {
			const sel = activeEditor()?.state.selection;
			return sel ? `${sel.from}:${sel.to}` : anchor.type;
		} catch {
			return anchor.type;
		}
	}
	onDestroy(() => {
		copiedTimer.destroy();
		// Real teardown of the measure coalescer (the effect above only
		// cancels — it re-runs on every content swap).
		measureCoalescer.destroy();
		// …and of the viewport subscription, which outlives every effect: it was
		// component-scope rather than inside an `$effect` precisely so teardown
		// releases exactly the instance this component created.
		viewport.destroy();
	});
	function flashCopied(actionId: string, anchor = bubble.contextMenu, extra = anchorExtra(anchor)) {
		copied = {
			id: actionId,
			el: anchor?.el ?? null,
			extra
		};
		copiedTimer.set(() => {
			copied = null;
		}, COPY_FLASH_MS);
	}
	function copiedFor(actionId: string): boolean {
		const anchor = bubble.contextMenu;
		if (!anchor || copied?.id !== actionId || copied.el !== anchor.el) return false;
		return copied.extra === anchorExtra();
	}
	// Always-mounted live region reads this (not the per-button label swap).
	// `isCopyAction` is the SHARED rule (see `COPY_ACTION_IDS` in
	// `editor-menus.ts`): the state store's `keepOpen` in `runMenuAction` is
	// the other half of it, and a local copy here is how the two drifted — with
	// a silent failure (no flash, but a spoken "Copied").
	// The smart merge/split action no-ops over a text selection inside one
	// cell — disable it there instead of swallowing the click. Live: the
	// bubble re-renders per selection refresh, so the button tracks the caret.
	// (The tooltip lives on the wrapper span in bubbleButton, so it stays
	// discoverable while disabled — `disabled` suppresses pointer events on
	// the button itself.)
	function isActionDisabled(id: string): boolean {
		if (id !== 'mergeOrSplit') return false;
		try {
			const ed = activeEditor();
			return !ed || !mergeOrSplitEnabled(ed);
		} catch {
			return true;
		}
	}
	async function runBubbleAction(
		action: ContextMenuAction,
		actionType?: 'text' | 'link' | 'image' | 'table'
	) {
		if (action.id === 'open' && unsafeOpen) return;
		const target = bubble.contextMenu;
		const targetExtra = anchorExtra(target);
		// `sameContextTarget`, the store's own predicate (and the counterpart of
		// the `keepOpen` it just applied) — a local `?.el === ?.el` would drop
		// the type half and, worse, would be a third copy of the rule. Read
		// BEFORE the await, because `bubble.contextMenu` is a `$state.raw` the
		// caret and every scroll rewrite: by the time the promise settles the
		// value has moved on, which is the whole point of the check.
		const stillOnTarget = () =>
			sameContextTarget(bubble.contextMenu, target) && anchorExtra(target) === targetExtra;
		const result = bubble.runMenuAction(action, actionType);
		// `settleActionResult`, not a bare `await`. It never rejects, so this line
		// cannot produce the unhandled rejection the raw await did: this function
		// is floated from two `onclick` handlers with no rejection handler
		// anywhere in this file, so a host-registered async action that rejected
		// (a clipboard permission prompt is the built-in case) took the rejection
		// out of the module entirely. The ladder also logs it, so a fault is a
		// console entry and a DECLINE is what reaches the announce below — which
		// is the distinction the two arms of that block were written to make.
		const ok = await settleActionResult(action.id, result);
		// BOTH outcomes are gated, and the failure half was the one that was
		// not. The live region is always-mounted (see `Editor.svelte`), so an
		// ungated write is spoken even after the bubble has moved on — and the
		// only async result producer is a clipboard action, whose rejection
		// (permission prompt, non-secure context) is genuinely later than the
		// click. Move the caret in that window and the user hears "Could not
		// copy" against a selection they never tried to copy. `announce` is
		// teardown-latched, so unmount was already covered; what was missing is
		// still-mounted-but-moved, which is the same guard the success half
		// has always had.
		if (!ok) {
			if (stillOnTarget()) {
				bubble.announce(
					isCopyAction(action.id) ? 'Could not copy' : 'Action could not be completed'
				);
			}
			return;
		}
		if (isCopyAction(action.id) && stillOnTarget()) {
			flashCopied(action.id, target, targetExtra);
			bubble.announce('Copied');
		}
	}
</script>

{#snippet bubbleForm(label: string, form: Snippet)}
	<!-- stopPropagation keeps the bubble's pointerdown-preventDefault
	     from stealing focus while typing in the shared form. Both bubble forms
	     use it, so the wrapper (and the reason for it) is written once. -->
	<div
		class="ed-bubble-form"
		role="group"
		aria-label={label}
		onpointerdown={(e) => e.stopPropagation()}
	>
		{@render form()}
	</div>
{/snippet}

{#snippet imageForm()}
	{@render bubbleForm('Edit image alt text', imageFormInner)}
{/snippet}

{#snippet imageFormInner()}
	<ImageForm
		bind:alt={bubble.contextImageAlt}
		bind:input={bubble.contextImageAltInput}
		{withEditor}
		onclose={closeImageForm}
	/>
{/snippet}

{#snippet editForm()}
	{@render bubbleForm('Edit link', editFormInner)}
{/snippet}

{#snippet editFormInner()}
	<!-- The bind list lives in `BubbleLinkForm`, shared with the toolbar's link
	     panel — see that component's header. `liveHref` rather than
	     `bubble.linkHref` is the one thing that differs here. -->
	<BubbleLinkForm {panel} {bubble} {withEditor} href={liveHref} compact onclose={closeEditForm} />
{/snippet}

{#snippet linkPreviewCard()}
	<!-- Preview card: the URL first (the information you hover for), then
	     labeled actions. The full href sits in `title` so an ellipsis-truncated
	     URL still reveals itself on hover. -->
	<div class="ed-linkcard">
		<div class="ed-linkcard-url">
			<!-- `liveHref`, not `liveTargetUrl` (which `unsafeOpen` reads): the
			     card is the LINK's own preview, and the two coincide here because
			     `setMenu` seeds `linkHref` from the anchor's href. They are not
			     interchangeable in general — `liveTargetUrl` falls back to `src`
			     for an image target, and a card never shows for one. -->
			{#if isSafeHref(liveHref)}
				<a href={liveHref} target="_blank" rel="noopener noreferrer" title={liveHref}>
					{liveHref}
				</a>
			{:else}
				<span title={liveHref}>{liveHref}</span>
			{/if}
		</div>
		<div class="ed-linkcard-actions">
			{#each actions as action (action.id)}
				{@const openDisabled = action.id === 'open' && unsafeOpen}
				{@const copied = isCopyAction(action.id) && copiedFor(action.id)}
				<!-- WCAG 2.5.3 (Label in Name): the accessible name must
				     CONTAIN the visible label. The reason rides in
				     `aria-describedby` via the TipWrap tip, never in the
				     name — naming the button "Unsafe link — not opened"
				     breaks voice control ("click Open link") and leaves AT
				     announcing a label with no visible counterpart. -->
				{@const cardTip = openDisabled ? 'Unsafe link — not opened' : action.label}
				<TipWrap tip={cardTip} disabled={openDisabled} label={action.label}>
					<!-- Stable name AND stable label: `runBubbleAction` announces
					     the copy through the editor-owned polite live region
					     (`bubble.announce`), so flipping the accessible name
					     to "… — copied" announced twice — the name change
					     here, then the live region. The visual confirmation is
					     the Check icon plus the label's own styling. -->
					<button
						type="button"
						class="ed-linkcard-act"
						class:ed-danger={action.danger}
						disabled={openDisabled}
						aria-label={action.label}
						onclick={() => runBubbleAction(action)}
					>
						{#if action.icon}<action.icon class="ed-ic" aria-hidden="true"></action.icon>{/if}
						<span>{action.label}</span>
						{#if copied}<Check class="ed-ic ed-copy-check" aria-hidden="true" />{/if}
					</button>
				</TipWrap>
			{/each}
		</div>
	</div>
{/snippet}

{#snippet paletteTrigger(menuId: CtxPaletteId, label: string, Icon: typeof Palette)}
	<button
		type="button"
		use:panel.triggerAction={menuId}
		class="ed-cmb"
		class:is-on={panel.openMenu === menuId}
		aria-label={label}
		aria-expanded={panel.openMenu === menuId}
		aria-haspopup="dialog"
		data-tip={label}
		onclick={(e) => panel.toggleMenu(menuId, e.currentTarget)}
	>
		<Icon class="ed-ic" aria-hidden="true"></Icon>
	</button>
{/snippet}

{#snippet bubbleButton(
	action: { id: string; label: string; danger?: boolean; icon?: Component },
	tip: string,
	pressed: boolean | undefined,
	actionType?: 'text' | 'link' | 'image' | 'table',
	copied = false
)}
	<!-- Shared wrapper (see TipWrap) so disabled actions stay keyboard-reachable.
	     `pressed` is mirrored so a disabled toggle's state survives the inner
	     button leaving the tab order. The wrapper is this surface's, not shared:
	     `TableHandles` deliberately omits it (it never disables), so only the
	     button chrome is the common part — see `BubbleButton`. -->
	{@const disabled = isActionDisabled(action.id)}
	<TipWrap {tip} {disabled} label={tip} {pressed}>
		<BubbleButton
			{action}
			label={tip}
			{pressed}
			{disabled}
			icon={copied ? Check : undefined}
			iconClass={copied ? 'ed-copy-check' : ''}
			onclick={() => runBubbleAction(action, actionType)}
		/>
	</TipWrap>
{/snippet}

{#snippet actionRow()}
	<!-- Keyboard table section: the selection-driven route into the table UI.
	     A keyboard user has two — this one, and the handle bubbles, which are
	     ordinary tab stops whose `detail === 0` activation focuses their first
	     row. Neither is redundant: a handle only exists while the pointer rests
	     on a table band, so with no pointer involved this is the only route. When
	     the selection sits inside a table the configured table actions render
	     here too. They are caret-scoped (act on the caret's row/column), so the
	     registry dispatch needs no handle anchor. Edit mode only. -->
	<div class="ed-row">
		{#each actions as action (action.id)}
			{#if action.danger}
				<span aria-hidden="true" class="ed-sep ed-sep--tight"></span>
			{/if}
			{@const pal = action.palette ? ctxPalette[action.palette] : undefined}
			{#if pal}
				{@render paletteTrigger(pal.id, action.label, pal.icon)}
			{:else}
				<!-- `copied` hoisted: it re-reads the editor selection and
			     builds a string, and the loop body used to ask for it
			     twice per action. Named `justCopied` so it does not
			     shadow the component-level `copied` flash state.

			     The name passed as `tip` (which IS this button's
			     `aria-label`) stays stable across the copy flash: the
			     confirmation is announced by the editor-owned polite live
			     region in `runBubbleAction`, so a "— copied" suffix here
			     announced twice over — the focused button's own name,
			     then the region. `justCopied` drives the Check icon and
			     the label styling only. -->
				{@const justCopied = isCopyAction(action.id) && copiedFor(action.id)}
				{@render bubbleButton(
					action,
					action.label,
					bubblePressed(action.id),
					undefined,
					justCopied
				)}
			{/if}
		{/each}
		{#if tableActions.length > 0}
			<span aria-hidden="true" class="ed-sep ed-sep--tight"></span>
			{#each tableActions as action (action.id)}
				{#if action.danger}
					<span aria-hidden="true" class="ed-sep ed-sep--tight"></span>
				{/if}
				{@render bubbleButton(action, action.label, bubblePressed(action.id), 'table')}
			{/each}
		{/if}
	</div>
{/snippet}

{#if bubble.contextMenu && (actions.length > 0 || tableActions.length > 0)}
	{@const showForm =
		(bubble.contextMenu.type === 'text' || bubble.contextMenu.type === 'link') &&
		bubble.contextLinkOpen}
	{@const showImageForm = isImage && bubble.contextImageAltOpen}
	<!-- One flag + one label for the three form-ish surfaces: the block below
	     wrote `showCard || showForm || showImageForm` three times over. -->
	{@const isFormSurface = showCard || showForm || showImageForm}
	{@const surfaceLabel = showCard
		? 'Link preview'
		: showImageForm
			? 'Edit image alt text'
			: showForm
				? 'Edit link'
				: 'Editor actions'}
	<div
		bind:this={bubble.contextMenuEl}
		class="ed-bubble"
		class:is-below={bubble.contextMenu.below}
		class:ed-bubble--card={showCard}
		style:left={`${clampedX}px`}
		style:top={`${clampedY}px`}
		role={isFormSurface ? 'dialog' : 'toolbar'}
		aria-label={surfaceLabel}
		aria-orientation={isFormSurface ? undefined : 'horizontal'}
		onpointerdown={(e) => {
			// Buttons preventDefault to keep editor focus; links/inputs keep
			// native behavior (drag, selection, AT focus).
			//
			// The two halves are separate on purpose and neither is
			// `isTypingTarget`: the editable half uses the SHARED selector list
			// (`roving.ts`) rather than a bare `[contenteditable]`, which would
			// also match `[contenteditable="false"]` and any flavor the list does
			// not know about. This guard is not a typing guard — being too WIDE
			// only means one more press keeps its native behavior, so there is
			// no failure either way, but the list is already single-sourced and
			// hand-restating it here is how the flavor list drifts. BOTH lists,
			// interpolated: the previous `a, input, textarea, ${CONTENTEDITABLE_SELECTOR}`
			// spelled the field half inline, and `roving.test.ts` could not see
			// it because it derives its allowance from these very lists.
			const t = e.target as HTMLElement | null;
			if (t?.closest?.(`a, ${TEXT_FIELD_SELECTOR}, ${CONTENTEDITABLE_SELECTOR}`)) return;
			e.preventDefault();
		}}
		onkeydown={bubbleKeys}
		onfocusin={() => (bubble.bubbleFocused = true)}
		onfocusout={onBubbleFocusOut}
	>
		{#if showImageForm}
			{@render imageForm()}
		{:else if showForm}
			{@render editForm()}
		{:else if showCard}
			{@render linkPreviewCard()}
		{:else}
			{@render actionRow()}
		{/if}
	</div>
{/if}
