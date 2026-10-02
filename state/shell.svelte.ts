// Editor shell state — the store graph Editor.svelte used to build inline
// (panel + toolbar + find + bubble + tooltip + table grid), their cross-wiring
// via panel hooks, and the palette config map. The component keeps only
// props, DOM bindings, the mount lifecycle and the template; everything here
// is runes state with injected getters, so it is testable without a mounted
// editor (same idiom as the individual state modules).
//
// Creation order matters twice: the bubble (context-menu state) needs a lazy
// `getOpenMenu` handle on the panel, and both domain states register their
// choreography onto the panel via setPanelHooks once both exist. The panel hooks then carry ALL
// open/close choreography — find (seed/focus/clear), the toolbar link form,
// the host's onFindOpen mirror — with no $effect watching `openMenu`.
//
// Hook registrations are shell-lifetime: the panel is created inside the
// shell and dies with it. The disposers are collected so a remounted host can
// detach cleanly via `destroy()` — the shell owns the panel/toolbar/bubble/
// find/tooltip deferreds and fans teardown out. Upload state is owned by the
// component (Editor.svelte creates it with the live `doUpload` closure) and
// destroyed there — not here — so swapping `uploadUrl` never recreates shell
// state.

import type { Editor } from '@tiptap/core';
import type { EditorMenusConfig } from '../editor-menus';
import { createEditorActions } from '../actions';
import { TEXT_COLORS, HIGHLIGHT_COLORS } from '../constants';
import { createPanelState, isCtxPaletteMenu, type PaletteId, type MenuId } from './panel.svelte';
// Re-exported for `PanelSwitch.svelte`, which types the `palettes` record it is
// handed. The id is declared in `panel.svelte.ts` (which owns the `MenuId`
// vocabulary) and there is deliberately no second copy of the four names here.
export type { PaletteId };
import { createToolbarState } from './toolbar.svelte';
import { createFindState } from './find.svelte';
import { createContextMenuState } from './context-menu.svelte';
import { createTooltipState } from './tooltip.svelte';
import { createTableGridState } from './table-grid.svelte';

/** Config for one swatch palette panel (toolbar slot and bubble slot share it).
 *
 * Exported because `PanelSwitch.svelte` — the panel dispatcher — types the
 * `palettes` record it reads, and a structural copy of this shape would be a
 * second definition of the palette config, which is exactly what the `palettes`
 * map exists to stop. */
export type PaletteConfig = {
	label: string;
	colors: readonly string[];
	current: () => string | null;
	pick: (hex: string | null) => void;
};

type EditorShellOpts = {
	/** Read lazily: the instance only exists after the tiptap chunk loads. */
	getEditor: () => Editor | null;
	getReadonly: () => boolean;
	getMenus: () => EditorMenusConfig;
	/** App chrome height for the readonly find-bar clamp. */
	getHeaderHeight: () => number;
	getContainerEl: () => HTMLElement | null | undefined;
	getWrapEl?: () => HTMLElement | null | undefined;
	/** Host mirror: fires on find-bar transitions while readonly. */
	onFindOpen?: (open: boolean) => void;
};

