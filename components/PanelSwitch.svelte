<script lang="ts">
	import type { Component, ComponentProps } from 'svelte';
	import type { MenuId, PanelState } from '../state/panel.svelte';
	import type { ToolbarState } from '../state/toolbar.svelte';
	import type { FindState } from '../state/find.svelte';
	import type { TableGridState } from '../state/table-grid.svelte';
	import type { ContextMenuState } from '../state/context-menu.svelte';
	import type { PaletteConfig, PaletteId } from '../state/shell.svelte';
	import type { WithEditor } from '../actions';
	import type { EditorLabels } from '../types';
	import { isPaletteMenu } from '../state/panel.svelte';
	import { ALIGN_LABEL, BLOCK_TYPE_LABEL, LINK_PANEL_LABEL } from '../constants';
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
	 * `PanelSwitch.test.ts` covers what the type layer cannot, namely a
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
		/** Accessible-name overrides, threaded from `HostProps.labels`. Each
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
	// The constraint is `Component<any>`, not `Component<PanelProps>`: Svelte's
	// `Component<P>` is contravariant in `P`, so a `PanelProps` bound would reject
	// every real component (each takes MORE than `panel` + `withEditor`). `any` here
	// admits the component; the CHECK that matters is the `props` return, which is
	// resolved from the same `C` — so the two halves cannot describe different
	// components.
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

	/**
	 * The `MenuId` this component can dispatch, derived from the MAP rather than
	 * from the `MenuId` union.
	 *
	 * The other direction round — union minus palette minus `link` — is a
	 * subtraction, and a subtraction cannot fail. Reading the keys back off the
	 * map means a `MenuId` with no entry shows up as "not a static panel" and
	 * falls through to the explicit branches below, which is a visible no-op
	 * rather than a compile error; the `satisfies` above is what makes it a
	 * compile error, and this type is only for the lookup.
	 */
	type StaticPanelId = keyof typeof STATIC_PANELS;

	function staticPanelFor(id: MenuId | null): StaticPanelId | null {
		return id != null && Object.hasOwn(STATIC_PANELS, id) ? (id as StaticPanelId) : null;
	}

	// One `$derived` for the whole map, so dispatching a panel does not
	// invalidate four unrelated records, and a caret move re-reads the props of
	// the open panel only.
	//
	// The cast is at the DISPATCH, not at the entries. `STATIC_PANELS` holds four
	// different components with four different prop sets, so rendering
	// `resolved.spec.component` means handing Svelte a union — and it demands the
	// intersection of their props, which no single one of them satisfies. That is a
	// real limit of a dynamic component, not something the entry types can fix, and
	// it is the ONE place in this file where the component and its props are no
	// longer linked by the compiler. Putting it here rather than four times inside
	// the map is the difference between one documented erasure and four invisible
	// ones: the entries above stay exactly as checked as `PanelProps` allows.
	type DispatchedPanel = {
		component: Component<PanelProps>;
		props: () => Record<string, unknown>;
	};

	/** The palette config the slot names, or null. Narrowed once here, so the
	 * template reads a value instead of asserting on the record. */
	const palette = $derived(isPaletteMenu(panel.openMenu) ? palettes[panel.openMenu] : null);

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
	<Panel {panel} {...resolved.props} />
{:else if palette}
	<PalettePanel
		{panel}
		label={palette.label}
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
			onclose={() => panel.closeMenu()}
		/>
	</PanelShell>
{/if}
