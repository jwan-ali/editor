<script lang="ts">
	import { Table2 } from '@lucide/svelte';
	import type { Editor } from '@tiptap/core';
	import { onDestroy, type Component } from 'svelte';
	import {
		editorMenus,
		lookupContextAction,
		sectionOpensOnHandle,
		unknownContextActionWarning,
		type ContextMenuAction,
		type EditorMenusConfig
	} from '../editor-menus';
	import { composedElementFromEvent, eventInsideContainer, setAriaControls } from '../menu-dom';
	import { createFormIds } from '../state/form-ids.svelte';
	import { deferDocumentRefocus, focusEditor, resolveActiveEditor } from '../panel-focus';
	import { settleActionResult } from '../actions';
	import { contextActionFailedMessage } from '../editor-menus';
	import { BUBBLE_ROVE_SELECTOR, bubbleFocusLatch, focusEdge, handleBubbleKeys } from '../roving';
	import { clampCenter, TABLE_BUBBLE_OFFSET_PX } from '../placement';
	import { createViewportWatch } from '../state/viewport-watch.svelte';
	import {
		caretCellInfo,
		caretTableEl,
		computeHandles,
		headerPressedState as headerState,
		pointerToCell,
		tableBubbleFlipsBelow,
		tableHandleCommands,
		targetBandRect,
		type BandRect,
		type HandlePosition
	} from '../table-handles';
	import BubbleButton from './BubbleButton.svelte';

	let {
		getEditor,
		editor = null,
		runAction,
		menus = editorMenus,
		getContainerEl
	}: {
		getEditor: () => Editor | null;
		editor?: Editor | null;
		/** Registry action dispatch (same path ContextBubble uses). */
		runAction: (id: string) => void | boolean | Promise<boolean>;
		/** Menu config — the bubble lists the band's actions from menus.table.edit. */
		menus?: EditorMenusConfig;
		/** The editor's scroll container. When supplied, pointer moves outside it
		 * skip the caret/geometry work entirely (the handles only matter over the
		 * document); omitted — as in tests — no gating happens. */
		getContainerEl?: () => HTMLElement | null | undefined;
	} = $props();

	// The `editor` prop (the live instance) or the getter, through the shared
	// seam — the same one `ContextBubble` reads. This line was byte-identical in
	// both files under a comment in each claiming they could not drift, which is
	// the claim-about-a-copy shape the seventeenth pass found five of.
	// `panel-focus.ts#resolveActiveEditor` owns the shape and the reasoning.
	//
	// `liveEditor` under it, not the bare pair: a `selectionUpdate` handler, a
	// `pointermove` and a dispatched action can all arrive after editor teardown
	// but before shell teardown, and the instance is non-null then — just dead.
	// Folding the check into the accessor fixes every consumer at once, and
	// `focusEditor`/`deferDocumentRefocus` (the two reclaim paths below) apply
	// the same check again, which is idempotent.
	const activeEditor = (): Editor | null => resolveActiveEditor(editor, getEditor);

	// Handles for the band the pointer is over; empty hides the whole overlay.
	// `$state.raw` for the same reason as `openRect`/`preview` below: the array
	// is replaced wholesale on every `pointermove` and never mutated in place,
	// so there is no per-index source map to build — and its ELEMENTS are plain
	// object literals, which `$state` does deep-proxy, so `handles.find(…)` and
	// `handle.x` were each paying a `get` trap on a 60–120 Hz path.
	let handles = $state.raw<HandlePosition[]>([]);
	// `$state.raw`, not `$state`: this is only ever REPLACED wholesale (on
	// handle click and on close — never a field write), and the documented rule
	// for that is `raw` (docs/editor.md § `$state` vs `$state.raw`). The
	// previous comment justified `$state` by read FREQUENCY, which is the
	// invalidation-granularity argument inverted: a `raw` write invalidates
	// exactly the readers a field-wise write would have spared, and there are no
	// field writes here to spare.
	let openHandle = $state.raw<HandlePosition | null>(null);
	// True while a handle button holds DOM focus, so the hover/selection paths
	// cannot unmount it. Tracked with the buttons' own focus/blur rather than an
	// `activeElement` read: the editor can live inside a shadow root, where
	// `document.activeElement` is the shadow HOST and any `contains` test against
	// the button always fails.
	let handleFocused = false;
	// Instance-scoped id for the bubble, so the handle button that opened it can
	// point `aria-controls` at it — the pair `aria-expanded` cannot express on
	// its own. Same hydration-safe allocation as the panels' (see
	// `createFormIds`): null until mount, so the attribute is omitted on the
	// server and the first client render.
	const ids = createFormIds('ed-tblbubble');
	// The unwire for whichever handle currently owns the bubble. The trigger
	// element itself is deliberately NOT kept: `setAriaControls` closes over it,
	// so holding the release is all the state that was ever needed — the
	// `openTriggerEl` field existed only so `closeBubble` had something to
	// unwire, and a write-only field is a place for the two to drift.
	let releaseBubbleTrigger: () => void = () => {};
	/** Point a handle button's `aria-controls` at the bubble id, and release
	 * the PREVIOUS one.
	 *
	 * One function for both directions, because releasing only the latest
	 * trigger is what stranded the token: `onDocPointerDown` deliberately
	 * ignores a press on `.tbl-handle`, so clicking the row handle and then the
	 * column handle never closed the bubble in between — the column handle got
	 * the id while the row handle kept its copy, and that copy survived the
	 * close and pointed at an id no longer in the DOM.
	 *
	 * The release is ownership-checked inside `setAriaControls`, which is what
	 * makes "remove the token" safe when the holder has legitimately moved on —
	 * the same property `PanelShell`'s `$effect` cleanup depends on. */
	function setBubbleTrigger(el: HTMLElement | null) {
		releaseBubbleTrigger();
		releaseBubbleTrigger = setAriaControls(el, ids.uid);
	}
	// Whether the pointer is currently over a table, so releasing the focus
	// guard can also drop the stale handles it kept alive. Plain, not `$state`:
	// read only from the blur path, never in the template.
	let pointerOverTable = false;
	// Whether focus is parked inside the bubble, so `closeBubble` knows a
	// dismissal has to hand focus back. Tracked with focusin/focusout on the
	// bubble (composed events cross the shadow boundary; an `activeElement`
	// read would not) rather than a `contains` probe.
	let bubbleFocused = false;
	// `$state.raw`, not `$state`, for TWO reasons, and the first one matters
	// more than the trap count:
	//  1. `openRect` is replaced wholesale and never mutated field-wise, so
	//     `$state` would build a per-field source map and deep-compare on write
	//     for nothing. `raw` invalidates the whole signal in one shot, which is
	//     the granularity the reads below want (bubbleLeft, the template,
	//     tableBubbleFlipsBelow all want "the rect changed").
	//  2. It also keeps the object out of a deep proxy on the hot open/close
	//     path.
	// It is NOT because these are prototype accessors — Svelte 5 does not proxy
	// class instances at all (`proxy.js` returns non-plain prototypes as-is), so
	// a DOMRect or a DOM node was never wrapped and there was no per-read `get`
	// trap to avoid. `raw` is still the right call, for reason 1. (An earlier
	// version of this comment claimed the trap reason, and docs/editor.md
	// repeated it as the module-wide rationale — corrected in both.)
	let openRect = $state.raw<DOMRect | null>(null);
	// Same shape and same reasoning as `openRect` above: a plain object literal
	// written on every `pointermove`, read four ways per frame by
	// `computeHandles`, the preview compare and the template key. Replaced
	// wholesale, never mutated — and being a plain literal it IS proxied by
	// `$state`, so this one genuinely did pay a `get` trap per read.
	//
	// ONE writer — `setPreview` below. The four call sites (caret sync, pointer
	// move, handle focus/hover, handle click) each used to carry their own
	// four-field compare, and the two were not the same compare: the focus path
	// skipped a `null` band and so kept painting the PREVIOUS row's rect after
	// that row was deleted, while the other two cleared it. The click path had
	// no compare at all.
	let preview = $state.raw<BandRect | null>(null);
	let bubbleWidth = $state(0);
	// The viewport, from the shared watcher `ContextBubble` also uses — the
	// subscription, the snapshot and the rAF-coalesced read were ~40 lines
	// written out twice and had already diverged in the one part that is
	// genuinely per-surface (this surface does not clamp Y; it flips instead, via
	// `tableBubbleFlipsBelow`). Unmeasured falls back to the raw centre, which is
	// this surface's choice about a first frame, not a shared default.
	//
	// Released in the component's own teardown below rather than in an `$effect`:
	// the subscription outlives every effect this component has.
	const viewport = createViewportWatch();
	const bubbleLeft = $derived.by(() => {
		if (!openRect || bubbleWidth <= 0) return openRect ? openRect.left + openRect.width / 2 : 0;
		return clampCenter(openRect.left + openRect.width / 2, bubbleWidth, viewport.width);
	});
	// The hovered (or open) band, drawn as a translucent preview rectangle.
	// Declared `$state.raw` up with `openRect` above (one rationale, one place).
	// The table the handles (and their preview) currently belong to. Handles
	// follow the hovered table, not just the caret's, so multi-table
	// documents work: the pointer's own table wins, the caret's table is the
	// fallback for moves whose target carries no table.
	//
	// `$state.raw`: a DOM node that is only ever replaced wholesale (three
	// writers, no field writes). Its sibling `openTableEl`, eleven lines below,
	// states the rule verbatim and is `raw` for exactly this reason.
	let handlesTableEl = $state.raw<HTMLTableElement | null>(null);
	// The table the open bubble acts on — captured on handle click, when the
	// click target is the overlay button (not the table) and the source can
	// no longer be re-derived from the event.
	// `$state.raw`, not a bare `let`: `headerPressedState` (below) is a
	// `$derived` whose only source for WHICH table it probes is this field, and
	// a plain `let` invalidates no reaction. It happened to recompute anyway
	// because both writers (`onHandleClick`, `closeBubble`) touch the reactive
	// `openHandle`/`openRect` in the same synchronous block — so the next
	// writer that touched only this would render the PREVIOUS table's header
	// state, with no error. `raw` because it is only ever replaced wholesale.
	let openTableEl = $state.raw<HTMLTableElement | null>(null);

	type TableBandSide = 'row' | 'column';

	/**
	 * One band's command signature, named so the record below can be
	 * `satisfies`-checked against it — which is what makes a renamed or
	 * re-signatured command fail to COMPILE, and the read side is the only cast.
	 */
	type BAND_COMMAND = (
		editor: Editor,
		index: number | undefined,
		tableEl: HTMLTableElement | undefined
	) => boolean;

	/** The band an id belongs to, or `null` for a band-less one. */
	function bandSideOf(id: string): TableBandSide | null {
		return (
			(TABLE_BAND as Record<string, { side: TableBandSide | null } | undefined>)[id]?.side ?? null
		);
	}

	// Band membership: which configured action ids belong on the row vs column
	// bubble, and the command each one dispatches. ONE record for both, and
	// everything else in `menus.table.edit` (mergeOrSplit, etc.) stays reachable
	// through the selection-bubble path.
	//
	// It was four lists. `ROW_BAND_IDS` and `COLUMN_BAND_IDS` named the eight
	// band ids; `menus.table.edit.includes('deleteTable')` plus
	// `resolveTableAction('deleteTable')` named the ninth a third and fourth time
	// inside the derived that resolves the bubble; and `BAND_COMMANDS` named all
	// nine again as its keys, beside a `Table2` import and a lookup that no
	// longer existed. `deleteTable` is in NO band, which is the whole reason it
	// needed its own arm — so the three spellings of it were the visible symptom
	// of the band question being answered in four places.
	//
	// The `side` is what the band is, and `TABLE_BAND.deleteTable` is the
	// band-less one, which is the shape the derived below actually wants: "give
	// me the actions for this side, and separately the delete-table action if the
	// host configured it". `command` is `null` for an id with no band-aware
	// command, which `act` then dispatches through the shared registry instead.
	const TABLE_BAND = {
		addRowBefore: { side: 'row', command: tableHandleCommands.addRowBefore },
		addRowAfter: { side: 'row', command: tableHandleCommands.addRowAfter },
		toggleHeaderRow: { side: 'row', command: tableHandleCommands.toggleHeaderRow },
		deleteRow: { side: 'row', command: tableHandleCommands.deleteRow },
		addColumnBefore: { side: 'column', command: tableHandleCommands.addColumnBefore },
		addColumnAfter: { side: 'column', command: tableHandleCommands.addColumnAfter },
		toggleHeaderColumn: { side: 'column', command: tableHandleCommands.toggleHeaderColumn },
		deleteColumn: { side: 'column', command: tableHandleCommands.deleteColumn },
		// Band-aware too (it focuses the handle's table first so a multi-table
		// page deletes the right one) but in no band, so it never appears in
		// `resolveBandActions`' answer.
		deleteTable: { side: null, command: tableHandleCommands.deleteTable }
	} as const satisfies Record<string, { side: TableBandSide | null; command: BAND_COMMAND }>;

	// Registry-driven (labels/icons/config all come from menus.table.edit via
	// contextMenuRegistry — same source ContextBubble resolves from).
	// Unknown ids warn in DEV like resolveMenuActions does (once per id — this
	// runs per render); ids outside the row/column band are intentionally
	// excluded, not unknown. Everything else in menus.table.edit (mergeOrSplit,
	// etc.) stays reachable through the selection-bubble path.
	// A PLAIN `Set` (hence the disable), deliberately not a `SvelteSet` — the
	// lint rule that wants reactive built-ins is right by default and wrong
	// here, and here it is not merely wasteful but illegal. `resolveTableAction`
	// is reached from `bubbleButtons`, a `$derived.by`, and a `SvelteSet.add`
	// routes its size through Svelte's rune-aware `set()`, which THROWS
	// `state_unsafe_mutation` when the active reaction is a derived. So an
	// unknown id in `menus.table.edit` made the bubble's derived throw instead of
	// degrading, and the `{#if … bubbleButtons}` that gates the whole bubble
	// evaluated false — the "no delete button and no breadcrumb" case this ledger
	// exists to make findable, reproduced by the ledger meant to expose it. The
	// `has` read has the mirror problem: it reads the same source the write moves,
	// so registering the read as a dependency would make the derived
	// self-invalidating. A plain set has neither issue. (Contrast
	// `state/upload.svelte.ts`, whose lease map IS read by a `$derived`.)
	// eslint-disable-next-line svelte/prefer-svelte-reactivity
	const warnedTableActionIds = new Set<string>();
	// One resolution, one warning. `resolveBandActions` and `bubbleButtons` both
	// asked the registry for ids, and only the first reported an unknown one —
	// which is the worse half to miss, because `deleteTable` is in NO band, so
	// `resolveBandActions` never inspects it and a host that renames or removes
	// it rendered a handle bubble with no delete button and no breadcrumb at
	// all. Both callers go through here so the ledger and the lookup cannot
	// drift apart.
	function resolveTableAction(id: string) {
		const action = lookupContextAction(id);
		if (action) return action;
		if (import.meta.env.DEV && !warnedTableActionIds.has(id)) {
			warnedTableActionIds.add(id);
			console.warn(unknownContextActionWarning(id));
		}
		return null;
	}
	function resolveBandActions(handle: HandlePosition | null) {
		if (!handle) return [];
		if (!menus.enabled || !sectionOpensOnHandle(menus.table)) return [];
		const actions = [];
		for (const id of menus.table.edit) {
			// `bandSideOf`, the ONE band answer. The old two-list form had to keep
			// `ROW_BAND_IDS` and `COLUMN_BAND_IDS` in step with each other and with
			// `menus.table.edit`; a new band id meant editing three files.
			if (bandSideOf(id) !== handle.side) continue;
			const action = resolveTableAction(id);
			if (action) actions.push(action);
		}
		return actions;
	}

	// Resolved once per config/handle change, not once per render: calling
	// `bubbleActions(openHandle)` inline re-walks `menus.table.edit` and re-does
	// the `Object.hasOwn` lookups on every render. `deleteTable` comes from the
	// same registry resolution as the band actions, so a host overriding its
	// label/icon is honored here too — hardcoding it would silently ignore that
	// override.
	const bubbleButtons = $derived.by(() => {
		const handle = openHandle;
		if (!menus.enabled || !sectionOpensOnHandle(menus.table)) return null;
		const band = resolveBandActions(handle);
		// `deleteTable` is the one band-LESS id, so it gets its own arm — and the
		// id is named once, from `TABLE_BAND`'s own key set, rather than spelled
		// here a second time next to the record that already carries it.
		const bandless = Object.keys(TABLE_BAND).filter((id) => bandSideOf(id) === null);
		const deleteTable = bandless.length
			? menus.table.edit.includes(bandless[0])
				? resolveTableAction(bandless[0])
				: null
			: null;
		// An EMPTY result is `null`, not `{band: [], deleteTable: null}`. The
		// template gates the bubble on this, and a truthy object with nothing in
		// it rendered a floating pill labelled "Table actions" containing no
		// buttons — which then swallowed arrow keys, because `handleMenuKeys`
		// consumes them against a container whose rows match nothing. Both are
		// reachable from a host that narrows `menus.table.edit` to an action in
		// no band: `editorMenus.table.edit` carries `mergeOrSplit`, which is
		// reachable only through the selection bubble, so a host may legitimately
		// leave it as the sole edit action.
		if (band.length === 0 && !deleteTable) return null;
		return { band, deleteTable };
	});

	/** Unconditional teardown — a real close, like `destroy()` on a coalescer.
	 *
	 * INVARIANT: this may only run when the bubble is CLOSED. It empties
	 * `handles`, and the bubble lives inside `{#if handles.length > 0}`, so
	 * calling it with a bubble open would unmount the bubble without unwiring
	 * it — stranding a dangling `aria-controls` on the trigger and dropping
	 * focus to `<body>`. Every current caller pairs it with `closeBubble()`, or
	 * runs on the teardown path; `closeBubble` is asserted first here so a
	 * future caller that forgets gets the focus reclaim and the attribute
	 * cleanup rather than a silently broken bubble. */
	function dropHandles() {
		if (openHandle) closeBubble();
		handles = [];
		setPreview(null);
		handlesTableEl = null;
	}

	/** The ONE writer of `preview`, for all four producers.
	 *
	 * Two things it owns. First the value compare: `targetBandRect` builds a
	 * fresh object per call, and `preview` is `$state.raw`, so a blind
	 * assignment is a full invalidation of the overlay subtree — on the
	 * `pointermove` path that is every frame. Second the `null` POLARITY: a
	 * `null` band means "this band does not exist" (a deleted row, a column
	 * past the grid) and the honest response is to CLEAR, not to keep the
	 * previous rect. One of the three hand-written compares had the opposite
	 * polarity, so a keyboard user who tabbed onto a handle and then deleted
	 * its row kept a translucent band painted over nothing.
	 *
	 * Clearing an already-clear preview is a no-op: the identity check covers
	 * `null → null` explicitly rather than leaning on `$state.raw` internals
	 * to skip the write. */
	function setPreview(band: BandRect | null) {
		if (preview === band) return;
		if (
			preview &&
			band &&
			preview.x === band.x &&
			preview.y === band.y &&
			preview.w === band.w &&
			preview.h === band.h
		)
			return;
		preview = band;
	}

	/** Transient clear — the hover/selection paths, which a keyboard user must
	 * not be able to strand focus on. The handle buttons are plain `<button>`s
	 * with no `tabindex`, so they are ordinary tab stops; unmounting the focused
	 * one drops focus to `<body>` with no target to fall back to. Same guard the
	 * selection bubble uses (`keepOpenForKeyboardFocus` in
	 * state/context-menu.svelte.ts) for the same class of bug. */
	function clearHandles() {
		if (handleFocused) return;
		dropHandles();
	}

	function syncHandlesFromCaret(ed: Editor) {
		try {
			const info = caretCellInfo(ed);
			if (!info) {
				clearHandles();
				return;
			}
			// `info.cell` is already index-matched — no second row walk.
			// One table-rect read, threaded into both consumers (this used to
			// read it twice on a selection-update frame).
			const tableRect = info.tableEl.getBoundingClientRect();
			// Same two disciplines as the pointer path below, which is what
			// `onPointerMove` was already doing and this was not:
			//  - `prev` is the EXISTING set, not `[]`. Passing `[]` makes
			//    `computeHandles` take its no-previous branch and allocate a
			//    fresh pair on every call, so a keystroke inside one cell
			//    re-rendered both handle buttons for geometry that did not move.
			//    `[]` is still right when the table CHANGED — the hysteresis is
			//    per table, and a stale set must not survive the jump.
			//  - `preview` goes through `setPreview`, which owns the value
			//    compare (it is `$state.raw`, so "did not change" is worth
			//    spelling rather than leaving to a fresh-object identity).
			const freshTable = handlesTableEl !== info.tableEl;
			handlesTableEl = info.tableEl;
			handles = computeHandles(
				freshTable ? [] : handles,
				{ row: info.row, col: info.col, rect: info.cell.getBoundingClientRect() },
				tableRect
			);
			setPreview(targetBandRect(handles[0], info.tableEl, tableRect));
		} catch {
			clearHandles();
		}
	}

	$effect(() => {
		if (!menus.enabled || !sectionOpensOnHandle(menus.table)) {
			dropHandles();
			return;
		}
		const ed = activeEditor();
		if (!ed || typeof ed.on !== 'function') return;
		const onSelectionUpdate = () => {
			if (openHandle) closeBubble();
			syncHandlesFromCaret(ed);
		};
		ed.on('selectionUpdate', onSelectionUpdate);
		return () => {
			ed.off?.('selectionUpdate', onSelectionUpdate);
		};
	});

	/** This component's own floating chrome — the handle buttons and the band
	 * bubble. One selector, because the gate above and the early return below
	 * have to agree about what counts as chrome, and two hand-spelled copies of
	 * the pair is how the one that was skipped came to be skipped. */
	const OVERLAY_CHROME_SELECTOR = '.tbl-handle, .tbl-bubble';

	/**
	 * Is this event inside the overlay chrome? The same cheap-then-composed shape
	 * as `eventInsideContainer` (`menu-dom.ts`), and for the same reason: a
	 * window-bound listener sees a retargeted `e.target` inside a shadow root, so
	 * the cheap read misses and the composed one answers. It is a local because
	 * the selector is this surface's own — the seam that would generalise it is
	 * `eventInsideContainer`, and a second `closest` walk on the page-wide path is
	 * the cost the gate exists to avoid.
	 */
	function overOverlayChrome(e: Event): boolean {
		const raw = e.target;
		if (typeof Element !== 'undefined' && raw instanceof Element) {
			if (raw.closest(OVERLAY_CHROME_SELECTOR)) return true;
		}
		const composed = composedElementFromEvent(e);
		return Boolean(composed && (composed as Element).closest?.(OVERLAY_CHROME_SELECTOR));
	}

	function onPointerMove(e: PointerEvent) {
		if (!menus.enabled || !sectionOpensOnHandle(menus.table)) {
			dropHandles();
			return;
		}
		const ed = activeEditor();
		if (!ed || openHandle) return;
		// The cheap container gate FIRST — this is a window-level listener, so
		// without it every pointermove anywhere on the page paid a
		// `composedPath()` allocation plus a `closest('.tbl-handle, .tbl-bubble')`
		// walk before the existing `contains` check rejected it. The `hover`
		// tracker's window listener had the same shape, so the seam is the same
		// one: `eventInsideContainer`, because a window listener sees a
		// retargeted target inside a shadow root (see its docstring).
		//
		// The gate cannot stand alone, and that is a topology fact rather than a
		// judgement call: the overlay chrome is a SIBLING of the container, not a
		// descendant. `Editor.svelte` renders `TableHandles` next to the
		// `.tiptap-editor` div it binds as `getContainerEl`, so every handle
		// button and the bubble itself report `container.contains(...) === false`
		// and this branch fired for all of them — `dropHandles()` unmounted the
		// button the pointer was travelling onto, so a click never landed and the
		// row/column bubble was unopenable by mouse (and by tap, since
		// `onpointerdown` shares this handler). The unconditional
		// `eventInsideContainer` test made the `.tbl-bubble` early return below
		// unreachable, so the "outside the container" test has to exclude the
		// overlay the same way it excludes a pointer on a different table.
		const containerEl = getContainerEl?.();
		if (containerEl && !eventInsideContainer(containerEl, e) && !overOverlayChrome(e)) {
			// Still drop: a pointer that left both the container and the overlay
			// must take the handles and preview with it, or they hover over
			// whatever is underneath.
			//
			// `clearHandles()`, not `dropHandles()` — this arm is a LEAVE action,
			// which is exactly what that guard is for, and all four other pointer
			// teardown arms below route through it. It was the one that did not:
			// handles materialise from `syncHandlesFromCaret`, so a keyboard user
			// can Tab onto a row handle with no pointer involved, then move the
			// mouse anywhere off `.tiptap-editor` and have the button they are
			// standing on unmounted — focus to `<body>`, and the next Tab restarts
			// from the top of the document. The bubble's `deferDocumentRefocus`
			// reclaim does not cover it: `bubbleFocused` is driven by the
			// BUBBLE's own focusin/focusout, and a handle is its sibling, not a
			// descendant.
			clearHandles();
			return;
		}
		const target = composedElementFromEvent(e);
		// Pointer over the overlay chrome is not a document hover: leave
		// handles and preview untouched (this also keeps a handle-button hover
		// preview from being reset by the move events the hover itself fires).
		if (target?.closest?.(OVERLAY_CHROME_SELECTOR)) return;
		// The hovered table wins; the caret's table is the fallback for moves
		// whose target carries no table (a synthetic window-target dispatch,
		// or the pointer resting on non-table content).
		const hovered =
			target instanceof Element ? (target.closest('table') as HTMLTableElement | null) : null;
		// LIVENESS, asked on every move that has no hovered table — and asked
		// before the cached element, not after. "The caret left the table" is the
		// one signal that owns the handle reset, so it cannot be answered from a
		// cache: reading `handlesTableEl` first would keep the handles mounted
		// after the caret walked out. What made that affordable is that the
		// question is cheap on its own: `caretTableEl` is the `$from`/`nodeDOM`
		// half of `caretCellInfo` at O(selection depth), where `caretCellInfo`
		// adds a full `hasSpans` scan of every cell on top. A pointer resting over
		// ordinary text is the common case here, and that scan ran per
		// `pointermove` at 60–120 Hz, usually discarded a few lines below because
		// the hit test missed.
		const caretTable = hovered ? null : caretTableEl(ed);
		if (!hovered && !caretTable) {
			pointerOverTable = false;
			clearHandles();
			return;
		}
		// The element itself can come from the last move that had one: it is the
		// same table, and the liveness check above is what makes the cache safe.
		const tableEl = hovered ?? handlesTableEl ?? caretTable;
		if (!tableEl) {
			pointerOverTable = false;
			clearHandles();
			return;
		}
		pointerOverTable = true;
		// One table-rect read per move, threaded into both consumers —
		// `pointerToCell` used to re-read it itself, and `targetBandRect`
		// reads it again, so a single pointermove cost three forced layouts.
		const rect = tableEl.getBoundingClientRect();
		const info = pointerToCell(tableEl, e.clientX, e.clientY, rect);
		if (!info) return;
		// Hysteresis is per table: crossing into another table recomputes
		// even when the row/column indices coincide with the previous set
		// (computeHandles alone would return the stale positions).
		const freshTable = handlesTableEl !== tableEl;
		handlesTableEl = tableEl;
		handles = computeHandles(freshTable ? [] : handles, info, rect);
		// `setPreview` owns the value compare: `targetBandRect` builds a fresh
		// object per move, and a blind assignment would re-render the overlay
		// on every pointermove within the same band. Deliberately not
		// rAF-coalesced (like the hover tracker in doc-listeners.ts, this path
		// is event-sequence-sensitive and the browser already coalesces
		// pointermove per frame).
		setPreview(targetBandRect(handles[0], tableEl, rect));
	}

	// (No pointerleave reset: handles persist while the caret is still inside
	// a table — the null-table branch in onPointerMove owns the reset.)

	// Preview the band a handle button represents while it is hovered or
	// keyboard-focused: the move path above only ever previews the row band
	// (the hovered cell's row), so without this the column band could never
	// be previewed. Leaving the button restores the row preview; moving back
	// over the cells recomputes it anyway.
	function previewHandleBand(handle: HandlePosition) {
		const tableEl = handlesTableEl;
		// No table means no band to preview, and the handles are on their way out
		// (`dropHandles` clears `preview` on that path) — so this early return
		// leaves the preview alone rather than clearing it, which is the one
		// case where "I have nothing to say" is the right answer.
		if (!tableEl) return;
		// The `null` band goes straight through. This path used to SKIP it,
		// which is how a keyboard user who tabbed onto a handle and then deleted
		// that row kept a translucent band painted over nothing.
		setPreview(targetBandRect(handle, tableEl, tableEl.getBoundingClientRect()));
	}

	function resetHandlePreview() {
		// `previewHandleBand` already opens the same `handlesTableEl` guard and
		// ends on the same `targetBandRect` write; only the band differs.
		if (openHandle) return;
		const row = handles.find((h) => h.side === 'row');
		if (row) previewHandleBand(row);
	}

	function onHandleFocus(handle: HandlePosition) {
		handleFocused = true;
		previewHandleBand(handle);
	}

	// The focus latch is `bubbleFocusLatch`'s (see roving.ts) — shared with
	// `ContextBubble`, which had a byte-identical copy of this handler
	// (comment included). Both `closeBubble` paths gate their
	// `deferDocumentRefocus` reclaim on the value this writes.
	const onBubbleFocusOut = bubbleFocusLatch(
		() => bubbleEl,
		(v) => (bubbleFocused = v)
	);

	function onHandleBlur() {
		handleFocused = false;
		resetHandlePreview();
		// The guard can strand stale handles: they materialise from the caret
		// with no pointer involved, so a keyboard user can Tab onto one and Tab
		// off again with nothing having ever hovered a table. Release them here
		// rather than waiting for a move that may never come. Focus landing in
		// the bubble keeps them (the bubble's own Escape/act paths close it).
		if (!openHandle && !pointerOverTable) dropHandles();
	}

	function onHandleClick(e: MouseEvent, handle: HandlePosition) {
		e.stopPropagation();
		openHandle = handle;
		openTableEl = handlesTableEl;
		openRect = (e.currentTarget as HTMLElement).getBoundingClientRect();
		// `aria-expanded` says the button owns a popup; `aria-controls` names it.
		// Same seam as the panels' (`PanelShell` wires theirs in an `$effect`).
		setBubbleTrigger(e.currentTarget as HTMLElement);
		if (e.detail === 0) {
			// The bubble's first row does not exist yet — it renders on the
			// state flush — so the focus move is a next-frame read. ONE frame,
			// not a stream, so this deliberately does NOT go through
			// `createRafCoalescer` (whose `pending` flag would make a second
			// keyboard open in the same frame a no-op). `raf-coalesce.ts`
			// enumerates its sites; this is the documented exception.
			//
			// Guarded: `requestAnimationFrame` is not universal in the older
			// webviews this module targets, and the fallback focuses nothing
			// rather than throwing out of a keydown handler.
			if (typeof requestAnimationFrame === 'function') {
				// `focusEdge`, the shared "focus the first rovable item" seam, and
				// not a bare `querySelector(BUBBLE_ROVE_SELECTOR)?.focus()`. That
				// line was the one focus path in the module landing on a bubble row
				// without consulting `rovingItems` — the filter that skips a row the
				// user cannot land on — and this bubble is `inert` until it has been
				// measured, so the two answers could disagree. `focusEdge` goes
				// through `roveFocus`, which is what the toolbar's Home/End uses and
				// what the sibling bubble does via `roveFocus` directly.
				requestAnimationFrame(() => focusEdge(bubbleEl, BUBBLE_ROVE_SELECTOR, 'first'));
			}
		}
		// The band stays visible under the open bubble. This was the one writer
		// with NO value compare, so it re-rendered the overlay for geometry that
		// had not moved — cheap here (a click, not a `pointermove`) but the same
		// discipline the other three keep. `openTableEl`, not `handlesTableEl`:
		// the bubble acts on the table captured at click time.
		const tableEl = openTableEl;
		setPreview(tableEl ? targetBandRect(handle, tableEl, tableEl.getBoundingClientRect()) : null);
	}

	async function act(id: string) {
		const handle = openHandle;
		const ed = activeEditor();
		const tableEl = openTableEl ?? (ed ? caretCellInfo(ed)?.tableEl : undefined);
		// Band-aware command dispatch: insert/delete/header-toggles target the
		// handle's row or column, not wherever the caret happens to sit.
		//
		// DERIVED from `TABLE_BAND` rather than a second record naming the same
		// nine ids. It was a `BAND_COMMANDS` map whose keys had to be kept in step
		// with `ROW_BAND_IDS` / `COLUMN_BAND_IDS` / `menus.table.edit` by hand —
		// four lists, and a new band action meant adding it to all four or
		// silently losing band-awareness for it (it would dispatch through the
		// shared registry instead, against whatever the caret happened to be in).
		// `deleteTable` is band-aware too (it focuses the handle's table first so
		// a multi-table page deletes the right one), which is why it carries a
		// command here while carrying no band.
		//
		// An id `TABLE_BAND` does not name falls through to the shared registry
		// below, so a host-registered action still dispatches.
		const bandCommand = (TABLE_BAND as Record<string, { command?: BAND_COMMAND } | undefined>)[id]
			?.command;
		if (ed && tableEl && bandCommand) {
			if (bandCommand(ed, handle?.index, tableEl) === false) return;
		} else {
			let result: void | boolean | Promise<boolean>;
			try {
				result = runAction(id);
			} catch (error) {
				// The SYNCHRONOUS throw, which cannot reach the ladder below: the
				// action never returned, so there is no result to settle. Logged
				// with the same shared string the other two dispatch surfaces use
				// for their own sync arm, so a fault reads identically whichever
				// surface dispatched it — and named, because the old bare `catch {
				// return; }` here had no cause at all and swallowed the one case
				// (a host action throwing) that is never benign.
				console.error(contextActionFailedMessage(id), error);
				return;
			}
			// `settleActionResult`, and the reason it is worth a seam is the arm
			// it replaces. That one caught a rejection with a bare `catch` and
			// `return`ed, so a rejecting host-registered async action skipped
			// `closeBubble()`, `clearHandles()` and `focusDocument()` below —
			// stranding a mounted handle bar with focus on `<body>` and no
			// breadcrumb. The shared ladder logs the rejection and folds it to
			// `false`, so this `if` is a decline and the teardown still runs.
			const ok = await settleActionResult(id, result);
			if (!ok) return;
		}
		closeBubble();
		clearHandles();
		// Focus returns to the document: the bubble unmounts on act and focus
		// must not be dropped on body. `closeBubble` queues the DEFERRED reclaim
		// only when the BUBBLE held focus; this action is dispatched from a
		// handle button, so `bubbleFocused` is false and this synchronous call is
		// the only reclaim. Both now go through `focusEditor`, so there is one
		// policy and the deferred one is a no-op safety net rather than a second
		// differently-behaving implementation.
		focusDocument();
	}

	// Header toggles are band-scoped (not caret-scoped): pressed state comes
	// from the band's DOM (all-TH row / column), not editor.isActive, which
	// probes the caret. Falls back to undefined (no aria-pressed) when the
	// table is gone.
	/**
	 * `aria-pressed` for the two header-toggle actions, computed ONCE per
	 * open/handle change. `headerPressed(a.id)` used to re-walk the table DOM
	 * (a `[...tableEl.rows]` copy plus `cellAtLogicalColumn` per row) for every
	 * action on every render of the bubble. `undefined` means "don't render the
	 * attribute" — the table went away, or this handle side has no such action.
	 *
	 * The walk itself lives in `table-handles.ts#headerPressedState`, shared
	 * with the selection bubble's keyboard table section; this scopes it to
	 * the BAND handle's side, so a row handle never reports column state.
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

	function headerPressedFor(id: string): boolean | undefined {
		if (id === 'toggleHeaderRow') return headerPressed.row;
		if (id === 'toggleHeaderColumn') return headerPressed.column;
		return undefined;
	}

	function bubbleKeys(e: KeyboardEvent) {
		// Shared bubble contract (same as ContextBubble): Escape closes
		// + refocuses, Tab dismisses, both arrow axes rove, Home/End jump.
		// The container is the module-scope `bubbleEl` bound on the bubble div
		// below — the sole call site used to pass `e.currentTarget`, which is
		// that same element, as a redundant second argument.
		handleBubbleKeys(e, {
			container: bubbleEl,
			close: () => closeBubble(),
			focusDocument
		});
	}

	/**
	 * Return focus to the document after the bubble closes. Reads
	 * `activeEditor()` (the `editor` prop with `getEditor()` as fallback), like
	 * every other editor touchpoint in this file — a bare `getEditor()` here
	 * meant a host that passed only the `editor` prop, the shape
	 * `activeEditor` exists to serve, silently dropped focus to `<body>` after
	 * every bubble close and every Escape.
	 *
	 * The body is `focusEditor`'s, the shared reclaim seam, so the liveness
	 * check and the try/catch live there rather than here (this one had no
	 * try/catch at all, so a teardown racing the keydown threw out of the event
	 * handler) and the reclaim does not scroll the viewport.
	 */
	function focusDocument() {
		focusEditor(activeEditor());
	}

	function closeBubble() {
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
			deferDocumentRefocus({
				getEditor: activeEditor,
				// A re-open between here and the microtask (a click on another
				// handle) must keep its own focus — same guard the find bar and
				// the shared link form pass.
				getOpenMenu: () => (openHandle ? 'tbl' : null)
			});
		}
	}

	function onDocPointerDown(e: PointerEvent) {
		if (!openHandle) return;
		// Composed, not `e.target`: this is a document-level capture listener,
		// so for an editor inside a shadow root the target is retargeted to the
		// shadow HOST and `closest('.tbl-handle')` never matches — a press on a
		// handle always closed the bubble. Same seam as `onPointerMove` below.
		const t = composedElementFromEvent(e);
		if (t && (t.closest('.tbl-handle') || t.closest('.tbl-bubble'))) return;
		closeBubble();
	}

	// Measured flip correction: the constant assumes ~210px; custom menus
	// make the bubble taller and mis-flip near the viewport bottom. After
	// render, re-decide from the real height. Hidden until the measurement
	// settles so the first frame does not flash in the wrong place and jump.
	let bubbleEl: HTMLDivElement | null = $state(null);
	let measuredBelow: boolean | null = $state(null);
	$effect(() => {
		if (!openHandle || !openRect || !bubbleEl) {
			measuredBelow = null;
			return;
		}
		const rect = bubbleEl.getBoundingClientRect();
		bubbleWidth = rect.width;
		const h = rect.height;
		// Zero height (jsdom/no layout): settle on the constant flip so the
		// bubble still renders instead of staying hidden.
		measuredBelow = tableBubbleFlipsBelow(openRect, h > 0 ? h : undefined);
	});

	function onWindowScrollOrResize() {
		closeBubble();
		clearHandles();
	}

	// Only the SCROLL path is here. `onresize` and the `visualViewport` pair are
	// the shared watcher's, which this surface uses for the clamp — so a resize
	// arrives twice by design: once to close the stale bubble, once to update the
	// viewport the next bubble clamps against. That overlap was two hand-written
	// subscriptions each re-reading `getViewport()`; the handler no longer reads
	// it at all.
	//
	// A scroll is NOT the watcher's concern — the bubble closes rather than
	// re-anchoring — so it stays a `svelte:window` capture listener here.
	onDestroy(viewport.destroy);
