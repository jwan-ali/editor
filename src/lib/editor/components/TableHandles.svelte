<script lang="ts">
	import { onDestroy } from 'svelte';
	import { TABLE_BAND_KEYSHORTCUTS } from '../constants';
	import { useLabels } from '../labels-context';
	import { createTableBand, handleKey } from '../state/table-band.svelte';
	import type { TableBubbleRow, TableSurfaceProps } from '../state/table-surface.svelte';
	import TableBubble from './TableBubble.svelte';

	const { names, messages, actionName } = useLabels();
	const props: TableSurfaceProps = $props();
	const uid = $props.id();
	const band = createTableBand({ getProps: () => props, messages, bubbleId: `ed-tblbubble-${uid}` });
	onDestroy(band.destroy);

	const rows = $derived.by((): TableBubbleRow[] => {
		if (!band.bubbleButtons) return [];
		const { band: actions, deleteTable } = band.bubbleButtons;
		const buttons: TableBubbleRow[] = actions.map((action) => ({
			action,
			label: actionName(action),
			pressed: band.headerPressedFor(action.id)
		}));
		// A host's `table.edit` can name only the delete, and a divider needs a band to divide.
		if (deleteTable)
			buttons.push({
				action: deleteTable,
				label: actionName(deleteTable),
				divided: actions.length > 0
			});
		return buttons;
	});

	/** Focus the row handle of the caret's table cell; `false` when there is none. */
	export function focusCaretHandle(): boolean {
		return band.focusCaretHandle();
	}
</script>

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
		aria-label={names.tableControls}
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
			{const handleLabel = $derived(names[`${handle.side}Handle`](handle.index))}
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
					? names.rowHandleRole
					: names.columnHandleRole}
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
	{#if band.openHandle && rows.length > 0}
		<TableBubble
			bubble={band.bubble}
			label={names.tableActions}
			{rows}
			act={band.act}
			onclose={band.closeBubble}
			focusDocument={band.focusDocument}
		/>
	{/if}
{/if}
