<script lang="ts">
	import type { PanelState, MenuId } from '../state/panel.svelte';
	import Swatches from './Swatches.svelte';

	let {
		panel,
		id,
		label,
		colors,
		current,
		pick
	}: {
		panel: PanelState;
		id: MenuId;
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
	use:panel.panelAction={id}
	onkeydown={panel.panelKeys}
>
	<Swatches {colors} {current} {pick} />
</div>