</script>

<!-- One band-bubble button. The band loop and the delete-table button were the
     same six attributes written out twice (with the second also carrying a
     `Table2` icon fallback the first lacked); `pressed` is the only difference,
     and it is absent on delete.

     The chrome itself is `BubbleButton`, shared with `ContextBubble`'s bubble —
     it used to be a second hand-written copy of the same attributes, and the two
     HAD already drifted: this one shipped `aria-pressed` with no `class:is-on`
     while the twin had it, which is what `a11y.test.ts` now fences. What stays
     here is the part the two genuinely disagree on: this surface puts
     `data-tip` straight on the button and does NOT wrap in `TipWrap`, because it
     never renders a disabled action (see the `.ed-tbc` rule in
     `editor-chrome.css`). -->
{#snippet bubbleButton(
	action: ContextMenuAction,
	pressed: boolean | undefined,
	fallbackIcon?: Component
)}
	<BubbleButton
		{action}
		label={action.label}
		{pressed}
		{fallbackIcon}
		dataTip={action.label}
		onclick={() => act(action.id)}
	/>
{/snippet}

<!-- Declarative globals: capture-phase pointerdown (outside press closes the
     bubble) + scroll/resize (geometry goes stale → close). Svelte tears them
     down with the component; no manual add/remove pair to keep in sync. -->
