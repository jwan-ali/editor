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
 * Disabled / hidden items are skipped — landing on them looks like stuck focus.
 * Exception: TipWrap's disabled-action proxy (`span.ed-tbc[tabindex="0"]`,
 * a plain focusable span exposing the tip + label — see TipWrap.svelte)
 * stays rovable. It is the keyboard path to the tip + label of an action
 * whose inner button left tab order; every other aria-disabled item still
 * skips. */
export function roveFocus(
	container: HTMLElement | null,
	selector: string,
	current: Element | null,
	dir: 1 | -1
): void {
	if (!container) return;
	const items = [...container.querySelectorAll<HTMLElement>(selector)].filter((el) => {
		if (el.hasAttribute('disabled')) return false;
		if (el.hasAttribute('hidden') || el.getAttribute('aria-hidden') === 'true') return false;
		if (isInert(el)) return false;
		if (el.getAttribute('aria-disabled') === 'true' && !isTipProxy(el)) return false;
		return true;
	});
	if (!items.length) return;
	// Resolve inner targets (lucide <svg>/paths inside a button): focus may
	// sit on a descendant, so rove from the closest matching ancestor instead
	// of restarting at first/last. `try` because `closest` is a DOM API a host
	// may be running against a partial polyfill of; a throw must not take the
	// whole keydown down.
	let resolved: Element | null = current;
	try {
		if (current instanceof Element) resolved = current.closest(selector) ?? current;
	} catch {
		resolved = current;
	}
	// `findIndex` over `===` rather than `indexOf(resolved as HTMLElement)`:
	// same result, and it drops a cast that papered over an `Element | null`
	// vs `HTMLElement[]` mismatch. Returns -1 for anything not in the list, so
	// a non-HTMLElement `resolved` (or none at all) needs no separate branch.
	const idx = resolved ? items.findIndex((el) => el === resolved) : -1;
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
	e.preventDefault();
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

/** TipWrap's disabled-action proxy (see TipWrap.svelte): a focusable span
 * wrapping a disabled button. `matches()` can throw in jsdom — the skip path
 * keeps prior behavior there. */
function isTipProxy(el: HTMLElement): boolean {
	try {
		return el.matches('.ed-tbc[tabindex="0"]');
	} catch {
		return false;
	}
}

/** True when the element sits in an `inert` subtree (e.g. the table bubble's
 * one-frame measured-hidden state): focus() is a no-op there, so roving must
 * skip it like a disabled item. `closest()` can throw in jsdom — the skip
 * path keeps prior behavior there. */
function isInert(el: HTMLElement): boolean {
	try {
		// `HTMLElement.inert` is absent from lib.dom as of TypeScript 6.0.3
		// even though every browser has shipped it — hence the intersection.
		if ((el as HTMLElement & { inert?: boolean }).inert) return true;
		return el.closest?.('[inert]') != null;
	} catch {
		return false;
	}
}

/** True when the event target is a text-entry field (input, textarea, or any
 * contenteditable flavor including `plaintext-only`). Single home for the
 * "skip while typing" guard so the panel keydown (`state/panel.svelte.ts`)
 * and the mount keydown (`mount-editor.ts`) cannot drift — the latter
 * additionally exempts the editor's own document, which it handles inline.
 *
 * Typed `EventTarget | null` rather than `Element | null` because a
 * `document`-level keydown hands the whole thing a `Document`; the body is
 * already written defensively (`?.closest?.`), so narrowing the parameter
 * only bought an unchecked cast at each call site. */
export function isTypingTarget(t: EventTarget | null): boolean {
	try {
		return (
			(t as Element | null)?.closest?.(
				'input, textarea, [contenteditable="true"], [contenteditable=""], [contenteditable="plaintext-only"]'
			) != null
		);
	} catch {
		return false;
	}
}

/** Rove selector for toolbar-style buttons: native buttons plus the TipWrap
 * disabled proxies (`span.ed-tbc[tabindex="0"]` wrapping a disabled button —
 * see TipWrap.svelte). `roveFocus` already skips disabled/hidden buttons, so
 * arrows land on the proxy span (which shows the tip on focus) instead of
 * skipping the action entirely. */
export const ROVE_BUTTON_SELECTOR = 'button, .ed-tbc[tabindex="0"]';

/** Rove selector for the selection-bubble action row: bubble buttons, the
 * link-card actions, and the same TipWrap disabled proxies. */
export const BUBBLE_ROVE_SELECTOR = '.ed-cmb, .ed-linkcard-act, .ed-tbc[tabindex="0"]';

/** The floating-panel keydown contract, shared by panel state and the
 * code-block language menu: Escape closes and refocuses the trigger, Tab
 * dismisses (the browser moves focus out), arrows rove among items,
 * Home/End jump to first/last. Not exported: nothing outside this module
 * names it — callers pass an object literal, and the two sites that could
 * have (`panel.svelte.ts`, `code-block-highlight.ts`) let inference carry the
 * shape. `Parameters<typeof handleMenuKeys>[1]` if that ever changes. */
type MenuKeysOptions = {
	/** Element the arrow roving is scoped to (null = no-op). */
	container: HTMLElement | null;
	/** Selector matching the rovable rows. */
	itemSelector: string;
	/** Close callback (Escape). */
	close: () => void;
	/** Trigger to refocus on Escape-close. */
	trigger: HTMLElement | null | undefined;
	/** Arrow axes: `vertical` (default) for menus, `both` for toolbar-style
	 * rows (bubbles) where Left/Right mirror Up/Down. */
	arrows?: 'vertical' | 'both';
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
	if (e.key === 'Home' || e.key === 'End' || e.key.startsWith('Arrow')) {
		if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return false;
	}
	if (typeof document === 'undefined') return false;
	if (e.key === 'Home' || e.key === 'End') {
		e.preventDefault();
		focusEdge(opts.container, opts.itemSelector, e.key === 'Home' ? 'first' : 'last');
		return true;
	}
	const both = opts.arrows === 'both';
	const isDown = e.key === 'ArrowDown' || (both && e.key === 'ArrowRight');
	const isUp = e.key === 'ArrowUp' || (both && e.key === 'ArrowLeft');
	if (!isDown && !isUp) return false;
	e.preventDefault();
	roveFocus(opts.container, opts.itemSelector, document.activeElement, isDown ? 1 : -1);
	return true;
}
