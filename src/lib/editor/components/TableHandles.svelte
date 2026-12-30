<script lang="ts">
	import { Table2 } from '@lucide/svelte';
	import type { Editor } from '@tiptap/core';
	import { onDestroy, type Component } from 'svelte';
	import { editorMenus, type MenuAction, type EditorMenusConfig } from '../editor-menus';
	import {
		COLUMN_HANDLE_ROLE,
		columnHandleLabel,
		ROW_HANDLE_ROLE,
		rowHandleLabel,
		TABLE_ACTIONS_LABEL,
		TABLE_BAND_KEYSHORTCUTS,
		TABLE_CONTROLS_LABEL
	} from '../constants';
	import { createTableBand, handleKey } from '../state/table-band.svelte';
	import { makeEditorSeam } from '../panel-focus';
	import { callHostValue, fireAndForget } from '../state/defer';
	import type { HandleSide } from '../table-handles';
	import BubbleButton from './BubbleButton.svelte';
	import TableBubble from './TableBubble.svelte';
	import { menuActionLabel, useLabels } from '../labels-context';
	const { labels: hostLabels, messages } = useLabels();
	const nameOf = (action: MenuAction) => menuActionLabel(action, hostLabels());

	let {
		editor = null,
		runAction,
		menus = editorMenus,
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

	const uid = $props.id();
	const band = createTableBand({
		bubbleId: `ed-tblbubble-${uid}`,
		getMenus: () => menus,
		messages,
		activeEditor,
		focusDocument,
		runAction: (id) => runAction(id),
		getContainerEl: () => getContainerEl?.(),
		announce: (message) => announce(message)
	});
	onDestroy(band.destroy);

	/** Focus the row handle of the caret's table cell; `false` when there is none. */
	export function focusCaretHandle(): boolean {
		return band.focusCaretHandle();
	}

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
		const label = kind === 'row' ? hostLabels()?.rowHandle : hostLabels()?.columnHandle;
		// The host callback is the latch's ANCHOR, so this surface's broken label
		// cannot silence a second editor's report of the same label (see
		// `callHostValue`).
		return callHostValue(`labels.${kind}Handle`, () => label?.(index) ?? fallback, fallback, label);
	}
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
	action: MenuAction;
	pressed?: boolean;
	fallbackIcon?: Component;
})}
	{const name = $derived(nameOf(action))}
	<BubbleButton
		{action}
		label={name}
		{pressed}
		{fallbackIcon}
		dataTip={name}
		onclick={() => fireAndForget(band.act(action.id))}
	/>
{/snippet}

<!-- Capture-phase pointerdown (outside press closes the bubble) + scroll/resize
     (stale geometry → close; a scroll only counts when it moved the table —
     `scrollMovesContainer`). Svelte tears them down with the component, so there
     is no manual add/remove pair to keep in sync. -->
<svelte:document
	onpointerdowncapture={band.onDocPointerDown}
	onkeydowncapture={band.onDocKeyDown}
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
	onpointermove={band.onPointerMove}
	onpointerup={band.bandDrag.release}
	onpointercancel={band.onPointerCancel}
	onscrollcapture={band.onWindowScrollOrResize}
	onresize={band.onWindowScrollOrResize}
	onblur={band.onWindowBlur}
