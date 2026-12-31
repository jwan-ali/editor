// The DOM side of the menus: from an element to the caret, to its editor, and to a place to mount.
//
// An action on a link or an image means the element under the bubble, not the caret, so the caret
// is placed on it first.

import type { Editor } from "@tiptap/core";
import { reportDegradation } from "./state/defer.js";

/** The position of `el` in the document, or null when it is detached. */
function posOfElement(editor: Editor, el: HTMLElement): number | null {
  try {
    return editor.view.posAtDOM(el, 0);
  } catch {
    return null;
  }
}

/**
 * The editor that owns `el`, or null on page chrome. Not {@link mountFromElement}, which falls back
 * to the body: a press outside every editor has to say so.
 */
export function closestEditorWrap(el: Element | null | undefined): HTMLElement | null {
  // Not reported: a target without `closest` is simply outside every editor.
  try {
    return el?.closest<HTMLElement>(".tiptap-wrap") ?? null;
  } catch {
    return null;
  }
}

export function pressIsForEditor(
  target: Element | null,
  container: HTMLElement | null | undefined,
): boolean {
  if (!target || !container) return true;
  const wrap = closestEditorWrap(container) ?? container;
  return wrap.contains(target) || target.contains(wrap) || isContainingShadowHost(target, wrap);
}

export function enclosingModal(el: Element | null | undefined): Element | null {
  const marked = el?.closest?.('[aria-modal="true"]');
  if (marked) return marked;
  const dialog = el?.closest?.("dialog");
  try {
    return dialog?.matches(":modal") ? dialog : null;
  } catch {
    return null; // this DOM does not know `:modal`, so it has no modal dialog to find
  }
}

/**
 * Where to mount something short-lived that belongs to `el`: its editor, else its shadow root, else
 * the body.
 */
export function mountFromElement(
  el: Element | null | undefined,
): HTMLElement | DocumentFragment | null {
  if (!el || typeof document === "undefined") return null;
  try {
    const wrap = el.closest<HTMLElement>(".tiptap-wrap");
    if (wrap) return wrap;
    const rootNode = el.getRootNode?.() as ShadowRoot | Document | null;
    if (rootNode instanceof ShadowRoot) return rootNode;
  } catch {
    // Detached element — fall through to the last-resort ladder.
  }
  return lastResortMount(null);
}

/**
 * The last resort of the mount ladder: `mount` as it is, else the body, else null, which means
 * "cannot mount". A shadow root passes through, because the body is outside the tree the host owns.
 * See docs/details/editor-focus.md §The transient-mount ladder.
 */
export function lastResortMount(
  preferred: HTMLElement | DocumentFragment | null | undefined,
): HTMLElement | DocumentFragment | null {
  if (preferred) return preferred;
  if (typeof document === "undefined") return null;
  // Typed as always there, and null until the parser reaches it.
  return document.body ?? null;
}

/** {@link mountFromElement} for an editor. */
export function editorMount(editor: Editor): HTMLElement | DocumentFragment | null {
  if (typeof document === "undefined") return null;
  try {
    const viewDom = editor.view.dom;
    return mountFromElement(viewDom);
  } catch {
    // Detached view — fall through to the last-resort ladder.
    return lastResortMount(null);
  }
}

/**
 * Mount `anchor`, click it and take it out again, even when the click throws. Attached, because
 * older WebKit ignores a click on a node outside the document. Inside a shadow root, pass the
 * container.
 *
 * Returns whether it was clicked: `false` only when there is no body yet.
 */
export function clickTransientAnchor(
  anchor: HTMLAnchorElement,
  container: HTMLElement | DocumentFragment | null | undefined,
): boolean {
  const target = lastResortMount(container);
  if (!target) return false;
  target.appendChild(anchor);
  try {
    anchor.click();
    return true;
  } finally {
    anchor.remove();
  }
}

/**
 * `value` as an `Element`, also one from another document, for which `instanceof` is false. See
 * docs/details/editor-focus.md §Ambient-DOM seams.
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
 * Is this event's target inside `container`? For a listener on `window`, which sees a shadow HOST
 * in place of the node inside it: `e.target` first, since it is free, and the composed path when
 * that says no. See docs/details/editor-focus.md §eventInsideContainer.
 */
