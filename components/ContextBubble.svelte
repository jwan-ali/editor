<script lang="ts">
	import type { Editor } from '@tiptap/core';
	import type { WithEditor } from '../actions';
	import { Check, Highlighter, Palette } from '@lucide/svelte';
	import { onDestroy, type Snippet } from 'svelte';
	import type { ContextMenuState } from '../state/context-menu.svelte';
	import { sameContextTarget } from '../state/context-menu.svelte';
	import type { PanelState } from '../state/panel.svelte';
	import type { PaletteConfig } from '../state/shell.svelte';
	import { ACTION_FAILED_MESSAGE, type PaletteId } from '../constants';
	import { createRafCoalescer } from '../state/raf-coalesce';
	import {
		editorMenus,
		isCopyAction,
		isHrefGatedAction,
		resolveMenuActionsMemo,
		SELECTION_TABLE_ACTION_IDS,
		type ContextMenuAction,
		type EditorMenusConfig,
		type MenuTargetType
	} from '../editor-menus';
	import { bubbleFocusLatchPair, BUBBLE_CARD_ROVE_SELECTOR } from '../roving';
	import { makeEditorSeam } from '../panel-focus';
	import { observeSize } from '../menu-dom';
	import { createCopyFlash } from '../state/copy-flash.svelte';
	import { createRegistryVersion } from '../state/registry-version.svelte';
	import { track } from '../state/track';
	import { BUBBLE_GAP_PX, clampBubbleY, clampCenter } from '../placement';
	import { createViewportWatch } from '../state/viewport-watch.svelte';
	import ImageForm from './ImageForm.svelte';
	import BubbleLinkForm from './BubbleLinkForm.svelte';
	import LinkPreviewCard from './LinkPreviewCard.svelte';
	import PanelTrigger from './PanelTrigger.svelte';
	import TipWrap from './TipWrap.svelte';
	import BubbleButton from './BubbleButton.svelte';
	import BubbleShell from './BubbleShell.svelte';
	import { createBubbleActionPredicates, isEditorReadingAction } from '../bubble-actions';
	import { fireAndForget } from '../state/defer';

	let {
		bubble,
		panel,
		readonly,
		withEditor,
		editor = null,
		menus = editorMenus,
		palettes
	}: {
		/** The selection/link/image bubble store. */
		bubble: ContextMenuState;
		panel: PanelState;
		readonly: boolean;
		withEditor: WithEditor;
		/**
		 * The live editor INSTANCE, or `null` before it resolves — the surface's ONE
		 * input for the editor, and the reactive edge. `Editor.svelte` re-binds it
		 * on mount and on the load-failure retry, so a `$derived` reading it through
		 * `activeEditor()` re-evaluates when the tiptap chunk resolves; the accessor
		 * it is handed is a getter so the read is at call time rather than at mount.
		 *
		 * It was a PAIR (`getEditor` beside this) folded through
		 * `resolveActiveEditor`'s precedence, which is the shape that can be passed
		 * in the wrong ORDER at three call sites. A caller holding both shapes folds
		 * them where it can see both: `makeEditorSeam(() => resolveActiveEditor(…))`.
		 */
		editor?: Editor | null;
		menus?: EditorMenusConfig;
		/** The palette table from the shell — the same one the toolbar's triggers
		 * open, so the bubble's `ctx*` slots and its icons cannot describe a
		 * different set of palettes from the toolbar's. */
		palettes: Record<PaletteId, PaletteConfig>;
	} = $props();

	// The pair, from one call: `makeEditorSeam` composes the liveness fold with
	// `makeFocusDocument`, and `TableHandles` calls the same helper. ONE accessor
	// goes in — this surface has one shape of the instance, so there is no
	// precedence left to resolve here (see the `editor` prop).
	//
	// Do NOT add a `rawEditor = $derived(editor)` on the theory that a `$derived`
	// needs the value form: `editor` is a PROP, so it is already the tracked edge
	// and the seam reads it through a getter.
	//
	// That is the WHOLE of what the reactive edge is for. The prop tracks the
	// INSTANCE becoming available (the tiptap chunk resolving), not the caret
	// moving inside it. What is NOT tracked is `editor.isActive(...)`, because
	// that reads ProseMirror, not Svelte. `caretTick` is the edge for that, and it
	// is read in `tableActions` / `rowStates` below.
	//
	// The getter is what keeps Svelte's `state_referenced_locally` diagnostic
	// quiet: a prop read at component top level is the value at mount.
	const { activeEditor, focusDocument } = makeEditorSeam(() => editor);

	// One shared empty answer for both deriveds below. A fresh `[]` per evaluation
	// would give the `actions`/`tableActions` derivations a new identity on every
	// keystroke for a value that never changes, which is the churn the memo below
	// exists to stop.
	const EMPTY: readonly ContextMenuAction[] = [];

	/** The same shared empty answer for the MERGED row list — one constant per
	 * shape, because the identity-churn argument above applies to the merge
	 * exactly as it does to its two inputs. */
	const EMPTY_ROWS: readonly { action: ContextMenuAction; actionType: 'table' | undefined }[] = [];

	// The inline copy confirmation's timer, retirement and destroy latch.
	//
	// Declared with the other component-scope stores rather than beside
	// `rowStates` (which reads it through `copiedFor`): a derived CAN be read
	// before its declaration because `$derived` is lazy, so a declaration order
	// that only works by accident turns the next eager reader — an `$inspect`, a
	// top-level `$effect` — into a `Cannot access 'copiedFlash' before
	// initialization` throw at mount.
	type CopiedFlash = { el: HTMLElement | null; extra: string };
	const copiedFlash = createCopyFlash<CopiedFlash>();

	// The reactive edge for HOST REGISTRATIONS. `resolveMenuActionsMemo` is keyed
	// on the registry's own version, but it is a plain module counter, so a
	// `$derived` that calls it does not re-run when `registerContextAction` /
	// `unregisterContextAction` writes. A text bubble survived that because the
	// caret rewrites `contextMenu` every transaction; a link/image bubble has no
	// such invalidation, so a registration made while one was open rendered the
	// previous row set — and an unregister left the row on screen.
	const registry = createRegistryVersion();

	// Derived at component scope (not {@const} in the {#if}) so the
	// top-level snippets below can read them; $derived caches per change.
	//
	// `resolveMenuActionsMemo`, not `resolveMenuActions`. The edge that invalidates
	// this `$derived` is the whole `contextMenu` OBJECT — it is one `$state.raw`
	// signal and the caret rewrites it per keystroke — while the three inputs to the
	// resolution never change. Svelte cannot track a sub-field of a raw signal, so
	// without the memo this re-ran the whole registry walk per keystroke to
	// re-derive a byte-identical array. The memo lives in `editor-menus.ts` so
	// `TableHandles`' band resolver gets it too rather than this being a local fix
	// at one of the call sites.
	const actions = $derived.by(() => {
		// Read inside the body (an eager read registers no dependency).
		track(registry.version);
		return bubble.contextMenu
			? resolveMenuActionsMemo(bubble.contextMenu.type, readonly, menus)
			: EMPTY;
	});
	// The liveness seam on every read of the instance in this file, per the module's
	// liveness vocabulary: a transaction or rAF can land after editor teardown
	// but before shell teardown, and a destroyed instance must read as "no
	// editor" rather than as a state snapshot. `?.` alone does not cover it —
	// the instance is non-null then, just dead.
	//
	// `bubble.caretTick` is read here, and discarded, and that is the point: it is
	// the reactive edge for an editor read that no `$state` participates in.
	// `editor.isActive('table')` is an IMPERATIVE read of ProseMirror state, so a
	// `$derived` recomputes only when something it tracks changes — and nothing in
	// Svelte's graph changes when the caret does.
	//
	// What carried it before was an accident: every caret move that could change
	// the answer also rewrote `bubble.contextMenu`, dragging these along. That
	// stopped being true in two reachable ways, both of which leave a stale answer
	// here — the table section appears/disappears wrongly, and the header toggles
	// below carry an `aria-pressed` describing a row the caret has left: an anchor
	// (link/image) bubble has no selection at all, so nothing about a transaction
	// touches its `contextMenu` while it is open.
	//
	// See `state/caret-tick.svelte.ts` and
	// docs/details/editor-bubbles.md §The caret tick.
	const tableActions = $derived.by(() => {
		// Inside the body: at component scope this would be an EAGER read, which
		// registers no dependency.
		track(bubble.caretTick);
		// …and the same for a host registration, which can add or remove a table
		// action (`menus.table.edit` is resolved through the registry on demand).
		track(registry.version);
		if (
			readonly ||
			bubble.contextMenu?.type !== 'text' ||
			!(activeEditor()?.isActive('table') ?? false)
		)
			return EMPTY;
		// ONLY the selection actions: `mergeOrSplit`. The rest of `menus.table.edit`
		// is the BAND's menu — insert/delete a row or column, toggle a header —
		// addressed by a handle, and `TableHandles` renders it there. Listing the
		// whole section here made the selection popover a second, larger copy of
		// that menu beside a table that already has one. See
		// `SELECTION_TABLE_ACTION_IDS` for the rule and for the host escape hatch.
		return selectionTableActions(menus, registry.version);
	});

	/**
	 * The selection-scoped table list, MEMOIZED on `(menus, registry.version)`.
	 *
	 * `tableActions` re-runs per caret tick to re-answer "is the caret in a
	 * table", and ending it in a fresh `.filter(...)` array gave `rowActions` a
	 * new identity every keystroke. Returning the cached array stops that at the
	 * source (an unchanged value invalidates nothing), which is why there is no
	 * cache on `rowActionKey`. A plain record, not `$state`: it stores an answer
	 * and is never rendered.
	 */
	let selectionTableCache: {
		menus: EditorMenusConfig;
		version: number;
		actions: readonly ContextMenuAction[];
	} | null = null;

	function selectionTableActions(
		menus: EditorMenusConfig,
		version: number
	): readonly ContextMenuAction[] {
		const hit = selectionTableCache;
		if (hit && hit.menus === menus && hit.version === version) return hit.actions;
		// FROZEN like the array it filters: this value is shared by every consumer
		// of the bubble, so a mutating one would poison the cache silently.
		const actions = Object.freeze(
			resolveMenuActionsMemo('table', false, menus).filter((action) =>
				SELECTION_TABLE_ACTION_IDS.includes(action.id)
			)
		);
		selectionTableCache = { menus, version, actions };
		return actions;
	}
	// The three target kinds, each named ONCE: every surface question below is a
	// combination of these, so a re-spelled `type === '…'` beside them is a second
	// answer to the same question that can only drift.
	const isText = $derived(bubble.contextMenu?.type === 'text');
	const isLink = $derived(bubble.contextMenu?.type === 'link');
	const isImage = $derived(bubble.contextMenu?.type === 'image');

	/**
	 * The action row as ONE list: the selection-driven actions, then the
	 * caret-scoped table actions.
	 *
	 * ONE loop, not two: a second loop over the table actions would drop the
	 * palette branch and the copy-confirmation hoist, and the merged `{#each}` is
	 * keyed on `action.id` — Svelte THROWS on a duplicate key, in production too.
	 *
	 * An overlap is SUPPORTED: a host naming one action in both
	 * `menus.text.edit` and `menus.table.edit` gets the text row, and the table
	 * duplicate is dropped. See
	 * docs/details/editor-bubbles.md §The action row is one list.
	 */
	const rowActions = $derived.by(() => {
		// The EMPTY short-circuit `actions`/`tableActions` get above, which
		// `rowActions` did not — so the identity churn the comment there describes
		// stopped for the two inputs but not for the merge built from them. With
		// the bubble CLOSED this still ran per caret tick: the `$effect` that
		// reads `contentKey` — which folds in `rowActionKey`, built from this
		// merge — sits at component top level, so it evaluates on every
		// transaction whether or not anything is rendered, and the merge
		// allocated a `Set` plus an array each time for a value that is empty.
		if (actions === EMPTY && tableActions === EMPTY) return EMPTY_ROWS;
		const rows: { action: ContextMenuAction; actionType: 'table' | undefined }[] = [];
		// A PLAIN `Set`, not a `SvelteSet`: this is function-local scratch built
		// and discarded inside one evaluation, read by no template, no `$derived`
		// and no effect — the same reasoning as `panel.svelte.ts`'s `triggerEls` and
		// `toolbar.svelte.ts`'s `activeAligns`.
		// eslint-disable-next-line svelte/prefer-svelte-reactivity
		const seen = new Set<string>();
		for (const action of actions) {
			seen.add(action.id);
			rows.push({ action, actionType: undefined });
		}
		for (const action of tableActions) {
			if (seen.has(action.id)) continue;
			seen.add(action.id);
			rows.push({ action, actionType: 'table' });
		}
		return rows;
	});
	/**
	 * The row index the group separator is rendered BEFORE, or `-1` when there is
	 * no boundary to draw.
	 *
	 * Both groups must be non-empty: with `actions` empty and `tableActions` not,
	 * `actions.length` is `0` and a separator would become the row's FIRST child
	 * (a host config with `text.edit: []`, or a section whose list is missing,
	 * since `resolveMenuActions` returns `[]` for both). A leading divider reads
	 * as a rendering fault.
	 */
	const groupSeparatorAt = $derived(
		actions.length > 0 && tableActions.length > 0 ? actions.length : -1
	);
	/**
	 * The merged row's actions as ONE string — ids AND labels, in a single pass.
	 *
	 * Read off `rowActions` rather than rebuilt from `actions` + `tableActions`: the
	 * merged list already holds the registry lookups and the cross-section dedupe,
	 * and `contentKey` is re-evaluated on every `contextMenu` write — which for a
	 * text selection is every keystroke, because the target's x/y and the
	 * selection's range both move. Two `map().join()` per keystroke to re-derive a
	 * list the loop two lines above had already walked is the same cost twice, and
	 * the `actions`-ids-plus-`tableActions`-ids spelling was a SECOND source for one
	 * fact: a table action shadowed by a text action appeared twice in that string
	 * and once here.
	 *
	 * The label rides along in the same pass because it answers the same question
	 * — which actions, named how — and it is the half that catches a `menus` swap
	 * keeping the ids identical (`contentKey`'s comment has the defect). Two
	 * deriveds walking `rowActions` separately bought nothing: nothing else reads
	 * either half.
	 *
	 * `JSON.stringify`, not a hand-joined `id:label` string. The ids are safe —
	 * they are literals in the registry — but the LABELS are host-supplied, and a
	 * delimiter join is not injective over arbitrary text: `[{id:'a', label:'b|c'},
	 * {id:'c', label:'d'}]` and `[{id:'a', label:'b|c:d'}]` both spell
	 * `a:b|c|…`, so a row rewritten by a `menus` swap could hash to the key it
	 * already had and leave `contentKey` — and the measured width behind it —
	 * stale, which is the exact defect this key exists to catch. The array form
	 * quotes each half, so the encoding is unambiguous by construction.
	 */
	// No cache: `rowActions` keeps its identity across caret ticks (both inputs
	// are memoized — see `selectionTableActions`), so this serializes once per
	// real change. The old `WeakMap` keyed on the merged array could never hit —
	// a derived re-runs only when a dependency changed.
	const rowActionKey = $derived(
		JSON.stringify(rowActions.map((entry) => [entry.action.id, entry.action.label]))
	);
	// The link PREVIEW card: a link target whose edit form is not open. It was a
	// template `{@const}` only, which meant `bubbleKeys` (script scope) could
	// not ask which surface it was on — and the card needs a different roving
	// selector from the action row. Hoisted so both the template and the key
	// handler read one definition.
	const showCard = $derived(isLink && !bubble.contextLinkOpen);
	/**
	 * Whether the bubble is currently showing one of the three NON-ROW surfaces
	 * (the link preview card, the link form, the alt-text form).
	 *
	 * Component scope rather than `{@const}`s in the block, because the RENDER
	 * GATE reads it — and the gate considers the two action lists only. That is
	 * the same shape of miss `roving.ts` already records as fixed for
	 * `TableHandles` (`resolveBubbleButtons` returning a truthy empty object):
	 * with a host config narrowing a section to an empty list
	 * (`menus.link.edit: []`) the gate was false, so nothing rendered, while
	 * `runMenuAction`, `openLinkForm` and the document-press gate all still
	 * considered a bubble live and `focusEdge(null, …)` was a silent no-op. The
	 * store was live and the surface was not.
	 *
	 * Built from `isText`/`isLink` rather than re-testing `type`: there is one
	 * spelling of "is this target a link", and `showCard` below reads the same
	 * derived, so the form gate and the card gate cannot disagree about the
	 * target they are looking at.
	 */
	const showFormActive = $derived((isText || isLink) && bubble.contextLinkOpen);
	const imageFormActive = $derived(isImage && bubble.contextImageAltOpen);
	/**
	 * WHICH surface, and its name — ONE decision.
	 *
	 * The precedence between the surfaces is here, once, in the order the template
	 * renders (image form, link form, card, action row), and everything downstream
	 * reads `kind`: the shell's label, `isFormSurface`, the card's modifier class
	 * and the two `keys` exceptions. A fifth surface is one `if` and one union
	 * member, and it cannot arrive without a name.
	 */
	type SurfaceKind = 'image' | 'link' | 'card' | 'actions';
	const surface = $derived.by(
		(): {
			kind: SurfaceKind;
			label: string;
			groupLabel: string | null;
			/** Whether anything renders: the gate reads the surface's own answer,
			 * so "live but invisible" is not expressible. */
			visible: boolean;
		} => {
			if (imageFormActive) {
				return {
					kind: 'image',
					label: 'Edit image alt text',
					groupLabel: 'Image alt text',
					visible: true
				};
			}
			if (showFormActive) {
				return { kind: 'link', label: 'Edit link', groupLabel: 'Link details', visible: true };
			}
			if (showCard) return { kind: 'card', label: 'Link preview', groupLabel: null, visible: true };
			return {
				kind: 'actions',
				label: 'Editor actions',
				groupLabel: null,
				visible: actions.length > 0 || tableActions.length > 0
			};
		}
	);
	// Derived FROM the kind rather than re-ORing the three inputs, so "is this a
	// form surface" cannot mean one thing for the render gate and another for the
	// shell's `role`.
	const isFormSurface = $derived(surface.kind !== 'actions');
	// The display href, through the store's own verb rather than as a `||` chain
	// here: the precedence is the MIRROR's contract (anchor side, mark side),
	// and a second spelling of it in a component is how the form's field and the
	// card's URL come to disagree about the same link. `bubble.contextMenu` is
	// read as the argument, so the derivation still tracks the target.
	const liveHref = $derived(bubble.resolveDisplayHref(bubble.contextMenu?.href));
	// The IMAGE half is not part of that mirror: an image target carries `src`
	// and no link at all, so this is the one place the two shapes meet.
	const liveTargetUrl = $derived(liveHref || bubble.contextMenu?.src || '');
	/**
	 * The glyph for a `ContextMenuAction.palette` opened FROM THE BUBBLE.
	 *
	 * Only the ICON lives here. WHICH panel the id opens is
	 * `PaletteConfig.ctxId` in the shell — the same table that owns the label,
	 * the colours and the writer — so this is no longer a second mapping of four
	 * ids onto two panels, which is what it used to be.
	 *
	 * TOTAL over `PaletteId`: a fifth palette fails to compile here instead of
	 * silently rendering a plain button.
	 */
	const PALETTE_ICONS: Record<PaletteId, typeof Palette> = {
		color: Palette,
		highlight: Highlighter,
		ctxColor: Palette,
		ctxHighlight: Highlighter
	};

	// `editLink` comes from the SAME registry as every other bubble action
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
	// TWO edges, stated exactly: this content key AND the `bubble.contextMenuEl`
	// binding read in the effect body below. The element is subscribed too, and
	// deliberately so — a re-open at a new anchor must not clamp against the old
	// element's width — but it is not something a content key can express, so
	// the effect is not the single-edge subscription its neighbours are.
	//
	// ONE content key, because a hand-maintained `void` list misses any `menus`
	// change that keeps the action count identical — and every content swap has
	// to tear down + rebuild the ResizeObserver and cancel the pending measure
	// frame.
	//
	// What it does and does not cover, stated exactly: it joins the MERGED row's
	// action ids AND their LABELS, so it catches a `menus` change that adds or
	// removes an action, and it catches one that keeps the same ids and swaps a
	// label. It does NOT catch one that swaps only an ICON, and that is not a
	// gap in the width: every glyph in the module's icon set is the same square,
	// so an icon swap cannot change the measured width. A label can.
	//
	// The label was the missing half, and the omission was a real defect: a
	// host that swapped a label for a longer one left the cached `bubbleW`
	// stale, so the bubble was clamped against the width it had BEFORE the
	// swap. The ResizeObserver covers it wherever one exists; where
	// `ResizeObserver` is undefined the effect returns early and a label-only
	// swap left the width stale — the case the label half of this key closes.
	//
	// A template literal, not `JSON.stringify([...])`: this re-evaluates on every
	// `contextMenu` write — every keystroke, for a text selection — and the array
	// plus the serializer walk were overhead on four booleans and a string that
	// is ALREADY JSON. `\u0000` keeps the join injective: `rowActionKey` is
	// serializer output, where control characters are escaped, so no label can
	// contain a raw NUL and spell another row's key.
	const contentKey = $derived(
		`${isLink}\u0000${isImage}\u0000${bubble.contextLinkOpen}\u0000${bubble.contextImageAltOpen}\u0000${rowActionKey}`
	);
	$effect(() => {
		track(contentKey);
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
	// above/below, but a tall bubble near the edge would still overflow. The
	// math is `clampBubbleY`'s (placement.ts, where the X half already lives and
	// every sibling clamp is tested); what stays here is the one per-surface
	// question — an unmeasured pill falls back to the raw anchor rather than to
	// a clamp computed against height 0.
	const clampedY = $derived.by(() => {
		const menu = bubble.contextMenu;
		if (!menu) return 0;
		if (bubbleH <= 0) return menu.y + (menu.below ? BUBBLE_GAP_PX : -BUBBLE_GAP_PX);
		return clampBubbleY(menu.y, menu.below, bubbleH, viewport.height, BUBBLE_GAP_PX);
	});

	// LinkForm's Escape/Cancel/Apply routes here instead of panel.closeMenu,
	// which does not apply to the bubble.
	function closeEditForm() {
		// The MARK side of `linkHref`, read through the store's own reader so a
		// third copy of "read the link mark" cannot exist. `markHref` is exported
		// for exactly this: it guards the read and returns `''` on a torn-down
		// editor, so the teardown below only has to decide what the form does next,
		// not how the href was obtained.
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
		// `adoptLinkMirror`, not two property assignments. A `linkHref` setter and a
		// `contextLinkHasLink` setter here make this the module's THIRD writer to a
		// field whose own docstring claims "two sources, two named writers" — and
		// it takes the opposite policy from one of them: `syncHrefFromAnchor`
		// deliberately does not clear when the anchor cannot be read, while this
		// site wants `markHref`'s `''` to land on a torn-down editor. The verb puts
		// the choice in the file that documents both, and moves both fields at once
		// because they always move together.
		bubble.adoptLinkMirror(href, Boolean(href || active));
		bubble.contextLinkOpen = false;
		focusDocument();
	}

	function closeImageForm() {
		bubble.contextImageAltOpen = false;
		focusDocument();
	}

	// The per-action PREDICATES, in `bubble-actions.ts`.
	//
	// They live there so they can be exercised without mounting this component:
	// `pressed`, `disabled`, `state` and `anchorExtra` answer questions about the
	// editor and the anchor, so every case needs a bubble opened on a real anchor
	// plus a stub editor that answered whatever the case was about — and the
	// answers are independent, so one mount carried one assertion.
	// `bubble-actions.test.ts` reaches them directly. `pressed` is not read here:
	// `state` is the row's entry point, and reading both would be the second call
	// per row this exists to remove.
	//
	// WHAT STAYED, and why: `liveTargetUrl` is a `$derived` over state this
	// component owns, and a `$derived` that reads state it does not own belongs in
	// another module. So it is passed as a GETTER — read at call time, which is
	// what keeps the module off the staleness `table-handle-actions.svelte.ts`
	// records as a scar.
	//
	// `getHeaderState` answers `null` and is no longer backed by a derived: the
	// header toggles are BAND actions, so `tableActions` can never contain one
	// (see `SELECTION_TABLE_ACTION_IDS`), and this bubble therefore has no
	// `aria-pressed` to compute. `TableHandles` keeps that question.
	const {
		disabled: isActionDisabled,
		disabledReason: actionDisabledReason,
		state: actionState,
		anchorExtra
	} = createBubbleActionPredicates({
		getEditor: activeEditor,
		getHeaderState: () => null,
		getTargetUrl: () => liveTargetUrl,
		getAnchor: () => ({ linkHref: bubble.linkHref, menu: bubble.contextMenu })
	});

	// The keyboard contract itself moved to `BubbleShell`, which owns the
	// `onkeydown` bridge for both floating surfaces — `role="toolbar"` implies
	// arrow-key navigation, and `roving.ts` is the single source of the rules.
	// What stayed here is the `keys` object it takes, and the two lines of it that
	// are this surface's decision rather than the shared one:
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

	// The focus latch, as ONE call. `bubbleFocusLatch` (the focus-OUT half, with
	// the real logic) is already shared; the focus-IN half and the three-line
	// composition are written out here and, byte-identically, in
	// `TableHandles.svelte`. Both `setMenu` and `closeBubble` gate their
	// `deferDocumentRefocus` reclaim on the value this writes, so a divergence
	// strands the caret on `<body>` or steals it back.
	//
	// Destructure to NAMED locals rather than calling the pair inline at the two
	// props: the names say which half is `onfocus` and which is `onfocusout`, and
	// a swap between two `on…` props compiles. Not for handler identity — Svelte
	// attaches each handler once per element and calls the current function at
	// dispatch, so a fresh closure per render would not re-wrap anything.
	//
	// The getter reads the STORE field where `TableHandles` holds a local
	// `$state`; see the seam's docstring for why it takes a getter at all.
	const { onFocusIn: onBubbleFocusIn, onFocusOut: onBubbleFocusOut } = bubbleFocusLatchPair(
		() => bubble.contextMenuEl,
		(v: boolean) => (bubble.bubbleFocused = v)
	);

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
	// shared with `Editor.svelte`'s readonly copy confirmation. What stays here is
	// the PAYLOAD (the anchor identity, which is this surface's concern and has no
	// counterpart in the other) and the comparison that decides whether the live
	// flash still belongs to what the reader is looking at.
	//
	/** One row's answers — see `rowStates`. */
	type RowState = {
		pressed: boolean | undefined;
		disabled: boolean;
		reason: string | null;
		copied: boolean;
	};
	/**
	 * The action row's per-action answers, computed ONCE per render.
	 *
	 * The row, the shared button snippet and the tip each asked their own
	 * question, and `disabledReason` re-asked `disabled` — so a six-row bubble
	 * parsed the target's href (`isSafeHref`) up to eighteen times per caret
	 * tick while open. `state` is one pass per action (`bubble-actions.ts`).
	 *
	 * `caretTick` is read as the invalidation EDGE: `pressed` and the merge/split
	 * answer are editor reads no Svelte signal tracks (see
	 * `state/caret-tick.svelte.ts`). The copy flash needs no `void` — the store
	 * holds it in `$state.raw`, so a flash invalidates this derived itself.
	 */
	const rowStates = $derived.by(() => {
		// The caret tick is the edge for EDITOR reads — and the gate is the ROWS,
		// not the target type. A text target's rows read the editor, so the tick
		// must be read there; but `pressed` answers for ANY id in
		// `TOGGLE_ACTION_IDS`, and both the registry and that list are host
		// extension points, so a host registering a toggle in `menus.link.edit`
		// gets a row whose answer moves with the caret while this bubble is open on
		// an anchor. Gating on `type === 'text'` (and the reasoning "an anchor has
		// no selection, so a transaction cannot move any row's answer") left that
		// row's `aria-pressed` stale for the whole time the bubble was up.
		//
		// `tableActions` keeps its `type === 'text'` gate because the table BAND is
		// addressed by a caret inside a table, which an anchor bubble cannot be.
		// `isEditorReadingAction` is the one definition of which rows read the
		// editor (see `bubble-actions.ts`).
		if (rowActions.some((entry) => isEditorReadingAction(entry.action.id))) track(bubble.caretTick);
		// A plain record rather than a `Map`: the value is BUILT here and only read
		// by the template, so a reactive map would add a proxy to every lookup for
		// a collection whose lifetime is one render.
		//
		// `Partial`, because an id `rowActions` does not carry is genuinely absent
		// and the template reads it as such (`st?.disabled`, `state: RowState |
		// undefined`). `Record<string, RowState>` claimed every key exists — true
		// of the ids in THIS loop and of nothing else, since the loop is the only
		// writer and the ids come from a host-supplied config.
		const rows: Partial<Record<string, RowState>> = {};
		for (const entry of rowActions) {
			const id = entry.action.id;
			rows[id] = { ...actionState(id), copied: isCopyAction(id) && copiedFor(id) };
		}
		return rows;
	});

	onDestroy(() => {
		copiedFlash.destroy();
		// Real teardown of the measure coalescer (the effect above only
		// cancels — it re-runs on every content swap).
		measureCoalescer.destroy();
		// …and of the viewport subscription, which outlives every effect: it was
		// component-scope rather than inside an `$effect` precisely so teardown
		// releases exactly the instance this component created.
		viewport.destroy();
		// …and the focus LATCH, which the previous three lines left live. This
		// component is mounted from `Editor.svelte` behind
		// `{#if bubble.contextMenu && menus.enabled}`, and `menus` is a live
		// swappable prop — so a host setting `menus.enabled = false` while the
		// link form is open unmounts this bubble with `bubbleFocused` still `true`,
		// and the next close then takes the `refocusIfSlotFree` branch and yanks
		// the caret into a host control the user just clicked. That is the exact
		// failure `refocusIfSlotFree` exists to prevent, so the component that can
		// strand the latch has to be the one that clears it.
		//
		// `releaseFocusLatch` is the store's own verb, not a field write: the latch
		// is the STORE's invariant (both close paths read it to decide whether a
		// close must hand the caret back), and this component is only the thing
		// that can observe the bubble going away without a close — `menus` is a
		// live prop, so setting `enabled = false` while the link form is open
		// unmounts this bubble with the latch still `true`.
		//
		// Not `bubble.close()`: that is the store's teardown and ends in
		// `setMenu(null)`, which `Editor.svelte`'s `shell.destroy()` owns and may
		// be running the other way round.
		bubble.releaseFocusLatch();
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
		// knows — its anchor element and that anchor's "extra" identity. Spelling
		// the rule here AND in `Editor.svelte`'s bar is how a fix lands in the
		// shipped copies and misses the shared one, so it lives in the store.
		return (
			copiedFlash.valueFor(actionId, (live) => {
				if (live.el !== anchor.el) return false;
				return live.extra === anchorExtra(anchor);
			}) !== null
		);
	}
	// Always-mounted live region reads this (not the per-button label swap).
	// `isCopyAction` is the SHARED rule (see `COPY_ACTION_IDS` in
	// `editor-menus.ts`): the state store's `keepOpen` in `runMenuAction` is
	// the other half of it, and a local copy here is how the two drifted — with
	// a silent failure (no flash, but a spoken "Copied").
	async function runBubbleAction(
		action: ContextMenuAction,
		/** `MenuTargetType`, the registry's own vocabulary, rather than a
		 * hand-written copy of it: this value goes to `runMenuAction` and on to
		 * `runContextAction`, so a re-spelled union is a second definition of
		 * "which targets exist" that can drift from the registry's. */
		actionType?: MenuTargetType
	) {
		// The SAME predicate the row's and the card's `disabled` use, so the guard
		// and the attribute cannot drift. The id set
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
		// `runMenuAction` returns the ALREADY-SETTLED `boolean | Promise<boolean>`:
		// the store applies `settleActionResult` once, with its own `finish`, and a
		// rejection is logged there. This surface awaits that value directly, so
		// the "did it work" contract runs once per click.
		//
		// The `await` is still not bare, and that is the other half of the same
		// rule: `settleActionResult` never rejects, so awaiting its result cannot
		// produce the unhandled rejection a bare `await` did. This function is
		// floated from two `onclick` handlers with no rejection handler anywhere in
		// this file, so a host-registered async action that rejected (a clipboard
		// permission prompt is the built-in case) used to take the rejection out of
		// the module entirely.
		const ok = await bubble.runMenuAction(action, actionType);
		// BOTH outcomes are gated, and **the failure half is the one that is easy
		// to forget.** The live region is always-mounted (see `Editor.svelte`), so an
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
				bubble.announce(isCopyAction(action.id) ? 'Could not copy' : ACTION_FAILED_MESSAGE);
			}
			return;
		}
		if (isCopyAction(action.id) && stillOnTarget()) {
			flashCopied(action.id, target, targetExtra);
			bubble.announce('Copied');
		}
	}
	/**
	 * `runBubbleAction` as the surfaces call it: floated WITH its handler.
	 *
	 * Fixing the INNER promise — `settleActionResult` never rejects, which is why
	 * the `.then` above can be a bare `await` — left the OUTER one raw.
	 * `runBubbleAction` is `async`, so any synchronous throw inside it becomes a
	 * rejected promise, and both callers passed it as
	 * `() => runBubbleAction(...)` with nothing downstream: the rejection left the
	 * module as an unhandled one. A floating surface has no status row, so the
	 * whole cost was a console error on a button press. **Fixing a rejection seam
	 * at the inner promise leaves the outer one untouched, and the outer one is
	 * the one the event handler actually calls.**
	 *
	 * The throw is not reachable through the module's own code — every editor read
	 * below is guarded — but two of the values are host-injected on an `internals`
	 * seam (`getEditor` here and `opts.getEditor` in the store), which is the
	 * same reachability `deferDocumentRefocus` documents before guarding itself.
	 * `fireAndForget` makes the pairing unrepresentable rather than conventional,
	 * and it is the module's rule for every other such site.
	 */
	function onBubbleAction(action: ContextMenuAction, actionType?: MenuTargetType): void {
		fireAndForget(runBubbleAction(action, actionType));
	}
</script>

{#snippet bubbleForm(label: string, form: Snippet)}
	<!-- Group wrapper for both bubble forms — the image alt-text form and the
	     link form. Both bubble forms use it, so the wrapper is written once.

	     It carries NO pointer handler, and that is the fix: an
	     `onpointerdown={(e) => e.stopPropagation()}` here looks like it "keeps the
	     bubble's pointerdown-preventDefault from stealing focus
	     while typing in the shared form", and that half is already covered:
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
	     lives only in `BubbleShell`.

	     The group's NAME is not the surface's name. The shell already names the
	     surface — the dialog's own `aria-label` — so a group carrying the same
	     string gave a screen reader "Edit link, dialog" and then "Edit link,
	     group": the second name adds nothing and reads as a stutter. The group
	     names what is INSIDE it, which is the pair of fields. -->
	<div class="ed-bubble-form" role="group" aria-label={label}>
		{@render form()}
	</div>
{/snippet}

<!-- No `imageForm()` / `editForm()` wrappers: they only forwarded to
     `bubbleForm(<label>, <inner>)`, so the `{:else if}` chain two hundred lines
     below could call that directly. Two extra names in the module's most-read
     component, each of which a reader had to resolve to learn which surface the
     branch rendered. -->
{#snippet imageFormInner()}
	<ImageForm
		bind:alt={bubble.contextImageAlt}
		bind:input={bubble.contextImageAltInput}
		{withEditor}
		onclose={closeImageForm}
	/>
{/snippet}

{#snippet editFormInner()}
	<!-- The bind list lives in `BubbleLinkForm`, shared with the toolbar's link
	     panel — see that component's header. `liveHref` rather than
	     `bubble.linkHref` is the one thing that differs here. -->
	<BubbleLinkForm {bubble} {withEditor} href={liveHref} variant="bubble" onclose={closeEditForm} />
{/snippet}

{#snippet linkPreviewCard()}
	<!-- `LinkPreviewCard`, extracted whole. Everything it needs was already a
     member of this file — `actions`, `isActionDisabled`, `copiedFor` and the one
     verb `runBubbleAction` — so nothing here became a new decision; what stays
     behind is the parent's job alone: resolving the editor and building
     `actions`.

     It went into a component rather than remaining a snippet because it carries
     two policies that must not be re-derived: the WCAG 2.5.3 split (the reason
     a button is disabled rides in the tip, never the accessible NAME) and the
     stable name across the copy flash (the announcement is the editor-owned
     live region's job, so the name must not flip too). A snippet is a place
     somebody edits when adding an action, and both rules are invisible in the
     output.

     It also took the "may this href be opened" decision WITH it: the card used
     to take `safe={safeLiveHref}` beside the `href` that answer is a function
     of, so two props had to agree with nothing checking that they did. -->
	<LinkPreviewCard
		href={liveHref}
		{actions}
		disabled={isActionDisabled}
		disabledReason={actionDisabledReason}
		copied={copiedFor}
		onaction={onBubbleAction}
	/>
{/snippet}

{#snippet paletteTrigger(menuId: PaletteId, label: string, Icon: typeof Palette, disabled = false)}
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
     explicitly rather than defaulted.

     `disabled` comes from the row below, so the palette branch and its twin
     one branch down agree on one predicate. -->
	<PanelTrigger {panel} {menuId} {label} class="ed-cmb" {disabled}>
		<Icon class="ed-ic" aria-hidden="true"></Icon>
	</PanelTrigger>
{/snippet}

{#snippet bubbleButton(
	action: Pick<ContextMenuAction, 'id' | 'label' | 'danger' | 'icon'>,
	state: RowState | undefined,
	actionType?: MenuTargetType
)}
	<!-- Shared wrapper (see `TipWrap`) so disabled actions stay keyboard-reachable.
	     `pressed` is mirrored so a disabled toggle's state survives the inner
	     button leaving the tab order. The wrapper is this surface's, not shared:
	     `TableHandles` deliberately omits it (it never disables), so only the
	     button chrome is the common part — see `BubbleButton`.

	     The three answers come in as ONE value from `rowStates`; asking the
	     predicates here again is what made this snippet the row's third call. -->
	{@const disabled = state?.disabled ?? false}
	{@const pressed = state?.pressed}
	{@const copied = state?.copied ?? false}
	<!-- **The reason rides in the TIP, never in the NAME.** The accessible name
	     stays the action's own label (WCAG 2.5.3, Label in Name: a name of
	     "Open — unsafe link" breaks voice control and leaves AT announcing a
	     label with no visible counterpart), and the reason is the tip beside it
	     — which is where it reaches a screen reader as a description.
	     `disabledReason` is the same predicate the link card uses, so this row
	     and the card a few pixels away say the SAME thing about the same
	     disabled control. -->
	{@const tip = state?.reason ?? action.label}
	<TipWrap {tip} {disabled} label={action.label} {pressed}>
		<BubbleButton
			{action}
			label={action.label}
			{pressed}
			{disabled}
			icon={copied ? Check : undefined}
			iconClass={copied ? 'ed-copy-check' : ''}
			onclick={() => onBubbleAction(action, actionType)}
		/>
	</TipWrap>
{/snippet}

{#snippet actionRow()}
	<!-- The table group: ONE action, `mergeOrSplit`, when the selection sits in a
	     table. It is the only table action that acts on the SELECTION; the band
	     actions (insert/delete a row or column, toggle a header) belong to the
	     handles' own menu, which is where the anchor for them lives — see
	     `SELECTION_TABLE_ACTION_IDS`. Edit mode only. -->
	<!-- `role="none"`, and it is load-bearing rather than decorative.
	     `BubbleShell` above is a `role="toolbar"`, and `.ed-row` is `display: flex`
	     — a real box in the accessibility tree, not `display: contents` the way
	     `.ed-tgrid-row` and `.ed-tbc-inner` are. Without `role="none"` the shape
	     is `toolbar` → `generic` → `button`, and a generic element between a
	     composite widget and its widgets interrupts composite-widget navigation:
	     the row's buttons stop being enumerated as toolbar members, which is what
	     TalkBack/VoiceOver toolbar mode and the JAWS virtual cursor rely on.

	     `TableHandles.svelte` renders the SAME `BubbleButton`s as direct children
	     of the same `BubbleShell`, so the two bubbles must agree on exactly the
	     property `BubbleShell` was extracted to unify — the identical defect
	     `Swatches.svelte` was found and fixed for, with `role="none"` at
	     `editor-accessibility.md`'s "a fence that asserts each role is right is
	     not a fence that the roles are correctly NESTED". -->
	<div class="ed-row" role="none">
		{#each rowActions as entry, i (entry.action.id)}
			<!-- The separator BETWEEN the two groups, keyed on the index the
			     table block starts at rather than written out before its own
			     `{#each}`. Same output as the two-loop version. `groupSeparatorAt`
			     is `-1` when there is no boundary, which is what keeps it off the
			     first row. -->
			{#if i === groupSeparatorAt}
				<span aria-hidden="true" class="ed-sep ed-sep--tight"></span>
			{/if}
			<!-- The danger divider obeys the SAME `i > 0` rule the group
			     separator encodes, for the same reason — a leading divider
			     reads as a rendering fault. `removeLink`/`removeImage` both
			     carry `danger: true`, so a host config ordering one first
			     (`menus.link.edit: ['removeLink', 'open']`) painted one as the
			     row's first flex child. The guard is spelled here rather than
			     folded into `groupSeparatorAt` because the two dividers answer
			     different questions: one separates the TEXT and TABLE groups,
			     this one separates a destructive tail from the actions before
			     it, and only the second may fire anywhere in the list. -->
			{#if entry.action.danger && i > 0}
				<span aria-hidden="true" class="ed-sep ed-sep--tight"></span>
			{/if}
			{@const pal = entry.action.palette ? palettes[entry.action.palette] : undefined}
			<!-- ONE state value for BOTH shapes of row, from `rowStates`. The palette
			     branch used to render a bare `PanelTrigger` with no guard, so this
			     row's state had two implementations and the one that ran was the one
			     nobody looked at. Reachable as soon as a host registers an id that
			     declares a `palette` AND the predicate refuses it — an href-gated id
			     is the built-in shape — with `menus` being a host prop.

			     The name passed as `tip` (which IS this button's `aria-label`) stays
			     stable across the copy flash: the confirmation is announced by the
			     editor-owned polite live region in `runBubbleAction`, so a "— copied"
			     suffix here would announce twice — the focused button's own name,
			     then the region. `copied` drives the Check icon and the label styling
			     only. -->
			{@const st = rowStates[entry.action.id]}
			{#if pal}
				{@render paletteTrigger(
					pal.ctxId,
					entry.action.label,
					PALETTE_ICONS[pal.ctxId],
					st?.disabled ?? false
				)}
			{:else}
				{@render bubbleButton(entry.action, st, entry.actionType)}
			{/if}
		{/each}
	</div>
{/snippet}

{#if bubble.contextMenu && surface.visible}
	<!-- `{#key}` on the SURFACE KIND, so the shell is re-created when its ROLE
	     changes rather than having the attribute rewritten in place.

	     The two surface kinds are the two ARIA roles: an action row is a
	     `toolbar`, a form is a `dialog`. Without the key, opening the link form
	     from an action row kept the same `div` and Svelte updated `role` on it —
	     a role change on an element that is already in the accessibility tree,
	     which browsers are free to ignore (the element keeps its old role until
	     it is removed and re-inserted). `aria-orientation` and the keydown
	     handler's axis are derived from the same value, so all three moved while
	     the DOM node stayed, and the live widget could have described itself as a
	     toolbar while behaving as a dialog.

	     The remount costs no focus: each form surface focuses its first field from
	     its own STORE, after the `tick()` that follows the open — the link form in
	     `state/link-form.svelte.ts` (the URL, or the text field when it is empty),
	     the image form in `state/context-menu.svelte.ts` — and leaving one returns
	     to a bubble that had no focus to lose. Not `FormShell`, which renders the
	     fields and owns no focus decision. `bubble.contextMenuEl` is re-bound by
	     `bind:this`, and `closeBubble`'s reclaim reads it at the moment it runs. -->
	{#key isFormSurface}
		<BubbleShell
			bind:element={bubble.contextMenuEl}
			extraClass={surface.kind === 'card' ? 'ed-bubble--card' : ''}
			label={surface.label}
			role={isFormSurface ? 'dialog' : 'toolbar'}
			below={bubble.contextMenu.below}
			left={clampedX}
			top={clampedY}
			onfocus={onBubbleFocusIn}
			onfocusout={onBubbleFocusOut}
			keys={{
				container: bubble.contextMenuEl,
				close: () => bubble.close(),
				focusDocument,
				// The card is not the action row: it leads with the link, and the
				// default selector has no `a` in it, so arrows walked the action
				// buttons and skipped the URL the card exists to show.
				itemSelector: surface.kind === 'card' ? BUBBLE_CARD_ROVE_SELECTOR : undefined,
				// …and it is the one bubble surface that is genuinely TWO-DIMENSIONAL:
				// `LinkPreviewCard` stacks the URL above a row of action buttons, so
				// left/right moves among the actions and up/down moves between the rows.
				// `BubbleShell` otherwise DERIVES the axis from its `role` (a dialog
				// consumes all four; a toolbar consumes left/right — see
				// `editor-keyboard.md`'s rule and `roving.ts#handleBubbleKeys`), so this
				// is the one place that has to
				// state the exception. A card whose markup is reflowed to a single row
				// must drop this to `'horizontal'` with it.
				arrows: surface.kind === 'card' ? 'both' : undefined
			}}
		>
			<!-- `surface.label` is the form group's name too, rather than a second
			     copy of the same sentence: the shell's label and this one describe the
			     same surface, and the string was written out three times (the label
			     chain, the `bubbleForm` call, and `surface`'s own table). -->
			{#if surface.kind === 'image'}
				{@render bubbleForm(surface.groupLabel ?? surface.label, imageFormInner)}
			{:else if surface.kind === 'link'}
				{@render bubbleForm(surface.groupLabel ?? surface.label, editFormInner)}
			{:else if surface.kind === 'card'}
				{@render linkPreviewCard()}
			{:else}
				{@render actionRow()}
			{/if}
		</BubbleShell>
	{/key}
{/if}
