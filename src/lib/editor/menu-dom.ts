// DOM→caret helpers for the context-menu registry actions. `editor-menus.ts`
// stays data-only; the logic sits here beside its Svelte renderer (the same
// split `table-handles.ts` makes).
//
// The link/image actions act on the hovered element, not the caret — the
// caret is wherever the user last clicked, so place it on the element first.
// `posAtDOM(el, 0)` lands at the element's start; for a link that is the mark
// boundary, which `marksAt` includes, so extending the mark range covers it.

import type { Editor } from "@tiptap/core";
import { reportDegradation } from "./state/defer.js";

/** Anchor → document position, or null when detached. Shared by both helpers so
 * the `posAtDOM` try/catch lives once. Any throw maps to null: a stale anchor
 * must degrade to the same silent no-op (the call sites already DEV-warn)
 * rather than crash the click. */
function posOfElement(editor: Editor, el: HTMLElement): number | null {
  try {
    return editor.view.posAtDOM(el, 0);
  } catch {
    return null;
  }
}

/** The `.tiptap-wrap` that owns `el`, or null when `el` is on page chrome
 * outside every editor. Deliberately NOT `mountFromElement`: that one answers
 * "where do I mount a transient node" and falls back to `document.body`,
 * whereas this one answers "which editor instance does this press belong to"
 * and must report null for a body/chrome press so the owning instance can
 * claim it. One home, so the readonly Ctrl+F owner check and the
 * pointerdown/focusin owner latch cannot drift. */
export function closestEditorWrap(el: Element | null | undefined): HTMLElement | null {
  // The catch stays (a host on the `internals` seam can hand this a non-Element
  // cast, and `closest` is then a `TypeError`), but the failure is NOT a
  // degradation: it is the same "not inside any editor" answer this returns for
  // page chrome, and `reportDegradation` reaches the host's `onEditorError` in
  // production. Reporting a recoverable null through the error channel is the
  // over-reporting `state/defer.ts` names.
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

/** Shadow-root-safe mount for transient nodes owned by a plain element
 * (LinkForm's open-link anchor, which owns no editor accessor by design):
 * the editor's `.tiptap-wrap` when present, else the shadow root, else body.
 * Single home so element-owned mounts share the rule with `editorMount`
 * below. Null on the server. */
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
  // `lastResortMount`, not a bare `document.body`: the ladder's one rule is that
  // the ABSENCE of a body is a give-up (`null`), not a fallback. See
  // docs/details/editor-focus.md §The transient-mount ladder.
  return lastResortMount(null);
}

/**
 * The last-resort mount, and the one rule about what happens when there is none.
 *
 * The document body is the last resort, and its ABSENCE is a give-up, not a
 * fallback: `document.body` is `null` before the parser reaches it and
 * `undefined` when there is no document at all (SSR), so `?? document.body`
 * does not by itself produce a usable node. One function owns the whole ladder,
 * so a caller passes what it has and gets `null` — meaning "cannot mount" — or
 * a real target.
 *
 * The `DocumentFragment` arm is load-bearing for the shadow-root case: inside a
 * shadow root `document.body` is the WRONG answer (the node would render
 * outside the tree the host owns), so `mountFromElement` returns the
 * `ShadowRoot` and this must pass it through untouched rather than prefer
 * body.
 *
 * See docs/details/editor-focus.md §The transient-mount ladder.
 */
export function lastResortMount(
  preferred: HTMLElement | DocumentFragment | null | undefined,
): HTMLElement | DocumentFragment | null {
  if (preferred) return preferred;
  if (typeof document === "undefined") return null;
  // The `?? null` is what the type needs: `document.body` is typed
  // `HTMLElement`, and the null case has to be reachable from the
  // `document === undefined` branch above.
  return document.body ?? null;
}

