<script lang="ts">
	import type { WithEditor } from '../actions';
	import { Check, X } from '@lucide/svelte';
	import { createFormIds } from '../state/form-ids.svelte';
	import { PROSE_INPUT_ATTRS } from '../constants';
	import FormShell from './FormShell.svelte';
	import TextField from './TextField.svelte';

	let {
		alt = $bindable(''),
		input = $bindable<HTMLInputElement | null>(null),
		withEditor,
		onclose
	}: {
		alt: string;
		input: HTMLInputElement | null;
		withEditor: WithEditor;
		onclose: () => void;
	} = $props();

	let error = $state<string | null>(null);
	// Same id strategy as LinkForm, from the shared helper — and the reason the
	// ERROR id is passed INTO `FormShell` rather than minted there: the input's
	// `aria-describedby` and the paragraph's `id` have to come from one allocation,
	// or a fifth field added to one form would describe an element that does not
	// exist. The `<label>` + pre-mount `aria-label` fallback below is LinkForm's
	// approach too, and is now the shared shape rather than two habits that
	// happened to match.
	const formIds = createFormIds('ed-image-alt');
	const inputId = $derived(formIds.id('input'));
	const errorId = $derived(formIds.id('err'));
	/**
	 * Whether saving an EMPTY alt is worth a second look.
	 *
	 * An image with no alt text is invisible to a screen reader, and this editor
	 * is a knowledge-base authoring tool: an un-alt'd screenshot is a real defect
	 * in a published article, and the form is the one moment the author is looking
	 * at the image. `alt=""` is also legitimate — it marks a DECORATIVE image —
	 * so this is a hint and not a gate: it never blocks the save, and the copy
	 * says what to do instead of only what is wrong.
	 *
	 * It is a hint rather than a warning-with-a-dialog because the bubble's form
	 * is a floating surface with no room for a confirmation step, and a modal
	 * would be a worse answer than a line of text the author can read and ignore.
	 */
	const altIsEmpty = $derived(alt.trim().length === 0);
	const hintId = $derived(formIds.id('hint'));
	// ONE `aria-describedby` for both, space-joined. Written as a derived rather
	// than two attributes because an element can carry the attribute only once —
	// a second `aria-describedby` would silently replace the first, so whichever
	// branch came last would win and the other message would be unreachable.
	const describedBy = $derived(
		[error ? errorId : null, altIsEmpty ? hintId : null].filter(Boolean).join(' ') || undefined
	);

	function apply() {
		const result = withEditor((editor) =>
			editor.commands.updateAttributes('image', { alt: alt.trim() })
		);
		if (result === false) {
			// A FAILED apply keeps the form open — same policy as LinkForm's, and
			// the reason `FormShell` separates `onsubmit` from `onclose`: closing a
			// dialog whose write did not land loses the user's draft silently.
			error = 'The alt text could not be saved.';
			input?.focus();
			return;
		}
		onclose();
	}
</script>

<!-- `ed-form--compact` alone. This form is a SINGLE field: it has no link, no
     second input and no `.ed-form-open` anchor, so it carries no `ed-form--link`
     — that class is the two-field link dialog's layout modifier (column
     direction, and the action-row normalization in `editor-floating.css`).
     The compact width rules used to be written `.ed-form--link.ed-form--compact`,
     which forced this form to wear the link modifier for no reason; they are
     now keyed on `--compact`, the axis the width actually depends on. -->
<FormShell errId={errorId} class="ed-form--compact" {onclose} onsubmit={apply} {error}>
	<!-- `onEscape` is `FormShell`'s, handed to the field row — the same handler
	     its buttons get. This form used to rebuild it inline from the
	     `escapeToClose` import, so the shell owned the rule for one row and this
	     file owned it for the other. Escape inside the field must not also reach
	     `PanelShell`'s panel keydown, and that guarantee now has one
	     implementation. -->
	{#snippet children(onEscape)}
		<TextField
			id={inputId}
			label="Image alt text"
			bind:input
			bind:value={alt}
			placeholder="Describe the image"
			attrs={PROSE_INPUT_ATTRS}
			invalid={!!error}
			{describedBy}
			oninput={(_value: string) => (error = null)}
			onkeydown={onEscape}
		/>
		<!-- `aria-describedby` joins the error id, so the hint and the failure are
	     read as one description rather than the hint replacing it. A `role="note"`
	     rather than `role="status"`: it is the state of a field the user is
	     already editing, not an event, and an `aria-live` region would re-announce
	     it on every keystroke as the field empties and refills. -->
		{#if altIsEmpty}
			<p id={hintId} class="ed-form-hint">
				No alt text — a screen reader will skip this image. Leave it empty only if the image is
				decorative.
			</p>
		{/if}
	{/snippet}
	{#snippet actions(onEscape)}
		<button
			type="button"
			class="ed-btn ed-btn--icon"
			aria-label="Cancel"
			onkeydown={onEscape}
			onclick={onclose}
		>
			<X class="ed-ic" aria-hidden="true"></X>
		</button>
		<button type="submit" class="ed-btn ed-btn--sm" onkeydown={onEscape}>
			<Check class="ed-ic" aria-hidden="true"></Check>
			Save
		</button>
	{/snippet}
</FormShell>
