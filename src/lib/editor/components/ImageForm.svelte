<script lang="ts">
	import { Button } from '@ja/ui';
	import type { WithEditor } from '../actions';
	import type { BubbleState } from '../state/bubble.svelte';
	import { Check } from '@lucide/svelte';
	import { BUTTON_PROPS, PROSE_INPUT_ATTRS } from '../constants';
	import { clampImageAlt, MAX_ALT_LENGTH } from '../image-alt';
	import FormShell from './FormShell.svelte';
	import TextField from './TextField.svelte';
	import { useLabels } from '../labels-context';
	const { names, messages } = useLabels();
	const controls = names.imageFormControls;

	let {
		imageAlt,
		withEditor,
		onclose
	}: {
		/** Owns the draft and the field, as `LinkForm`'s store does. */
		imageAlt: BubbleState['imageAlt'];
		withEditor: WithEditor;
		onclose: () => void;
	} = $props();

	let error = $state<string | null>(null);
	const uid = $props.id();
	const inputId = `ed-image-alt-${uid}-input`;
	const errorId = `ed-image-alt-${uid}-err`;
	/** A hint and never a gate: an un-alt'd image is invisible to a screen reader, but an empty alt
	 * is also how a DECORATIVE one is marked. */
	const altIsEmpty = $derived(imageAlt.alt.trim().length === 0);
	const hintId = `ed-image-alt-${uid}-hint`;
	// Joined, because an element carries the attribute once and a second would replace the first.
	const describedBy = $derived(
		[error ? errorId : null, altIsEmpty ? hintId : null].filter(Boolean).join(' ') || undefined
	);

	function apply() {
		const result = withEditor(
			(editor) => {
				// `updateAttributes` writes to the CURRENT selection (the store parks
				// it on the image at open), so a moved selection must be refused.
				if (!editor.isActive('image')) return false;
				return editor.commands.updateAttributes('image', {
					// The clamp every insert path uses; `maxlength` only stops the typing earlier.
					alt: clampImageAlt(imageAlt.alt)
				});
			},
			{ mutating: true }
		);
		if (result === false) {
			// Closing on a write that did not land would lose the draft silently.
			error = messages.altSaveFailed;
			imageAlt.input?.focus();
			return;
		}
		onclose();
	}
</script>

<FormShell
	errId={errorId}
	class="ed-form--compact"
	cancelLabel={controls.cancel}
	{onclose}
	onsubmit={apply}
	{error}
>
	{#snippet children()}
		<TextField
			id={inputId}
			label={controls.altLabel}
			bind:input={imageAlt.input}
			value={imageAlt.alt}
			placeholder={controls.altPlaceholder}
			attrs={PROSE_INPUT_ATTRS}
			maxlength={MAX_ALT_LENGTH}
			invalid={!!error}
			{describedBy}
			oninput={(value) => {
				imageAlt.alt = value;
				error = null;
			}}
		/>
		<!-- No role: it is the state of a field already being edited, and a live region would repeat it
		     on every keystroke. `aria-describedby` reads it out on focus. -->
		{#if altIsEmpty}
			<p id={hintId} class="ed-form-hint">{controls.emptyAltHint}</p>
		{/if}
	{/snippet}
	{#snippet actions()}
		<Button {...BUTTON_PROPS.primary} type="submit">
			<Check class="ed-ic" aria-hidden="true"></Check>
			{controls.save}
		</Button>
	{/snippet}
</FormShell>
