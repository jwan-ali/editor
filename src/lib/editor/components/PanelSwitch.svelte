<script lang="ts">
	import type { Snippet } from 'svelte';
	import { useLabels } from '../labels-context';
	import type { MenuId, PanelState } from '../state/panel.svelte';
	import type { ToolbarState } from '../state/toolbar.svelte';
	import type { FindState } from '../state/find.svelte';
	import type { TableGridState } from '../state/table-grid.svelte';
	import type { BubbleState } from '../state/bubble.svelte';
	import type { PaletteConfig, PaletteId } from '../state/shell';
	import type { WithEditor } from '../actions';
	import { isPaletteMenu } from '../state/panel.svelte';
	import MenuPanel from './MenuPanel.svelte';
	import PalettePanel from './PalettePanel.svelte';
	import TableGrid from './TableGrid.svelte';
	import FindPanel from './FindPanel.svelte';
	import PanelShell from './PanelShell.svelte';
	import LinkForm from './LinkForm.svelte';

	const { names } = useLabels();

	/**
	 * Shows the panel that is open: one snippet per `MenuId`, checked by the compiler. Ids that
	 * share a component share a snippet, so that it stays mounted when one follows the other.
	 */
	let {
		panel,
		toolbar,
		find,
		tableGrid,
		bubble,
		palettes,
		withEditor,
		readonly
	}: {
		panel: PanelState;
		toolbar: ToolbarState;
		find: FindState;
		tableGrid: TableGridState;
		bubble: BubbleState;
		palettes: Record<PaletteId, PaletteConfig>;
		withEditor: WithEditor;
		readonly: boolean;
	} = $props();

	/** Names that belong to the slot, not to `MenuPanel`: each is the SAME default
	 * as the `Toolbar` trigger that opens the panel. */
	const menus = $derived({
		blockType: {
			items: toolbar.blockTypeItems,
			activeKey: toolbar.tb.blockType,
			label: names.blockType
		},
		align: {
			items: toolbar.alignItems,
			activeKey: toolbar.tb.align,
			label: names.align
		}
	});
	const menuId = $derived(panel.openMenu === 'align' ? 'align' : 'blockType');

	/** The palette the slot names, or null. */
	const palette = $derived(isPaletteMenu(panel.openMenu) ? palettes[panel.openMenu] : null);

	/** The palette's DIALOG name: that of the control that opened it. */
	const paletteLabel = $derived(palette ? names.toolbarActions[palette.action] : '');

	/** The swatch menu's name, WHOLE: a translated name must not get an English tail. */
	const paletteGroupName = $derived(paletteLabel && names.paletteGroup(paletteLabel));

	const PANELS = $derived({
		blockType: menuPanel,
		align: menuPanel,
		find: findPanel,
		table: tablePanel,
		color: palettePanel,
		ctxColor: palettePanel,
		highlight: palettePanel,
		ctxHighlight: palettePanel,
		link: linkPanel
	} satisfies Record<MenuId, Snippet>);

	const openPanel = $derived(panel.openMenu ? PANELS[panel.openMenu] : undefined);
</script>

{@render openPanel?.()}

{#snippet menuPanel()}
	<MenuPanel {panel} {withEditor} {menuId} {...menus[menuId]} />
{/snippet}

{#snippet findPanel()}
	<FindPanel {panel} {find} {readonly} />
{/snippet}

{#snippet tablePanel()}
	<TableGrid {panel} grid={tableGrid} />
{/snippet}

{#snippet palettePanel()}
	{#if palette}
		<PalettePanel
			{panel}
			label={paletteLabel}
			groupLabel={paletteGroupName}
			colors={palette.colors}
			current={palette.current()}
			pick={palette.pick}
		/>
	{/if}
{/snippet}

{#snippet linkPanel()}
	<!-- Toolbar-opened link form: anchored at its trigger like Find/Align, but
	     rendering the SAME shared LinkForm (state lives in the bubble). Shared
	     chrome via PanelShell (same as MenuPanel/PalettePanel). -->
	<PanelShell
		{panel}
		role="dialog"
		label={names.link}
		extraClass="ed-panel--link"
	>
		<!-- `onclose` is explicit rather than defaulted from `panel.closeMenu()`
		     inside `LinkForm`: the panel's close is a fact about THIS caller, not a
		     fallback the form should know about, and stating it here is what lets
		     `LinkForm` drop the `panel` prop entirely. -->
		<!-- Read HERE: a default inside `LinkForm` would keep the link of the moment it opened. -->
		<LinkForm
			link={bubble.link}
			{withEditor}
			href={bubble.link.href}
			variant="panel"
			onclose={() => panel.closeMenu()}
		/>
	</PanelShell>
{/snippet}
