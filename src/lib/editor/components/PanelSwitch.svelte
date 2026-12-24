<script lang="ts">
	import type { Component, ComponentProps } from 'svelte';
	import type { MenuId, PanelState } from '../state/panel.svelte';
	import type { ToolbarState } from '../state/toolbar.svelte';
	import type { FindState } from '../state/find.svelte';
	import type { TableGridState } from '../state/table-grid.svelte';
	import type { ContextMenuState } from '../state/context-menu.svelte';
	import type { PaletteConfig, PaletteId } from '../state/shell.svelte';
	import type { WithEditor } from '../actions';
	import type { EditorLabels, ToolbarActionLabelId } from '../types';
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
	import BubbleLinkForm from './BubbleLinkForm.svelte';

	/**
	 * The single-slot panel dispatcher: one lookup in place of six
	 * `{#if panel.openMenu === '…'}` arms in `Editor.svelte`.
	 *
	 * The map below is `satisfies`-checked over a HAND-WRITTEN id union, not over
	 * `Exclude<MenuId, PaletteId | 'link'>`: a derived union would admit a new
	 * `MenuId` by not being in it, which is the `Extract`-that-silently-excludes
	 * shape `panel.svelte.ts` already records a scar from. Here a missing entry is
	 * a COMPILE error.
	 *
	 * Each entry's props are typed per component via `ComponentProps` — see
	 * `panelEntry` below — because `Omit<PanelProps, 'panel' | 'withEditor'>` is
	 * `{}`, and excess-property checking does not fire against a contextual `{}`.
	 * `PanelSwitch.dom.test.ts` covers what the type layer cannot, namely a
	 * well-typed wrong VALUE.
	 *
	 * It does not decide WHEN a panel opens — the slot, the triggers and the
	 * panel hooks do — and it does not hide the one panel that is not a single
	 * component. `link` wraps its content in `PanelShell` itself because it
	 * renders the SHARED form the bubble also renders, so it is a shell plus a
	 * body rather than one component; keeping that as one explicit branch is
	 * clearer than a component that renders components.
	 */
	let {
		panel,
		toolbar,
		find,
		tableGrid,
		bubble,
		palettes,
		withEditor,
		labels,
		readonly
	}: {
		panel: PanelState;
		toolbar: ToolbarState;
		find: FindState;
		tableGrid: TableGridState;
		bubble: ContextMenuState;
		palettes: Record<PaletteId, PaletteConfig>;
		withEditor: WithEditor;
		/** Accessible-name overrides, threaded from `EditorProps.labels`. Each
		 * panel defaults the field it owns, so a host that passes none renders
		 * exactly the strings this module always shipped. */
		labels?: EditorLabels;
		readonly: boolean;
	} = $props();

	/**
	 * What every dispatched panel receives, plus whatever it adds.
	 *
	 * `component` is erased to `Component<PanelProps>` on purpose — the map holds
	 * four DIFFERENT components with four different prop sets, so there is no one
	 * component type to check against. The same erasure also erases the PROPS:
	 * `props: () => Omit<PanelProps, 'panel' | 'withEditor'>` resolves to `{}`, and
	 * excess-property checking does not fire against a contextual `{}`.
	 *
	 * So each `props` function's RETURN is typed against the component it feeds
	 * (`Omit<ComponentProps<typeof FindPanel>, 'panel'>`), which puts the check
	 * where the information is: a renamed prop is TS2561, a missing required prop
	 * is TS2739, and both fail `pnpm check`. `PanelProps` below is kept for the
	 * `component` slot, where a single type is all the map can hold.
	 *
	 * `withEditor` is DELIBERATELY ABSENT, and the absence is the check. Only
	 * `MenuPanel` declares it; `FindPanel`, `TableGrid` and `PalettePanel` do
	 * not. `panelEntry` types its `props` return as
	 * `Omit<ComponentProps<C>, keyof PanelProps>`, so naming `withEditor` in
	 * `PanelProps` meant an entry could NOT pass it explicitly; a blanket spread
	 * was the only route to it, and therefore the only route by which a panel
	 * could receive a prop its type says it takes.
	 */
	type PanelProps = { panel: PanelState };

	/**
	 * One entry, with the component and its props factory inferred from the SAME
	 * `C` — so they cannot describe different components.
	 *
	 * Typing the `props` RETURN against its component checks the FACTORY, but
	 * nothing stops an entry from pairing `component: TableGrid` with a factory
	 * typed against `FindPanel`: both halves would be individually well-typed and
	 * jointly wrong. Passing the component through a generic ties them: `props` is
	 * checked against `ComponentProps<C>` where `C` is the very component stored
	 * beside it, so a swap is TS2345 at the `panel(` call rather than a runtime
	 * panel missing a prop it reads on first render.
	 *
	 * `satisfies` below then checks the map as a whole — every `MenuId` that is not
	 * a palette and not `link` has an entry — which is the invariant the
	 * subtraction in `StaticPanelId` cannot express.
	 */
	// `panelEntry`, not `panel`: this file has a `panel` PROP (the state store)
	// that the template reads twenty times, and shadowing it with a local function
	// silently retargeted every one of those reads at the helper.
	// `Component<any>`, not `Component<PanelProps>`: the props are erased (see
	// `PanelProps`), and `Component<never>` is rejected where Svelte requires a
	// `Component<any>` — so the `any` and this suppression are the working form.
	// `ComponentProps<C>` below is what still ties the props to the component.
	/** The brand only `panelEntry` adds, so the `satisfies` below checks the ENTRY
	 * SHAPE too: with `unknown` a hand-written literal that lost the wrapper (and
	 * with it the component↔props tie) compiled. */
	type PanelEntryBrand = { readonly __panelEntry: true };

	// The factory takes the map KEY, so a `MenuPanel` cannot be handed a `menuId`
	// that disagrees with the slot it closes and announces for.
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	function panelEntry<C extends Component<any>>(
		component: C,
		props: (id: MenuId) => Omit<ComponentProps<C>, keyof PanelProps>
	): {
		component: C;
		props: (id: MenuId) => Omit<ComponentProps<C>, keyof PanelProps>;
	} & PanelEntryBrand {
		return { component, props, __panelEntry: true };
	}

	// Names that belong to the SLOT (block type, align, the shell's link dialog)
	// are resolved here; a single-surface panel's name is its own default.
	const STATIC_PANELS = {
		// `withEditor` is named HERE rather than spread onto every dispatched
		// component below, so the prop list beside it stays the complete, checked
		// list. See `PanelProps`.
		blockType: panelEntry(MenuPanel, (id) => ({
			menuId: id,
			items: toolbar.blockTypeItems,
			activeKey: toolbar.tb.blockType,
			label: labels?.blockType ?? BLOCK_TYPE_LABEL,
			withEditor
		})),
		align: panelEntry(MenuPanel, (id) => ({
			menuId: id,
			items: toolbar.alignItems,
			activeKey: toolbar.tb.align,
			// The SAME default as the trigger that opens this panel (`Toolbar`'s
			// `alignLabel`): one menu with one name, whichever surface is reading it.
			label: labels?.align ?? ALIGN_LABEL,
			withEditor
		})),
		find: panelEntry(FindPanel, () => ({
			find,
			readonly,
			label: labels?.find,
			// The whole object, so a new `findControls` key needs no second prop.
			labels,
			closeFindBar: find.close
		})),
		table: panelEntry(TableGrid, () => ({
			grid: tableGrid,
			label: labels?.table,
			groupLabel: labels?.tableSize,
			formLabel: labels?.tableSizeForm,
			cellLabel: labels?.tableCell,
			rowsLabel: labels?.tableRows,
			columnsLabel: labels?.tableColumns,
			insertLabel: labels?.tableInsert,
			previewLabel: labels?.tablePreview,
			sizeHint: labels?.tableSizeHint
		}))
		// `unknown` as the value type, deliberately: Svelte's `Component<P>` is
		// CONTRAVARIANT in `P`, so a constraint naming `Component<PanelProps>` would
		// reject every entry (each takes MORE than `panel` + `withEditor`) and put the
		// erasure back where it started. What `Record` contributes here is KEY
		// completeness — "a `MenuId` with no entry is a compile error", which is the
		// invariant `StaticPanelId`'s subtraction cannot express. Each entry's own
		// shape is checked by `panelEntry`'s signature, where the component is known.
	} satisfies Record<
		Exclude<MenuId, PaletteId | 'link'>,
		{ props: (id: MenuId) => unknown } & PanelEntryBrand
	>;

	/** The `MenuId` this component can dispatch, read off the MAP: an id with no
	 * entry falls through to the explicit branches below (a visible no-op), while
	 * the `satisfies` above is what makes it a compile error. */
	type StaticPanelId = keyof typeof STATIC_PANELS;

	function staticPanelFor(id: MenuId | null): StaticPanelId | null {
		return id != null && Object.hasOwn(STATIC_PANELS, id) ? (id as StaticPanelId) : null;
	}

	// One `$derived` for the whole map, so dispatching a panel does not
	// invalidate four unrelated records, and a caret move re-reads the props of
	// the open panel only.
	//
	// The cast is at the DISPATCH, not at the entries: rendering a union of four
	// components demands the intersection of their props, which none satisfies.
	// That erasure lives here once so the entries above stay fully checked.
	type DispatchedPanel = {
		component: Component<PanelProps>;
		props: () => Record<string, unknown>;
	};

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
			? (labels?.toolbarActions?.[PALETTE_ACTION[paletteId]] ??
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
					() => (labels?.paletteGroup ?? paletteGroupLabel)(paletteLabel),
					paletteGroupLabel(paletteLabel),
					labels?.paletteGroup
				)
			: ''
	);

	const resolved = $derived.by(() => {
		const id = panel.openMenu;
		const key = staticPanelFor(id);
		if (!key) return null;
		const entry = STATIC_PANELS[key];
		return {
			// `unknown` first, because the two sides are provably incomparable: a
			// component taking `{ panel, grid, … }` is not a `Component<{ panel }>`
			// under contravariance. That incomparability IS the reason the erasure is
			// needed, so it is asserted rather than silenced.
			spec: entry as unknown as DispatchedPanel,
			props: entry.props(key)
		};
	});
