// Hover tracking for the editor's context bubble — extracted from
// context-menu.svelte.ts so the bubble state owns bubble geometry while this
// module owns the pointer choreography: arming the hover-open timer for the
// link/image under the pointer, and the grace close once a hover menu is
// open. Same injected-getter idiom as the runes states (testable without a
// mounted editor); plain .ts semantics (no runes needed — two timer handles
// and a target), the .svelte extension keeps the module in the state/ family.

import type { EditorMenusConfig } from '../editor-menus';
import { composedElementFromEvent, elementFromPointFor } from '../menu-dom';
import { HOVER_CLOSE_GRACE_MS } from '../placement';
import type { ContextMenuState } from './context-menu.svelte';

export function createHoverTracker(opts: {
	/** Resolved menu config (never undefined). */
	getMenus: () => EditorMenusConfig;
	getContainerEl: () => HTMLElement | null | undefined;
	isFormOpen?: () => boolean;
	/** Current bubble, if any — grace-close applies to link/image menus only. */
	getMenu: () => ContextMenuState | null;
	/** The bubble's DOM element (a pointer over the menu counts as "on it"). */
	getMenuEl: () => HTMLDivElement | null;
	/** Open the bubble for a link/image (after the config's showDelay). */
	openMenu: (type: 'link' | 'image', el: HTMLElement) => void;
	closeMenu: () => void;
	/** Re-evaluate the bubble after a grace close (a selection may still own it). */
	refresh: () => void;
	/** Hit-test seam (default: `document.elementFromPoint`): injected so
	 * tests and non-DOM hosts don't depend on layout globals. */
	elementFromPoint?: (x: number, y: number) => Element | null;
}) {
	let hoverTimer: ReturnType<typeof setTimeout> | undefined;
	let hoverTargetEl: HTMLElement | null = null;
	let closeGraceTimer: ReturnType<typeof setTimeout> | undefined;
	let lastPointer = { x: 0, y: 0 };

	function hitTest(x: number, y: number, container?: HTMLElement | null): Element | null {
		if (opts.elementFromPoint) {
			try {
				return opts.elementFromPoint(x, y);
			} catch {
				return null;
			}
		}
		if (container) return elementFromPointFor(container, x, y);
		return null;
	}

	function isFormOpen(): boolean {
		return Boolean(opts.isFormOpen?.() ?? false);
	}

	// Hover tracking: arm the open timer for the link/image under the pointer.
	// Skipped while a drag is in progress (e.buttons), while the link form is
	// open, or when the pointer is outside the editor container. The target
	// is guarded: pointer events over text nodes (or outside the document)
	// carry targets without `closest` or `contains` operands.
	function trackHoverTarget(
		t: Element | null | undefined,
		containerEl: HTMLElement | null | undefined,
		e: PointerEvent
	) {
		// Touch has no hover: a tap scroll can otherwise arm the open timer
		// and flash the bubble after the gesture. Taps still reach the
		// selection bubble / readonly click fallback, which are the touch paths.
		if (e.pointerType === 'touch') {
			clearTimeout(hoverTimer);
			hoverTimer = undefined;
			hoverTargetEl = null;
			return;
		}
		if (!t || isFormOpen() || !containerEl?.contains(t) || e.buttons !== 0) {
			clearTimeout(hoverTimer);
			hoverTimer = undefined;
			hoverTargetEl = null;
			return;
		}
		// Recorded only for pointers that pass the guards: the fire-time
		// `elementFromPoint(lastPointer)` check must see the tracked
		// position, never a stale drag/outside coordinate.
		lastPointer = { x: e.clientX, y: e.clientY };
		const link = t.closest?.('a');
		const img = t.closest?.('img');
		const el = (link ?? img) as HTMLElement | null;
		const type: 'link' | 'image' | null = link ? 'link' : img ? 'image' : null;
		const menus = opts.getMenus();
		const section = type ? menus[type] : undefined;
		if (type && el && menus.enabled && section?.event === 'hover') {
			if (hoverTargetEl !== el) {
				clearTimeout(hoverTimer);
				hoverTargetEl = el;
				const showDelay = menus.showDelay;
				hoverTimer = setTimeout(() => {
					hoverTargetEl = null;
					hoverTimer = undefined;
					if (isFormOpen()) return;
					const currentMenus = opts.getMenus();
					const currentSection = currentMenus[type];
					if (!currentMenus.enabled || currentSection?.event !== 'hover') return;
					if (typeof document !== 'undefined' && !el.isConnected) return;
					// Pointer demonstrably elsewhere — suppress the flash.
					// (Containment counts as "on it". jsdom has no
					// layout — fall through to open on throw/null.)
					const under = hitTest(lastPointer.x, lastPointer.y, containerEl);
					if (under && under !== el && !el.contains(under)) return;
					opts.openMenu(type, el);
				}, showDelay);
			}
		} else {
			clearTimeout(hoverTimer);
			hoverTimer = undefined;
			hoverTargetEl = null;
		}
	}

	// Grace close: an open link/image hover menu stays open only while the
	// pointer is over the menu, its anchor or an open panel — with a grace
	// period for the gap between them.
	function graceCloseHoverMenu(e: PointerEvent, openPanelEl: HTMLDivElement | null) {
		const menu = opts.getMenu();
		if (!menu || (menu.type !== 'link' && menu.type !== 'image')) return;
		// The link form opening cancels any pending grace-close: the timer
		// below would otherwise kill the newborn form via closeMenu.
		if (isFormOpen()) {
			clearTimeout(closeGraceTimer);
			closeGraceTimer = undefined;
			return;
		}
		const menus = opts.getMenus();
		if (!menus.enabled) {
			clearTimeout(closeGraceTimer);
			closeGraceTimer = undefined;
			opts.closeMenu();
			return;
		}
		// Without layout (SSR/jsdom) there is no elementFromPoint: fall back
		// to the event target's containment instead of no-op-ing (which would
		// stick the bubble forever). The open path keeps its null fall-through
		// (jsdom has no layout — a null hit must still open), but closing on
		// a demonstrably-outside target needs no geometry.
		if (typeof document === 'undefined' || typeof document.elementFromPoint !== 'function') {
			const t = composedElementFromEvent(e);
			const menuEl = opts.getMenuEl();
			if (
				t &&
				(menuEl?.contains(t) || menu.el.contains(t as Node) || openPanelEl?.contains(t as Node))
			) {
				clearTimeout(closeGraceTimer);
				closeGraceTimer = undefined;
			} else {
				clearTimeout(closeGraceTimer);
				closeGraceTimer = setTimeout(() => {
					closeGraceTimer = undefined;
					opts.closeMenu();
					opts.refresh();
				}, HOVER_CLOSE_GRACE_MS);
			}
			return;
		}
		// Same injection seam as the open path above, so tests stubbing
		// elementFromPoint cover the grace-close decision too.
		const under = hitTest(e.clientX, e.clientY, opts.getContainerEl());
		if (
			under &&
			(opts.getMenuEl()?.contains(under) || menu.el.contains(under) || openPanelEl?.contains(under))
		) {
			clearTimeout(closeGraceTimer);
			closeGraceTimer = undefined;
		} else {
			clearTimeout(closeGraceTimer);
			closeGraceTimer = setTimeout(() => {
				closeGraceTimer = undefined;
				opts.closeMenu();
				opts.refresh();
			}, HOVER_CLOSE_GRACE_MS);
		}
	}

	function onWindowPointerMove(e: PointerEvent, openPanelEl?: HTMLDivElement | null) {
		trackHoverTarget(composedElementFromEvent(e), opts.getContainerEl(), e);
		graceCloseHoverMenu(e, openPanelEl ?? null);
	}

	function clearTimers() {
		clearTimeout(hoverTimer);
		hoverTimer = undefined;
		hoverTargetEl = null;
		clearTimeout(closeGraceTimer);
		closeGraceTimer = undefined;
	}

	// `createHoverTracker` is a supported rewire seam (see `internals.ts`), so
	// it needs a teardown entry point like every other factory here — it owns
	// two timers and `clearTimers` alone reads as an internal detail. Idempotent.
	function destroy() {
		clearTimers();
	}

	return { onWindowPointerMove, clearTimers, destroy };
}

export type HoverTracker = ReturnType<typeof createHoverTracker>;