/** Shadow-root-safe mount for transient nodes (clipboard textarea, picker
 * input, new-tab anchor): the editor's `.tiptap-wrap` when present, else the
 * shadow root, else body. Single home so `editor-menus.ts` and
 * `slash-command.svelte.ts` cannot drift. Null on the server. */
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
 * Mount `anchor` in `container`, click it, and ALWAYS take it back out.
 *
 * The anchor is ATTACHED rather than detached because older Safari/WebKit
 * ignores clicks on nodes outside the document, so the two halves cannot be
 * separated — and the removal goes in `finally`, because a `click()` that
 * throws before the release line leaves a live `<a target="_blank">` in the
 * caller's container with nothing to clean it up. Actions are documented as
 * throwable (`runContextAction` catches and logs them), so that is reachable
 * rather than theoretical.
 *
 * A null/undefined `container` DEFAULTS TO `document.body`, which is what both
 * callers' own docstrings say; pass the container explicitly from inside a
 * shadow root, or the anchor lands in the light document instead of the root
 * that asked for it. `false` is returned only when there is no body at all —
 * the head-phase SSR case, where there is nowhere to mount to.
 *
 * Returns whether the click was dispatched. See
 * docs/details/editor-focus.md §clickTransientAnchor.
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
 * `value` as an `Element`, or `null` — ACROSS REALMS.
 *
 * `instanceof` compares against a specific realm's constructor, so for a node
 * owned by another document (an `<iframe>`, or a second `window` in a test) it
 * is `false` even though the node is a perfectly ordinary element. This module
 * supports that topology — a realm is a supported kind of boundary, not a
 * theoretical one — and three sites answered a cross-realm node with a
 * silently-wrong VALUE rather than an exception, which is what makes it worth
 * one helper: `eventInsideContainer` returned false for a move genuinely inside
 * the container, `bubbleFocusLatch` always cleared on `focusout`, and
 * `composedElementFromEvent` found nothing.
 *
 * `instanceof` is kept as the FIRST test: it is the cheap one, and it is what
 * narrows the type for the checker. The duck-type is the fallback, and it tests
 * for a capability rather than a constructor — `nodeType === 1` is ELEMENT_NODE
 * per the DOM spec, and it holds in every realm because it is a number on the
 * node, not an identity comparison.
 *
 * See docs/details/editor-focus.md §Every focus read has a home.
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

/**
 * A realm-independent "is this a DOM node" test.
 *
 * Deliberately NOT a constructor check, and deliberately narrow: `nodeType` is
 * the one property every DOM implementation exposes on `Node`, it is a NUMBER
 * (so it survives a cross-realm boundary, where `instanceof` does not), and
 * checking for it cannot be satisfied by a plain object that merely looks like
 * an element in some other way.
 */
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
 * Is this event's target inside `container`? The cheap gate for a pointer
 * listener bound to `window` (or `<svelte:window>`), which sees every move on
 * the page and must not pay `composedPath()` plus a `closest` walk to reject one.
 *
 * **`e.target` alone is not enough, and that is the whole reason this exists.**
 * A composed `pointermove` from inside a shadow root is RETARGETED to the shadow
 * HOST by the time a `window` listener sees it — `target` resolves against the
 * tree the listener is attached to — so `container.contains(e.target)` is false
 * for every in-editor move when the editor itself lives in that root, which is a
 * topology this module supports. It cannot be wrong in the other direction: a
 * node in a different tree is genuinely not inside `container`.
 *
 * The argument is not the same at a listener INSIDE the tree, so this is not
 * "always use the composed path": there `e.target` is the real node and
 * `contains` answers correctly. It is "on a window-bound listener, accept
 * `e.target` and fall back" — one `contains` for the common same-document move,
 * and an allocation only when the cheap test says no. See
 * docs/details/editor-focus.md §eventInsideContainer.
 */
export function eventInsideContainer(container: Element, event: Event): boolean {
  // `asNode`, not `instanceof Node`: the realm check that tells the checker the
  // target is a node is the same test that is false for a node from another
  // document — a silently-wrong value, not an exception. "A DOM event's target
  // is always a Node or null" is true and silent about realm.
  const raw = asNode(event.target);
  if (raw && container.contains(raw)) return true;
  return container.contains(composedElementFromEvent(event));
}

/**
 * Does this `scroll` event move `container`'s client rect — i.e. is a geometry
 * measured against it now stale?
 *
 * NOT every scroll: a capturing `window` listener sees every scroller in the
 * document, and closing on the palette's list or the toolbar's overflow
 * unmounted a table band while the table had not moved a pixel. Only the page
 * and the container's own subtree can move it.
 *
 * A scroll event's target is the scrolling ELEMENT, or the document for a
 * viewport scroll — nothing else fires one — so a non-element target is the
 * page itself. That is the identity-free test on purpose: `window` is not
 * reliably the same object in a test runner, and `scroll` is also dispatched at
 * it synthetically.
 *
 * `container` absent answers "only the page", which is the conservative half:
 * an unknown container cannot be claimed to hold the scroller.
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
 * Is `node` the shadow HOST of the tree that contains `container`? The
 * `relatedTarget` half of {@link eventInsideContainer}'s rule: a delegated focus
 * handler sees the retargeted host, so `contains` reads "focus left" for a move
 * between a surface's own controls. `container` may be the event's own target.
 *
 * It cannot say WHICH node in the root focus went to — the recoverable direction.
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

/** A resolved link/image press target, with the section that owns it. The
 * shape `ContextMenuState#openContextMenu` takes, so no call site rebuilds it. */
