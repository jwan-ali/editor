<script lang="ts">
	import type { Editor } from '@tiptap/core';
	import type { WithEditor } from '../actions';
	import { Check, Highlighter, Palette } from '@lucide/svelte';
	import { onDestroy, type Snippet } from 'svelte';
	import type { ContextMenuState } from '../state/context-menu.svelte';
	import { sameContextTarget } from '../state/context-menu.svelte';
	import type { PanelState } from '../state/panel.svelte';
	import type { PaletteId } from '../constants';
	import { createRafCoalescer } from '../state/raf-coalesce';
	import {
		editorMenus,
		isCopyAction,
		isHrefGatedAction,
		resolveMenuActionsMemo,
		type ContextMenuAction,
		type EditorMenusConfig
	} from '../editor-menus';
	import { bubbleFocusLatchPair, BUBBLE_CARD_ROVE_SELECTOR } from '../roving';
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
	import { caretHeaderPressedState } from '../table-handles';
	import { createBubbleActionPredicates } from '../bubble-actions';
	import { fireAndForget } from '../state/defer';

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

	// The pair, from one call: `makeEditorSeam` composes `resolveActiveEditor`
	// with `makeFocusDocument`, and `TableHandles` calls the same helper — this is
	// where someone re-derives "the editor this surface was given", and the
	// `editor ?? getEditor()` precedence is the half that could resolve one way
	// here and the other way there. `resolveActiveEditor` owns the shape and the
	// reasoning (docs/details/editor-focus.md).
	//
	// Do NOT add a `rawEditor = $derived(editor)` on the theory that a `$derived`
	// needs the value form: `editor` is a PROP, so it is already the tracked edge
	// and `resolveActiveEditor` reads it directly. Four other `$derived`s here
	// call `activeEditor()` with no alias at all.
	//
	// That is the WHOLE of what the reactive edge is for, and it is worth being
	// exact about what it is not: the prop tracks the INSTANCE becoming available
	// (the tiptap chunk resolving), not the caret moving inside it. Svelte tracks a
	// `$state` read reached through a plain function call — indirection does not
	// break tracking — so `getEditor()` over the shell's `$state.raw` instance was
	// already an edge. What is NOT tracked is `editor.isActive(...)`, because that
	// reads ProseMirror, not Svelte. `bubble.caretTick` is the edge for that, and it
	// is read in `tableActions` / `headerState` below.
	//
	// Both wrapped, not just `editor`: Svelte's `state_referenced_locally`
	// diagnostic fires on EITHER prop read at top level, and it is a heuristic
	// that does not know a function prop is already a live accessor.
	const { activeEditor, focusDocument } = makeEditorSeam(
		() => getEditor(),
		() => editor
	);

	// One shared empty answer for both deriveds below. A fresh `[]` per evaluation
	// would give the downstream `rowActions`/`rowActionIds` derivations a new
	// identity on every keystroke for a value that never changes, which is the
	// churn the memo below exists to stop.
	const EMPTY: readonly ContextMenuAction[] = [];

	/** The same shared empty answer for the MERGED row list — one constant per
	 * shape, because the identity-churn argument above applies to the merge
	 * exactly as it does to its two inputs. */
	const EMPTY_ROWS: readonly { action: ContextMenuAction; actionType: 'table' | undefined }[] = [];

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
	const actions = $derived(
		bubble.contextMenu ? resolveMenuActionsMemo(bubble.contextMenu.type, readonly, menus) : EMPTY
	);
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
	// below carry an `aria-pressed` describing a row the caret has left:
	//
	//  - an anchor (link/image) bubble has no selection at all, so nothing about a
	//    transaction touches its `contextMenu` while it is open.
	//
	// The first clause that used to sit here — "`sameContextMenu` skips the write
	// whenever … selFrom/selTo are unchanged, so a caret move inside one visual
	// line does not rewrite it" — could not be true and was not. A caret move
	// changes `editor.state.selection.{from,to}`, `readSelectionGeometry` carries
	// those into `selFrom`/`selTo`, and `sameContextMenu` compares both, so EVERY
	// caret move through a text bubble rewrites `contextMenu`. That is precisely why
	// the mark toggles below used to work by accident.
	//
	// It mattered to leave wrong, because a reader who believed the write was
	// skipped would reasonably treat the `caretTick` edge above as redundant for
	// text bubbles and remove it — which is the one edge that carries them for
	// exactly the case the anchor bullet describes.
	//
	// See `state/caret-tick.svelte.ts`, which is bumped from the editor's own
	// per-transaction refresh so this cannot lag a frame behind the toolbar.
	const tableActions = $derived.by(() => {
		// Inside the body, deliberately: a `void bubble.caretTick` at component
		// scope would be an EAGER read (which is what `state_referenced_locally`
		// warns about), and an eager read registers no dependency.
		void bubble.caretTick;
		return !readonly &&
			bubble.contextMenu?.type === 'text' &&
			(activeEditor()?.isActive('table') ?? false)
			? resolveMenuActionsMemo('table', false, menus)
			: EMPTY;
	});
	const isLink = $derived(bubble.contextMenu?.type === 'link');
	const isImage = $derived(bubble.contextMenu?.type === 'image');

	/**
	 * The action row as ONE list: the selection-driven actions, then the
	 * caret-scoped table actions.
	 *
	 * ONE loop, not an `{#each}` over `actions` plus one over `tableActions` with
	 * the ladder written out twice: the second copy is quietly NARROWER by
	 * omission — it drops the palette branch and the copy-confirmation hoist. That
	 * duplication raises a second question the two loops
	 * never had to answer: the merged `{#each}` is keyed on `action.id`, and
	 * Svelte **throws** on a duplicate key — `each_key_duplicate`, in production
	 * as well as in dev.
	 *
	 * An overlap is a SUPPORTED configuration, not a broken one: `menus` is a
	 * host prop, so a host adding `'color'`, `'copyText'` or a custom action to
	 * BOTH `menus.text.edit` and `menus.table.edit` — the obvious way to make one
	 * control reachable from either surface — produced a thrown error and a dead
	 * bubble, with nothing in the config to say it was wrong. The text section is
	 * the caret-scoped one and wins; the table duplicate is dropped.
	 *
	 * `primaryRowCount` below is `actions.length` for the same reason and is
	 * therefore correct: dedup keeps the text rows first, so the table block
	 * starts exactly there. **The overlap is not "harmless"** — it is Svelte's
	 * duplicate-key throw, so whether it fires is a fact about the mechanism,
	 * not a matter of taste.
	 *
	 * `justCopied` is deliberately NOT folded in: it re-reads the editor
	 * selection on every evaluation, and it stays an `{@const}` in the loop body
	 * so it is read per action rather than once per list.
	 */
	const rowActions = $derived.by(() => {
		// The EMPTY short-circuit `actions`/`tableActions` get above, which
		// `rowActions` did not — so the identity churn the comment there describes
		// stopped for the two inputs but not for the merge built from them. With
		// the bubble CLOSED this still ran per caret tick: the `$effect` that
		// reads `rowActionIds` sits at component top level, so it evaluates on
		// every transaction whether or not anything is rendered, and the merge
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
	 * Where the table block starts, so the group separator is rendered once.
	 *
	 * `-1`, not `0`, when the primary block is empty: `actions.length` is the
	 * BOUNDARY between the two groups, not the start of the second one, so `0`
	 * made the separator the first child of the row when `actions` resolved to
	 * nothing and `tableActions` did not — a host config with `text.edit: []`, or
	 * a text section whose list is missing or non-array, since `resolveMenuActions`
	 * returns `[]` for both. A leading divider before the very first action reads
	 * as a rendering fault.
	 *
	 * The same function's docstring treats this exact class of edge as
	 * load-bearing — the duplicate-key throw that made the bubble outright dead —
	 * so the guard has to model it rather than assume the first block is non-empty.
	 */
	const primaryRowCount = $derived(actions.length ? actions.length : -1);
	/**
	 * The merged row's action ids, as ONE string.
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
	 */
	const rowActionIds = $derived(rowActions.map((entry) => entry.action.id).join(','));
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
	 * GATE reads it — and the gate used to consider only the two action lists.
	 * That is the same shape of miss `roving.ts` already records as fixed for
	 * `TableHandles` (`resolveBubbleButtons` returning a truthy empty object):
	 * with a host config narrowing a section to an empty list
	 * (`menus.link.edit: []`) the gate was false, so nothing rendered, while
	 * `runMenuAction`, `openLinkForm` and the document-press gate all still
	 * considered a bubble live and `focusEdge(null, …)` was a silent no-op. The
	 * store was live and the surface was not.
	 *
	 * The two halves read `bubble.contextMenu?.type` with an optional chain
	 * rather than the narrowed `.type` an `{@const}` could use — the cost of
	 * moving them out, paid for by the gate short-circuiting on
	 * `bubble.contextMenu` anyway, so both are `false` with no menu.
	 */
	const showFormActive = $derived(
		(bubble.contextMenu?.type === 'text' || bubble.contextMenu?.type === 'link') &&
			bubble.contextLinkOpen
	);
	const imageFormActive = $derived(isImage && bubble.contextImageAltOpen);
	/**
	 * WHICH surface, and its name — ONE decision.
	 *
	 * The four states were written twice: as the three deriveds above plus an
	 * `isFormSurface` OR of them, and again as a nested-ternary `surfaceLabel`
	 * chain in the template that had to agree with them by hand. It did, and the
	 * precedence between `showForm` and `imageFormActive` was enforced only by an
	 * `{#if showImageForm}` thirty lines below the chain — so the label's ladder
	 * and the render ladder were two spellings of one precedence, and the label
	 * chain's order was the opposite of the render chain's (`showCard` first,
	 * `showImageForm` second). They are mutually exclusive today — `isLink` and
	 * `isImage` cannot both hold, and `showCard`/`showFormActive` differ on
	 * `contextLinkOpen` — which is exactly why nothing noticed.
	 *
	 * So the precedence is here, once, in the order the template renders (image
	 * form, link form, card, action row), and everything downstream reads `kind`:
	 * the shell's label, `isFormSurface`, the card's modifier class and the two
	 * `keys` exceptions. A fifth surface is one `if` and one union member, and it
	 * cannot arrive without a name.
	 */
	type SurfaceKind = 'image' | 'link' | 'card' | 'actions';
	const surface = $derived.by((): { kind: SurfaceKind; label: string } => {
		if (imageFormActive) return { kind: 'image', label: 'Edit image alt text' };
		if (showFormActive) return { kind: 'link', label: 'Edit link' };
		if (showCard) return { kind: 'card', label: 'Link preview' };
		return { kind: 'actions', label: 'Editor actions' };
	});
	// Derived FROM the kind rather than re-ORing the three inputs, so "is this a
	// form surface" cannot mean one thing for the render gate and another for the
	// shell's `role`.
	const isFormSurface = $derived(surface.kind !== 'actions');
	const liveHref = $derived(bubble.linkHref || bubble.contextMenu?.href || '');
	const liveTargetUrl = $derived(liveHref || bubble.contextMenu?.src || '');
	/**
	 * Which palette panel a `ContextMenuAction.palette` opens FROM THE BUBBLE,
	 * and with which icon.
	 *
	 * A record, not two `{#if action.palette === '…'}` arms naming the TOOLBAR ids
	 * (`color`/`highlight`) and opening the `ctx*` ones: the mapping from
	 * "what the host registered" to "what the bubble opens" belongs in something
	 * readable as DATA, not in a render ladder. That is what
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
	// ONE content key, because a hand-maintained `void` list misses any `menus`
	// change that keeps the action count identical — and every content swap has
	// to tear down + rebuild the ResizeObserver and cancel the pending measure
	// frame.
	//
	// What it does and does not cover, stated exactly: it joins the MERGED row's
	// action ids, so it catches a `menus` change that adds or removes an action,
	// and it does
	// NOT catch one that keeps the same ids and swaps a label or an icon. That
	// case self-heals through the ResizeObserver below (a wider label changes
	// the measured width) in any environment that has one; where
	// `ResizeObserver` is undefined the effect returns early and a label-only
	// swap would leave the cached `bubbleW` stale. Widening the key to the
	// labels and icons is the fix if that ever matters; quoting it as "catches
	// any `menus` change" is not true.
	const contentKey = $derived(
		[isLink, isImage, bubble.contextLinkOpen, bubble.contextImageAltOpen, rowActionIds].join('|')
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
		// `adoptLinkMirror`, not two property assignments. A `linkHref` setter and a
		// `contextLinkHasLink` setter here make this the module's THIRD writer to a
		// field whose own docstring claims "two sources, two named writers" — and
		// it takes the opposite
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

	/**
	 * `aria-pressed` for the bubble's two header toggles, as ONE derived.
	 *
	 * Band-scoped, not caret-scoped: these read the table's DOM rather than the
	 * caret's marks. It is a `$derived` rather than a per-render probe because
	 * `bubblePressed` runs once per action per render — the walk behind it
	 * (`caretHeaderPressedState`) copies the row list and addresses every cell,
	 * and repeating it per action is the same cost `TableHandles` already removed
	 * from its own bubble by hoisting one derived.
	 *
	 * `null` (rather than `{}`) when this bubble has no table section, which is
	 * what makes `pressed` return `undefined` — no `aria-pressed` at all — rather
	 * than a misleading `false`.
	 */
	const headerState = $derived.by(() => {
		// Same edge, same reason as `tableActions` above — and this one walks the
		// caret row's cells, so a stale read is a stale `aria-pressed` on every
		// header toggle at once.
		void bubble.caretTick;
		if (!tableActions.length) return null;
		const ed = activeEditor();
		return ed ? caretHeaderPressedState(ed) : null;
	});

	// The three per-action PREDICATES, in `bubble-actions.ts`.
	//
	// They were here, and none of them could be exercised without mounting this
	// component: `pressed`, `disabled` and `anchorExtra` answer questions about
	// the editor and the anchor, so every case needed a bubble opened on a real
	// anchor plus a stub editor that answered whatever the case was about — and
	// the three answers are independent, so one mount carried one assertion.
	// `bubble-actions.test.ts` now reaches all three directly.
	//
	// WHAT STAYED, and why: `headerState` below and `liveTargetUrl` are
	// `$derived`s over state this component owns, and a `$derived` that reads
	// state it does not belong in another module. So they are passed as GETTERS
	// — read at call time, which is what keeps the module off the staleness
	// `table-handle-actions.svelte.ts` records as a scar.
	const {
		pressed: bubblePressed,
		disabled: isActionDisabled,
		disabledReason: actionDisabledReason,
		anchorExtra
	} = createBubbleActionPredicates({
		getEditor: activeEditor,
		getHeaderState: () => headerState,
		getTargetUrl: () => liveTargetUrl,
		getAnchor: () => ({ linkHref: bubble.linkHref, menu: bubble.contextMenu })
	});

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

	// The focus latch, as ONE call. `bubbleFocusLatch` (the focus-OUT half, with
	// the real logic) was already shared; the focus-IN half and the three-line
	// composition were written out here and, byte-identically, in
	// `TableHandles.svelte`. Both `setMenu` and `closeBubble` gate their
	// `deferDocumentRefocus` reclaim on the value this writes, so a divergence
	// strands the caret on `<body>` or steals it back.
	//
	// Destructure to NAMED locals rather than calling inline, because
	// `bubbleFocusIn` RETURNS A NEW FUNCTION per call: the inline form gave
	// `BubbleShell`'s `onfocus` prop a fresh identity on every render — including
	// the caret-driven re-renders this bubble does while open — so Svelte rewrapped
	// the DOM listener each time. `PanelShell.svelte` states the same rule for its
	// own bindings ("an inline closure is a new identity on every render … is
	// exactly the churn the shell's DOM bindings are written to avoid").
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
	// shared with `Editor.svelte`'s readonly copy confirmation — the two were the
	// same shape at two sites against the same `COPY_FLASH_MS`. What stays here is
	// the PAYLOAD (the anchor identity, which is this surface's concern and has no
	// counterpart in the other) and the comparison that decides whether the live
	// flash still belongs to what the reader is looking at.
	type CopiedFlash = { el: HTMLElement | null; extra: string };
	const copiedFlash = createCopyFlash<CopiedFlash>();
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
		// `bubble.close()` is NOT the right verb here: it is the store's teardown,
		// it ends in `setMenu(null)`, and this component must not end the store's
		// life — `Editor.svelte`'s `shell.destroy()` owns that and may be running
		// the other way round.
		bubble.bubbleFocused = false;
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
				return live.extra === anchorExtra();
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
		// `runMenuAction` returns the ALREADY-SETTLED `boolean | Promise<boolean>`:
		// the store applies `settleActionResult` once, with its own `finish`, and a
		// rejection is logged there. This surface used to feed that value back
		// through `settleActionResult` a SECOND time, which meant the "did it work"
		// contract ran twice per click and the outer application — the one whose
		// result the announce below reads — could never log, because the inner one
		// had already folded a rejection to `false`. One ladder, applied once.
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
	function onBubbleAction(
		action: ContextMenuAction,
		actionType?: 'text' | 'link' | 'image' | 'table'
	): void {
		fireAndForget(runBubbleAction(action, actionType));
	}
</script>

{#snippet bubbleForm(label: string, form: Snippet)}
	<!-- Group wrapper for both bubble forms — the image alt-text form and the
	     link form. Both bubble forms use it, so the wrapper is written once.

	     It carries NO pointer handler, which is the fix: a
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
	     lives only in `BubbleShell`, which is where the behaviour it
	     describes sits. -->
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

{#snippet paletteTrigger(
	menuId: CtxPaletteId,
	label: string,
	Icon: typeof Palette,
	disabled = false
)}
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

     `disabled` came from the row below, where the palette branch used to
     render a bare trigger with NO guard while its twin one branch down went
     through `TipWrap`. One row, one predicate. -->
	<PanelTrigger {panel} {menuId} {label} class="ed-cmb" {disabled}>
		<Icon class="ed-ic" aria-hidden="true"></Icon>
	</PanelTrigger>
{/snippet}

{#snippet bubbleButton(
	action: Pick<ContextMenuAction, 'id' | 'label' | 'danger' | 'icon'>,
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
	<!-- **The reason rides in the TIP, never in the NAME.** The accessible name
	     stays the action's own label (WCAG 2.5.3, Label in Name: a name of
	     "Open — unsafe link" breaks voice control and leaves AT announcing a
	     label with no visible counterpart), and the reason is the tip beside it
	     — which is where it reaches a screen reader as a description.
	     `disabledReason` is the shared predicate, so this row and the link
	     preview card a few pixels away say the SAME thing about the same
	     disabled control. -->
	{@const reason = actionDisabledReason(action.id)}
	{@const tip = reason ?? action.label}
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
	<!-- Keyboard table section: the selection-driven route into the table UI.
	     A keyboard user has two — this one, and the handle bubbles, which are
	     ordinary tab stops whose `detail === 0` activation focuses their first
	     row. Neither is redundant: a handle only exists while the pointer rests
	     on a table band, so with no pointer involved this is the only route. When
	     the selection sits inside a table the configured table actions render
	     here too. They are caret-scoped (act on the caret's row/column), so the
	     registry dispatch needs no handle anchor. Edit mode only. -->
	<!-- `role="none"`, and it is load-bearing rather than decorative.
	     `BubbleShell` above is a `role="toolbar"`, and `.ed-row` is `display: flex`
	     — a real box in the accessibility tree, not `display: contents` the way
	     `.ed-tgrid-row` and `.ed-tbc-inner` are. Without `role="none"` the shape
	     is `toolbar` → `generic` → `button`, and a generic element between a
	     composite widget and its widgets interrupts composite-widget navigation:
	     the row's buttons stop being enumerated as toolbar members, which is what
	     TalkBack/VoiceOver toolbar mode and the JAWS virtual cursor rely on.

	     `TableHandles.svelte` renders the SAME `BubbleButton`s as direct children
	     of the same `BubbleShell`, so the two bubbles diverged on exactly the
	     property `BubbleShell` was extracted to unify — the identical defect
	     `Swatches.svelte` was found and fixed for, with `role="none"` at
	     `editor-accessibility.md`'s "a fence that asserts each role is right is
	     not a fence that the roles are correctly NESTED". -->
	<div class="ed-row" role="none">
		{#each rowActions as entry, i (entry.action.id)}
			<!-- The separator BETWEEN the two groups, keyed on the index the
			     table block starts at rather than written out before its own
			     `{#each}`. Same output as the two-loop version. The `-1`
			     sentinel is what keeps it off the first row. -->
			{#if i === primaryRowCount}
				<span aria-hidden="true" class="ed-sep ed-sep--tight"></span>
			{/if}
			<!-- The danger divider obeys the SAME `i > 0` rule the sentinel
			     encodes above, for the same reason — a leading divider reads as
			     a rendering fault. `removeLink`/`removeImage` both carry
			     `danger: true`, so a host config ordering one first
			     (`menus.link.edit: ['removeLink', 'open']`) painted one as the
			     row's first flex child. The guard is spelled here rather than
			     folded into `primaryRowCount` because the two dividers answer
			     different questions: one separates GROUPS, this one separates a
			     destructive tail, and only the second is allowed to be absent. -->
			{#if entry.action.danger && i > 0}
				<span aria-hidden="true" class="ed-sep ed-sep--tight"></span>
			{/if}
			{@const pal = entry.action.palette ? ctxPalette[entry.action.palette] : undefined}
			<!-- ONE predicate for BOTH shapes of row: `isActionDisabled` called with
			     `entry.action.id`, exactly as `bubbleButton` calls it for its own
			     branch. The palette branch used to render a bare `PanelTrigger` with
			     no guard, so this row's state had two implementations and the one
			     that ran was the one nobody looked at. Reachable as soon as a host
			     registers an id that declares a `palette` AND the predicate refuses
			     it — an href-gated id is the built-in shape — with `menus` being a
			     host prop. -->
			{@const palDisabled = isActionDisabled(entry.action.id)}
			{#if pal}
				{@render paletteTrigger(pal.id, entry.action.label, pal.icon, palDisabled)}
			{:else}
				<!-- `copied` hoisted: it re-reads the editor selection and
				     builds a string, and a loop body asking for it
				     twice per action is what this hoist avoids. Named `justCopied` so it does not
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
					bubblePressed(entry.action.id),
					entry.actionType,
					justCopied
				)}
			{/if}
		{/each}
	</div>
{/snippet}

{#if bubble.contextMenu && (actions.length > 0 || tableActions.length > 0 || isFormSurface)}
	<BubbleShell
		bind:element={bubble.contextMenuEl}
		extraClass={surface.kind === 'card' ? 'ed-bubble--card' : ''}
		label={surface.label}
		role={isFormSurface ? 'dialog' : 'toolbar'}
		orientation={isFormSurface ? undefined : 'horizontal'}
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
			// `BubbleShell` otherwise DERIVES the axis from its `orientation` prop
			// (which is what stops the action rows from declaring `horizontal` and
			// consuming all four arrows — see `editor-keyboard.md`'s rule and
			// `roving.ts#handleBubbleKeys`), so this is the one place that has to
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
			{@render bubbleForm(surface.label, imageFormInner)}
		{:else if surface.kind === 'link'}
			{@render bubbleForm(surface.label, editFormInner)}
		{:else if surface.kind === 'card'}
			{@render linkPreviewCard()}
		{:else}
			{@render actionRow()}
		{/if}
	</BubbleShell>
{/if}
