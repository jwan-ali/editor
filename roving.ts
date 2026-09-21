// Shared keyboard roving helpers — single source for the `%` wrap math,
// the Escape-to-close contract, and the floating-panel keydown shape used
// by panel state and the code-block language menu.

/** Wrap-around index: ((i + delta) % len + len) % len, handles negatives.
 * Returns -1 when there is nothing to rove to (empty / non-finite length)
 * so callers cannot mistake it for a valid index. */
export function wrapIndex(index: number, length: number, delta: number): number {
	if (!Number.isFinite(index) || !Number.isFinite(length) || !Number.isFinite(delta)) return -1;
	if (length <= 0) return -1;
	return (((index + delta) % length) + length) % length;
}

/** Rove focus among buttons matching `selector` inside `container`.
 * Disabled / hidden items are skipped — landing on them looks like stuck focus. */
export function roveFocus(
	container: HTMLElement | null,
	selector: string,
	current: Element | null,
	dir: 1 | -1
): void {
	if (!container) return;
	const items = [...container.querySelectorAll<HTMLElement>(selector)].filter(
		(el) =>
			!el.hasAttribute('disabled') &&
			el.getAttribute('aria-disabled') !== 'true' &&
			!el.hasAttribute('hidden') &&
			el.getAttribute('aria-hidden') !== 'true'
	);
	if (!items.length) return;
	const idx = current instanceof HTMLElement ? items.indexOf(current) : -1;
	// Roving-tabindex convention: from nowhere, Down lands first, Up lands last.
	if (idx === -1) {
		items[dir === 1 ? 0 : items.length - 1]?.focus();
		return;
	}
	const next = wrapIndex(idx, items.length, dir);
	if (next < 0) return;
	items[next]?.focus();
}

/** Handle Escape inside a floating panel: close and refocus trigger. */
export function handleEscape(
	e: KeyboardEvent,
	close: () => void,
	trigger: HTMLElement | null | undefined
): boolean {
	if (e.key !== 'Escape') return false;
	close();
	trigger?.focus();
	return true;
}

/** Focus the first/last rovable item (Home/End). Shared so every floating
 * surface jumps identically; skips disabled/hidden via `roveFocus`. */
export function focusEdge(
	container: HTMLElement | null,
	selector: string,
	edge: 'first' | 'last'
): void {
	if (!container) return;
	// From nowhere, dir 1 lands first and dir -1 lands last — reuse it.
	roveFocus(container, selector, null, edge === 'first' ? 1 : -1);
}

/** The floating-panel keydown contract, shared by panel state and the
 * code-block language menu: Escape closes and refocuses the trigger, Tab
 * dismisses (the browser moves focus out), arrows rove among items,
 * Home/End jump to first/last. */
export type MenuKeysOptions = {
	/** Element the arrow roving is scoped to (null = no-op). */
	container: HTMLElement | null;
	/** Selector matching the rovable rows. */
	itemSelector: string;
	/** Close callback (Escape). */
	close: () => void;
	/** Trigger to refocus on Escape-close. */
	trigger: HTMLElement | null | undefined;
};

/** Shared keydown handler for floating menus. Returns true when the event
 * was consumed (Escape, Tab, or arrow), so callers can early-out. Browser-only:
 * reads `document.activeElement` — returns false on the server (nothing roved).
 *
 * Tab (including Shift+Tab) dismisses WITHOUT preventDefault: the browser moves
 * focus out naturally (trapping Tab would break keyboard flow). The slot is already
 * cleared, so no return-focus is needed — unlike Escape, which refocuses
 * the trigger. */
export function handleMenuKeys(e: KeyboardEvent, opts: MenuKeysOptions): boolean {
	if (handleEscape(e, opts.close, opts.trigger)) return true;
	if (e.key === 'Tab') {
		opts.close();
		return true;
	}
	if (e.key === 'Home' || e.key === 'End') {
		e.preventDefault();
		if (typeof document === 'undefined') return false;
		focusEdge(opts.container, opts.itemSelector, e.key === 'Home' ? 'first' : 'last');
		return true;
	}
	if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return false;
	e.preventDefault();
	if (typeof document === 'undefined') return false;
	roveFocus(
		opts.container,
		opts.itemSelector,
		document.activeElement,
		e.key === 'ArrowDown' ? 1 : -1
	);
	return true;
}
