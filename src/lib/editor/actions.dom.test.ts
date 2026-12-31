import { blankSourceComments, moduleSources as walkModule } from "./testing/fence-blank";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  applyHighlight,
  applyTextColor,
  createEditorActions,
  runContextAction,
  runSettled,
  withEditor,
} from "./actions";
import {
  contextActionFailedMessage,
  contextMenuRegistry,
  missingContextTypeWarning,
  unknownContextActionWarning,
} from "./menu-actions";
import { resetWarnOnceLedger, warnOnce } from "./warn-once";
import { readSource } from "./testing/read-source";

/** A registry entry for one test: `runContextAction` dispatches the built-ins only. */
function probe(action: (typeof contextMenuRegistry)[string]) {
  contextMenuRegistry[action.id] = action;
  return () => void delete contextMenuRegistry[action.id];
}

/**
 * The string a report actually reaches the console as.
 *
 * **The prefix is `reportDegradation`'s, not `contextActionFailedMessage`'s** —
 * the expectations name the COMPOSED string, so a regression that drops either
 * half (the seam stops prefixing, or the builder starts again) fails here.
 */
const loggedFailure = (id: string) => `Editor: ${contextActionFailedMessage(id)}`;

function stubEditor(runResult: boolean | undefined = undefined) {
  const calls: string[] = [];
  const chainObj: Record<string, unknown> = new Proxy(
    {},
    {
      get: (t, p) => {
        if (p === "run")
          return vi.fn(() => {
            calls.push("run");
            return runResult;
          });
        return vi.fn(() => chainObj);
      },
    },
  );
  return {
    calls,
    editor: {
      chain: () => chainObj,
      view: { posAtDOM: () => 0 },
      state: {
        selection: { from: 0, to: 0, empty: true },
        doc: { textBetween: () => "", nodeAt: () => null },
      },
      getAttributes: () => ({}),
    } as never,
  };
}

