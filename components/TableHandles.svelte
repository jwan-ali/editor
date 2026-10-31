<script lang="ts">
	import { Table2 } from '@lucide/svelte';
	import type { Editor } from '@tiptap/core';
	import { onDestroy, untrack, type Component } from 'svelte';
	import { editorMenus, type ContextMenuAction, type EditorMenusConfig } from '../editor-menus';
	import {
		asElement,
		composedElementFromEvent,
		eventInsideContainer,
		isDetached,
		observeSize,
		setAriaControls
	} from '../menu-dom';
	import { ACTION_FAILED_MESSAGE, bandDropTargetMessage, bandMovedMessage } from '../constants';
	import type { EditorLabels } from '../types';
	import { createFormIds } from '../state/form-ids.svelte';
	import { createRegistryVersion } from '../state/registry-version.svelte';
	import { track } from '../state/track';
	import { makeEditorSeam, refocusIfSlotFree } from '../panel-focus';
	import { runSettled } from '../actions';
	import { bandActionDeclinedMessage } from '../editor-menus';
	import { BUBBLE_ROVE_SELECTOR, bubbleFocusLatchPair, focusEdge } from '../roving';
	import {
		clampCenter,
		DRAG_THRESHOLD_PX,
		rectMidX,
		REPOSITION_EPSILON_PX,
		TABLE_BUBBLE_OFFSET_PX
	} from '../placement';
	import { createViewportWatch } from '../state/viewport-watch.svelte';
	import { callHostValue, createLatch, fireAndForget, reportDegradation } from '../state/defer';
	import { createRafCoalescer } from '../state/raf-coalesce';
	import {
		bandCommandOf,
		caretCellInfo,
		caretTableEl,
		computeHandles,
		dropTargetIndex,
		handleFor,
		headerAxisFor,
		headerPressedState as headerState,
		moveBandTo,
		pointerToCell,
		sameBandRect,
		tableBubbleFlipsBelow,
		targetBandRect,
		type BandRect,
		type HandlePosition,
		type HandleSide
	} from '../table-handles';
	import BubbleButton from './BubbleButton.svelte';
	import BubbleShell from './BubbleShell.svelte';
	import { createTableHandleActions } from '../table-handle-actions.svelte';

	let {
		editor = null,
		runAction,
		menus = editorMenus,
		labels,
		getContainerEl,
		announce
	}: {
		/**
		 * The live editor INSTANCE, or `null` before it resolves — this surface's
		 * ONE input for the editor, and the reactive edge: a bare accessor closure
		 * would not re-run the subscription effect when the async tiptap instance
		 * resolves, and the component rendered no handles at all.
		 *
		 * It was a PAIR (a `getEditor` prop beside this) folded through
		 * `resolveActiveEditor`'s precedence, which is a rule whose correctness is
		 * a property of the ORDER two props arrive in. A caller holding both shapes
		 * folds them where it can see both:
		 * `makeEditorSeam(() => resolveActiveEditor(…))`.
		 */
		editor?: Editor | null;
		/** Registry action dispatch (same path ContextBubble uses). */
		runAction: (id: string) => void | boolean | Promise<boolean>;
		/** Menu config — the bubble lists the band's actions from menus.table.edit. */
		menus?: EditorMenusConfig;
		/** Accessible-name overrides (`HostProps.labels`): the band's `role="group"`
		 * name and its action bubble's label. */
		labels?: EditorLabels;
		/** The editor's scroll container. When supplied, pointer moves outside it
		 * skip the caret/geometry work entirely (the handles only matter over the
		 * document); omitted — as in tests — no gating happens. */
		getContainerEl?: () => HTMLElement | null | undefined;
		/** Announce through the editor's one polite live region.
		 *
		 * A CALLBACK, not the `bubble` store: the only thing this surface needs
		 * from the bubble is the ability to say something, and handing over the
		 * whole store to say it would be a prop-drilling step for one method.
		 * Omitted — as in tests — and the decline stays silent. A host mounting this
		 * surface DIRECTLY must supply one: every reorder outcome (the drop target,
		 * the move, the failure) reaches assistive tech only through this callback,
		 * because the rest of the gesture is pixels.
		 */
		announce?: (message: string) => void;
	} = $props();

	// `makeEditorSeam` — one call, so this surface and `ContextBubble` build the
	// pair identically. ONE accessor goes in: the `editor` prop is the only shape
	// of the instance this surface has, so there is no precedence left to resolve
	// here — and the getter is what keeps a top-level prop read from being the
	// value at mount. `makeEditorSeam` owns the composition
	// (docs/details/editor-focus.md).
	const { activeEditor, focusDocument } = makeEditorSeam(() => editor);

	// Handles for the band the pointer is over; empty hides the whole overlay.
	// `$state.raw`: the array is replaced wholesale on every `pointermove` and
	// never mutated in place, so a deep proxy would be a fresh one per
	// replacement and every template read would pay a `get` trap.
	let handles = $state.raw<HandlePosition[]>([]);
	// `$state.raw`, not `$state`: this is only ever REPLACED wholesale (on
	// handle click and on close — never a field write). See
	// docs/details/editor-shell.md.
	let openHandle = $state.raw<HandlePosition | null>(null);
	// WHICH handle button holds DOM focus — the same key the `{#each}` uses, or
	// `null` for none. This is the WHOLE latch: the hover/selection paths consult
	// it so they cannot unmount the focused button, and `replaceHandles` compares
	// it against the incoming set. Tracked with the buttons' own focus/focusout
	// rather than an `activeElement` read: the editor can live inside a shadow
	// root, where `document.activeElement` is the shadow HOST and any `contains`
	// test against the button always fails.
	let focusedHandleKey: string | null = null;
	/** Whether a handle button holds DOM focus — DERIVED from the key, never a
	 * second field.
	 *
	 * The two used to be separate variables written together at five sites, which
	 * left the latch one forgotten assignment away from disagreeing with itself
	 * (`clearHandles` refusing forever, or dropping the focused button and sending
	 * focus to `<body>`). A plain function rather than `$derived`: nothing renders
	 * from it, so it needs no signal. */
	const handleFocused = () => focusedHandleKey !== null;
	// A replacement was refused under the latch, so the mounted band no longer
	// describes the pointer's row or the caret's. The focusout path releases it
	// rather than leaving it pinned (see `onHandleFocusOut`).
	let handlesStale = false;

	/**
	 * Liveness for the surface's TWO async continuations.
	 *
	 * `commitDrop` awaits a dynamic `@tiptap/pm/tables` import and `act` awaits a
	 * host action's promise; both then write component state, tear the band down
	 * and reclaim focus. `drag` guards the one case a gesture can be seen to have
	 * superseded, and it is not a teardown guard: after unmount — or after a
	 * remount on the load-failure retry path — `focusDocument()` resolves the live
	 * `editor` prop and pulls the caret into an instance this continuation was
	 * never talking to. Every sibling store owns a latch for exactly this
	 * (`state/find.svelte.ts`, `state/hover.ts`); this is the component's.
	 */
	const alive = createLatch();
	onDestroy(() => alive.close());

	/** The `{#each}` key AND the identity the focus latch is pinned to. ONE
	 * function, because a template key the writers do not share is a fresh
	 * element — focus to `<body>` — every time either half changes. */
	function handleKey(handle: Pick<HandlePosition, 'side' | 'index'>): string {
		return `${handle.side}-${handle.index}`;
	}

	/** Whether this handle is the one being carried in a live drag.
	 *
	 * Reads `dragging` FIRST and `drag` second: the class exists only while the
	 * gesture is live, and `drag` is plain state the template must not depend on
	 * on its own — so this answers `false` before the threshold and after the
	 * drop, with no separate reset to keep in step. */
	function isCarried(handle: Pick<HandlePosition, 'side' | 'index'>): boolean {
		return dragging && drag?.side === handle.side && drag?.index === handle.index;
	}

	/**
	 * An armed or live drag of a handle.
	 *
	 * A handle is two gestures over one button: CLICK opens its band bubble, and
	 * DRAG reorders the band. The press arms this; the threshold below is what
	 * keeps the two apart, and `onHandleClick` is suppressed for the click that
	 * ends a drag.
	 *
	 * Plain, not `$state`: nothing renders from it. What the user sees during a
	 * drag is the drop band, which is `preview`'s state and goes through
	 * `setPreview` like every other band on this surface.
	 */
	let drag: {
		side: HandleSide;
		index: number;
		startX: number;
		startY: number;
		/**
		 * WHICH pointer owns the gesture.
		 *
		 * Without it, the window-level transport acts on every pointer: a second
		 * finger's `pointermove` steered the drop band of a drag the first finger
		 * was holding, and a second finger's `pointerup` COMMITTED it — so a
		 * two-finger scroll on a touchscreen could reorder a row. Touch is the
		 * input this exists for, and it is the one where a stray pointer is
		 * routine rather than a bug report.
		 */
		pointerId: number;
	} | null = null;
	/** The band under the pointer while dragging — the destination `moveBandTo`
	 * gets on release. `null` from `dropTargetIndex` means "no cell under the
	 * pointer" (a column gap), which keeps the previous target. */
	let dragTarget: number | null = null;
	/** Whether the press has CROSSED THE THRESHOLD — a live drag, not an armed
	 * press or a click.
	 *
	 * `$state` because the template reads it: it is the one reactive edge of the
	 * gesture, and it paints the drop band (`is-drop` on the preview) and marks
	 * the handle being carried (`is-dragging`), so a user dragging a row can see
	 * WHICH row they are holding and WHERE it is going. `drag` itself stays
	 * plain — nothing renders from its fields — and is written/cleared around
	 * this flag in `updateDrag` / `endDrag`, the pair every exit path goes
	 * through. */
	let dragging = $state(false);
	/** The click that follows a finished drag is its RELEASE, not an open — see
	 * `onHandleClick`. Cleared by the next press on a handle, so a drag released
	 * off the button (which fires no click there) cannot swallow a later click. */
	let suppressClickKey: string | null = null;
	// Instance-scoped id for the bubble, so the handle button that opened it can
	// point `aria-controls` at it — the pair `aria-expanded` cannot express on
	// its own. Same hydration-safe allocation as the panels' (see
	// `createFormIds`): null until mount, so the attribute is omitted on the
	// server and the first client render.
	const ids = createFormIds('ed-tblbubble');
	// The unwire for whichever handle currently owns the bubble.
	let releaseBubbleTrigger: () => void = () => {};
	// The button that opened the open bubble, so `reanchorOverlay` can re-read it.
	let openTriggerEl: HTMLElement | null = null;
	/** The table's rect when the band was computed — the "did it move?" cache. */
	let handlesTableRect: DOMRect | null = null;
	/** Point a handle button's `aria-controls` at the bubble id, and release
	 * the PREVIOUS one.
	 *
	 * One function for both directions, because releasing only the latest
	 * trigger is what stranded the token: the column handle got the id while the
	 * row handle kept its copy, and that copy survived the close and pointed at
	 * an id no longer in the DOM.
	 *
	 * The release is ownership-checked inside `setAriaControls`, which is what
	 * makes "remove the token" safe when the holder has legitimately moved on —
	 * the same property `PanelShell`'s `$effect` cleanup depends on. */
	function setBubbleTrigger(el: HTMLElement | null) {
		releaseBubbleTrigger();
		openTriggerEl = el;
		releaseBubbleTrigger = setAriaControls(el, ids.uid);
	}
	// Whether the BAND is live for the pointer — which is NOT "is the pointer
	// over a table": the caret's table is the documented fallback for a move
	// whose target carries no table, and that path sets this true with the
	// pointer over ordinary content. The reader is `onHandleFocusOut`, which asks
	// "may I drop this band" and would be wrong to answer from the hovered
	// element alone. Plain, not `$state`: read only from that path, never in the
	// template.
	let bandLiveForPointer = false;
	// Whether focus is parked inside the bubble, so `closeBubble` knows a
	// dismissal has to hand focus back. Tracked with focusin/focusout on the
	// bubble (composed events cross the shadow boundary; an `activeElement`
	// read would not) rather than a `contains` probe.
	//
	// Plain, not `$state`: read only from the blur path, never in the template.
	// `BubbleShell` takes the latch as a CALLBACK rather than a `bind:` prop, which
	// is what keeps that true — a `bind:` would have made this a reactive edge and
	// cost a signal for a boolean nothing here renders.
	let bubbleFocused = false;
	// `$state.raw`, not `$state`: replaced wholesale and never mutated field-wise,
	// so `$state` would build a per-field source map and deep-compare on write
	// for nothing. `raw` invalidates the whole signal in one shot, which is the
	// granularity the reads below want (bubbleLeft, the template,
	// tableBubbleFlipsBelow all want "the rect changed").
	let openRect = $state.raw<DOMRect | null>(null);
	// Same shape and same reasoning as `openRect` above: a plain object literal
	// written on every `pointermove`, read four ways per frame by
	// `computeHandles`, the preview compare and the template key. Replaced
	// wholesale, never mutated — and being a plain literal it IS proxied by
	// `$state`, so this one genuinely pays a `get` trap per read.
	//
	// ONE writer — `setPreview` below, which owns the value compare and the
	// `null` polarity. A compare per call site is a compare per bug.
	let preview = $state.raw<BandRect | null>(null);
	let bubbleWidth = $state(0);
	// The bubble element and its measured flip. Declared HERE, above the two
	// closures that read them — the focus latch's getter and `onHandleClick`'s
	// keyboard focus move — so neither is a forward reference that only works
	// because the getter happens to be lazy.
	let bubbleEl: HTMLDivElement | null = $state(null);
	let measuredBelow: boolean | null = $state(null);
	// The viewport, from the shared watcher `ContextBubble` also uses — the
	// subscription, the snapshot and the rAF-coalesced read were written out
	// twice and had diverged in the one part that is genuinely per-surface (this
	// surface does not clamp Y; it flips instead, via `tableBubbleFlipsBelow`).
	// Unmeasured falls back to the raw centre, which is this surface's choice
	// about a first frame, not a shared default.
	//
	// Released in the component's own teardown below rather than in an `$effect`:
	// the subscription outlives every effect this component has.
	const viewport = createViewportWatch();
	const bubbleLeft = $derived.by(() => {
		if (!openRect || bubbleWidth <= 0) return openRect ? rectMidX(openRect) : 0;
		return clampCenter(rectMidX(openRect), bubbleWidth, viewport.width);
	});
	// The table the handles (and their preview) currently belong to. Handles
	// follow the HOVERED table, not just the caret's, so multi-table documents
	// work: the pointer's own table wins, and the caret's table is the fallback
	// for a move whose target carries no table.
	//
	// `$state.raw`: a DOM node that is only ever replaced wholesale (three
	// writers, no field writes). Its sibling `openTableEl` below states the rule
	// verbatim and is `raw` for exactly this reason.
	let handlesTableEl = $state.raw<HTMLTableElement | null>(null);
	// The table the POINTER is directly over, and the band's OWNER while it is
	// set.
	//
	// **This is the field that resolves the caret/pointer conflict: two paths
	// answer "which table owns the band" and only ONE of them may win.**
	// `handlesTableEl` is written by both, so if the caret path could write it on
	// a `selectionUpdate` (a keystroke) it would take the band away from the
	// table the pointer is on, and the handle click would open the band bubble
	// against the caret's table rather than the one under the pointer.
	//
	// The policy is stated in docs/details/editor-tables.md: "the band follows
	// the HOVERED table, with the caret's table as the fallback". So the POINTER
	// owns the band while it is over a table, and the caret path yields.
	//
	// `$state.raw` for the same reason as `handlesTableEl` above: a DOM node,
	// replaced wholesale, never field-written.
	let hoveredTableEl = $state.raw<HTMLTableElement | null>(null);
	// The table the open bubble acts on — captured on handle click, when the
	// click target is the overlay button (not the table), which is why it cannot
	// be re-derived from the event.
	// `$state.raw`, not a bare `let`: `headerPressedState` (below) is a
	// `$derived` whose only source for WHICH table it probes is this field, and
	// a plain `let` invalidates no reaction. It would then recompute only while
	// some other reactive field happens to move in the same synchronous block —
	// which is not a contract, and the first writer that touches only this one
	// renders the PREVIOUS table's header state with no error. `raw` because it
	// is only ever replaced wholesale.
	let openTableEl = $state.raw<HTMLTableElement | null>(null);

	// Registry-driven (labels/icons/config all come from menus.table.edit via
	// contextMenuRegistry — same source ContextBubble resolves from).
	// Unknown ids warn in DEV like resolveMenuActions does (once per id — this
	// runs per render); ids outside the row/column band are intentionally
	// excluded, not unknown. Everything else in menus.table.edit (mergeOrSplit,
	// etc.) stays reachable through the selection-bubble path.
	//
	// The band's ACTION RESOLUTION lives in `table-handle-actions.svelte.ts`:
	// `resolveTableAction`, `handlesEnabled`, `resolveBandActions` and the
	// `bubbleButtons` derivation answer questions about `menus` and a handle
	// POSITION, so they are testable without mounting this component, driving a
	// pointer across a table and reading the rendered button set.
	//
	// `menus` is a getter because it is a host PROP and this module must not
	// capture the value it had at mount.
	const { handlesEnabled, resolveBubbleButtons } = createTableHandleActions(() => menus);

	// Resolved once per config/handle change, not once per render: calling
	// `resolveBubbleButtons(menus, openHandle)` inline in the template re-walks
	// `menus.table.edit` and redoes the registry lookups on every render.
	//
	// The `$derived` lives HERE rather than inside `table-handle-actions.svelte.ts`,
	// and that is not a placement preference: **a `$derived` reading state it does
	// not own, through a getter, goes stale** — the bubble would render with its
	// `deleteTable` button and none of its row actions, nothing logged, and a
	// symptom indistinguishable from an unknown action id. The resolver stays put;
	// the reactivity comes home to the state it derives from. See
	// docs/details/editor-tables.md.
	//
	// `onHandleClick` deliberately does NOT read this before its own write — it
	// calls `resolveBubbleButtons(menus, handle)` directly, because at that moment
	// this derived still holds the PREVIOUS handle's answer. Same question, same
	// inputs; only one of the two is asked at the right time.
	// Host registrations bump a plain module counter, so `createRegistryVersion`
	// owns the reactive bridge (see docs/details/editor-bubbles.md).
	const registry = createRegistryVersion();
	const bubbleButtons = $derived.by(() => {
		// Read inside the body (an eager read registers no dependency).
		track(registry.version);
		return resolveBubbleButtons(menus, openHandle);
	});

	/** Unconditional teardown: valid only with the bubble CLOSED (it lives inside
	 * `{#if handles.length > 0}`), so callers pair it with `closeBubble()`. */
	function dropHandles() {
		if (openHandle) closeBubble();
		// Guarded: a fresh `[]` is a fresh identity on `$state.raw` (hot pointer path).
		if (handles.length > 0) handles = [];
		setPreview(null);
		handlesTableEl = null;
		handlesTableRect = null;
		handlesStale = false;
		// The latch goes with the buttons it describes: `focusout` does not fire
		// for a removed element, so this is the only honest release on this path.
		focusedHandleKey = null;
	}

	/** The ONE writer of `preview`: owns the value compare (it is `$state.raw`)
	 * and the `null` polarity (a missing band CLEARS rather than keeping the
	 * previous rect). */
	function setPreview(band: BandRect | null) {
		// `sameBandRect` rather than a field-by-field chain here: the compare
		// belongs beside the type, or a fifth field on `BandRect` is a field this
		// writer silently stops comparing.
		if (sameBandRect(preview, band)) return;
		preview = band;
	}

	/** Transient clear — the hover/selection paths, which a keyboard user must
	 * not be able to strand focus on. The handle buttons are plain `<button>`s
	 * with no `tabindex`, so they are ordinary tab stops; unmounting the focused
	 * one drops focus to `<body>` with no target to fall back to. Same guard the
	 * selection bubble uses (`keepOpenForKeyboardFocus` in
	 * state/context-menu.svelte.ts) for the same class of bug. */
	function clearHandles() {
		if (handleFocused()) return;
		dropHandles();
	}

	function syncHandlesFromCaret(ed: Editor) {
		try {
			// The pointer owns the band while it is over a table; a caret move yields.
			if (hoveredTableEl) return;
			const info = caretCellInfo(ed);
			if (!info) {
				clearHandles();
				return;
			}
			// `info.cell` is index-matched; one table-rect read feeds both consumers.
			const tableRect = info.tableEl.getBoundingClientRect();
			// `prev` is the EXISTING set unless the table changed: a fresh `[]`
			// re-renders both buttons for geometry that did not move.
			const freshTable = handlesTableEl !== info.tableEl;
			const next = computeHandles(
				freshTable ? [] : handles,
				{ row: info.row, col: info.col, rect: info.cell.getBoundingClientRect() },
				tableRect
			);
			// Written only once the replacement is ACCEPTED (a refused one keeps the
			// frozen band, which still needs this cache).
			if (!replaceHandles(next, freshTable)) return;
			handlesTableEl = info.tableEl;
			handlesTableRect = tableRect;
			// Asked BY SIDE: this paints the ROW band.
			const rowBand = handleFor(handles, 'row');
			setPreview(rowBand ? targetBandRect(rowBand, info.tableEl, tableRect) : null);
		} catch {
			// Named benign cause: the caret can leave the table between these
			// geometry reads — a transaction landing mid-frame is the ordinary
			// case — and "no band" is then the honest answer, not a fault. Nothing
			// is stranded: the next `selectionUpdate` rebuilds it.
			clearHandles();
		}
	}

	$effect(() => {
		// The band's own bubble must exist before a handle can own one, and the
		// template gate (`{#if openHandle && openRect && bubbleButtons}`) is the
		// RENDER half of that. This is the state half: a `menus` swap that empties
		// the band while a bubble is open unmounts the bubble with `openHandle`
		// still set, which is the dangling `aria-expanded` the click guard above
		// prevents — reached the other way round.
		//
		// The two teardown arms are SEPARATE, and they close DIFFERENT things.
		//
		// `!handlesEnabled()` is the pointer-teardown arm: the whole overlay goes
		// away, so `clearHandles` is right — it routes through the `handleFocused`
		// guard the other pointer arms use, so a `menus` swap disabling the
		// handles while a handle held focus must not unmount the element holding
		// the caret.
		//
		// `openHandle && !bubbleButtons` is NOT a pointer teardown: the handles are
		// still there and still live. Only the BAND's bubble lost its buttons, so
		// the bubble has to close and the handles have to STAY. `closeBubble()`,
		// because it is the one verb that releases `openHandle`, `openRect` and
		// the trigger's `aria-controls` — which is what the dangling
		// `aria-expanded="true"` and the frozen overlay (the pointer path
		// early-returns on `openHandle`) both come from.
		//
		// NOT `dropHandles()`: it empties `handles`, which unmounts the focused
		// handle button — see `replaceHandles` on why a removed element's `blur`
		// never fires and strands `handleFocused`.
		//
		// `untrack` because `closeBubble` READS `bubbleFocused` and WRITES
		// `openHandle`, `openRect`, `bubbleWidth` and `measuredBelow`. Read at
		// this effect's top level, that would make the effect a subscriber to
		// state it then mutated, and Svelte would schedule a SECOND run to
		// settle.
		if (!handlesEnabled()) {
			untrack(clearHandles);
			return;
		}
		if (openHandle && !bubbleButtons) untrack(closeBubble);
	});

	/** The caret subscription, in its OWN effect: keyed with the arms above it on
	 * `openHandle`/`bubbleButtons`, every bubble open/close tore it down and back
	 * (and that arm dropped it entirely until `closeBubble` re-ran the effect). */
	$effect(() => {
		if (!handlesEnabled()) return;
		const ed = activeEditor();
		// BOTH halves in the guard, so setup and teardown answer the same
		// question: `on` without `off` would leave this handler on the editor for
		// the life of the page, calling `syncHandlesFromCaret` against an overlay
		// that has unmounted.
		if (!ed || typeof ed.on !== 'function' || typeof ed.off !== 'function') return;
		const onSelectionUpdate = () => {
			if (openHandle) closeBubble();
			syncHandlesFromCaret(ed);
		};
		ed.on('selectionUpdate', onSelectionUpdate);
		return () => {
			ed.off('selectionUpdate', onSelectionUpdate);
		};
	});

	/** This component's own floating chrome — the handle buttons and the band
	bubble. ONE selector, because the gate above and the early return below
	have to agree about what counts as chrome, and two hand-spelled copies of
	the pair is how one of them comes to skip a member the other honours. */
	const OVERLAY_CHROME_SELECTOR = '.tbl-handle, .tbl-bubble';

	/** A host label function, contained. All three label callbacks are HOST CODE
	 * read during RENDER (here and in `TableGrid`), so `callHostValue` is what keeps
	 * a throw from taking the overlay down — the rule `types.ts` states for host
	 * callbacks does not stop at the void ones. */
	function rowHandleName(index: number): string {
		const fallback = `Row ${index} actions`;
		return callHostValue(
			'labels.rowHandle',
			() => labels?.rowHandle?.(index) ?? fallback,
			fallback
		);
	}
	function columnHandleName(index: number): string {
		const fallback = `Column ${index} actions`;
		return callHostValue(
			'labels.columnHandle',
			() => labels?.columnHandle?.(index) ?? fallback,
			fallback
		);
	}

	/** The ONE writer of `handles`, for both live paths. Returns false when the
	 * write is REFUSED: while a handle holds focus the band is frozen, because a
	 * replacement that drops the focused key unmounts it and `blur` does not
	 * fire for a removed element. See `docs/details/editor-tables.md`. */
	function replaceHandles(next: HandlePosition[], tableChanged: boolean): boolean {
		if (handleFocused()) {
			if (tableChanged || !next.some((h) => handleKey(h) === focusedHandleKey)) {
				handlesStale = true;
				return false;
			}
		}
		handles = next;
		// An accepted write makes the band current again, so a refusal earlier in
		// this focus visit must not make the blur drop a band that now describes
		// the pointer's row.
		handlesStale = false;
		return true;
	}

	/** Is this element the overlay's own chrome? One predicate for the three
	 * sites that ask, so a fourth piece of chrome cannot be honoured by some arms
	 * and not others. */
	function isOverlayChrome(target: Element | null | undefined): boolean {
		return Boolean(target?.closest?.(OVERLAY_CHROME_SELECTOR));
	}

	/** The event form: cheap `e.target` first, composed read on a miss (a window
	 * listener sees a retargeted target inside a shadow root). */
	function overOverlayChrome(e: Event): boolean {
		// `asElement`, not `instanceof Element` — see `menu-dom.ts`'s note on
		// realms: the cheap path is absent for a cross-document editor, so the
		// gate would fall through to the composed walk on every pointer move.
		const raw = asElement(e.target);
		if (raw?.closest(OVERLAY_CHROME_SELECTOR)) return true;
		return isOverlayChrome(composedElementFromEvent(e));
	}

	/** Arm a drag on press. A plain click still reaches `onHandleClick`, which is
	 * why this records rather than prevents anything. */
	function onHandlePointerDown(e: PointerEvent, handle: HandlePosition) {
		// Primary button only: a middle/right press on the handle is not a drag,
		// and the press that dismisses an open bubble is handled elsewhere.
		if (e.button !== 0) return;
		// ONE pointer owns the gesture. A press from a DIFFERENT pointer while one
		// is armed is a second finger, and re-arming on it would re-point the drag
		// at that finger's handle while the first still paints the carried state.
		// The SAME pointer re-arming is allowed: it is how a press whose release
		// was lost recovers, rather than wedging the surface.
		if (drag && drag.pointerId !== e.pointerId) return;
		suppressClickKey = null;
		drag = {
			side: handle.side,
			index: handle.index,
			startX: e.clientX,
			startY: e.clientY,
			pointerId: e.pointerId
		};
		// The pointer leaves the 24px hit box on the first move of a drag, so
		// capture is what keeps every move and the release addressed to this
		// button; the browser releases it on up/cancel.
		try {
			(e.currentTarget as HTMLElement | null)?.setPointerCapture?.(e.pointerId);
		} catch {
			// Named benign cause: an inactive `pointerId` (a synthetic event, or a
			// button detached by a drop that re-rendered the band) cannot be
			// captured. The gesture still runs on the window-level transport.
		}
	}

	function endDrag() {
		drag = null;
		dragTarget = null;
		dragging = false;
	}

	/**
	 * One pointer move while a drag is armed or live: cross the threshold, then
	 * paint the band the pointer is over as the drop target.
	 *
	 * The drop band is written through `setPreview`, so it is the SAME element and
	 * the same writer as the hover band — one overlay, one owner, and the two
	 * gestures cannot leave two bands painted. The hover path is held off for the
	 * duration by the `drag` guard at the top of `onPointerMove`.
	 */
	function updateDrag(e: PointerEvent) {
		const state = drag;
		if (!state) return;
		// Not this gesture's pointer (see `drag.pointerId`): another finger's move
		// must not steer the band this one is holding.
		if (e.pointerId !== state.pointerId) return;
		const tableEl = handlesTableEl;
		if (!tableEl) {
			endDrag();
			return;
		}
		// `dragging` IS the threshold fact — there is no second flag. It is the
		// `$state` the template paints from, and `onPointerUp` reads it before
		// `endDrag()` to tell a drop from a click.
		if (!dragging) {
			if (Math.hypot(e.clientX - state.startX, e.clientY - state.startY) < DRAG_THRESHOLD_PX)
				return;
			// A DRAG, not a click. The band bubble closes first: an open band FREEZES
			// this surface's pointer path (`onPointerMove` returns early on
			// `openHandle`), and its pill would sit over the band being dropped on.
			if (openHandle) closeBubble();
			dragging = true;
		}
		const target = dropTargetIndex(state.side, tableEl, e.clientX, e.clientY);
		if (target === null) return;
		// ANNOUNCED on every change of destination, not on every move: the whole
		// point of the gesture is where the band will land, and the drop preview
		// that says so is a painted div. Without this the only way to perform the
		// reorder was to see it, which is the one channel a screen-reader user does
		// not have. Debounced by the compare rather than by a timer, so the region
		// speaks once per band crossed and stays silent while the pointer moves
		// inside one.
		if (target !== dragTarget) {
			dragTarget = target;
			announce?.(bandDropTargetMessage(state.side, target));
		}
		setPreview(
			targetBandRect({ side: state.side, index: target }, tableEl, tableEl.getBoundingClientRect())
		);
	}

	/** Release: a live drag COMMITS its target, an unarmed press leaves the click
	 * to `onHandleClick`.
	 *
	 * Only the pointer that ARMED the drag can release it — a second finger's
	 * `pointerup` used to commit a drop the first finger was still positioning.
	 */
	function onPointerUp(e: PointerEvent) {
		const state = drag;
		if (!state) return;
		if (e.pointerId !== state.pointerId) return;
		const tableEl = handlesTableEl;
		const target = dragTarget;
		const dropped = dragging;
		endDrag();
		if (!dropped) return;
		suppressClickKey = handleKey(state);
		const ed = activeEditor();
		if (!ed || !tableEl || target === null) {
			dropHandles();
			focusDocument();
			announce?.(ACTION_FAILED_MESSAGE);
			return;
		}
		fireAndForget(commitDrop(ed, state, target, tableEl));
	}

	/**
	 * Commit a drop. Async because `moveBandTo` loads `@tiptap/pm/tables` on
	 * demand (the module sits on the eager barrel), which is one `import()` on the
	 * first move and a settled promise after that.
	 */
	async function commitDrop(
		ed: Editor,
		state: { side: HandleSide; index: number },
		target: number,
		tableEl: HTMLTableElement
	) {
		let ok: boolean;
		try {
			ok = await moveBandTo(ed, state.side, state.index, target, tableEl);
		} catch (error) {
			// The ONE rejection `moveBandTo` produces: its `@tiptap/pm/tables` chunk
			// failing to load (offline, a stale deploy). Geometry refusals arrive as
			// `false` instead. `fireAndForget` would drop it with no report at all.
			reportDegradation('table move failed.', error);
			if (!alive.guard() || drag) return;
			dropHandles();
			focusDocument();
			announce?.(ACTION_FAILED_MESSAGE);
			return;
		}
		// A new drag may have started while that promise settled: its band is not
		// this call's to tear down. Neither is a torn-down (or REMOUNTED) surface's
		// — see `alive`.
		if (!alive.guard() || drag) return;
		// The moved DOM invalidates the mounted band: the buttons name the OLD
		// row/column indices. `dropHandles`, not `clearHandles` — this is not a
		// hover leave, so the focus latch must not keep the stale set alive — and
		// the reclaim puts the caret back where the selection now is.
		dropHandles();
		focusDocument();
		// BOTH outcomes are announced. A successful drop used to be silent, and
		// "the row stopped being where it was" is not an outcome a screen-reader
		// user can perceive at all — the same reason the failure half has always
		// had a sentence.
		// A DECLINE is the documented `false`; the catch above is the only reported
		// half, so this DEV breadcrumb is the only diagnostic for a refused move.
		if (!ok && import.meta.env.DEV) {
			reportDegradation(`table band move was declined (${state.side} ${state.index} → ${target}).`);
		}
		announce?.(ok ? bandMovedMessage(state.side) : ACTION_FAILED_MESSAGE);
	}

	/** How many bands `side` has. Needed because `moveBandTo` CLAMPS an
	 * out-of-range destination and answers `true`, so the keyboard move's edge is
	 * a silent no-op here rather than a false "Row moved." */
	function bandCount(tableEl: HTMLTableElement, side: HandleSide): number {
		if (side === 'row') return tableEl.rows.length;
		const first = tableEl.rows[0];
		if (!first) return 0;
		let count = 0;
		for (const cell of Array.from(first.cells)) count += cell.colSpan || 1;
		return count;
	}

	/** The drag's keyboard equivalent: Alt+Arrow moves the band one step through
	 * the same `moveBandTo` and announces the drag's own sentences. */
	async function moveBandFromKeyboard(handle: HandlePosition, delta: number) {
		const ed = activeEditor();
		const tableEl = handlesTableEl;
		if (!ed || !tableEl) return;
		const target = handle.index + delta;
		// The edge is a no-op, and silently so — see `bandCount`.
		if (target < 1 || target > bandCount(tableEl, handle.side)) return;
		// The drag's commit, not a copy: the copy this replaced had no catch, so a
		// chunk failure here was swallowed with nothing announced.
		await commitDrop(ed, { side: handle.side, index: handle.index }, target, tableEl);
	}

	/** Alt+Arrow on a focused handle; the axis comes from the handle's side. */
	function onHandleKeyDown(e: KeyboardEvent, handle: HandlePosition) {
		if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
		const delta =
			handle.side === 'row'
				? e.key === 'ArrowUp'
					? -1
					: e.key === 'ArrowDown'
						? 1
						: 0
				: e.key === 'ArrowLeft'
					? -1
					: e.key === 'ArrowRight'
						? 1
						: 0;
		if (!delta) return;
		e.preventDefault();
		e.stopPropagation();
		fireAndForget(moveBandFromKeyboard(handle, delta));
	}

	/**
	 * A window BLUR ends the gesture — the exit the pointer transport cannot
	 * provide: a release outside the page reaches no `pointerup` and no
	 * `pointercancel`, so `drag` would outlive its input and freeze the hover
	 * path (`onPointerMove`'s first branch). See
	 * docs/details/editor-tables.md §The gesture's transport.
	 */
	function onWindowBlur() {
		if (!drag) return;
		// The latch goes FIRST. This is the one exit where the focused handle's
		// own `focusout` may never arrive (the case the comment above names), and
		// `clearHandles` refuses while the latch is set — so the teardown would
		// be a no-op in exactly the state it exists for, pinning every later band
		// behind a focused button that is no longer focused. Safe here because a
		// window blur means the document has already lost focus; there is nothing
		// left for the removed button to hand focus back to.
		focusedHandleKey = null;
		endDrag();
		clearHandles();
	}

	function onPointerCancel(e: PointerEvent) {
		// Another pointer's cancellation says nothing about this gesture.
		if (drag && e.pointerId !== drag.pointerId) return;
		// No commit: the browser took the pointer (a scroll gesture, a lost
		// capture). The next move rebuilds the band from real geometry.
		endDrag();
		clearHandles();
	}

	function onPointerMove(e: PointerEvent) {
		// A live drag OWNS the pointer: it derives the drop band from the pointer's
		// position, and the hover path must not recompute the handle set under the
		// band being dragged (nor repaint the hover band over the drop band).
		if (drag) {
			if (!handlesEnabled()) {
				endDrag();
				clearHandles();
				return;
			}
			updateDrag(e);
			return;
		}
		// A FINGER on a table is a SCROLL, not a hover: the browser emits one
		// `pointermove` per frame for the whole gesture while the capture `scroll`
		// listener clears the band for the same frame, so the hover path rebuilt
		// the handle set and the preview band dozens of times a second — two
		// forced layouts apiece — for geometry the scroll then discarded. The
		// `drag` branch above still runs (a handle drag is armed on the handle's
		// own `pointerdown`), and a touch TAP is owned by the caret path
		// (`selectionUpdate` → `syncHandlesFromCaret`). `state/hover.ts` bails on
		// touch for the same reason.
		if (e.pointerType === 'touch') return;
		if (!handlesEnabled()) {
			// Plain call, no `untrack`: this is an EVENT handler, not an effect, so
			// there is no tracking context for the read to register against. Only
			// the `$effect` arm needs it.
			//
			// `clearHandles`, not `dropHandles`, for the same reason as the other
			// five teardown arms: `menus.enabled` flipping to false with a handle
			// focused must not unmount the element holding the caret.
			clearHandles();
			return;
		}
		const ed = activeEditor();
		// Two exits, not one, and the split is the fix: the `openHandle` half is a
		// deliberate FREEZE (a handle row/column band is open, so the hover
		// preview must not be re-derived under it), while the `!ed` half is a
		// teardown like every other arm on this path — `!handlesEnabled()` above,
		// off-container below, no hovered or caret table further down. Sharing
		// one `return` would make the `!ed` half the only arm with NO teardown,
		// leaving `handles` and `preview` mounted at frozen `position: fixed`
		// coordinates over arbitrary content with nothing left to remove them.
		// Reachable through the `internals` seam, where a host owns the tiptap
		// instance, tears it down and rebuilds it while the pointer rests on a
		// table. See docs/details/editor-tables.md.
		if (!ed) {
			// The pointer CLAIM goes with the pointers that left: `bandLiveForPointer`
			// is what `onHandleFocusOut` reads to decide whether the band may be dropped,
			// and a stale `true` there leaves a frozen band behind a keyboard user
			// who tabs off it. Every teardown arm on this path writes it.
			hoveredTableEl = null;
			bandLiveForPointer = false;
			clearHandles();
			return;
		}
		if (openHandle) return;
		// The cheap container gate FIRST — this is a window-level listener, so
		// without it every pointermove anywhere on the page pays a
		// `composedPath()` allocation plus a `closest('.tbl-handle, .tbl-bubble')`
		// walk before the existing `contains` check rejects it. The `hover`
		// tracker's window listener has the same shape, so the seam is the same
		// one: `eventInsideContainer`, because a window listener sees a
		// retargeted target inside a shadow root (see its docstring).
		//
		// The gate cannot stand alone, and that is a topology fact rather than a
		// judgement call: the overlay chrome is a SIBLING of the container, not a
		// descendant. `Editor.svelte` renders `TableHandles` next to the
		// `.tiptap-editor` div it binds as `getContainerEl`, so every handle
		// button and the bubble itself report `container.contains(...) === false`
		// and this branch fires for all of them. The unconditional
		// `eventInsideContainer` test would make the `.tbl-bubble` early return
		// below unreachable, so the "outside the container" test has to exclude
		// the overlay the same way it excludes a pointer on a different table.
		const containerEl = getContainerEl?.();
		if (containerEl && !eventInsideContainer(containerEl, e) && !overOverlayChrome(e)) {
			// Still drop: a pointer that left both the container and the overlay
			// must take the handles and preview with it, or they hover over
			// whatever is underneath.
			//
			// `clearHandles()`, not `dropHandles()` — this arm is a LEAVE action,
			// which is exactly what that guard is for, and every pointer teardown
			// arm below routes through it for that reason. Routing around it
			// breaks keyboard focus: handles materialise from
			// `syncHandlesFromCaret`, so a keyboard user
			// can Tab onto a row handle with no pointer involved, then move the
			// mouse anywhere off `.tiptap-editor` and have the button they are
			// standing on unmounted — focus to `<body>`, and the next Tab restarts
			// from the top of the document. The bubble's `deferDocumentRefocus`
			// reclaim does not cover it: `bubbleFocused` is driven by the
			// BUBBLE's own focusin/focusout, and a handle is its sibling, not a
			// descendant.
			//
			// The pointer's CLAIM is released here too: the pointer has left the
			// editor, so nothing is under it any more, and the caret path has to
			// be able to take the band back — a keyboard user who moved the mouse
			// off the editor and then typed would otherwise get no handles at all.
			// `bandLiveForPointer` goes with it, for the reason the `!ed` arm gives.
			hoveredTableEl = null;
			bandLiveForPointer = false;
			clearHandles();
			return;
		}
		const target = composedElementFromEvent(e);
		// Pointer over the overlay chrome is not a document hover: leave
		// handles and preview untouched (this also keeps a handle-button hover
		// preview from being reset by the move events the hover itself fires).
		if (isOverlayChrome(target)) return;
		// The hovered table wins; the caret's table is the fallback for moves
		// whose target carries no table (a synthetic window-target dispatch,
		// or the pointer resting on non-table content).
		// `asElement`, not `instanceof Element` — see `menu-dom.ts`'s note on
		// realms: a cross-document table is an ordinary element, so `instanceof`
		// is always null there and every move falls through to the caret
		// fallback.
		const hovered = asElement(target)?.closest('table') as HTMLTableElement | null;
		// The POINTER's claim, written on EVERY move — including the moves that
		// find no table, which is what RELEASES it. It is what tells the caret
		// path that the band is not its to move (see `hoveredTableEl`), so it
		// has to be current rather than "the last table the pointer was over":
		// a pointer that has left every table has no claim, and the caret's
		// table is the documented fallback.
		hoveredTableEl = hovered;
		// LIVENESS, asked on every move that has no hovered table — and asked
		// BEFORE the cached element, not after. "The caret left the table" is the
		// one signal that owns the handle reset, so it cannot be answered from a
		// cache: reading `handlesTableEl` first would keep the handles mounted
		// after the caret walked out. The question is cheap on its own:
		// `caretTableEl` is the `$from`/`nodeDOM` half of `caretCellInfo` at
		// O(selection depth), where `caretCellInfo` adds a full `hasSpans` scan
		// of every cell on top. See docs/details/editor-tables.md.
		const caretTable = hovered ? null : caretTableEl(ed);
		if (!hovered && !caretTable) {
			bandLiveForPointer = false;
			clearHandles();
			return;
		}
		// The element itself can come from the last move that had one: it is the
		// same table, and the liveness check above is what makes the cache safe.
		const tableEl = hovered ?? handlesTableEl ?? caretTable;
		if (!tableEl) {
			bandLiveForPointer = false;
			clearHandles();
			return;
		}
		bandLiveForPointer = true;
		// One table-rect read per move, threaded into BOTH consumers —
		// `pointerToCell` and `targetBandRect` each need it, and letting either
		// re-read its own is a forced layout per reader on every pointermove.
		const rect = tableEl.getBoundingClientRect();
		const info = pointerToCell(tableEl, e.clientX, e.clientY, rect);
		if (!info) return;
		// Hysteresis is per table: crossing into another table recomputes
		// even when the row/column indices coincide with the previous set
		// (computeHandles alone would return the stale positions).
		const freshTable = handlesTableEl !== tableEl;
		// Frozen while a handle holds focus — see `replaceHandles`. The pointer's
		// claim (`hoveredTableEl`) is already written above, so the caret path
		// stays out of the way either way.
		if (!replaceHandles(computeHandles(freshTable ? [] : handles, info, rect), freshTable)) return;
		handlesTableEl = tableEl;
		handlesTableRect = rect;
		// `setPreview` owns the value compare: `targetBandRect` builds a fresh
		// object per move, and a blind assignment would re-render the overlay
		// on every pointermove within the same band. Deliberately not
		// rAF-coalesced (like the hover tracker in doc-listeners.ts, this path
		// is event-sequence-sensitive and the browser already coalesces
		// pointermove per frame).
		//
		// Asked BY SIDE — see `syncHandlesFromCaret`: this is the ROW band.
		const rowBand = handleFor(handles, 'row');
		setPreview(rowBand ? targetBandRect(rowBand, tableEl, rect) : null);
	}

	// (No pointerleave reset: handles persist while the caret is still inside
	// a table — the null-table branch in onPointerMove owns the reset.)

	// The hover/focus preview's frame coalescer.
	//
	// This path is a BURST of events with no observable intermediate state:
	// moving between two handle buttons fires `mouseleave` on one and
	// `mouseenter` on the next in the same frame, and each used to re-read the
	// table's rect and repaint the band — so the user could see the row band
	// flash back for one paint before the column band replaced it, at two forced
	// layouts for one frame. `reschedule` (latest wins) collapses the pair into
	// the final answer, which is the only one anyone can see.
	//
	// The POINTER-MOVE preview above is deliberately NOT coalesced, and the
	// difference is the intermediate states: that path derives the band from the
	// pointer's position, and a frame of lag there is a band that trails the
	// cursor. Here the band comes from which element was last touched, so the
	// last event in the frame is the whole truth.
	const hoverPreview = createRafCoalescer();

	/**
	 * The ONE pending keyboard focus move for a freshly opened band bubble.
	 *
	 * The bubble's first row renders on the state flush, so the focus move is a
	 * next-frame read — and a frame that is still queued when the bubble closes
	 * or the component unmounts would pull focus into a surface the user has
	 * already dismissed, or into the bubble a re-open just mounted. `reschedule`
	 * (latest wins) rather than `schedule`: a second keyboard open in the SAME
	 * frame has to move focus to the new bubble instead of being dropped.
	 */
	const focusFrame = createRafCoalescer();

	// Preview the band a handle button represents while it is hovered or
	// keyboard-focused: the move path above only ever previews the row band
	// (the hovered cell's row), so without this the column band could never
	// be previewed. Leaving the button restores the row preview; moving back
	// over the cells recomputes it anyway.
	function previewHandleBand(handle: HandlePosition) {
		// A drag owns the band preview for its duration (see `updateDrag`).
		if (drag) return;
		hoverPreview.reschedule(() => {
			// A drag that started in the SAME frame as this hover owns the preview:
			// its drop band is the only one anyone can see, and a queued hover band
			// would overwrite it for a paint.
			if (drag) return;
			// Read at FRAME time, not when the event fired: the handles can have
			// been dropped (or re-derived against another table) in between.
			const tableEl = handlesTableEl;
			// No table means no band to preview, and the handles are on their way out
			// (`dropHandles` clears `preview` on that path) — so this early return
			// leaves the preview alone rather than clearing it, which is the one
			// case where "I have nothing to say" is the right answer.
			if (!tableEl) return;
			// The `null` band goes straight through: SKIPPING it is how a keyboard
			// user who tabbed onto a handle and then deleted that row ends up with a
			// translucent band painted over nothing.
			setPreview(targetBandRect(handle, tableEl, tableEl.getBoundingClientRect()));
		});
	}

	function resetHandlePreview() {
		// `previewHandleBand` already opens the same `handlesTableEl` guard and
		// ends on the same `targetBandRect` write; only the band differs.
		// `drag` too: the leave fires the moment the pointer leaves the button on
		// its way to a drop, and restoring the row band there would erase the drop
		// indicator under the cursor.
		if (openHandle || drag) return;
		const row = handleFor(handles, 'row');
		if (row) previewHandleBand(row);
	}

	function onHandleFocus(handle: HandlePosition) {
		focusedHandleKey = handleKey(handle);
		previewHandleBand(handle);
	}

	// The focus latch, as ONE call: `bubbleFocusLatchPair` is the composition of
	// the two halves, so this surface and `ContextBubble` cannot spell
	// `getContainer` two ways or write the inline
	// `onfocus={bubbleFocusIn((v) => (bubbleFocused = v))}` that both comment
	// sets name as the thing to avoid.
	//
	// Destructure to NAMED locals rather than spreading the call into the props:
	// the names say which half goes to `onfocus` and which to `onfocusout`, and
	// swapping two `on…` props compiles. Not for handler identity — Svelte
	// attaches each handler once per element and calls the current function at
	// dispatch, so a fresh closure per render would not re-wrap anything.
	//
	// Both `closeBubble` paths gate their `deferDocumentRefocus` reclaim on the
	// value this writes.
	const { onFocusIn: onBubbleFocusIn, onFocusOut: onBubbleFocusOut } = bubbleFocusLatchPair(
		() => bubbleEl,
		(v: boolean) => (bubbleFocused = v)
	);

	/**
	 * Where a handle's FOCUSOUT left focus, asked before anything is torn down.
	 *
	 * **The latch this file spends so much care on survives only if this arm can
	 * see the destination.** Focus leaves the element being left before the next
	 * one is focused, so dropping the handle set here unmounts the button the
	 * browser is about to focus — and a focused element that is REMOVED does not
	 * reliably fire focus events, so `onHandleFocus` runs, sets the key back, and
	 * the element is then gone: the latch is stuck and
	 * `clearHandles` is a no-op for the rest of the component's life. It is the
	 * exact failure `dropHandles` documents, reached through the one door that
	 * guard cannot cover, and it is reachable with Tab alone (row handle →
	 * column handle, or either → the open bubble).
	 *
	 * **The listener is `focusout` and not `blur`, and that is load-bearing.**
	 * `relatedTarget` is defined for `focusin`/`focusout`; `blur` carries it in
	 * Chromium but not in WebKit, which is what Tauri renders in on macOS and
	 * Linux — so a `blur` binding reads `undefined` there, `isOverlayChrome(null)`
	 * is false, and the guard this function exists for is a no-op exactly in the
	 * shipped desktop build. `focusout` bubbles, but the handler is bound on the
	 * button itself and the button has no children, so the bubble cannot deliver
	 * a descendant's event here.
	 *
	 * `isOverlayChrome` rather than a `.tbl-handle` test: the bubble is the other
	 * surface focus can land in, and it is the same predicate every other arm on
	 * this component uses to tell "ours" from "somewhere else".
	 */
	function focusStaysInOverlay(e: FocusEvent): boolean {
		return isOverlayChrome(asElement(e.relatedTarget));
	}

	function onHandleFocusOut(e: FocusEvent) {
		focusedHandleKey = null;
		// Focus moved to our own sibling: the mounted band is still the one being
		// used, so nothing is stale about it and nothing may be dropped. The
		// sibling's own `focus` handler re-takes the latch from here.
		if (focusStaysInOverlay(e)) return;
		// A refused replacement left a band describing the row the user has
		// already left (they hovered/tabbed elsewhere while it was frozen). Drop
		// it instead of pinning it over the new row: the next pointermove or
		// selectionUpdate rebuilds it from current geometry, and nothing is left
		// claiming a band it no longer matches.
		if (handlesStale) {
			dropHandles();
			return;
		}
		resetHandlePreview();
		// The guard can strand stale handles: they materialise from the caret
		// with no pointer involved, so a keyboard user can Tab onto one and Tab
		// off again with nothing having ever hovered a table. Release them here
		// rather than waiting for a move that may never come. Focus landing in
		// the bubble keeps them (the bubble's own Escape/act paths close it).
		if (!openHandle && !bandLiveForPointer) dropHandles();
	}

	function onHandleClick(e: MouseEvent, handle: HandlePosition) {
		e.stopPropagation();
		// The click that ENDS a drag is its release, not a request for the band
		// bubble. Cleared here so one suppressed click cannot swallow the next.
		if (suppressClickKey === handleKey(handle)) {
			suppressClickKey = null;
			return;
		}
		// REFUSE the open when this handle's band resolves to no buttons, BEFORE
		// any state write. `bubbleButtons` cannot answer it here — it is a derived
		// over the `openHandle` this line is about to set, so it still holds the
		// PREVIOUS handle's answer (and `null` for the first click) — which is
		// exactly why the resolver is called directly with the handle in hand.
		//
		// Without the guard, a configuration the resolver's own docstring names as
		// legitimate (`menus.table.edit` narrowed to a band-LESS action, so neither
		// band has a row) would set `openHandle` with nothing to render for it: the
		// handle announces `aria-expanded="true"` with no element for `aria-controls`
		// to name, and — because `onPointerMove` returns early on `openHandle` — the
		// whole overlay freezes until an outside press or a scroll clears it.
		if (!resolveBubbleButtons(menus, handle)) return;
		openHandle = handle;
		openTableEl = handlesTableEl;
		openRect = (e.currentTarget as HTMLElement).getBoundingClientRect();
		// `aria-expanded` says the button owns a popup; `aria-controls` names it.
		// Same seam as the panels' (`PanelShell` wires theirs in an `$effect`).
		setBubbleTrigger(e.currentTarget as HTMLElement);
		if (e.detail === 0) {
			// The bubble's first row does not exist yet — it renders on the
			// state flush — so the focus move is a next-frame read, through the
			// cancellable frame above so a bubble that went away in between cannot
			// take focus back. See `closeBubble`.
			focusFrame.reschedule(() => focusEdge(bubbleEl, BUBBLE_ROVE_SELECTOR, 'first'));
		}
		// The band stays visible under the open bubble. Through `setPreview`, so
		// this writer owns no compare of its own: a blind assignment re-renders
		// the overlay for geometry that has not moved — cheap here (a click, not a
		// `pointermove`) but the same discipline the other three keep.
		// `openTableEl`, not `handlesTableEl`:
		// the bubble acts on the table captured at click time.
		const tableEl = openTableEl;
		setPreview(tableEl ? targetBandRect(handle, tableEl, tableEl.getBoundingClientRect()) : null);
	}

	/**
	 * The band bubble's teardown, in the order both dispatch outcomes need:
	 * unmount the bubble, drop the handle band, return focus.
	 *
	 * One function because the DECLINE and the SUCCESS spell the same three calls
	 * out at two sites, and a fourth step added to one site silently misses the
	 * other — and the step that would be added is almost always the focus reclaim
	 * (the stranded-on-`<body>` shape this file's own comment above `decline`
	 * describes).
	 *
	 * The synchronous `focusDocument` is not redundant with `closeBubble`'s
	 * DEFERRED reclaim: that one queues only when the BUBBLE held focus, and this
	 * action is dispatched from a handle button, so `bubbleFocused` is false and
	 * this is the only reclaim. Both go through `focusEditor`, so there is one
	 * policy and the deferred one is a no-op safety net rather than a second
	 * differently-behaving implementation.
	 */
	function teardownBandBubble() {
		closeBubble();
		clearHandles();
		focusDocument();
	}

	/**
	 * `act` is `async`, so a synchronous throw inside it becomes a REJECTED
	 * promise. `ContextBubble.svelte` states the rule verbatim for this identical
	 * construct — "fixing a rejection seam at the inner promise leaves the outer
	 * one untouched, and the outer one is the one the event handler actually
	 * calls" — and the handler below therefore floats it with `fireAndForget`.
	 *
	 * Everything inside is guarded: `runSettled` contains the dispatch's own
	 * throw and never rejects, so the float is a belt rather than the only
	 * support. That matters most for `bandCommand(ed, handle?.index, tableEl)`
	 * against a table deleted between the click and the dispatch — the one throw
	 * this surface can actually reach.
	 */
	async function act(id: string) {
		const handle = openHandle;
		const ed = activeEditor();
		const tableEl = openTableEl ?? (ed ? caretCellInfo(ed)?.tableEl : undefined);
		// Band-aware dispatch: insert/delete/header-toggles target the handle's
		// row or column, not wherever the caret happens to sit. `bandCommandOf`
		// is the ONE lookup over `TABLE_BAND`, so a new band action cannot
		// silently lose band-awareness and no call site re-derives the cast.
		//
		// An id `TABLE_BAND` does not name falls through to the shared registry
		// below, so a host-registered action still dispatches.
		//
		// One teardown runs on EVERY exit that leaves the bubble mounted over a
		// band that can no longer be acted on — including the band decline, whose
		// `false` is the documented NORMAL answer. That arm returns before the
		// shared ladder exists, so it is also LOGGED.
		//
		// See docs/details/editor-tables.md §The band decline is a NORMAL answer.
		const decline = () => {
			// `reportDegradation` is the module's one reporting seam. The message
			// carries no `Editor:` prefix (see `bandActionDeclinedMessage`),
			// because the seam adds it; routing it here is what keeps that true.
			if (import.meta.env.DEV) {
				reportDegradation(bandActionDeclinedMessage(id));
			}
			// Announced as well as logged, because the DEV log is a breadcrumb for a
			// developer and the user gets nothing from it. `bandCommand(...) ===
			// false` is this path's DOCUMENTED NORMAL answer for a stale band (a row
			// deleted under an open bubble), so this is an ordinary outcome and not
			// an exceptional failure. The wording is the SAME string
			// `ContextBubble#runBubbleAction` announces, imported rather than
			// restated so the two dispatch surfaces cannot invent a phrasing each —
			// the DEV-diagnostic `contextActionFailedMessage` is for the console,
			// not the live region.
			announce?.(ACTION_FAILED_MESSAGE);
			teardownBandBubble();
		};
		// ONE dispatch, ONE ladder. The two arms differ only in WHAT they call; the
		// contained throw, the promise settle, and the fold to `false` are
		// `runSettled`'s — the same ladder `runContextAction` dispatches through.
		// A decline is the documented NORMAL answer for a stale band (a row
		// deleted under an open bubble), so `decline()` announces it as well as
		// reporting it in DEV.
		const bandCommand = bandCommandOf(id);
		const outcome =
			ed && tableEl && bandCommand
				? runSettled(id, () => bandCommand(ed, handle?.index, tableEl))
				: runSettled(id, () => runAction(id));
		// A SYNCHRONOUS outcome takes the synchronous path, deliberately: `act` is
		// `async` only because the MOVE commands are, and awaiting a plain boolean
		// would push the teardown into a microtask — so insert/delete/header would
		// close the bubble a tick after the click that asked for it.
		//
		// The MOVE commands are the async half (they load `@tiptap/pm/tables` on
		// demand), so the liveness check sits on the far side of the await, where
		// the surface may be gone.
		if (typeof outcome === 'boolean') {
			if (!outcome) {
				decline();
				return;
			}
		} else {
			if (!(await outcome)) {
				if (!alive.guard()) return;
				decline();
				return;
			}
			if (!alive.guard()) return;
		}
		teardownBandBubble();
	}

	// Header toggles are band-scoped (not caret-scoped): pressed state comes
	// from the band's DOM (all-TH row / column), not editor.isActive, which
	// probes the caret. Falls back to undefined (no aria-pressed) when the
	// table is gone.
	/**
	 * `aria-pressed` for the two header-toggle actions, computed ONCE per
	 * open/handle change. **Calling `headerPressed(a.id)` in the template
	 * re-walks the table DOM** for every action on every render of the bubble.
	 * `undefined` means "don't render the attribute" — the table went away, or
	 * this handle side has no such action.
	 *
	 * The walk itself lives in `table-handles.ts#headerPressedState`, shared
	 * with the selection bubble's keyboard table section; this scopes it to
	 * the BAND handle's side, so a row handle never reports column state.
	 *
	 * INVARIANT: it is read only while the table's DOM is unchanged — hence the
	 * sources are `openTableEl` + `openHandle` and not a DOM tick. A header
	 * toggle MUTATES that DOM, so it must tear the bubble down, which every band
	 * exit does through `teardownBandBubble`. An action that left the bubble open
	 * would render the PRE-action `aria-pressed`.
	 */
	const headerPressed = $derived.by(() => {
		const tableEl = openTableEl;
		const handle = openHandle;
		if (!tableEl || !handle) return {};
		// Only the side this handle owns: 0 for the other, which the helper
		// treats as "not addressable" and leaves off the result.
		return headerState(
			tableEl,
			handle.side === 'row' ? handle.index : 0,
			handle.side === 'column' ? handle.index : 0
		);
	});

	// Through `headerAxisFor`, shared with `ContextBubble`'s copy of this
	// question — the same move as `TABLE_BAND.side` above, and the reason this is
	// not another hand-written chain: two chains disagree SILENTLY on a rename or a
	// third header action.
	function headerPressedFor(id: string): boolean | undefined {
		const axis = headerAxisFor(id);
		return axis ? headerPressed[axis] : undefined;
	}

	// The keyboard contract is `BubbleShell`'s, which owns the `onkeydown`
	// bridge for both floating surfaces. What stays is the `keys` object above it
	// takes, whose `container` is this component's `bubbleEl` — so passing
	// `e.currentTarget` at the call site is the same element a second time.
	//
	// Both bubbles rove: Escape closes and refocuses, Tab dismisses, both arrow
	// axes move, Home/End jump to first/last. `focusDocument` is the reclaim
	// below; the table bubble needs no `itemSelector` because it has no
	// link-preview card to lead with.

	// `focusDocument` comes from `makeEditorSeam` at the top of the file: it reads
	// `activeEditor()`, like every other editor touchpoint in this file, so the
	// liveness check applies to the reclaim too. The body is `focusEditor`'s, the shared reclaim seam, so the
	// liveness check and the try/catch live there rather than here, and the
	// reclaim does not scroll the viewport. Why that composition is a factory
	// rather than two lines at each site is recorded in
	// `panel-focus.ts#makeEditorSeam`.

	function closeBubble() {
		// A pending focus move belongs to the bubble being closed: without this a
		// keyboard open followed by a close in the same frame still lands focus on
		// the dismissed surface.
		focusFrame.cancel();
		// A close that walks away from live focus drops the caret on `<body>`
		// with the bubble gone. The keyboard paths reclaim through
		// `focusDocument` below; this is the half they never see — a wheel
		// scroll, a scrollbar drag, a mobile-keyboard resize, an outside press
		// that landed on nothing focusable. `deferDocumentRefocus` is the shared
		// seam for exactly this, and it self-suppresses when the browser has
		// already parked focus somewhere real (the outside-press case).
		const refocus = bubbleFocused;
		openHandle = null;
		openTableEl = null;
		openRect = null;
		bubbleWidth = 0;
		setPreview(null);
		measuredBelow = null;
		setBubbleTrigger(null);
		if (refocus) {
			refocusIfSlotFree({
				getEditor: activeEditor,
				// A re-open between here and the microtask (a click on another
				// handle) must keep its own focus — same guard the find bar and
				// the shared link form pass.
				getOccupied: () => (openHandle ? 'tbl' : null)
			});
		}
	}

	function onDocPointerDown(e: PointerEvent) {
		if (!openHandle) return;
		// Composed, not `e.target`: this is a document-level capture listener,
		// so for an editor inside a shadow root the target is retargeted to the
		// shadow HOST and `closest('.tbl-handle')` never matches — a press on a
		// handle would always close the bubble. Same seam as `onPointerMove` below.
		const t = composedElementFromEvent(e);
		if (isOverlayChrome(t)) return;
		closeBubble();
	}

	// Measured flip correction: the constant assumes ~210px; custom menus
	// make the bubble taller and mis-flip near the viewport bottom. After
	// render, re-decide from the real height. Hidden until the measurement
	// settles so the first frame does not flash in the wrong place and jump.
	// `bubbleEl` and `measuredBelow` are declared with the rest of the state
	// above, beside the readers that need them.
	/**
	 * Re-measure, hoisted so the `$effect` and the `ResizeObserver` share it.
	 *
	 * Called with the element by the effect and with the element by the observer,
	 * which is why the element is a parameter and not read from the closure: a
	 * single body cannot serve both without one of them re-reading `bubbleEl` and
	 * re-registering its own dependency. `openRect` is a PARAMETER for the same
	 * reason — the effect narrows it before calling, and the observer callback
	 * cannot.
	 */
	function measureBubble(el: HTMLDivElement, anchorRect: DOMRect) {
		const rect = el.getBoundingClientRect();
		bubbleWidth = rect.width;
		const h = rect.height;
		// Zero height (jsdom/no layout): settle on the constant flip so the
		// bubble still renders instead of staying hidden.
		measuredBelow = tableBubbleFlipsBelow(anchorRect, h > 0 ? h : undefined);
	}
	$effect(() => {
		const el = bubbleEl;
		if (!openHandle || !openRect || !el) {
			measuredBelow = null;
			return;
		}
		// Read `bubbleButtons` so the effect re-runs when the button SET changes.
		// Without it the deps are `{openHandle, openRect, bubbleEl}` and none of
		// those move when a host swaps `menus.table.edit` — `menus` is a live
		// swappable prop (`types.ts`) and `bubbleButtons` is a `$derived` over it —
		// so `bubbleWidth` would keep the OLD width (`clampCenter(rectMidX(openRect),
		// bubbleWidth, viewport.width)` clamps against a pill the bubble no longer
		// has) and `measuredBelow` would keep a flip decision made for the old
		// height. `ContextBubble` already solves exactly this with `observeSize`
		// plus a `contentKey`; the observer below is the same seam.
		track(bubbleButtons);
		measureBubble(el, openRect);
		// The observer, not just the dependency: a label or an icon swap can change
		// the pill's size without changing its ids, which no dependency list can see.
		// `openRect` is read at CALL time rather than captured, because the observer
		// outlives the frame that armed it and the anchor can move under it.
		return observeSize(el, () => {
			if (!openRect) return;
			measureBubble(el, openRect);
		});
	});

	/** Does this scroll event make the overlay's geometry stale?
	 *
	 * NOT every scroll. `scroll` does not bubble but it DOES capture, so a
	 * window-level listener sees every scroller in the document — the panels,
	 * the `/` palette's list, the code-block language menu, and the toolbar's
	 * own horizontal overflow. Closing on those unmounted the handles and the
	 * open band bubble while the table had not moved a pixel: arrow-stepping
	 * the palette, or scrolling the toolbar, killed the overlay under a resting
	 * pointer. It also fired for host scrollers this module cannot know about.
	 *
	 * Only two scrollers can move the table's client rect: the page itself, and
	 * the editor's own scroll container — including anything scrolling inside
	 * it. Everything else leaves the rects `targetBandRect` is placed from
	 * alone, and the safe direction is to leave them alone too (the reverse
	 * would need a re-anchor, not a close).
	 */
	function scrollMovesTheTable(e: Event): boolean {
		// A scroll event's target is the scrolling ELEMENT, or the document for a
		// viewport scroll — nothing else fires one — so a non-element target is
		// the page itself. That is the identity-free test on purpose: `window` is
		// not reliably the same object in a test runner, and `scroll` is also
		// dispatched at it synthetically.
		if (!asElement(e.target)) return true;
		if (typeof document !== 'undefined') {
			const viewport = document.scrollingElement ?? document.documentElement;
			if (e.target === viewport || e.target === document.documentElement) return true;
		}
		const owner = getContainerEl?.();
		return Boolean(owner && eventInsideContainer(owner, e));
	}

	function onWindowScrollOrResize(e: Event) {
		// `resize` always invalidates (the clamp and the flip both depend on the
		// viewport); a `scroll` only when it is one of the scrollers the table is
		// placed against.
		if (e.type === 'scroll' && !scrollMovesTheTable(e)) return;
		// The DRAG ends here with the geometry it was measuring against. It used
		// to survive: `clearHandles` empties the set and nulls `handlesTableEl`
		// while `dragging` stayed true, so the release took the
		// `!tableEl` branch below and announced a FAILURE for a gesture a scroll
		// had already cancelled. Ending it first also means no arm below can
		// observe an armed gesture against a table that is no longer mounted.
		endDrag();
		closeBubble();
		clearHandles();
	}

	// SCROLL **and** RESIZE are both here, and both are ALSO the shared
	// watcher's — `createViewportWatch` registers its own `resize` and
	// `visualViewport` pair, which this surface uses for the clamp. So a resize
	// genuinely does arrive twice by design: once to close the stale bubble, once
	// to update the viewport the next bubble clamps against.
	//
	// The overlap is deliberate and the handler reads no viewport of its own: two
	// subscriptions each calling `getViewport()` would be two reads per event for
	// one number. A scroll is NOT the watcher's concern — the bubble closes
	// rather than re-anchoring — and only the scrollers that can move the table
	// reach the close (`scrollMovesTheTable`); the capture listener is a separate
	// reason this is one handler with two names.
	/** Re-anchor after a LAYOUT shift no scroll/resize event reports (a host
	 * section expanding above the editor, a lazy image, a font swap). The bubble
	 * re-reads its trigger; with none open the band is dropped, through
	 * `clearHandles` so a focused handle survives. */
	function reanchorOverlay() {
		const tableEl = handlesTableEl;
		if (!tableEl) return;
		const rect = tableEl.getBoundingClientRect();
		// `ResizeObserver` fires once on observe, and the container fires for
		// reasons that did not move the table; a shift that did not move it must
		// not invalidate the band or the bubble.
		if (handlesTableRect && sameTableRect(handlesTableRect, rect)) return;
		handlesTableRect = rect;
		const handle = openHandle;
		if (handle) {
			const trigger = openTriggerEl;
			if (trigger && !isDetached(trigger)) openRect = trigger.getBoundingClientRect();
			setPreview(targetBandRect(handle, tableEl, rect));
			return;
		}
		clearHandles();
	}

	/** Sub-pixel tolerance shared with the other re-positioning surfaces. */
	function sameTableRect(a: DOMRect, b: DOMRect): boolean {
		return (
			Math.abs(a.top - b.top) <= REPOSITION_EPSILON_PX &&
			Math.abs(a.left - b.left) <= REPOSITION_EPSILON_PX &&
			Math.abs(a.width - b.width) <= REPOSITION_EPSILON_PX &&
			Math.abs(a.height - b.height) <= REPOSITION_EPSILON_PX
		);
	}

	// Layout-shift edges: the table's box, the container's, and a captured `load`
	// (it does not bubble). Re-arms when the band moves to another table.
	$effect(() => {
		const tableEl = handlesTableEl;
		if (!tableEl) return;
		const containerEl = getContainerEl?.() ?? null;
		const listeners = new AbortController();
		const releaseTable = observeSize(tableEl, reanchorOverlay);
		const releaseContainer = observeSize(containerEl, reanchorOverlay);
		containerEl?.addEventListener('load', reanchorOverlay, {
			capture: true,
			signal: listeners.signal
		});
		return () => {
			listeners.abort();
			releaseTable();
			releaseContainer();
		};
	});

	onDestroy(viewport.destroy);
	// A pending hover frame must not repaint a band on a surface that is gone.
	onDestroy(() => hoverPreview.destroy());
	// …and a pending focus frame must not address a bubble that went with it.
	onDestroy(() => focusFrame.destroy());
