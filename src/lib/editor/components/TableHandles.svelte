<script lang="ts">
	import { Table2 } from '@lucide/svelte';
	import type { Editor } from '@tiptap/core';
	import { onDestroy, tick, untrack, type Component } from 'svelte';
	import { editorMenus, type ContextMenuAction, type EditorMenusConfig } from '../editor-menus';
	import {
		asElement,
		composedElementFromEvent,
		eventInsideContainer,
		isContainingShadowHost,
		observeSize,
		pressIsForEditor,
		scrollMovesContainer
	} from '../menu-dom';
	import {
		ACTION_FAILED_MESSAGE,
		BAND_ACTION_DONE_MESSAGE,
		COLUMN_HANDLE_ROLE,
		columnHandleLabel,
		ROW_HANDLE_ROLE,
		rowHandleLabel,
		TABLE_ACTIONS_LABEL,
		TABLE_BAND_INSTRUCTION,
		TABLE_BAND_KEYSHORTCUTS,
		TABLE_CONTROLS_LABEL
	} from '../constants';
	import type { EditorLabels } from '../types';
	import { createRegistryVersion } from '../state/registry-version.svelte';
	import { createBandDrag } from '../state/band-drag.svelte';
	import { createTableBubble } from '../state/table-bubble.svelte';
	import { track } from '../state/track';
	import { makeEditorSeam } from '../panel-focus';
	import { runSettled } from '../actions';
	import { bandActionDeclinedMessage } from '../editor-menus';
	import { arrowAxis, handleEscape } from '../roving';
	import { sameRectWithin } from '../placement';
	import { callHostValue, createLatch, fireAndForget, reportDegradation } from '../state/defer';
	import { createRafCoalescer } from '../state/raf-coalesce';
	import {
		bandCommandOf,
		caretCellInfo,
		caretTableEl,
		computeHandles,
		handleFor,
		headerAxisFor,
		headerPressedState as headerState,
		pointerToCell,
		sameBandRect,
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
		 * Required, because every reorder outcome (the drop target, the move, the
		 * failure) reaches assistive tech only through this callback — the rest of
		 * the gesture is pixels, so an omitted one is a silent surface.
		 */
		announce: (message: string) => void;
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
	 * second field (two could disagree, and one direction strands the latch).
	 * A plain function: nothing renders from it, so it needs no signal. */
	const handleFocused = () => focusedHandleKey !== null;
	// A replacement was refused under the latch, so the mounted band no longer
	// describes the pointer's row or the caret's. The focusout path releases it
	// rather than leaving it pinned (see `onHandleFocusOut`).
	let handlesStale = false;
	/** A rebuild is removing the focused handle. */
	let resuming = false;
	/** Reached by `Alt+Shift+T`, so Escape leads back to the text. */
	let returnOnEscape = false;

	/**
	 * Liveness for the surface's async continuations (`act`, `resumeBand`, and the band
	 * drag's commit, which takes it as a dep).
	 * Not a gesture guard: after unmount, or a remount on the load-failure retry
	 * path, `focusDocument()` resolves the live `editor` prop and would pull the
	 * caret into an instance this continuation was never talking to.
	 */
	const alive = createLatch();
	onDestroy(() => alive.close());

	/** The `{#each}` key AND the identity the focus latch is pinned to. ONE
	 * function, because a template key the writers do not share is a fresh
	 * element — focus to `<body>` — every time either half changes. */
	function handleKey(handle: Pick<HandlePosition, 'side' | 'index'>): string {
		return `${handle.side}-${handle.index}`;
	}

	/** Whether two handle sets render identically — the compare the hot writer
	 * needs before replacing a `$state.raw` array (`computeHandles` allocates). */
	function sameHandleSet(a: HandlePosition[], b: HandlePosition[]): boolean {
		if (a === b) return true;
		if (a.length !== b.length) return false;
		return a.every((handle, i) => {
			const other = b[i]!;
			return (
				handle.side === other.side &&
				handle.index === other.index &&
				handle.x === other.x &&
				handle.y === other.y
			);
		});
	}

	/** The table's rect when the band was computed — the "did it move?" cache. */
	let handlesTableRect: DOMRect | null = null;
	// Whether the BAND is live for the pointer — NOT "is the pointer over a
	// table", since the caret's table is the fallback. Read only by
	// `onHandleFocusOut`; plain, never rendered.
	let bandLiveForPointer = false;
	// `$state.raw`: replaced wholesale on every `pointermove`, never mutated
	// field-wise, and read four ways per frame
	// (the preview compare, `targetBandRect`, the template, the drop band).
	// `raw` is what keeps the per-move replacement from building a proxy per
	// object for reads that only ever ask "which band is this".
	//
	// ONE writer — `setPreview` below, which owns the value compare and the
	// `null` polarity. A compare per call site is a compare per bug.
	let preview = $state.raw<BandRect | null>(null);
	/** The rendered handle group — the search root `resumeBand` refocuses
	 * through. A `bind:this` write behind `$state`, like the bubble's `el` binding: the
	 * group mounts and unmounts with `handles`, so a node captured any other way
	 * is a detached one the frame after the band is rebuilt. */
	let overlayEl: HTMLDivElement | null = $state(null);
	// The table the handles (and their preview) belong to: the pointer's wins, the
	// caret's is the fallback for a move whose target carries no table.
	// `$state.raw` — a DOM node replaced wholesale, never field-written.
	let handlesTableEl = $state.raw<HTMLTableElement | null>(null);
	// The table the POINTER is over — the band's owner while set, so the caret
	// path yields. `$state.raw` like `handlesTableEl`.
	let hoveredTableEl = $state.raw<HTMLTableElement | null>(null);
	// The table the open bubble acts on, captured at click time (the click target
	// is the overlay button, not the table). `$state.raw` and NOT a bare `let`:
	// `headerPressed` below derives from it, so a plain `let` invalidates nothing.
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

	// Resolved once per config/handle change, not per render. The `$derived` lives
	// HERE rather than in `table-handle-actions.svelte.ts` because a `$derived`
	// reading state it does not own through a getter goes STALE — the bubble would
	// render its `deleteTable` button and none of its row actions, with nothing
	// logged. `onHandleClick` deliberately bypasses it before its own write (this
	// still holds the previous handle's answer); `createRegistryVersion` owns the
	// host-registration bridge. See docs/details/editor-tables.md.
	const registry = createRegistryVersion();
	const bubbleButtons = $derived.by(() => {
		// Read inside the body (an eager read registers no dependency).
		track(registry.version);
		return resolveBubbleButtons(menus, openHandle);
	});

	// The bubble's placement and focus lifecycle, shared with `TableCellHandle`
	// (`state/table-bubble.svelte.ts`). `contentKey` is what re-measures it when a
	// host swaps `menus` and the button SET changes.
	const bubble = createTableBubble({
		idPrefix: 'ed-tblbubble',
		getEditor: activeEditor,
		contentKey: () => bubbleButtons
	});
	onDestroy(bubble.destroy);

	// The reorder gesture (`state/band-drag.svelte.ts`). It owns the gesture's own
	// state; everything that touches the handle set or the focus latch it borrows
	// back through these callbacks, so those rules stay in one file.
	const bandDrag = createBandDrag({
		getEditor: activeEditor,
		getTableEl: () => handlesTableEl,
		closeBubble: () => {
			if (openHandle) closeBubble();
		},
		setPreview,
		// A closure: `announce` is a prop, and passing it by value would freeze the
		// one it had at creation.
		announce: (message) => announce(message),
		alive,
		dropHandles,
		focusDocument,
		resumeBand,
		markStale: () => {
			handlesStale = true;
		}
	});
	/** The band group's instruction node, from the bubble's id allocator.
	 *
	 * `$derived`, NOT a one-shot read: `createFormIds().id()` reads a `$state` uid
	 * that is `null` until `onMount`, so a plain `const` captured `undefined` at
	 * init and kept it forever — the group's `aria-describedby` then named
	 * nothing and the hint span rendered without an id, which is exactly the
	 * keyboard-reorder instruction this group exists to carry. */
	const bandHintId = $derived(bubble.ids.id('hint'));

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

	/** Transient clear — the hover/selection paths. The buttons are ordinary tab
	 * stops, so unmounting the focused one drops focus to `<body>`. */
	function clearHandles() {
		if (handleFocused()) return;
		dropHandles();
	}

	/** Release the pointer's claims on the band, then drop the overlay through the
	 * focus latch. The three writes every teardown arm on the move path makes, in
	 * ONE function: an arm that forgets one leaves either a frozen band under a
	 * pointer that has left (`hoveredTableEl`) or a stale stand-off with the caret
	 * path (`bandLiveForPointer`). */
	function releasePointerClaim() {
		hoveredTableEl = null;
		bandLiveForPointer = false;
		clearHandles();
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
		// The STATE half of the render gate above: a `menus` swap that empties the
		// band must not leave `openHandle` set with no bubble (a dangling
		// `aria-expanded` and a frozen pointer path). `clearHandles` for the overlay
		// teardown — it honours the focus latch — and `closeBubble` when only the
		// BAND lost its buttons, because the handles must stay. `untrack` keeps this
		// effect from subscribing to the state those verbs write.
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
	// The cell handle (`TableCellHandle`) wears `.tbl-handle` but is ANOTHER
	// surface's: counting it as ours would let a press on it leave an open band
	// bubble up, and a hover over it pass for a band hover.
	const OVERLAY_CHROME_SELECTOR = '.tbl-handle:not(.tbl-handle--cell), .tbl-bubble';

	/** A host label function, contained — ONE function for both handles, since the
	 * two differ only in which callback and noun they use.
	 *
	 * All the label callbacks are HOST CODE read during RENDER (here and in
	 * `TableGrid`), so `callHostValue` is what keeps a throw from taking the overlay
	 * down — the rule `types.ts` states for host callbacks does not stop at the
	 * void ones. The fallback strings live in `constants.ts` with the module's
	 * other user-facing text, so a localising host can find them. */
	function handleName(kind: HandleSide, index: number): string {
		const fallback = kind === 'row' ? rowHandleLabel(index) : columnHandleLabel(index);
		const label = kind === 'row' ? labels?.rowHandle : labels?.columnHandle;
		// The host callback is the latch's ANCHOR, so this surface's broken label
		// cannot silence a second editor's report of the same label (see
		// `callHostValue`).
		return callHostValue(`labels.${kind}Handle`, () => label?.(index) ?? fallback, fallback, label);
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
		// Identity guard before the write: see `sameHandleSet`. `setPreview` and
		// `dropHandles` already compare before writing; this is the same rule for
		// the third hot writer on this component.
		if (!sameHandleSet(handles, next)) handles = next;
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

	/**
	 * Hand the band back to the keyboard after a move: rebuild the set around the
	 * band that landed (`syncHandlesFromCaret` owns that derivation) and focus its
	 * handle. The focus LATCH and the pointer's claim are released first — a new
	 * index is a new key, so `replaceHandles` would otherwise refuse the rebuild —
	 * and `tick()` is what says the button to focus has rendered.
	 */
	async function resumeBand(ed: Editor, side: HandleSide) {
		focusedHandleKey = null;
		handlesStale = false;
		releasePointerClaim();
		syncHandlesFromCaret(ed);
		const handle = handleFor(handles, side);
		if (!handle) {
			dropHandles();
			focusDocument();
			return;
		}
		// Chrome fires `focusout` on a button it REMOVES; honoured, that drops the new set.
		resuming = true;
		await tick();
		resuming = false;
		if (!alive.guard()) return;
		const button = overlayEl?.querySelector<HTMLButtonElement>(
			`[data-handle="${handleKey(handle)}"]`
		);
		// Reported rather than skipped silently: the band is still painted (the
		// set was accepted), so a missing button means the markup's key and
		// `handleKey` have drifted apart — which reads to the user as "the
		// keyboard stopped working".
		if (!button) {
			reportDegradation('table handle was not found to refocus.');
			return;
		}
		button.focus();
	}

	/** Alt+Arrow on a focused handle; `arrowAxis` is the module's ONE arrow→direction
	 * mapping, so a row band moves vertically and a column band horizontally. */
	/** `Alt+Shift+T`: Tab in a table moves between cells, so no other key gets here. */
	export function focusCaretHandle(): boolean {
		const ed = activeEditor();
		if (!ed || !handlesEnabled() || !caretCellInfo(ed)) return false;
		returnOnEscape = true;
		fireAndForget(resumeBand(ed, 'row'));
		return true;
	}

	function onHandleKeyDown(e: KeyboardEvent, handle: HandlePosition) {
		// An idle Escape is the host's, and a prevented one has already closed something.
		if (returnOnEscape && !e.defaultPrevented && handleEscape(e, focusDocument, null)) return;
		if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
		const delta = arrowAxis(e, handle.side === 'row' ? 'vertical' : 'horizontal');
		if (!delta) return;
		e.preventDefault();
		e.stopPropagation();
		fireAndForget(bandDrag.moveByKeyboard(handle, delta));
	}

	/**
	 * A window BLUR ends the gesture — the exit the pointer transport cannot
	 * provide: a release outside the page reaches no `pointerup` and no
	 * `pointercancel`, so the drag would outlive its input and freeze the hover
	 * path (`onPointerMove`'s first branch). See
	 * docs/details/editor-tables.md §The gesture's transport.
	 */
	function onWindowBlur() {
		if (!bandDrag.active) return;
		// The latch goes FIRST. This is the one exit where the focused handle's
		// own `focusout` may never arrive (the case the comment above names), and
		// `clearHandles` refuses while the latch is set — so the teardown would
		// be a no-op in exactly the state it exists for, pinning every later band
		// behind a focused button that is no longer focused. Safe here because a
		// window blur means the document has already lost focus; there is nothing
		// left for the removed button to hand focus back to.
		focusedHandleKey = null;
		bandDrag.end();
		clearHandles();
	}

	function onPointerCancel(e: PointerEvent) {
		// No commit: the browser took the pointer, and the next move rebuilds the band
		// from real geometry. But the hover CLAIM goes with the pointer that was
		// cancelled: on touch a cancelled gesture sends no further `pointermove`, so a
		// claim left set (`hoveredTableEl` suppresses the caret path) outlives every
		// event that could have cleared it. `cancel` answers only for THIS gesture's
		// pointer; the listener is on the window and sees every cancel on the page.
		if (bandDrag.cancel(e)) releasePointerClaim();
	}

	function onPointerMove(e: PointerEvent) {
		// A live drag OWNS the pointer: it derives the drop band from the pointer's
		// position, and the hover path must not recompute the handle set under the
		// band being dragged (nor repaint the hover band over the drop band).
		if (bandDrag.active) {
			if (!handlesEnabled()) {
				bandDrag.end();
				clearHandles();
				return;
			}
			bandDrag.move(e);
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
			// The pointer's CLAIM goes with the pointers that left: `bandLiveForPointer`
			// is what `onHandleFocusOut` reads to decide whether the band may be dropped,
			// and a stale `true` there leaves a frozen band behind a keyboard user who
			// tabs off it.
			releasePointerClaim();
			return;
		}
		if (openHandle) return;
		// The cheap container gate FIRST: this is a window-level listener, so
		// without it every pointermove on the page pays a `composedPath()`
		// allocation plus a `closest()` walk before `contains` rejects it. It
		// cannot stand alone — the overlay is a SIBLING of the container, so every
		// handle and the bubble report `contains(...) === false` — hence the
		// `overOverlayChrome` exemption.
		const containerEl = getContainerEl?.();
		if (containerEl && !eventInsideContainer(containerEl, e) && !overOverlayChrome(e)) {
			// A LEAVE action: `releasePointerClaim` routes through `clearHandles`,
			// which honours the focus latch — a keyboard user standing on a handle
			// must survive the mouse leaving the editor.
			releasePointerClaim();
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
		// The POINTER's TABLE, written on EVERY move — including the moves that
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
			releasePointerClaim();
			return;
		}
		// The element itself can come from the last move that had one: it is the
		// same table, and the liveness check above is what makes the cache safe.
		const tableEl = hovered ?? handlesTableEl ?? caretTable;
		if (!tableEl) {
			releasePointerClaim();
			return;
		}
		// One table-rect read per move, threaded into BOTH consumers —
		// `pointerToCell` and `targetBandRect` each need it, and letting either
		// re-read its own is a forced layout per reader on every pointermove.
		const rect = tableEl.getBoundingClientRect();
		const info = pointerToCell(tableEl, e.clientX, e.clientY, rect);
		if (!info) return;
		// LIVENESS follows a HIT, not a table under the pointer. Written above
		// `pointerToCell` it also covered moves landing in a table's border, cell
		// padding or caption, so a geometry miss left it `true` with no fresh set
		// — and `onHandleFocusOut` refuses to drop the band while it is set,
		// stranding a caret-derived band behind a keyboard user who tabbed off
		// it. `hoveredTableEl` above answers the DIFFERENT question (whose table
		// owns the band) and is written on every move on purpose. Still written
		// before `replaceHandles`: a REFUSED write (a handle holds focus) is a
		// pointer that IS over the band.
		bandLiveForPointer = true;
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

	// No `pointerdown` arm, and that is the fix rather than an omission: a touch
	// TAP is the CARET path's (the guard below and `syncHandlesFromCaret`), while
	// a mouse press is followed by moves that recompute the same answer. The arm
	// that used to live here forwarded a touch press into `onPointerMove`, which
	// returns for `pointerType === 'touch'` BEFORE any geometry — dead by
	// construction, and `TableHandles.dom.test.ts` pins that guard.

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

	// Preview the band a handle button represents while it is hovered or
	// keyboard-focused: the move path above only ever previews the row band
	// (the hovered cell's row), so without this the column band could never
	// be previewed. Leaving the button restores the row preview; moving back
	// over the cells recomputes it anyway.
	function previewHandleBand(handle: HandlePosition) {
		// A drag owns the band preview for its duration (see `bandDrag.move`).
		if (bandDrag.active) return;
		hoverPreview.reschedule(() => {
			// A drag that started in the SAME frame as this hover owns the preview:
			// its drop band is the only one anyone can see, and a queued hover band
			// would overwrite it for a paint.
			if (bandDrag.active) return;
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
		if (openHandle || bandDrag.active) return;
		const row = handleFor(handles, 'row');
		if (row) previewHandleBand(row);
	}

	function onHandleFocus(handle: HandlePosition) {
		focusedHandleKey = handleKey(handle);
		previewHandleBand(handle);
	}

	// The bubble's focus latch, one pair for both table surfaces. Destructured to
	// NAMED locals: the names say which half goes to `onfocus` and which to
	// `onfocusout`, and swapping two `on…` props compiles.
	const { onFocusIn: onBubbleFocusIn, onFocusOut: onBubbleFocusOut } = bubble;

	/**
	 * Where a handle's FOCUSOUT left focus, asked before anything is torn down:
	 * dropping the set here unmounts the button the browser is about to focus, and
	 * a removed focused element fires no focus events, which strands the latch.
	 * `focusout`, not `blur`: `relatedTarget` is undefined on `blur` in WebKit —
	 * the engine Tauri renders in.
	 */
	function focusStaysInOverlay(e: FocusEvent): boolean {
		const next = asElement(e.relatedTarget);
		if (isOverlayChrome(next)) return true;
		// A retargeted `relatedTarget` is the HOST, so the chrome test missed it;
		// the event's own target is inside the overlay by construction.
		return isContainingShadowHost(next, asElement(e.target));
	}

	function onHandleFocusOut(e: FocusEvent) {
		focusedHandleKey = null;
		if (resuming) return;
		// Focus moved to our own sibling: the mounted band is still the one being
		// used, so nothing is stale about it and nothing may be dropped. The
		// sibling's own `focus` handler re-takes the latch from here.
		if (focusStaysInOverlay(e)) return;
		returnOnEscape = false;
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
		// bubble — but `detail === 0` is a keyboard/programmatic activation.
		if (bandDrag.swallowsClick(handle) && e.detail !== 0) return;
		if (e.detail !== 0) returnOnEscape = false;
		// REFUSE the open when the band resolves to no buttons, BEFORE any state
		// write: `bubbleButtons` still holds the previous handle's answer here (it is
		// derived over the `openHandle` this line sets), which is why the resolver is
		// called directly. Without it a legitimately empty band sets `openHandle`
		// with nothing to render — a dangling `aria-expanded` and, because
		// `onPointerMove` returns early on `openHandle`, a frozen overlay.
		if (!resolveBubbleButtons(menus, handle)) return;
		openHandle = handle;
		openTableEl = handlesTableEl;
		// Wires `aria-controls` too, and `detail === 0` (a keyboard activation) moves
		// focus into the bubble next frame, cancellably.
		bubble.open(e.currentTarget as HTMLElement, e.detail === 0);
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
	 * The band bubble's teardown — the same three calls for a DECLINE and a
	 * SUCCESS. The synchronous reclaim is not redundant with `closeBubble`'s
	 * deferred one, which queues only when the BUBBLE held focus.
	 */
	function teardownBandBubble() {
		closeBubble();
		clearHandles();
		focusDocument();
	}

	/**
	 * `act` is `async`, so a synchronous throw becomes a REJECTION, which the
	 * handler floats with `fireAndForget`. Everything inside is guarded
	 * (`runSettled` contains the dispatch's own throw), so the float is a belt —
	 * needed because `bandCommand` can still throw on a table deleted under it.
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
		const decline = (tornDown = false) => {
			// The seam adds the `Editor:` prefix. Reported as well as announced, and
			// not DEV-gated: `false` is the DOCUMENTED NORMAL answer for a stale band.
			reportDegradation(bandActionDeclinedMessage(id));
			announce(ACTION_FAILED_MESSAGE);
			// The async arm tore down before its await, so it passes `true`.
			if (!tornDown) teardownBandBubble();
		};
		// ONE dispatch, ONE ladder. The two arms differ only in WHAT they call; the
		// contained throw, the promise settle, and the fold to `false` are
		// `runSettled`'s — the same ladder `runContextAction` dispatches through.
		// A decline is the documented NORMAL answer for a stale band (a row
		// deleted under an open bubble), so `decline()` announces it as well as
		// reporting it in DEV.
		// THREE states, not two: a non-band id dispatches through the shared
		// registry; a band id WITH its table dispatches band-scoped; a band id whose
		// table is gone is the stale-band DECLINE. Folding the third into the
		// registry arm ran the band action against the caret instead of the band.
		const bandCommand = bandCommandOf(id);
		let outcome: boolean | Promise<boolean>;
		if (!bandCommand) {
			outcome = runSettled(id, () => runAction(id));
		} else if (ed && tableEl && handle) {
			// `handle`, not `handle?.index`: a band command acts on the band it was
			// dispatched FOR, so an arm that cannot name one is the stale-band
			// decline rather than a call with `undefined` where every index-based
			// command has to interpret the absence on its own.
			outcome = runSettled(id, () => bandCommand(ed, handle.index, tableEl));
		} else {
			decline();
			return;
		}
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
			// The TEARDOWN comes BEFORE the await. `openHandle` stays set while the
			// promise is pending and `onPointerMove` returns early on it, so a host
			// action that never answers froze the overlay outright. No ceiling can be
			// imposed on a host promise, so this stops WAITING instead; nothing the
			// teardown drops is needed (`handle`, `ed`, `tableEl` are captured above).
			teardownBandBubble();
			if (!(await outcome)) {
				if (!alive.guard()) return;
				decline(true);
				return;
			}
			// The same liveness gate the decline arm takes, for the same reason: the
			// teardown ran BEFORE the await, so a surface torn down while the promise
			// was pending must not speak a completion into its channel.
			if (!alive.guard()) return;
			announce(BAND_ACTION_DONE_MESSAGE);
			return;
		}
		teardownBandBubble();
		announce(BAND_ACTION_DONE_MESSAGE);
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
	// takes, whose `container` is the bubble's own element (`bubble.el`) — so passing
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

	/** The band's own state goes first; the shared bubble then releases its rect,
	 * trigger and focus latch, and reclaims the caret when the bubble held focus.
	 * That reclaim is the half the keyboard paths never see — a wheel scroll, a
	 * scrollbar drag, an outside press that landed on nothing focusable. */
	function closeBubble() {
		openHandle = null;
		openTableEl = null;
		setPreview(null);
		bubble.close();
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

	function onDocKeyDown(e: KeyboardEvent) {
		if (bandDrag.dragging) {
			handleEscape(e, cancelDrag, null);
			return;
		}
		if (!openHandle) return;
		const target = composedElementFromEvent(e);
		if (bubble.el?.contains(target) || !pressIsForEditor(target, getContainerEl?.())) return;
		handleEscape(e, closeBubble, null);
	}

	function cancelDrag() {
		bandDrag.abort();
		setPreview(null);
	}

	function onWindowScrollOrResize(e: Event) {
		// `resize` invalidates the CLAMP and the flip (both depend on the
		// viewport); a `scroll` only when it is one of the scrollers the table is
		// placed against.
		if (e.type === 'scroll' && !scrollMovesContainer(e, getContainerEl?.())) return;
		// …but a resize that did not move the table is not this GESTURE's.
		if (e.type === 'resize' && bandDrag.active && handlesTableEl && handlesTableRect) {
			if (sameRectWithin(handlesTableRect, handlesTableEl.getBoundingClientRect())) return;
		}
		// A refused teardown is RECORDED: `clearHandles` honours the focus latch, so
		// the stale mark is what lets `onHandleFocusOut` drop the band at next blur.
		handlesStale = true;
		// The DRAG ends here with the geometry it was measuring against. It used
		// to survive: `clearHandles` empties the set and nulls `handlesTableEl`
		// while `dragging` stayed true, so the release took the
		// `!tableEl` branch below and announced a FAILURE for a gesture a scroll
		// had already cancelled. Ending it first also means no arm below can
		// observe an armed gesture against a table that is no longer mounted.
		bandDrag.end();
		closeBubble();
		clearHandles();
	}

	// SCROLL **and** RESIZE are both here, and both are ALSO the bubble's viewport
	// watcher's (`createTableBubble` owns it and registers its own `resize` and
	// `visualViewport` pair for the clamp). So a resize genuinely does arrive twice
	// by design: once to close the stale bubble, once to update the viewport the
	// next bubble clamps against. A scroll is NOT the watcher's concern — the bubble
	// closes rather than re-anchoring — and only the scrollers that can move the
	// table reach the close (`scrollMovesContainer`).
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
		if (handlesTableRect && sameRectWithin(handlesTableRect, rect)) return;
		handlesTableRect = rect;
		const handle = openHandle;
		if (handle) {
			bubble.reanchor();
			setPreview(targetBandRect(handle, tableEl, rect));
			return;
		}
		// Same accounting as the scroll/resize arm: a band frozen by the latch keeps
		// coordinates this shift invalidated, so record the refusal for the blur path.
		handlesStale = true;
		clearHandles();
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

	// The registry subscription's own root scope — see `createRegistryVersion`.
	onDestroy(registry.destroy);
	// A pending hover frame must not repaint a band on a surface that is gone.
	// (The bubble's own frame, viewport watch and `aria-controls` release go with
	// `bubble.destroy`, registered where it is created.)
	onDestroy(() => hoverPreview.destroy());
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
     `scrollMovesContainer`). Svelte tears them down with the component, so there
     is no manual add/remove pair to keep in sync. -->
<svelte:document
	onpointerdowncapture={onDocPointerDown}
	onkeydowncapture={onDocKeyDown}
/><!-- No `onpointerdown` arm: a touch tap fires pointerdown → pointerup → click
	 with NO pointermove in between, and the CARET path is what builds the band
	 from it (`selectionUpdate` → `syncHandlesFromCaret`) — the same arm that
	 serves a keyboard user. `onPointerMove` returns for touch before any
	 geometry, so a window `pointerdown` forwarding the press into it could never
	 have served the tap (see docs/details/editor-tables.md §touch).

     `pointerup`/`pointercancel` are the DRAG's transport, and WINDOW-level on
     purpose: the press that arms a drag is on a 24px handle button, and the
     pointer leaves it on the first move. A `setPointerCapture` on the button
     would be lost	 with it the moment a drop re-renders the handle set. -->
<svelte:window
	onpointermove={onPointerMove}
	onpointerup={bandDrag.release}
	onpointercancel={onPointerCancel}
	onscrollcapture={onWindowScrollOrResize}
	onresize={onWindowScrollOrResize}
	onblur={onWindowBlur}
/>
{#if handles.length > 0}
	<!-- `role="group"`, and it is not decoration: `Editor.svelte` renders this
	     overlay AFTER the document host, so in reading order the handles follow
	     the article — but "Row 2 actions" on its own still says nothing about
	     what it acts on. A group with a name is the cheapest answer that does not
	     change the roving contract (`role="none"` would DELETE the context this
	     exists to add). The bubble stays OUTSIDE the group: it is its own named
	     surface with its own keyboard contract. -->
	<div
		bind:this={overlayEl}
		role="group"
		aria-label={labels?.tableControls ?? TABLE_CONTROLS_LABEL}
		aria-describedby={bandHintId}
	>
		<!-- The reorder shortcut is announced here, once: it is the only way to
		     move a band without a pointer, and the handles' own names stay
		     `Row N actions` / `Column N actions` (a name is not an instruction). -->
		<span id={bandHintId} class="ed-sr-only">{TABLE_BAND_INSTRUCTION}</span>
		{#each handles as handle (handleKey(handle))}
			<!-- **No `data-tip` here, deliberately.** The handle is a positional
			     affordance sitting under the pointer at the band's own edge, and its
			     tip would paint over the band preview the hover just started — a
			     label covering the thing it labels. What the control IS is carried by
			     the preview and by the bubble it opens (whose own buttons are
			     labelled); the name below exists for assistive tech. See
			     docs/details/editor-accessibility.md §`TipWrap`'s proxy contract. -->
			{@const handleLabel = handleName(handle.side, handle.index)}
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
				class:is-dragging={bandDrag.isCarried(handle)}
				data-handle={handleKey(handle)}
				data-no-swipe
				style:left={`${handle.x}px`}
				style:top={`${handle.y}px`}
				aria-label={handleLabel}
				/* A button whose primary affordance is a drag: "row handle" names what it
				   is, which its label ("Row 2 actions") and the painted band cannot. The
				   description is a LABEL field because a translated name followed by an
				   English role is the same partial translation as the reverse. */
				aria-roledescription={handle.side === 'row'
					? (labels?.rowHandleRole ?? ROW_HANDLE_ROLE)
					: (labels?.columnHandleRole ?? COLUMN_HANDLE_ROLE)}
				aria-expanded={isOpen}
				aria-keyshortcuts={handle.side === 'row'
					? TABLE_BAND_KEYSHORTCUTS.row
					: TABLE_BAND_KEYSHORTCUTS.column}
				onkeydown={(e) => onHandleKeyDown(e, handle)}
				onclick={(e) => onHandleClick(e, handle)}
				onpointerdown={(e) => bandDrag.arm(e, handle)}
				onmouseenter={() => previewHandleBand(handle)}
				onmouseleave={resetHandlePreview}
				onfocus={() => onHandleFocus(handle)}
				onfocusout={onHandleFocusOut}
			></button>
		{/each}
		{#if preview}
			<div
				class="tbl-preview"
				class:is-drop={bandDrag.dragging}
				style:left={`${preview.x}px`}
				style:top={`${preview.y}px`}
				style:width={`${preview.w}px`}
				style:height={`${preview.h}px`}
				aria-hidden="true"
			></div>
		{/if}
	</div>
	{@const placement = bubble.placement}
	{#if openHandle && placement && bubbleButtons}
		<!-- `placement` carries the `below`/`top` pairing (see
		     `state/table-bubble.svelte.ts`), checked behaviourally by the
		     `below/top compose against the CSS transform` block in
		     `TableHandles.dom.test.ts`. -->
		<BubbleShell
			bind:element={bubble.el}
			extraClass="tbl-bubble"
			id={bubble.ids.uid ?? undefined}
			tabindex={-1}
			label={labels?.tableActions ?? TABLE_ACTIONS_LABEL}
			below={placement.below}
			left={placement.left}
			top={placement.top}
			unmeasured={placement.unmeasured}
			pointer="stop"
			onfocus={onBubbleFocusIn}
			onfocusout={onBubbleFocusOut}
			keys={{ container: bubble.el, close: () => closeBubble(), focusDocument }}
		>
			{#each bubbleButtons.band as a (a.id)}
				{@render bubbleButton({ action: a, pressed: headerPressedFor(a.id) })}
			{/each}
			{#if bubbleButtons.deleteTable}
				{@const del = bubbleButtons.deleteTable}
				<!-- The separator needs a band to separate. `resolveBubbleButtons`
				     answers `{ band: [], deleteTable }` for a host whose `table.edit`
				     names only the band-LESS delete (and for a handle-less resolve), so
				     an unconditional span becomes the bubble's FIRST child — a leading
				     divider, which reads as a rendering fault. `ContextBubble` states the
				     same rule as `groupSeparatorAt`; this is its sibling. -->
				{#if bubbleButtons.band.length > 0}
					<span class="ed-sep" aria-hidden="true"></span>
				{/if}
				{@render bubbleButton({ action: del, fallbackIcon: Table2 })}
			{/if}
		</BubbleShell>
	{/if}
{/if}
