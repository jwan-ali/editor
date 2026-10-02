<script lang="ts">
	import { CircleAlert, CircleCheck } from '@lucide/svelte';
	import type { UploadState } from '../state/upload.svelte';

	/**
	 * The image-upload STATUS ROW: the only upload UI in the module, and until now
	 * it had no component of its own — it was 80 lines of markup inline in
	 * `Editor.svelte`, over 284 lines of template, with three one-line handlers as
	 * its entire behaviour. Nothing could mount it in isolation, which is why
	 * `media-queries.test.ts` and `Editor.mount.test.ts` could only reach it
	 * through the whole shell.
	 *
	 * It is a VIEW and nothing else. Every decision — the message, its kind, whether
	 * a lease is held, whether the progress is knowable, whether Retry and Cancel
	 * are offered — is already answered by `createUploadState`, and the three
	 * callbacks are the shell's because they each end in the shell's own focus
	 * reclaim. Nothing here reads the editor, and nothing here schedules anything;
	 * that is the layering rule this module states for `components/*.svelte`, and
	 * keeping it is why the extraction is safe.
	 *
	 * ## The `{#key}` is load-bearing, and it moved with the markup
	 *
	 * `role` is a live-region SELECTOR. This node persists while a message is on
	 * screen, so a success following a failure would mutate `role` in place from
	 * `alert` to `status` — detaching and re-attaching the live-region identity
	 * mid-announcement, which is the "announced unreliably" hazard the module's
	 * other live regions avoid by keying the block on the announcement's own value
	 * (the slash palette's empty state, the find bar's count). The `{#key isSuccess}`
	 * forces the re-mount those semantics assume.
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
</script>

{#if upload.imageStatus}
	{#key isSuccess}
		<div
			class="ed-imgstatus"
			class:ed-imgok={isSuccess}
			role={isSuccess ? 'status' : 'alert'}
			aria-atomic="true"
			onfocusin={() => upload.pauseStatusExpiry()}
			onfocusout={() => upload.resumeStatusExpiry()}
		>
			{#if isSuccess}
				<CircleCheck class="ed-ic-s" aria-hidden="true"></CircleCheck>
			{:else}
				<CircleAlert class="ed-ic-s" aria-hidden="true"></CircleAlert>
			{/if}
			<span class="ed-grow">{upload.imageStatus}</span>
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

			     This condition used to be `upload.uploadPercent !== null`,
			     which is the answer to a DIFFERENT question — a computed
			     percentage — while the comment above it named this one. The two
			     agree today (`progressPercent` returns `null` exactly when
			     `progressIsMeasurable` is false), so nothing was wrong; but the
			     field that says what the two forms MEAN had zero production
			     consumers outside this comment, which is the drift shape this
			     module's fences exist to catch. Read the field that says it. -->
			{#if upload.uploadProgressKnown}
				<span
					class="ed-imgbar"
					role="progressbar"
					aria-label="Image upload progress"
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
					aria-label="Image upload in progress"
				>
					<span class="ed-imgbar-fill"></span>
				</span>
			{/if}
			{#if upload.canCancelUpload}
				<button type="button" class="ed-btn ed-btn--xs ed-btn--outline" onclick={onCancel}>
					Cancel
				</button>
			{/if}
			{#if upload.canRetryUpload}
				<button type="button" class="ed-btn ed-btn--xs ed-btn--outline" onclick={onRetry}>
					Retry
				</button>
			{/if}
			<button
				type="button"
				class="ed-btn ed-btn--xs ed-btn--outline"
				aria-label={isSuccess ? 'Dismiss upload confirmation' : 'Dismiss upload error'}
				onclick={onDismiss}
			>
				Dismiss
			</button>
		</div>
	{/key}
{/if}
