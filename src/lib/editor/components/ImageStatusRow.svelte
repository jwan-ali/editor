<script lang="ts">
	import { tick } from 'svelte';
	import { Button, Progress } from '@ja/ui';
	import { CircleAlert, CircleCheck, Info } from '@lucide/svelte';
	import { asNode, composedActiveElement, isContainingShadowHost } from '../menu-dom';
	import { fireAndForget } from '../state/defer';
	import type { UploadState } from '../state/upload.svelte';
	import StatusAnnouncer from './StatusAnnouncer.svelte';
	import { BUTTON_PROPS, IMAGE_STATUS_ROW_CLASS } from '../constants';
	import { useLabels } from '../labels-context';
	const { names, messages } = useLabels();
	const controls = names.imageStatusActions;

	/**
	 * The upload's status row: its message, its progress and its buttons. The store decides all of it.
	 * Only an error interrupts a screen reader; a success and a cancel wait their turn.
	 */
	let {
		upload,
		onaction
	}: {
		upload: UploadState;
		/** After a button has run: these sit under the toolbar, so the caret goes back. */
		onaction: () => void;
	} = $props();

	function act(verb: () => void) {
		verb();
		onaction();
	}

	const kind = $derived(upload.imageStatusKind);
	const isError = $derived(kind === 'error');
	const isSuccess = $derived(kind === 'success');

	/** The determinate bar's `aria-valuetext`: the batch's FILE counts, or
	 * `undefined` outside a batch, where the percentage IS the whole story. */
	const batchValueText = $derived(
		upload.uploadBatch
			? messages.uploadBatchProgress(upload.uploadBatch.done, upload.uploadBatch.total)
			: undefined
	);


	const uid = $props.id();
	const messageId = `ed-imgstatus-${uid}-msg`;
	// Dismiss's explanation, exposed as a DESCRIPTION rather than living in
	// `data-tip` alone: the "why" a row can vanish is not sighted-only.
	const dismissTipId = `ed-imgstatus-${uid}-dismiss-tip`;
	const dismissTip = $derived(
		controls[isSuccess ? 'dismissSuccessTip' : isError ? 'dismissErrorTip' : 'dismissNoticeTip']
	);

	// The row itself, for the containment test in `onStatusFocusOut`.
	let rowEl: HTMLDivElement | null = $state(null);

	// A row that goes fires no `pointerleave`, so its holds are released here, or the NEXT row
	// would never fade. By its presence, so that a changed message keeps them. See
	// docs/details/editor-upload.md §Status holds. An upload without a message shows the row too,
	// for its bar and Cancel.
	const message = $derived(
		upload.imageStatus ?? (upload.imageUploading ? messages.uploadingImage : null)
	);
	const rowShown = $derived(message !== null);
	$effect(() => {
		if (!rowShown) return;
		return () => upload.releaseStatusPauses();
	});

	// Cancel goes when the upload ends; if focus went down with it, hand it to the next button.
	$effect.pre(() => {
		if (upload.imageUploading) return;
		const cancel = rowEl?.querySelector('[data-ed-cancel]');
		if (!cancel || composedActiveElement() !== cancel) return;
		fireAndForget(tick().then(() => {
			// A status verb that already reclaimed the caret keeps it.
			const active = composedActiveElement();
			if (!active || active === document.body) rowEl?.querySelector('button')?.focus();
		}));
	});

	/**
	 * Moving between the row's buttons is not leaving it. `asNode` also accepts a node of another
	 * document.
	 */
	function onStatusFocusOut(e: FocusEvent) {
		const next = asNode(e.relatedTarget);
		if (next && (rowEl?.contains(next) || isContainingShadowHost(next, rowEl))) return;
		upload.resumeStatusExpiry('focus');
	}

	/**
	 * A pointer on the row keeps it from fading while it is read. Always released: the focus has a
	 * hold of its own.
	 */
	function onStatusPointerLeave() {
		upload.resumeStatusExpiry('pointer');
	}
</script>

{#snippet statusButton({
	label,
	onclick,
	tip,
	describedBy,
	cancel
}: {
	label: string;
	onclick: () => void;
	tip?: string;
	/** The message this verb acts on, for the two buttons whose name cannot
	 * carry it (see the docstring). `undefined` for Dismiss — its tip owns
	 * `aria-describedby`. */
	describedBy?: string;
	cancel?: boolean;
})}
	<!-- Only Dismiss has more to say than its name, and says it in the tip, because voice control
	     matches the name. -->
	<Button
		{...BUTTON_PROPS.compact}
		type="button"
		data-tip={tip}
		data-ed-cancel={cancel || undefined}
		aria-describedby={describedBy}
		{onclick}
	>
		{label}
	</Button>
{/snippet}

<StatusAnnouncer message={message ?? ''} urgent={isError} />

{#if message}
	<!-- svelte-ignore a11y_no_static_element_interactions -->
	<div
		class={[IMAGE_STATUS_ROW_CLASS, !isError && 'is-ok']}
		bind:this={rowEl}
		onfocusin={() => upload.pauseStatusExpiry('focus')}
		onfocusout={onStatusFocusOut}
		onpointerenter={() => upload.pauseStatusExpiry('pointer')}
		onpointerleave={onStatusPointerLeave}
	>
		{#if isSuccess}
			<CircleCheck class="ed-ic ed-ic--sm" aria-hidden="true"></CircleCheck>
		{:else if isError}
			<CircleAlert class="ed-ic ed-ic--sm" aria-hidden="true"></CircleAlert>
		{:else}
			<Info class="ed-ic ed-ic--sm" aria-hidden="true"></Info>
		{/if}
		<span class="ed-grow" id={messageId}>{message}</span>
		<!-- INDETERMINATE when `uploadProgressKnown` is false: most engines report no
			     total for a `FormData` body. Never test `uploadPercent !== null` for that.
			     `imageUploading` decides whether a bar is drawn at all: a finished batch
			     keeps its counters and would leave a bar at 100%. -->
		{#if upload.imageUploading}
			<Progress
				class="ed-imgbar"
				indeterminate={!upload.uploadProgressKnown}
				value={upload.uploadPercent ?? 0}
				aria-label={upload.uploadProgressKnown
					? messages.uploadProgress
					: messages.uploadProgressUnknown}
				formatValue={batchValueText ? () => batchValueText : undefined}
			/>
			{@render statusButton({
				label: controls.cancel,
				onclick: () => act(upload.cancelUpload),
				describedBy: messageId,
				cancel: true
			})}
		{/if}
		{#if upload.canRetryUpload}
			{@render statusButton({
				label: controls.retry,
				onclick: () => act(upload.retryUpload),
				describedBy: messageId
			})}
		{/if}
		{#if upload.imageStatus}
			{@render statusButton({
				label: controls.dismiss,
				onclick: () => act(upload.dismissImageStatus),
				tip: dismissTip,
				describedBy: dismissTipId
			})}
			<span class="ed-sr-only" id={dismissTipId}>{dismissTip}</span>
		{/if}
	</div>
{/if}
