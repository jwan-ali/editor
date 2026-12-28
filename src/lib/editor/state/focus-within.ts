// Focus on the editor as a whole: the text area's own `blur` also fires for the toolbar and menus.

import { asElement, composedActiveElement, isDetached } from "../menu-dom";
import { createTimeout } from "./defer";

/** How long a dropped focus has to come back: a closing menu hands it back a frame or two later. */
export const FOCUS_SETTLE_MS = 100;

export function watchFocusWithin(
  root: HTMLElement,
  opts: {
    /** A surface of this editor that is rendered outside `root`. */
    owns: (node: Element) => boolean;
    /** `false`: not ready to be told yet, ask again. */
    onEnter: () => boolean;
    onLeave: () => void;
  },
): () => void {
  let within = false;
  const timer = createTimeout();
  const listeners = new AbortController();
  // The editor's own tree, which may be a shadow root.
  const tree = root.getRootNode() as Document | ShadowRoot;

  const inside = (node: EventTarget | null | undefined) => {
    const element = asElement(node);
    return element !== null && (root.contains(element) || opts.owns(element));
  };

  const set = (next: boolean) => {
    timer.clear();
    if (next === within) return;
    if (!next) {
      within = false;
      opts.onLeave();
    } else {
      within = opts.onEnter();
      if (!within) check();
    }
  };
  const nowhere = () =>
    tree.activeElement === null || tree.activeElement === root.ownerDocument.body;
  /** `dropped`: the editor lost focus by itself, so only a press or focus outside is a leave. */
  const check = (dropped: () => boolean = () => false) =>
    timer.set(() => {
      if (!(nowhere() && dropped())) set(inside(tree.activeElement));
    }, FOCUS_SETTLE_MS);

  // Outside a shadow root its events seem to come from the host: the inner listener has them.
  const targetOf = (event: Event) => {
    const target = event.composedPath()[0] ?? null;
    return tree !== root.ownerDocument && target === (tree as ShadowRoot).host ? undefined : target;
  };
  let pressedAt = -Infinity;
  const onPointerDown = (event: Event) => {
    const target = targetOf(event);
    if (target === undefined) return;
    if (inside(target)) pressedAt = event.timeStamp;
    else if (within && nowhere()) set(false);
  };
  const onFocusIn = (event: Event) => {
    const target = targetOf(event);
    if (target !== undefined) set(inside(target));
  };
  const onFocusOut = (event: Event) => {
    const lost = targetOf(event);
    // Moving within the editor is settled by the `focusin` that follows.
    if (!within || lost === undefined || inside((event as FocusEvent).relatedTarget)) return;
    // A press inside takes focus to the page at once, on a part that cannot hold it.
    const byPress = event.timeStamp - pressedAt < FOCUS_SETTLE_MS;
    const disabled = asElement(lost)?.matches(":disabled") ?? false;
    check(() => byPress || disabled || isDetached(lost as Node));
  };

  const targets = new Set<Node>([tree, root.ownerDocument]);
  const options = { capture: true, signal: listeners.signal };
  for (const node of targets) {
    node.addEventListener("focusin", onFocusIn, options);
    node.addEventListener("focusout", onFocusOut, options);
    node.addEventListener("pointerdown", onPointerDown, options);
  }
  // Focus may be inside already.
  if (inside(tree.activeElement)) check();

  return () => {
    listeners.abort();
    timer.destroy();
  };
}

/** `autofocus`, unless the user has moved on to something else while the editor loaded. */
export function focusIfIdle(root: HTMLElement | undefined, focus: () => void): void {
  const active = composedActiveElement();
  if (!active || active === document.body || root?.contains(active)) focus();
}
