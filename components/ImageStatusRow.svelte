<script lang="ts">
	import { CircleAlert, CircleCheck } from '@lucide/svelte';
	import { asNode, composedActiveElement } from '../menu-dom';
	import { createFormIds } from '../state/form-ids.svelte';
	import type { UploadState } from '../state/upload.svelte';
	import {
		BUTTON_CLASS,
		IMAGE_PROGRESS_INDETERMINATE_LABEL,
		IMAGE_PROGRESS_LABEL
	} from '../constants';

	/**
	 * The image-upload STATUS ROW: the only upload UI in the module.
	 *
	 * It is a VIEW and nothing else. Every decision — the message, its kind, whether
	 * a lease is held, whether the progress is knowable, whether Retry and Cancel
	 * are offered — is already answered by `createUploadState`, and the three
	 * callbacks are the shell's because they each end in the shell's own focus
	 * reclaim. Nothing here reads the editor, and nothing here schedules anything;
	 * that is the layering rule this module states for `components/*.svelte`, and
	 * keeping it is why the extraction is safe.
	 *
	 * ## The announcement regions are always mounted
	 *
	 * They live OUTSIDE the `{#if upload.imageStatus}`, one per urgency, and the
	 * message arrives as text in a region that already exists. That is the rule
	 * the rest of the module states for `LiveRegion.svelte` ("a region and its
	 * text never enter the a11y tree in the same frame") and the one this file
	 * used to break in the shape it is easiest to miss: `role="alert"` insertion
	 * is generally still announced, so failures survived, while the SUCCESS arm's
	 * `role="status"` commonly was not — the messages most likely never spoken
	 * being "Image inserted." and the batch summaries.
	 *
	 * Two regions rather than one keyed on the kind, because a keyed region
	 * re-mounts WITH its message when the kind flips, which is the hazard again
	 * for exactly the arm that needed the fix. Two always-mounted regions mean
	 * `role` never mutates in place and never has to: the wrong-urgency one is
	 * simply empty. The visible row below is not a live region and carries no
	 * role, so nothing is announced twice.
	 *
	 * ## The live region is the MESSAGE, not the row
	 *
	 * The role sits on the message span and NOT on the row, so the Retry /
	 * Cancel / Dismiss controls are outside it. That is the module's own rule —
	 * `MenuPanel.svelte` states it for the popup ("the live region is a SIBLING
	 * of the panel, not a child of it") and `editor-accessibility.md` states it
	 * as "every dispatch surface that can decline says so or says nothing at
	 * all" — and it matters for what is ANNOUNCED: an `aria-atomic="true"`
	 * region reads out its whole content, so a row whose region held the
	 * buttons announced "Image upload failed. Cancel Retry Dismiss" and the
	 * user could not tell which words were the message and which were
	 * actionable.
	 *
	 * ## Cancel and Retry are DESCRIBED by the message
	 *
	 * They are the two controls whose name says nothing about what they act on:
	 * a reader who tabs into the row after the alert has passed got "Retry,
	 * button" with no statement of what failed. `aria-describedby` points them at
	 * the message span, which is already on screen and already reached by the
	 * region. Dismiss does NOT get it, and the reason is mechanical rather than a
	 * judgement: it is the one button with a `data-tip`, and the tooltip
	 * mechanism owns `aria-describedby` on a tip target (it writes and clears the
	 * attribute as the pill shows and hides) — a static value there would be
	 * overwritten on the first hover and then removed. Its tip carries the
	 * context instead.
	 */
	let {
		upload,
		onRetry,
		onCancel,
		onDismiss
	}: {
		upload: UploadState;
		onRetry: () => void;
		onCancel: () => void;
		onDismiss: () => void;
	} = $props();

	const isSuccess = $derived(upload.imageStatusKind === 'success');

	// Per-instance ids: two editors can each mount a status row, so the message
	// id cannot be a literal — and the buttons here reference it by IDREF.
	const rowIds = createFormIds('ed-imgstatus');
	const messageId = $derived(rowIds.id('msg'));

	// The row itself, for the containment test in `onStatusFocusOut`.
	let rowEl: HTMLDivElement | null = $state(null);

	/** Focus moving BETWEEN the row's own buttons is not the row losing focus.
	 *
	 * `focusout` fires on the button being LEFT, so resuming on every one of
	 * them re-armed the expiry timer between each pair of tabs (burning the
	 * `MAX_STATUS_REARMS` budget) and could let the row fade while a keyboard
	 * user was still tabbing through its controls. `relatedTarget` is where
	 * focus moved TO — the one thing that tells the two apart, and the same
	 * read `bubbleFocusLatch` makes. `asNode`, not `instanceof Node`: a
	 * `relatedTarget` from another document fails the instanceof test and would
	 * resume for a focus move that stayed inside the row.
	 */
	function onStatusFocusOut(e: FocusEvent) {
		const next = asNode(e.relatedTarget);
		if (next && rowEl?.contains(next)) return;
		upload.resumeStatusExpiry();
	}

	/**
	 * A pointer parked on the row holds it too: the expiry is a READING timer, and a
	 * mouse user studying a failure had it vanish at `IMAGE_STATUS_MS` (WCAG 2.2.1).
	 * It reuses `resumeStatusExpiry`, so the re-arm budget stays one mechanism; the
	 * `contains` guard stops a pointer leave restarting what focus stopped.
	 */
	function onStatusPointerLeave() {
		const active = asNode(composedActiveElement());
		if (active && rowEl?.contains(active)) return;
		upload.resumeStatusExpiry();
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

<!-- The announcers. `ed-sr-only` and `aria-atomic="true"`: the region reads its
     whole content out, and its content is only ever the message. -->
<span class="ed-sr-only" role="status" aria-atomic="true"
	>{isSuccess ? (upload.imageStatus ?? '') : ''}</span
>
<span class="ed-sr-only" role="alert" aria-atomic="true"
	>{isSuccess ? '' : (upload.imageStatus ?? '')}</span
>

{#if upload.imageStatus}
	<!-- svelte-ignore a11y_no_static_element_interactions -->
	<div
		class="ed-imgstatus"
		class:ed-imgok={isSuccess}
		bind:this={rowEl}
		onfocusin={() => upload.pauseStatusExpiry()}
		onfocusout={onStatusFocusOut}
		onpointerenter={() => upload.pauseStatusExpiry()}
		onpointerleave={onStatusPointerLeave}
	>
		{#if isSuccess}
			<CircleCheck class="ed-ic-s" aria-hidden="true"></CircleCheck>
		{:else}
			<CircleAlert class="ed-ic-s" aria-hidden="true"></CircleAlert>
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

			     The condition is `upload.uploadProgressKnown` — the field
			     that says what the two forms MEAN — and NOT
			     `upload.uploadPercent !== null`, which answers a DIFFERENT
			     question (a computed percentage). The two agree today, so
			     nothing was wrong; but the field that says what the two
			     forms MEAN had zero production consumers outside this
			     comment, which is the drift shape this module's fences exist
			     to catch. Read the field that says it. -->
		{#if upload.uploadProgressKnown}
			<span
				class="ed-imgbar"
				role="progressbar"
				aria-label={IMAGE_PROGRESS_LABEL}
				aria-valuemin="0"
				aria-valuemax="100"
				aria-valuenow={upload.uploadPercent}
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
			{@render statusButton({ label: 'Cancel', onclick: onCancel, describedBy: messageId })}
		{/if}
		{#if upload.canRetryUpload}
			{@render statusButton({ label: 'Retry', onclick: onRetry, describedBy: messageId })}
		{/if}
		{@render statusButton({
			label: 'Dismiss',
			onclick: onDismiss,
			tip: isSuccess ? 'Dismiss upload confirmation' : 'Dismiss upload error'
		})}
	</div>
{/if}