export type BubbleTarget = { type: "link" | "image"; el: HTMLElement };

/**
 * Which link/image does this target resolve to, and does it belong to
 * `container`?
 *
 * ONE home because four call sites each answered it themselves, two ways, and
 * the two ways disagree. The `a`-then-`img` order is the answer three of them
 * already gave (`hover.ts`, `handleClick`, and the touch guard): for a link
 * mark spanning an image — `<a href><img></a>`, which `extendMarkRange` can
 * produce and `applyLink` on an image selection will — the press activates the
 * LINK, so the link bubble is the one that belongs to it. The sites that used
 * a combined `closest('a, img')` got the NEARER match instead, so the same
 * linked image opened the image bubble on touch and via the ContextMenu key, and
 * the link bubble on a mouse click.
 *
 * `container` scopes the answer: a press on page chrome resolves to that
 * chrome's own links, which this editor must not open a bubble for. Pass null
 * to skip the scoping.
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
 * The deepest focused element, descending through open shadow roots.
 *
 * `document.activeElement` is only ever the shadow HOST once focus crosses into
 * a shadow tree, so every `contains(activeElement)` test in that topology is
 * false. That breaks two things this module owns: `focusPanelOnOpen` (a
 * keyboard-opened panel never receives focus, so arrows/Home/End are dead) and
 * `deferDocumentRefocus` (it always early-returns, so the caret is never
 * reclaimed). Roving is NOT a third casualty — `handleMenuKeys` reads
 * `e.target` first and only falls back here, and `roveFocus` takes its origin
 * as a PARAMETER, so neither needs a document read of its own — do not add one
 * here on the theory that this file already has one.
 *
 * The seam exists for the same reason `composedElementFromEvent` above does:
 * the module's portability contract is shadow-root-aware throughout, and this is
 * the one place every ambient focus read goes through. The loops are bounded by
 * nesting depth, and each hop has to be guarded — a closed root stops
 * reporting.
 *
 * The bound is a SAFETY net, not a policy: a real document nests a handful of
 * shadow roots deep, and each hop strictly descends (`shadowRoot.activeElement`
 * is inside `el`), so 32 is far past anything legitimate while still bounding
 * the loop against a synthetic `shadowRoot` that reports itself forever.
 *
 * See docs/details/editor-focus.md §composedActiveElement.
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

/** Shadow-root-safe `elementFromPoint`. `container` narrows the root the
 * lookup runs against (a link in a shadow root must be hit-tested through that
 * root, not the outer document); omit or pass null to use the ambient document.
 * `null` is also the answer when there is no layout at all (SSR/jsdom) — every
 * caller must have a null-tolerant branch, which both current ones do. */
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
 * Whether a hit test is AVAILABLE at all, resolved exactly the way
 * `elementFromPointFor` resolves one.
 *
 * A caller needs this to tell "no hit test exists" (jsdom, SSR — fall back to a
 * rect scan) apart from "the hit test ran and missed" (the honest answer is
 * "no cell"). `table-handles.pointerToCell` is the caller, and a bare
 * `typeof document.elementFromPoint === 'function'` is the one root
 * `elementFromPointFor` does NOT prefer, so a host that polyfills
 * `ShadowRoot.prototype.elementFromPoint` alone gets a working hit test from
 * `elementFromPointFor` and still pays a forced layout plus rows×cells rect
 * reads, per `pointermove`, to return the same answer.
 *
 * Kept as a separate export rather than a sentinel from `elementFromPointFor`,
 * because "null because nothing was there" and "null because nothing could look"
 * are different answers and the caller acts on them differently.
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
  // Called as a METHOD by the caller, never `.bind(root)`: both
  // `elementFromPoint` implementations need their receiver (`document` throws
  // "Illegal invocation" without it), and `.bind` also allocated two closures
  // per hit test on a per-`pointermove` path.
  const root = container?.getRootNode?.() as Document | ShadowRoot | null | undefined;
  const host = root as
    | (Document & { elementFromPoint?: typeof document.elementFromPoint })
    | null
    | undefined;
  if (host && typeof host.elementFromPoint === "function") return host;
  if (typeof document.elementFromPoint === "function") return document;
  return null;
}

