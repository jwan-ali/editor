<script module lang="ts">
	let uidCounter = 0;
</script>

<script lang="ts">
	import { onMount } from 'svelte';
	import type { Editor } from '@tiptap/core';
	import { Check, X } from '@lucide/svelte';

	let {
		alt = $bindable(''),
		input = $bindable<HTMLInputElement | null>(null),
		withEditor,
		onclose
	}: {
		alt: string;
		input: HTMLInputElement | null;
		withEditor: <T>(fn: (editor: Editor) => T) => T | boolean;
		onclose: () => void;
	} = $props();

	let error = $state(false);
	// Same id strategy as LinkForm: assigned in onMount (a render-time counter
	// drifts across SSR requests and mismatches hydration), and the
	// pre-mount frame carries no `for`/`id` so co-mounted editors never share
	// one. The `<label>` + `aria-label` fallback below is what LinkForm does;
	// this form had the uid machinery but skipped the label half, leaving the
	// two sibling forms with different labelling strategies for no reason.
	let uid = $state<string | null>(null);
	onMount(() => {
		uid = `ed-image-alt-${++uidCounter}`;
	});
	const inputId = $derived(uid ? `${uid}-input` : undefined);
	const errorId = $derived(uid ? `${uid}-error` : undefined);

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

	function closeOnEscape(event: KeyboardEvent) {
		if (event.key !== 'Escape') return;
		event.stopPropagation();
		onclose();
	}
</script>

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
		autocomplete="off"
		autocapitalize="off"
		spellcheck="true"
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
