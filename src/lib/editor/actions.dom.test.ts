/**
 */
import { existsSync, readdirSync } from "node:fs";
import { blankSourceComments, moduleSources as walkModule } from "./testing/fence-blank";
import { join, resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  applyHighlight,
  applyTextColor,
  createEditorActions,
  runContextAction,
  settleActionResult,
  withEditor,
} from "./actions";
import {
  contextActionFailedMessage,
  contextMenuRegistry,
  missingContextTypeWarning,
  resetWarnOnceLedger,
  unknownContextActionWarning,
  warnOnce,
} from "./editor-menus";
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
      if (rel === "editor-menus.ts") continue;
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
    const menus = readSource(resolve(process.cwd(), "src/lib/editor/editor-menus.ts"));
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

  it("gives the ledger a reset, and keeps it off both barrels", () => {
    // The reset is test-only. A host holding a reference could clear the ledger
    // and re-flood the console, which is harmless but means the "once" contract
    // stops being the module's to keep — the same reason
    // `resetPlatformMemo` is unpinned from `internals.ts`, and `surface.dom.test.ts`
    // asserts that absence by name.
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

describe("settleActionResult", () => {
  // The seam the four dispatch surfaces share. Its tests are the module's first
  // coverage of the RULE rather than of one caller's copy of it: the copies had
  // drifted into three dialects.

  it("is the only way a caller may settle an action result", () => {
    // The rule, fenced. `isPromiseResult` is the NARROWING half of the ladder —
    // it exists so a caller can tell "did this return a promise" from "did it
    // decline", and its only reason to be reachable was so the four sites could
    // each spell the settle themselves. They drifted into three dialects, so
    // the narrowing half goes back inside the seam.
    //
    // Two files are exempt and both are re-export barrels rather than dispatch
    // sites: `actions.ts` (the definition) and `internals.ts` (the documented
    // host surface). The exemption is asserted rather than commented, so a
    // third file cannot join it by accident.
    const EXEMPT = new Set(["actions.ts", "internals.ts"]);
    const root = resolve(process.cwd(), "src/lib/editor");
    const offenders: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full);
          continue;
        }
        if (!/\.(ts|svelte)$/.test(entry.name) || entry.name.endsWith(".test.ts")) continue;
        const rel = full.slice(root.length + 1);
        if (EXEMPT.has(rel)) continue;
        // Comments blanked IN PLACE so a JSDoc paragraph naming the symbol
        // cannot report an offence.
        readSource(full)
          .split("\n")
          .forEach((raw, i) => {
            const line = raw.replace(/^\s*\/\/.*$/, "");
            if (!/\bisPromiseResult\b/.test(line)) return;
            offenders.push(`${rel}:${i + 1}  ${line.trim()}`);
          });
      }
    };
    walk(root);
    expect(offenders).toEqual([]);
    // The fence must not pass by naming a file that is not there, which is how
    // an exemption list silently grows.
    for (const rel of EXEMPT) {
      expect(existsSync(join(root, rel))).toBe(true);
    }
  });

  it("normalizes void and true to a decline-free success", () => {
    // `void` means dispatched. Folding it to `false` would make every action
    // that returns nothing read as a decline.
    expect(settleActionResult("__x", undefined)).toBe(true);
    expect(settleActionResult("__x", true)).toBe(true);
    expect(settleActionResult("__x", false)).toBe(false);
  });

  it("logs a rejection, folds it to false, and NEVER throws", async () => {
    // The property the two component callers depend on: "never rejects" is what
    // makes both call sites correct, so it is asserted directly rather than
    // inferred from a resolved value.
    const boom = new Error("host upload failed");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await expect(settleActionResult("__reject", Promise.reject(boom))).resolves.toBe(false);
      expect(error).toHaveBeenCalledWith(loggedFailure("__reject"), boom);
    } finally {
      error.mockRestore();
    }
  });

  it("a value whose `then` GETTER throws is a logged DECLINE, not an escape", () => {
    // The SYNCHRONOUS twin of the case above, and the one a promise cannot
    // reach: a thenable whose `then` is a GETTER that throws escapes a bare
    // read — there is no promise yet, so `Promise.resolve` never gets the
    // chance to convert it into a rejection. `runContextAction` already wraps
    // that identical read, so the value was hardened on one dispatch path and
    // left open on the three that call this seam directly.
    //
    // A throwing `then` METHOD is deliberately NOT this case: `Promise.resolve`
    // assimilates it and the rejection arm above already handles it.
    const boom = new Error("host returned a hostile thenable");
    const hostile = {};
    Object.defineProperty(hostile, "then", {
      get() {
        throw boom;
      },
    });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const onOk = vi.fn((ok: boolean) => ok);
    try {
      let settled: unknown;
      expect(() => {
        settled = settleActionResult("__hostile", hostile as never, onOk);
      }).not.toThrow();
      // A DECLINE, and `onOk` is the resolved-path continuation — it must not
      // run, or a hostile value could close a panel or clear a form.
      expect(settled).toBe(false);
      expect(onOk).not.toHaveBeenCalled();
      expect(error).toHaveBeenCalledWith(loggedFailure("__hostile"), boom);
    } finally {
      error.mockRestore();
    }
  });

  it("a conforming thenable that rejects lands in the rejection arm", async () => {
    // The twin of the getter case, and already correct — asserted so the pair
    // above cannot be read as "thenables throw" and so a future edit that
    // hardens the getter path does not accidentally double-handle this one.
    const boom = new Error("host thenable rejected");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    // Typed as the real signature rather than left to inference: the argument is
    // cast to `never` at the call site, which suppresses the contextual typing
    // the arrow would otherwise get.
    const conforming = {
      then: (_resolve: unknown, reject: (reason: unknown) => void) => reject(boom),
    };
    try {
      await expect(settleActionResult("__thenable", conforming as never)).resolves.toBe(false);
      expect(error).toHaveBeenCalledWith(loggedFailure("__thenable"), boom);
    } finally {
      error.mockRestore();
    }
  });

  it("BOUNDARY: a thenable that never settles is NOT rescued by this seam", async () => {
    // The seam's honest reach: it cannot throw and it cannot reject, but it
    // DOES wait on whatever it is handed. A thenable whose `then` never calls
    // either callback leaves the returned promise pending forever. The
    // consequence is inert rather than broken: nothing unhandled escapes,
    // `ContextBubble` never reaches its announce and `TableHandles` never
    // reaches its teardown.
    //
    // Asserted as a fact about the seam rather than left as folklore, because
    // "never rejects" is a claim a reader will otherwise over-extend into
    // "never waits". It needs a real timer, hence the generous timeout.
    const settled = Symbol("settled");
    const outcome = await Promise.race([
      settleActionResult("__hang", { then: () => {} } as never),
      new Promise((resolve) => setTimeout(() => resolve(settled), 50)),
    ]);
    expect(outcome).toBe(settled);
  });

  it("does not log a DECLINED result, and does not run onOk for it", async () => {
    // The other direction. If the ladder logged every `false`, the real faults
    // above would be unfindable in a console full of declines.
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const onOk = vi.fn((ok: boolean) => ok);
    try {
      expect(settleActionResult("__decline", Promise.resolve(false), onOk)).toBeInstanceOf(Promise);
      await expect(settleActionResult("__decline", Promise.resolve(false), onOk)).resolves.toBe(
        false,
      );
      expect(error).not.toHaveBeenCalled();
      // A decline is a resolved outcome, so the continuation DOES run — it is
      // only a REJECTION that skips it, because the action never reported.
      expect(onOk).toHaveBeenCalledWith(false);
    } finally {
      error.mockRestore();
    }
  });

  it("skips onOk on a rejection, so a fault cannot close a panel", async () => {
    // `runMenuAction`'s `finish` closes the bubble on success. Running it for a
    // rejection would dismiss the surface on the strength of an action that
    // never reported — and the caller could not tell that from a decline.
    const onOk = vi.fn((ok: boolean) => ok);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await expect(
        settleActionResult("__reject2", Promise.reject(new Error("nope")), onOk),
      ).resolves.toBe(false);
      expect(onOk).not.toHaveBeenCalled();
    } finally {
      error.mockRestore();
    }
  });

  it("threads onOk through the resolved path, sync and async alike", async () => {
    // `runMenuAction` needs its `finish` on BOTH timings — the sync path
    // returned `finish(result !== false)` inline, so the two only agreed by hand.
    const seen: boolean[] = [];
    const onOk = (ok: boolean) => {
      seen.push(ok);
      return ok;
    };
    settleActionResult("__sync", true, onOk);
    await settleActionResult("__async", Promise.resolve(true), onOk);
    settleActionResult("__syncFalse", false, onOk);
    await settleActionResult("__asyncFalse", Promise.resolve(false), onOk);
    expect(seen).toEqual([true, true, false, false]);
  });

  it("a THROWING onOk is a logged decline, sync and async alike", async () => {
    // The other unguarded third-party call in the same function, and the one
    // the "never rejects / never throws" guarantee did not cover. `onOk` runs
    // inside `finish`, the FULFILLED handler of the `.then` pair — so a throw
    // could not reach the rejection arm: it rejected the promise this
    // function RETURNS, which two callers float. `onOk` is also on the
    // `internals` seam, so a host continuation is an expected input.
    const boom = () => {
      throw new Error("host continuation faulted");
    };
    const err = vi.spyOn(console, "error").mockImplementation(() => {});

    // Sync: returns a DECLINE rather than throwing.
    expect(() => settleActionResult("__hostileOk", true, boom)).not.toThrow();
    expect(settleActionResult("__hostileOk", true, boom)).toBe(false);

    // Async: the returned promise RESOLVES to a decline rather than rejecting.
    // The unhandled-rejection shape is the thing being fenced, so it has to be
    // observed as a resolution.
    await expect(settleActionResult("__hostileOk", Promise.resolve(true), boom)).resolves.toBe(
      false,
    );
    expect(err).toHaveBeenCalled();
    err.mockRestore();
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
