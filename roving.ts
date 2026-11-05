// Shared keyboard roving helpers — single source for the `%` wrap math,
// the Escape-to-close contract, and the floating-panel keydown shape used
// by panel state and the code-block language menu.

import { asElement, asNode, composedActiveElement } from './menu-dom';

/** Wrap-around index: ((i + delta) % len + len) % len, handles negatives.
 * Returns -1 when there is nothing to rove to (empty / non-finite length)
 * so callers cannot mistake it for a valid index. */
export function wrapIndex(index: number, length: number, delta: number): number {
	if (!Number.isFinite(index) || !Number.isFinite(length) || !Number.isFinite(delta)) return -1;
	if (length <= 0) return -1;
	return (((index + delta) % length) + length) % length;
}

/** The rovable items of `container`, in DOM order, with everything the user
 * cannot land on filtered out. Extracted so {@link handleMenuKeys} can ask the
 * emptiness question BEFORE deciding to consume a keystroke, and so the answer
 * is computed once per keypress instead of once to decide and again to act. */
function rovingItems(container: HTMLElement | null, selector: string): HTMLElement[] {
	if (!container) return [];
	// `hidden`, `inert` and `aria-disabled` are the three ways an item is
	// present-but-unlandable. The TipWrap proxy is the one `aria-disabled` item
	// that STAYS rovable — it is the keyboard path to the tip + label of an
	// action whose inner button left the tab order (see `isTipProxy`).
	return [...container.querySelectorAll<HTMLElement>(selector)].filter((el) => {
		if (el.hasAttribute('disabled')) return false;
		if (el.hasAttribute('hidden') || el.getAttribute('aria-hidden') === 'true') return false;
		if (isInert(el)) return false;
		if (el.getAttribute('aria-disabled') === 'true' && !isTipProxy(el)) return false;
		return true;
	});
}

/** The rovable items of a container, together with the selector they were
 * collected with. A pair rather than a bare array because both consumers need
 * the selector: `roveOrigin` resolves an inner target (a lucide `<svg>` inside a
 * button) through `closest(selector)`, and `roveFocusItems` does the same. */
type RoveSet = { items: HTMLElement[]; selector: string };

function collectRoveSet(container: HTMLElement | null, selector: string): RoveSet {
	return { items: rovingItems(container, selector), selector };
}

/** Where to rove FROM, given the already-collected set.
 *
 * Both obvious candidates are wrong in general, which is why this is a function
 * rather than an operator at the call site:
 *
 *  - `e.target` is right for a listener bound inside the same tree and WRONG at
 *    a shadow boundary, where the target is retargeted to the shadow HOST. That
 *    host is not one of `items`, so `idx` is -1 and every arrow press lands on
 *    the first (or last) item instead of advancing.
 *  - `composedActiveElement()` is right at a boundary and wrong when focus is
 *    elsewhere entirely (a keydown reaching a menu whose items are not focused),
 *    where it points at an unrelated surface.
 *
 * So the answer is whichever candidate actually IS one of the items, tested
 * against the same set the roving will act on. Order is only a tie-break:
 * `e.target` first, being the cheaper read and correct whenever it is a member.
 *
 * See docs/details/editor-keyboard.md §The origin rule.
 */
function roveOrigin(set: RoveSet, ...candidates: (Element | null)[]): Element | null {
	for (const candidate of candidates) {
		if (!candidate) continue;
		// `asElement`, not `instanceof`: these come from a `Document`-level
		// event, where `e.target` can be a Document, AND a node from another
		// document fails `instanceof` outright. A retargeted foreign host would
		// therefore be rejected here — and "not a candidate" is exactly what
		// makes `roveFocusItems` restart at the first item. See `asElement`.
		const el = asElement(candidate);
		if (!el) continue;
		if (set.items.includes(el as HTMLElement)) return el;
		try {
			const ancestor = el.closest<HTMLElement>(set.selector);
			if (ancestor && set.items.includes(ancestor)) return ancestor;
		} catch {
			// `closest` can throw under a partial DOM polyfill; the next
			// candidate is still worth trying.
		}
	}
	return null;
}

