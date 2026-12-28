// Editor action helpers — the single dispatch surface every editor control
// goes through instead of each component re-implementing "is there an editor
// yet?" and the context-menu registry lookup.
//
// Two vocabularies live here: `withEditor(fn)` for caret-scoped commands and
// `runContextAction(id)` for registry dispatch. Both are factory-bound to the
// lazily-created editor instance, so `Editor.svelte` hands out ONE object and
// tests can drive it with a stub. See docs/details/editor-public-surface.md.

import type { Editor } from "@tiptap/core";
import { isSafeCssColor } from "./constants.js";
import { liveEditor } from "./panel-focus.js";
import {
  actionAllowedInReadonly,
  contextActionFailedMessage,
  lookupOrWarn,
  missingContextTypeWarning,
  warnOnce,
  type MenuTargetType,
} from "./editor-menus.js";
import type { ContextMenuActionCtx } from "./editor-menus.js";

import { focusedChain } from "./menu-dom.js";
import { reportDegradation } from "./state/defer.js";
import { runSignal } from "./run-signal.js";
/** Dispatch + read seam as a bound prop: void callbacks report `true`/`false`,
 * value callbacks propagate their value (`false` when no editor was ready).
 * One type for the components that take it as a prop, and for
 * `createEditorActions().withEditor` below. */
export type WithEditor = <T>(fn: (editor: Editor) => T, options?: WithEditorOptions) => T | boolean;

/** `mutating` declares that the callback WRITES to the document.
 *
 * Opt-in, because the same seam is how components READ (`getHTML`, `canUndo`,
 * the selection), and an unconditional readonly guard would refuse those too.
 * See {@link withEditor}. */
type WithEditorOptions = { mutating?: boolean };

/** Run `fn` against the editor when one exists; silent no-op before mount.
 * Void callbacks report dispatch (`true`/`false`); value callbacks propagate the
 * value (`false` when no editor was ready). Reads can go through one prop
 * instead of threading `getEditor` alongside.
 *
 * **A throw is contained here.** `fn` is a tiptap command (or a chain
 * `.run()`), and a command can throw when the editor was destroyed between
 * the liveness check and the call — a teardown race. Uncaught, that escapes
 * the DOM click handler: the menu closes, the command silently does nothing,
 * and the only trace is a console error with no report.
 *
 * `false` is the honest answer — "it did not happen" — and it is the SAME
 * answer a dead editor gives, so every caller already handles it. That is why
 * the guard belongs here and not at each call site: the toolbar, the menu
 * panel, the link form and the image form all dispatch through this one
 * function, and the context-action path has its own ladder because it has to
 * settle a PROMISE as well.
 *
 * `reportDegradation` is DEV-only: this is a hot path (every toolbar press
 * dispatches through it), and a fault there is a fault per press — a
 * production log would be noise that buries the first occurrence.
 *
 * It does NOT guard on `isEditable` by default — reads go through this seam
 * too. A mutating callback passes `{ mutating: true }` and gets the readonly
 * refusal before it runs, reported as the same `false` a dead editor gives.
 *
 * ONE signature, deliberately — two overloads do not work here: a
 * value-returning callback is assignable to a `void`-returning parameter type,
 * so TypeScript picks the void overload first and the value form is
 * unreachable. See docs/details/editor-public-surface.md. */
export function withEditor<T>(
  editor: Editor | null | undefined,
  fn: (editor: Editor) => T,
  options?: WithEditorOptions,
): T | boolean {
  const live = liveEditor(editor);
  if (!live) return false;
  // **`mutating` is the ONE home for "may a readonly document be written?"**,
  // and it belongs here rather than at each call site because this is the
  // surface every caret-scoped command is dispatched through: the toolbar's
  // twenty-two commands passed NO readonly check at all (inert by accident of
  // the bar not being rendered in view mode, not by construction), while
  // `applyMark` carried its own copy of the test one function away. A future
  // command that mutates, added to `Toolbar.cmd` or anywhere else, now either
  // declares itself or is visibly assuming edit mode.
  if (options?.mutating && live.isEditable === false) return false;
  try {
    const result = fn(live);
    return result === undefined ? true : result;
  } catch (error) {
    reportDegradation("editor command failed.", error);
    return false;
  }
}

/** Anchor + flags for {@link runContextAction}. `el`/`href`/`src` come from
 * `Partial<Omit<ContextMenuActionCtx,'editor'>>`; `type` is re-declared here
 * because a programmatic caller can dispatch with a `type` and no anchor. */
export type RunContextActionCtx = Partial<Omit<ContextMenuActionCtx, "editor" | "signal">> & {
  type?: MenuTargetType;
};

/** Narrow an action's return value to a promise (async copy actions). */
export function isPromiseResult(value: unknown): value is PromiseLike<unknown> {
  if (value === null || (typeof value !== "object" && typeof value !== "function")) return false;
  return typeof (value as PromiseLike<unknown>).then === "function";
}

