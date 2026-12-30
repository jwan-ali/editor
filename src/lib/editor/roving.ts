// Keyboard roving for every floating surface: the wrap maths, the dismissal keys and the arrow
// keys.

import { claimEscape } from "@ja/ui";
import { asElement, asNode, composedActiveElement, isContainingShadowHost } from "./menu-dom.js";

/** `(index + delta)` wrapped into `length`; -1 when there is nothing to rove to. */
export function wrapIndex(index: number, length: number, delta: number): number {
  if (!Number.isFinite(index) || !Number.isFinite(length) || !Number.isFinite(delta)) return -1;
  if (length <= 0) return -1;
  return (((index + delta) % length) + length) % length;
}

/** The items of `container` the user can land on, in DOM order. */
function rovingItems(container: HTMLElement | null, selector: string): HTMLElement[] {
  if (!container) return [];
  // The TipWrap proxy is the one `aria-disabled` item that stays: it is the keyboard's way to the
  // tip of a disabled button (see `isTipProxy`).
  return [...container.querySelectorAll<HTMLElement>(selector)].filter((el) => {
    if (el.hasAttribute("disabled")) return false;
    if (el.hasAttribute("hidden") || el.getAttribute("aria-hidden") === "true") return false;
    if (isInert(el)) return false;
    if (el.getAttribute("aria-disabled") === "true" && !isTipProxy(el)) return false;
    return true;
  });
}

/** The items, with the selector that resolves a target inside one of them. */
type RoveSet = { items: HTMLElement[]; selector: string };

function collectRoveSet(container: HTMLElement | null, selector: string): RoveSet {
  return { items: rovingItems(container, selector), selector };
}

/**
 * Where to rove FROM: the first candidate that IS one of the items. `e.target` is the shadow HOST
 * at a shadow boundary, and `composedActiveElement()` can point at an unrelated surface, so neither
 * is right by itself. See docs/details/editor-keyboard.md §The origin rule.
 */