</script>

<!-- One band-bubble button. The band loop and the delete-table button are the
     same six attributes written out twice (with the second also carrying a
     `Table2` icon fallback the first lacked); `pressed` is the only difference,
     and it is absent on delete.

     The chrome itself is `BubbleButton`, shared with `ContextBubble`'s bubble —
     a second hand-written copy of the same attributes is the shape that lets the
     two drift. What stays here is the part the two genuinely disagree on: this
     surface puts `data-tip` straight on the button and does NOT wrap in
     `TipWrap`, because it never renders a disabled action (see the `.ed-tbc`
     rule in `editor-chrome.css`). -->
{#snippet bubbleButton({
	action,
	pressed,
	fallbackIcon
}: {
	action: ContextMenuAction;
	pressed?: boolean;
	fallbackIcon?: Component;
})}
	<BubbleButton
		{action}
		label={action.label}
		{pressed}
		{fallbackIcon}
		dataTip={action.label}
		onclick={() => fireAndForget(act(action.id))}
	/>
{/snippet}

<!-- Capture-phase pointerdown (outside press closes the bubble) + scroll/resize
     (stale geometry → close; a scroll only counts when it moved the table —
     `scrollMovesTheTable`). Svelte tears them down with the component, so there
     is no manual add/remove pair to keep in sync. -->
