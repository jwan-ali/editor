// Shared focus-on-open for floating panels — one home for the conditional
// contract triplicated across MenuPanel / PalettePanel / TableGrid:
// focus the given selector on open only when focus is already inside the
// panel (re-render) or the opener was keyboard-driven (trigger matches
// :focus-visible). A mouse open keeps focus on the trigger instead of
// yanking it. Returns whether focus moved. The target is any focusable
// (buttons today; the type stays wide so input-anchored panels can reuse it).

import { claimEscape } from "@ja/ui";
import type { Editor } from "@tiptap/core";
import { composedActiveElement, focusedChain, isDetached } from "./menu-dom.js";
import { isComposing } from "./roving.js";
import { fireAndForget, reportDegradation } from "./state/defer.js";

/** Selectors already reported as matching nothing — one report per selector, not
 * one per panel open. */
const reportedMisses = new Set<string>();

export function focusPanelOnOpen(
  rootEl: HTMLElement | null,
  triggerEl: HTMLElement | null,
  selector: string,
): boolean {
  if (!rootEl || typeof document === "undefined") return false;
  let target: HTMLElement | null;
  try {
    target = rootEl.querySelector<HTMLElement>(selector);
  } catch (error) {
    // The ONE catch in this file with no benign cause: `querySelector` with an
    // invalid selector throws in EVERY engine, so this means a typo, or a class
    // renamed in a component without the state module following. Either way
    // the symptom is a panel that never receives focus and never says so: a
    // silent no-op for the rest of the process's life. `selector` is
    // caller-supplied on an `internals` seam, so log it in DEV.
    reportDegradation(`panel focus selector is invalid — no focus moved. ${selector}`, error);
    return false;
  }
  if (!target) {
    // A VALID selector that matches nothing is the silent half of the invalid
    // one: a renamed class leaves a keyboard-opened panel with focus still on
    // the trigger and no key reaching the panel. Limited to a panel that
    // rendered CONTENT (an empty panel legitimately has no row — that is what
    // `.ed-item--empty` is for) and deduped per selector.
    if (rootEl.childElementCount > 0 && !reportedMisses.has(selector)) {
      reportedMisses.add(selector);
      reportDegradation(`panel focus selector matched nothing — no focus moved. ${selector}`);
    }
    return false;
  }
  if (target.hasAttribute("disabled")) {
    // Prefer the first enabled match when the preferred row is disabled.
    //
    // No `try`: `querySelectorAll(selector)` cannot throw when
    // `querySelector(selector)` on the same element and the same selector has
    // already returned (the line above, itself guarded), because both parse
    // the selector the same way. A `catch` here could only ever fire from a
    // host that made one of the two throw and not the other — a test double
    // stubbing one method.
    const fallback = [...rootEl.querySelectorAll<HTMLElement>(selector)].find(
      (el) => !el.hasAttribute("disabled"),
    );
    if (!fallback) return false;
    target = fallback;
  }
  if (isDetached(target)) return false;
  // `composedActiveElement`, not `document.activeElement`: inside a shadow
  // root the ambient read is the shadow HOST, so `contains` is false for
  // both tests below and a keyboard-opened panel never receives focus.
  const active = composedActiveElement();
  if (active && rootEl.contains(active)) {
    target.focus();
    return true;
  }
  try {
    if (triggerEl && triggerEl === active && triggerEl.matches(":focus-visible")) {
      target.focus();
      return true;
    }
  } catch {
    // jsdom does not support `:focus-visible`, so `matches` throws there —
    // the mouse-open path keeps focus there.
  }
  return false;
}

