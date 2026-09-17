// Window/document listener bundle for Editor.svelte — extracted from onMount/
// onDestroy so the symmetric add/remove pairs live in one place (previously
// two mirrored blocks that had to be kept in sync by hand). Every handler
// delegates to the state stores; the factory takes the stores directly, same
// injected-getter idiom as the state modules, so tests can drive it without a
// mounted editor.

import type { ContextMenuStore } from './state/context-menu.svelte';
import type { PanelState } from './state/panel.svelte';
import type { TooltipState } from './state/tooltip.svelte';

/** Everything the listener bundle needs from Editor.svelte's wiring. */
export type DocListenerDeps = {
	panel: PanelState;
	/** The selection/link/image bubble store (named `bubble` to avoid colliding
	 * with the dispatch-target `ctx` vocabulary in actions.ts). */
	bubble: ContextMenuStore;
	tooltip: TooltipState;
};

/**
 * Wire the global window/document listeners and return their teardown. All
 * handlers close over the stores; `openPanelEl`/`openTriggerEl` are read at
 * event time so they always track the slot's current state. Call this in the
 * synchronous part of onMount (before the editor's dynamic imports resolve) —
 * the pointer handlers must be live even while the editor is still loading.
 */
export function attachDocListeners({ panel, bubble, tooltip }: DocListenerDeps): () => void {
	const onPointerMove = (e: PointerEvent) => bubble.onWindowPointerMove(e, panel.openPanelEl);
	const onPointerDown = (e: PointerEvent) => {
		tooltip.hideTip();
		bubble.onDocPointerDown(e, panel.openPanelEl, panel.openTriggerEl, panel.closeMenu);
	};
	const onScrollOrResize = () => {
		bubble.repositionContextMenu();
		panel.repositionPanels();
		tooltip.hideTip();
	};

	window.addEventListener('scroll', onScrollOrResize, true);
	window.addEventListener('resize', onScrollOrResize);
	window.addEventListener('pointermove', onPointerMove);
	document.addEventListener('pointerdown', onPointerDown);
	document.addEventListener('pointerover', tooltip.onDocPointerOver);
	document.addEventListener('focusin', tooltip.onDocFocusIn);
	document.addEventListener('focusout', tooltip.onDocFocusOut);

	return () => {
		window.removeEventListener('scroll', onScrollOrResize, true);
		window.removeEventListener('resize', onScrollOrResize);
		window.removeEventListener('pointermove', onPointerMove);
		document.removeEventListener('pointerdown', onPointerDown);
		document.removeEventListener('pointerover', tooltip.onDocPointerOver);
		document.removeEventListener('focusin', tooltip.onDocFocusIn);
		document.removeEventListener('focusout', tooltip.onDocFocusOut);
	};
}