</script>

{#if resolved}
	{@const Panel = resolved.spec.component}
	<!-- `?.`: removing the panel fires `focusout`, which reads these props after
	     `resolved` is already null. -->
	<Panel {panel} {...resolved?.props} />
{:else if palette}
	<PalettePanel
		{panel}
		label={paletteLabel}
		groupLabel={paletteGroupName}
		colors={palette.colors}
		current={palette.current()}
		pick={palette.pick}
	/>
{:else if panel.openMenu === 'link'}
	<!-- Toolbar-opened link form: anchored at its trigger like Find/Align, but
	     rendering the SAME shared LinkForm (state lives in the bubble). Shared
	     chrome via PanelShell (same as MenuPanel/PalettePanel), and the bind list
	     lives in `BubbleLinkForm`, shared with the bubble's own Edit form. -->
	<PanelShell
		{panel}
		role="dialog"
		label={labels?.link ?? LINK_PANEL_LABEL}
		extraClass="ed-panel--link"
	>
		<!-- `onclose` is explicit rather than defaulted from `panel.closeMenu()`
		     inside `LinkForm`: the panel's close is a fact about THIS caller, not a
		     fallback the form should know about, and stating it here is what lets
		     `LinkForm` drop the `panel` prop entirely. -->
		<!-- `href={bubble.linkHref}`, read HERE rather than defaulted inside
		     `BubbleLinkForm`: a prop default is evaluated once at init, so the form
		     would carry the link the document had when the panel opened rather than
		     the one it has now. `ContextBubble` passes its `liveHref` derived for the
		     same reason — see `BubbleLinkForm`'s prop. -->
		<BubbleLinkForm
			{bubble}
			{withEditor}
			href={bubble.linkHref}
			variant="panel"
			{labels}
			onclose={() => panel.closeMenu()}
		/>
	</PanelShell>
{/if}
