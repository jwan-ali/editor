// Shared keyboard roving helpers — single source for the `%` wrap math,
// the Escape-to-close contract, and the floating-panel keydown shape used
// by panel state and the code-block language menu.

/** Wrap-around index: ((i + delta) % len + len) % len, handles negatives. */
export function wrapIndex(index: number, length: number, delta: number): number {
	if (length === 0) return 0;
	return (((index + delta) % length) + length) % length;
}

/** Rove focus among buttons matching `selector` inside `container`. */
export function roveFocus(
	container: HTMLElement | null,
	selector: string,
	current: Element | null,
	dir: 1 | -1
): void {
	if (!container) return;
	const items = [...container.querySelectorAll<HTMLElement>(selector)];
	if (!items.length) return;
	const idx = current instanceof HTMLElement ? items.indexOf(current) : -1;
	// Roving-tabindex convention: from nowhere, Down lands first, Up lands last.
	if (idx === -1) {
		items[dir === 1 ? 0 : items.length - 1]?.focus();
		return;
	}
	const next = wrapIndex(idx, items.length, dir);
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

/** The floating-panel keydown contract, shared by panel state and the
 * code-block language menu: Escape closes and refocuses the trigger, Tab
 * dismisses (the browser moves focus out), arrows rove among items. */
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
 * was consumed (Escape or arrow), so callers can early-out. Browser-only:
 * reads `document.activeElement` — no-op on the server.
 *
 * Tab dismisses WITHOUT preventDefault: the browser moves focus out
 * naturally (trapping Tab would break keyboard flow). The slot is already
 * cleared, so no return-focus is needed — unlike Escape, which refocuses
 * the trigger. */
export function handleMenuKeys(e: KeyboardEvent, opts: MenuKeysOptions): boolean {
	if (handleEscape(e, opts.close, opts.trigger)) return true;
	if (e.key === 'Tab') {
		opts.close();
		return true;
	}
	if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return false;
	e.preventDefault();
	if (typeof document === 'undefined') return true;
	roveFocus(
		opts.container,
		opts.itemSelector,
		document.activeElement,
		e.key === 'ArrowDown' ? 1 : -1
	);
	return true;
}
