<script module lang="ts">
	// Aliased: `module` and instance scripts share one binding scope, so a bare
	// `Component`/`PaletteId` here is a duplicate identifier beside the instance
	// script's own imports.
	import type { Component as SvelteComponent } from 'svelte';
	import { Highlighter as HighlighterIcon, Palette as PaletteIcon } from '@lucide/svelte';
	import type { PaletteId as PaletteKey } from '../constants';

	/**
	 * The glyph for a `ContextMenuAction.palette` opened FROM THE BUBBLE. WHICH
	 * panel an id opens is `PaletteConfig.ctxId` in the shell — the same table that
	 * owns the label, the colours and the writer. TOTAL over `PaletteId`: a fifth
	 * palette fails to compile here instead of silently rendering a plain button.
	 *
	 * MODULE scope, not component scope: this is a constant table, and a per-mount
	 * literal re-allocated four component references on every mount. The `ctx*`
	 * entries read the BASE record rather than repeating the glyph, so "the bubble
	 * palette looks like the toolbar palette" is one fact instead of two pairs.
	 */
	const BASE_PALETTE_ICONS: Record<'color' | 'highlight', SvelteComponent> = {
		color: PaletteIcon,
		highlight: HighlighterIcon
	};
	const PALETTE_ICONS: Record<PaletteKey, SvelteComponent> = {
		color: BASE_PALETTE_ICONS.color,
		highlight: BASE_PALETTE_ICONS.highlight,
		ctxColor: BASE_PALETTE_ICONS.color,
		ctxHighlight: BASE_PALETTE_ICONS.highlight
	};
</script>

