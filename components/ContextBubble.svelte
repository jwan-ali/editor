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
	import {
		editorMenus,
		isCopyAction,
		isHrefGatedAction,
		isToggleAction,
		resolveMenuActions,
		type ContextMenuAction,
		type EditorMenusConfig
	} from '../editor-menus';
	import { isSafeHref } from '../link-url';
	import { bubbleFocusIn, bubbleFocusLatch, BUBBLE_CARD_ROVE_SELECTOR } from '../roving';
	import { makeEditorSeam } from '../panel-focus';
	import { observeSize } from '../menu-dom';
	import { createCopyFlash } from '../state/copy-flash.svelte';
	import { BUBBLE_GAP_PX, VIEWPORT_MARGIN_PX, clampCenter } from '../placement';
	import { createViewportWatch } from '../state/viewport-watch.svelte';
	import ImageForm from './ImageForm.svelte';
	import BubbleLinkForm from './BubbleLinkForm.svelte';
	import LinkPreviewCard from './LinkPreviewCard.svelte';
	import PanelTrigger from './PanelTrigger.svelte';
	import TipWrap from './TipWrap.svelte';
	import BubbleButton from './BubbleButton.svelte';
	import BubbleShell from './BubbleShell.svelte';
	import { mergeOrSplitEnabled, caretHeaderPressedState, headerAxisFor } from '../table-handles';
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
	// The pair, from one call — `makeEditorSeam` composes `resolveActiveEditor`
	// with `makeFocusDocument`, and `TableHandles` builds the same two bindings
	// separately. Two lines is not much, but it is not zero: this is where someone
	// re-derives "the editor this surface was given", and the `editor ??
	// getEditor()` precedence is the half that could be resolved one way here and
	// the other way there.
	//
	// `rawEditor` used to sit here as well — a `$derived(editor)` the file's own
	// comment justified as "the value form, for the `$derived` dependency". It was
	// unnecessary: `editor` is a PROP, so it is already the tracked edge and
	// `resolveActiveEditor` reads it directly. Four other `$derived`s in this file
	// call `activeEditor()` with no alias at all. The prop's docstring is still
	// right about `getEditor` being the UNTRACKED fallback; it was only ever wrong
	// about needing a second spelling of the tracked half.
	//
	// `focusDocument`'s ORDER is the policy and now lives with it in
	// `panel-focus.ts`: read liveness first (a `focusEditor` on a destroyed
	// instance is a no-op, but passing one at all means the caller has to know
	// that), then reclaim WITHOUT scrolling. A caller that wanted the caret
	// visible would call `focusedChain` itself.
	//
	// Both wrapped, not just `editor`. Svelte's `state_referenced_locally`
	// diagnostic fires on EITHER prop read at component top level, and it is a
	// heuristic that does not know a function prop is already a live accessor —
	// so `() => getEditor()` costs one arrow call to satisfy a rule the
	// alternative violates for the OTHER argument anyway. Wrapping both keeps the
	// pair symmetrical and means a host that swaps either PROP is honoured, which
	// is what the warning is protecting.
	const { activeEditor, focusDocument } = makeEditorSeam(
		() => getEditor(),
		() => editor
	);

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
		!readonly && bubble.contextMenu?.type === 'text' && (activeEditor()?.isActive('table') ?? false)
			? resolveMenuActions('table', false, menus)
			: []
	);
	const isLink = $derived(bubble.contextMenu?.type === 'link');
	const isImage = $derived(bubble.contextMenu?.type === 'image');

	/**
	 * The action row as ONE list: the selection-driven actions, then the
	 * caret-scoped table actions.
	 *
	 * This was two `{#each}` loops over `actions` and `tableActions` with the
	 * ladder written out twice, and the second copy was quietly NARROWER — it
	 * omitted the palette branch and the copy-confirmation hoist the first had.
	 * That is harmless only while `tableActions` contains no palette id and no
	 * copy id, which is a property of a host's `menus.table.edit` array rather
	 * than of this file, so a host adding `'ctxColor'` to the table section got
	 * a row of dead buttons with no warning.
	 *
	 * `justCopied` is deliberately NOT folded in: it re-reads the editor
	 * selection on every evaluation, and it stays an `{@const}` in the loop body
	 * so it is read per action rather than once per list.
	 */
	const rowActions = $derived([
		...actions.map((action) => ({ action, actionType: undefined as 'table' | undefined })),
		...tableActions.map((action) => ({ action, actionType: 'table' as const }))
	]);
	/** Where the table block starts, so the group separator is rendered once. */
	const primaryRowCount = $derived(actions.length);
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

	// "May this target be OPENED", because the answer is needed in three places —
	// the click guard, the button's `disabled`, and the tip that explains WHY it
	// is disabled — and the first two had to agree or the button would render
	// enabled and then silently do nothing (or the reverse: disabled while the
	// registry would have allowed it). It is a `$derived` rather than a helper so
	// all three read the same memoized value within a render.
	//
	// Paired with `hasTargetUrl`, which is the half that makes the answer mean
	// something. `isSafeHref('')` is `false`, so `unsafeOpen` alone is `true` for a
	// target with no url at all — "no url" and "an unsafe url" are different
	// answers, and only the second one should disable anything. `isActionDisabled`
	// reads both.
	const hasTargetUrl = $derived(liveTargetUrl !== '');
	const unsafeOpen = $derived(!isSafeHref(liveTargetUrl));
	// The CARD's own answer, and it is a separate derived because it is a
	// separate question: the preview card links to the LINK's href, while
	// `liveTargetUrl` falls back to `src` for an image target (a card never
	// shows for one, so the two coincide there — but "coincide" is not the same
	// as "one derived").
	//
	// It exists because the template was calling `isSafeHref(liveHref)` directly,
	// re-running the URL parser on every render of the card, and the comment
	// above `unsafeOpen` claims all three of its readers share ONE memoized
	// value within a render — a claim the fourth reader falsified. Memoize it
	// here so the claim and the code are the same thing.
	const safeLiveHref = $derived(isSafeHref(liveHref));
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
		// `observeSize` (`menu-dom.ts`) owns the guard and the release, so the
		// identity check below is the only thing left here and it cannot drift from
		// the teardown: there is no second statement that has to agree about which
		// element the observer belongs to.
		const release = observeSize(el, (observed) => {
			if (bubble.contextMenuEl === observed) scheduleMeasure(observed);
		});
		return () => {
			release();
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
		// `adoptLinkMirror`, not two property assignments. The store used to
		// export a `linkHref` setter and a `contextLinkHasLink` setter, which
		// made this the module's THIRD writer to a field whose own docstring
		// claims "two sources, two named writers" — and it took the opposite
		// policy from one of them: `syncHrefFromAnchor` deliberately does not
		// clear when the anchor cannot be read, while this site wants
		// `markHref`'s `''` to land on a torn-down editor. The verb puts the
		// choice in the file that documents both, and moves both fields at once
		// because they always move together.
		bubble.adoptLinkMirror(href, Boolean(href || active));
		bubble.contextLinkOpen = false;
		focusDocument();
	}

	function closeImageForm() {
		bubble.contextImageAltOpen = false;
		focusDocument();
	}

	// The keyboard contract itself moved to `BubbleShell`, which owns the
	// `onkeydown` bridge for both floating surfaces — `role="toolbar"` implies
	// arrow-key navigation, and `roving.ts` is the single source of the rules.
	// What stayed here is the `keys` object it takes, and the one line of it that
	// is this surface's decision rather than the shared one:
	//
	//  - `itemSelector`: the card is not the action row, so it passes
	//    `BUBBLE_CARD_ROVE_SELECTOR`; with the default, arrows walked the action
	//    buttons and skipped the URL the card exists to show.
	//  - `focusDocument`: the local composition of `activeEditor()` and
	//    `focusEditor`, so this passes the function itself. It is here rather than
	//    left to `bubble.close()`'s own `deferDocumentRefocus` because that
	//    deferral self-suppresses while this bubble is still mounted — Svelte
	//    unmounts asynchronously, so the deferred check runs too early and the
	//    caret would land on `<body>`. See `focusEditor`.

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
		// The AXIS is `table-handles.ts#headerAxisFor`'s answer, beside the
		// `headerPressedState` this feeds and beside the two commands it names — not a
		// second hand-written chain. `TableHandles` used to carry its own copy of
		// these two lines, so a rename or a third header action landed `aria-pressed`
		// on the wrong axis in one surface and not the other, invisibly.
		const axis = headerAxisFor(id);
		if (axis) return headerState?.[axis];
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
	//
	// The window, the retirement and the destroy latch are `createCopyFlash`'s,
	// shared with `Editor.svelte`'s readonly copy confirmation — the two were the
	// same shape at two sites against the same `COPY_FLASH_MS`. What stays here is
	// the PAYLOAD (the anchor identity, which is this surface's concern and has no
	// counterpart in the other) and the comparison that decides whether the live
	// flash still belongs to what the reader is looking at.
	type CopiedFlash = { el: HTMLElement | null; extra: string };
	const copiedFlash = createCopyFlash<CopiedFlash>();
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
		copiedFlash.destroy();
		// Real teardown of the measure coalescer (the effect above only
		// cancels — it re-runs on every content swap).
		measureCoalescer.destroy();
		// …and of the viewport subscription, which outlives every effect: it was
		// component-scope rather than inside an `$effect` precisely so teardown
		// releases exactly the instance this component created.
		viewport.destroy();
	});
	function flashCopied(actionId: string, anchor = bubble.contextMenu, extra = anchorExtra(anchor)) {
		copiedFlash.flash(actionId, { el: anchor?.el ?? null, extra });
	}
	function copiedFor(actionId: string): boolean {
		const anchor = bubble.contextMenu;
		if (!anchor) return false;
		// `valueFor`, not a hand-rolled re-test of `live.key` + element + extra:
		// the store owns the "does this flash still belong to what the reader is
		// looking at" rule, and this surface contributes only the half only it
		// knows — its anchor element and that anchor's "extra" identity. The rule
		// used to be spelled here AND in `Editor.svelte`'s bar while the store's
		// own structurally-drift-proof copy had no production caller, so a fix
		// could land in the shipped copies and miss the shared one.
		return (
			copiedFlash.valueFor(actionId, (live) => {
				if (live.el !== anchor.el) return false;
				return live.extra === anchorExtra();
			}) !== null
		);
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
		// `open` is in here, not only at the click guard below. `unsafeOpen`'s own
		// docstring says this derived exists because "the button rendered enabled and
		// then did nothing" — and that is exactly what happened on the ACTION ROW:
		// the link CARD got `disabled={openDisabled}`, while the row went through
		// this predicate, which returned `false` for every id but `mergeOrSplit`.
		// So for a non-link target the Open button rendered live and
		// `runBubbleAction` silently refused.
		//
		// One predicate now drives the guard, the `disabled` attribute and the tip,
		// which is the same "the answer has one home" move as `COPY_ACTION_IDS` and
		// `TOGGLE_ACTION_IDS` beside it. A fourth `'open'` predicate would have been
		// a fourth place to forget.
		//
		// PER ACTION, and that is the half this used to get wrong: the card computed
		// one flag from `isActionDisabled('open')` — which does not reference the
		// loop variable — and applied it to every action it rendered. So an unsafe
		// href disabled `copy`, `editLink` AND `removeLink` too, and all four tips
		// read "Unsafe link — not opened". `editLink`/`removeLink` are the only
		// in-place routes to fixing or deleting an unsafe link, so the unsafe state
		// removed the user's ability to recover from the bubble itself. And the
		// click guard was always per-action, so the attribute and the guard
		// disagreed — the drift the comment above claims to have removed.
		//
		// `HREF_GATED_ACTION_IDS` rather than a local `id === 'open' || id === 'copy'`:
		// `copy` gates on `isSafeHref` in the registry too (an unsafe href on the
		// clipboard executes elsewhere), so it belongs in the disabled set — and it
		// is exactly the id a one-off `=== 'open'` would miss.
		//
		// …but the id alone is too coarse, and the `hasTargetUrl` conjunct is what
		// keeps it honest. `unsafeOpen` is `!isSafeHref(liveTargetUrl)`, and
		// `isSafeHref('')` is false — so on a target with NO url at all (a plain
		// text selection) it reads `true`, and an id-only test disabled `copy`
		// there. That is wrong twice over: the registry's own `copy` resolves
		// `href ?? src` and refuses on a text target, but a HOST may register its
		// own `copy`-id action that does something else entirely (and does —
		// `ContextBubble.test.ts` registers a `copy` override to exercise the
		// announce path). "There is no URL here" is not "this URL is unsafe", and
		// conflating them disables controls that were never gated. Hence: gated
		// only when there IS a target url to have judged.
		if (isHrefGatedAction(id) && hasTargetUrl) return unsafeOpen;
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
		// The SAME predicate the row's and the card's `disabled` use, so the guard
		// and the attribute cannot drift: before this, the card rendered `disabled`
		// and the row rendered live, both for the same `open` action. The id set
		// (`HREF_GATED_ACTION_IDS`), not `action.id === 'open'`, so the guard covers
		// `copy` as well — a live button whose action refuses is the same defect the
		// attribute existed to prevent.
		if (isHrefGatedAction(action.id) && isActionDisabled(action.id)) return;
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
	<!-- Group wrapper for both bubble forms — the image alt-text form and the
	     link form. Both bubble forms use it, so the wrapper is written once.

	     It carries NO pointer handler, which is the fix. It used to
	     `onpointerdown={(e) => e.stopPropagation()}` with a comment saying it
	     "keeps the bubble's pointerdown-preventDefault from stealing focus
	     while typing in the shared form" — and that half was already covered:
	     `BubbleShell`'s own `onpointerdown` returns early for any target
	     matching `TEXT_FIELD_SELECTOR` (`input, textarea`), which is exactly
	     what both forms' fields are. So the handler bought nothing and cost
	     two things:

	     1. `pointerdown` is in Svelte 5's `DELEGATED_EVENTS`, and the
	        delegated walk breaks on `event.cancelBubble`
	        (`dom/elements/events.js`), which also halts NATIVE propagation at
	        the mount root. `doc-listeners.ts`'s `pointerdown` pair sits on
	        `document` in the BUBBLE phase, so neither `tooltip.onDocPointerDown`
	        nor `bubble.onDocPointerDown` ran for any press inside these forms —
	        a visible tooltip survived the press that dismissed it.
	     2. The IDENTICAL form in the toolbar's link panel
	        (`PanelSwitch.svelte`) never had the wrapper, so the same press
	        behaved differently on two surfaces rendering one shared component.

	     Which is the module's own recurring shape: a rule stated once and
	     implemented twice, where the copy was the one that broke it. The rule
	     now lives only in `BubbleShell`, which is where the behaviour it
	     describes already was. -->
	<div class="ed-bubble-form" role="group" aria-label={label}>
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
	<BubbleLinkForm {bubble} {withEditor} href={liveHref} variant="bubble" onclose={closeEditForm} />
{/snippet}

{#snippet linkPreviewCard()}
	<!-- `LinkPreviewCard`, extracted whole. All four things it needs were already
	     members of this file — `safeLiveHref`, `actions`, `isActionDisabled`,
	     `copiedFor` and the one verb `runBubbleAction` — so nothing here became a
	     new decision; what stays behind is the parent's job alone: resolving the
	     editor and building `actions`.

	     It went into a component rather than remaining a snippet because it carries
	     two policies that must not be re-derived: the WCAG 2.5.3 split (the reason
	     a button is disabled rides in the tip, never the accessible NAME) and the
	     stable name across the copy flash (the announcement is the editor-owned
	     live region's job, so the name must not flip too). A snippet is a place
	     somebody edits when adding an action, and both rules are invisible in the
	     output. -->
	<LinkPreviewCard
		href={liveHref}
		safe={safeLiveHref}
		{actions}
		disabled={isActionDisabled}
		copied={copiedFor}
		onaction={runBubbleAction}
	/>
{/snippet}

{#snippet paletteTrigger(menuId: CtxPaletteId, label: string, Icon: typeof Palette)}
	<!-- `PanelTrigger`, and the reason it exists. This block WAS byte-comparable
	     to `Toolbar.svelte`'s `toolDropdown` — same `triggerAction` /
	     `aria-expanded` / `toggleMenu` quadruple — and the two had already
	     drifted on `aria-haspopup`: the toolbar took it as a PARAMETER, with a
	     comment explaining why a name list cannot work when the panel derives its
	     role from its own data, while this one hardcoded `"dialog"`. That was
	     correct only because the bubble's palettes happen to render
	     `PalettePanel`; nothing connected the two facts, so a panel swap would
	     have left the trigger promising a role no longer rendered.

	     `ed-cmb` stays the class because `roving.ts`'s `BUBBLE_ROVE_SELECTOR`
	     keys this surface's arrow-key navigation on it — the class is a
	     functional dependency here, not styling, which is why it is passed
	     explicitly rather than defaulted. -->
	<PanelTrigger {panel} {menuId} {label} class="ed-cmb">
		<Icon class="ed-ic" aria-hidden="true"></Icon>
	</PanelTrigger>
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
		{#each rowActions as entry, i (entry.action.id)}
			<!-- The separator BETWEEN the two groups, keyed on the index the
			     table block starts at rather than written out before its own
			     `{#each}`. Same output as the two-loop version. -->
			{#if i === primaryRowCount}
				<span aria-hidden="true" class="ed-sep ed-sep--tight"></span>
			{/if}
			{#if entry.action.danger}
				<span aria-hidden="true" class="ed-sep ed-sep--tight"></span>
			{/if}
			{@const pal = entry.action.palette ? ctxPalette[entry.action.palette] : undefined}
			{#if pal}
				{@render paletteTrigger(pal.id, entry.action.label, pal.icon)}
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
				{@const justCopied = isCopyAction(entry.action.id) && copiedFor(entry.action.id)}
				{@render bubbleButton(
					entry.action,
					entry.action.label,
					bubblePressed(entry.action.id),
					entry.actionType,
					justCopied
				)}
			{/if}
		{/each}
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
	<BubbleShell
		bind:element={bubble.contextMenuEl}
		extraClass={showCard ? 'ed-bubble--card' : ''}
		label={surfaceLabel}
		role={isFormSurface ? 'dialog' : 'toolbar'}
		orientation={isFormSurface ? undefined : 'horizontal'}
		below={bubble.contextMenu.below}
		left={clampedX}
		top={clampedY}
		onfocus={bubbleFocusIn((v) => (bubble.bubbleFocused = v))}
		onfocusout={onBubbleFocusOut}
		keys={{
			container: bubble.contextMenuEl,
			close: () => bubble.close(),
			focusDocument,
			// The card is not the action row: it leads with the link, and the
			// default selector has no `a` in it, so arrows walked the action
			// buttons and skipped the URL the card exists to show.
			itemSelector: showCard ? BUBBLE_CARD_ROVE_SELECTOR : undefined
		}}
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
	</BubbleShell>
{/if}
