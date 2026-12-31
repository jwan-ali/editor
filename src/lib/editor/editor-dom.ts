// The elements of an editor: its wrap, what a press hits, and where to mount beside it.

import type { Editor } from "@tiptap/core";
import { isContainingShadowHost } from "./dom.js";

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
 * See docs/details/editor-dom-seams.md §The transient-mount ladder.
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
