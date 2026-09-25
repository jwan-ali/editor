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
	let uid = $state<string | null>(null);
	onMount(() => {
		uid = `ed-image-alt-${++uidCounter}`;
	});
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
	<input
		bind:this={input}
		bind:value={alt}
		aria-label="Image alt text"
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