<script lang="ts">
	import type { Editor } from '@tiptap/core';
	import type { WithEditor } from '../actions';
	import { Check } from '@lucide/svelte';
	import { onDestroy, untrack, type Component, type Snippet } from 'svelte';
	import type { ContextMenuState } from '../state/context-menu.svelte';
	import {
		bubbleActionRowVisible,
		isCodeBlockActive,
		isMergeSplitAtEmptyCell,
		isTableActive,
		sameContextTarget
	} from '../state/context-menu.svelte';
	import type { PanelState } from '../state/panel.svelte';
	import type { PaletteConfig } from '../state/shell.svelte';
	import type { EditorLabels } from '../types';
	import {
		ACTION_FAILED_MESSAGE,
		BUBBLE_ACTIONS_LABEL,
		COPY_DONE_MESSAGE,
		COPY_FAILED_MESSAGE,
		IMAGE_FORM_GROUP_LABEL,
		IMAGE_FORM_LABEL,
		LINK_FORM_GROUP_LABEL,
		LINK_FORM_LABEL,
		LINK_PREVIEW_LABEL,
		type PaletteId
	} from '../constants';
	import { createRafCoalescer } from '../state/raf-coalesce';
	import {
		editorMenus,
		isCopyAction,
		isHrefGatedAction,
		resolveCodeBlockSelectionActions,
		resolveMenuActionsMemo,
		resolveSelectionTableActions,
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
		labels,
		palettes
	}: {
		/** The selection/link/image bubble store. */
		bubble: ContextMenuState;
		panel: PanelState;
		readonly: boolean;
		withEditor: WithEditor;
		/**
		 * The live editor INSTANCE, or `null` before it resolves — the surface's ONE
		 * input for the editor, and the reactive edge (read at call time through the
		 * getter `makeEditorSeam` is given). See docs/details/editor-focus.md.
		 */
		editor?: Editor | null;
		menus?: EditorMenusConfig;
		/** Accessible-name overrides (`HostProps.labels`) for this surface's four
		 * names: the action row, the link preview and the two forms. */
		labels?: EditorLabels;
		/** The palette table from the shell — the same one the toolbar's triggers
		 * open, so the bubble's `ctx*` slots and its icons cannot describe a
		 * different set of palettes from the toolbar's. */
		palettes: Record<PaletteId, PaletteConfig>;
	} = $props();

	// ONE accessor in, because this surface has one shape of the instance (see the
	// `editor` prop). The prop tracks the INSTANCE resolving, not the caret moving —
	// `caretTick` is that edge, read in `tableActions` / `rowStates` below.
	const { activeEditor, focusDocument } = makeEditorSeam(() => editor);

	// One shared empty answer for both deriveds below. A fresh `[]` per evaluation
	// would give the `actions`/`tableActions` derivations a new identity on every
	// keystroke for a value that never changes, which is the churn the memo below
	// exists to stop.
	const EMPTY: readonly ContextMenuAction[] = [];

	/** The same shared answer for the MERGED row list — one constant per shape. */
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

	/**
	 * The target's TYPE through its OWN primitive derived: `contextMenu` is a
	 * `$state.raw` the caret replaces per transaction, so a derived returning a
	 * primitive stops the churn at the one value the ladders below need.
	 */
	const menuType = $derived(bubble.contextMenu?.type ?? null);
	/** Whether a target is live, through the same primitive path — read by the
	 * close effect below and by `copiedFor`, so neither subscribes to the raw
	 * object the caret replaces per transaction. */
	const hasMenu = $derived(bubble.contextMenu !== null);
	/**
	 * Whether the caret is inside a code block — the code-block half of the
	 * selection bubble's row rule, and the reactive read of that imperative
	 * probe (see `inTable` below for why the read is `caretTick`). Declared
	 * ABOVE `actions` because that derived consumes it: `$derived` is lazy, but
	 * a declaration order that only works by accident turns the next eager
	 * reader into a throw at mount.
	 */
	const inCodeBlock = $derived.by(() => {
		track(bubble.caretTick);
		return isCodeBlockActive(activeEditor());
	});
	/**
	 * The bubble's ONE collapsed-caret target: an empty spanning cell, where a
	 * split is the only action and there is nothing to select. Declared above
	 * `actions` because that derived consumes it; read off `caretTick` because
	 * the probe is an imperative read.
	 */
	const caretSplitOnly = $derived.by(() => {
		track(bubble.caretTick);
		return isMergeSplitAtEmptyCell(activeEditor());
	});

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
		// `menuType`, not `bubble.contextMenu.type`: reading the raw target object
		// subscribed this to every caret transaction for a value that only moves
		// when the target TYPE changes.
		if (!menuType) return EMPTY;
		// A code block holds neither marks nor a link, so its selection bubble
		// narrows to the copy actions. The SAME resolver is what
		// `bubbleActionRowVisible` counts below, so the rows and the open gate
		// cannot disagree.
		if (menuType === 'text' && inCodeBlock)
			return resolveCodeBlockSelectionActions(menus, readonly);
		// The caret-with-nothing-to-select target carries the table group ALONE.
		if (menuType === 'text' && caretSplitOnly) return EMPTY;
		return resolveMenuActionsMemo(menuType, readonly, menus);
	});
	// `bubble.caretTick` is read through `inTable` and discarded, and that is the
	// point: it is the reactive edge for an IMPERATIVE ProseMirror read
	// (`isActive`), which no `$state` participates in. The instance goes through
	// the liveness seam, and `isTableActive` guards the call, so a destroyed
	// editor reads as "no editor". See `state/caret-tick.svelte.ts` and
	// docs/details/editor-bubbles.md §The caret tick.
	/**
	 * Whether the caret is in a table — this component's half of the SHARED bubble
	 * gate (`bubbleActionRowVisible`), and the one reactive read of the imperative
	 * probe. Both `tableActions` and `surface.visible` consume it, so the rows and
	 * the gate cannot disagree.
	 */
	const inTable = $derived.by(() => {
		track(bubble.caretTick);
		return isTableActive(activeEditor());
	});
	const tableActions = $derived.by(() => {
		// …a host registration can add or remove a table action
		// (`menus.table.edit` is resolved through the registry on demand).
		track(registry.version);
		if (readonly || menuType !== 'text' || !inTable) return EMPTY;
		// ONLY the selection actions: `mergeOrSplit`. The rest of `menus.table.edit`
		// is the BAND's menu — insert/delete a row or column, toggle a header —
		// addressed by a handle, and `TableHandles` renders it there. Listing the
		// whole section here made the selection popover a second, larger copy of
		// that menu beside a table that already has one. See
		// `SELECTION_TABLE_ACTION_IDS` for the rule and for the host escape hatch.
		return resolveSelectionTableActions(menus);
	});

	// The selection-scoped table list is MEMOIZED in `editor-menus.ts`
	// (`resolveSelectionTableActions`), beside the resolver it filters: keeping
	// the identity stable across caret ticks is what stops `rowActions` — and the
	// `rowActionKey` built from it — re-allocating per keystroke.

	/**
	 * The action row as ONE list: selection actions, then caret-scoped table
	 * actions, deduped by id (the `{#each}` key — Svelte throws on a duplicate).
	 * See docs/details/editor-bubbles.md §The action row is one list.
	 */
	const rowActions = $derived.by(() => {
		// The same empty fast path as its two inputs, by LENGTH rather than by
		// identity against a shared constant: this merge allocated a `Set` plus an
		// array per caret tick with the bubble CLOSED, because the top-level
		// `$effect` reading `contentKey` evaluates it on every transaction.
		if (actions.length === 0 && tableActions.length === 0) return EMPTY_ROWS;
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
	 * The merged rows as ONE string — ids AND labels, because a `menus` swap can
	 * keep the ids and change the wording, which changes the measured width.
	 * `JSON.stringify` rather than a delimiter join: the labels are host-supplied,
	 * so `id:label` is not injective over arbitrary text.
	 */
	// No cache: `rowActions` keeps its identity across caret ticks (both inputs
	// are memoized — see `selectionTableActions`), so this serializes once per
	// real change. The old `WeakMap` keyed on the merged array could never hit —
	// a derived re-runs only when a dependency changed.
	const rowActionKey = $derived(
		JSON.stringify(rowActions.map((entry) => [entry.action.id, entry.action.label]))
	);
	/**
	 * WHICH surface, and its name — ONE decision, in the order the template renders,
	 * read by the shell's label, `isDialogSurface`, the card's modifier and the two
	 * `keys` exceptions.
	 *
	 * The target TYPE is read here and nowhere else.
	 *
	 * The render GATE reads this surface's own `visible`, so a host config narrowing
	 * a section to an empty list cannot leave a bubble live and invisible.
	 */
	type SurfaceKind = 'image' | 'link' | 'card' | 'actions';
	// The four surface names, resolved ONCE per render and per name: a host
	// override here, the shipped English in `constants.ts` beside the module's
	// other user-facing text. Locals rather than `??` chains inside the ladder,
	// so each branch keeps the one-line shape the fence reads.
	const imageLabel = $derived(labels?.imageForm ?? IMAGE_FORM_LABEL);
	const imageGroup = $derived(labels?.imageFormGroup ?? IMAGE_FORM_GROUP_LABEL);
	const linkLabel = $derived(labels?.linkForm ?? LINK_FORM_LABEL);
	const linkGroup = $derived(labels?.linkFormGroup ?? LINK_FORM_GROUP_LABEL);
	const previewLabel = $derived(labels?.linkPreview ?? LINK_PREVIEW_LABEL);
	const actionsLabel = $derived(labels?.bubbleActions ?? BUBBLE_ACTIONS_LABEL);
	const surface = $derived.by(
		(): {
			kind: SurfaceKind;
			label: string;
			groupLabel: string | null;
			/** Whether anything renders: the gate reads the surface's own answer,
			 * so "live but invisible" is not expressible. */
			visible: boolean;
		} => {
			const type = menuType;
			// No nested parens in a GUARD: `ContextBubble.test.ts` reads this ladder
			// by matching `if (…) {? return { kind: … }`, and a guard whose inner
			// pair closed first dropped its branch from the list the fence compared.
			const linkLike = type === 'text' || type === 'link';
			if (type === 'image' && bubble.contextImageAltOpen) {
				return {
					kind: 'image',
					label: imageLabel,
					groupLabel: imageGroup,
					visible: true
				};
			}
			if (linkLike && bubble.contextLinkOpen) {
				return { kind: 'link', label: linkLabel, groupLabel: linkGroup, visible: true };
			}
			if (type === 'link') {
				return { kind: 'card', label: previewLabel, groupLabel: null, visible: true };
			}
			// THE shared gate, not a second copy of `actions.length || …`: the store
			// refuses to OPEN a target this function answers `false` for, so a host
			// config that empties a section cannot be honoured by one side and
			// hidden by the other.
			//
			// The caret-only target asks the TABLE GROUP instead: its text rows are
			// suppressed above, so the shared predicate would answer `true` for rows
			// that are not rendered — a pill with nothing in it.
			return {
				kind: 'actions',
				label: actionsLabel,
				groupLabel: null,
				visible: menuType
					? caretSplitOnly
						? tableActions.length > 0
						: bubbleActionRowVisible(menuType, menus, readonly, inTable, inCodeBlock)
					: false
			};
		}
	);
	// Derived FROM the kind rather than re-ORing the target flags, so "is this a
	// labelled popup rather than the action row" cannot mean one thing for the
	// render gate and another for the shell's `role`.
	//
	// Named for the ROLE it selects, not for the forms: the link preview CARD is
	// in this set too (it is a labelled popup with its own controls), so a name
	// saying "form" described two of the three surfaces and read as a mistake at
	// the `role=` below.
	const isDialogSurface = $derived(surface.kind !== 'actions');
	/**
	 * A target the surface cannot render is not an open bubble. `menus` is a live
	 * host prop, so narrowing a section to zero rows while its bubble is up used
	 * to leave `contextMenu` set with no DOM behind it: no close choreography, a
	 * focus latch nothing releases, and Escape with nothing to dismiss. The store
	 * already refuses to OPEN such a target (`bubbleActionRowVisible`, which
	 * this gate calls too); this is the same rule applied to a config swap
	 * mid-open.
	 */
	$effect(() => {
		if (hasMenu && !surface.visible) untrack(() => bubble.close());
	});
	/**
	 * `BubbleShell`'s keyboard options, derived once per surface. The two
	 * card-only entries are this surface's decision: the card is not the action
	 * row (so it takes `BUBBLE_CARD_ROVE_SELECTOR`) and it is the one
	 * two-dimensional surface. `BubbleShell` otherwise derives the axis from its
	 * `role`, so a card whose markup becomes one row must drop `arrows` with it.
	 */
	const bubbleKeys = $derived({
		container: bubble.contextMenuEl,
		close: () => bubble.close(),
		focusDocument,
		itemSelector: surface.kind === 'card' ? BUBBLE_CARD_ROVE_SELECTOR : undefined,
		arrows: surface.kind === 'card' ? ('both' as const) : undefined
	});
	// The target's own fields, each read through a PRIMITIVE derived. `contextMenu`
	// is a `$state.raw` the caret replaces per transaction, so a derivation that
	// read it directly re-evaluated on every keystroke — the three below did, and
	// each returned the same primitive. A derived returning a primitive is what
	// stops the churn: its own consumers only invalidate when the VALUE moves.
	const menuHref = $derived(bubble.contextMenu?.href);
	const menuSrc = $derived(bubble.contextMenu?.src);
	const menuX = $derived(bubble.contextMenu?.x ?? 0);
	const menuY = $derived(bubble.contextMenu?.y ?? 0);
	const menuBelow = $derived(bubble.contextMenu?.below ?? false);
	// The display href, through the store's own verb: the precedence is the
	// MIRROR's contract (anchor side, mark side), read as the argument so the
	// derivation still tracks the target.
	const liveHref = $derived(bubble.resolveDisplayHref(menuHref));
	// The IMAGE half is not part of that mirror: an image target carries `src`
	// and no link at all, so this is the one place the two shapes meet.
	const liveTargetUrl = $derived(liveHref || menuSrc || '');
	// `editLink` comes from the SAME registry as every other bubble action
	// (it renders inside the shared `{#each}` with no bespoke button), so a host
	// that relabels it via `menus.link.edit` or overrides it through
	// `registerContextAction` is honored. A hand-built literal outside the loop
	// would silently ignore both.

	// Viewport clamping for the centered bubble: the template anchors it at the
	// midpoint and centers via translate(-50%), so an edge anchor would push half
	// the bubble off-screen. The bubble measures its own width after render and
	// clamps through the same `clampCenter` primitive the panels use, with a
	// ResizeObserver for content swaps; unmeasured (first frame, jsdom) falls back
	// to the raw anchor.
	let bubbleW = $state(0);
	let bubbleH = $state(0);
	// The viewport, as REACTIVE state — a `$derived` cannot track the plain
	// `getViewport()` call the clamp below needs. The subscription, the snapshot
	// and the coalesced read live in `state/viewport-watch.svelte.ts`, which
	// `TableHandles` also uses; only the Y clamp is this surface's own.
	const viewport = createViewportWatch();
	// Measurement reads (getBoundingClientRect forces layout) are coalesced to one
	// rAF per burst: content swaps and the ResizeObserver can otherwise fire
	// several synchronous reads per frame. One rect read, not offsetWidth +
	// offsetHeight — two property reads force two layouts back-to-back.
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
	// ONE content key: a hand-maintained `void` list misses a `menus` change that
	// keeps the action count identical, and every content swap has to tear down and
	// rebuild the observer. `surface.kind` is the swap half — it changes on exactly
	// the surface changes the old target/open flags spelled out — and the key joins
	// the merged row's ids AND labels, because a label swap changes the measured
	// width while an icon swap cannot (every glyph in the set is the same square).
	// `\u0000` keeps the join injective: `rowActionKey` is serializer output, so no
	// label can contain a raw NUL and spell another row's key.
	const contentKey = $derived(`${surface.kind}\u0000${rowActionKey}`);
	// `hasMenu` is declared with the other primitives above: this effect must run
	// on open/close/content/element change and NOT per keystroke — a raw read here
	// forced a layout plus a fresh observer every transaction.
	$effect(() => {
		if (!hasMenu) {
			bubbleW = 0;
			bubbleH = 0;
			return;
		}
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
	const clampedX = $derived(bubbleW > 0 ? clampCenter(menuX, bubbleW, viewport.width) : menuX);
	// Y-clamp for tall surfaces (link card + edit form): the flip decides
	// above/below, but a tall bubble near the edge would still overflow. The
	// math is `clampBubbleY`'s (placement.ts, where the X half already lives and
	// every sibling clamp is tested), INCLUDING the unmeasured answer: the
	// primitive's `height <= 0` branch returns the raw anchor, so restating it
	// here would be a second spelling of one rule.
	const clampedY = $derived(
		clampBubbleY(menuY, menuBelow, bubbleH, viewport.height, BUBBLE_GAP_PX)
	);

	// LinkForm's Escape/Cancel/Apply routes here instead of panel.closeMenu,
	// which does not apply to the bubble.
	function closeEditForm() {
		// The MARK side of `linkHref`, through the store's own reader: it guards the
		// read and returns `''` on a torn-down editor.
		const ed = activeEditor();
		const href = bubble.markHref(ed);
		// `isActive` is a SEPARATE probe that can throw on its own on a destroyed
		// editor, so it keeps its own guard rather than joining the reader.
		let active: boolean;
		try {
			active = typeof ed?.isActive === 'function' && ed.isActive('link');
		} catch {
			active = false;
		}
		// `adoptLinkMirror`, not two property assignments: it moves both fields at once
		// (they always move together) and it WANTS `markHref`'s `''` to land, which is
		// the opposite policy to `syncHrefFromAnchor`'s.
		bubble.adoptLinkMirror(href, Boolean(href || active));
		// A FORM-owned close, not a funnel reset: it keeps `linkHref` for the
		// preview card this close returns to, which the store's
		// `closeSubordinateForms` would clear with the flag.
		bubble.contextLinkOpen = false;
		focusDocument();
	}

	function closeImageForm() {
		// Same as `closeEditForm`: this closes the form surface, not the bubble's
		// whole subordinate set.
		bubble.contextImageAltOpen = false;
		focusDocument();
	}

	// The per-action PREDICATES, from `bubble-actions.ts` — testable without a mount.
	// `liveTargetUrl` goes in as a GETTER because it is a `$derived` over state this
	// component owns; `getHeaderState` answers `null` because the header toggles are
	// BAND actions and never appear on `tableActions`.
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

	// The focus latch, as ONE call. The focus-IN half and the composition are
	// written out here and in `TableHandles.svelte`; both `setMenu` and `closeBubble`
	// gate their `deferDocumentRefocus` reclaim on the value this writes.
	//
	// Named locals, not an inline call at the props: a swap between two `on…` props
	// compiles.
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
	// The window, the retirement and the destroy latch are `createCopyFlash`'s
	// (`state/copy-flash.svelte.ts`, exposed to a host on the `internals` seam; this
	// surface is its only production caller). What stays here is the PAYLOAD (the
	// anchor identity, which is this surface's concern) and the comparison that
	// decides whether the live flash still belongs to what the reader is looking at.
	//
	/** The anchor ELEMENT as a primitive: `copiedFor` (every copy row) must not
	 * subscribe to the raw `bubble.contextMenu`. `menuExtra` below DOES subscribe
	 * (`anchorExtra` reads the target's fields). Declared ABOVE `rowStates`. */
	const menuAnchorEl = $derived(bubble.contextMenu?.el ?? null);
	const menuExtra = $derived(anchorExtra());

	/** One row's answers — see `rowStates`. */
	type RowState = {
		pressed: boolean | undefined;
		disabled: boolean;
		reason: string | null;
		copied: boolean;
	};
	/**
	 * The action row's per-action answers, computed ONCE per render: the row, the
	 * button snippet and the tip all read this map. The caret tick is the
	 * invalidation EDGE for the editor reads.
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
		// `Object.create(null)`, not `{}`: the keys are host-supplied action ids,
		// and `rows['__proto__'] = …` on an object literal sets the MAP's
		// prototype instead of adding a row — after which every id absent from
		// the map resolves to that object rather than `undefined`. A null-prototype
		// record keeps the lookup honest without a reactive `Map`.
		const rows: Partial<Record<string, RowState>> = Object.create(null);
		for (const entry of rowActions) {
			const id = entry.action.id;
			rows[id] = { ...actionState(id), copied: isCopyAction(id) && copiedFor(id) };
		}
		return rows;
	});

	// The `{#key isDialogSurface}` remount replaces the subtree that may hold
	// focus, and a removed focused node does not reliably fire `focusout` — so
	// the latch is released at the same boundary the shell is rebuilt at. This
	// effect's cleanup is ALSO the component's teardown release: Svelte runs
	// effect cleanups at destroy, so it already covers the unmount case `onDestroy`
	// used to handle separately. One invariant, one writer.
	$effect(() => {
		track(isDialogSurface);
		return () => bubble.releaseFocusLatch();
	});

	// The registry subscription's own root scope — see `createRegistryVersion`.
	onDestroy(registry.destroy);
	onDestroy(() => {
		copiedFlash.destroy();
		// Real teardown of the measure coalescer (the effect above only
		// cancels — it re-runs on every content swap).
		measureCoalescer.destroy();
		// …and of the viewport subscription, which outlives every effect: it was
		// component-scope rather than inside an `$effect` precisely so teardown
		// releases exactly the instance this component created.
		viewport.destroy();
		// The focus LATCH is deliberately NOT released here. The `{#key
		// isDialogSurface}` effect above owns that release, and its cleanup runs at
		// destroy as well as at every swap — so it already covers the case this
		// line existed for (the live `menus` prop going `enabled = false` while the
		// link form is open unmounts the bubble with `bubbleFocused` still `true`).
		// A second release here would be a second writer of the store's own
		// invariant (`context-menu.svelte.ts#releaseFocusLatch`), which is the shape
		// that grows a third one the next time a surface is added.
	});
	/** Both identity halves are REQUIRED: the only caller already holds them, and
	 * defaults here would re-read the store at call time — a second, unpaired
	 * read of the very fields the caller just compared. */
	function flashCopied(actionId: string, anchor: typeof bubble.contextMenu, extra: string) {
		copiedFlash.flash(actionId, { el: anchor?.el ?? null, extra });
	}
	function copiedFor(actionId: string): boolean {
		if (!hasMenu) return false;
		const el = menuAnchorEl;
		const extra = menuExtra;
		// `valueFor`, not a hand-rolled re-test of `live.key` + element + extra:
		// the store owns the "does this flash still belong to what the reader is
		// looking at" rule, and this surface contributes only the half only it
		// knows — its anchor element and that anchor's "extra" identity. A second
		// spelling here is how a fix lands in one surface and misses the other, so
		// the rule lives in the store.
		return (
			copiedFlash.valueFor(actionId, (live) => live.el === el && live.extra === extra) !== null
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
				bubble.announce(isCopyAction(action.id) ? COPY_FAILED_MESSAGE : ACTION_FAILED_MESSAGE);
			}
			return;
		}
		if (isCopyAction(action.id) && stillOnTarget()) {
			flashCopied(action.id, target, targetExtra);
			bubble.announce(COPY_DONE_MESSAGE);
		}
	}
	/**
	 * `runBubbleAction` is `async`, so a synchronous throw inside it becomes a
	 * rejected promise, and both callers float it with no handler downstream.
	 * `fireAndForget` makes that pairing unrepresentable rather than conventional.
	 */
	function onBubbleAction(action: ContextMenuAction, actionType?: MenuTargetType): void {
		fireAndForget(runBubbleAction(action, actionType));
	}
</script>

{#snippet bubbleForm(label: string, form: Snippet)}
	<!-- No pointer handler: an `onpointerdown` here would halt native propagation
	     and hide the press from `doc-listeners.ts`. The group names the FIELDS; the
	     shell already names the surface. -->
	<div class="ed-bubble-form" role="group" aria-label={label}>
		{@render form()}
	</div>
{/snippet}

{#snippet imageFormInner()}
	<ImageForm
		bind:alt={bubble.contextImageAlt}
		bind:input={bubble.contextImageAltInput}
		{withEditor}
		{labels}
		onclose={closeImageForm}
	/>
{/snippet}

{#snippet editFormInner()}
	<!-- The bind list lives in `BubbleLinkForm`, shared with the toolbar's link
	     panel — see that component's header. `liveHref` rather than
	     `bubble.linkHref` is the one thing that differs here. -->
	<BubbleLinkForm
		{bubble}
		{withEditor}
		href={liveHref}
		variant="bubble"
		{labels}
		onclose={closeEditForm}
	/>
{/snippet}

{#snippet linkPreviewCard()}
	<!-- Two policies travel with the card — WCAG 2.5.3's tip-not-name split and a
     stable name across the copy flash — plus the "may this href be opened" gate
     (derived, never a second prop). See docs/details/editor-accessibility.md. -->
	<LinkPreviewCard
		href={liveHref}
		{actions}
		disabled={isActionDisabled}
		disabledReason={actionDisabledReason}
		copied={copiedFor}
		onaction={onBubbleAction}
	/>
{/snippet}

{#snippet paletteTrigger(
	menuId: PaletteId,
	label: string,
	Icon: Component,
	disabled = false,
	reason: string | null = null
)}
	<!-- `PanelTrigger` + `TipWrap`, ONE tree for both states so flipping `disabled`
	     never unmounts the trigger that holds focus. `ed-cmb` is a FUNCTIONAL class:
	     `roving.ts`'s `BUBBLE_ROVE_SELECTOR` keys this surface's arrow nav on it.
	     The reason rides in the tip, never in the name (WCAG 2.5.3). -->
	{@const tip = reason ?? label}
	<TipWrap {tip} {disabled} {label} description={reason ?? undefined}>
		<!-- `dataTip={null}`: this wrapper owns the tip. The trigger's own
		     `data-tip` would otherwise be the nearest one to the pointer and the
		     reason above would never show — see `PanelTrigger`'s `dataTip`. -->
		<PanelTrigger {panel} {menuId} {label} class="ed-cmb" {disabled} dataTip={null}>
			<Icon class="ed-ic" aria-hidden="true"></Icon>
		</PanelTrigger>
	</TipWrap>
{/snippet}

{#snippet bubbleButton(
	action: Pick<ContextMenuAction, 'id' | 'label' | 'danger' | 'icon'>,
	state: RowState | undefined,
	actionType?: MenuTargetType
)}
	<!-- `TipWrap` keeps a disabled action keyboard-reachable and mirrors `pressed`;
	     the three answers arrive as ONE `rowStates` value. See `BubbleButton`. -->
	{@const disabled = state?.disabled ?? false}
	{@const pressed = state?.pressed}
	{@const copied = state?.copied ?? false}
	<!-- **The reason rides in the TIP, never in the NAME** (WCAG 2.5.3) — see
	     docs/details/editor-accessibility.md §Label in Name. `disabledReason` is
	     the same predicate the link card uses, so this row and the card a few
	     pixels away say the SAME thing about the same disabled control. -->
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
	<!-- `role="none"` is load-bearing: `BubbleShell` is a `role="toolbar"` and
	     `.ed-row` is a real flex box, so without it a `generic` node sits between the
	     composite widget and its widgets and the row stops being enumerated as
	     toolbar members. -->
	<div class="ed-row" role="none">
		{#each rowActions as entry, i (entry.action.id)}
			<!-- ONE divider rule, so a row that is BOTH the group boundary and the
			     first danger action cannot paint two separators side by side. The
			     boundary index is `-1` when there is no boundary (which keeps it off
			     the first row), and the danger arm carries the same `i > 0`. The
			     overlap is unreachable only while `SELECTION_TABLE_ACTION_IDS` holds
			     one non-danger id — a guard in another file, and `menus` is
			     host-swappable, so the rule is stated here instead. -->
			{#if i === groupSeparatorAt || (entry.action.danger && i > 0)}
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
					st?.disabled ?? false,
					st?.reason ?? null
				)}
			{:else}
				{@render bubbleButton(entry.action, st, entry.actionType)}
			{/if}
		{/each}
	</div>
{/snippet}

{#if hasMenu && surface.visible}
	<!-- `{#key}` on the surface KIND, so the shell is re-created when its ROLE
	     changes: a `role` swapped in place on a node already in the a11y tree is
	     one browsers may ignore, and `aria-orientation` plus the keydown axis
	     move with it. The remount costs no focus — each form surface focuses its
	     own first field from the store, after the open's `tick()`. -->
	{#key isDialogSurface}
		<BubbleShell
			bind:element={bubble.contextMenuEl}
			extraClass={surface.kind === 'card' ? 'ed-bubble--card' : ''}
			label={surface.label}
			role={isDialogSurface ? 'dialog' : 'toolbar'}
			tabindex={isDialogSurface ? -1 : undefined}
			below={menuBelow}
			left={clampedX}
			top={clampedY}
			onfocus={onBubbleFocusIn}
			onfocusout={onBubbleFocusOut}
			keys={bubbleKeys}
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