/** Whether `el` is no longer in the document. One home for the check,
because the two spellings differ on the case that matters: a missing
`isConnected` (a test double, a partial host polyfill). Treat it as
"attached" — the safe default, since every caller uses this to *skip* work. */
export function isDetached(el: { isConnected?: boolean } | null | undefined): boolean {
  return typeof el?.isConnected === "boolean" && !el.isConnected;
}

/**
 * Watch `el`'s size, and hand back the release. The one ResizeObserver idiom.
 *
 * **Guard and release are the PAIR:** an observer outliving the binding it was
 * made for measures a node nothing reads, and in `ContextBubble`'s case cancels
 * a coalescer that belongs to the newer effect run. So they are INEXPRESSIBLE to
 * get wrong separately — a caller passes the element and gets one function back,
 * and there is no way to construct an observer here and tear it down somewhere
 * else. That is the same argument as `listenOnVisualViewport` below, which
 * closed the same leak for listeners: the capture is only load-bearing if the
 * release is bound to it.
 *
 * `observe` returns a no-op when `ResizeObserver` is absent rather than
 * throwing, so a caller in an environment without one (jsdom, an old webview)
 * needs no guard of its own.
 *
 * **It watches ONE element, and there is no extra-target list.** There was: a
 * second `observe` argument existed so `Editor.svelte` could watch the scroll
 * container AND its first child, for the "content grew, box did not" case. That
 * case is real, but a `ResizeObserver` on a child only sees the child's own box —
 * it is not a content observer — and the scroll-more hint it served is now fed by
 * a `MutationObserver` on the container instead. The parameter outlived its
 * caller, and a seam with no caller is a second way to spell the same thing.
 *
 * GENERIC over the element type, and that is load-bearing rather than decorative:
 * both callers need the concrete subtype inside the callback, and a callback
 * typed `(el: Element)` would make every one of them cast at the call site.
 *
 * See docs/details/editor-focus.md §observeSize.
 */
export function observeSize<T extends Element>(
  el: T | null | undefined,
  callback: (observed: T) => void,
): () => void {
  if (!el || typeof ResizeObserver === "undefined") return () => {};
  const ro = new ResizeObserver(() => callback(el));
  ro.observe(el);
  // Idempotent: an `$effect` cleanup can run after the teardown already
  // disconnected, and `disconnect` on an already-disconnected observer is a
  // no-op in every engine — but the latch makes the double-release harmless by
  // construction rather than by specification.
  let released = false;
  return () => {
    if (released) return;
    released = true;
    ro.disconnect();
  };
}

/**
 * `focusedChain(editor)` — the module's ONE spelling of the focus command, and
 * the seam that makes the focus policy greppable.
 *
 * tiptap's `focus` command defaults to `scrollIntoView: true`, so a bare
 * `chain().focus()` scrolls the caret back into view. That is right for a command
 * the user just asked for and wrong for a reclaim: `focusEditor` is the single
 * site that passes `false`, on the policy this module states at length — that
 * returning the caret is not the same request as showing the user where it is.
 *
 * **A policy stated once and spelled out at every call site is not a policy:**
 * exactly one of them said `false`, and no reader can tell which was the
 * intentional scroll and which are the default nobody thought about.
 * `focusedChain(editor, false)` is the reclaim and `focusedChain(editor)` is the
 * command, so the difference is an argument at the call site rather than a
 * comment somebody has to go and find.
 *
 * Returns tiptap's chain, so the rest of the command sequence composes as it
 * always did; the focus command's options are the only thing no longer
 * implicit. See docs/details/editor-focus.md §The three focus policies.
 */
export function focusedChain(editor: Editor, scrollIntoView = true): ReturnType<Editor["chain"]> {
  return editor.chain().focus(undefined, { scrollIntoView });
}

