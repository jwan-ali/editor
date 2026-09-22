<script lang="ts">
	import type { Snippet } from 'svelte';

	// Tooltip wrapper shared by every disabled-action affordance (toolbar,
	// bubble, find toggles, link form): `disabled` suppresses pointer events
	// on the inner button, so `data-tip` must live on the wrapper to stay
	// discoverable. When disabled the wrapper is a static
	// `role="button" tabindex="0"` proxy so keyboard users still reach the tip
	// + label (focusin shows the tip immediately via the tooltip state);
	// when enabled it is a plain anchor and the inner button owns focus.
	// Two static branches (not dynamic attrs) so static a11y analysis stays
	// clean without svelte-ignore comments.
	let {
		tip,
		kbd = null,
		disabled = false,
		label,
		children
	}: {
		tip: string | undefined;
		kbd?: string | null;
		disabled?: boolean;
		/** Accessible name for the disabled proxy (defaults to the tip). */
		label?: string;
		children: Snippet;
	} = $props();
</script>

{#if disabled}
	<span
		class="ed-tbc"
		data-tip={tip}
		data-kbd={kbd}
		role="button"
		tabindex="0"
		aria-disabled="true"
		aria-label={label ?? tip}
	>
		{@render children()}
	</span>
{:else}
	<span class="ed-tbc" data-tip={tip} data-kbd={kbd}>
		{@render children()}
	</span>
{/if}
