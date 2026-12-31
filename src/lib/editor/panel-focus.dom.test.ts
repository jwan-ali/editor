/**
 *
 * `panel-focus.ts` has two exports feeding five production call sites —
 * MenuPanel, PalettePanel, TableGrid, `find.svelte.ts`'s close hook and
 * `context-menu.svelte.ts`'s link-form close — and it owns focus, which is the
 * easiest thing in the module to regress silently. Every branch below is one
 * that a plausible edit could break.
 */
import { describe, expect, it, beforeEach, afterEach, vi } from "vitest";

import { blankSourceComments, moduleSources as walkModule } from "./testing/fence-blank";

import {
  deferDocumentRefocus,
  escapeToClose,
  focusEditor,
  focusPanelOnOpen,
  isSameLiveEditor,
} from "./panel-focus";

/** Flush the microtask `deferDocumentRefocus` defers on. */
const flush = () => Promise.resolve().then(() => {});

type EditorStub = {
  isDestroyed: boolean;
  /** Every `focus(position, options)` call, so the scroll policy is assertable. */
  focusCalls: { position: unknown; options: unknown }[];
  chain: () => { focus: (sel?: unknown, o?: unknown) => { run: () => boolean } };
};

function mockEditor(): EditorStub {
  const focusCalls: { position: unknown; options: unknown }[] = [];
  return {
    isDestroyed: false,
    focusCalls,
    chain: () => ({
      focus: (position: unknown, options: unknown) => {
        focusCalls.push({ position, options });
        return { run: () => true };
      },
    }),
  };
}

/** A focusable row the panel can land on. */
function makePanel(count = 3): { root: HTMLElement; rows: HTMLButtonElement[] } {
  const root = document.createElement("div");
  const rows: HTMLButtonElement[] = [];
  for (let i = 0; i < count; i++) {
    const b = document.createElement("button");
    b.textContent = `row ${i}`;
    root.appendChild(b);
    rows.push(b);
  }
  document.body.appendChild(root);
  return { root, rows };
}