/**
 * Reclaim the caret NOW, without moving the viewport.
 *
 * The synchronous half of {@link deferDocumentRefocus}, and the one every
 * keyboard path has to use. The deferred half cannot cover a close whose
 * surface still holds focus: it checks on the microtask, and Svelte unmounts
 * asynchronously, so the check runs while the button that was pressed is
 * still connected and the reclaim self-suppresses — the caret then lands on
 * `<body>` when the surface does unmount, which is the case it exists to
 * prevent. So the timing has to be synchronous.
 *
 * `scrollIntoView: false` is the other half and it is a POLICY, not a
 * default: tiptap's `focus` command defaults to `true`, so a bare
 * `chain().focus()` scrolls the caret back into view on every Escape and every
 * dispatched table action. Returning the caret is not the same request as
 * showing the user where it is, and the rest of the module (every panel and
 * find-bar close) refocuses without scrolling.
 *
 * Returns whether focus was actually reclaimed. See
 * docs/details/editor-focus.md §The seam: focusEditor and deferDocumentRefocus.
 */
export function focusEditor(editor: Editor | null | undefined): boolean {
  const target = liveEditor(editor);
  if (!target) return false;
  try {
    // `focusedChain(target, false)`: the reclaim is the ONE place in the module
    // that must not scroll the caret back into view, and the seam is what makes
    // that greppable — every other call site says `focusedChain(editor)`.
    focusedChain(target, false).run();
    return true;
  } catch {
    // Destroyed between the check and the call — nothing to do.
    return false;
  }
}

/**
 * Refocus the document after a floating panel closes, without stealing focus
 * the user already moved elsewhere. Deferred one microtask so an outside
 * pointerdown's default focus (and Tab moves) land first: focus on a live
 * element stays, and focus about to be lost to nowhere is reclaimed.
 *
 * The reclaim is {@link focusEditor}, so both halves share one policy — the
 * same `scrollIntoView: false`. What this adds is the DEFER and the
 * self-suppression; a close driven from inside the surface reclaims through
 * `focusEditor` directly. See docs/details/editor-focus.md.
 */
export function deferDocumentRefocus(opts: {
  getEditor: () => Editor | null;
  getOpenMenu?: () => string | null;
}): void {
  // Ahead of the editor read, so a server-side call costs nothing and never
  // builds a microtask for work it cannot do.
  if (typeof document === "undefined") return;
  const target = opts.getEditor();
  if (!target) return;
  // The trailing `.catch` is not redundant with the `void`. The body is
  // host-injected getters plus `focusEditor` (itself try/caught), so the
  // realistic throw is a `getEditor`/`getOpenMenu` a rewiring host supplies —
  // and this is an `internals` seam, so that host is exactly the audience. An
  // unhandled rejection here would surface as a console error on a close path
  // that otherwise has nowhere to report. `fireAndForget` (`state/defer.ts`)
  // makes the handler unrepresentable rather than merely conventional.
  fireAndForget(
    Promise.resolve().then(() => {
      // Reopened meanwhile, or torn down / swapped: never focus a stale target.
      if (opts.getOpenMenu?.()) return;
      // `isSameLiveEditor` against the instance captured at SCHEDULE time,
      // not against a fresh read of the same getter — the identity half is
      // `getEditor() === e`, so comparing against a value read on the line
      // above would be a tautology that could only fire for an impure
      // getter, and the captured `target` would be bound, null-checked and
      // then never read again. A remount between the close and the tick
      // would then focus the NEW instance, which is wrong twice over: the
      // panel that closed belonged to a document that is gone, and yanking
      // the caret into a document the user is still looking at is a request
      // nobody made.
      if (!isSameLiveEditor(opts.getEditor, target)) return;
      // `composedActiveElement`, not `document.activeElement`: inside a
      // shadow root the ambient read is the connected shadow HOST, so
      // `isConnected` is true and this early-returned unconditionally —
      // the document was never reclaimed, which is precisely the case the
      // function exists for. The `typeof document` re-test is redundant
      // after the guard at the top and is NOT repeated.
      const active = composedActiveElement() as HTMLElement | null;
      // A connected, non-body activeElement means focus is parked
      // somewhere real. Whether that is a host control (an outside
      // click's default focus, a Tab move) or the editor's own surface,
      // the answer is the same: the user moved focus deliberately, so
      // leave it. Reclaiming would either steal from a host control or
      // re-focus a surface that already has focus.
      //
      // The case this function EXISTS for is the one below: a detached
      // activeElement (the panel that had focus just unmounted) or plain
      // body (keyboard/✕ close) — focus is about to be lost to nowhere,
      // so the document is reclaimed.
      if (active && active !== document.body && active.isConnected) return;
      focusEditor(target);
    }),
  );
}

