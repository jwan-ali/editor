<script lang="ts">
	import { Check, X } from '@lucide/svelte';
	import type { WithEditor } from '../actions';
	import { escapeToClose } from '../panel-focus';
	import { createFormIds } from '../state/form-ids.svelte';
	import { PROSE_INPUT_ATTRS } from '../constants';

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

	let error = $state(false);
	// Same id strategy as LinkForm, from the shared helper. The `<label>` +
	// pre-mount `aria-label` fallback below is LinkForm's approach too — this
	// form had the uid machinery but skipped the label half, leaving the two
	// sibling forms with different labelling strategies for no reason.
	const formIds = createFormIds('ed-image-alt');
	const inputId = $derived(formIds.id('input'));
	const errorId = $derived(formIds.id('error'));

	function apply() {
		const result = withEditor((editor) =>
			editor.commands.updateAttributes('image', { alt: alt.trim() })
		);
		if (result === false) {
			error = true;
			return;
		}
		onclose();
	}

	// Same shared Escape-closes handler LinkForm uses (see there for why it is
	// per-control rather than on the <form>). The thunk form reads `onclose`
	// at press time, so a parent that swaps the callback is honoured.
	const closeOnEscape = escapeToClose(() => onclose());
</script>

<!-- `ed-form--link` is the two-field dialog's layout modifier, but the compact
     row rules are written as `.ed-form--link.ed-form--compact`, so a single-field
     form has to carry both to get them. Renaming the pair is a CSS change; this
     note records the coupling until then. -->
<form
	novalidate
	class="ed-form ed-form--link ed-form--compact"
	onsubmit={(event) => {
		event.preventDefault();
		apply();
	}}
>
	<label class="ed-sr-only" for={inputId}>Image alt text</label>
	<input
		bind:this={input}
		bind:value={alt}
		id={inputId}
		aria-label={inputId ? undefined : 'Image alt text'}
		class="ed-in"
		placeholder="Describe the image"
		{...PROSE_INPUT_ATTRS}
		aria-invalid={error ? true : undefined}
		aria-describedby={error ? errorId : undefined}
		oninput={() => (error = false)}
		onkeydown={closeOnEscape}
	/>
	{#if error}
		<p id={errorId} class="ed-form-err" role="alert">The alt text could not be saved.</p>
	{/if}
	<div class="ed-form-row">
		<button
			type="button"
			class="ed-btn ed-btn--icon"
			aria-label="Cancel"
			onkeydown={closeOnEscape}
			onclick={onclose}
		>
			<X class="ed-ic" aria-hidden="true"></X>
		</button>
		<button type="submit" class="ed-btn ed-btn--sm" onkeydown={closeOnEscape}>
			<Check class="ed-ic" aria-hidden="true"></Check>
			Save
		</button>
	</div>
</form>