function roveFocusItems(set: RoveSet, current: Element | null, dir: 1 | -1): boolean {
	const { items } = set;
	if (!items.length) return false;
	// Resolve inner targets (lucide <svg>/paths inside a button): focus may
	// sit on a descendant, so rove from the closest matching ancestor instead
	// of restarting at first/last. `try` because `closest` is a DOM API a host
	// may be running against a partial polyfill of; a throw must not take the
	// whole keydown down.
	let resolved: Element | null = current;
	try {
		// `asElement` — a foreign-realm focus target is an Element, and
		// `instanceof` would not say so.
		const el = asElement(current);
		if (el) resolved = el.closest(set.selector) ?? el;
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
		return focusMoved(items[dir === 1 ? 0 : items.length - 1]);
	}
	const next = wrapIndex(idx, items.length, dir);
	if (next < 0) return false;
	return focusMoved(items[next]);
}

/**
 * Did focus actually MOVE?
 *
 * `focus()` is a silent no-op on an element that is not focusable (a
 * `role="button"` with no `tabindex`) or is hidden by CSS (`display:none`,
 * which neither the `hidden`/`aria-hidden` nor the `inert` filter catches).
 * So "we called `focus()`" is not "focus moved", and the difference is the
 * stuck-focus symptom the roving filter exists to prevent: the keystroke is
 * consumed, nothing moves, and the user is trapped.
 *
 * The check is the ACTIVE element after the call — the only answer that
 * describes the outcome rather than the intention.
 */
function focusMoved(target: HTMLElement | undefined): boolean {
	if (!target) return false;
	target.focus();
	const active = composedActiveElement();
	return active === target;
}

/** Rove focus among buttons matching `selector` inside `container`.
 * Disabled / hidden items are skipped — landing on them looks like stuck focus.
 * Exception: TipWrap's disabled-action proxy (`span.ed-tbc[tabindex="0"]`,
 * a plain focusable span exposing the tip + label — see TipWrap.svelte)
 * stays rovable. It is the keyboard path to the tip + label of an action
 * whose inner button left tab order; every other aria-disabled item still
 * skips.
 *
 * Returns whether focus actually MOVED. "There was nothing to rove to" is a
 * distinct answer from "moved", and the caller has to be able to tell them
 * apart: `handleMenuKeys` reports a keystroke as consumed, so returning `true`
 * for a no-op swallows the key from both the page and the editor. Both falsy
 * states reach here — a null container, and a live one whose filter matched
 * nothing (every row momentarily disabled).
 *
 * The public entry point. `handleMenuKeys` does NOT use it: it already holds
 * the collected set (it needs the emptiness answer before deciding to consume),
 * and calling this would query the DOM a second time per keypress. */
export function roveFocus(
	container: HTMLElement | null,
	selector: string,
	current: Element | null,
	dir: 1 | -1
): boolean {
	return roveFocusItems(collectRoveSet(container, selector), current, dir);
}

/** {@link roveFocus} for a caller that already has the set — `Toolbar`'s own
 * arrow handler, so the origin rule and the item filter cannot drift apart
 * between the two surfaces. */
export function roveButtonsFromEvent(
	container: HTMLElement,
	selector: string,
	e: KeyboardEvent,
	dir: 1 | -1
): boolean {
	const set = collectRoveSet(container, selector);
	if (!set.items.length) return false;
	return roveFocusItems(
		set,
		roveOrigin(set, e.target as Element | null, composedActiveElement()),
		dir
	);
}

/**
 * Is this keystroke part of an IME composition rather than a command?
 *
 * During composition the browser reports `keydown` for every keystroke the
 * user makes, and two of the keys this module acts on belong to the input
 * method, not to it: `Escape` cancels the candidate window in most IMEs, and
 * `Tab` cycles candidates in several. Treating either as "dismiss the surface"
 * throws away a half-typed word — and `handleEscape`'s `preventDefault` is
 * worse still, because it cancels the composition in the field being typed in.
 *
 * ProseMirror is not a net for this: its own `editHandlers.keydown` opens with
 * `inOrNearComposition(view)`, which is why the slash palette is already safe.
 * These are raw DOM listeners, so the module needs its own answer — one, here,
 * rather than a copy per handler (the file's own rule: "a seam its own callers
 * duplicate is not a seam"). See docs/details/editor-keyboard.md.
 */