describe("withEditor", () => {
  it("no-ops without an editor and runs with one", () => {
    const fn = vi.fn();
    withEditor(null, fn);
    withEditor(undefined, fn);
    expect(fn).not.toHaveBeenCalled();
    const { editor } = stubEditor();
    withEditor(editor, fn);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("maps void (undefined) to true but preserves null/0/empty-string results", () => {
    const { editor } = stubEditor();
    expect(withEditor(editor, () => {})).toBe(true);
    expect(withEditor(editor, () => null)).toBe(null);
    expect(withEditor(editor, () => 0)).toBe(0);
    expect(withEditor(editor, () => "")).toBe("");
    expect(withEditor(editor, () => false)).toBe(false);
  });

  it('contains a throwing command and answers "it did not happen"', () => {
    // A tiptap command can throw when the editor was destroyed between the
    // liveness check and the call. Uncaught, that escapes the DOM click
    // handler: the menu closes, the command silently does nothing, and the
    // only trace is a console error.
    //
    // `false` is the answer — the SAME one a dead editor gives, so every
    // caller already handles it.
    //
    // THE MUTATION: dropping the `try`/`catch` fails this.
    const { editor } = stubEditor();
    expect(
      withEditor(editor, () => {
        throw new Error("command blew up");
      }),
    ).toBe(false);
  });

  it("refuses a MUTATING callback on a readonly editor, and still runs a read", () => {
    // `mutating` is the module's one readonly gate. It is opt-in because the
    // same seam serves reads (`getHTML`, `canUndo`, the selection), so an
    // unconditional check would refuse those in view mode — which is why the
    // assertion below is the PAIR, not the refusal alone.
    //
    // THE MUTATION: dropping the `isEditable` test from `withEditor` runs the
    // write anyway. Before the option existed the toolbar's twenty-two
    // commands had no such test at all, inert only because the bar is not
    // rendered in view mode.
    const { editor } = stubEditor();
    (editor as unknown as { isEditable: boolean }).isEditable = false;
    const fn = vi.fn();
    expect(withEditor(editor, fn, { mutating: true })).toBe(false);
    expect(fn).not.toHaveBeenCalled();
    expect(withEditor(editor, fn)).toBe(true);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("propagates a value type, not just the value (compile-time contract)", () => {
    // `withEditor` must NOT be TWO overloads — `(fn) => void` → `boolean`
    // first, generic `(fn) => T` → `T | boolean` second. TypeScript picks the
    // first applicable signature, and a value-returning callback is assignable
    // to a `void` parameter, so the value overload would be DEAD.
    //
    // `IsExactlyBoolean` is the assertion: it resolves to `true` only when the
    // type IS `boolean`, so the `= false` below is a compile error under an
    // overload pair. `pnpm check` is the runner for this case.
    //
    // Only the value case is asserted: a `() => {}` callback infers `T` as
    // `void`, so the void form honestly types as `void | boolean`.
    type IsExactlyBoolean<T> = [T] extends [boolean]
      ? [boolean] extends [T]
        ? true
        : false
      : false;

    const { editor } = stubEditor();
    const fromValue = withEditor(editor, () => "html");

    const valueIsNotMistyped: IsExactlyBoolean<typeof fromValue> = false;
    void valueIsNotMistyped;

    expect(fromValue).toBe("html");
    // A missing editor still reports `false` whatever the callback returns.
    expect(withEditor(null, () => "html")).toBe(false);
    expect(withEditor(null, () => {})).toBe(false);
  });
});

describe("runContextAction", () => {
  it("dispatches anchor-less table commands with the table fallback", () => {
    const { editor } = stubEditor();
    // deleteTable is caret-scoped: no ctx needed.
    expect(() => runContextAction(editor, "deleteTable")).not.toThrow();
    expect(() => runContextAction(editor, "deleteTable", { type: "table" })).not.toThrow();
  });

  it("dispatches anchored actions and warns in DEV on missing type", () => {
    const { editor } = stubEditor();
    const el = document.createElement("a");
    expect(() => runContextAction(editor, "removeLink", { type: "link", el })).not.toThrow();
    // Missing type with anchor: still dispatches (fallback) so clicks never no-op.
    expect(() => runContextAction(editor, "removeLink", { el } as never)).not.toThrow();
  });

  it("derives the fallback type from the anchor (href → link, src → image)", async () => {
    const seen: (string | undefined)[] = [];
    const release = probe({
      id: "__typeProbe",
      label: "Probe",
      run: (ctx) => void seen.push(ctx.type),
    });
    try {
      const { editor } = stubEditor();
      const el = document.createElement("a");
      runContextAction(editor, "__typeProbe", { el, href: "https://x.example" } as never);
      runContextAction(editor, "__typeProbe", { el, src: "/u/x.png" } as never);
      runContextAction(editor, "__typeProbe", { el } as never);
      expect(seen).toEqual(["link", "image", "table"]);
    } finally {
      release();
    }
  });

  it("no-ops for unknown ids and missing editors", () => {
    const { editor } = stubEditor();
    expect(() => runContextAction(editor, "nope")).not.toThrow();
    expect(() => runContextAction(null, "deleteTable")).not.toThrow();
  });

  // The readonly gate must have ONE spelling: a STRICT `=== true` beside a
  // truthiness test gives a host passing `readonly: 1` from plain JS
  // (which nothing validates) three answers to one
  // question — dispatched by the bubble, refused by `runContextAction`, and
  // dropped at render by `resolveMenuActions`.
  //
  // This walks the module so a FIFTH spelling cannot arrive, the same
  // derive-don't-enumerate shape as the `clearTimeout` and `isDetached` fences.
  it("reads an action's readonly flag in exactly one place, the definition", () => {
    const readers: string[] = [];
    for (const { rel, source } of walkModule([".ts", ".svelte"], { includeServer: true })) {
      if (rel === "menu-actions.ts") continue;
      blankSourceComments(source)
        .split("\n")
        .forEach((line, i) => {
          // The TYPE declaration is the definition's own neighbour.
          if (!/\baction\??\.showInReadonly\b/.test(line)) return;
          readers.push(`${rel}:${i + 1}  ${line.trim()}`);
        });
    }
    expect(readers).toEqual([]);
    // …and the definition itself is still there, so the fence cannot pass by
    // the field having been renamed out of existence.
    const menus = readSource(resolve(process.cwd(), "src/lib/editor/menu-actions.ts"));
    expect(menus).toMatch(/function actionAllowedInReadonly\s*\(/);
    expect(menus).toMatch(/action\.showInReadonly === true/);
  });

  it("blocks mutating actions on a readonly editor but keeps readonly ones", async () => {
    const run = vi.fn(() => true);
    const release = probe({
      id: "__readonlyProbe",
      label: "Probe",
      showInReadonly: true,
      run,
    });
    try {
      const { editor } = stubEditor();
      (editor as Record<string, unknown>).isEditable = false;
      // Built-in non-mutating action dispatches (empty selection → false
      // result, but still dispatched — the propagated result mirrors the
      // action outcome, not just registry lookup).
      const emptyResult = runContextAction(editor, "copyText");
      expect(emptyResult).toBe(false);
      const ed = editor as unknown as {
        state: {
          selection: { from: number; to: number; empty: boolean };
          doc: { textBetween: () => string };
        };
      };
      ed.state.selection = { from: 0, to: 5, empty: false };
      (ed.state.doc as { textBetween: () => string }).textBetween = () => "hello";
      const writeText = vi.fn(async () => {});
      const nav = navigator as unknown as { clipboard?: unknown };
      const origClipboard = nav.clipboard;
      Object.defineProperty(navigator, "clipboard", {
        value: { writeText },
        configurable: true,
      });
      try {
        expect(await runContextAction(editor, "copyText")).toBe(true);
      } finally {
        if (origClipboard === undefined) {
          // jsdom has no clipboard by default — remove the mock.
          delete nav.clipboard;
        } else {
          Object.defineProperty(navigator, "clipboard", {
            value: origClipboard,
            configurable: true,
          });
        }
      }
      // …mutating ones do not…
      expect(runContextAction(editor, "deleteTable", { type: "table" })).toBe(false);
      // …and a custom host action carrying the flag dispatches too.
      expect(runContextAction(editor, "__readonlyProbe", { type: "text" })).toBe(true);
      expect(run).toHaveBeenCalledTimes(1);
    } finally {
      release();
    }
  });

  it("returns true when dispatched, false for unknown ids and missing editors", () => {
    const { editor } = stubEditor();
    expect(runContextAction(editor, "deleteTable")).toBe(true);
    expect(runContextAction(editor, "nope")).toBe(false);
    expect(runContextAction(null, "deleteTable")).toBe(false);
    expect(runContextAction(undefined, "deleteTable")).toBe(false);
  });

  it("warns in DEV on unknown ids", () => {
    const { editor } = stubEditor();
    // `warnOnce` is module-level state, so a test that asserts a warning has to
    // start from a clean ledger — otherwise the assertion passes or fails
    // depending on which tests ran first.
    resetWarnOnceLedger();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      runContextAction(editor, "does-not-exist");
      // The shared `unknownContextActionWarning` string, asserted EQUAL to
      // the builder rather than `stringContaining` a local phrase: comparing
      // against the builder means the two surfaces can never drift, and it
      // still fails if the id is dropped from the message.
      expect(warn).toHaveBeenCalledWith(unknownContextActionWarning("does-not-exist"));
      expect(warn.mock.calls[0]![0]).toContain("does-not-exist");
    } finally {
      warn.mockRestore();
    }
  });

  it("says an unknown id ONCE, however many times it is dispatched", () => {
    // The reason `warnOnce` exists. `resolveMenuActions` runs inside a `$derived`
    // that re-evaluates on every `contextMenu` write, so an ungated warning
    // fired once per caret move — one typo producing hundreds of identical
    // lines, which buries the first occurrence. The dispatch surface latched
    // under a DIFFERENT key, so the same fault reported at both was reported
    // twice.
    const { editor } = stubEditor();
    resetWarnOnceLedger();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      for (let i = 0; i < 5; i++) runContextAction(editor, "does-not-exist");
      expect(warn).toHaveBeenCalledTimes(1);
      // The KEY is per fault, not global: a different id is a different mistake
      // and must still be reported, or the ledger would silence a second typo
      // the author had not seen yet.
      runContextAction(editor, "also-does-not-exist");
      expect(warn).toHaveBeenCalledTimes(2);
      expect(warn.mock.calls[1]![0]).toBe(unknownContextActionWarning("also-does-not-exist"));
    } finally {
      warn.mockRestore();
      resetWarnOnceLedger();
    }
  });

  it("gives the ledger a reset, and keeps it off the barrel", () => {
    // The reset is test-only. A host holding a reference could clear the ledger
    // and re-flood the console, which is harmless but means the "once" contract
    // stops being the module's to keep. `surface.dom.test.ts` pins the barrel's names.
    expect(typeof resetWarnOnceLedger).toBe("function");
    expect(warnOnce).toBeTypeOf("function");
  });

  it("warns in DEV on a missing type, from the shared builder", () => {
    // Same single-dialect discipline as the unknown-id case above: this one was
    // an inline template literal, and the module's only `console.*` call
    // without the `Editor: ` prefix.
    const { editor } = stubEditor();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const el = document.createElement("a");
    try {
      runContextAction(editor, "open", { el });
      expect(warn).toHaveBeenCalledWith(missingContextTypeWarning("open"));
    } finally {
      warn.mockRestore();
    }
  });

  it("logs a REJECTED async action instead of folding it to a silent false", async () => {
    // The fault that motivated `contextActionFailedMessage`. A host-registered
    // async action that rejects becomes `false` with no log, which is the same
    // value a DECLINED action returns, so the failure looked deliberate. The
    // synchronous throw on the same path was already logged.
    const boom = new Error("host upload failed");
    const release = probe({
      id: "__rejecting",
      label: "Rejecting",
      run: () => Promise.reject(boom),
    });
    const { editor } = stubEditor();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await expect(runContextAction(editor, "__rejecting")).resolves.toBe(false);
      expect(error).toHaveBeenCalledWith(loggedFailure("__rejecting"), boom);
    } finally {
      error.mockRestore();
      release();
    }
  });

  it("does NOT log a declined async action", async () => {
    // The other direction, so the test above is not passing for the wrong
    // reason: `false` is a decline, not a fault, and logging it would make the
    // real faults unfindable.
    const release = probe({
      id: "__declining",
      label: "Declining",
      run: () => Promise.resolve(false),
    });
    const { editor } = stubEditor();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await expect(runContextAction(editor, "__declining")).resolves.toBe(false);
      expect(error).not.toHaveBeenCalled();
    } finally {
      error.mockRestore();
      release();
    }
  });

  it("counts an async action that resolves to nothing as done", async () => {
    const release = probe({ id: "__asyncVoid", label: "Async", run: async () => {} });
    const { editor } = stubEditor();
    try {
      await expect(runContextAction(editor, "__asyncVoid")).resolves.toBe(true);
    } finally {
      release();
    }
  });

  it("logs a SYNCHRONOUS throw with the same shared string", () => {
    const boom = new Error("host action threw");
    const release = probe({
      id: "__throwing",
      label: "Throwing",
      run: () => {
        throw boom;
      },
    });
    const { editor } = stubEditor();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(runContextAction(editor, "__throwing")).toBe(false);
      expect(error).toHaveBeenCalledWith(loggedFailure("__throwing"), boom);
    } finally {
      error.mockRestore();
      release();
    }
  });
});