beforeEach(() => {
  document.body.replaceChildren();
});

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe("focusPanelOnOpen", () => {
  it("focuses the preferred row when focus is already inside the panel", () => {
    // The re-render case: a palette swap or a content change re-runs the
    // effect with focus parked in the panel.
    const { root, rows } = makePanel();
    rows[1]!.focus();
    expect(focusPanelOnOpen(root, null, "button")).toBe(true);
    expect(document.activeElement).toBe(rows[0]);
  });

  it("prefers the first enabled row when the preferred match is disabled", () => {
    const { root, rows } = makePanel();
    rows[0]!.setAttribute("disabled", "");
    rows[1]!.focus();
    expect(focusPanelOnOpen(root, null, "button")).toBe(true);
    expect(document.activeElement).toBe(rows[1]);
  });

  it("focuses nothing when every match is disabled", () => {
    const { root, rows } = makePanel();
    for (const r of rows) r.setAttribute("disabled", "");
    expect(focusPanelOnOpen(root, null, "button")).toBe(false);
  });

  it("reports an invalid selector instead of swallowing it forever", () => {
    // A malformed selector throws in EVERY engine, so this catch has no benign
    // cause: a typo or a class renamed in a component without the state module
    // following it turns keyboard focus-on-open into a silent no-op for the rest
    // of the process's life, so the DEV log names the selector.
    const { root } = makePanel();
    // `reportDegradation`, i.e. the module's one logging policy: DEV-only, on
    // `console.error`, with the selector in the label because the label is what
    // names the fault.
    const warn = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(focusPanelOnOpen(root, null, "button[")).toBe(false);
      if (import.meta.env.DEV) {
        expect(warn).toHaveBeenCalledWith(
          // The selector itself is in the LABEL, because it is what names the
          // fault; the thrown error rides beside it.
          expect.stringMatching(/panel focus selector is invalid.*button\[/),
          expect.anything(),
        );
      }
    } finally {
      warn.mockRestore();
    }
  });

  it("focuses on a keyboard-opened panel (the trigger matches :focus-visible)", () => {
    const { root, rows } = makePanel();
    const trigger = document.createElement("button");
    document.body.appendChild(trigger);
    trigger.focus();
    // jsdom has no :focus-visible heuristic, so stub the one call that
    // decides it. The conditional contract is the thing under test.
    trigger.matches = ((s: string) => s === ":focus-visible") as never;
    expect(focusPanelOnOpen(root, trigger, "button")).toBe(true);
    expect(document.activeElement).toBe(rows[0]);
  });

  it("leaves focus on the trigger for a mouse-opened panel", () => {
    const { root } = makePanel();
    const trigger = document.createElement("button");
    document.body.appendChild(trigger);
    trigger.focus();
    // Focus is on the trigger and it is NOT :focus-visible → mouse open.
    trigger.matches = (() => false) as never;
    expect(focusPanelOnOpen(root, trigger, "button")).toBe(false);
    expect(document.activeElement).toBe(trigger);
  });

  it("is a no-op without a root, a match, or a connected target", () => {
    const { root } = makePanel();
    expect(focusPanelOnOpen(null, null, "button")).toBe(false);
    expect(focusPanelOnOpen(root, null, ".nope")).toBe(false);

    // A target that has left the document: focusing it would strand
    // focus on a detached node.
    const detached = document.createElement("div");
    expect(focusPanelOnOpen(detached, null, "button")).toBe(false);
  });

  it("survives a throwing querySelector and a throwing :focus-visible", () => {
    const { root } = makePanel();
    const bad = {
      querySelector: () => {
        throw new Error("nope");
      },
    } as unknown as HTMLElement;
    expect(focusPanelOnOpen(bad, null, "button")).toBe(false);

    const trigger = document.createElement("button");
    document.body.appendChild(trigger);
    trigger.focus();
    trigger.matches = (() => {
      throw new Error("unsupported selector");
    }) as never;
    // Mouse-open path keeps focus rather than throwing out of onMount.
    expect(focusPanelOnOpen(root, trigger, "button")).toBe(false);
  });
});

