// Tooltip singleton — delegated `data-tip` / `data-kbd` overlay.

import { TOOLTIP_DELAY_MS } from '../placement';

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
	const TOOLTIP_FLIP_PX = 70;

	function showTipFor(el: HTMLElement) {
		tipTarget = el;
		clearTimeout(tipTimer);
		tipTimer = setTimeout(() => {
			if (!tipTarget || !tipTarget.isConnected) return;
			const rect = tipTarget.getBoundingClientRect();
			const below = rect.top < TOOLTIP_FLIP_PX;
			tip = {
				label: tipTarget.dataset.tip ?? '',
				kbd: tipTarget.dataset.kbd ?? null,
				x: rect.left + rect.width / 2,
				y: below ? rect.bottom + 6 : rect.top - 6,
				below
			};
		}, TOOLTIP_DELAY_MS);
	}

	function hideTip() {
		clearTimeout(tipTimer);
		tipTimer = undefined;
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
		if (el && el !== tipTarget) showTipFor(el);
	}

	function onDocFocusOut(e: FocusEvent) {
		if (tipTarget?.contains(e.target as Node)) hideTip();
	}

	function destroy() {
		clearTimeout(tipTimer);
	}

	return {
		get tip() {
			return tip;
		},
		get tipTarget() {
			return tipTarget;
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
