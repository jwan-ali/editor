<script lang="ts">
	import { CircleAlert, CircleCheck, Info } from '@lucide/svelte';
	import { asNode, isContainingShadowHost } from '../menu-dom';
	import { createFormIds } from '../state/form-ids.svelte';
	import type { UploadState } from '../state/upload.svelte';
	import {
		BUTTON_CLASS,
		hostLabel,
		imageBatchProgressLabel,
		IMAGE_PROGRESS_INDETERMINATE_LABEL,
		IMAGE_PROGRESS_LABEL,
		IMAGE_STATUS_LABELS,
		IMAGE_STATUS_ROW_CLASS
	} from '../constants';
	import type { EditorLabels, ImageStatusLabelId } from '../types';

	/**
	 * The image-upload STATUS ROW: the only upload UI in the module, and a VIEW
	 * only — every decision (message, kind, leases, progress, which buttons are
	 * offered) comes from `createUploadState`.
	 *
	 * Two announcer regions are mounted OUTSIDE the `{#if upload.imageStatus}`,
	 * because a region that enters the tree with its text is announced
	 * unreliably — the success arm was the one silently lost. The split is by
	 * urgency, and the urgency is the store's THREE-way kind: only `error`
	 * reaches `role="alert"`; `success` and `notice` (a cancel) speak politely.
	 * The role sits on the message span, so the buttons stay outside the
	 * `aria-atomic` region; Cancel and Retry are described by the message, while
	 * Dismiss's tip owns its context. See
	 * `docs/details/editor-accessibility.md` §"The always-mounted live region".
	 */
	let {
		upload,
		onRetry,
		onCancel,
		onDismiss,
		labels
	}: {
		upload: UploadState;
		onRetry: () => void;
		onCancel: () => void;
		onDismiss: () => void;
		/** The row's CONTROL names (`HostProps.labels.imageStatusActions`). */
		labels?: EditorLabels;
	} = $props();

	const kind = $derived(upload.imageStatusKind);
	const isError = $derived(kind === 'error');
	const isSuccess = $derived(kind === 'success');

	/** The determinate bar's `aria-valuetext`: the batch's FILE counts, or
	 * `undefined` outside a batch, where the percentage IS the whole story. */
	const batchValueText = $derived(
		upload.uploadBatch
			? imageBatchProgressLabel(upload.uploadBatch.done, upload.uploadBatch.total)
			: undefined
	);

	/** One control's name, or its module default — the keyed override every other
	 * surface in the module offers, through the shared `hostLabel` lookup. */
	const statusName = (id: ImageStatusLabelId): string =>
		hostLabel(labels?.imageStatusActions, IMAGE_STATUS_LABELS, id);

	// Per-instance ids: two editors can each mount a status row, so the message
	// id cannot be a literal — and the buttons here reference it by IDREF.
	const rowIds = createFormIds('ed-imgstatus');
	const messageId = $derived(rowIds.id('msg'));
	// Dismiss's explanation, exposed as a DESCRIPTION rather than living in
	// `data-tip` alone: the "why" a row can vanish is not sighted-only.
	const dismissTipId = $derived(rowIds.id('dismiss-tip'));
	const dismissTip = $derived(
		statusName(isSuccess ? 'dismissSuccessTip' : isError ? 'dismissErrorTip' : 'dismissNoticeTip')
	);

	// The row itself, for the containment test in `onStatusFocusOut`.
	let rowEl: HTMLDivElement | null = $state(null);

	// A removed row fires no `pointerleave`/`focusout`, so its holds would outlive it
	// and the NEXT row would never fade. Keyed on the row's PRESENCE, not on
	// `onDestroy` (`Editor.svelte` mounts this component for the editor's whole life),
	// and on presence rather than the message so a REPLACED message keeps them.
	// See docs/details/editor-upload.md §Status holds.
	const rowShown = $derived(Boolean(upload.imageStatus));
	$effect(() => {
		if (!rowShown) return;
		return () => upload.releaseStatusPauses();
	});

	/** Focus moving BETWEEN the row's own buttons is not the row losing focus.
	 *
	 * `focusout` fires on the button being LEFT, so resuming on every one of
	 * them re-armed the expiry timer between each pair of tabs and could let the
	 * row fade while a keyboard user was still tabbing through its controls.
	 * `relatedTarget` is where
	 * focus moved TO — the one thing that tells the two apart, and the same
	 * read `bubbleFocusLatch` makes. `asNode`, not `instanceof Node`: a
	 * `relatedTarget` from another document fails the instanceof test and would
	 * resume for a focus move that stayed inside the row.
	 */
	function onStatusFocusOut(e: FocusEvent) {
		const next = asNode(e.relatedTarget);
		if (next && (rowEl?.contains(next) || isContainingShadowHost(next, rowEl))) return;
		upload.resumeStatusExpiry('focus');
	}

	/**
	 * A pointer parked on the row holds it too (the expiry is a READING timer, and a
	 * mouse user studying a failure had it vanish at `IMAGE_STATUS_MS`, WCAG 2.2.1).
	 * Released UNCONDITIONALLY: the reason set is the containment test, so the
	 * `'focus'` reason still holds it — an early return here orphaned `'pointer'`.
	 */
	function onStatusPointerLeave() {
		upload.resumeStatusExpiry('pointer');
	}
