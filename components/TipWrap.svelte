<script lang="ts">
	import type { Snippet } from 'svelte';

	// Tooltip wrapper shared by every disabled-action affordance (toolbar,
	// bubble, find toggles, link form): `disabled` suppresses pointer events
	// on the inner button, so `data-tip` must live on the wrapper to stay
	// discoverable. When disabled the wrapper is a plain focusable span
	// (`tabindex="0"` + `role="note"` + label, no `role="button"`): the note
	// role keeps the aria-label in the a11y tree (a role-less span drops it
	// in most screen readers) without promising button activation or
	// nesting an interactive element inside another widget (the inner
	// button is disabled and out of tab order). When enabled it is a plain
	// anchor and the inner button owns focus. The disabled span is
	// intentionally focusable (keyboard path to the tip) — hence the
	// ignore comment in the template, not a missing role.
	// Two static branches (not dynamic attrs) so static a11y analysis stays
	// clean otherwise.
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
	<!-- Disabled-action tooltip proxy: focusable by design (keyboard path to the tip). -->
	<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
	<span
		class="ed-tbc"
		data-tip={tip}
		data-kbd={kbd}
		tabindex="0"
		role="note"
		aria-label={label ?? tip}
	>
		{@render children()}
	</span>
{:else}
	<span class="ed-tbc" data-tip={tip} data-kbd={kbd}>
		{@render children()}
	</span>
{/if}
