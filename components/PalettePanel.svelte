<script lang="ts">
	import type { PanelState } from '../state/panel.svelte';
	import Swatches from './Swatches.svelte';

	let {
		panel,
		label,
		colors,
		current,
		pick
	}: {
		panel: PanelState;
		label: string;
		colors: readonly string[];
		current: string | null;
		pick: (hex: string | null) => void;
	} = $props();
</script>

<div
	class="ed-panel ed-panel--pal"
	role="dialog"
	aria-label={label}
	tabindex="-1"
	use:panel.panelAction
	onkeydown={panel.panelKeys}
>
	<Swatches {colors} {current} {pick} groupLabel="{label} options" />
</div>
