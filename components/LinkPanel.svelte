<script lang="ts">
	import { Unlink } from '@lucide/svelte';
	import type { Editor } from '@tiptap/core';
	import type { PanelState } from '../state/panel.svelte';

	let {
		panel,
		linkUrl = $bindable(''),
		linkInput = $bindable<HTMLInputElement | null>(null),
		hasLink,
		withEditor
	}: {
		panel: PanelState;
		linkUrl: string;
		linkInput: HTMLInputElement | null;
		hasLink: boolean;
		withEditor: (fn: (editor: Editor) => void) => void;
	} = $props();

	function applyLink() {
		withEditor((editor) => {
			const url = linkUrl.trim();
			if (url) editor.chain().focus().extendMarkRange('link').setLink({ href: url }).run();
			else editor.chain().focus().extendMarkRange('link').unsetLink().run();
		});
		panel.closeMenu();
	}
</script>

<div
	class="ed-panel ed-panel--link"
	role="dialog"
	aria-label="Add or edit link"
	tabindex="-1"
	use:panel.panelAction={'link'}
	onkeydown={panel.panelKeys}
>
	<form
		class="ed-form"
		onsubmit={(e) => {
			e.preventDefault();
			applyLink();
		}}
	>
		<input
			bind:this={linkInput}
			bind:value={linkUrl}
			placeholder="https://…"
			aria-label="Link URL"
			class="ed-in ed-grow"
			onkeydown={(e) => {
				if (e.key === 'Escape') {
					e.stopPropagation();
					panel.closeMenu();
				}
			}}
		/>
		<button type="submit" class="ed-btn ed-btn--sm ed-btn--outline">Apply</button>
		{#if hasLink}
			<button
				type="button"
				class="ed-btn ed-btn--icon ed-danger"
				aria-label="Remove link"
				data-tip="Remove link"
				onclick={() => {
					panel.closeMenu();
					withEditor((e) => e.chain().focus().unsetLink().run());
				}}
			>
				<Unlink class="ed-ic"></Unlink>
			</button>
		{/if}
		<button
			type="button"
			class="ed-btn ed-btn--sm ed-btn--outline"
			onclick={() => panel.closeMenu()}>Cancel</button
		>
	</form>
</div>