export function createEditorShellState(opts: EditorShellOpts) {
	const { getEditor, getReadonly, getMenus } = opts;

	const actions = createEditorActions(getEditor);

	const panel = createPanelState({
		getReadonly,
		headerHeight: opts.getHeaderHeight
	});

	const toolbar = createToolbarState(getEditor);

	const find = createFindState({
		getEditor,
		getContainerEl: opts.getContainerEl,
		getReadonly,
		getPanel: () => panel,
		getHeaderHeight: opts.getHeaderHeight
	});
	panel.setPanelHooks(find.panelHooks);

	const bubble = createContextMenuState({
		getEditor,
		getContainerEl: opts.getContainerEl,
		getReadonly,
		getOpenMenu: () => panel.openMenu,
		getMenus,
		// Palettes opened from the selection bubble are subordinate to it:
		// when the bubble dies (any path — selection change, outside press,
		// blur, Escape, scroll-away), any ctx* palette dies with it.
		closeOrphanPalettes: () => {
			if (isCtxPaletteMenu(panel.openMenu)) panel.closeMenu();
		}
	});
	// Canonical hook wiring (uniform with find.panelHooks): the bubble exposes
	// panelHooks; the shell is the only wiring site.
	panel.setPanelHooks(bubble.panelHooks);

	// Readonly host mirror: onFindOpen fires on find-bar transitions only while
	// readonly (the view page blurs surrounding chrome while the bar is up;
	// edit pages keep chrome interactive). `readonly` is read inside the
	// closures so a prop change is honored, not just the initial value.
	// The mirror's applicability, named. `id === 'find' && getReadonly()` was
	// written in both halves of the one registration that has them, so a change to
	// either condition had to be made twice in eight lines — and this is the only
	// one of the five `setPanelHooks` calls with an `onClose` at all, so the two
	// copies are also the only place the symmetry is visible.
	const findMirrorApplies = (id: MenuId) => id === 'find' && getReadonly();
	panel.setPanelHooks({
		onOpen: (id) => {
			if (findMirrorApplies(id)) opts.onFindOpen?.(true);
		},
		onClose: (id) => {
			if (findMirrorApplies(id)) opts.onFindOpen?.(false);
		}
	});

	const tooltip = createTooltipState({ getRootEl: opts.getWrapEl });
	// Scoped closer — see `createTableGridState`'s parameter note.
	const tableGrid = createTableGridState(
		getEditor,
		() => panel.closeIfMenu('table'),
		() => panel.openTriggerEl
	);

	// Re-opening the grid starts with a fresh hover: the hover survives the
	// panel being closed (Escape mid-hover), and the old $effect used to
	// reset it on open.
	panel.setPanelHooks({
		onOpen: (id) => {
			if (id === 'table') tableGrid.tableHover = null;
		}
	});

	// A `ctx*` palette is opened from the selection bubble, and the bubble is
	// never opened while menus are disabled — so with the config off, a
	// displaced ctx palette has no owner left. Close it on the way in. It is a
	// HOOK, not an `$effect` in Editor.svelte watching `panel.openMenu` and
	// writing it, which docs/editor.md explicitly forbids (the slot is the
	// single source of truth; a hook cannot be bypassed).
	panel.setPanelHooks({
		onOpen: (id) => {
			if (isCtxPaletteMenu(id) && !getMenus().enabled) panel.closeMenu();
		}
	});

	// Palette configs — the toolbar and the selection bubble open the same
	// palette under different MenuId slots (color/ctxColor via the toolbar's
	// getOpenMenu handle, highlight/ctxHighlight), so the template collapses
	// four render blocks into one map lookup. `current` is a getter: the
	// template must read `toolbar.tb.*` on every evaluation or the active
	// swatch stops tracking the caret's color.
	const TEXT_PALETTE: PaletteConfig = {
		label: 'Text color',
		colors: TEXT_COLORS,
		current: () => toolbar.tb.color,
		pick: (hex) => {
			panel.closeMenu();
			actions.applyTextColor(hex);
		}
	};
	const HIGHLIGHT_PALETTE: PaletteConfig = {
		label: 'Highlight',
		colors: HIGHLIGHT_COLORS,
		current: () => toolbar.tb.highlight,
		pick: (hex) => {
			panel.closeMenu();
			actions.applyHighlight(hex);
		}
	};
	const palettes: Record<PaletteId, PaletteConfig> = {
		color: TEXT_PALETTE,
		ctxColor: TEXT_PALETTE,
		highlight: HIGHLIGHT_PALETTE,
		ctxHighlight: HIGHLIGHT_PALETTE
	};

	function destroy() {
		bubble.close();
		// Reset the slot + hover so a remounted host never inherits a stale open
		// panel or preview. `panel.destroy()` then drops the trigger map and both
		// hook registries, so the fan-out below is the only teardown path.
		//
		// The five `unsub*()` calls this used to make are GONE, and not because
		// the hooks are cheap to leave behind — `panel.setPanelHooks` now owns its
		// own disposers and drains them, so a registration can no longer be
		// forgotten because there is nothing for the caller to forget. This file
		// had claimed the opposite ("a registration that forgets its disposer
		// fails loudly") while holding five disposers by name, which is the
		// enumeration the panel now does itself.
		//
		// And `panel.closeMenu()` is no longer called first: `panel.destroy()` runs
		// `closeMenu()` itself, on the way out and BEFORE the registries are
		// emptied, which is the ordering its own docstring argues is load-bearing.
		// Calling it here as well ran the whole close choreography twice.
		tableGrid.destroy();
		toolbar.destroy();
		bubble.destroy();
		tooltip.destroy();
		find.destroy();
		// Last: the panel's registries are what the states above were
		// registered into, so clearing them last also stops a torn-down state
		// from being reachable through a stale hook.
		panel.destroy();
	}

	return { panel, toolbar, find, bubble, tooltip, tableGrid, actions, palettes, destroy };
}

export type EditorShellState = ReturnType<typeof createEditorShellState>;