export function isComposing(e: KeyboardEvent): boolean {
	return e.isComposing === true;
}

export function handleEscape(
	e: KeyboardEvent,
	close: () => void,
	trigger: HTMLElement | null | undefined
): boolean {
	if (e.key !== 'Escape') return false;
	// The IME owns Escape while it is composing (see {@link isComposing}), and
	// swallowing it here would both close the surface AND cancel the user's
	// composition.
	if (isComposing(e)) return false;
	e.preventDefault();
	close();
	trigger?.focus();
	return true;
}

/**
 * Escape and Tab — the two keys that close a floating surface no matter what has
 * focus INSIDE it. Split out of {@link handleMenuKeys} because every caller put
 * something above them, and the two things callers put there both swallowed them:
 *
 * - `handleBubbleKeys` and the panel slot both open with an `isTypingTarget`
 *   guard, because arrows must not be hijacked inside a text field. That guard
 *   also sat above Tab, so tabbing out of a bubble's link form left focus
 *   somewhere unknown on the page with the `role="dialog"` bubble still mounted
 *   — the blur-close is exempted while `contextLinkOpen` is true, so nothing
 *   closed it and nothing reclaimed the caret.
 * - Neither guard is about DISMISSAL. The arrows are what they were protecting;
 *   Escape and Tab were collateral.
 *
 * Extracted rather than reordered at each site because "these two keys always
 * act" is a POLICY, and a policy spelled at three sites is one site away from
 * disagreeing with the other two. See docs/details/editor-keyboard.md.
 */
export function handleDismissKeys(
	e: KeyboardEvent,
	close: () => void,
	trigger: HTMLElement | null | undefined = null
): boolean {
	if (handleEscape(e, close, trigger)) return true;
	// Tab (including Shift+Tab) dismisses WITHOUT preventDefault: the browser
	// moves focus out naturally (trapping Tab would break keyboard flow). The slot
	// is already cleared, so no return-focus is needed — unlike Escape.
	// Composition is exempt for the same reason Escape is: Tab cycles IME
	// candidates in several input methods, and closing the surface abandons the
	// word being typed.
	if (e.key === 'Tab' && !isComposing(e)) {
		close();
		return true;
	}
	return false;
}

/** Focus the first/last rovable item (Home/End). Shared so every floating
 * surface jumps identically; skips disabled/hidden via `roveFocus`.
 * Returns whether focus moved — see `roveFocus`. */
export function focusEdge(
	container: HTMLElement | null,
	selector: string,
	edge: 'first' | 'last'
): boolean {
	// From nowhere, dir 1 lands first and dir -1 lands last — reuse it.
	return roveFocus(container, selector, null, edge === 'first' ? 1 : -1);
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
		// FAIL CLOSED, unlike {@link isTypingTarget} below and unlike
		// `isTypingTarget`'s other sibling: returning `false` here makes the
		// filter do precisely the thing it exists to prevent — `focus()` on an
		// inert element is a silent no-op, so the arrow "moves" focus and focus
		// stays put, which is the stuck-focus symptom the whole filter was
		// written for. Skipping the item is the safe degradation.
		return true;
	}
}

/** Native form fields — the half of the typing guard that never has an
 * editable-flavor ambiguity, so a caller can test it on its own. */
export const TEXT_FIELD_SELECTOR = 'input, textarea';

/** Every contenteditable flavor the typing guard must recognise, including
 * `plaintext-only`. Exported because `mount-editor.ts` needs the flavor list
 * SEPARATELY from the field list: its own document is contenteditable too, and
 * it exempts that one while still deferring to a foreign editable (another
 * editor's surface, a host field). The list itself stays single-sourced here,
 * which is what the two call sites hand-copying past needed. */
export const CONTENTEDITABLE_SELECTOR =
	'[contenteditable="true"], [contenteditable=""], [contenteditable="plaintext-only"]';

const TYPING_TARGET_SELECTOR = `${TEXT_FIELD_SELECTOR}, ${CONTENTEDITABLE_SELECTOR}`;