/** A `focusedChain` stub: `focus()` returns the chain, each command returns a
 * terminal `{ run }`. Typed as `Record<string, Mock>` so the tests can assert on
 * the individual calls without an `unknown` at every property read. */
function makeChainStub() {
  const chain = {
    focus: vi.fn(),
    setColor: vi.fn(),
    unsetColor: vi.fn(),
  } as Record<string, ReturnType<typeof vi.fn>>;
  chain.focus!.mockReturnValue(chain);
  chain.setColor!.mockReturnValue({ run: () => true });
  chain.unsetColor!.mockReturnValue({ run: () => true });
  return chain;
}

describe("applyMark normalises an empty colour to unset", () => {
  // THE MUTATION THIS GUARDS: dropping the `hex === '' ? null : hex` line.
  // Without it `isSafeCssColor('')` is `false` (length guard) and `applyMark`
  // returns `false` — "the colour was rejected" — for the very value the next
  // line, `hex ? set : unset`, reads as a request to REMOVE the colour.
  it("applyTextColor('') unsets rather than reporting a rejection", () => {
    const chain = makeChainStub();
    const editor = { isEditable: true, chain: () => chain } as never;
    expect(applyTextColor(editor, "")).toBe(true);
    expect(chain.setColor).not.toHaveBeenCalled();
    expect(chain.unsetColor).toHaveBeenCalled();
  });

  it("a non-empty invalid colour is still a rejection", () => {
    // The other direction, so the normalisation is not a widening.
    const chain = makeChainStub();
    const editor = { isEditable: true, chain: () => chain } as never;
    expect(applyTextColor(editor, "red; position: fixed")).toBe(false);
    expect(chain.setColor).not.toHaveBeenCalled();
    expect(chain.unsetColor).not.toHaveBeenCalled();
  });
});