describe("deferDocumentRefocus", () => {
  function stubChain(editor: EditorStub) {
    const run = vi.fn(() => true);
    editor.chain = () => ({ focus: () => ({ run }) });
    return run;
  }

  it("reclaims the document when focus would be lost to body", async () => {
    // The case the function exists for: a keyboard/✕ close unmounts the
    // panel that had focus, so activeElement falls back to body.
    const editor = mockEditor();
    const run = stubChain(editor);
    document.body.focus();
    deferDocumentRefocus({ getEditor: () => editor as never });
    await flush();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("reclaims when activeElement is a detached node (the unmounted panel)", async () => {
    const editor = mockEditor();
    const run = stubChain(editor);
    // A connected, non-body activeElement is left alone; a DETACHED one is
    // the unmounted panel, which is the case it must reclaim.
    const orphan = document.createElement("button");
    document.body.appendChild(orphan);
    orphan.focus();
    orphan.remove();
    deferDocumentRefocus({ getEditor: () => editor as never });
    await flush();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("leaves focus alone when it is parked on a live element", async () => {
    // An outside click's default focus, or a Tab move: the user moved
    // focus deliberately, so reclaiming would steal it from a host control.
    const editor = mockEditor();
    const run = stubChain(editor);
    const hostField = document.createElement("input");
    document.body.appendChild(hostField);
    hostField.focus();
    deferDocumentRefocus({ getEditor: () => editor as never });
    await flush();
    expect(run).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(hostField);
  });

  it("skips when another panel owns the slot, now or by the time the tick resolves", async () => {
    const editor = mockEditor();
    const run = stubChain(editor);
    let occupied: string | null = null;
    deferDocumentRefocus({ getEditor: () => editor as never, getOccupied: () => occupied });
    occupied = "color";
    await flush();
    expect(run).not.toHaveBeenCalled();
    deferDocumentRefocus({ getEditor: () => editor as never, getOccupied: () => "color" });
    await flush();
    expect(run).not.toHaveBeenCalled();
  });

  it("skips when the editor was torn down or swapped before the tick", async () => {
    const stale = mockEditor();
    const run = stubChain(stale);
    // Destroyed between the close and the tick.
    stale.isDestroyed = true;
    deferDocumentRefocus({ getEditor: () => stale as never });
    await flush();
    expect(run).not.toHaveBeenCalled();

    // Swapped: a remount (the load-failure Retry) builds a new Editor, and
    // focusing the old one would act on a detached document.
    //
    // BOTH editors must be untouched, and that is the half an assertion on the
    // OLD instance alone misses: the guard is "skip the reclaim entirely", so
    // the fresh instance is where the bug showed — a user who just rebuilt the
    // editor had the caret yanked into the document they were still looking at.
    const old = mockEditor();
    const oldRun = stubChain(old);
    const fresh = mockEditor();
    const freshRun = stubChain(fresh);
    let current: EditorStub = old;
    deferDocumentRefocus({ getEditor: () => current as never });
    current = fresh;
    await flush();
    expect(oldRun).not.toHaveBeenCalled();
    expect(freshRun).not.toHaveBeenCalled();
  });

  it("is a no-op without an editor, and contains a destroy race", async () => {
    deferDocumentRefocus({ getEditor: () => null });
    await flush();

    const editor = mockEditor();
    // Destroyed between the read and the chain call.
    editor.chain = () => ({
      focus: () => ({
        run: () => {
          throw new Error("destroyed");
        },
      }),
    });
    editor.isDestroyed = false;
    expect(() => deferDocumentRefocus({ getEditor: () => editor as never })).not.toThrow();
    await flush();
  });
});

describe("focusEditor", () => {
  it("passes scrollIntoView: false — reclaiming the caret is not showing it", () => {
    // The policy, and the reason this seam exists: tiptap's `focus` command
    // defaults to `scrollIntoView: true`, so a bare `chain().focus()` scrolls the
    // viewport to the caret, while every panel and find-bar close refocuses
    // without scrolling.
    const editor = mockEditor();
    expect(focusEditor(editor as never)).toBe(true);
    expect(editor.focusCalls).toEqual([
      { position: undefined, options: { scrollIntoView: false } },
    ]);
  });

  it("is the same policy the deferred reclaim uses", async () => {
    // One policy, two timings: both halves go through this function, so a
    // bubble's keyboard close and a panel's walk-away close cannot drift.
    const editor = mockEditor();
    document.body.focus();
    deferDocumentRefocus({ getEditor: () => editor as never });
    await flush();
    expect(editor.focusCalls).toEqual([
      { position: undefined, options: { scrollIntoView: false } },
    ]);
  });

  it("is a no-op for a missing, null or destroyed editor, and survives a throw", () => {
    expect(focusEditor(null)).toBe(false);
    expect(focusEditor(undefined)).toBe(false);
    const destroyed = mockEditor();
    destroyed.isDestroyed = true;
    expect(focusEditor(destroyed as never)).toBe(false);
    expect(destroyed.focusCalls).toEqual([]);
    // Torn down between the liveness read and the chain call.
    const racing = mockEditor();
    racing.chain = () => ({
      focus: () => ({
        run: () => {
          throw new Error("destroyed");
        },
      }),
    });
    expect(focusEditor(racing as never)).toBe(false);
  });
});

describe("isSameLiveEditor", () => {
  it("requires identity, and a live instance", () => {
    const a = mockEditor();
    const b = mockEditor();
    expect(isSameLiveEditor(() => a as never, a as never)).toBe(true);
    // A remount swaps the instance: the old one must not be used.
    expect(isSameLiveEditor(() => b as never, a as never)).toBe(false);
    expect(isSameLiveEditor(() => a as never, null)).toBe(false);
    a.isDestroyed = true;
    expect(isSameLiveEditor(() => a as never, a as never)).toBe(false);
  });
});

describe("escapeToClose", () => {
  it("closes on Escape and stops the key reaching the enclosing surface", () => {
    const close = vi.fn();
    const handler = escapeToClose(close);
    const e = new KeyboardEvent("keydown", { key: "Escape", cancelable: true, bubbles: true });
    handler(e);
    expect(close).toHaveBeenCalledTimes(1);
    // Load-bearing: the find bar and link form sit inside a panel whose own
    // keydown would otherwise close the panel as well.
    expect(e.cancelBubble).toBe(true);
  });

  it("ignores every other key", () => {
    const close = vi.fn();
    const handler = escapeToClose(close);
    for (const key of ["Enter", "a", "Tab", "ArrowDown", " "]) {
      handler(new KeyboardEvent("keydown", { key }));
    }
    expect(close).not.toHaveBeenCalled();
  });

  it("does not close mid-composition, and does not stop the key reaching the IME", () => {
    // Every control this is bound to is a real `<input>` (the find bar's
    // term field, the link form's text and URL fields). Escape is the IME's
    // cancel-candidate key, so closing here discards a half-typed word —
    // and `stopPropagation` would stop the composition being cancelled too.
    const close = vi.fn();
    const handler = escapeToClose(close);
    const e = new KeyboardEvent("keydown", {
      key: "Escape",
      cancelable: true,
      bubbles: true,
      isComposing: true,
    });
    handler(e);
    expect(close).not.toHaveBeenCalled();
    expect(e.cancelBubble).toBe(false);
  });

  it("reads the thunk at press time, so a swapped callback is honoured", () => {
    let current = vi.fn();
    const handler = escapeToClose(() => current());
    handler(new KeyboardEvent("keydown", { key: "Escape" }));
    const next = vi.fn();
    current = next;
    handler(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(current).toHaveBeenCalledTimes(1);
  });
});

describe("the liveness seam is the only way to read the instance", () => {
  // `liveEditor` exists because sites hand-wrote
  // `if (!editor || editor.isDestroyed) return`, in two operand orders, and one
  // of them read the wrong accessor entirely. Every one degrades quietly: a
  // destroyed instance is NON-NULL, so `?.` reads fine and `try` never fires,
  // and the cost is a snapshot of a torn-down document rather than a visible
  // error.
  //
  // The helpers below take a raw instance BY DESIGN and apply the check
  // themselves, so handing them one is correct, not an offence:
  // `focusEditor`, `isSameLiveEditor` (both in
  // panel-focus.ts), and the `withEditor` / `runContextAction` /
  // `applyTextColor` / `applyHighlight` dispatch surface (`actions.ts`).
  //
  // `activeEditor` is in that list too, for a DIFFERENT reason: it is what
  // `makeEditorSeam` returns, already checked.
  //
  // **Why these are two rules, and not one exemption.** A list applied to the
  // whole LINE is satisfied by the CONSUMER rather than by the accessor's own
  // name — and `focusEditor(getEditor())` matched it on both counts. So:
  // `activeEditor()` is legal anywhere (it IS the seam), and `getEditor()` is
  // legal only where a liveness check consumes it. Every other raw
  // read is an offence, whatever else the line contains.
  const ACTIVE_READ = /(?<![.\w])activeEditor\(\)/;
  const RAW_GETTER = /(?<![.\w])(?:opts\.)?getEditor\(\)/;
  /**
   * The places a raw getter is an INPUT rather than a shortcut.
   *
   * `makeEditorSeam` composes the liveness check with the focus reclaim.
   *
   * `createLinkFormState` is the same kind: the link
   * form's store takes the getter and applies the liveness check ITSELF
   * (`liveEditor(opts.getEditor())` on every read of the instance), so a
   * pass-through here is an input and not a shortcut.
   */
  const ACCESSOR_DEFINITION = /\b(?:makeEditorSeam|createLinkFormState)\s*\(/;

  it("fences every module that reads the editor without a liveness check", () => {
    const offenders: string[] = [];
    // The shared walker, `server/` included: the Word importer reads the
    // instance too, and a raw read there is the same quiet degradation.
    for (const { rel, source } of walkModule([".ts", ".svelte"], { includeServer: true })) {
      // The owner, and the module whose every entry point applies the
      // check internally (see the seam list above).
      if (rel === "panel-focus.ts" || rel === "actions.ts") continue;
      // Its getter is not the nullable live one: it binds late to the one editor the handle
      // belongs to. Writes ask `alive()` first, and reads stay open for a host's `onDestroy`.
      if (rel === "mount-handle.ts") continue;
      // Blank comments IN PLACE — every non-newline character becomes a
      // space, so a JSDoc paragraph (whose continuation lines each start
      // with `*`) cannot report an offence, line numbers stay true, and
      // a real read inside a template literal or string still is one.
      const lines = blankSourceComments(source).split("\n");
      lines.forEach((code, i) => {
        const line = code.replace(/^\s*\/\/.*$/, "");
        if (!line.trim()) return;
        // Already inside a liveness check: the call itself IS the guard.
        if (/\bliveEditor\s*\(/.test(line)) return;
        // The accessor alias — it is liveness-wrapped at its definition.
        if (ACTIVE_READ.test(line)) return;
        // A raw getter, which is only an input where the accessor that
        // folds it with the prop is defined.
        //
        // **The neighbourhood, not the line.** Testing the line ALONE is
        // this module's most repeated fence defect: the value it exempts is
        // invisible in the multi-line form prettier produces, and both
        // floating surfaces pass their inputs on their own lines. The window
        // is two lines either side — enough for a wrapped argument list and
        // its callee, not enough to excuse a read several statements away.
        // The fence's own regression case below is what this window must
        // NOT be widened to swallow.
        const window = lines.slice(Math.max(0, i - 2), i + 3).join("\n");
        if (RAW_GETTER.test(line) && ACCESSOR_DEFINITION.test(window)) return;
        if (RAW_GETTER.test(line)) {
          offenders.push(`${rel}:${i + 1}  ${line.trim()}`);
        }
      });
    }
    expect(offenders).toEqual([]);
  });

  it("the neighbourhood window does not excuse a read that is NOT a seam input", () => {
    // The instrument guarding the instrument. A window of ±2 lines is enough
    // for a wrapped argument list; this asserts it is not enough for a raw
    // read two statements after a seam name, which is the over-exemption a
    // line-based rule invites when it is widened to see multi-line calls.
    const lines = [
      "\tconst seam = makeEditorSeam(",
      "\t\t() => getEditor(),",
      "\t\t() => editor",
      "\t);",
      "\tconst rows = getEditor();",
    ];
    const windowAt = (i: number) => lines.slice(Math.max(0, i - 2), i + 3).join("\n");
    // The genuine input, three lines above its callee — exempt.
    expect(RAW_GETTER.test(lines[1]!) && ACCESSOR_DEFINITION.test(windowAt(1))).toBe(true);
    // A read on the line AFTER the call closes — the shape that must fail.
    expect(RAW_GETTER.test(lines[4]!) && ACCESSOR_DEFINITION.test(windowAt(4))).toBe(false);
  });

  it("fences the raw getter even when the line also names a seam", () => {
    // The regression, as an instrument. Exempting the whole line on a seam name
    // lets this line pass while doing the wrong thing; a fence whose exemption is
    // satisfied by a word that happens to be present is not reading the
    // construct.
    const line = "focusDocument: () => focusEditor(getEditor()),";
    expect(/\bfocusEditor\s*\(/.test(line)).toBe(true);
    expect(RAW_GETTER.test(line)).toBe(true);
    // It is an offence, and the sibling rule must therefore reach it.
    expect(ACTIVE_READ.test(line)).toBe(false);
    expect(line.includes("activeEditor()")).toBe(false);
  });
});
