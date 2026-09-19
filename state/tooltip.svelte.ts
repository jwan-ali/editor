// Tooltip singleton — delegated `data-tip` / `data-kbd` overlay.

import { clampLeft, getViewport, TOOLTIP_DELAY_MS, TOOLTIP_FLIP_PX } from '../placement';

export function createTooltipState() {
	let tip = $state<{
		label: string;
		kbd: string | null;
		x: number;
		y: number;
		below: boolean;
	} | null>(null);
	let tipTimer: ReturnType<typeof setTimeout> | undefined;
	let tipTarget: HTMLElement | null = null;

	/** Stable id for the overlay so targets link via `aria-describedby`. */
	const TIP_ID = 'ed-tip';

	function linkTarget(el: HTMLElement) {
		try {
			el.setAttribute('aria-describedby', TIP_ID);
		} catch {
			// Non-element targets (SVG roots without setAttribute) — skip.
		}
	}

	function unlinkTarget(el: HTMLElement | null) {
		try {
			if (el?.getAttribute?.('aria-describedby') === TIP_ID) el.removeAttribute('aria-describedby');
		} catch {
			// Best-effort cleanup.
		}
	}

	function placeTip(el: HTMLElement) {
		if (!el.isConnected) return;
		const rect = el.getBoundingClientRect();
		const below = rect.top < TOOLTIP_FLIP_PX;
		// Centered x, clamped so the pill never runs off-screen (the CSS is
		// `white-space: nowrap`). Width is unknown pre-render — estimate from
		// the label length; the overlay re-clamps on the next show.
		const estWidth = Math.min(320, 24 + (el.dataset.tip ?? '').length * 7);
		tip = {
			label: el.dataset.tip ?? '',
			kbd: el.dataset.kbd ?? null,
			x:
				clampLeft(rect.left + rect.width / 2 - estWidth / 2, estWidth, getViewport().width) +
				estWidth / 2,
			y: below ? rect.bottom + 6 : rect.top - 6,
			below
		};
		linkTarget(el);
	}

	function showTipFor(el: HTMLElement, delay: number = TOOLTIP_DELAY_MS) {
		// Empty labels (a bare data-tip="" or a kbd-only marker) would render
		// an empty bubble — skip them instead of flashing chrome. Inert
		// ancestors (pre-mount toolbar) never show tips.
		if (!(el.dataset.tip ?? '').trim()) return;
		if (typeof el.closest === 'function' && el.closest('[inert]')) return;
		tipTarget = el;
		clearTimeout(tipTimer);
		if (delay <= 0) {
			placeTip(el);
			tipTimer = undefined;
			return;
		}
		tipTimer = setTimeout(() => {
			tipTimer = undefined;
			if (!tipTarget || !tipTarget.isConnected) return;
			placeTip(tipTarget);
		}, delay);
	}

	function hideTip() {
		clearTimeout(tipTimer);
		tipTimer = undefined;
		unlinkTarget(tipTarget);
		tipTarget = null;
		tip = null;
	}

	function onDocPointerOver(e: PointerEvent) {
		const el = (e.target as HTMLElement | null)?.closest?.('[data-tip]') as HTMLElement | null;
		if (el === tipTarget) return;
		hideTip();
		if (el) showTipFor(el);
	}

	function onDocFocusIn(e: FocusEvent) {
		const el = (e.target as HTMLElement | null)?.closest?.('[data-tip]') as HTMLElement | null;
		if (!el || el === tipTarget) return;
		// Keyboard focus shows immediately (hover keeps the delay): waiting
		// 450ms after Tab leaves keyboard users without feedback, and the
		// old path showed the previous target until the new delay elapsed.
		hideTip();
		showTipFor(el, 0);
	}

	function onDocFocusOut(e: FocusEvent) {
		if (tipTarget?.contains(e.target as Node)) hideTip();
	}

	function destroy() {
		clearTimeout(tipTimer);
		tipTimer = undefined;
		unlinkTarget(tipTarget);
		tipTarget = null;
		tip = null;
	}

	return {
		get tip() {
			return tip;
		},
		get tipTarget() {
			return tipTarget;
		},
		get tipId() {
			return TIP_ID;
		},
		showTipFor,
		hideTip,
		onDocPointerOver,
		onDocFocusIn,
		onDocFocusOut,
		destroy
	};
}

export type TooltipState = ReturnType<typeof createTooltipState>;
