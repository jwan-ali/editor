<script lang="ts">
	import type { Snippet } from 'svelte';
	import { useLabels } from '../labels-context';
	import type { MenuId, PanelState } from '../state/panel.svelte';
	import type { ToolbarState } from '../state/toolbar.svelte';
	import type { FindState } from '../state/find.svelte';
	import type { TableGridState } from '../state/table-grid.svelte';
	import type { ContextMenuState } from '../state/context-menu.svelte';
	import type { PaletteConfig, PaletteId } from '../state/shell';
	import type { WithEditor } from '../actions';
	import type { ToolbarActionLabelId } from '../types';
	import { isPaletteMenu } from '../state/panel.svelte';
	import { callHostValue } from '../state/defer';
	import {
		ALIGN_LABEL,
		BLOCK_TYPE_LABEL,
		LINK_PANEL_LABEL,
		paletteGroupLabel,
		TOOLBAR_ACTION_LABELS
	} from '../constants';
	import MenuPanel from './MenuPanel.svelte';
	import PalettePanel from './PalettePanel.svelte';
	import TableGrid from './TableGrid.svelte';
	import FindPanel from './FindPanel.svelte';
	import PanelShell from './PanelShell.svelte';
	import LinkForm from './LinkForm.svelte';

	const { labels: hostLabels } = useLabels();

	/**
	 * The single-slot panel dispatcher: one snippet per `MenuId`, in place of an
	 * `{#if panel.openMenu === '…'}` chain in `Editor.svelte`. `PANELS` is
	 * `satisfies`-checked against `MenuId`, so an id with no panel is a compile
	 * error. It does not decide WHEN a panel opens: the slot, the triggers and
	 * the panel hooks do.
	 *
	 * Ids that share a component share a snippet, so the panel stays mounted
	 * when the slot moves between them.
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
		bubble: ContextMenuState;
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
			label: hostLabels()?.blockType ?? BLOCK_TYPE_LABEL
		},
		align: {
			items: toolbar.alignItems,
			activeKey: toolbar.tb.align,
			label: hostLabels()?.align ?? ALIGN_LABEL
		}
	});
	const menuId = $derived(panel.openMenu === 'align' ? 'align' : 'blockType');

	/** The palette SLOT, or null — the raw form of {@link palette}, so the label
	 * lookups below can name the slot without narrowing a second time. */
	const paletteId = $derived(isPaletteMenu(panel.openMenu) ? panel.openMenu : null);

	/** The palette config the slot names, or null. Narrowed once here, so the
	 * template reads a value instead of asserting on the record. */
	const palette = $derived(paletteId ? palettes[paletteId] : null);

	/** Which TOOLBAR control opens each palette slot.
	 *
	 * A palette's panel and the trigger that opened it are one control with one
	 * name (`Toolbar`'s `act()` reads `labels.toolbarActions`), so the panel reads
	 * the SAME field here — a translated trigger beside an English dialog is the
	 * divergence the name seam exists to remove. The `ctx*` slots map onto the
	 * same two controls: the bubble's colour row opens the toolbar's palette.
	 *
	 * Typed against `ToolbarActionLabelId`, so a renamed action is a compile
	 * error rather than an empty name. */
	const PALETTE_ACTION: Record<PaletteId, ToolbarActionLabelId> = {
		color: 'textColor',
		ctxColor: 'textColor',
		highlight: 'highlight',
		ctxHighlight: 'highlight'
	};

	/** The palette's DIALOG name: the host's name for the control that opened it,
	 * falling back to the SAME shipped table `Toolbar` reads — never to
	 * `palette.label`, which was a second default table that had to stay
	 * byte-identical to this one. */
	const paletteLabel = $derived(
		paletteId && palette
			? (hostLabels()?.toolbarActions?.[PALETTE_ACTION[paletteId]] ??
					TOOLBAR_ACTION_LABELS[PALETTE_ACTION[paletteId]])
			: ''
	);

	/** The swatch menu's name, WHOLE (`labels.paletteGroup`): the palette's name
	 * and the module's " options" noun are one string, so a localising host is
	 * never left with a translated name and an English tail. Contained like every
	 * other host callback read during render (`TableGrid`'s `cellLabel`), so a
	 * throw reports and falls back rather than taking the panel down. */
	const paletteGroupName = $derived(
		paletteLabel
			? callHostValue(
					'labels.paletteGroup',
					() => (hostLabels()?.paletteGroup ?? paletteGroupLabel)(paletteLabel),
					paletteGroupLabel(paletteLabel),
					hostLabels()?.paletteGroup
				)
			: ''
	);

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
	<FindPanel {panel} {find} {readonly} closeFindBar={find.close} />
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
		label={hostLabels()?.link ?? LINK_PANEL_LABEL}
		extraClass="ed-panel--link"
	>
		<!-- `onclose` is explicit rather than defaulted from `panel.closeMenu()`
		     inside `LinkForm`: the panel's close is a fact about THIS caller, not a
		     fallback the form should know about, and stating it here is what lets
		     `LinkForm` drop the `panel` prop entirely. -->
		<!-- `href={bubble.link.linkHref}`, read HERE rather than defaulted inside
		     `LinkForm`: a prop default is evaluated once at init, so the form
		     would carry the link the document had when the panel opened rather than
		     the one it has now. `ContextBubble` passes its `liveHref` derived for the
		     same reason — see `LinkForm`'s prop. -->
		<LinkForm
			link={bubble.link}
			{withEditor}
			href={bubble.link.linkHref}
			variant="panel"
			onclose={() => panel.closeMenu()}
		/>
	</PanelShell>
{/snippet}