/**
 * `focusedChainIfFocused(editor)` — the module's THIRD focus policy, beside the
 * two above: it differs about whether to take focus AT ALL. An upload that
 * finishes after the user has clicked away must not yank the caret back into the
 * document they left. So the chain is focused only when the editor still holds
 * focus, and returned unfocused otherwise.
 *
 * **A third policy written inline is invisible to a fence that greps for the
 * first two:** `editor.isFocused !== false ? chain.focus() : chain`, hand-written
 * against a local `chain`, reads as nothing to `focusedChain`. Modelling it as a
 * NAMED policy is the only repair.
 *
 * The `!== false` is deliberate and is `upload.ts`'s: a test double with no
 * `isFocused` must be treated as focused, so the default (`true`) is the side
 * that preserves the SHIPPED behaviour. See docs/details/editor-focus.md.
 */
export function focusedChainIfFocused(editor: Editor): ReturnType<Editor["chain"]> {
  if (editor.isFocused === false) return editor.chain();
  return focusedChain(editor);
}

/**
 * `window.visualViewport`, read ONCE, for a listener pair that must add and
 * remove on the SAME object.
 *
 * Mobile browsers REPLACE the `VisualViewport` when the keyboard opens or the
 * URL bar collapses, so re-reading it at teardown targets a different object
 * and leaks it along with every handler it holds. What is shared is the
 * CAPTURE, and that is the half that leaks.
 *
 * `null` is a real answer, not a failure: no `window` (SSR), or no `visualViewport`.
 *
 * MODULE-PRIVATE — a fence decision, not tidiness. See
 * docs/details/editor-focus.md §`listenOnVisualViewport(handler, events)`.
 */
function captureVisualViewport(): VisualViewport | null {
  if (typeof window === "undefined") return null;
  return window.visualViewport ?? null;
}

/**
 * Attach `handler` to the visual viewport and hand back the release.
 *
 * {@link captureVisualViewport}'s capture, paired with its own removal.
 * **A capture without its pairing is half a fix:** the capture is extractable on
 * its own, and then every call site writes the add and the remove as separate
 * statements — which is the half that actually leaks, because the object it must
 * remove from is the one it captured, and nothing about writing the two halves
 * far apart in the file forces them to agree. This makes the leak
 * inexpressible rather than merely documented: there is no way to add here and
 * remove from a later `window.visualViewport`.
 *
 * `events` is per-surface because that part is a real UX decision — but NO caller
 * narrows it today, so the parameter is currently a seam with no consumer. It is
 * kept because narrowing it is a plausible future edit and because removing it
 * would make that edit a signature change at three sites rather than an
 * argument.
 *
 * Two of the three sites ALSO register a plain `window.resize` bridge, which stays
 * that surface's own listener: this only owns the viewport half, because the window
 * is not replaced on mobile. That is also why the handler is typed `EventListener`
 * rather than `() => void` — those two share ONE handler between this and the
 * window listener, and it reads the event.
 *
 * The returned release is idempotent and safe when there was no viewport, so a
 * teardown path needs no guard of its own. See docs/details/editor-focus.md.
 */
export function listenOnVisualViewport(
  handler: EventListener,
  events: readonly ("resize" | "scroll")[] = ["resize", "scroll"],
  /** Abort the pair along with everything else on this surface.
   *
   * The pair is already safe against the leak this seam exists for — it closes
   * over the CAPTURED object, so add and remove cannot drift onto two different
   * `VisualViewport`s. What a bare `release` closure cannot do is join the rest
   * of a surface's teardown — and a closure the caller has to remember to call
   * is exactly the failure the hand-mirrored pairs keep making. With a signal,
   * "and the rest" is one `abort()`.
   *
   * The returned release stays, and stays idempotent, because a caller that
   * releases early (a menu closed by its own Escape, before the surface
   * unmounts) must not leave the listeners live until teardown. */
  signal?: AbortSignal,
): () => void {
  const viewport = captureVisualViewport();
  if (!viewport) return () => {};
  for (const type of events) viewport.addEventListener(type, handler, { signal });
  let released = false;
  return () => {
    if (released) return;
    released = true;
    for (const type of events) viewport.removeEventListener(type, handler);
  };
}