/**
 * A keydown handler that closes a form on Escape and stops the key from
 * reaching the enclosing surface.
 *
 * Shared by the two form components, whose bodies are byte-identical apart from
 * the parameter's name. `stopPropagation` is the load-bearing half: the find
 * bar and the link form both sit inside a panel whose own keydown would
 * otherwise also close the panel.
 *
 * Bound per control rather than once on the surrounding `<form>`: keydown
 * bubbles, so the behaviour is identical, but Svelte's a11y rule rejects a
 * keydown listener on a non-interactive element.
 *
 * `close` is a thunk, not the callback: call sites pass `() => prop()` so a
 * parent that swaps the callback between render and press is honoured.
 */
export function escapeToClose(close: () => void): (e: KeyboardEvent) => void {
  return (e) => {
    if (e.key !== "Escape") return;
    // Escape is the IME's cancel-candidate key, and every control this is
    // bound to is a real `<input>`. Closing the form mid-composition throws
    // away the word being typed — see `isComposing`.
    if (isComposing(e)) return;
    e.preventDefault();
    e.stopPropagation();
    claimEscape(e);
    close();
  };
}

/**
 * "Is `e` still the editor the host is pointing at, and is it usable?"
 *
 * The whole value is in the exact three conditions — present, not destroyed, and
 * the same instance the host points at. The identity check matters as much as
 * the destroyed check: a remount (the load-failure Retry builds a new Editor)
 * between scheduling a read and running it would otherwise read or focus a stale
 * instance. See docs/details/editor-focus.md §Liveness.
 */
export function isSameLiveEditor(getEditor: () => Editor | null, e: Editor | null): boolean {
  return !!e && !e.isDestroyed && getEditor() === e;
}

/**
 * Read the current editor, or `null` when there is none to talk to.
 *
 * The presence half of `isSameLiveEditor` above, factored out because ten
 * sites across the state stores, the dispatch surface and `TableHandles`
 * hand-wrote `if (!editor || editor.isDestroyed) return` — a fifth and sixth
 * copy in the "live editor" vocabulary the module owns. Use this for a plain
 * "do I have an editor right now?" read; use `isSameLiveEditor` when the
 * identity matters too (a read scheduled against a specific instance).
 *
 * Deliberately NOT a wrapper around `isSameLiveEditor`: that one also
 * compares against a captured instance, which is meaningless for a read that
 * just wants whatever is current. See docs/details/editor-focus.md.
 */
export function liveEditor(editor: Editor | null | undefined): Editor | null {
  return editor && !editor.isDestroyed ? editor : null;
}

/**
 * The ONE reader for "which editor instance, if it is still alive", for a caller
 * that holds BOTH shapes of the instance — the reactive prop and the accessor.
 *
 * The prop and the getter are both real inputs and they answer different
 * questions. The prop is about ORDERING rather than tracking: `Editor.svelte`
 * re-binds it on mount and on the load-failure retry, so reading the prop
 * makes the surface itself re-evaluate; the getter stays as the fallback for a
 * host that passes neither. A surface with one accessor does not need this
 * fold at all — `makeEditorSeam` takes the accessor alone.
 *
 * **What neither input tracks is the CARET.** `editor.isActive('table')` and
 * friends read ProseMirror, not Svelte, so no amount of prop plumbing makes a
 * `$derived` containing one re-run when the selection changes. That gap is
 * closed by `state/caret-tick.svelte.ts`, which `ContextBubble` reads in
 * exactly the two deriveds that need it.
 *
 * See docs/details/editor-focus.md §Reactivity.
 */