describe("runSettled", () => {
  /** What `runSettled` answered, what it reported, and what `onSettled` was told. */
  async function settle(
    run: () => unknown,
    options: { signal?: AbortSignal; onSettled?: (ok: boolean) => void } = {},
  ) {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const onSettled = vi.fn(options.onSettled);
    try {
      const answer = runSettled("__probe", run, { ...options, onSettled });
      return {
        sync: typeof answer === "boolean",
        ok: await answer,
        reported: error.mock.calls,
        told: onSettled.mock.calls.flat(),
      };
    } finally {
      error.mockRestore();
    }
  }
  const boom = new Error("host action failed");
  const thrown = () => {
    throw boom;
  };

  it("takes everything but `false` for success, at once or later", async () => {
    for (const [value, ok] of [
      [undefined, true],
      [true, true],
      [null, true],
      [false, false],
    ] as const) {
      const now = { sync: true, ok, reported: [], told: [ok] };
      expect(await settle(() => value), String(value)).toEqual(now);
      expect(await settle(() => Promise.resolve(value)), String(value)).toEqual({
        ...now,
        sync: false,
      });
    }
  });

  it("reports a fault once, answers `false`, and does not call `onSettled`", async () => {
    // `onSettled` closes the bubble. After a fault the action never gave an answer.
    const hostile = Object.defineProperty({}, "then", { get: thrown });
    const rejecting = { then: (_: unknown, reject: (reason: unknown) => void) => reject(boom) };
    for (const [kind, run, sync] of [
      ["a throw", thrown, true],
      ["a `then` that throws when read", () => hostile, true],
      ["a rejection", () => Promise.reject(boom), false],
      ["a thenable that rejects", () => rejecting, false],
    ] as const) {
      expect(await settle(run), kind).toEqual({
        sync,
        ok: false,
        reported: [[loggedFailure("__probe"), boom]],
        told: [],
      });
    }
  });

  it("does not let `onSettled` throw or reject at the caller", async () => {
    // The callers float the promise from an `onclick`.
    for (const run of [() => true, () => Promise.resolve(true)]) {
      const { ok, reported } = await settle(run, { onSettled: thrown });
      expect(ok).toBe(false);
      expect(reported).toEqual([[loggedFailure("__probe"), boom]]);
    }
  });

  it("does not report an abort of its own signal", async () => {
    const aborted = new DOMException("stopped", "AbortError");
    const signal = AbortSignal.abort();
    const quiet = await settle(() => Promise.reject(aborted), { signal });
    expect(quiet).toMatchObject({ ok: false, reported: [] });
    // Only that: another fault after the abort, and an abort nobody asked for, are faults.
    expect((await settle(() => Promise.reject(boom), { signal })).reported).toHaveLength(1);
    expect((await settle(() => Promise.reject(aborted))).reported).toHaveLength(1);
  });

  it("BOUNDARY: waits as long as the action does", async () => {
    // It never rejects, which is not a promise that it settles.
    const pending = Symbol("pending");
    const outcome = await Promise.race([
      runSettled("__hang", () => ({ then: () => {} })),
      new Promise((resolve) => setTimeout(() => resolve(pending), 50)),
    ]);
    expect(outcome).toBe(pending);
  });
});