/**
 * Settle an action result — the ONE ladder from "the action returned" to "did
 * it work".
 *
 * `false` is a DECLINE (the action ran and said no); a REJECTION is a fault,
 * so it is logged DEV-only and folded to `false`. It NEVER rejects and NEVER
 * throws — the property the callers depend on.
 *
 * It does NOT promise to SETTLE: a host thenable whose `then` invokes neither
 * callback leaves the promise pending forever. `onOk` runs on the resolved
 * path only, so a rejection cannot close a panel or clear a form.
 *
 * See docs/details/editor-context-menus.md §The dispatch ladder.
 */
export function settleActionResult(
  id: string,
  result: void | boolean | PromiseLike<unknown>,
  onOk?: (ok: boolean) => boolean,
  signal?: AbortSignal,
): boolean | Promise<boolean> {
  const finish = (raw: unknown): boolean => {
    const ok = raw !== false;
    if (!onOk) return ok;
    try {
      // `onOk` is a host continuation, so it is wrapped for the same reason
      // the promise read below is: it cannot fault its caller.
      return onOk(ok);
    } catch (error) {
      reportDegradation(contextActionFailedMessage(id), error);
      return false;
    }
  };
  let pending: boolean;
  try {
    pending = isPromiseResult(result);
  } catch (error) {
    // An uninspectable value cannot be settled, so it cannot be reported as
    // done — but it is a fault about the ACTION, not about the caller.
    reportDegradation(contextActionFailedMessage(id), error);
    return false;
  }
  if (pending) {
    // Two arms, not three. `finish` wraps `onOk`, so the fulfilled handler
    // cannot throw and a trailing `.catch` would be unreachable.
    return Promise.resolve(result).then(finish, (error: unknown) => {
      // A `fetch` given the signal rejects once it aborts, which is no fault.
      if (!(signal?.aborted && (error as Error | null)?.name === "AbortError")) {
        reportDegradation(contextActionFailedMessage(id), error);
      }
      return false;
    });
  }
  return finish(result);
}

/**
 * Run one dispatch attempt through the shared ladder: contained throw, then
 * `settleActionResult`.
 *
 * **This is the ONE place "the action was called" becomes "did it work".**
 * Two things can go wrong on the way — the call itself can throw, and the value
 * it returned can be a promise that rejects — and every dispatch surface has to
 * answer both. `runContextAction` below and `TableHandles`' band arm both call
 * HERE rather than spelling the pair out, which is what keeps the sync arm and
 * the rejection arm from being added to one site and forgotten at the other.
 *
 * Never rejects, never throws: the property every caller depends on.
 */
export function runSettled(
  id: string,
  run: () => void | boolean | Promise<void | boolean>,
  signal?: AbortSignal,
): boolean | Promise<boolean> {
  let result: void | boolean | Promise<void | boolean>;
  try {
    result = run();
  } catch (error) {
    // The action never returned, so there is no result to settle. Reported
    // with the same shared string every other arm uses, so a fault reads
    // alike whichever surface dispatched it.
    reportDegradation(contextActionFailedMessage(id), error);
    return false;
  }
  return settleActionResult(id, result, undefined, signal);
}

/**
 * Dispatch a context-menu registry action by id. Returns the action's result
 * (`false` for unknown ids / missing editors / unsafe-URL rejects; `true`
 * for void dispatches; the Promise for async copy actions). Callers ignoring
 * the result keep fire-and-forget behavior.
 * `ctx` supplies the menu anchor (el/href/src) when one exists. Caret-driven
 * dispatches (table handle header toggles, delete-table) pass none — callers
 * should be explicit about `type: 'table'` when no anchor is involved.
 *
 * Readonly guard: mutating actions no-op on a non-editable editor. Actions
 * flagged `readonly` (the built-in `open`/`copy`/`copyText`, plus any
 * host action carrying the flag) still dispatch so
 * readonly bubbles keep working; programmatic callers must not use this to
 * mutate a readonly doc.
 */
