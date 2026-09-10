// Shared keyboard roving helpers — single source for the `%` wrap math
// and Escape-to-close contract used by panel and table grid.

/** Wrap-around index: ((i + delta) % len + len) % len, handles negatives. */
export function wrapIndex(index: number, length: number, delta: number): number {
	if (length === 0) return 0;
	return (index + delta + length * 100000) % length;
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
