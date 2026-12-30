// How every control reaches the editor: `withEditor(fn)` for a command at the caret,
// `runContextAction(id)` for an action of the menus. See docs/details/editor-public-surface.md.

import type { Editor } from "@tiptap/core";
import { isSafeCssColor } from "./constants.js";
import { liveEditor } from "./panel-focus.js";
import {
  actionAllowedInReadonly,
  contextActionFailedMessage,
  lookupOrWarn,
  missingContextTypeWarning,
} from "./menu-actions.js";
import { warnOnce } from "./warn-once.js";
import type { MenuTargetType } from "./menu-config.js";
import type { ContextMenuActionCtx } from "./menu-actions.js";

import { focusedChain } from "./menu-dom.js";
import { reportDegradation } from "./state/defer.js";
import { runSignal } from "./run-signal.js";
/** `withEditor`, bound to an editor. A callback without a value reports whether it ran. */
export type WithEditor = <T>(fn: (editor: Editor) => T, options?: WithEditorOptions) => T | boolean;

/**
 * `mutating` declares that the callback WRITES. Opt-in, because components read through this too.
 */
type WithEditorOptions = { mutating?: boolean };

/**
 * Run `fn` on the editor. `false` when there is none, when a read-only document would be written to
 * (`mutating`), and when the command throws, which a teardown in between can cause.
 *
 * ONE signature: with two overloads TypeScript would always choose the one without a value. See
 * docs/details/editor-public-surface.md.
 */
export function withEditor<T>(
  editor: Editor | null | undefined,
  fn: (editor: Editor) => T,
  options?: WithEditorOptions,
): T | boolean {
  const live = liveEditor(editor);
  if (!live) return false;
  // The ONE check for writing to a read-only document.
  if (options?.mutating && live.isEditable === false) return false;
  try {
    const result = fn(live);
    return result === undefined ? true : result;
  } catch (error) {
    reportDegradation("editor command failed.", error);
    return false;
  }
}

/** What the action is about. `type` may stand alone, for a caller without an anchor. */
type RunContextActionCtx = Partial<Omit<ContextMenuActionCtx, "editor" | "signal">> & {
  type?: MenuTargetType;
};

/** Narrow an action's return value to a promise (async copy actions). */
function isPromiseResult(value: unknown): value is PromiseLike<unknown> {
  if (value === null || (typeof value !== "object" && typeof value !== "function")) return false;
  return typeof (value as PromiseLike<unknown>).then === "function";
}

/**
 * Did an action's result mean it worked? `false` is a refusal, and a rejection is a fault, which is
 * reported. It never rejects and never throws, but it stays pending as long as the action does. See
 * docs/details/editor-context-menus.md §The dispatch ladder.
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
 * Run an action and settle its result: the ONE way from "it was called" to "it worked", for the
 * menus and the table handles. Never rejects, never throws.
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
    reportDegradation(contextActionFailedMessage(id), error);
    return false;
  }
  return settleActionResult(id, result, undefined, signal);
}

/**
 * Run an action of the menus by id. Returns its result: `false` for an unknown id, for a missing
 * editor and for an unsafe URL.
 *
 * In a read-only editor only the actions marked `readonly` run.
 */
export function runContextAction(
  editor: Editor | null | undefined,
  id: string,
  ctx: RunContextActionCtx = {},
): boolean | Promise<boolean> {
  const action = lookupOrWarn(id);
  if (!action) return false;
  // Copied, because the closure below would lose the narrowing.
  const run = action.run;
  if (!run) return false;
  const live = liveEditor(editor);
  if (!live) return false;
  if (live.isEditable === false && !actionAllowedInReadonly(action)) return false;
  // A dispatch with an anchor should name its type. In DEV one that does not is warned about; it
  // still runs, with a type taken from the anchor.
  const carriesAnchor =
    typeof ctx.el !== "undefined" ||
    typeof ctx.href !== "undefined" ||
    typeof ctx.src !== "undefined";
  if (!ctx.type && carriesAnchor) {
    // Once per id: it happens on every click.
    warnOnce(`missing-ctx-type:${id}`, missingContextTypeWarning(id));
  }
  // A caller in plain JS may pass an `editor`; ours wins. `type` last, so that an undefined one
  // does not replace the fallback.
  const { editor: _ignored, type, ...rest } = ctx as RunContextActionCtx & { editor?: unknown };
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

/**
 * Shared by the two below. `''` counts as `null`, "no colour", and not as a colour that was
 * refused.
 */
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
 * Highlight the selection; `null` removes it. The text on it is `--ed-on-tint`, which is dark in
 * both themes, so a tint has to be light.
 */
export function applyHighlight(editor: Editor | null | undefined, hex: string | null): boolean {
  return applyMark(
    editor,
    hex,
    (chain, value) => chain.toggleHighlight({ color: value }).run(),
    (chain) => chain.unsetHighlight().run(),
  );
}

/** The helpers above for an editor that loads later, hence the getter. */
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