export function eventInsideContainer(container: Element, event: Event): boolean {
  const raw = asNode(event.target);
  if (raw && container.contains(raw)) return true;
  return container.contains(composedElementFromEvent(event));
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
 * Whether the focus that leaves with `event` stays in `container`. It asks where the focus went: the
 * event's own target is always inside. `false` for a lost focus, which went nowhere.
 */
export function focusStaysWithin(event: FocusEvent, container: Node | null | undefined): boolean {
  const next = asNode(event.relatedTarget);
  if (!next || !container) return false;
  return container.contains(next) || isContainingShadowHost(next, container);
}

/** A resolved link/image press target, with the section that owns it. The
 * shape `BubbleState#open` takes, so no call site rebuilds it. */
export type BubbleTarget = { type: "link" | "image"; el: HTMLElement };

/**
 * The link or the image a target belongs to, within `container` (null: anywhere). The link wins for
 * a linked image: a press activates it.
 */
export function resolveBubbleTarget(
  target: Element | null | undefined,
  container?: Element | null,
): BubbleTarget | null {
  if (!target) return null;
  let link: Element | null;
  let img: Element | null;
  try {
    link = target.closest("a");
    img = target.closest("img");
  } catch {
    // `closest` can throw under a partial DOM polyfill — no target is the
    // honest answer.
    return null;
  }
  const el = (link ?? img) as HTMLElement | null;
  if (!el) return null;
  if (container && !container.contains(el)) return null;
  return { type: link ? "link" : "image", el };
}

/**
 * The focused element, down through open shadow roots, where `document.activeElement` is only the
 * outermost HOST. Every read of the focus goes through here. The bound guards against a synthetic
 * root that reports itself. See docs/details/editor-focus.md §composedActiveElement.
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
 * the box of `el` only, not what is in it. See docs/details/editor-focus.md §observeSize.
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
 * The focus command, and the one place that says whether it scrolls: a command the user asked for
 * shows them the caret, and handing the caret back (`false`) does not. See
 * docs/details/editor-focus.md §The three focus policies.
 */
export function focusedChain(editor: Editor, scrollIntoView = true): ReturnType<Editor["chain"]> {
  return editor.chain().focus(undefined, { scrollIntoView });
}

/**
 * A chain that focuses only an editor that still has the focus: an upload that finishes late must
 * not pull the user back. A double without `isFocused` counts as focused.
 */
export function focusedChainIfFocused(editor: Editor): ReturnType<Editor["chain"]> {
  if (editor.isFocused === false) return editor.chain();
  return focusedChain(editor);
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

/**
 * Copy the editor's dark theme onto a surface that is mounted on the body, outside
 * `.tiptap-wrap[data-theme='dark']`. `html.dark` covers itself.
 */
export function syncPortalTheme(
  sourceEl: Element | null | undefined,
  portalEl: HTMLElement | null | undefined,
): void {
  if (!sourceEl || !portalEl || typeof document === "undefined") return;
  try {
    const themed = sourceEl.closest<HTMLElement>("[data-theme]");
    const value = themed?.getAttribute("data-theme");
    if (value) portalEl.setAttribute("data-theme", value);
    else portalEl.removeAttribute("data-theme");
  } catch {
    // Detached source — leave the portal unthemed (light).
  }
}

/** The end of the document, or `undefined` when it cannot be read. */
function docSize(editor: Editor): number | undefined {
  try {
    const size = (editor.state.doc as { content?: { size?: number } }).content?.size;
    return typeof size === "number" ? size : undefined;
  } catch (error) {
    // A test double, or an editor mid-teardown. A missing bound is not a
    // reason to refuse the action, so this degrades to "no check".
    reportDegradation("could not read the document size.", error);
    return undefined;
  }
}

/** Is `pos` inside the document? An unknown size is no reason to refuse. */
function positionInDoc(size: number | undefined, pos: number): boolean {
  return size === undefined || (pos >= 0 && pos <= size);
}

/**
 * `pos`, or the first text position after it. `posAtDOM` of a table cell is BEFORE its paragraph,
 * where a text cursor cannot stand.
 */
function textPosition(editor: Editor, pos: number): number {
  // Optional for the reason `docSize` gives: a test double may have no document.
  const $pos = (editor.state as Editor["state"] | undefined)?.doc?.resolve?.(pos);
  if (!$pos || $pos.parent.inlineContent) return pos;
  let found: number | null = null;
  $pos.parent.descendants((node, offset) => {
    if (found !== null) return false;
    const at = $pos.start() + offset;
    if (node.inlineContent && at >= pos) found = at + 1;
    return !node.inlineContent;
  });
  return found ?? pos;
}

export const selectElement = (editor: Editor, el: HTMLElement, warn = true): boolean => {
  // The anchor can detach between the bubble opening and the click. `warn: false` for a caller that
  // expects it.
  const pos = posOfElement(editor, el);
  if (pos === null) {
    if (warn) reportDegradation("context-menu anchor detached — action skipped.");
    return false;
  }
  if (!positionInDoc(docSize(editor), pos)) return false;
  try {
    return focusedChain(editor).setTextSelection(textPosition(editor, pos)).run() !== false;
  } catch (error) {
    reportDegradation("caret placement failed.", error);
    return false;
  }
};

/**
 * Select the image at `el`. A leaf node reports its position one step after its start, hence the
 * second try.
 */
export const selectImageElement = (
  editor: Editor,
  el: HTMLElement,
  warn = true,
  takeFocus = true,
): boolean => {
  const pos0 = posOfElement(editor, el);
  if (pos0 === null) {
    if (warn) reportDegradation("context-menu image anchor detached — action skipped.");
    return false;
  }
  try {
    let pos = pos0;
    let node = editor.state.doc.nodeAt(pos);
    if (!node || node.type.name !== "image") {
      pos += 1;
      node = editor.state.doc.nodeAt(pos);
    }
    if (!node || node.type.name !== "image") return false;
    if (!positionInDoc(docSize(editor), pos)) return false;
    const chain = takeFocus ? focusedChain(editor) : editor.chain();
    return chain.setNodeSelection(pos).run() !== false;
  } catch (error) {
    reportDegradation("image selection failed.", error);
    return false;
  }
};

// Delete the image at `el`. Returns whether one was deleted.
export const deleteImageAtElement = (editor: Editor, el: HTMLElement): boolean => {
  // `warn: false`: one fault, one line.
  if (!selectImageElement(editor, el, false)) {
    reportDegradation("image anchor unavailable — action skipped.");
    return false;
  }
  try {
    return editor.chain().deleteSelection().run() !== false;
  } catch (error) {
    reportDegradation("image deletion failed.", error);
    return false;
  }
};
