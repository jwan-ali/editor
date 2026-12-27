// The toolbar is one Tab stop (the ARIA toolbar pattern): arrows move inside it, Tab leaves it.
import { composedElementFromEvent } from "./menu-dom";
import { ROVE_BUTTON_SELECTOR } from "./roving";

/** A button and the proxy that stands in for it when disabled are one place in the bar. */
const placeOf = (el: Element): Element => el.closest(".ed-tbc") ?? el;

/**
 * Keeps `tabindex="0"` on one control of the bar and `-1` on the rest: the one last focused,
 * or before that the first enabled button. An attachment, watching the DOM, because `disabled`
 * flips as the caret moves and each flip swaps a button for its proxy.
 */
export function toolbarTabStop(bar: HTMLElement): () => void {
  let current: Element | null = null;
  function apply(): void {
    const items = [...bar.querySelectorAll<HTMLElement>(ROVE_BUTTON_SELECTOR)].filter(
      (el) => !el.hasAttribute("disabled"),
    );
    const stop =
      items.find((el) => placeOf(el) === current) ??
      items.find((el) => el.localName === "button") ??
      items[0];
    for (const el of items) {
      const tabindex = el === stop ? "0" : "-1";
      // Only on a change: writing the same value is still a mutation, and this observes them.
      if (el.getAttribute("tabindex") !== tabindex) el.setAttribute("tabindex", tabindex);
    }
  }
  function onFocus(event: FocusEvent): void {
    const target = composedElementFromEvent(event)?.closest?.(ROVE_BUTTON_SELECTOR);
    if (!target) return;
    current = placeOf(target);
    apply();
  }
  const observer = new MutationObserver(apply);
  observer.observe(bar, {
    subtree: true,
    childList: true,
    attributeFilter: ["disabled", "tabindex"],
  });
  const listeners = new AbortController();
  bar.addEventListener("focusin", onFocus, { signal: listeners.signal });
  apply();
  return () => {
    observer.disconnect();
    listeners.abort();
  };
}