export function resolveActiveEditor(
  editor: Editor | null | undefined,
  getEditor: () => Editor | null,
): Editor | null {
  return liveEditor(editor ?? getEditor());
}

/**
 * "Return the caret to the document from this surface" — the composition of
 * {@link resolveActiveEditor} and {@link focusEditor}, as one callable.
 *
 * Extracting the BODY left two call sites, which is the one place a two-line
 * composition can still drift: it is where someone re-derives "the editor this
 * surface was given".
 */
export function makeFocusDocument(getEditor: () => Editor | null): () => void {
  return () => focusEditor(getEditor());
}

/**
 * The whole editor SEAM a floating surface needs, in one call: the
 * `activeEditor()` accessor and the `focusDocument` reclaim.
 *
 * ONE accessor in, and it arrives as a GETTER — load-bearing rather than a
 * style preference: passing the instance by value would capture it at mount, so
 * every later read would answer for the one that existed then.
 *
 * **One input is the point of this signature.** It used to take a second,
 * optional `editor`-prop getter and fold the pair through
 * `resolveActiveEditor`'s precedence, so the `editor`/`getEditor` prop pair
 * travelled as two props through three call sites and the fold happened where
 * the arguments happened to land — a rule whose correctness was a property of
 * their ORDER. A caller that genuinely holds both shapes composes them where it
 * can see both: `makeEditorSeam(() => resolveActiveEditor(prop, get))`. A
 * surface with one accessor hands that over, and there is nothing to get wrong.
 *
 * A record rather than a tuple because both names are meaningful at every call
 * site.
 *
 * See docs/details/editor-focus.md §Reactivity: the accessor a surface hands over.
 */
export function makeEditorSeam(getEditor: () => Editor | null): {
  activeEditor: () => Editor | null;
  focusDocument: () => void;
} {
  // The getter arm of the fold, with the prop half simply absent — see
  // `resolveActiveEditor`.
  const activeEditor = (): Editor | null => resolveActiveEditor(undefined, getEditor);
  return { activeEditor, focusDocument: makeFocusDocument(activeEditor) };
}

/**
 * Hand the caret back, unless something else already took the surface.
 *
 * The four reclaim sites each asked two questions before calling
 * {@link deferDocumentRefocus}: "is another panel / bubble open?", and only then
 * "reclaim". All four asked the FIRST question the same way — an
 * `if (getOpenMenu()) return;` on the line above the call — and each supplied
 * its own probe: the panel slot for the find bar and the toolbar link form, the
 * bubble's own slot for the two bubble closes.
 *
 * That is one predicate with one parameter, and it is here because a site that
 * has to re-derive "am I meant to cancel" is a site that can answer wrongly. The
 * bubble's comment names the trap explicitly — the PANEL slot must not cancel a
 * bubble's reclaim, and a bubble re-open must — and that distinction belongs in
 * the CALLER's probe, which is why the probe stays a parameter rather than being
 * guessed from a menu id.
 *
 * The probe is passed to `deferDocumentRefocus` as its own `getOpenMenu`, so the
 * microtask re-checks the same slot the caller did: a close that is followed by
 * an open in the SAME turn is cancelled once, not twice by two mechanisms. See
 * docs/details/editor-focus.md §Focus reclaim.
 */
export function refocusIfSlotFree(opts: {
  getEditor: () => Editor | null;
  /** The slot this reclaim's surface competes with. Null or empty means the
   * caller has no slot to check and the reclaim always runs. */
  getOccupied: () => string | null | undefined;
}): void {
  const getOccupied = opts.getOccupied;
  if (getOccupied()) return;
  // `?? null` at the boundary: the probe is allowed to answer `undefined`
  // (an absent optional getter is exactly that) and `deferDocumentRefocus`
  // types its slot probe as `string | null`. Normalising here rather than
  // widening that signature keeps "no probe" one type at the call sites.
  deferDocumentRefocus({
    getEditor: opts.getEditor,
    getOpenMenu: () => getOccupied() ?? null,
  });
}