<svelte:document onpointerdowncapture={onDocPointerDown} />
<!-- `onpointerdown` shares the hover path on purpose: a touch tap fires
     pointerdown → pointerup → click with NO pointermove in between, so without
     it the handles would never appear on a coarse pointer (there is no hover).
     The capture handler above runs first and may clear `openHandle`, so a
     press that closes a bubble pays one extra geometry walk — bounded, and the
     only way a tap can reach the handles. -->
<svelte:window
	onpointermove={onPointerMove}
	onpointerdown={onPointerMove}
	onscrollcapture={onWindowScrollOrResize}
	onresize={onWindowScrollOrResize}
/>
{#if handles.length > 0}
	{#each handles as handle (handle.side + '-' + handle.index)}
		<!-- One name, used for BOTH the accessible name and the tip, because
		     they were the same string written twice: renaming one left the other
		     describing a control that no longer existed. This is the pairing
		     `Toolbar`'s `SHORTCUTS` row and `MenuPanel`'s single `keys` field
		     exist to make inexpressible, applied here at its smallest scale. -->
		{@const handleName = `${handle.side === 'row' ? 'Row' : 'Column'} ${handle.index} actions`}
		<button
			type="button"
			class="tbl-handle"
			class:tbl-handle--row={handle.side === 'row'}
			class:tbl-handle--col={handle.side === 'column'}
			class:is-open={openHandle?.side === handle.side}
			style="left: {handle.x}px; top: {handle.y}px;"
			aria-label={handleName}
			aria-expanded={openHandle?.side === handle.side}
			data-tip={handleName}
			onclick={(e) => onHandleClick(e, handle)}
			onmouseenter={() => previewHandleBand(handle)}
			onmouseleave={resetHandlePreview}
			onfocus={() => onHandleFocus(handle)}
			onblur={onHandleBlur}
		>
			<span class="tbl-handle-dots" aria-hidden="true">⋮⋮</span>
		</button>
	{/each}
	{#if preview}
		<div
			class="tbl-preview"
			style="left: {preview.x}px; top: {preview.y}px; width: {preview.w}px; height: {preview.h}px;"
			aria-hidden="true"
		></div>
	{/if}
	{#if openHandle && openRect && bubbleButtons}
		{@const below = tableBubbleFlipsBelow(openRect)}
		{@const unmeasured = measuredBelow === null}
		{@const placedBelow = measuredBelow ?? below}
		<div
			bind:this={bubbleEl}
			class="ed-bubble tbl-bubble"
			class:is-below={placedBelow}
			id={ids.uid ?? undefined}
			style="left: {bubbleLeft}px; top: {placedBelow
				? openRect.top - TABLE_BUBBLE_OFFSET_PX
				: openRect.bottom + TABLE_BUBBLE_OFFSET_PX}px;{unmeasured
				? ' visibility: hidden; pointer-events: none;'
				: ''}"
			role="toolbar"
			aria-label="Table actions"
			aria-hidden={unmeasured ? true : undefined}
			inert={unmeasured ? true : undefined}
			aria-orientation="horizontal"
			tabindex="-1"
			onpointerdown={(e) => e.stopPropagation()}
			onkeydown={bubbleKeys}
			onfocusin={() => (bubbleFocused = true)}
			onfocusout={onBubbleFocusOut}
		>
			{#each bubbleButtons.band as a (a.id)}
				{@render bubbleButton(a, headerPressedFor(a.id))}
			{/each}
			{#if bubbleButtons.deleteTable}
				{@const del = bubbleButtons.deleteTable}
				<span class="ed-sep" aria-hidden="true"></span>
				{@render bubbleButton(del, undefined, Table2)}
			{/if}
		</div>
	{/if}
{/if}