<svelte:document onpointerdowncapture={onDocPointerDown} />
<!-- `onpointerdown` shares the hover path on purpose: a touch tap fires
     pointerdown → pointerup → click with NO pointermove in between, so without
     it the handles would never appear on a coarse pointer (there is no hover).
     The capture handler above runs first and may clear `openHandle`, so a
     press that closes a bubble pays one extra geometry walk — bounded, and the
     only way a tap can reach the handles.

     `pointerup`/`pointercancel` are the DRAG's transport, and WINDOW-level on
     purpose: the press that arms a drag is on a 24px handle button, and the
     pointer leaves it on the first move. A `setPointerCapture` on the button
     would be lost with it the moment a drop re-renders the handle set. -->
<svelte:window
	onpointermove={onPointerMove}
	onpointerdown={onPointerMove}
	onpointerup={onPointerUp}
	onpointercancel={onPointerCancel}
	onscrollcapture={onWindowScrollOrResize}
	onresize={onWindowScrollOrResize}
	onblur={onWindowBlur}
/>
{#if handles.length > 0}
	<!-- `role="group"`, and it is not decoration: `Editor.svelte` renders this
	     overlay BEFORE the document host, so in reading order a screen-reader
	     user meets "Row 2 actions" / "Column 1 actions" with nothing saying what
	     they belong to. A group with a name is the cheapest answer that does not
	     change the roving contract (`role="none"` would DELETE the context this
	     exists to add). The bubble stays OUTSIDE the group: it is its own named
	     surface with its own keyboard contract. -->
	<div role="group" aria-label={labels?.tableControls ?? 'Table controls'}>
		{#each handles as handle (handleKey(handle))}
			<!-- **No `data-tip` here, deliberately.** The handle is a positional
			     affordance sitting under the pointer at the band's own edge, and its
			     tip would paint over the band preview the hover just started — a
			     label covering the thing it labels. What the control IS is carried by
			     the preview and by the bubble it opens (whose own buttons are
			     labelled); the name below exists for assistive tech. See
			     docs/details/editor-accessibility.md §`TipWrap`'s proxy contract. -->
			{@const handleName =
				handle.side === 'row' ? rowHandleName(handle.index) : columnHandleName(handle.index)}
			<!-- ONE answer for two attributes: `class:is-open` and `aria-expanded`
			     are the same question, and spelling the comparison twice built four
			     key strings per handle per render on a `pointermove`-driven surface. -->
			{@const isOpen = openHandle !== null && handleKey(openHandle) === handleKey(handle)}
			<!-- Deliberately NO `aria-haspopup`: the bubble is a `role="toolbar"`, and
			     `aria-haspopup` has no `toolbar` value — `dialog` would promise a role
			     the surface does not render, which is the rule `PanelTrigger` exists to
			     keep for the panels. `aria-expanded` + `aria-controls` is the pair a
			     toolbar popup can honestly announce. -->
			<button
				type="button"
				class="tbl-handle"
				class:tbl-handle--row={handle.side === 'row'}
				class:tbl-handle--col={handle.side === 'column'}
				class:is-open={isOpen}
				class:is-dragging={isCarried(handle)}
				style="left: {handle.x}px; top: {handle.y}px;"
				aria-label={handleName}
				aria-expanded={isOpen}
				aria-keyshortcuts={handle.side === 'row'
					? 'Alt+ArrowUp Alt+ArrowDown'
					: 'Alt+ArrowLeft Alt+ArrowRight'}
				onkeydown={(e) => onHandleKeyDown(e, handle)}
				onclick={(e) => onHandleClick(e, handle)}
				onpointerdown={(e) => onHandlePointerDown(e, handle)}
				onmouseenter={() => previewHandleBand(handle)}
				onmouseleave={resetHandlePreview}
				onfocus={() => onHandleFocus(handle)}
				onfocusout={onHandleFocusOut}
			></button>
		{/each}
		{#if preview}
			<div
				class="tbl-preview"
				class:is-drop={dragging}
				style="left: {preview.x}px; top: {preview.y}px; width: {preview.w}px; height: {preview.h}px;"
				aria-hidden="true"
			></div>
		{/if}
	</div>
	{#if openHandle && openRect && bubbleButtons}
		{@const unmeasured = measuredBelow === null}
		<!-- `??` is LAZY, and that is the whole point of the pairing: the
		     constant flip is only computed for the frame(s) before the
		     measurement settles, which is the only time it is used. Spelling it
		     as its own `{@const}` computed it on every render and discarded it. -->
		{@const placedBelow = measuredBelow ?? tableBubbleFlipsBelow(openRect)}
		<!-- `below` and `top` are ONE placement decision and the stylesheet is
		     what says which edge of the bubble `top` names: `.ed-bubble` is
		     `translate(-50%, -100%)` (top = the bubble's BOTTOM edge, hanging up)
		     and `.ed-bubble.is-below` is `translate(-50%, 0)` (top = its TOP edge,
		     hanging down). So ABOVE takes `openRect.top` and BELOW takes
		     `openRect.bottom` — the opposite pairing makes the flip achieve the
		     reverse of its purpose, painting the bubble downward from 4px above
		     the handle, over the very table band its row/column actions target.
		     `ContextBubble` is the reference pairing; see the
		     `below/top compose against the CSS transform` block in
		     `TableHandles.test.ts`. -->
		<BubbleShell
			bind:element={bubbleEl}
			extraClass="tbl-bubble"
			id={ids.uid ?? undefined}
			tabindex={-1}
			label={labels?.tableActions ?? 'Table actions'}
			below={placedBelow}
			left={bubbleLeft}
			top={placedBelow
				? openRect.bottom + TABLE_BUBBLE_OFFSET_PX
				: openRect.top - TABLE_BUBBLE_OFFSET_PX}
			{unmeasured}
			pointer="stop"
			onfocus={onBubbleFocusIn}
			onfocusout={onBubbleFocusOut}
			keys={{ container: bubbleEl, close: () => closeBubble(), focusDocument }}
		>
			{#each bubbleButtons.band as a (a.id)}
				{@render bubbleButton({ action: a, pressed: headerPressedFor(a.id) })}
			{/each}
			{#if bubbleButtons.deleteTable}
				{@const del = bubbleButtons.deleteTable}
				<span class="ed-sep" aria-hidden="true"></span>
				{@render bubbleButton({ action: del, fallbackIcon: Table2 })}
			{/if}
		</BubbleShell>
	{/if}
{/if}
