// Window/document listener bundle for Editor.svelte — separate from onMount/
// onDestroy so the symmetric add/remove pairs live in one place instead of two
// mirrored blocks that have to be kept in sync by hand. Every handler delegates
// to the state stores; the factory takes the stores directly, same
// injected-getter idiom as the state modules, so tests can drive it without a
// mounted editor.

import type { ContextMenuState } from './state/context-menu.svelte';
import type { PanelState } from './state/panel.svelte';
import type { TooltipState } from './state/tooltip.svelte';
import { captureVisualViewport } from './menu-dom';
import { createRafCoalescer } from './state/raf-coalesce';

/** Everything the listener bundle needs from Editor.svelte's wiring. Not
 * exported: `attachDocListeners` infers it, and nothing names the shape. */
type DocListenerDeps = {
	panel: PanelState;
	/** The selection/link/image bubble store (named `bubble` to avoid colliding
	 * with the dispatch-target `ctx` vocabulary in actions.ts). */
	bubble: ContextMenuState;
	tooltip: TooltipState;
};

/**
 * Wire the global window/document listeners and return their teardown. All
 * handlers close over the stores; `openPanelEl`/`openTriggerEl` are read at
 * event time so they always track the slot's current state. Call this in the
 * synchronous part of onMount (before the editor's dynamic imports resolve) —
 * the pointer handlers must be live even while the editor is still loading.
 *
 * The scroll/resize bundle (panel + bubble repositioning = rect reads and
 * style writes) is coalesced to one run per frame: capture-phase `scroll`
 * fires for every scroller on the page, and repositioning more than once per
 * frame is invisible anyway. Pointermove is NOT coalesced — the hover-open
 * timer and grace-close logic are event-sequence-sensitive, and their own
 * guards (target comparison, timers) already make them cheap.
 */
export function attachDocListeners({ panel, bubble, tooltip }: DocListenerDeps): () => void {
	const onPointerMove = (e: PointerEvent) => bubble.onWindowPointerMove(e, panel.openPanelEl);
	const onPointerDown = (e: PointerEvent) => {
		tooltip.onDocPointerDown(e);
		bubble.onDocPointerDown(e, panel.openPanelEl, panel.openTriggerEl, panel.closeMenu);
	};
	const onPointerUp = () => bubble.onDocPointerUp();
	const onScrollOrResize = () => {
		bubble.repositionContextMenu();
		panel.repositionPanels();
		tooltip.hideTip();
	};

	// rAF coalescing: the trailing (post-scroll) frame decides the final
	// placement, so coalescing is purely a win. Detach cancels a pending run,
	// matching the module's "unmount = everything stops" contract (same as
	// find.destroy()'s rAF cancel).
	const coalescer = createRafCoalescer();
	const onScrollOrResizeCoalesced = () => coalescer.schedule(onScrollOrResize);

	// Captured ONCE, and the removals below use this same binding. Re-reading
	// `window.visualViewport` at teardown (minutes or navigations later) can
	// target a different object, and the removals would then silently miss —
	// leaking both listeners for the life of the page, so a retired editor kept
	// repositioning panels on every scroll. `captureVisualViewport` is the
	// shared seam; see its docstring for why this is a capture and not a read.
	const visualViewport = captureVisualViewport();

	window.addEventListener('scroll', onScrollOrResizeCoalesced, true);
	window.addEventListener('resize', onScrollOrResizeCoalesced);
	visualViewport?.addEventListener('resize', onScrollOrResizeCoalesced);
	visualViewport?.addEventListener('scroll', onScrollOrResizeCoalesced);
	window.addEventListener('pointermove', onPointerMove, { passive: true });
	// Never `preventDefault`s — passive so it never blocks the scroll pipeline.
	document.addEventListener('pointerdown', onPointerDown, { passive: true });
	document.addEventListener('pointerup', onPointerUp, { capture: true });
	document.addEventListener('pointercancel', onPointerUp, { capture: true });
	document.addEventListener('pointerover', tooltip.onDocPointerOver);
	document.addEventListener('focusin', tooltip.onDocFocusIn);
	document.addEventListener('focusout', tooltip.onDocFocusOut);

	return () => {
		coalescer.destroy();
		window.removeEventListener('scroll', onScrollOrResizeCoalesced, true);
		window.removeEventListener('resize', onScrollOrResizeCoalesced);
		visualViewport?.removeEventListener('resize', onScrollOrResizeCoalesced);
		visualViewport?.removeEventListener('scroll', onScrollOrResizeCoalesced);
		window.removeEventListener('pointermove', onPointerMove);
		document.removeEventListener('pointerdown', onPointerDown);
		document.removeEventListener('pointerup', onPointerUp, { capture: true });
		document.removeEventListener('pointercancel', onPointerUp, { capture: true });
		document.removeEventListener('pointerover', tooltip.onDocPointerOver);
		document.removeEventListener('focusin', tooltip.onDocFocusIn);
		document.removeEventListener('focusout', tooltip.onDocFocusOut);
	};
}