/>
{#if band.handles.length > 0}
	<!-- `role="group"`, and it is not decoration: `Editor.svelte` renders this
	     overlay AFTER the document host, so in reading order the handles follow
	     the article — but "Row 2 actions" on its own still says nothing about
	     what it acts on. A group with a name is the cheapest answer that does not
	     change the roving contract (`role="none"` would DELETE the context this
	     exists to add). The bubble stays OUTSIDE the group: it is its own named
	     surface with its own keyboard contract. -->
	<div
		bind:this={band.overlayEl}
		role="group"
		aria-label={hostLabels()?.tableControls ?? TABLE_CONTROLS_LABEL}
		aria-describedby={band.bandHintId}
	>
		<!-- The reorder shortcut is announced here, once: it is the only way to
		     move a band without a pointer, and the handles' own names stay
		     `Row N actions` / `Column N actions` (a name is not an instruction). -->
		<span id={band.bandHintId} class="ed-sr-only">{messages.tableBandInstruction}</span>
		{#each band.handles as handle (handleKey(handle))}
			<!-- **No `data-tip` here, deliberately.** The handle is a positional
			     affordance sitting under the pointer at the band's own edge, and its
			     tip would paint over the band preview the hover just started — a
			     label covering the thing it labels. What the control IS is carried by
			     the preview and by the bubble it opens (whose own buttons are
			     labelled); the name below exists for assistive tech. See
			     docs/details/editor-accessibility.md §`TipWrap`'s proxy contract. -->
			{const handleLabel = $derived(handleName(handle.side, handle.index))}
			<!-- ONE answer for two attributes: `is-open` and `aria-expanded`
			     are the same question, and spelling the comparison twice built four
			     key strings per handle per render on a `pointermove`-driven surface. -->
			{const isOpen = $derived(band.openHandle !== null && handleKey(band.openHandle) === handleKey(handle))}
			<!-- Deliberately NO `aria-haspopup`: the bubble is a `role="toolbar"`, and
			     `aria-haspopup` has no `toolbar` value — `dialog` would promise a role
			     the surface does not render, which is the rule `PanelTrigger` exists to
			     keep for the panels. `aria-expanded` + `aria-controls` is the pair a
			     toolbar popup can honestly announce. -->
			<button
				type="button"
				class={[
					'tbl-handle',
					handle.side === 'row' && 'tbl-handle--row',
					handle.side === 'column' && 'tbl-handle--col',
					isOpen && 'is-open',
					band.bandDrag.isCarried(handle) && 'is-dragging'
				]}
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
					? (hostLabels()?.rowHandleRole ?? ROW_HANDLE_ROLE)
					: (hostLabels()?.columnHandleRole ?? COLUMN_HANDLE_ROLE)}
				aria-expanded={isOpen}
				aria-keyshortcuts={handle.side === 'row'
					? TABLE_BAND_KEYSHORTCUTS.row
					: TABLE_BAND_KEYSHORTCUTS.column}
				onkeydown={(e) => band.onHandleKeyDown(e, handle)}
				onclick={(e) => band.onHandleClick(e, handle)}
				onpointerdown={(e) => band.bandDrag.arm(e, handle)}
				onmouseenter={() => band.previewHandleBand(handle)}
				onmouseleave={band.resetHandlePreview}
				onfocus={() => band.onHandleFocus(handle)}
				onfocusout={band.onHandleFocusOut}
			></button>
		{/each}
		{#if band.preview}
			<div
				class={['tbl-preview', band.bandDrag.dragging && 'is-drop']}
				style:left={`${band.preview.x}px`}
				style:top={`${band.preview.y}px`}
				style:width={`${band.preview.w}px`}
				style:height={`${band.preview.h}px`}
				aria-hidden="true"
			></div>
		{/if}
	</div>
	{#if band.openHandle && band.bubbleButtons}
		<TableBubble
			bubble={band.bubble}
			label={hostLabels()?.tableActions ?? TABLE_ACTIONS_LABEL}
			onclose={band.closeBubble}
			{focusDocument}
		>
			{#each band.bubbleButtons.band as a (a.id)}
				{@render bubbleButton({ action: a, pressed: band.headerPressedFor(a.id) })}
			{/each}
			{#if band.bubbleButtons.deleteTable}
				{const del = $derived(band.bubbleButtons.deleteTable)}
				<!-- The separator needs a band to separate. `resolveBubbleButtons`
				     answers `{ band: [], deleteTable }` for a host whose `table.edit`
				     names only the band-LESS delete (and for a handle-less resolve), so
				     an unconditional span becomes the bubble's FIRST child — a leading
				     divider, which reads as a rendering fault. `ContextBubble` states the
				     same rule as `groupSeparatorAt`; this is its sibling. -->
				{#if band.bubbleButtons.band.length > 0}
					<span class="ed-sep" aria-hidden="true"></span>
				{/if}
				{@render bubbleButton({ action: del, fallbackIcon: Table2 })}
			{/if}
		</TableBubble>
	{/if}
{/if}
