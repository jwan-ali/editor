/**
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Editor } from "@tiptap/core";
import { tick } from "svelte";
import { FIND_DEBOUNCE_MS } from "./find.svelte";
import { createTestFindState } from "../testing/find-state";
import { createPanelState } from "./panel.svelte";
import { setFindRegexValidator } from "../find-regex";
import { DEFAULT_MESSAGES } from "../messages";

/** rAF stubbed into an array and flushed by hand, so that no case depends on the clock. */
let frames: FrameRequestCallback[] = [];
let cancelled: number[] = [];
let nextFrameId = 1;

beforeEach(() => {
  frames = [];
  cancelled = [];
  nextFrameId = 1;
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    frames.push(cb);
    return nextFrameId++;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => {
    cancelled.push(id);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** Run every queued frame, including frames a frame schedules. */
function flushFrames() {
  let guard = 0;
  while (frames.length > 0 && guard++ < 10) {
    const batch = frames;
    frames = [];
    for (const cb of batch) cb(performance.now());
  }
}

/**
 * A stand-in for the find extension. Its setters write through to storage, as the real ones do, or
 * the next `find.sync` would rewind a toggle. A caller's command wins.
 */
function mockEditor(storage?: Record<string, unknown>, cmds: Record<string, unknown> = {}) {
  const commands: Record<string, unknown> = {
    goToNextResult: vi.fn(),
    goToPreviousResult: vi.fn(),
    replace: vi.fn(),
    replaceAll: vi.fn(),
    undo: vi.fn(),
    clearSearch: vi.fn(),
    ...cmds,
  };
  const writes: [name: string, key: string][] = [
    ["setSearchTerm", "searchTerm"],
    ["setReplaceTerm", "replaceTerm"],
    ["setCaseSensitive", "caseSensitive"],
    ["setWholeWord", "wholeWord"],
    ["setUseRegex", "useRegex"],
  ];
  for (const [name, key] of writes) {
    if (name in commands) continue;
    commands[name] = vi.fn((value: unknown) => {
      if (storage) storage[key] = value;
    });
  }
  return {
    storage: { findAndReplace: storage },
    commands,
    state: { doc: { content: { size: 50 } } },
    // scrollToCurrentMatch reads coords from the view (never the DOM);
    // jsdom has no layout, so any finite pair works.
    view: { coordsAtPos: () => ({ top: 10, bottom: 26, left: 0, right: 0 }) },
  } as unknown as import("@tiptap/core").Editor;
}

/** Scroll container with a no-op scrollTo — jsdom has no layout engine. */
function makeContainer(): HTMLElement {
  const el = document.createElement("div");
  (el as unknown as { scrollTo: () => void }).scrollTo = () => {};
  return el;
}

describe("find state", () => {
  it("destroy releases the bound input, so it retains no DOM node", () => {
    // The node is bound first, or the check would be vacuous.
    const ed = mockEditor({ results: [], currentIndex: -1 });
    const s = createTestFindState({
      getEditor: () => ed,
      getContainerEl: () => null,
      getReadonly: () => false,
    });
    s.input = document.createElement("input");
    expect(s.input).not.toBeNull();
    s.destroy();
    expect(s.input).toBeNull();
    // Teardown stays idempotent: the shell can fan destroy out more than once
    // (a remount racing an unmount), and the second pass must not throw.
    expect(() => s.destroy()).not.toThrow();
  });

  it("refuses every entry point after destroy, so a rewiring host cannot mutate the document", () => {
    // THE MUTATION: deleting `if (!latch.guard()) return` from any arm. Every handler reaches the
    // document, so `replaceAll` on a destroyed store would rewrite it. See
    // docs/details/editor-find-replace.md § "The teardown latch".
    const ed = mockEditor({ results: [], currentIndex: -1 });
    const s = createTestFindState({
      getEditor: () => ed,
      getContainerEl: () => null,
      getReadonly: () => false,
    });
    s.term = "needle";
    s.setReplaceTerm("replacement");
    s.sync();

    s.destroy();

    // EVERY command the bar can reach.
    const cmds = ed.commands as unknown as Record<string, ReturnType<typeof vi.fn>>;
    const commands = [
      "setSearchTerm",
      "setReplaceTerm",
      "setCaseSensitive",
      "setWholeWord",
      "setUseRegex",
      "goToNextResult",
      "goToPreviousResult",
      "replace",
      "replaceAll",
      "undo",
      "clearSearch",
    ];
    for (const name of commands) expect(cmds[name], name).toBeDefined();
    for (const name of commands) cmds[name]!.mockClear();

    // The methods.
    s.applyTerm();
    s.applyTermDebounced();
    s.setReplaceTerm("other");
    s.toggleOption("case");
    s.step(1);
    s.replaceCurrent();
    s.replaceAll();
    s.undoReplaceAll();
    s.clearSearch();
    s.scrollToCurrentMatch();
    s.sync();
    // And the setters, which an unmounting component writes through.
    s.term = "later";
    s.setReplaceTerm("later");
    s.input = document.createElement("input");

    for (const name of commands) {
      expect(cmds[name], `${name} must not run after destroy`).not.toHaveBeenCalled();
    }
    expect(s.input, "no retained node after destroy").toBeNull();

    // And the reported session state is released.
    expect(s.term).toBe("");
    expect(s.replaceTerm).toBe("");
    // `-1` and not `0`: the index is the position of the CURRENT match, and
    // there is none. The panel renders `find.index + 1` against `find.total`,
    // so a `0` with no results would be a counter starting at one for
    // nothing.
    expect(s.index).toBe(-1);
    expect(s.total).toBe(0);
    expect(s.caseSensitive).toBe(false);
    expect(s.regex).toBe(false);
    expect(s.patternRefused).toBe(false);
  });

  it("the close hook refuses after destroy, so teardown schedules no caret reclaim", async () => {
    // `afterClosed` is an entry point, so it is latched: `shell.destroy()` tears `find` down before
    // `panel`, whose destroy fires this hook.
    const clearSearch = vi.fn();
    const run = vi.fn();
    const ed = {
      storage: {},
      commands: { clearSearch },
      chain: () => ({ focus: () => ({ run }) }),
    } as unknown as import("@tiptap/core").Editor;
    const s = createTestFindState({
      getEditor: () => ed,
      getContainerEl: () => null,
      getReadonly: () => false,
    });

    s.destroy();
    s.close();

    // The reclaim is deferred a microtask, so give it the turn it would take.
    await Promise.resolve();
    await Promise.resolve();
    expect(run, "no caret reclaim scheduled during teardown").not.toHaveBeenCalled();
    // `destroy()` clears the extension's search itself, exactly once: the close that follows is
    // refused.
    expect(clearSearch, "destroy retires the extension search itself").toHaveBeenCalledTimes(1);
  });

  it("a CLOSE still reclaims the caret and clears the extension search (non-vacuity)", async () => {
    // Without this, "afterClosed never focuses" would satisfy the test above —
    // audit lesson §3: a gate needs a test that a SAFE value PASSES.
    const clearSearch = vi.fn();
    const run = vi.fn();
    const ed = {
      storage: {},
      commands: { clearSearch },
      chain: () => ({ focus: () => ({ run }) }),
    } as unknown as import("@tiptap/core").Editor;
    const s = createTestFindState({
      getEditor: () => ed,
      getContainerEl: () => null,
      getReadonly: () => false,
    });
    s.close();
    await vi.waitFor(() => expect(run).toHaveBeenCalled());
    // With the latch open, a plain close clears it.
    expect(clearSearch, "a plain close still clears the extension search").toHaveBeenCalledTimes(1);
  });

  it("syncFindState reads extension storage", () => {
    const ed = mockEditor({
      currentIndex: 2,
      results: [1, 2, 3],
      caseSensitive: true,
      wholeWord: false,
      useRegex: true,
    });
    const s = createTestFindState({
      getEditor: () => ed,
      getContainerEl: () => null,
      getReadonly: () => false,
    });
    s.sync();
    expect(s.total).toBe(3);
    expect(s.index).toBe(2);
    expect(s.caseSensitive).toBe(true);
    expect(s.regex).toBe(true);
    expect(s.wholeWord).toBe(false);
  });

  it("syncFindState defaults currentIndex to -1 when missing", () => {
    const ed = mockEditor({ results: [], caseSensitive: false, wholeWord: false, useRegex: false });
    const s = createTestFindState({
      getEditor: () => ed,
      getContainerEl: () => null,
      getReadonly: () => false,
    });
    s.sync();
    expect(s.index).toBe(-1);
  });

  it("clamps the index to a real match when the extension reports results but no current one", () => {
    // The counter shows `index + 1`, so `-1` with results would read `0/N`. A host's extension may
    // report that, and it becomes `0`.
    const ed = mockEditor({
      results: [
        { from: 1, to: 4 },
        { from: 9, to: 12 },
      ],
      currentIndex: null,
      caseSensitive: false,
      wholeWord: false,
      useRegex: false,
    });
    const s = createTestFindState({
      getEditor: () => ed,
      getContainerEl: () => null,
      getReadonly: () => false,
    });
    s.sync();
    expect(s.total).toBe(2);
    expect(s.index).toBe(0);
  });

  it("clamps an index that points past the end of the result set", () => {
    // The other half of the same invariant: an index is a POSITION in the
    // set, so one that names nothing is not an index.
    const ed = mockEditor({
      results: [{ from: 1, to: 4 }],
      currentIndex: 9,
      caseSensitive: false,
      wholeWord: false,
      useRegex: false,
    });
    const s = createTestFindState({
      getEditor: () => ed,
      getContainerEl: () => null,
      getReadonly: () => false,
    });
    s.sync();
    expect(s.total).toBe(1);
    expect(s.index).toBe(0);
  });

  it("syncFindState is no-op without editor or storage", () => {
    const s1 = createTestFindState({
      getEditor: () => null,
      getContainerEl: () => null,
      getReadonly: () => false,
    });
    expect(() => s1.sync()).not.toThrow();
    const ed = mockEditor(undefined);
    (ed as unknown as { storage: unknown }).storage = {};
    const s2 = createTestFindState({
      getEditor: () => ed,
      getContainerEl: () => null,
      getReadonly: () => false,
    });
    expect(() => s2.sync()).not.toThrow();
  });

  it("toggleFindOption flips case and calls command", () => {
    const setCaseSensitive = vi.fn();
    const ed = mockEditor(
      { currentIndex: 0, results: [], caseSensitive: false, wholeWord: false, useRegex: false },
      { setCaseSensitive, setWholeWord: vi.fn(), setUseRegex: vi.fn() },
    );
    const s = createTestFindState({
      getEditor: () => ed,
      getContainerEl: makeContainer,
      getReadonly: () => false,
    });
    s.toggleOption("case");
    expect(setCaseSensitive).toHaveBeenCalledWith(true);
  });

  it("stepFind calls goToNextResult / goToPreviousResult", () => {
    const goToNextResult = vi.fn();
    const goToPreviousResult = vi.fn();
    const ed = mockEditor(
      { currentIndex: 0, results: [1], caseSensitive: false, wholeWord: false, useRegex: false },
      { goToNextResult, goToPreviousResult },
    );
    const s = createTestFindState({
      getEditor: () => ed,
      getContainerEl: makeContainer,
      getReadonly: () => false,
    });
    s.step(1);
    expect(goToNextResult).toHaveBeenCalled();
    s.step(-1);
    expect(goToPreviousResult).toHaveBeenCalled();
  });

  it("replaceCurrent guards on findTotal===0", () => {
    const replace = vi.fn();
    const ed = mockEditor(
      { currentIndex: -1, results: [], caseSensitive: false, wholeWord: false, useRegex: false },
      { replace },
    );
    const s = createTestFindState({
      getEditor: () => ed,
      getContainerEl: makeContainer,
      getReadonly: () => false,
    });
    s.sync();
    s.replaceCurrent();
    expect(replace).not.toHaveBeenCalled();
  });

  it("clearSearch delegates to editor", () => {
    const clearSearch = vi.fn();
    const ed = mockEditor({}, { clearSearch });
    const s = createTestFindState({
      getEditor: () => ed,
      getContainerEl: () => null,
      getReadonly: () => false,
    });
    s.clearSearch();
    expect(clearSearch).toHaveBeenCalled();
  });

  it("clearSearch retires the reported state too, not only the extension search", () => {
    // The exported verb serves a host rendering its own match list. Clearing
    // the extension's search while `find.total` / `find.index` / `replaceOutcome`
    // kept describing it left that host showing "1/12" and an Undo offer for a
    // search that no longer existed — the close path reset them by hand, which
    // a host had no way to copy.
    const storage = {
      results: [{}, {}, {}],
      currentIndex: 1,
      searchTerm: "cat",
      replaceTerm: "dog",
      caseSensitive: false,
      wholeWord: false,
      useRegex: false,
    };
    const ed = mockEditor(storage, {
      // Two of the three replaced: a real outcome line AND a result set that
      // still reports matches, so the reset below is not just "nothing was
      // there to reset".
      replaceAll: () => {
        storage.results = [{}];
        storage.currentIndex = 0;
        return true;
      },
    });
    const s = createTestFindState({
      getEditor: () => ed,
      getContainerEl: () => null,
      getReadonly: () => false,
    });
    s.term = "cat";
    s.applyTerm();
    expect(s.total, "the committed term reports its matches").toBe(3);
    s.setReplaceTerm("dog");
    s.replaceAll();
    expect(s.total, "the remaining match is reported").toBe(1);
    expect(s.replaceOutcome, "and the outcome with it").toBeTruthy();

    s.clearSearch();
    expect(s.total).toBe(0);
    expect(s.index).toBe(-1);
    expect(s.replaceOutcome, "no Undo offer for a retired search").toBe(null);
    s.destroy();
  });

  it("scrollToCurrentMatch clamps a stale position instead of throwing", async () => {
    // A keystroke between the find command and the scroll frame can leave
    // the match past the new document end, where coordsAtPos throws.
    const coordsAtPos = vi.fn((pos: number) => {
      if (pos > 10) throw new RangeError("Position out of range");
      return { top: 10, bottom: 26, left: 0, right: 0 };
    });
    const scrollTo = vi.fn();
    const container = document.createElement("div");
    (container as unknown as { scrollTo: (...args: unknown[]) => void }).scrollTo = scrollTo;
    const ed = {
      isDestroyed: false,
      state: { doc: { content: { size: 10 } } },
      storage: {
        findAndReplace: {
          currentIndex: 0,
          results: [{ from: 9999, to: 10005 }],
          caseSensitive: false,
          wholeWord: false,
          useRegex: false,
        },
      },
      commands: { clearSearch: vi.fn() },
      view: { coordsAtPos },
    } as unknown as import("@tiptap/core").Editor;
    const s = createTestFindState({
      getEditor: () => ed,
      getContainerEl: () => container,
      getReadonly: () => false,
    });
    s.scrollToCurrentMatch();
    flushFrames();
    // Clamped into range — never the stale 9999, and the scroll ran.
    expect(coordsAtPos).toHaveBeenCalledWith(10);
    expect(scrollTo).toHaveBeenCalledTimes(1);
    s.destroy();
  });

  it("scrollToCurrentMatch jumps instead of smoothing under reduced motion", async () => {
    const scrollTo = vi.fn();
    const container = document.createElement("div");
    (container as unknown as { scrollTo: (...args: unknown[]) => void }).scrollTo = scrollTo;
    const origMatchMedia = window.matchMedia;
    (window as unknown as { matchMedia: (q: string) => MediaQueryList }).matchMedia = (() => ({
      matches: true,
    })) as unknown as typeof window.matchMedia;
    try {
      const ed = {
        isDestroyed: false,
        state: { doc: { content: { size: 50 } } },
        storage: {
          findAndReplace: {
            currentIndex: 0,
            results: [{ from: 5, to: 8 }],
            caseSensitive: false,
            wholeWord: false,
            useRegex: false,
          },
        },
        commands: { clearSearch: vi.fn() },
        view: { coordsAtPos: () => ({ top: 10, bottom: 26, left: 0, right: 0 }) },
      } as unknown as import("@tiptap/core").Editor;
      const s = createTestFindState({
        getEditor: () => ed,
        getContainerEl: () => container,
        getReadonly: () => false,
      });
      s.scrollToCurrentMatch();
      flushFrames();
      expect(scrollTo).toHaveBeenCalledTimes(1);
      expect(scrollTo.mock.calls[0]![0]).toMatchObject({ behavior: "auto" });
      s.destroy();
    } finally {
      window.matchMedia = origMatchMedia;
    }
  });

  it("honors a reduced-motion change made AFTER the scroller was created", async () => {
    // Reduced motion can be switched while the editor lives, so it is read at each scroll.
    const scrollTo = vi.fn();
    const container = document.createElement("div");
    (container as unknown as { scrollTo: (...args: unknown[]) => void }).scrollTo = scrollTo;
    const origMatchMedia = window.matchMedia;
    let reduced = false;
    (window as unknown as { matchMedia: (q: string) => MediaQueryList }).matchMedia = (() => ({
      matches: reduced,
    })) as unknown as typeof window.matchMedia;
    try {
      const ed = {
        isDestroyed: false,
        state: { doc: { content: { size: 50 } } },
        storage: {
          findAndReplace: {
            currentIndex: 0,
            results: [{ from: 5, to: 8 }],
            caseSensitive: false,
            wholeWord: false,
            useRegex: false,
          },
        },
        commands: { clearSearch: vi.fn() },
        view: { coordsAtPos: () => ({ top: 10, bottom: 26, left: 0, right: 0 }) },
      } as unknown as import("@tiptap/core").Editor;
      const s = createTestFindState({
        getEditor: () => ed,
        getContainerEl: () => container,
        getReadonly: () => false,
      });
      reduced = true;
      s.scrollToCurrentMatch();
      flushFrames();
      expect(scrollTo.mock.calls[0]![0]).toMatchObject({ behavior: "auto" });
      s.destroy();
    } finally {
      window.matchMedia = origMatchMedia;
    }
  });

  it("scrollToCurrentMatch is a no-op for a destroyed editor", async () => {
    const coordsAtPos = vi.fn(() => ({ top: 10, bottom: 26, left: 0, right: 0 }));
    const ed = {
      isDestroyed: true,
      state: { doc: { content: { size: 10 } } },
      storage: {
        findAndReplace: {
          currentIndex: 0,
          results: [{ from: 5, to: 8 }],
          caseSensitive: false,
          wholeWord: false,
          useRegex: false,
        },
      },
      commands: {},
      view: { coordsAtPos },
    } as unknown as import("@tiptap/core").Editor;
    const s = createTestFindState({
      getEditor: () => ed,
      getContainerEl: makeContainer,
      getReadonly: () => false,
    });
    s.scrollToCurrentMatch();
    flushFrames();
    expect(coordsAtPos).not.toHaveBeenCalled();
    s.destroy();
  });

  it("invalid regex never reaches the extension and flags the bar", () => {
    const setSearchTerm = vi.fn();
    const storage = {
      currentIndex: 0,
      results: [],
      caseSensitive: false,
      wholeWord: false,
      useRegex: false,
    };
    const ed = mockEditor(storage, { setSearchTerm });
    const s = createTestFindState({
      getEditor: () => ed,
      getContainerEl: () => null,
      getReadonly: () => false,
    });
    s.toggleOption("regex");
    expect(s.regex).toBe(true);
    s.term = "(unclosed";
    s.applyTerm();
    expect(setSearchTerm).not.toHaveBeenCalled();
    expect(s.patternRefused).toBe(true);
    // A fixed pattern clears the flag and searches.
    s.term = "(closed)";
    s.applyTerm();
    expect(setSearchTerm).toHaveBeenCalledTimes(1);
    expect(s.patternRefused).toBe(false);
    s.destroy();
  });

  it("runs the result commands against the term the flush just pushed", () => {
    // `editor.commands` builds a fresh object per access, over a copy of the state, so `run`
    // flushes the pending term BEFORE reading it. `generation` stands in for the plugin state.
    let generation = 0;
    const ranAt: Record<string, number[]> = {
      goToNextResult: [],
      goToPreviousResult: [],
      replace: [],
      replaceAll: [],
    };
    const storage = {
      currentIndex: -1,
      results: [{ from: 1, to: 6 }],
      caseSensitive: false,
      wholeWord: false,
      useRegex: false,
    };
    const ed = {
      storage: { findAndReplace: storage },
      get commands() {
        const at = generation;
        return {
          setSearchTerm: () => {
            generation++;
          },
          setReplaceTerm: vi.fn(),
          setCaseSensitive: vi.fn(),
          setWholeWord: vi.fn(),
          setUseRegex: vi.fn(),
          clearSearch: vi.fn(),
          goToNextResult: () => ranAt.goToNextResult!.push(at),
          goToPreviousResult: () => ranAt.goToPreviousResult!.push(at),
          replace: () => ranAt.replace!.push(at),
          replaceAll: () => ranAt.replaceAll!.push(at),
        };
      },
      state: { doc: { content: { size: 50 } } },
      view: { coordsAtPos: () => ({ top: 10, bottom: 26, left: 0, right: 0 }) },
    } as unknown as import("@tiptap/core").Editor;
    const s = createTestFindState({
      getEditor: () => ed,
      getContainerEl: makeContainer,
      getReadonly: () => false,
    });
    // A pending debounced term is what makes the flush do work; with nothing
    // armed the whole question is vacuous.
    s.term = "gamma";
    s.applyTermDebounced();
    expect(generation).toBe(0);
    s.step(1);
    s.replaceCurrent();
    s.replaceAll();
    // Every one of them ran against generation 1 — the term the flush pushed
    // — not the 0 it would have inherited from a pre-flush read.
    expect(ranAt.goToNextResult).toEqual([1]);
    expect(ranAt.replace).toEqual([1]);
    expect(ranAt.replaceAll).toEqual([1]);
    s.destroy();
  });

  it("commits a PROGRAMMATIC term before a command acts on the result set", () => {
    // A host may set `find.term` and call a command without arming the debounce, which must still
    // flush. Asserted on the extension's storage.
    const storage: Record<string, unknown> = {
      results: [{ from: 1, to: 6 }],
      currentIndex: 0,
      searchTerm: "",
    };
    let termSeen: unknown;
    const ed = mockEditor(storage, {
      replaceAll: () => {
        termSeen = storage.searchTerm;
      },
    });
    const s = createTestFindState({
      getEditor: () => ed,
      getContainerEl: () => null,
      getReadonly: () => false,
    });
    s.term = "needle";
    expect(s.pending, "the box holds a term nobody committed").toBe(true);
    s.replaceAll();
    expect(termSeen, "the command ran against the flushed term").toBe("needle");
    expect(s.pending).toBe(false);
    s.destroy();
  });

  it("dispatches the option toggles onto the post-flush command snapshot", () => {
    // The same ordering rule.
    let generation = 0;
    const ranAt: Record<string, number> = {};
    const ed = {
      storage: {
        findAndReplace: {
          currentIndex: -1,
          results: [{ from: 1, to: 6 }],
          caseSensitive: false,
          wholeWord: false,
          useRegex: false,
        },
      },
      get commands() {
        const at = generation;
        return {
          setSearchTerm: () => {
            generation++;
          },
          setReplaceTerm: vi.fn(),
          setCaseSensitive: () => (ranAt.case = at),
          setWholeWord: () => (ranAt.word = at),
          setUseRegex: vi.fn(),
          clearSearch: vi.fn(),
          goToNextResult: vi.fn(),
          goToPreviousResult: vi.fn(),
          replace: vi.fn(),
          replaceAll: vi.fn(),
        };
      },
      state: { doc: { content: { size: 50 } } },
      view: { coordsAtPos: () => ({ top: 10, bottom: 26, left: 0, right: 0 }) },
    } as unknown as import("@tiptap/core").Editor;
    const s = createTestFindState({
      getEditor: () => ed,
      getContainerEl: makeContainer,
      getReadonly: () => false,
    });
    s.term = "gamma";
    s.applyTermDebounced();
    s.toggleOption("case");
    expect(ranAt.case).toBe(1);
    s.toggleOption("word");
    expect(ranAt.word).toBe(1);
    s.destroy();
  });

  it("stepFind is not gated on the match count, replace is", () => {
    // The steppers reach the extension although the mirror `find.total` is still 0; Replace stays
    // gated on the synced count.
    const goToNextResult = vi.fn();
    const replace = vi.fn();
    const replaceAll = vi.fn();
    const storage = {
      currentIndex: -1,
      results: [],
      caseSensitive: false,
      wholeWord: false,
      useRegex: false,
    };
    // Never synced by hand: find.total is 0 going in and stays 0 after the
    // flush reads this empty result set.
    const ed = mockEditor(storage, { goToNextResult, replace, replaceAll });
    const s = createTestFindState({
      getEditor: () => ed,
      getContainerEl: makeContainer,
      getReadonly: () => false,
    });
    s.step(1);
    expect(s.total).toBe(0);
    expect(goToNextResult).toHaveBeenCalledTimes(1);
    s.replaceCurrent();
    s.replaceAll();
    expect(replace).not.toHaveBeenCalled();
    expect(replaceAll).not.toHaveBeenCalled();
    s.destroy();
  });

  it("a closed bar keeps the replacement draft, and reopening re-pushes it", async () => {
    // The draft and the replace fold are kept across a close. The extension has no `replaceTerm` to
    // read back and may be re-wired, so `afterOpened` pushes the draft on every open.
    const storage = {
      currentIndex: -1,
      results: [],
      caseSensitive: false,
      wholeWord: false,
      useRegex: false,
      replaceTerm: "",
    };
    // A selection, or `afterOpened` would throw (and be swallowed) before the push under test.
    const ed = mockEditor(storage);
    (ed.state as unknown as { selection: unknown }).selection = {
      from: 0,
      to: 0,
      empty: true,
    };
    const panel = createPanelState({ getReadonly: () => false });
    const s = createTestFindState({
      getEditor: () => ed,
      getContainerEl: makeContainer,
      getReadonly: () => false,
      panel,
    });
    // Registered the way `shell.ts` does, so the close below really is
    // the path Escape and the ✕ button take rather than a direct call.
    s.setReplaceTerm("draft replacement");
    expect(s.replaceTerm).toBe("draft replacement");
    expect(storage.replaceTerm, "the term is pushed on write").toBe("draft replacement");

    // Close the way the panel hook does — the same path Escape and the ✕
    // button take.
    panel.openMenuForced("find", null);
    panel.closeMenu();
    expect(panel.openMenu, "the bar is closed").toBeNull();
    expect(s.replaceTerm, "the draft survives the close").toBe("draft replacement");

    storage.replaceTerm = "";
    panel.openMenuForced("find", null);
    await new Promise((r) => setTimeout(r, 0));
    expect(s.replaceTerm).toBe("draft replacement");
    expect(storage.replaceTerm, "reopening re-pushes the draft").toBe("draft replacement");
    s.destroy();
  });

  it("replace/step run with the find bar CLOSED, off the extension storage", () => {
    // The command path reads the extension's storage even while the bar is closed, when `find.sync`
    // does not run.
    const panel = createPanelState({ getReadonly: () => false });
    const goToNextResult = vi.fn();
    const storage = {
      currentIndex: 0,
      results: [
        { from: 1, to: 4 },
        { from: 9, to: 12 },
      ],
      caseSensitive: false,
      wholeWord: false,
      useRegex: false,
    };
    // The double collapses its results, since the count is the difference read from storage.
    const replaceAll = vi.fn(() => {
      storage.results = [];
    });
    const ed = mockEditor(storage, { replaceAll, goToNextResult });
    const s = createTestFindState({
      getEditor: () => ed,
      getContainerEl: makeContainer,
      getReadonly: () => false,
      panel,
    });
    // Nothing is open, and the transaction-driven mirror has never run: the
    // mirrors are exactly what `afterClosed` left behind.
    s.sync();
    expect(panel.openMenu).toBeNull();
    expect(s.total).toBe(0);
    // …and the commands still reach the extension, off its own storage.
    s.step(1);
    expect(goToNextResult).toHaveBeenCalledTimes(1);
    s.replaceAll();
    expect(replaceAll).toHaveBeenCalledTimes(1);
    expect(s.replaceOutcome).toBe("Replaced 2 matches.");
    s.destroy();
    panel.destroy();
  });

  it("forwards the regex mode when the extension does not already report it", () => {
    // The mode is pushed only if the extension's differs: here it has `true` and the bar wants
    // `false`, without the user touching the toggle.
    const setUseRegex = vi.fn();
    const ed = mockEditor(
      { currentIndex: 0, results: [1], caseSensitive: false, wholeWord: false, useRegex: true },
      { setUseRegex },
    );
    const s = createTestFindState({
      getEditor: () => ed,
      getContainerEl: makeContainer,
      getReadonly: () => false,
    });
    s.term = "plain text";
    s.applyTerm();
    expect(setUseRegex).toHaveBeenCalledWith(false);
    expect(setUseRegex).toHaveBeenCalledTimes(1);
    s.destroy();
  });

  it("pushes nothing when the extension already reports the wanted mode", () => {
    // `setUseRegex` dispatches a transaction, so an agreeing mode is not pushed.
    const setUseRegex = vi.fn();
    const ed = mockEditor(
      { currentIndex: 0, results: [1], caseSensitive: false, wholeWord: false, useRegex: false },
      { setUseRegex },
    );
    const s = createTestFindState({
      getEditor: () => ed,
      getContainerEl: makeContainer,
      getReadonly: () => false,
    });
    s.term = "plain text";
    s.applyTerm();
    expect(setUseRegex).not.toHaveBeenCalled();
    s.destroy();
  });

  it("pushes on the first commit when the extension reports no storage at all", () => {
    // When the mode cannot be read, ours is sent.
    const setUseRegex = vi.fn();
    const storage = {
      currentIndex: 0,
      results: [1],
      caseSensitive: false,
      wholeWord: false,
    };
    const ed = mockEditor(storage as never, { setUseRegex });
    const s = createTestFindState({
      getEditor: () => ed,
      getContainerEl: makeContainer,
      getReadonly: () => false,
    });
    s.term = "plain text";
    s.applyTerm();
    expect(setUseRegex).toHaveBeenCalledWith(false);
    s.destroy();
  });

  it("re-pushes the regex mode only when it actually changes", () => {
    // A push on every committed term would triple the transactions of a find keystroke. The
    // extension starts agreeing, so every push counted comes from the toggle. The stub writes
    // through, because the mirror is re-read.
    const storage = {
      currentIndex: 0,
      results: [1],
      caseSensitive: false,
      wholeWord: false,
      useRegex: false,
    };
    const setUseRegex = vi.fn((v: boolean) => {
      storage.useRegex = v;
    });
    const ed = mockEditor(storage, { setUseRegex });
    const s = createTestFindState({
      getEditor: () => ed,
      getContainerEl: makeContainer,
      getReadonly: () => false,
    });
    // Matches → no push, however many terms are committed.
    s.term = "a";
    s.applyTerm();
    s.term = "ab";
    s.applyTerm();
    s.term = "abc";
    s.applyTerm();
    expect(setUseRegex, "an unchanged mode is never re-pushed").not.toHaveBeenCalled();

    // Toggling the mode DOES reach the extension, in both directions, and a
    // committed term after a toggle does not push again.
    s.toggleOption("regex");
    expect(setUseRegex).toHaveBeenLastCalledWith(true);
    s.term = "abcd";
    s.applyTerm();
    s.toggleOption("regex");
    expect(setUseRegex).toHaveBeenLastCalledWith(false);
    expect(setUseRegex, "two toggles, two pushes").toHaveBeenCalledTimes(2);
    s.destroy();
  });

  it("blocks navigation and replacement while the pattern is invalid", () => {
    const goToNextResult = vi.fn();
    const replaceAll = vi.fn();
    const storage = {
      currentIndex: 0,
      results: [1],
      caseSensitive: false,
      wholeWord: false,
      useRegex: true,
    };
    const ed = mockEditor(storage, {
      setSearchTerm: vi.fn(),
      setReplaceTerm: vi.fn(),
      setCaseSensitive: vi.fn(),
      setWholeWord: vi.fn(),
      setUseRegex: vi.fn(),
      goToNextResult,
      goToPreviousResult: vi.fn(),
      replace: vi.fn(),
      replaceAll,
      clearSearch: vi.fn(),
    });
    const s = createTestFindState({
      getEditor: () => ed,
      getContainerEl: () => null,
      getReadonly: () => false,
    });
    s.toggleOption("regex");
    // No syntax heuristic: lookbehind is valid ES2018, and a Windows path must stay searchable in
    // regex mode.
    s.term = "(unclosed";
    s.applyTerm();
    expect(s.patternRefused).toBe(true);
    s.step(1);
    s.replaceCurrent();
    s.replaceAll();
    expect(goToNextResult).not.toHaveBeenCalled();
    expect(replaceAll).not.toHaveBeenCalled();
    s.destroy();
  });

  it("a pattern the user has already FIXED is navigable, not just the committed one", () => {
    // The error row follows the box, not the last commit: otherwise Enter and replace would be dead
    // for the debounce after a fix. Only visible while a debounce is pending.
    vi.useFakeTimers();
    const goToNextResult = vi.fn();
    const setSearchTerm = vi.fn();
    const ed = mockEditor(
      { currentIndex: 0, results: [1], caseSensitive: false, wholeWord: false, useRegex: true },
      {
        setSearchTerm,
        setReplaceTerm: vi.fn(),
        setCaseSensitive: vi.fn(),
        setWholeWord: vi.fn(),
        setUseRegex: vi.fn(),
        goToNextResult,
        goToPreviousResult: vi.fn(),
        replace: vi.fn(),
        replaceAll: vi.fn(),
        clearSearch: vi.fn(),
      },
    );
    const s = createTestFindState({
      getEditor: () => ed,
      getContainerEl: () => null,
      getReadonly: () => false,
    });
    s.toggleOption("regex");
    // Unparseable, and let the debounce commit it so the error row is real.
    s.term = "(unclosed";
    s.applyTermDebounced();
    vi.advanceTimersByTime(FIND_DEBOUNCE_MS + 10);
    expect(s.patternRefused).toBe(true);

    // The box is valid while the committed verdict is stale.
    s.term = "(unclosed)";
    s.applyTermDebounced();
    expect(s.patternRefused, "the committed verdict is still the old one").toBe(true);
    expect(s.patternUnusable, "but the bar has nothing to complain about").toBe(false);

    s.step(1);

    // The command flushed the pending term, so the extension searched the
    // pattern the user can SEE, and navigation happened in that same call.
    expect(setSearchTerm).toHaveBeenLastCalledWith("(unclosed)");
    expect(goToNextResult).toHaveBeenCalled();
    expect(s.patternRefused).toBe(false);
    vi.useRealTimers();
    s.destroy();
  });

  it("reports a pending term until the commit that makes the results describe it", () => {
    // `find.total` and `find.index` belong to the last committed term; `find.pending` says so.
    vi.useFakeTimers();
    const ed = mockEditor(
      {
        currentIndex: 0,
        results: [{ from: 0, to: 3 }],
        caseSensitive: false,
        wholeWord: false,
        useRegex: false,
      },
      { setSearchTerm: vi.fn(), setReplaceTerm: vi.fn(), setUseRegex: vi.fn() },
    );
    const s = createTestFindState({
      getEditor: () => ed,
      getContainerEl: () => null,
      getReadonly: () => false,
    });
    expect(s.pending, "an empty box describes an empty result set").toBe(false);
    s.term = "needle";
    s.applyTermDebounced();
    expect(s.pending, "typed, not committed").toBe(true);
    s.applyTerm();
    expect(s.pending, "the commit made the result set describe this term").toBe(false);
    // A close ends the session's claim: the extension's search is cleared, so
    // the next open starts pending until `afterOpened` re-commits.
    s.term = "other";
    s.close();
    expect(s.pending).toBe(true);
    vi.useRealTimers();
    s.destroy();
  });

  it("keeps the replace draft when the extension cannot take it, and never throws", () => {
    // THE MUTATION: `setReplaceTerm` without `try` and `typeof`. Both callers are outside a `try`,
    // and the mirror is written first, as the source of truth.
    const throwing = mockEditor(
      { results: [], currentIndex: -1 },
      {
        setReplaceTerm: () => {
          throw new Error("no such command");
        },
      },
    );
    const s = createTestFindState({
      getEditor: () => throwing,
      getContainerEl: () => null,
      getReadonly: () => false,
    });
    expect(() => s.setReplaceTerm("draft")).not.toThrow();
    expect(s.replaceTerm).toBe("draft");
    s.destroy();

    // …and a host that wired the editor without the extension has no command at
    // all, which must be the same answer rather than a TypeError per keystroke.
    const missing = mockEditor({ results: [], currentIndex: -1 }, { setReplaceTerm: undefined });
    const s2 = createTestFindState({
      getEditor: () => missing,
      getContainerEl: () => null,
      getReadonly: () => false,
    });
    expect(() => s2.setReplaceTerm("later")).not.toThrow();
    expect(s2.replaceTerm).toBe("later");
    s2.destroy();
  });

  it("shows the hint for a pattern that is invalid AS TYPED, before any commit", () => {
    // An invalid pattern is reported while typing, not only after a commit.
    vi.useFakeTimers();
    const ed = mockEditor(
      { currentIndex: 0, results: [], caseSensitive: false, wholeWord: false, useRegex: true },
      { setSearchTerm: vi.fn(), setReplaceTerm: vi.fn(), setUseRegex: vi.fn() },
    );
    const s = createTestFindState({
      getEditor: () => ed,
      getContainerEl: () => null,
      getReadonly: () => false,
    });
    s.toggleOption("regex");
    s.term = "(unclosed";
    s.applyTermDebounced();
    expect(s.patternRefused, "nothing is committed yet").toBe(false);
    expect(s.patternUnusable, "but the box already holds a bad pattern").toBe(true);
    vi.useRealTimers();
    s.destroy();
  });

  it("refuses a regex past the size ceiling without compiling it", () => {
    const setSearchTerm = vi.fn();
    const ed = mockEditor(
      { currentIndex: 0, results: [], caseSensitive: false, wholeWord: false, useRegex: true },
      { setSearchTerm, setReplaceTerm: vi.fn(), setUseRegex: vi.fn() },
    );
    const s = createTestFindState({
      getEditor: () => ed,
      getContainerEl: () => null,
      getReadonly: () => false,
    });
    s.toggleOption("regex");
    // Valid syntax, so only the ceiling can refuse it — and the compile is what
    // the ceiling exists to avoid on a per-keystroke path.
    s.term = "a".repeat(2049);
    expect(s.patternUnusable).toBe(true);
    s.applyTerm();
    expect(setSearchTerm).not.toHaveBeenCalled();
    s.destroy();
  });

  // The fallback gate is the platform's engine, used while the extension's compiler is not
  // installed (standalone tests).
  it("the fallback gate accepts what the platform engine accepts", () => {
    const setSearchTerm = vi.fn();
    const ed = mockEditor(
      {
        currentIndex: 0,
        results: [1],
        caseSensitive: false,
        wholeWord: false,
        useRegex: true,
      },
      {
        setSearchTerm,
        setReplaceTerm: vi.fn(),
        setCaseSensitive: vi.fn(),
        setWholeWord: vi.fn(),
        setUseRegex: vi.fn(),
        goToNextResult: vi.fn(),
        goToPreviousResult: vi.fn(),
        replace: vi.fn(),
        replaceAll: vi.fn(),
        clearSearch: vi.fn(),
      },
    );
    const s = createTestFindState({
      getEditor: () => ed,
      getContainerEl: () => null,
      getReadonly: () => false,
    });
    s.toggleOption("regex");
    for (const term of ["(?<=x)y", "(?<!x)y", "C:\\Users\\1photo"]) {
      s.term = term;
      s.applyTerm();
      expect(s.patternRefused, term).toBe(false);
    }
    s.destroy();
  });

  // The shipped gate, with RE2 installed: a pattern it cannot compile is refused with an error,
  // since the extension would show no results.
  it("refuses a pattern the SEARCH engine cannot compile, and does not commit it", async () => {
    const { createSearchRegex } = await import("@tiptap/extension-find-and-replace");
    setFindRegexValidator(
      (term, caseSensitive) =>
        createSearchRegex(term, { useRegex: true, caseSensitive, wholeWord: false }) !== null,
    );
    try {
      const setSearchTerm = vi.fn();
      const storage = {
        currentIndex: 0,
        results: [1],
        caseSensitive: false,
        wholeWord: false,
        useRegex: false,
      };
      const ed = mockEditor(storage, {
        setSearchTerm,
        setReplaceTerm: vi.fn(),
        setCaseSensitive: vi.fn((v: boolean) => {
          storage.caseSensitive = v;
        }),
        setWholeWord: vi.fn(),
        setUseRegex: vi.fn((v: boolean) => {
          storage.useRegex = v;
        }),
        goToNextResult: vi.fn(),
        goToPreviousResult: vi.fn(),
        replace: vi.fn(),
        replaceAll: vi.fn(),
        clearSearch: vi.fn(),
      });
      const s = createTestFindState({
        getEditor: () => ed,
        getContainerEl: () => null,
        getReadonly: () => false,
      });
      s.toggleOption("regex");
      s.term = "(?<=foo)bar";
      s.applyTerm();
      expect(s.patternRefused, "the error is on screen").toBe(true);
      expect(setSearchTerm, "and the pattern never reached the extension").not.toHaveBeenCalledWith(
        "(?<=foo)bar",
      );

      // And the other direction: a pattern RE2 accepts and the platform
      // does not is committed, with no error.
      s.term = "(?i)hello";
      s.applyTerm();
      expect(s.patternRefused, "(?i) is valid RE2").toBe(false);
      expect(setSearchTerm).toHaveBeenCalledWith("(?i)hello");
      s.destroy();
    } finally {
      setFindRegexValidator(null);
    }
  });

  it("keeps an invalid-regex error when case or word options are toggled", () => {
    const storage = {
      currentIndex: 0,
      results: [],
      caseSensitive: false,
      wholeWord: false,
      useRegex: true,
    };
    const setCaseSensitive = vi.fn((value: boolean) => {
      storage.caseSensitive = value;
    });
    const ed = mockEditor(storage, {
      setSearchTerm: vi.fn(),
      setReplaceTerm: vi.fn(),
      setCaseSensitive,
      setWholeWord: vi.fn(),
      setUseRegex: vi.fn(),
      goToNextResult: vi.fn(),
      goToPreviousResult: vi.fn(),
      replace: vi.fn(),
      replaceAll: vi.fn(),
      clearSearch: vi.fn(),
    });
    const s = createTestFindState({
      getEditor: () => ed,
      getContainerEl: () => null,
      getReadonly: () => false,
    });
    s.sync();
    s.term = "(unclosed";
    s.applyTerm();
    s.toggleOption("case");
    expect(setCaseSensitive).toHaveBeenCalledWith(true);
    expect(s.patternRefused).toBe(true);
    s.destroy();
  });

  it("applyFindTermDebounced collapses rapid keystrokes into one search", async () => {
    vi.useFakeTimers();
    try {
      const setSearchTerm = vi.fn();
      const ed = mockEditor(
        { currentIndex: 0, results: [], caseSensitive: false, wholeWord: false, useRegex: false },
        {
          setSearchTerm,
          setReplaceTerm: vi.fn(),
          setCaseSensitive: vi.fn(),
          setWholeWord: vi.fn(),
          setUseRegex: vi.fn(),
          goToNextResult: vi.fn(),
          goToPreviousResult: vi.fn(),
          replace: vi.fn(),
          replaceAll: vi.fn(),
          clearSearch: vi.fn(),
        },
      );
      const s = createTestFindState({
        getEditor: () => ed,
        getContainerEl: () => makeContainer(),
        getReadonly: () => false,
      });
      s.term = "a";
      s.applyTermDebounced();
      s.term = "ab";
      s.applyTermDebounced();
      s.term = "abc";
      s.applyTermDebounced();
      expect(setSearchTerm).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(200);
      expect(setSearchTerm).toHaveBeenCalledTimes(1);
      expect(setSearchTerm).toHaveBeenCalledWith("abc");
      s.destroy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("flushes a pending term before immediate navigation", () => {
    vi.useFakeTimers();
    try {
      const setSearchTerm = vi.fn();
      const goToNextResult = vi.fn();
      const ed = mockEditor(
        { currentIndex: 0, results: [1], caseSensitive: false, wholeWord: false, useRegex: false },
        { setSearchTerm, goToNextResult },
      );
      const s = createTestFindState({
        getEditor: () => ed,
        getContainerEl: () => null,
        getReadonly: () => false,
      });
      s.term = "new query";
      s.applyTermDebounced();
      s.step(1);
      expect(setSearchTerm).toHaveBeenCalledWith("new query");
      expect(goToNextResult).toHaveBeenCalledTimes(1);
      s.destroy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("setters work", () => {
    const s = createTestFindState({
      getEditor: () => null,
      getContainerEl: () => null,
      getReadonly: () => false,
    });
    s.term = "hello";
    expect(s.term).toBe("hello");
    s.setReplaceTerm("bye");
    expect(s.replaceTerm).toBe("bye");
    s.toggleReplaceRow();
    expect(s.replaceOpen).toBe(true);
    s.toggleReplaceRow();
    expect(s.replaceOpen).toBe(false);
  });

  it("close clears the search and refocuses the editor", async () => {
    const clearSearch = vi.fn();
    const run = vi.fn();
    const ed = {
      storage: {},
      commands: { clearSearch },
      chain: () => ({ focus: () => ({ run }) }),
    } as unknown as import("@tiptap/core").Editor;
    const s = createTestFindState({
      getEditor: () => ed,
      getContainerEl: () => null,
      getReadonly: () => false,
    });
    s.close();
    expect(clearSearch).toHaveBeenCalled();
    // Refocus is deferred a microtask so an outside press can keep focus.
    await vi.waitFor(() => expect(run).toHaveBeenCalled());
  });
  it("close keeps focus when it moved to a host control meanwhile", async () => {
    const run = vi.fn();
    const ed = {
      storage: {},
      commands: { clearSearch: vi.fn() },
      chain: () => ({ focus: () => ({ run }) }),
    } as unknown as import("@tiptap/core").Editor;
    const hostField = document.createElement("input");
    document.body.appendChild(hostField);
    const s = createTestFindState({
      getEditor: () => ed,
      getContainerEl: () => null,
      getReadonly: () => false,
    });
    try {
      s.close();
      // Outside click's default focus lands before the deferred refocus.
      hostField.focus();
      await new Promise((r) => setTimeout(r, 0));
      expect(run).not.toHaveBeenCalled();
    } finally {
      hostField.remove();
    }
  });
});

describe("find bar lifecycle", () => {
  /** Editor mock with a non-empty selection, for seedFromSelection. */
  function mockSelectableEditor(text: string, cmds: Record<string, unknown> = {}) {
    return {
      storage: {
        findAndReplace: {
          currentIndex: -1,
          results: [],
          caseSensitive: false,
          wholeWord: false,
          useRegex: false,
        },
      },
      // The full command surface: `destroy()` clears the search through the real verb.
      commands: {
        setSearchTerm: vi.fn(),
        setReplaceTerm: vi.fn(),
        setCaseSensitive: vi.fn(),
        setWholeWord: vi.fn(),
        setUseRegex: vi.fn(),
        goToNextResult: vi.fn(),
        goToPreviousResult: vi.fn(),
        replace: vi.fn(),
        replaceAll: vi.fn(),
        clearSearch: vi.fn(),
        ...cmds,
      },
      state: {
        selection: { from: 0, to: 5, empty: false },
        doc: { textBetween: () => text },
      },
      chain: () => ({ focus: () => ({ run: vi.fn() }) }),
    } as unknown as import("@tiptap/core").Editor;
  }

  /** Find state wired to a real panel state, hooks connected like Editor.svelte. */
  function makeWired(ed: import("@tiptap/core").Editor | null, readonly = false) {
    const panel = createPanelState({
      getReadonly: () => readonly,
    });
    const s = createTestFindState({
      getEditor: () => ed,
      getContainerEl: () => null,
      getReadonly: () => readonly,
      panel,
    });
    // Hooks must be registered BEFORE any open fires them — as in Editor.svelte.
    return { s, panel };
  }

  it("open-ness is owned by the panel slot (find bar renders when the slot says so)", () => {
    const { s, panel } = makeWired(null);
    const el = document.createElement("button");
    panel.toggleMenu("find", el);
    expect(panel.openMenu).toBe("find");
    panel.toggleMenu("color", el);
    expect(panel.openMenu).toBe("color");
    expect(s.term).toBe("");
  });

  it("the OPEN verb refuses after destroy, so a dead store cannot open the bar", () => {
    // Every exported entry point is latched, `open()` included, or Ctrl+F after teardown would open
    // a dead bar over another panel. THE MUTATION: dropping the guard from `open()`.
    const { s, panel } = makeWired(null);
    const el = document.createElement("button");
    panel.toggleMenu("color", el);
    expect(panel.openMenu).toBe("color");

    s.destroy();
    s.open(el);

    expect(panel.openMenu, "the dead store did not take the slot").toBe("color");
  });

  it("the OPEN verb still opens the bar while the store is live (non-vacuity)", () => {
    // A safe call still passes (audit lesson §3).
    const { s, panel } = makeWired(null);
    const el = document.createElement("button");
    s.open(el);
    expect(panel.openMenu).toBe("find");
  });

  it("still refuses focus when the slot moved to another panel", async () => {
    // The displacement case: the input must not take focus after the user has moved on.
    const ed = mockSelectableEditor("hello world");
    const panel = createPanelState({ getReadonly: () => false });
    const s = createTestFindState({
      getEditor: () => ed,
      getContainerEl: () => null,
      getReadonly: () => false,
      panel,
    });
    const input = document.createElement("input");
    document.body.append(input);
    s.input = input;
    try {
      panel.toggleMenu("find", document.createElement("button"));
      // Something else takes the slot in the frame `afterOpened` is awaiting.
      panel.toggleMenu("color", document.createElement("button"));
      await tick();
      await tick();
      expect(panel.openMenu).toBe("color");
      expect(document.activeElement).not.toBe(input);
    } finally {
      input.remove();
      s.destroy();
      panel.destroy();
    }
  });

  it("open() seeds the selection into the term and searches immediately", () => {
    const setSearchTerm = vi.fn();
    const ed = mockSelectableEditor("hello world", { setSearchTerm });
    const { s, panel } = makeWired(ed);
    s.open(null);
    expect(panel.openMenu).toBe("find");
    expect(s.term).toBe("hello world");
    expect(setSearchTerm).toHaveBeenCalledWith("hello world");
  });

  it("toolbar open path (toggleMenu find) behaves like Ctrl+F: seeds and searches", () => {
    const setSearchTerm = vi.fn();
    const ed = mockSelectableEditor("hello world", { setSearchTerm });
    const { s, panel } = makeWired(ed);
    panel.toggleMenu("find", document.createElement("button"));
    expect(panel.openMenu).toBe("find");
    expect(s.term).toBe("hello world");
    expect(setSearchTerm).toHaveBeenCalledWith("hello world");
  });

  it("open() keeps an empty term when the selection is empty", () => {
    const setSearchTerm = vi.fn();
    const ed = mockSelectableEditor("", { setSearchTerm });
    (ed.state.selection as { empty: boolean }).empty = true;
    const { s } = makeWired(ed);
    s.open(null);
    expect(s.term).toBe("");
    expect(setSearchTerm).toHaveBeenCalledWith("");
  });

  it("closing via panel clears the search and refocuses the editor", async () => {
    const clearSearch = vi.fn();
    const run = vi.fn();
    const ed = {
      storage: {
        findAndReplace: { results: [], caseSensitive: false, wholeWord: false, useRegex: false },
      },
      commands: { clearSearch, setSearchTerm: vi.fn() },
      state: { selection: { from: 0, to: 0, empty: true } },
      chain: () => ({ focus: () => ({ run }) }),
    } as unknown as import("@tiptap/core").Editor;
    const { s, panel } = makeWired(ed);
    s.open(null);
    panel.closeMenu(); // e.g. Escape via panelKeys, or another panel displacing
    expect(clearSearch).toHaveBeenCalled();
    // Refocus is deferred a microtask so an outside press can keep focus.
    await vi.waitFor(() => expect(run).toHaveBeenCalled());
    expect(panel.openMenu).toBe(null);
  });

  it("closing via panel keeps focus when it moved to a host control meanwhile", async () => {
    const run = vi.fn();
    const ed = {
      storage: {
        findAndReplace: { results: [], caseSensitive: false, wholeWord: false, useRegex: false },
      },
      commands: { clearSearch: vi.fn(), setSearchTerm: vi.fn() },
      state: { selection: { from: 0, to: 0, empty: true } },
      chain: () => ({ focus: () => ({ run }) }),
    } as unknown as import("@tiptap/core").Editor;
    const hostField = document.createElement("input");
    document.body.appendChild(hostField);
    try {
      const { s, panel } = makeWired(ed);
      s.open(null);
      panel.closeMenu();
      hostField.focus();
      await new Promise((r) => setTimeout(r, 0));
      expect(run).not.toHaveBeenCalled();
    } finally {
      hostField.remove();
    }
  });

  it("close() is a no-op when find does not own the slot", () => {
    const clearSearch = vi.fn();
    const ed = mockEditor({}, { clearSearch });
    const { s, panel } = makeWired(ed);
    panel.toggleMenu("color", document.createElement("button"));
    s.close();
    expect(panel.openMenu).toBe("color");
    expect(clearSearch).not.toHaveBeenCalled();
  });

  it("open() is force-open: re-seeds when already open (Ctrl+F again)", () => {
    const setSearchTerm = vi.fn();
    const ed = mockSelectableEditor("hello world", { setSearchTerm });
    const { s, panel } = makeWired(ed);
    s.open(null);
    s.term = "";
    s.open(null); // second Ctrl+F
    expect(panel.openMenu).toBe("find");
    expect(s.term).toBe("hello world");
    expect(setSearchTerm).toHaveBeenCalledTimes(2);
  });

  it("displacing find with another panel clears the search (hook cleanup)", () => {
    const clearSearch = vi.fn();
    const ed = mockSelectableEditor("hello world", { clearSearch, setSearchTerm: vi.fn() });
    const { s, panel } = makeWired(ed);
    s.open(null);
    panel.toggleMenu("color", document.createElement("button"));
    expect(panel.openMenu).toBe("color");
    expect(clearSearch).toHaveBeenCalled();
  });

  it("validates an invalid literal before enabling regex", () => {
    const storage = {
      currentIndex: 0,
      results: [],
      caseSensitive: false,
      wholeWord: false,
      useRegex: false,
    };
    const setUseRegex = vi.fn((value: boolean) => {
      storage.useRegex = value;
    });
    const ed = mockEditor(storage, { setUseRegex, setSearchTerm: vi.fn() });
    const s = createTestFindState({
      getEditor: () => ed,
      getContainerEl: () => null,
      getReadonly: () => false,
    });
    s.term = "(unclosed";
    s.toggleOption("regex");
    expect(s.patternUnusable).toBe(true);
    expect(s.regex).toBe(false);
    expect(setUseRegex).not.toHaveBeenCalled();
    s.destroy();
  });

  it("explains a refused regex toggle instead of silently popping the switch off", () => {
    // A refused regex toggle rolls back, and the refusal is recorded against the term so that the
    // hint survives the rollback.
    const storage = {
      currentIndex: 0,
      results: [],
      caseSensitive: false,
      wholeWord: false,
      useRegex: false,
    };
    const setUseRegex = vi.fn((value: boolean) => {
      storage.useRegex = value;
    });
    const ed = mockEditor(storage, { setUseRegex, setSearchTerm: vi.fn() });
    const s = createTestFindState({
      getEditor: () => ed,
      getContainerEl: () => null,
      getReadonly: () => false,
    });
    s.term = "(unclosed";
    s.toggleOption("regex");
    expect(s.regex, "the mode rolled back").toBe(false);
    expect(s.patternUnusable, "and the bar says why").toBe(true);
    expect(setUseRegex).not.toHaveBeenCalled();

    // A term the refusal was not about retires it rather than leaving the hint
    // standing over a pattern nobody typed.
    s.term = "(unclosed)";
    expect(s.patternUnusable).toBe(false);
    s.destroy();
  });

  it("allows regex to be disabled while a pending pattern is invalid", () => {
    const storage = {
      currentIndex: 0,
      results: [],
      caseSensitive: false,
      wholeWord: false,
      useRegex: true,
    };
    const setUseRegex = vi.fn((value: boolean) => {
      storage.useRegex = value;
    });
    const ed = mockEditor(storage, { setUseRegex, setSearchTerm: vi.fn() });
    const s = createTestFindState({
      getEditor: () => ed,
      getContainerEl: () => null,
      getReadonly: () => false,
    });
    s.sync();
    s.term = "(unclosed";
    s.toggleOption("regex");
    expect(s.regex).toBe(false);
    expect(s.patternRefused).toBe(false);
    expect(setUseRegex).toHaveBeenCalledWith(false);
    s.destroy();
  });

  // The count is the only visible outcome of replace-all. See docs/details/editor-find-replace.md §
  // "A committed term is a new result set".

  it("reports nothing until a replace-all has run", () => {
    const state = createTestFindState({
      getEditor: () => null,
      getContainerEl: () => null,
      getReadonly: () => false,
    });
    expect(state.replaceOutcome).toBe(null);
  });

  /**
   * A double whose match count the test drives: `setSearchTerm` re-seeds `results`, as the
   * extension does, so the counts before and after the flush differ.
   */
  function makeReplaceAllEditor() {
    const storage = {
      currentIndex: 0,
      results: [] as unknown[],
      caseSensitive: false,
      wholeWord: false,
      useRegex: false,
    };
    let total = 0;
    const editor = {
      storage: { findAndReplace: storage },
      /** Make the NEXT committed search find `n` matches. */
      seed: (n: number) => {
        total = n;
      },
      commands: {
        setSearchTerm: vi.fn(() => {
          storage.results = Array.from({ length: total });
        }),
        setReplaceTerm: vi.fn(),
        setCaseSensitive: vi.fn((v: boolean) => {
          storage.caseSensitive = v;
        }),
        setWholeWord: vi.fn((v: boolean) => {
          storage.wholeWord = v;
        }),
        // Writes through to storage, which `find.sync` reads.
        setUseRegex: vi.fn((v: boolean) => {
          storage.useRegex = v;
        }),
        goToNextResult: vi.fn(),
        goToPreviousResult: vi.fn(),
        replace: vi.fn(),
        replaceAll: vi.fn(() => {
          total = 0;
          storage.results = [];
          return true;
        }),
        clearSearch: vi.fn(),
      },
      state: { doc: { content: { size: 50 } } },
      isDestroyed: false,
    };
    return editor as never as Editor & { seed: (n: number) => void };
  }

  it("reports the singular form for one match", () => {
    // The state owns the count and `messages.ts` the wording, so the singular is pinned here.
    expect(DEFAULT_MESSAGES.replaced(1)).toBe("Replaced 1 match.");
    expect(DEFAULT_MESSAGES.replaced(0)).toBe("Replaced 0 matches.");
    expect(DEFAULT_MESSAGES.replaced(38)).toBe("Replaced 38 matches.");
  });

  it("clears the outcome when a single replace supersedes it", () => {
    // The outcome line must not outlive the count it describes.
    const state = createTestFindState({
      getEditor: () => null,
      getContainerEl: () => null,
      getReadonly: () => false,
    });
    state.replaceCurrent();
    expect(state.replaceOutcome).toBe(null);
  });

  it("reports the matches it replaced even when the replacement re-matches the term", () => {
    // A replacement that still matches (`cat` to `catalog`): the extension searches the new
    // document, so a before-minus-after count would say 0. The count is `find.total` read before
    // the run.
    const panel = createPanelState({ getReadonly: () => false });
    const storage = { results: [{}, {}], currentIndex: 0, searchTerm: "cat" };
    let total = 2;
    const editor = {
      storage: { findAndReplace: storage },
      commands: {
        setSearchTerm: vi.fn(),
        setReplaceTerm: vi.fn(),
        setCaseSensitive: vi.fn(),
        setWholeWord: vi.fn(),
        setUseRegex: vi.fn(),
        goToNextResult: vi.fn(),
        goToPreviousResult: vi.fn(),
        replace: vi.fn(),
        // The real post-condition: the term still matches, at the same
        // count. Nothing shrank.
        replaceAll: vi.fn(() => {
          total = 2;
          storage.results = [{}, {}];
          return true;
        }),
        clearSearch: vi.fn(),
      },
      state: { doc: { content: { size: 50 } } },
      isDestroyed: false,
    } as never;
    const state = createTestFindState({
      getEditor: () => editor,
      getContainerEl: () => null,
      getReadonly: () => false,
      panel,
    });
    state.open();
    state.sync();
    expect(state.total).toBe(2);
    expect(total).toBe(2);

    state.replaceAll();

    expect(state.replaceOutcome).toBe("Replaced 2 matches.");
    // The difference it must not be computing.
    expect(total - state.total, "the count is not a delta").toBe(0);
  });

  it("counts the matches a replace-all removed, and forgets it when the bar closes", () => {
    // A reopened bar shows no count from the previous session.
    const panel = createPanelState({ getReadonly: () => false });
    const storage = {
      currentIndex: 0,
      results: [{}, {}, {}],
      caseSensitive: false,
      wholeWord: false,
      useRegex: false,
    };
    let total = 3;
    const editor = {
      storage: { findAndReplace: storage },
      commands: {
        setSearchTerm: vi.fn(),
        setReplaceTerm: vi.fn(),
        setCaseSensitive: vi.fn(),
        setWholeWord: vi.fn(),
        setUseRegex: vi.fn(),
        goToNextResult: vi.fn(),
        goToPreviousResult: vi.fn(),
        replace: vi.fn(),
        // The command's effect: the matches are gone, and the bar's own
        // `find.sync` then re-reads that from storage.
        replaceAll: vi.fn(() => {
          total = 0;
          storage.results = [];
          return true;
        }),
        clearSearch: vi.fn(),
      },
      state: { doc: { content: { size: 50 } } },
      isDestroyed: false,
    } as never;
    const state = createTestFindState({
      getEditor: () => editor,
      getContainerEl: () => null,
      getReadonly: () => false,
      panel,
    });
    // The bar skips its storage read while closed, so it is opened first.
    state.open();
    state.sync();
    expect(state.total).toBe(3);
    state.replaceAll();
    expect(state.replaceOutcome).toBe("Replaced 3 matches.");
    expect(total).toBe(0);
    state.close();
    expect(state.replaceOutcome).toBe(null);
  });

  it("counts the matches of the term it flushed, not the one before it", () => {
    // `replaceAll` must take the count after the pending term is flushed, or it reports the
    // previous search's. Only visible with a debounce pending.
    vi.useFakeTimers();
    try {
      const editor = makeReplaceAllEditor();
      const state = createTestFindState({
        getEditor: () => editor,
        getContainerEl: () => null,
        getReadonly: () => false,
      });
      state.open();
      state.sync();

      // "alpha" → 25 matches, typed the way `FindPanel`'s input types it:
      // the setter is a bare state write, and `find.applyTermDebounced` is
      // what arms the timer.
      editor.seed(25);
      state.term = "alpha";
      state.applyTermDebounced();
      vi.advanceTimersByTime(FIND_DEBOUNCE_MS);
      state.sync();
      expect(state.total).toBe(25);

      // "gamma" → 19, typed but NOT yet committed (inside the window).
      editor.seed(19);
      state.term = "gamma";
      state.applyTermDebounced();
      expect(state.total, "still the committed count").toBe(25);

      // Replace-All flushes "gamma" and removes 19.
      state.replaceAll();
      expect(state.replaceOutcome).toBe("Replaced 19 matches.");
    } finally {
      vi.useRealTimers();
    }
  });

  it("clears the outcome when replace-all is refused", () => {
    // A REFUSED replace-all must clear the previous run's sentence too.
    vi.useFakeTimers();
    try {
      const editor = makeReplaceAllEditor();
      const state = createTestFindState({
        getEditor: () => editor,
        getContainerEl: () => null,
        getReadonly: () => false,
      });
      state.open();
      state.sync();

      editor.seed(3);
      state.term = "alpha";
      state.applyTermDebounced();
      vi.advanceTimersByTime(FIND_DEBOUNCE_MS);
      state.sync();
      expect(state.total).toBe(3);
      state.replaceAll();
      expect(state.replaceOutcome).toBe("Replaced 3 matches.");

      // Now a term the engine rejects, inside the debounce window.
      // `find.toggleOption` is the public way in (`find.regex` is a getter).
      state.toggleOption("regex");
      expect(state.regex).toBe(true);
      editor.seed(0);
      state.term = "(unclosed";
      state.applyTermDebounced();
      state.replaceAll();
      expect(state.patternRefused).toBe(true);
      expect(state.replaceOutcome, "the stale sentence is gone").toBe(null);
    } finally {
      vi.useRealTimers();
    }
  });

  it("clears the outcome when the TERM changes, and keeps it across a step", () => {
    // A new search clears "Replaced N matches.": the sentence belongs to the previous result set.
    vi.useFakeTimers();
    try {
      const editor = makeReplaceAllEditor();
      const state = createTestFindState({
        getEditor: () => editor,
        getContainerEl: () => null,
        getReadonly: () => false,
      });
      state.open();
      state.sync();

      editor.seed(3);
      state.term = "alpha";
      state.applyTermDebounced();
      vi.advanceTimersByTime(FIND_DEBOUNCE_MS);
      state.sync();
      state.replaceAll();
      expect(state.replaceOutcome).toBe("Replaced 3 matches.");

      // One more keystroke in the term: a new result set. Re-seed because
      // `replaceAll` zeroed the match count, as the extension does.
      editor.seed(3);
      state.term = "alphaX";
      state.applyTermDebounced();
      vi.advanceTimersByTime(FIND_DEBOUNCE_MS);
      state.sync();
      expect(state.total).toBe(3);
      expect(
        state.replaceOutcome,
        'a stale "replaced 3" beside a counter that has moved on is a false claim',
      ).toBe(null);

      // A step only moves the cursor, so the sentence stays.
      editor.seed(3);
      state.replaceAll();
      expect(state.replaceOutcome).toBe("Replaced 3 matches.");
      state.step(1);
      expect(state.replaceOutcome).toBe("Replaced 3 matches.");
    } finally {
      vi.useRealTimers();
    }
  });

  it("clears the outcome when an option changes the result set", () => {
    // `case` and `word` change the results too; `regex` clears through `commit`.
    const editor = makeReplaceAllEditor();
    const state = createTestFindState({
      getEditor: () => editor,
      getContainerEl: () => null,
      getReadonly: () => false,
    });
    state.open();
    state.sync();
    editor.seed(2);
    state.term = "alpha";
    state.applyTerm();
    state.replaceAll();
    expect(state.replaceOutcome).toBe("Replaced 2 matches.");
    state.toggleOption("case");
    expect(state.replaceOutcome).toBe(null);
  });
});

/**
 * A case or whole-word toggle must not restore a pattern error that its own flush has just
 * disproved. Both cases assert that the error is ABSENT and the command ran. See
 * docs/details/editor-find-replace.md § "The refusal paths".
 */
describe("a find option toggle does not resurrect a cleared pattern error", () => {
  function harness() {
    const storage = {
      results: [] as Array<{ from: number; to: number }>,
      currentIndex: -1,
      caseSensitive: false,
      wholeWord: false,
      useRegex: false,
    };
    const cmds = {
      setSearchTerm: vi.fn(),
      setReplaceTerm: vi.fn(),
      setCaseSensitive: vi.fn(),
      setWholeWord: vi.fn(),
      setUseRegex: vi.fn((v: boolean) => {
        storage.useRegex = v;
      }),
      goToNextResult: vi.fn(),
      goToPreviousResult: vi.fn(),
      replace: vi.fn(),
      replaceAll: vi.fn(),
      clearSearch: vi.fn(),
    };
    const ed = {
      storage: { findAndReplace: storage },
      commands: cmds,
      state: { doc: { content: { size: 50 } } },
      view: { coordsAtPos: () => ({ top: 10, bottom: 26, left: 0, right: 0 }) },
      isDestroyed: false,
    } as unknown as import("@tiptap/core").Editor;
    const find = createTestFindState({
      getEditor: () => ed,
      getContainerEl: () => null,
      getReadonly: () => false,
    });
    return { find, cmds };
  }

  /** Regex on, an invalid term committed, so the error row is on screen. */
  function withInvalidPattern(find: ReturnType<typeof harness>["find"]) {
    find.toggleOption("regex");
    expect(find.regex).toBe(true);
    find.term = "[";
    find.applyTermDebounced();
    vi.advanceTimersByTime(FIND_DEBOUNCE_MS + 5);
    expect(find.patternRefused, "the error is on screen").toBe(true);
  }

  it("leaves no error standing after a toggle fixed the term", () => {
    vi.useFakeTimers();
    const { find, cmds } = harness();
    withInvalidPattern(find);

    // The user fixes the regex and presses a toggle before the debounce.
    find.term = "[a-z]";
    find.applyTermDebounced();
    find.toggleOption("case");

    expect(cmds.setCaseSensitive, "the flag was applied").toHaveBeenCalledWith(true);
    expect(find.patternRefused, "the flush proved the term valid, so no error may stand").toBe(
      false,
    );
  });

  it("flushes a pending term even when the whole-word toggle is refused in regex mode", () => {
    // Whole word is refused while regex is on, but only after the flush, which validates the fixed
    // term.
    vi.useFakeTimers();
    const { find, cmds } = harness();
    withInvalidPattern(find);

    find.term = "(a|b)";
    find.applyTermDebounced();
    find.toggleOption("word");

    expect(cmds.setWholeWord, "the flag is refused under regex").not.toHaveBeenCalled();
    expect(find.wholeWord, "the store agrees with the extension").toBe(false);
    expect(find.patternRefused, "no resurrected error").toBe(false);
  });

  it("still leaves a GENUINE error standing, so the control is not a blind clear", () => {
    // A term still invalid after the flush keeps its error.
    vi.useFakeTimers();
    const { find } = harness();
    withInvalidPattern(find);

    find.toggleOption("case");

    expect(find.patternRefused, "the term is still invalid, so the error stands").toBe(true);
  });

  it("leaves the mirror agreeing with the extension when the dispatch throws", () => {
    // The toggle's dispatch is inside a `try`, and the mirror is not flipped before it succeeds.
    const { find, cmds } = harness();
    const boom = new Error("extension refused");
    cmds.setCaseSensitive.mockImplementationOnce(() => {
      throw boom;
    });
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => find.toggleOption("case")).not.toThrow();
    expect(find.caseSensitive, "the mirror did not move").toBe(false);
    expect(err, "the throw is reported, not swallowed").toHaveBeenCalled();
    err.mockRestore();
  });
});

/**
 * Undo for replace-all. The extension writes all replacements in one transaction, so one `undo`
 * reverts the batch; after any edit the newest history step is that edit, so the offer is
 * withdrawn. Offered, withdrawn by a sync, and refused on its own evidence.
 */
describe("undo for replace-all", () => {
  /** A store on an editor double whose DOC the batch actually replaces. */
  function harness() {
    const panel = createPanelState({ getReadonly: () => false });
    const storage: Record<string, unknown> = {
      results: [{}, {}],
      currentIndex: 0,
      searchTerm: "cat",
      replaceTerm: "dog",
      caseSensitive: false,
      wholeWord: false,
      useRegex: false,
    };
    const ed = mockEditor(storage);
    const before = ed.state.doc;
    const after = { content: { size: 42 } };
    const undo = vi.fn(() => {
      (ed.state as unknown as { doc: unknown }).doc = before;
      storage.results = [{}, {}];
      return true;
    });
    const replaceAll = vi.fn(() => {
      storage.results = [];
      (ed.state as unknown as { doc: unknown }).doc = after;
      return true;
    });
    ed.commands.replaceAll = replaceAll;
    ed.commands.undo = undo;
    const find = createTestFindState({
      getEditor: () => ed,
      getContainerEl: () => makeContainer(),
      getReadonly: () => false,
      panel,
    });
    find.open();
    find.sync();
    return { find, ed, undo, replaceAll, before };
  }

  it("offers an undo after a batch, and reverts the batch in ONE step", () => {
    const { find, undo } = harness();
    expect(find.total, "the fixture has a result set").toBe(2);

    find.replaceAll();

    expect(find.replaceOutcome).toBe(DEFAULT_MESSAGES.replaced(2));
    expect(find.canUndoReplaceAll).toBe(true);

    find.undoReplaceAll();

    // One `undo`: the batch is one transaction.
    expect(undo).toHaveBeenCalledTimes(1);
    expect(find.replaceOutcome, "the sentence is false once reverted").toBeNull();
    expect(find.canUndoReplaceAll).toBe(false);
  });

  it("withdraws the offer on the first transaction that changed the document", () => {
    const { find, ed, undo } = harness();
    find.replaceAll();
    expect(find.canUndoReplaceAll).toBe(true);

    // A content edit after the batch: a new doc object tells it from a metadata dispatch.
    (ed.state as unknown as { doc: unknown }).doc = { content: { size: 41 } };
    find.sync();

    expect(find.canUndoReplaceAll).toBe(false);
    expect(find.replaceOutcome, "the count described the pre-edit document").toBeNull();

    find.undoReplaceAll();
    expect(undo, "a withdrawn offer must not undo the user’s edit").not.toHaveBeenCalled();
  });

  it("keeps the offer across a metadata-only transaction, which changes no doc", () => {
    // A dispatch that changes no content keeps the offer.
    const { find } = harness();
    find.replaceAll();
    find.sync();
    expect(find.canUndoReplaceAll).toBe(true);
  });

  it("refuses on its own evidence when nothing has synced since the edit", () => {
    // The verb does not trust the flag it is handed.
    const { find, ed, undo } = harness();
    find.replaceAll();
    (ed.state as unknown as { doc: unknown }).doc = { content: { size: 40 } };

    find.undoReplaceAll();

    expect(undo).not.toHaveBeenCalled();
    expect(find.canUndoReplaceAll).toBe(false);
    expect(find.replaceOutcome).toBeNull();
  });

  it("offers nothing when the commit was refused", () => {
    // No matches, so there is nothing to undo, and an Undo would revert an earlier step.
    const panel = createPanelState({ getReadonly: () => false });
    const ed = mockEditor({ results: [], currentIndex: -1 });
    const find = createTestFindState({
      getEditor: () => ed,
      getContainerEl: () => makeContainer(),
      getReadonly: () => false,
      panel,
    });
    find.open();
    find.sync();
    find.replaceAll();
    expect(ed.commands.replaceAll).not.toHaveBeenCalled();
    expect(find.canUndoReplaceAll).toBe(false);
  });
});