/** True when the event target is a text-entry field (input, textarea, or any
 * contenteditable flavor including `plaintext-only`). Single home for the
 * "skip while typing" guard so the panel keydown (`state/panel.svelte.ts`)
 * and the mount keydown (`mount-editor.ts`) cannot drift — the latter
 * additionally exempts the editor's own document, which it handles inline
 * (see `CONTENTEDITABLE_SELECTOR`).
 *
 * Typed `EventTarget | null` rather than `Element | null` because a
 * `document`-level keydown hands the whole thing a `Document`; the body is
 * already written defensively (`?.closest?.`), so narrowing the parameter
 * only bought an unchecked cast at each call site. */
export function isTypingTarget(t: EventTarget | null): boolean {
	try {
		return (t as Element | null)?.closest?.(TYPING_TARGET_SELECTOR) != null;
	} catch {
		// `closest` can throw under a partial DOM polyfill. This one fails OPEN,
		// unlike `isInert` below: a target we cannot read is not a typing target,
		// so the guard does not suppress the arrows.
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

/** Rove selector for the bubble's link PREVIEW CARD, which is a different
 * surface from the action row: its first child is the link itself.
 *
 * `BUBBLE_ROVE_SELECTOR` covers `.ed-linkcard-act` but not the `a`, so arrows
 * walk the action buttons and skip the URL entirely — the one thing the card
 * exists to show, and the "test before applying" affordance. Tab-in alone
 * cannot reach it either: `handleMenuKeys` closes the surface on Tab.
 *
 * This is a per-surface selector rather than an addition to
 * `BUBBLE_ROVE_SELECTOR` because that one is shared with the two action
 * toolbars, where there is no link and must be none. It stays a SELECTOR
 * (roving the card's children) rather than dropping the card out of roving
 * entirely: the card is `role="dialog"` because a toolbar's
 * `aria-orientation`/child-management model is the wrong one for a surface that
 * leads with a link, not because arrow keys should be dead inside it. */
export const BUBBLE_CARD_ROVE_SELECTOR =
	'.ed-linkcard a[href], .ed-linkcard-act, .ed-tbc[tabindex="0"]';

/**
 * Is this a navigation key that a floating surface should rove on?
 *
 * ONE predicate, shared by `handleMenuKeys` below, the toolbar's own keydown
 * (`Toolbar.svelte`) and the table grid's (`tableGridKeys`, which needs its own
 * clamped grid math and so cannot call `handleMenuKeys` but must still honour
 * the same key set and the same modifier exemption).
 *
 * Two rules in one predicate, because they are always wanted together: the key
 * must be a roving key, AND it must carry no modifier. A modified navigation
 * key belongs to the browser or the OS (Cmd+Arrow = scroll, Alt+Arrow =
 * word-jump, Shift+Arrow = selection extension, Ctrl+Home = document start) and
 * must pass through untouched. Note `ArrowUp`/`ArrowDown`/`ArrowLeft`/
 * `ArrowRight` is the form to use, NOT `e.key.startsWith('Arrow')` for the
 * modifier test alone — the prefix form is used below only to keep the key
 * test in one expression. See docs/details/editor-keyboard.md.
 */
export function isRovingNavKey(e: KeyboardEvent): boolean {
	if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return false;
	return isNavKey(e);
}

/**
 * The KEY half of {@link isRovingNavKey}, with no modifier test.
 *
 * A caller that wants the same key set but its own modifier handling needs
 * this one, and two of the three `isRovingNavKey` consumers do exactly that —
 * they pre-guard with the key test and then call the predicate. That is only
 * safe while the key set lives in one definition: a new navigation key added to
 * `isRovingNavKey` alone would reach the toolbar (which has no pre-guard) and be
 * silently dropped by the other two.
 */
export function isNavKey(e: KeyboardEvent): boolean {
	return e.key === 'Home' || e.key === 'End' || isArrowKey(e);
}

/**
 * Is this an ARROW key?
 *
 * ONE spelling of the prefix, because the key set above is the module's one
 * definition of "the navigation keys" — and a second `startsWith('Arrow')` a
 * hundred lines below it is a second definition that a new arrow key could
 * miss. (The fence on the spelling could only see the FILE, not the two
 * occurrences inside it.)
 *
 * MODULE-PRIVATE: `isNavKey` is the seam's answer to "is this a navigation
 * key", and it covers the arrows — a host needs that, not the narrower half.
 */
function isArrowKey(e: KeyboardEvent): boolean {
	return e.key.startsWith('Arrow');
}

/** The floating-panel keydown contract, shared by panel state and the
 * code-block language menu: Escape closes and refocuses the trigger, Tab
 * dismisses (the browser moves focus out), arrows rove among items,
 * Home/End jump to first/last. Browser-only in the ROVING paths: the Escape
 * and Tab branches act without touching a document global, and the roving paths
 * resolve their element through `composedActiveElement()`, which is itself
 * SSR-guarded. The body does not read `document.activeElement` — it roves from
 * `e.target` and falls back to the composed read, so a host bound at a shadow
 * boundary still works. A null `container` means the ROVING keys are not
 * consumed (see the guard in the body); Escape and Tab still are.
 *
 * `MenuKeysOptions` is not exported: nothing outside this module names it —
 * callers pass an object literal, and the two sites that could have
 * (`panel.svelte.ts`, `code-block-highlight.ts`) let inference carry the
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
	/** Arrow axes: `vertical` (default) for menus, `both` for a row that is
	 * genuinely two-dimensional (bubbles), `horizontal` for a single horizontal
	 * rail — a `role="toolbar"` with `aria-orientation="horizontal"`.
	 *
	 * `horizontal` exists because the axis a surface CONSUMES and the axis it
	 * DECLARES have to be the same one. A horizontal toolbar that consumed
	 * ArrowUp/ArrowDown would take page scrolling away from a keyboard user with
	 * focus inside it — and would be lying to assistive tech, which was told the
	 * movement axis is horizontal. */
	arrows?: 'vertical' | 'both' | 'horizontal';
};

/** What the ROVING half needs once the dismissal keys are answered: `close` and
 * `trigger` belong to Escape/Tab and to nothing below them. */
type RoveKeysOptions = Pick<MenuKeysOptions, 'container' | 'itemSelector' | 'arrows'>;

/**
 * The ONE place a key is mapped to a roving direction, so the axis a surface
 * declares and the arrows it consumes cannot drift apart — and so a fourth
 * surface cannot hand-roll the mapping a third time.
 *
 * `null` means "this key is not a roving arrow for that axis" and the caller
 * must NOT consume it — that is the whole point of the return type.
 */
export function arrowAxis(
	e: KeyboardEvent,
	arrows: 'vertical' | 'both' | 'horizontal' = 'vertical'
): 1 | -1 | null {
	const both = arrows === 'both';
	if (arrows === 'horizontal') {
		if (e.key === 'ArrowRight') return 1;
		if (e.key === 'ArrowLeft') return -1;
		return null;
	}
	if (e.key === 'ArrowDown' || (both && e.key === 'ArrowRight')) return 1;
	if (e.key === 'ArrowUp' || (both && e.key === 'ArrowLeft')) return -1;
	return null;
}

/** Shared keydown handler for floating menus. Returns true when the event
 * was consumed (Escape, Tab, or arrow), so callers can early-out. Browser-only
 * in the ROVING paths: the Escape and Tab branches above act without touching a
 * document global, and the roving paths read their origin through
 * `composedActiveElement()`, which is itself SSR-guarded. **The body does not
 * read `document.activeElement`** — it roves from `e.target` and
 * only falls back to the composed read.
 *
 * Tab (including Shift+Tab) dismisses WITHOUT preventDefault: the browser moves
 * focus out naturally (trapping Tab would break keyboard flow). The slot is already
 * cleared, so no return-focus is needed — unlike Escape, which refocuses
 * the trigger. */
export function handleMenuKeys(e: KeyboardEvent, opts: MenuKeysOptions): boolean {
	if (handleDismissKeys(e, opts.close, opts.trigger)) return true;
	return roveMenuKeys(e, opts);
}

/**
 * The ROVING half of {@link handleMenuKeys}, split out so a caller that already
 * ran the dismissal does not run it twice.
 *
 * `handleBubbleKeys` is that caller: it has to know whether the key was Escape
 * (only Escape reclaims the caret), and it sits above the typing guard, so it
 * owns its own dismissal arm. Handing the event on to `handleMenuKeys` paid for
 * a second `handleDismissKeys` — two `isComposing` reads and four key compares —
 * on every hover-bubble keystroke, and left "dismissal happens exactly once" as
 * a fact about two functions' internals instead of about the call graph.
 */
function roveMenuKeys(e: KeyboardEvent, opts: RoveKeysOptions): boolean {
	if (isNavKey(e) && !isRovingNavKey(e)) return false;
	if (typeof document === 'undefined') return false;
	// Nothing to rove to ⇒ nothing consumed. A handler that consumes a key must
	// have consumed it, and a roving key is only consumed when there is
	// something to rove to — so BOTH falsy states are checked here, and they are
	// different: a null container (the panel slot can name a menu whose
	// `openPanelEl` has not been bound yet, or was just released by a displaced
	// panel's unmount mid-dispatch) and a LIVE container whose filter matched
	// nothing (every row momentarily disabled). `preventDefault()` plus
	// `return true` in the second case swallowed the keystroke from the page AND
	// the editor.
	//
	// Checking up front also collects the items ONCE per keypress: the set below
	// is what both the emptiness decision and the roving act on.
	//
	// Escape and Tab are deliberately ABOVE this guard: both close the surface,
	// and both still work with a null container, so they must not be refused.
	// The AXIS test first, and the ordering is the point: on a `'vertical'`
	// surface, ArrowLeft/ArrowRight are not this widget's keys, and collecting the
	// whole rovable set for them — a `querySelectorAll`, an a4-predicate `filter`
	// and an array spread, per keystroke — pays for a set that is then discarded
	// three lines below. The mirror of the guard `handleMenuKeys` already has for
	// the null container: "a keydown handler that swallows a key it did not act on
	// takes it away from the browser", and a keydown that pays for work it never
	// uses is the same waste from the other side.
	//
	// `Home`/`End` stay BELOW the collection because they genuinely act on the set
	// (and on its emptiness — an empty surface must not preventDefault them).
	const isArrow = isArrowKey(e);
	const dir = isArrow ? arrowAxis(e, opts.arrows) : null;
	if (isArrow && dir === null) return false;
	const set = collectRoveSet(opts.container ?? null, opts.itemSelector);
	if (!set.items.length) return false;
	if (e.key === 'Home' || e.key === 'End') {
		e.preventDefault();
		roveFocusItems(set, null, e.key === 'Home' ? 1 : -1);
		return true;
	}
	if (dir === null) return false;
	e.preventDefault();
	// The origin is whichever candidate is actually one of the collected items —
	// see `roveOrigin`.
	roveFocusItems(set, roveOrigin(set, e.target as Element | null, composedActiveElement()), dir);
	return true;
}

/**
 * `handleBubbleKeys`' options, NAMED because two things outside this file
 * already need the shape: `BubbleShell` types its `keys` prop with it and
 * derives its `arrows` literal from it. `Parameters<typeof
 * handleBubbleKeys>[1]` was that spelling, and it worked — but it read as type
 * gymnastics for a shape that has a name, and it invited the comment in
 * `BubbleShell` that claimed this interface was deliberately withheld.
 * `MenuKeysOptions` above is the deliberate refusal, and for a different
 * reason: nothing outside this module names it at all. The two decisions are
 * not the same one.
 */
export type BubbleKeysOptions = {
	container: HTMLElement | null;
	close: () => void;
	focusDocument: () => void;
	/**
	 * Rove selector override, for a bubble surface that is not the plain
	 * action row. The link preview card passes {@link BUBBLE_CARD_ROVE_SELECTOR}
	 * so arrows reach the URL it leads with; the action row takes the default.
	 */
	itemSelector?: string;
	/**
	 * Which arrows this surface CONSUMES. `docs/details/editor-keyboard.md`
	 * states the rule as a section heading — "the axis a surface CONSUMES is
	 * the axis it DECLARES" — and records the toolbar shipping exactly this
	 * defect (all four arrows consumed, `aria-orientation="horizontal"`
	 * declared) as the worked example that produced the fix there.
	 *
	 * **Callers should derive it rather than pass it.** `BubbleShell` computes
	 * it from its own `orientation` prop, so the markup and the handler cannot
	 * disagree; `Toolbar.svelte` does the same with `TOOLBAR_ARROWS`. A
	 * hand-passed literal is a second spelling of a fact the surface already
	 * states in its ARIA.
	 */
	arrows?: 'vertical' | 'both' | 'horizontal';
};

/**
 * The bubble variant of {@link handleMenuKeys}: the same contract, plus the
 * typing guard, plus a refocus of the DOCUMENT on Escape.
 *
 * A bubble has no trigger to send focus back to, so `handleMenuKeys` gets
 * `trigger: null` and the caller has to reclaim the caret itself. Both bubbles
 * (the selection bubble in `ContextBubble.svelte` and the table-handle bubble
 * in `TableHandles.svelte`) carried that same ten-line wrapper — the Escape
 * capture, the `BUBBLE_ROVE_SELECTOR`/`arrows: 'both'` pair — so a change to
 * the contract had to land in two files and could land in one.
 *
 * The Escape reclaim lives in the DISMISS arm below and nowhere else, because
 * reaching the roving dispatch means the key was neither Escape nor Tab.
 */
export function handleBubbleKeys(e: KeyboardEvent, opts: BubbleKeysOptions): boolean {
	// Dismissal FIRST, above the typing guard. The guard is about ARROWS — they
	// must not be hijacked inside a text field — and it must stay BELOW the
	// dismissal keys, or Tab out of the bubble's link form (URL, display text,
	// alt) is consumed by nothing at all: focus leaves the `role="dialog"` with
	// no dismiss and no reclaim, and the blur-close is exempted while the form is
	// open, so the bubble stays up describing a selection the user has left.
	const wasEscape = e.key === 'Escape';
	if (handleDismissKeys(e, opts.close, null)) {
		// Escape reclaims the caret; Tab does not, because the browser is already
		// moving focus somewhere else and yanking it back would trap the user. That
		// asymmetry is the whole reason this arm reads `wasEscape` rather than
		// just refocusing on every dismissal.
		if (wasEscape) opts.focusDocument();
		return true;
	}
	if (isTypingTarget(e.target)) return false;
	// NO null-container guard here, deliberately. `handleMenuKeys` documents that
	// Escape and Tab sit ABOVE its own container check because "both close the
	// surface, and both still work with a null container, so they must not be
	// refused" — and a guard at this level sits above the call, so it refused both.
	// With a null container the user pressed Escape, the bubble did not close, and
	// `focusDocument` never reclaimed the caret. The guard was also redundant:
	// nothing below reads `container` except `handleMenuKeys`, which already
	// returns false for the roving keys on a null container.
	// The ROVING half, not `handleMenuKeys`: the dismissal arm above has already
	// answered Escape and Tab, and re-entering the full contract would evaluate
	// `handleDismissKeys` a second time for every key that reached here — which
	// is every key that was not a dismissal.
	const consumed = roveMenuKeys(e, {
		container: opts.container,
		itemSelector: opts.itemSelector ?? BUBBLE_ROVE_SELECTOR,
		// `both` remains the DEFAULT, because a bubble caller that does not think
		// about its axis is more likely to be a two-dimensional surface than a
		// strictly-horizontal one. What stops the mistake is that no shipped caller
		// passes nothing on purpose: `BubbleShell` derives it from `orientation`
		// (see the option's docstring), and `ContextBubble` states `'both'
		// explicitly for the link preview card, the one bubble surface that really
		// stacks.
		arrows: opts.arrows ?? 'both'
	});
	// No Escape refocus here — see the docstring. Reaching this line means
	// `handleDismissKeys` said no, which means the key was neither Escape nor
	// Tab, so there is nothing to reclaim and nothing to ask about.
	return consumed;
}

/**
 * A `focusout` handler that clears a "focus is inside me" latch, and nothing
 * else. One implementation for both bubbles, whose close paths gate their
 * `deferDocumentRefocus` reclaim on it — so a divergence means a closed bubble
 * that either steals the caret back or strands it on `<body>`.
 *
 * `contains` is passed rather than an element because the two callers hold
 * different things: the selection bubble binds its container through the store
 * (a two-way `bind:`), the table handles hold a module-scope local.
 *
 * **The test is `relatedTarget`, and the event's own target cannot answer it.**
 * This handler is bound ON the container, so a `focusout` only reaches it
 * bubbling from a descendant — which makes the target a descendant by
 * construction, so any test on it is `true` for every event that can arrive
 * here and `setFocused(false)` is unreachable. `relatedTarget` is where focus
 * moved TO, the one thing that distinguishes "roving to the next button" from
 * "focus genuinely left the bubble"; a `null` one is a real departure and
 * clears, which is why it is tested for containment rather than used as the
 * value. Composed, not `document.activeElement`, for the reason every other
 * focus read in the module is: inside a shadow root the ambient read is the
 * shadow HOST, which the container never contains.
 *
 * Usage: `onfocusout={bubbleFocusLatch(() => bubble.contextMenuEl, (v) => (bubble.bubbleFocused = v))}`
 */
export function bubbleFocusLatch(
	getContainer: () => HTMLElement | null,
	setFocused: (focused: boolean) => void
): (e: FocusEvent) => void {
	return (e: FocusEvent) => {
		const next = e.relatedTarget;
		// `asNode`, not `instanceof Node` — the reason `eventInsideContainer`
		// gives, and here the cost of getting it wrong is concrete: a `relatedTarget`
		// from another document FAILS `instanceof`, so the latch treated "focus
		// moved to a node inside this bubble" as "focus left the bubble" and
		// cleared it every time.
		const node = asNode(next);
		if (node && getContainer()?.contains(node)) return;
		setFocused(false);
	};
}

/**
 * The latch's OTHER half: the handler for a focus that landed ON the bubble.
 *
 * `bubbleFocusLatch` above is the half with the real logic, and sharing only
 * that half is the split that lets the setting half be written out by hand at
 * each site. A latch with one half shared and one half duplicated is the
 * module's own recurring shape: the copy is the half that cannot fail on its
 * own, so a rename or a rule change reaches one surface and not the other, with
 * nothing to notice.
 *
 * It stays this small on purpose. `BubbleShell` takes both halves as CALLBACKS
 * (its own docstring records that the setting half and the reading half arrive
 * by different routes), so what a caller needs here is a handler, not a value.
 *
 * Usage: `onfocus={bubbleFocusIn((v) => (bubble.bubbleFocused = v))}`
 */
export function bubbleFocusIn(setFocused: (focused: boolean) => void): () => void {
	return () => setFocused(true);
}

/**
 * BOTH halves, as the pair a caller actually wants.
 *
 * `bubbleFocusIn` and `bubbleFocusLatch` above are two independent halves, and
 * every bubble composes them by hand in three lines — so `getContainer` gets
 * spelled two ways (a store field vs a component-local `$state`) and nothing
 * stops a third surface writing the inline
 * `onfocus={bubbleFocusIn((v) => (bubbleFocused = v))}` that both callers'
 * comments name as the thing this replaced. A seam its callers duplicate is not
 * a seam; this is the composition.
 *
 * Returned as a PAIR from one call, so `getContainer` and `setFocused` are
 * spelled once and both bubbles bind the pair as `BubbleShell`'s
 * `onfocus`/`onfocusout` props without re-spelling either. Not a stability
 * requirement: Svelte attaches a handler once per element and calls the current
 * function at dispatch, so a fresh closure per render would not re-wrap the DOM
 * listener — an earlier revision of these comments claimed it did.
 *
 * `getContainer` is a GETTER because the two callers hold different things —
 * `ContextBubble` reads the store field, `TableHandles` a local `$state` — and
 * taking the element would freeze whichever was read first.
 */
export function bubbleFocusLatchPair(
	getContainer: () => HTMLElement | null,
	setFocused: (focused: boolean) => void
): { onFocusIn: () => void; onFocusOut: (e: FocusEvent) => void } {
	return {
		onFocusIn: bubbleFocusIn(setFocused),
		onFocusOut: bubbleFocusLatch(getContainer, setFocused)
	};
}
