// Reading the DOM where `instanceof`, `document.activeElement` and `event.target` are not enough: across
// shadow roots and documents. See docs/details/editor-dom-seams.md §Ambient-DOM seams.

/**
 * `value` as an `Element`, also one from another document, for which `instanceof` is false. See
 * docs/details/editor-dom-seams.md §Ambient-DOM seams.
 */
export function asElement(value: unknown): Element | null {
  if (typeof Element !== "undefined" && value instanceof Element) return value;
  if (isDomNode(value) && (value as Node).nodeType === 1) return value as Element;
  return null;
}

/** {@link asElement} for any node type — see its note on realms. */
export function asNode(value: unknown): Node | null {
  if (typeof Node !== "undefined" && value instanceof Node) return value;
  return isDomNode(value) ? (value as Node) : null;
}

/** `nodeType` is a number on every node, so it holds across documents. */
function isDomNode(value: unknown): value is Node {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as Node).nodeType === "number" &&
    typeof (value as Node).nodeName === "string"
  );
}

export function composedElementFromEvent(event: Event): Element | null {
  const path = typeof event.composedPath === "function" ? event.composedPath() : [];
  for (const item of path) {
    const el = asElement(item);
    if (el) return el;
  }
  const target = asElement(event.target);
  if (target) return target;
  return asNode(event.target)?.parentElement ?? null;
}

/**
 * Does this `scroll` move `container`? Only the page and the scrollers around it do: a scroll of
 * the toolbar or of a list must not close a surface whose anchor stayed put. A target that is no
 * element is the page.
 */
export function scrollMovesContainer(event: Event, container: Element | null | undefined): boolean {
  if (!asElement(event.target)) return true;
  if (typeof document !== "undefined") {
    const viewport = document.scrollingElement ?? document.documentElement;
    if (event.target === viewport || event.target === document.documentElement) return true;
  }
  return Boolean(container && eventInsideContainer(container, event));
}

/**
 * Is `node` the shadow HOST of the tree that holds `container`? A focus handler outside that tree
 * sees the host for a move between a surface's own controls.
 */
export function isContainingShadowHost(
  node: Node | null | undefined,
  container: Node | null | undefined,
): boolean {
  if (!node || !container) return false;
  try {
    const root = container.getRootNode() as { host?: Node | null } | null;
    return !!root?.host && root.host === node;
  } catch {
    // A partial DOM polyfill: an unreadable root is not a containment answer.
    return false;
  }
}

/**
 * Is this event's target inside `container`? For a listener on `window`, which sees a shadow HOST
 * in place of the node inside it: `e.target` first, since it is free, and the composed path when
 * that says no. See docs/details/editor-dom-seams.md §eventInsideContainer.
 */
export function eventInsideContainer(container: Element, event: Event): boolean {
  const raw = asNode(event.target);
  if (raw && container.contains(raw)) return true;
  return container.contains(composedElementFromEvent(event));
}

/**
 * Whether the focus that leaves with `event` stays in `container`. It asks where the focus went: the
 * event's own target is always inside. `false` for a lost focus, which went nowhere.
 */
export function focusStaysWithin(event: FocusEvent, container: Node | null | undefined): boolean {
  const next = asNode(event.relatedTarget);
  if (!next || !container) return false;
  return container.contains(next) || isContainingShadowHost(next, container);
}

/**
 * The focused element, down through open shadow roots, where `document.activeElement` is only the
 * outermost HOST. Every read of the focus goes through here. The bound guards against a synthetic
 * root that reports itself. See docs/details/editor-dom-seams.md §composedActiveElement.
 */
const MAX_SHADOW_HOPS = 32;

export function composedActiveElement(): Element | null {
  if (typeof document === "undefined") return null;
  let el: Element | null = document.activeElement;
  // `shadowRoot` is null for a closed root and for every light-DOM element,
  // so this terminates on the first hop in the common case.
  for (let hops = 0; el?.shadowRoot?.activeElement && hops < MAX_SHADOW_HOPS; hops++) {
    el = el.shadowRoot.activeElement;
  }
  return el;
}

/** `elementFromPoint` in the tree that holds `container`. Null also when there is no layout. */
export function elementFromPointFor(
  container: Element | null | undefined,
  clientX: number,
  clientY: number,
): Element | null {
  if (typeof document === "undefined") return null;
  try {
    return hitTestRoot(container)?.elementFromPoint(clientX, clientY) ?? null;
  } catch {
    // A host DOM that throws on `getRootNode` or `elementFromPoint` — the
    // hit test is best-effort, and every caller has a null-tolerant branch.
    return null;
  }
}

/**
 * Whether {@link elementFromPointFor} can look at all, which tells "nothing there" from "no hit
 * test here": only the second is worth a scan of every cell.
 */
export function canHitTestFromPoint(container: Element | null | undefined): boolean {
  if (typeof document === "undefined") return false;
  try {
    return hitTestRoot(container) !== null;
  } catch {
    // The same partial-DOM throw the hit test has: "no hit test" is the
    // honest answer, and the caller falls back to a rect scan.
    return false;
  }
}

/** The root `elementFromPointFor` would query: the container's own tree when it
 * has the method, else the ambient document. `null` when neither does. */
function hitTestRoot(
  container: Element | null | undefined,
): (Document & { elementFromPoint?: typeof document.elementFromPoint }) | null {
  // Call it as a method: `elementFromPoint` needs its receiver.
  const root = container?.getRootNode?.() as Document | ShadowRoot | null | undefined;
  const host = root as
    | (Document & { elementFromPoint?: typeof document.elementFromPoint })
    | null
    | undefined;
  if (host && typeof host.elementFromPoint === "function") return host;
  if (typeof document.elementFromPoint === "function") return document;
  return null;
}

/**
 * No longer in the document. A double without `isConnected` counts as attached, because callers use
 * this to SKIP work.
 */
export function isDetached(el: { isConnected?: boolean } | null | undefined): boolean {
  return typeof el?.isConnected === "boolean" && !el.isConnected;
}

/**
 * Watch the size of `el`; returns the release. Without a `ResizeObserver` it does nothing. It sees
 * the box of `el` only, not what is in it. See docs/details/editor-dom-seams.md §observeSize.
 */
export function observeSize<T extends Element>(
  el: T | null | undefined,
  callback: (observed: T) => void,
): () => void {
  if (!el || typeof ResizeObserver === "undefined") return () => {};
  const ro = new ResizeObserver(() => callback(el));
  ro.observe(el);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    ro.disconnect();
  };
}

/**
 * Point `trigger`'s `aria-controls` at `id`; returns the release, which removes the value only
 * while it is still this one: the surface that replaced this one may have written its own.
 */
export function setAriaControls(
  trigger: HTMLElement | null | undefined,
  id: string | null | undefined,
): () => void {
  const release = () => {
    if (!trigger || !id) return;
    try {
      if (trigger.getAttribute("aria-controls") === id) trigger.removeAttribute("aria-controls");
    } catch {
      // Detached trigger — nothing to unwire.
    }
  };
  if (!trigger || !id) return release;
  try {
    trigger.setAttribute("aria-controls", id);
  } catch {
    // Detached trigger — the surface still works, just unwired.
  }
  return release;
}