describe("applyTextColor / applyHighlight", () => {
  it("sets and unsets colors without an editor crash", () => {
    const { editor, calls } = stubEditor();
    applyTextColor(editor, "#ef4444");
    applyTextColor(editor, null);
    applyHighlight(editor, "#fef08a");
    applyHighlight(editor, null);
    expect(calls.length).toBe(4);
    applyTextColor(null, "#ef4444");
    applyHighlight(undefined, "#fef08a");
  });

  it("propagates failed commands and rejects unsafe style values", () => {
    const failed = stubEditor(false);
    expect(applyTextColor(failed.editor, "#ef4444")).toBe(false);
    expect(applyHighlight(failed.editor, "#fef08a")).toBe(false);
    const editor = stubEditor(true).editor;
    expect(applyTextColor(editor, "red; position: fixed")).toBe(false);
    expect(applyHighlight(editor, "url(https://example.com/x)")).toBe(false);
  });
});

describe("createEditorActions", () => {
  it("binds helpers to a lazy getter", () => {
    const { editor } = stubEditor();
    let current: unknown = null;
    const actions = createEditorActions(() => current as never);
    const fn = vi.fn();
    actions.withEditor(fn);
    expect(fn).not.toHaveBeenCalled();
    current = editor;
    actions.withEditor(fn);
    expect(fn).toHaveBeenCalledTimes(1);
    actions.applyTextColor("#ef4444");
    actions.applyHighlight(null);
    actions.runContextAction("deleteTable", { type: "table" });
  });

  it("gates both URL-consuming readonly actions on isSafeHref", () => {
    // `open` and `copy` are the only two actions that act on an anchor
    // destination. Both are `readonly`, so they dispatch over legacy
    // stored content that predates `hasSafeContentAttributes` — a
    // `javascript:` href that renders as inert text in the bubble still
    // reached the clipboard.
    const { editor } = stubEditor();
    for (const id of ["open", "copy"] as const) {
      for (const href of ["javascript:alert(1)", "data:text/html,<script>", ""]) {
        const result = runContextAction(editor, id, { type: "link", href });
        expect(result, `${id} ${href}`).toBe(false);
      }
      // A safe href still dispatches.
      expect(runContextAction(editor, id, { type: "link", href: "/kb/page" }), id).not.toBe(false);
    }
  });
});
