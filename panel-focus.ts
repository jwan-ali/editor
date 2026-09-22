// Shared focus-on-open for floating panels — one home for the conditional
// contract triplicated across MenuPanel / PalettePanel / TableGrid:
// focus the given selector on open only when focus is already inside the
// panel (re-render) or the opener was keyboard-driven (trigger matches
// :focus-visible). A mouse open keeps focus on the trigger instead of
// yanking it. Returns whether focus moved. `matches()` can throw in jsdom —
// the mouse-open path keeps focus there.

export function focusPanelOnOpen(
	rootEl: HTMLElement | null,
	triggerEl: HTMLElement | null,
	selector: string
): boolean {
	if (!rootEl) return false;
	const target = rootEl.querySelector<HTMLButtonElement>(selector);
	if (!target) return false;
	if (rootEl.contains(document.activeElement)) {
		target.focus();
		return true;
	}
	try {
		if (triggerEl && triggerEl === document.activeElement && triggerEl.matches(':focus-visible')) {
			target.focus();
			return true;
		}
	} catch {
		// Mouse-open path keeps focus.
	}
	return false;
}