function roveOrigin(set: RoveSet, ...candidates: (EventTarget | null)[]): Element | null {
  for (const candidate of candidates) {
    if (!candidate) continue;
    // Not `instanceof`: the target can be a Document, or belong to another document.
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
  // Focus may sit on something inside the item, such as an icon. `closest` can throw under a
  // partial polyfill.
  let resolved: Element | null = current;
  try {
    // `asElement` — a foreign-realm focus target is an Element, and
    // `instanceof` would not say so.
    const el = asElement(current);
    if (el) resolved = el.closest(set.selector) ?? el;
  } catch {
    resolved = current;
  }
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
 * Did focus actually MOVE? `focus()` does nothing on an unfocusable or CSS-hidden element, and a
 * key consumed for it would be a dead key.
 */
function focusMoved(target: HTMLElement | undefined): boolean {
  if (!target) return false;
  target.focus();
  const active = composedActiveElement();
  return active === target;
}

/**
 * Move focus among the items of `container` that match `selector`. Returns whether it moved,
 * because a caller must not consume a key that did nothing.
 */
export function roveFocus(
  container: HTMLElement | null,
  selector: string,
  current: Element | null,
  dir: 1 | -1,
): boolean {
  return roveFocusItems(collectRoveSet(container, selector), current, dir);
}

/** {@link roveFocus} from a key event, with the origin rule applied. */
export function roveButtonsFromEvent(
  container: HTMLElement,
  selector: string,
  e: KeyboardEvent,
  dir: 1 | -1,
): boolean {
  const set = collectRoveSet(container, selector);
  if (!set.items.length) return false;
  return roveFocusItems(set, roveOrigin(set, e.target, composedActiveElement()), dir);
}

/**
 * Is this keystroke part of an IME composition? Escape cancels the candidate window and Tab cycles
 * candidates, so neither may dismiss a surface then. See docs/details/editor-keyboard.md.
 */
export function isComposing(e: KeyboardEvent): boolean {
  return e.isComposing === true;
}

export function handleEscape(
  e: KeyboardEvent,
  close: () => void,
  trigger: HTMLElement | null | undefined,
): boolean {
  if (e.key !== "Escape") return false;
  // The IME's own Escape.
  if (isComposing(e)) return false;
  e.preventDefault();
  claimEscape(e);
  close();
  trigger?.focus();
  return true;
}

/**
 * Escape and Tab close a floating surface whatever has the focus inside it, so callers run this
 * ABOVE their typing and container guards. See docs/details/editor-keyboard.md.
 */
export function handleDismissKeys(
  e: KeyboardEvent,
  close: () => void,
  trigger: HTMLElement | null | undefined = null,
): boolean {
  if (handleEscape(e, close, trigger)) return true;
  // No `preventDefault`: the browser moves the focus on, so none is handed back.
  if (e.key === "Tab" && !isComposing(e)) {
    close();
    return true;
  }
  return false;
}

/** Focus the first or last item (Home/End). Returns whether focus moved. */
export function focusEdge(
  container: HTMLElement | null,
  selector: string,
  edge: "first" | "last",
): boolean {
  // From nowhere, dir 1 lands first and dir -1 lands last — reuse it.
  return roveFocus(container, selector, null, edge === "first" ? 1 : -1);
}

/** TipWrap's focusable span around a disabled button. `matches()` can throw in jsdom. */
function isTipProxy(el: HTMLElement): boolean {
  try {
    return el.matches(".ed-tbc[tabindex]");
  } catch {
    return false;
  }
}

/** In an `inert` subtree, such as the table bubble's hidden first frame, `focus()` does nothing. */
function isInert(el: HTMLElement): boolean {
  try {
    // `HTMLElement.inert` is absent from lib.dom as of TypeScript 6.0.3
    // even though every browser has shipped it — hence the intersection.
    if ((el as HTMLElement & { inert?: boolean }).inert) return true;
    return el.closest?.("[inert]") != null;
  } catch {
    // Fails CLOSED, unlike {@link isTypingTarget}: an item skipped is better than a focus that gets
    // stuck.
    return true;
  }
}

/** Native form fields — the half of the typing guard that never has an
 * editable-flavor ambiguity, so a caller can test it on its own. */
export const TEXT_FIELD_SELECTOR = "input, textarea";

/**
 * Every contenteditable flavour. Exported because `mount-keyboard.ts` exempts its own document and
 * still defers to a foreign one.
 */
export const CONTENTEDITABLE_SELECTOR =
  '[contenteditable="true"], [contenteditable=""], [contenteditable="plaintext-only"]';

const TYPING_TARGET_SELECTOR = `${TEXT_FIELD_SELECTOR}, ${CONTENTEDITABLE_SELECTOR}`;

/** A text field or anything contenteditable: where the arrow keys belong to the text. */
export function isTypingTarget(t: EventTarget | null): boolean {
  try {
    return (t as Element | null)?.closest?.(TYPING_TARGET_SELECTOR) != null;
  } catch {
    // Fails OPEN, unlike {@link isInert}: a target that cannot be read is not a text field.
    return false;
  }
}

/** The buttons of a toolbar, and the TipWrap proxies of its disabled ones. */
export const ROVE_BUTTON_SELECTOR = "button, .ed-tbc[tabindex]";

/** Rove selector for the selection-bubble action row: bubble buttons, the
 * link-card actions, and the same TipWrap disabled proxies. */
export const BUBBLE_ROVE_SELECTOR = '.ed-cmb, .ed-linkcard-act, .ed-tbc[tabindex="0"]';

/**
 * The link preview card, whose first item is the link itself: `BUBBLE_ROVE_SELECTOR` would skip the
 * URL the card exists to show, and Tab closes the surface.
 */
export const BUBBLE_CARD_ROVE_SELECTOR =
  '.ed-linkcard a[href], .ed-linkcard-act, .ed-tbc[tabindex="0"]';

/**
 * A navigation key WITHOUT a modifier. Cmd+Arrow scrolls, Alt+Arrow jumps a word and Shift+Arrow
 * extends a selection, so those pass through. See docs/details/editor-keyboard.md.
 */
export function isRovingNavKey(e: KeyboardEvent): boolean {
  if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return false;
  return isNavKey(e);
}

/**
 * The key half of {@link isRovingNavKey}: the one definition of the set, for a caller that treats
 * modifiers itself.
 */
export function isNavKey(e: KeyboardEvent): boolean {
  return e.key === "Home" || e.key === "End" || isArrowKey(e);
}

function isArrowKey(e: KeyboardEvent): boolean {
  return e.key.startsWith("Arrow");
}

/**
 * The keys of a floating menu: Escape closes and refocuses the trigger, Tab closes, arrows rove,
 * Home/End jump. A null `container` leaves only the roving keys unconsumed.
 */
type MenuKeysOptions = {
  /** Element the arrow roving is scoped to (null = no-op). */
  container: HTMLElement | null;
  /** Selector matching the rovable rows. */
  itemSelector: string;
  /** Close callback (Escape). */
  close: () => void;
  /** Trigger to refocus on Escape-close. */
  trigger: HTMLElement | null | undefined;
  /**
   * `vertical` for a menu (the default), `horizontal` for a toolbar, `both` for a two-dimensional
   * surface. It has to be the axis the surface DECLARES: a horizontal toolbar that took ArrowUp and
   * ArrowDown would take scrolling away from a keyboard user.
   */
  arrows?: "vertical" | "both" | "horizontal";
};

/** What the ROVING half needs once the dismissal keys are answered: `close` and
 * `trigger` belong to Escape/Tab and to nothing below them. */
type RoveKeysOptions = Pick<MenuKeysOptions, "container" | "itemSelector" | "arrows">;

/**
 * The one mapping of a key to a direction. `null` is not a roving key on that axis, and the caller
 * must NOT consume it.
 */
export function arrowAxis(
  e: KeyboardEvent,
  arrows: "vertical" | "both" | "horizontal" = "vertical",
): 1 | -1 | null {
  const both = arrows === "both";
  if (arrows === "horizontal") {
    if (e.key === "ArrowRight") return 1;
    if (e.key === "ArrowLeft") return -1;
    return null;
  }
  if (e.key === "ArrowDown" || (both && e.key === "ArrowRight")) return 1;
  if (e.key === "ArrowUp" || (both && e.key === "ArrowLeft")) return -1;
  return null;
}

/** The keydown handler of a floating menu. Returns whether the event was consumed. */
export function handleMenuKeys(e: KeyboardEvent, opts: MenuKeysOptions): boolean {
  if (handleDismissKeys(e, opts.close, opts.trigger)) return true;
  return roveMenuKeys(e, opts);
}

/** The roving half of {@link handleMenuKeys}, for a caller that has already handled dismissal. */
function roveMenuKeys(e: KeyboardEvent, opts: RoveKeysOptions): boolean {
  if (isNavKey(e) && !isRovingNavKey(e)) return false;
  if (typeof document === "undefined") return false;
  // A key is consumed only when there is something to rove to: `container` can be null while a
  // panel is being replaced, and a live one can have every row disabled. The axis comes first, so
  // that a key of the other axis costs no DOM query.
  const isArrow = isArrowKey(e);
  const dir = isArrow ? arrowAxis(e, opts.arrows) : null;
  if (isArrow && dir === null) return false;
  const set = collectRoveSet(opts.container ?? null, opts.itemSelector);
  if (!set.items.length) return false;
  // Moved first and consumed after, for the same reason: a collected row can still refuse the
  // focus.
  let moved: boolean;
  if (e.key === "Home" || e.key === "End") {
    moved = roveFocusItems(set, null, e.key === "Home" ? 1 : -1);
  } else if (dir === null) {
    return false;
  } else {
    // The origin is whichever candidate is actually one of the collected
    // items — see `roveOrigin`.
    moved = roveFocusItems(set, roveOrigin(set, e.target, composedActiveElement()), dir);
  }
  if (!moved) return false;
  e.preventDefault();
  return true;
}

/** {@link handleBubbleKeys}' options. `BubbleShell` types its `keys` prop with them. */
export type BubbleKeysOptions = {
  container: HTMLElement | null;
  close: () => void;
  focusDocument: () => void;
  /** For a surface that is not the plain action row, such as the link card. */
  itemSelector?: string;
  /**
   * Which arrows this surface consumes. Derive it from the declared orientation, as `BubbleShell`
   * and `Toolbar` do, instead of writing it again.
   */
  arrows?: "vertical" | "both" | "horizontal";
  /** A dialog surface: Tab moves among its controls. Set by `BubbleShell`. */
  nativeTab?: boolean;
};

/**
 * {@link handleMenuKeys} for a bubble: arrows in a text field stay the field's, and Escape puts the
 * caret back in the document, because a bubble has no trigger to return to.
 */
export function handleBubbleKeys(e: KeyboardEvent, opts: BubbleKeysOptions): boolean {
  // Dismissal sits above the typing guard, which is about arrows only.
  if (opts.nativeTab && e.key === "Tab") return false;
  const wasEscape = e.key === "Escape";
  if (handleDismissKeys(e, opts.close, null)) {
    // Not after Tab: the browser is already moving the focus somewhere else.
    if (wasEscape) opts.focusDocument();
    return true;
  }
  if (isTypingTarget(e.target)) return false;
  // No guard for a null container here: Escape and Tab must still work without one.
  const consumed = roveMenuKeys(e, {
    container: opts.container,
    itemSelector: opts.itemSelector ?? BUBBLE_ROVE_SELECTOR,
    arrows: opts.arrows ?? "both",
  });
  return consumed;
}

/**
 * The `focusout` half of a "focus is inside me" latch. A bubble hands the caret back on close only
 * if the latch says so.
 *
 * The test is `relatedTarget`, where focus went: the event's own target is always inside. `null` is
 * a real departure.
 */
export function bubbleFocusLatch(
  getContainer: () => HTMLElement | null,
  setFocused: (focused: boolean) => void,
): (e: FocusEvent) => void {
  return (e: FocusEvent) => {
    const next = e.relatedTarget;
    // Not `instanceof Node`, which fails for a node of another document and would clear the latch.
    const node = asNode(next);
    const container = getContainer();
    if (node && (container?.contains(node) || isContainingShadowHost(node, container))) return;
    setFocused(false);
  };
}

/** The `focusin` half of the latch. */
export function bubbleFocusIn(setFocused: (focused: boolean) => void): () => void {
  return () => setFocused(true);
}

/**
 * Both halves of the latch. A getter, so that neither caller's element is read once and frozen. See
 * docs/details/editor-bubbles.md.
 */
export function bubbleFocusLatchPair(
  getContainer: () => HTMLElement | null,
  setFocused: (focused: boolean) => void,
): { onFocusIn: () => void; onFocusOut: (e: FocusEvent) => void } {
  return {
    onFocusIn: bubbleFocusIn(setFocused),
    onFocusOut: bubbleFocusLatch(getContainer, setFocused),
  };
}