/**
 * Point `trigger`'s `aria-controls` at `id`, and hand back the release.
 *
 * The pair every popup trigger in the module needs, in one home, because four
 * sites across three files each wrote the same two lines and the RELEASE half
 * is the one that carries the rule: it is ownership-checked, so it only
 * removes the token when this surface is still the one holding it. Without the
 * check, a surface tearing down asynchronously strips the value its
 * replacement just wrote — and in the table handles that strands the row
 * handle's token forever, pointing at an id no longer in the DOM (clicking the
 * row handle and then the column handle never closes the bubble in between).
 *
 * A no-op (returning a no-op) for a missing trigger or id, so callers do not
 * each re-derive the two guards. Detached elements make `getAttribute` throw in
 * some engines, so both directions are guarded; a trigger that detached is
 * unwireable anyway.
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

/** Per-instance dark theme for body-portalled surfaces (slash popup,
 * code-language menu): they mount on `document.body`, outside the
 * `.tiptap-wrap[data-theme='dark']` subtree, so copy the attribute onto
 * the portal itself (tokens.css themes `.sc-pop[data-theme='dark']` /
 * `.code-lang-menu[data-theme='dark']` directly). `html.dark` needs no
 * copy (ancestor selector covers it). No-op on the server. */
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

/** The document's end position, or `undefined` when it cannot be read — the
 * upper bound a resolved `pos` is checked against before it is handed to
 * `setTextSelection`/`setNodeSelection`. One home for the read AND for its
 * `as { content?: { size?: number } }` hole, since a minimal editor double in a
 * test has no `doc.content` — and each select helper below spelling its own copy
 * of the read is three chances to leave one behind. */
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

/**
 * "Is `pos` inside the document?", as one predicate.
 *
 * `undefined` is `true` and that is the point, not an oversight: `docSize`
 * returns `undefined` when it cannot read a bound (a test double, an editor
 * mid-teardown), and every caller has always treated that as "no check" rather
 * than "refuse". Spelling the expression at each site lets each site
 * re-decide that, and they agree only by hand.
 */
function positionInDoc(size: number | undefined, pos: number): boolean {
  return size === undefined || (pos >= 0 && pos <= size);
}

/**
 * `pos`, moved into the first text block after it when it sits between blocks.
 *
 * `posAtDOM` of a table cell is the spot BEFORE the cell's paragraph, which is no place for a
 * text cursor, and ProseMirror warns about one there. A cell may start with a list or an image, hence the search. A position already in text, as a
 * link's is, stays.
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
  // The bubble's anchor can detach between open and click (scroll-away,
  // re-render): `posAtDOM` throws on detached nodes, so a stale anchor is a
  // no-op rather than a crash (DEV-warned so a broken anchor is findable).
  // `warn: false` for callers where a detached anchor is a NORMAL outcome
  // (`table-handles`' `focusCellAt`, where the band was just deleted) and
  // the warning would be noise.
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
 * Select the image at `el`, or `false`.
 *
 * The twin of `selectElement` above, and it carries the same `warn` flag for
 * the same reason: `context-menu.svelte.ts` returns `false` on this function's
 * answer with no breadcrumb of its own, so a detached image anchor was a dead
 * click with nothing anywhere.
 *
 * The bounds check is `positionInDoc` below rather than a re-typed
 * expression: same expression, same `undefined`-means-no-check semantics, two
 * functions, only the name differs. See docs/details/editor-focus.md.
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

// Deletes the image node at `el`. Named for what it does to the document —
// the caret is placed on the node first (leaf nodes report their position one
// step after their start, hence the +1 retry), then the selection is removed.
// Returns whether a node was deleted — stale anchors no-op.
export const deleteImageAtElement = (editor: Editor, el: HTMLElement): boolean => {
  // `warn: false` so ONE fault produces ONE line: the default logs "context-menu
  // image anchor detached" and this site added a second, vaguer line for the
  // same event. The `warn` flag exists precisely because this caller wanted
  // its own wording; the specific one is the better of the two.
  if (!selectImageElement(editor, el, false)) {
    reportDegradation("image anchor unavailable — action skipped.");
    return false;
  }
  try {
    return editor.chain().deleteSelection().run() !== false;
  } catch (error) {
    // The delete THREW after the selection was placed. Named cause: a command
    // chain can fault on a schema or mark problem, which DEGRADES-SILENTLY-
    // AND-FOREVER — the node stays selected, nothing is deleted, and the user
    // has no breadcrumb. A torn-down editor between the select and the delete
    // is the other cause, cannot be told apart here, and logging for it is the
    // cheaper mistake.
    reportDegradation("image deletion failed.", error);
    return false;
  }
};