</script>

{#snippet statusButton({
	label,
	onclick,
	tip,
	describedBy
}: {
	label: string;
	onclick: () => void;
	tip?: string;
	/** The message this verb acts on, for the two buttons whose name cannot
	 * carry it (see the docstring). `undefined` for Dismiss — its tip owns
	 * `aria-describedby`. */
	describedBy?: string;
})}
	<!-- `tip` is ABSENT for the two labels that need no explanation: a tip that
	     restates the accessible name is not a description. Dismiss is the one
	     button with something to add, and it adds it here rather than in the
	     NAME — WCAG 2.5.3 keeps the name the visible word, so voice control's
	     "click Dismiss" matches in both states. -->
	<button
		type="button"
		class={BUTTON_CLASS.outlineXs}
		data-tip={tip}
		aria-describedby={describedBy}
		{onclick}
	>
		{label}
	</button>
{/snippet}

<!-- The announcers: `aria-atomic`, and the content is only the message. The
     alert arm is `error` only — a notice is polite, not an interruption. -->
<span class="ed-sr-only" role="status" aria-atomic="true"
	>{isError ? '' : (upload.imageStatus ?? '')}</span
>
<span class="ed-sr-only" role="alert" aria-atomic="true"
	>{isError ? (upload.imageStatus ?? '') : ''}</span
>

{#if upload.imageStatus}
	<!-- svelte-ignore a11y_no_static_element_interactions -->
	<div
		class={IMAGE_STATUS_ROW_CLASS}
		class:is-ok={!isError}
		bind:this={rowEl}
		onfocusin={() => upload.pauseStatusExpiry('focus')}
		onfocusout={onStatusFocusOut}
		onpointerenter={() => upload.pauseStatusExpiry('pointer')}
		onpointerleave={onStatusPointerLeave}
	>
		{#if isSuccess}
			<CircleCheck class="ed-ic-s" aria-hidden="true"></CircleCheck>
		{:else if isError}
			<CircleAlert class="ed-ic-s" aria-hidden="true"></CircleAlert>
		{:else}
			<Info class="ed-ic-s" aria-hidden="true"></Info>
		{/if}
		<!-- The visible message. NOT a live region: the announcement is made by
			     the always-mounted pair above, which is what lets a success be spoken
			     without re-mounting a region around it. Plain text here, so nothing
			     is announced twice. -->
		<span class="ed-grow" id={messageId}>{upload.imageStatus}</span>
		<!-- The progress bar, and the two ways it is INDETERMINATE.
			     `uploadProgressKnown` is false when the browser will not
			     report a total — which is what most engines do for a
			     `FormData` body, and is why the bar is a moving sheen rather
			     than a percentage there. Both forms are the same element
			     with a different class, so the announcement (below) and the
			     shape cannot disagree about which is showing.

			     `role="progressbar"` with the ARIA value attributes, because
			     a plain styled div is a rectangle to a screen reader. The
			     INDETERMINATE form deliberately omits `aria-valuenow`: a
			     progressbar with no value is "indeterminate" by definition,
			     and reporting 0% for an upload already under way would be a
			     lie in the one place the user cannot see the sheen.

			     TWO questions: `uploadProgressKnown` picks the FORM (determinate
			     vs indeterminate) — never `upload.uploadPercent !== null`, which
			     answers a computed question — and `upload.imageUploading` decides
			     whether a bar is drawn AT ALL. A finished or failed BATCH keeps its
			     counters (only `clearStaleStatus`/`cancelUpload` reset them), so
			     "knowable" alone left a determinate bar at 100% beside the final
			     sentence while a single upload showed none. -->
		{#if upload.imageUploading && upload.uploadProgressKnown}
			<span
				class="ed-imgbar"
				role="progressbar"
				aria-label={IMAGE_PROGRESS_LABEL}
				aria-valuemin="0"
				aria-valuemax="100"
				aria-valuenow={upload.uploadPercent}
				aria-valuetext={batchValueText}
			>
				<span class="ed-imgbar-fill" style:width="{upload.uploadPercent}%"></span>
			</span>
		{:else if upload.imageUploading}
			<span
				class="ed-imgbar ed-imgbar--indeterminate"
				role="progressbar"
				aria-label={IMAGE_PROGRESS_INDETERMINATE_LABEL}
			>
				<span class="ed-imgbar-fill"></span>
			</span>
		{/if}
		{#if upload.canCancelUpload}
			{@render statusButton({
				label: statusName('cancel'),
				onclick: onCancel,
				describedBy: messageId
			})}
		{/if}
		{#if upload.canRetryUpload}
			{@render statusButton({
				label: statusName('retry'),
				onclick: onRetry,
				describedBy: messageId
			})}
		{/if}
		{@render statusButton({
			label: statusName('dismiss'),
			onclick: onDismiss,
			tip: dismissTip,
			describedBy: dismissTipId
		})}
		<span class="ed-sr-only" id={dismissTipId}>{dismissTip}</span>
	</div>
{/if}
