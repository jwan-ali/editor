<script lang="ts">
	import { onDestroy } from 'svelte';
	import { Check } from '@lucide/svelte';
	import type { WithEditor } from '../actions';
	import type { PaletteId } from '../constants';
	import { useLabels } from '../labels-context';
	import { createBubbleView, type BubbleViewProps } from '../state/bubble-view.svelte';
	import type { PanelState } from '../state/panel.svelte';
	import type { PaletteConfig } from '../state/shell';
	import BubbleButton from './BubbleButton.svelte';
	import BubbleShell from './BubbleShell.svelte';
	import ImageForm from './ImageForm.svelte';
	import LinkForm from './LinkForm.svelte';
	import LinkPreviewCard from './LinkPreviewCard.svelte';
	import PanelTrigger from './PanelTrigger.svelte';
	import TipWrap from './TipWrap.svelte';

	// The selection/link/image bubble. Everything it decides is `state/bubble-view.svelte.ts`'s;
	// see docs/details/editor-bubbles.md §The bubble's view state.
	type Props = BubbleViewProps & {
		panel: PanelState;
		withEditor: WithEditor;
		/** The shell's palette table, the same one the toolbar's triggers open. */
		palettes: Record<PaletteId, PaletteConfig>;
	};
	const props: Props = $props();
	const { withEditor } = $derived(props);
	const bubble = $derived(props.bubble);

	const view = createBubbleView({ getProps: () => props, labels: useLabels() });
	onDestroy(view.destroy);
	const surface = $derived(view.surface);
</script>

{#snippet actionRow()}
	<!-- `role="none"` is load-bearing: `BubbleShell` is a `role="toolbar"`, and a `generic` box
	     between it and its buttons stops them being enumerated as toolbar members. -->
	<div class="ed-row" role="none">
		{#each view.rows as row, i (row.action.id)}
			{const palette = $derived(row.action.palette && props.palettes[row.action.palette])}
			{#if row.action.danger && i > 0}
				<span aria-hidden="true" class="ed-sep ed-sep--tight"></span>
			{/if}
			<!-- ONE wrapper for both kinds of row and both states, so flipping `disabled` never
			     unmounts the control that holds focus. It owns the tip, which is why neither
			     control below sets one: the nearest `data-tip` to the pointer wins. -->
			<TipWrap
				tip={row.reason ?? row.label}
				label={row.label}
				description={row.reason ?? undefined}
				disabled={row.disabled}
				pressed={row.pressed}
			>
				{#if palette}
					<!-- `ed-cmb` is a FUNCTIONAL class: `BUBBLE_ROVE_SELECTOR` keys the arrow keys on it. -->
					<PanelTrigger
						panel={props.panel}
						menuId={palette.ctxId}
						label={row.label}
						class="ed-cmb"
						disabled={row.disabled}
						dataTip={null}
					>
						<palette.icon class="ed-ic" aria-hidden="true" />
					</PanelTrigger>
				{:else}
					<BubbleButton
						action={row.action}
						label={row.label}
						pressed={row.pressed}
						disabled={row.disabled}
						icon={row.copied ? Check : undefined}
						iconClass={row.copied ? 'ed-copy-check' : ''}
						onclick={() => view.run(row.action)}
					/>
				{/if}
			</TipWrap>
		{/each}
	</div>
{/snippet}

{#if view.visible}
	<!-- Keyed, so that the shell is re-created when its ROLE changes: browsers may ignore a `role`
	     swapped in place, and the orientation and arrow axis move with it. -->
	{#key view.isDialog}
		<BubbleShell
			bind:element={bubble.contextMenuEl}
			extraClass={surface.kind === 'card' ? 'ed-bubble--card' : ''}
			label={surface.label}
			role={view.isDialog ? 'dialog' : 'toolbar'}
			tabindex={view.isDialog ? -1 : undefined}
			below={view.below}
			left={view.left}
			top={view.top}
			onfocus={view.onFocusIn}
			onfocusout={view.onFocusOut}
			keys={view.keys}
		>
			{#if surface.groupLabel}
				<!-- No pointer handler: an `onpointerdown` here would halt native propagation and hide
				     the press from `doc-listeners.ts`. -->
				<div class="ed-bubble-form" role="group" aria-label={surface.groupLabel}>
					{#if surface.kind === 'image'}
						<ImageForm
							bind:alt={bubble.imageAlt.alt}
							bind:input={bubble.imageAlt.input}
							{withEditor}
							onclose={view.closeImageForm}
						/>
					{:else if surface.kind === 'link'}
						<LinkForm
							link={bubble.link}
							{withEditor}
							href={view.href}
							variant="bubble"
							onclose={view.closeLinkForm}
						/>
					{/if}
				</div>
			{:else if surface.kind === 'card'}
				<LinkPreviewCard href={view.href} rows={view.rows} onaction={view.run} />
			{:else}
				{@render actionRow()}
			{/if}
		</BubbleShell>
	{/key}
{/if}
