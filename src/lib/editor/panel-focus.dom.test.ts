/**
 * `panel-focus.ts` owns where focus goes for the panels, the find bar and the link form. Each
 * branch below is one that a plausible edit could break.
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
    // A malformed selector throws everywhere, so this has no benign cause and would disable
    // focus-on-open silently: the log names the selector.
    const { root } = makePanel();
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

    // A remount builds a new editor, so the reclaim is skipped entirely: BOTH the old and the new
    // one stay untouched.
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
    // tiptap's `focus` scrolls to the caret by default; the panel and find closes refocus without
    // scrolling.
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
    // Escape cancels an IME composition, so while composing it must neither close nor stop
    // propagation.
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
  // `liveEditor` is the one liveness check: a destroyed editor is non-null, so a missed check reads
  // a torn-down document without an error.
  //
  // The helpers that take a raw instance and check it themselves are fine to hand one to:
  // `focusEditor`, `isSameLiveEditor` and the `actions.ts` dispatch surface; `activeEditor` is
  // already checked.
  //
  // Two rules, not one list on the line: `activeEditor()` is legal anywhere, `getEditor()` only
  // where a liveness check consumes it.
  const ACTIVE_READ = /(?<![.\w])activeEditor\(\)/;
  const RAW_GETTER = /(?<![.\w])(?:opts\.)?getEditor\(\)/;
  /**
   * Where a raw getter is an input: `makeEditorSeam` and `createLinkFormState`, which apply the
   * check themselves.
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
        // A raw getter is exempt only near its consumer: two lines either side, since the formatter
        // puts arguments on their own lines.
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
    // The window itself: two lines do not excuse a raw read two statements after a seam name.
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
    // A seam name elsewhere on the line must not excuse the read.
    const line = "focusDocument: () => focusEditor(getEditor()),";
    expect(/\bfocusEditor\s*\(/.test(line)).toBe(true);
    expect(RAW_GETTER.test(line)).toBe(true);
    // It is an offence, and the sibling rule must therefore reach it.
    expect(ACTIVE_READ.test(line)).toBe(false);
    expect(line.includes("activeEditor()")).toBe(false);
  });
});