export function runContextAction(
  editor: Editor | null | undefined,
  id: string,
  ctx: RunContextActionCtx = {},
): boolean | Promise<boolean> {
  // `lookupOrWarn` — the ONE "resolve an id, and if it is unknown warn once"
  // ladder. The ledger key (`unknown-action:${id}`) and the miss value are the
  // two halves that MUST agree across every caller, so one typo is reported
  // once rather than once per site. The miss is dev-warned through the shared
  // ledger while production keeps rendering: a registry typo must not
  // silently render a dead button.
  const action = lookupOrWarn(id);
  if (!action) return false;
  // Copied out, not read through `action.run` at the call: a narrowed property
  // is not narrowed inside the closure below, and the guard that makes the
  // call safe is three lines up.
  const run = action.run;
  if (!run) return false;
  const live = liveEditor(editor);
  if (!live) return false;
  if (live.isEditable === false && !actionAllowedInReadonly(action)) return false;
  // Anchor-bearing dispatches must name their target type — dev-warn so new
  // anchors don't hide behind the fallback below. Production still
  // dispatches with an anchor-derived fallback (href → link, src → image,
  // else table) so a click never silently no-ops. The state path
  // (`context-menu.runMenuAction`) always passes the exact `menu.type` and
  // strips geometry itself; this fallback exists for programmatic callers
  // (handle bubbles, tests) that dispatch without a menu — never a silent
  // no-op, never a guessed route in the state path.
  //
  // The test is the SAME set the fallback reads, so a link- or image-bearing
  // dispatch that passes none of them warns nothing.
  const carriesAnchor =
    typeof ctx.el !== "undefined" ||
    typeof ctx.href !== "undefined" ||
    typeof ctx.src !== "undefined";
  if (!ctx.type && carriesAnchor) {
    // `warnOnce`, not a bare `console.warn`: a host whose action omits
    // `ctx.type` dispatches it on EVERY click, so the same fault would print
    // hundreds of identical lines and bury the first occurrence. Keyed by id
    // so two offending actions each still report once.
    warnOnce(`missing-ctx-type:${id}`, missingContextTypeWarning(id));
  }
  // Strip a runtime `ctx.editor` (the type omits it, but JS callers can
  // still pass one): the explicit `editor` arg always wins. `type` is spread
  // last so an explicit-but-undefined ctx.type cannot clobber the fallback.
  const { editor: _ignored, type, ...rest } = ctx as RunContextActionCtx & { editor?: unknown };
  // `runSettled` owns the whole "called → did it work" ladder: the action's own
  // throw, the thenable with a throwing `then` getter, and the REJECTION arm
  // (which is a fault, not a decline, so it is logged). Every guard is a guard;
  // this one call is the only place a third party's return value is inspected,
  // and it is the same call `TableHandles`' band arm makes. See
  // docs/details/editor-context-menus.md §The dispatch ladder.
  const signal = runSignal(live);
  return runSettled(
    id,
    () =>
      run({
        editor: live,
        ...rest,
        type: type ?? (rest.href ? "link" : rest.src ? "image" : "table"),
        signal,
      }),
    signal,
  );
}

/** Shared body of the two mark appliers below, so the `isSafeCssColor`
 * validation and the `{ mutating: true }` declaration exist once and a change
 * to one cannot miss the other. The readonly refusal itself is `withEditor`'s
 * now — this function no longer re-tests `isEditable`.
 *
 * **`hex === ''` is `null`, not a colour.** The validation runs before the
 * `hex ? set : unset` branch below, and `isSafeCssColor('')` is `false` on its
 * length guard — so an empty string would be reported as a rejected colour
 * while the next line reads it as a good "remove the colour". `null` is the
 * documented unset value on the `internals` seam, and a host building it from a
 * form field can easily produce `''`. */
function applyMark(
  editor: Editor | null | undefined,
  hex: string | null,
  set: (chain: ReturnType<Editor["chain"]>, hex: string) => boolean,
  unset: (chain: ReturnType<Editor["chain"]>) => boolean,
): boolean {
  const color = hex === "" ? null : hex;
  if (color !== null && !isSafeCssColor(color)) return false;
  return (
    withEditor(
      editor,
      (e) => {
        const chain = focusedChain(e);
        return color ? set(chain, color) : unset(chain);
      },
      { mutating: true },
    ) !== false
  );
}

/** Apply a text color (null = unset) to the caret's selection. No-op on readonly. */
export function applyTextColor(editor: Editor | null | undefined, hex: string | null): boolean {
  return applyMark(
    editor,
    hex,
    (chain, value) => chain.setColor(value).run(),
    (chain) => chain.unsetColor().run(),
  );
}

/**
 * Toggle a highlight (null = unset) on the caret's selection. No-op on readonly.
 *
 * The ink over `hex` is `--ed-on-tint` (constant dark in both themes — see
 * tokens.css), because every `HIGHLIGHT_COLORS` entry is a pastel. A dark tint
 * here renders dark-on-dark, and an inline style cannot be fenced.
 */
export function applyHighlight(editor: Editor | null | undefined, hex: string | null): boolean {
  return applyMark(
    editor,
    hex,
    (chain, value) => chain.toggleHighlight({ color: value }).run(),
    (chain) => chain.unsetHighlight().run(),
  );
}

/**
 * Bind the helpers above to a lazily-created editor (the instance only exists
 * after the tiptap chunk loads, so every caller needs a getter).
 */
export function createEditorActions(getEditor: () => Editor | null) {
  return {
    withEditor: (<T>(fn: (editor: Editor) => T, options?: WithEditorOptions) =>
      withEditor(getEditor(), fn, options)) satisfies WithEditor,
    runContextAction: (id: string, ctx?: RunContextActionCtx) =>
      runContextAction(getEditor(), id, ctx),
    applyTextColor: (hex: string | null) => applyTextColor(getEditor(), hex),
    applyHighlight: (hex: string | null) => applyHighlight(getEditor(), hex),
  };
}

export type EditorActions = ReturnType<typeof createEditorActions>;
