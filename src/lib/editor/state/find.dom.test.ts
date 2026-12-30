/**
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Editor } from "@tiptap/core";
import { tick } from "svelte";
import { createFindState, FIND_DEBOUNCE_MS } from "./find.svelte";
import { createPanelState } from "./panel.svelte";
import { replaceAllMessage } from "../constants";
import { setFindRegexValidator } from "../find-regex";
import { DEFAULT_MESSAGES } from "../messages";

/**
 * Deterministic rAF harness.
 *
 * `scrollToCurrentMatch` coalesces through `createRafCoalescer`, so these cases
 * need a frame to run before they can assert anything. Stubbing rAF into an
 * array and flushing it synchronously removes the wall clock, the frame cadence
 * and the load from the failure surface.
 */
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
 * A stand-in for the find extension.
 *
 * **The commands WRITE THROUGH, the way the extension's do.** `setUseRegex` and
 * its siblings flip a flag on the extension's own storage, and `onTransaction`
 * copies it back out — so a stub that only records the call leaves the storage
 * stale, and the next `syncFindState` rewinds the toggled state. One case
 * hand-rolled a mutable storage and a write-through `setUseRegex` to get that
 * right, which is a second spelling of the extension's behaviour; the default
 * here is the one place it is written down.
 *
 * A caller-supplied command still wins — the `cmds` spread lands first.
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
  it("destroy releases the bound input, so a rewiring host retains no DOM node", () => {
    // `createFindState` is an `internals` seam, so a host can drive this store
    // with no `FindPanel` and therefore no `bind:this` teardown. The assertion
    // binds the node FIRST — binding nothing would make it trivially null and
    // the check vacuous.
    const ed = mockEditor({ results: [], currentIndex: -1 });
    const s = createFindState({
      messages: DEFAULT_MESSAGES,
      getEditor: () => ed,
      getContainerEl: () => null,
      getReadonly: () => false,
    });
    s.findInput = document.createElement("input");
    expect(s.findInput).not.toBeNull();
    s.destroy();
    expect(s.findInput).toBeNull();
    // Teardown stays idempotent: the shell can fan destroy out more than once
    // (a remount racing an unmount), and the second pass must not throw.
    expect(() => s.destroy()).not.toThrow();
  });

  it("refuses every entry point after destroy, so a rewiring host cannot mutate the document", () => {
    // THE MUTATION THIS GUARDS: deleting `if (!latch.guard()) return` from any
    // one of these arms makes that row fail.
    //
    // An epoch guards ONE continuation — `afterOpened`, which awaits `tick()`
    // and then focuses — so every exported HANDLER still ran after teardown
    // and still reached `findCommands()`, i.e. the document. `replaceAll` on a
    // destroyed store rewrote the user's text.
    //
    // Invisible in-repo only because of an accident of ORDER in `Editor.svelte`:
    // `instance?.teardown()` runs before `shell.destroy()`, so the editor is
    // already dead by the time this store's teardown lands and the swallowed
    // throw looks like the guard working. A host using the `internals` seam
    // OWNS the tiptap instance, calls `shell.destroy()` against a LIVE editor,
    // and gets none of that. See docs/details/editor-find-replace.md § "The
    // teardown latch".
    const ed = mockEditor({ results: [], currentIndex: -1 });
    const s = createFindState({
      messages: DEFAULT_MESSAGES,
      getEditor: () => ed,
      getContainerEl: () => null,
      getReadonly: () => false,
    });
    s.findTerm = "needle";
    s.setReplaceTerm("replacement");
    s.syncFindState();

    s.destroy();

    // EVERY command the bar can reach, not a representative few: the claim is
    // "this store no longer touches the document", and a three-command sample
    // would leave `replace` — the one that rewrites text — unasserted.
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
    s.applyFindTerm();
    s.applyFindTermDebounced();
    s.setReplaceTerm("other");
    s.toggleFindOption("case");
    s.stepFind(1);
    s.replaceCurrent();
    s.replaceAll();
    s.undoReplaceAll();
    s.clearSearch();
    s.scrollToCurrentMatch();
    s.syncFindState();
    // …and the accessors, because a component unmounting writes through these
    // last and `findInput` is a retained DOM node.
    s.findTerm = "later";
    s.setReplaceTerm("later");
    s.findInput = document.createElement("input");

    for (const name of commands) {
      expect(cmds[name], `${name} must not run after destroy`).not.toHaveBeenCalled();
    }
    expect(s.findInput, "no retained node after destroy").toBeNull();

    // And the reported session state is released, so a store that outlived its
    // component cannot render a match count for a bar that cannot be reopened.
    // `upload.svelte.ts` and `copy-flash.svelte.ts` both release theirs for the
    // same reason; find is the third store that reports one.
    expect(s.findTerm).toBe("");
    expect(s.findReplaceTerm).toBe("");
    // `-1` and not `0`: the index is the position of the CURRENT match, and
    // there is none. The panel renders `findIndex + 1` against `findTotal`,
    // so a `0` with no results would be a counter starting at one for
    // nothing.
    expect(s.findIndex).toBe(-1);
    expect(s.findTotal).toBe(0);
    expect(s.findCaseSensitive).toBe(false);
    expect(s.findRegex).toBe(false);
    expect(s.findPatternRefused).toBe(false);
  });

  it("the close hook refuses after destroy, so teardown schedules no caret reclaim", async () => {
    // `afterClosed` is the panel's close HOOK — an entry point, which is what
    // a LATCH is for. It was unguarded, so a `panel.destroy()` that fired the
    // hook against a dead store scheduled a caret reclaim.
    //
    // Reachable in production by ORDER alone: `shell.destroy()` runs `find`'s
    // teardown before `panel`'s, so `panel.destroy()` fires this hook against a
    // dead store. The field writes are inert (they re-set what destroy just
    // set), which is why a green suite saw nothing — the caret reclaim, reached
    // through `refocusIfSlotFree` → `deferDocumentRefocus`, is the observable.
    const clearSearch = vi.fn();
    const run = vi.fn();
    const ed = {
      storage: {},
      commands: { clearSearch },
      chain: () => ({ focus: () => ({ run }) }),
    } as unknown as import("@tiptap/core").Editor;
    const s = createFindState({
      messages: DEFAULT_MESSAGES,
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
    // …and the half teardown DOES own: `destroy()` retires the extension
    // search itself. `destroy` closes the latch FIRST, so the `afterClosed`
    // that `shell.destroy()`'s later `panel.destroy()` → `closeMenu()`
    // dispatches is refused, and `clearSearch`'s own guard refuses it too.
    //
    // EXACTLY once, which is the non-trivial half: one call from `destroy()`
    // itself, and none from the refused `close()` above.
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
    const s = createFindState({
      messages: DEFAULT_MESSAGES,
      getEditor: () => ed,
      getContainerEl: () => null,
      getReadonly: () => false,
    });
    s.close();
    await vi.waitFor(() => expect(run).toHaveBeenCalled());
    // …and the second half of that fence: with the latch still open, a plain
    // CLOSE is what retires the extension-side search. If the assertion in the
    // test above were satisfied by some other route to the command, or if
    // `clearSearch` had been deleted outright, this is where it shows.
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
    const s = createFindState({
      messages: DEFAULT_MESSAGES,
      getEditor: () => ed,
      getContainerEl: () => null,
      getReadonly: () => false,
    });
    s.syncFindState();
    expect(s.findTotal).toBe(3);
    expect(s.findIndex).toBe(2);
    expect(s.findCaseSensitive).toBe(true);
    expect(s.findRegex).toBe(true);
    expect(s.findWholeWord).toBe(false);
  });

  it("syncFindState defaults currentIndex to -1 when missing", () => {
    const ed = mockEditor({ results: [], caseSensitive: false, wholeWord: false, useRegex: false });
    const s = createFindState({
      messages: DEFAULT_MESSAGES,
      getEditor: () => ed,
      getContainerEl: () => null,
      getReadonly: () => false,
    });
    s.syncFindState();
    expect(s.findIndex).toBe(-1);
  });

  it("clamps the index to a real match when the extension reports results but no current one", () => {
    // THE DEFECT THIS GUARDS: the panel renders `findIndex + 1` against
    // `findTotal`, so a `-1` with results present renders `0/N` — a counter
    // that starts at zero. The bundled extension keeps the two in step
    // (`currentIndex` is null only when `results` is empty), so this is the
    // guard for a host extension that does not.
    //
    // `0` is the answer, not `-1`: it is the fallback the extension itself
    // uses when a result set has no current index, so the counter reads
    // `1/N` — the first match — rather than nothing.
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
    const s = createFindState({
      messages: DEFAULT_MESSAGES,
      getEditor: () => ed,
      getContainerEl: () => null,
      getReadonly: () => false,
    });
    s.syncFindState();
    expect(s.findTotal).toBe(2);
    expect(s.findIndex).toBe(0);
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
    const s = createFindState({
      messages: DEFAULT_MESSAGES,
      getEditor: () => ed,
      getContainerEl: () => null,
      getReadonly: () => false,
    });
    s.syncFindState();
    expect(s.findTotal).toBe(1);
    expect(s.findIndex).toBe(0);
  });

  it("syncFindState is no-op without editor or storage", () => {
    const s1 = createFindState({
      messages: DEFAULT_MESSAGES,
      getEditor: () => null,
      getContainerEl: () => null,
      getReadonly: () => false,
    });
    expect(() => s1.syncFindState()).not.toThrow();
    const ed = mockEditor(undefined);
    (ed as unknown as { storage: unknown }).storage = {};
    const s2 = createFindState({
      messages: DEFAULT_MESSAGES,
      getEditor: () => ed,
      getContainerEl: () => null,
      getReadonly: () => false,
    });
    expect(() => s2.syncFindState()).not.toThrow();
  });

  it("toggleFindOption flips case and calls command", () => {
    const setCaseSensitive = vi.fn();
    const ed = mockEditor(
      { currentIndex: 0, results: [], caseSensitive: false, wholeWord: false, useRegex: false },
      { setCaseSensitive, setWholeWord: vi.fn(), setUseRegex: vi.fn() },
    );
    const s = createFindState({
      messages: DEFAULT_MESSAGES,
      getEditor: () => ed,
      getContainerEl: makeContainer,
      getReadonly: () => false,
    });
    s.toggleFindOption("case");
    expect(setCaseSensitive).toHaveBeenCalledWith(true);
  });

  it("stepFind calls goToNextResult / goToPreviousResult", () => {
    const goToNextResult = vi.fn();
    const goToPreviousResult = vi.fn();
    const ed = mockEditor(
      { currentIndex: 0, results: [1], caseSensitive: false, wholeWord: false, useRegex: false },
      { goToNextResult, goToPreviousResult },
    );
    const s = createFindState({
      messages: DEFAULT_MESSAGES,
      getEditor: () => ed,
      getContainerEl: makeContainer,
      getReadonly: () => false,
    });
    s.stepFind(1);
    expect(goToNextResult).toHaveBeenCalled();
    s.stepFind(-1);
    expect(goToPreviousResult).toHaveBeenCalled();
  });

  it("replaceCurrent guards on findTotal===0", () => {
    const replace = vi.fn();
    const ed = mockEditor(
      { currentIndex: -1, results: [], caseSensitive: false, wholeWord: false, useRegex: false },
      { replace },
    );
    const s = createFindState({
      messages: DEFAULT_MESSAGES,
      getEditor: () => ed,
      getContainerEl: makeContainer,
      getReadonly: () => false,
    });
    s.syncFindState();
    s.replaceCurrent();
    expect(replace).not.toHaveBeenCalled();
  });

  it("clearSearch delegates to editor", () => {
    const clearSearch = vi.fn();
    const ed = mockEditor({}, { clearSearch });
    const s = createFindState({
      messages: DEFAULT_MESSAGES,
      getEditor: () => ed,
      getContainerEl: () => null,
      getReadonly: () => false,
    });
    s.clearSearch();
    expect(clearSearch).toHaveBeenCalled();
  });

  it("clearSearch retires the reported state too, not only the extension search", () => {
    // The exported verb serves a host rendering its own match list. Clearing
    // the extension's search while `findTotal` / `findIndex` / `replaceOutcome`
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
    const s = createFindState({
      messages: DEFAULT_MESSAGES,
      getEditor: () => ed,
      getContainerEl: () => null,
      getReadonly: () => false,
    });
    s.findTerm = "cat";
    s.applyFindTerm();
    expect(s.findTotal, "the committed term reports its matches").toBe(3);
    s.setReplaceTerm("dog");
    s.replaceAll();
    expect(s.findTotal, "the remaining match is reported").toBe(1);
    expect(s.replaceOutcome, "and the outcome with it").toBeTruthy();

    s.clearSearch();
    expect(s.findTotal).toBe(0);
    expect(s.findIndex).toBe(-1);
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
      commands: {},
      view: { coordsAtPos },
    } as unknown as import("@tiptap/core").Editor;
    const s = createFindState({
      messages: DEFAULT_MESSAGES,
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
        commands: {},
        view: { coordsAtPos: () => ({ top: 10, bottom: 26, left: 0, right: 0 }) },
      } as unknown as import("@tiptap/core").Editor;
      const s = createFindState({
        messages: DEFAULT_MESSAGES,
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
    // The setting is live: a user can switch it without a reload, and the
    // scroller lives as long as the editor does. Capturing the answer at
    // construction froze it for the surface's whole lifetime, so the read
    // belongs at the scroll — this asserts that, by flipping the preference
    // between `createFindState` and the navigation.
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
        commands: {},
        view: { coordsAtPos: () => ({ top: 10, bottom: 26, left: 0, right: 0 }) },
      } as unknown as import("@tiptap/core").Editor;
      const s = createFindState({
        messages: DEFAULT_MESSAGES,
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
    const s = createFindState({
      messages: DEFAULT_MESSAGES,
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
    // Mutable storage: the real extension flips its flags on set*, so the
    // mock mirrors that or syncFindState would rewind the toggled state —
    // which `mockEditor`'s write-through commands now do by default.
    const storage = {
      currentIndex: 0,
      results: [],
      caseSensitive: false,
      wholeWord: false,
      useRegex: false,
    };
    const ed = mockEditor(storage, { setSearchTerm });
    const s = createFindState({
      messages: DEFAULT_MESSAGES,
      getEditor: () => ed,
      getContainerEl: () => null,
      getReadonly: () => false,
    });
    s.toggleFindOption("regex");
    expect(s.findRegex).toBe(true);
    s.findTerm = "(unclosed";
    s.applyFindTerm();
    expect(setSearchTerm).not.toHaveBeenCalled();
    expect(s.findPatternRefused).toBe(true);
    // A fixed pattern clears the flag and searches.
    s.findTerm = "(closed)";
    s.applyFindTerm();
    expect(setSearchTerm).toHaveBeenCalledTimes(1);
    expect(s.findPatternRefused).toBe(false);
    s.destroy();
  });

  it("runs the result commands against the term the flush just pushed", () => {
    // `editor.commands` is a GETTER, not a stable handle: tiptap builds a
    // fresh object per access, closing over `state.tr` and a by-value copy
    // of the editor state, so the extension's result set is frozen at the
    // moment the property is read. `mockEditor`'s static `commands` object
    // cannot model that, which is why this case drives its own: `generation`
    // stands in for the plugin state, `setSearchTerm` is the flush's one
    // transaction, and every result command records the generation it was
    // built over.
    //
    // The order under test is the one in `withFindCommand`: flush FIRST, then
    // read `editor.commands`. Read before the flush and the command acts on
    // the PREVIOUS term's results — the caret steps to a match the counter
    // does not show, and on the first search after opening the bar the
    // stale result set is empty, so Enter does nothing at all.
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
    const s = createFindState({
      messages: DEFAULT_MESSAGES,
      getEditor: () => ed,
      getContainerEl: makeContainer,
      getReadonly: () => false,
    });
    // A pending debounced term is what makes the flush do work; with nothing
    // armed the whole question is vacuous.
    s.findTerm = "gamma";
    s.applyFindTermDebounced();
    expect(generation).toBe(0);
    s.stepFind(1);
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
    // The `internals` seam's headline case: a host wiring its own find input
    // assigns `findTerm` and then calls a command. The setter arms no
    // debounce, so a flush gated on `findDebounceTimer.pending` did nothing
    // and `replaceAll` rewrote the PREVIOUS term's matches — with the counter
    // already blanked by `findPending`, so nothing on screen disagreed.
    //
    // Asserted through the extension's own storage, which is what the command
    // reads: without the fix `termSeen` is `''` while the box says `needle`.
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
    const s = createFindState({
      messages: DEFAULT_MESSAGES,
      getEditor: () => ed,
      getContainerEl: () => null,
      getReadonly: () => false,
    });
    s.findTerm = "needle";
    expect(s.findPending, "the box holds a term nobody committed").toBe(true);
    s.replaceAll();
    expect(termSeen, "the command ran against the flushed term").toBe("needle");
    expect(s.findPending).toBe(false);
    s.destroy();
  });

  it("dispatches the option toggles onto the post-flush command snapshot", () => {
    // Same ordering rule as `withFindCommand`, and the same reason a static
    // mock cannot see it: a snapshot taken before `flushFindTerm()` dispatches
    // its `setPluginMeta` onto a transaction rooted in the pre-flush state.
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
    const s = createFindState({
      messages: DEFAULT_MESSAGES,
      getEditor: () => ed,
      getContainerEl: makeContainer,
      getReadonly: () => false,
    });
    s.findTerm = "gamma";
    s.applyFindTermDebounced();
    s.toggleFindOption("case");
    expect(ranAt.case).toBe(1);
    s.toggleFindOption("word");
    expect(ranAt.word).toBe(1);
    s.destroy();
  });

  it("stepFind is not gated on the match count, replace is", () => {
    // The mirror `findTotal` is 0 until the pending term is flushed and the
    // extension's storage is read. Enter/Shift+Enter must still reach the
    // extension through that window (otherwise the keys read as dead for a
    // frame after every keystroke); Replace has nothing to act on with an
    // empty result set, so it stays gated on the synced count.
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
    // Never synced by hand: findTotal is 0 going in and stays 0 after the
    // flush reads this empty result set.
    const ed = mockEditor(storage, { goToNextResult, replace, replaceAll });
    const s = createFindState({
      messages: DEFAULT_MESSAGES,
      getEditor: () => ed,
      getContainerEl: makeContainer,
      getReadonly: () => false,
    });
    s.stepFind(1);
    expect(s.findTotal).toBe(0);
    expect(goToNextResult).toHaveBeenCalledTimes(1);
    s.replaceCurrent();
    s.replaceAll();
    expect(replace).not.toHaveBeenCalled();
    expect(replaceAll).not.toHaveBeenCalled();
    s.destroy();
  });

  it("a closed bar keeps the replacement draft, and reopening re-pushes it", async () => {
    // The draft and the replace FOLD are one class of state — a preference
    // about the BAR rather than about the search session — and they used to be
    // reset on different schedules: `afterClosed` cleared the draft while
    // deliberately keeping `findReplaceOpen`, so a reopened bar arrived
    // UNFOLDED with an EMPTY field, which is the shape that made the fold
    // recall a preference the draft had forgotten.
    //
    // Keeping the draft is only safe if the extension's copy is re-pushed on
    // open: Replace reads the EXTENSION's term, `FindStorage` has no
    // `replaceTerm` field to read it back from, and a re-wired extension (the
    // load-failure retry path) starts empty. So the store is the source of
    // truth and `afterOpened` asserts it every time the bar opens.
    const storage = {
      currentIndex: -1,
      results: [],
      caseSensitive: false,
      wholeWord: false,
      useRegex: false,
      replaceTerm: "",
    };
    // `afterOpened` seeds from the selection before it does anything else, and
    // `fireAndForget` swallows a throw out of that hook — so a mock without a
    // selection would make this test pass vacuously by never reaching the
    // push it is about.
    const ed = mockEditor(storage);
    (ed.state as unknown as { selection: unknown }).selection = {
      from: 0,
      to: 0,
      empty: true,
    };
    const panel = createPanelState({ getReadonly: () => false });
    const s = createFindState({
      messages: DEFAULT_MESSAGES,
      getEditor: () => ed,
      getContainerEl: makeContainer,
      getReadonly: () => false,
      getPanel: () => panel,
    });
    // Registered the way `shell.ts` does, so the close below really is
    // the path Escape and the ✕ button take rather than a direct call.
    panel.setPanelHooks(s.panelHooks);
    s.setReplaceTerm("draft replacement");
    expect(s.findReplaceTerm).toBe("draft replacement");
    expect(storage.replaceTerm, "the term is pushed on write").toBe("draft replacement");

    // Close the way the panel hook does — the same path Escape and the ✕
    // button take.
    panel.openMenuForced("find", null);
    panel.closeMenu();
    expect(panel.openMenu, "the bar is closed").toBeNull();
    expect(s.findReplaceTerm, "the draft survives the close").toBe("draft replacement");

    // Simulate the extension starting again with nothing: the reopen has to
    // put the draft back, or Replace would use a term the user cannot see.
    storage.replaceTerm = "";
    panel.openMenuForced("find", null);
    await new Promise((r) => setTimeout(r, 0));
    expect(s.findReplaceTerm).toBe("draft replacement");
    expect(storage.replaceTerm, "reopening re-pushes the draft").toBe("draft replacement");
    s.destroy();
  });

  it("replace/step run with the find bar CLOSED, off the extension storage", () => {
    // `createFindState` is on the `internals` seam and `FindPanel` is only one
    // of its callers, so the mirrors must not depend on the bar being open.
    // `syncFindState` is gated on the panel owning the slot (a correct
    // HOT-PATH guard — it runs on every transaction), and every command read
    // the mirrors through it, so `afterClosed`'s zeroing made
    // `replaceAll()`/`replaceCurrent()` refuse outright and `stepFind` blind.
    //
    // So the command path reads the extension's storage UNCONDITIONALLY, which
    // is the only place that can answer "does this term have matches right now"
    // — and it is what `internals.ts` points a host with its own find input at.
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
    // A real `replaceAll` COLLAPSES the result set; the double is the whole
    // point of the count, which is reported as matches-before minus
    // matches-after read off the extension's storage on either side of the
    // command. A mock that left the results standing would make the count a
    // permanent `0` and the assertion vacuous.
    const replaceAll = vi.fn(() => {
      storage.results = [];
    });
    const ed = mockEditor(storage, { replaceAll, goToNextResult });
    const s = createFindState({
      messages: DEFAULT_MESSAGES,
      getEditor: () => ed,
      getContainerEl: makeContainer,
      getReadonly: () => false,
      getPanel: () => panel,
    });
    // Nothing is open, and the transaction-driven mirror has never run: the
    // mirrors are exactly what `afterClosed` left behind.
    s.syncFindState();
    expect(panel.openMenu).toBeNull();
    expect(s.findTotal).toBe(0);
    // …and the commands still reach the extension, off its own storage.
    s.stepFind(1);
    expect(goToNextResult).toHaveBeenCalledTimes(1);
    s.replaceAll();
    expect(replaceAll).toHaveBeenCalledTimes(1);
    // The count it reports is the storage's, not the stale mirror's — which is
    // the half of the same bug that reported a wrong "Replaced N matches."
    expect(s.replaceOutcome).toBe("Replaced 2 matches.");
    s.destroy();
    panel.destroy();
  });

  it("forwards the regex mode when the extension does not already report it", () => {
    // The rule is the honest one — push iff the extension's reported mode
    // DIFFERS — and the first commit needs no special case, because
    // `findStorage()` returns the extension's own `useRegex`.
    //
    // The case that still has to work is the one the ignorance existed for:
    // the bar is in a mode the extension is not in, and the user never
    // touched the toggle (a restored document, a host that seeded the term).
    // Here the extension reports `true` and the bar wants `false`.
    const setUseRegex = vi.fn();
    const ed = mockEditor(
      { currentIndex: 0, results: [1], caseSensitive: false, wholeWord: false, useRegex: true },
      { setUseRegex },
    );
    const s = createFindState({
      messages: DEFAULT_MESSAGES,
      getEditor: () => ed,
      getContainerEl: makeContainer,
      getReadonly: () => false,
    });
    s.findTerm = "plain text";
    s.applyFindTerm();
    expect(setUseRegex).toHaveBeenCalledWith(false);
    expect(setUseRegex).toHaveBeenCalledTimes(1);
    s.destroy();
  });

  it("pushes nothing when the extension already reports the wanted mode", () => {
    // The positive half of the rule above, and the half that has no
    // observable symptom if it is wrong — which is why it needed stating:
    // `setUseRegex` is a plugin-meta set, so it dispatches a transaction, and
    // every transaction re-enters the whole per-transaction path. Reading
    // the extension instead of memo-guessing is what makes SKIPPING correct
    // rather than lucky.
    const setUseRegex = vi.fn();
    const ed = mockEditor(
      { currentIndex: 0, results: [1], caseSensitive: false, wholeWord: false, useRegex: false },
      { setUseRegex },
    );
    const s = createFindState({
      messages: DEFAULT_MESSAGES,
      getEditor: () => ed,
      getContainerEl: makeContainer,
      getReadonly: () => false,
    });
    s.findTerm = "plain text";
    s.applyFindTerm();
    expect(setUseRegex).not.toHaveBeenCalled();
    s.destroy();
  });

  it("pushes on the first commit when the extension reports no storage at all", () => {
    // The `?? null` case, and the one a `lastPushedRegex = null` seed
    // would cover for real: an extension without `storage.findAndReplace`, or a
    // torn-down editor. "We cannot read the mode" must mean "send ours", not
    // "assume they match" — the failure would be a bar showing plain text
    // while the document still searches as a regex.
    const setUseRegex = vi.fn();
    const storage = {
      currentIndex: 0,
      results: [1],
      caseSensitive: false,
      wholeWord: false,
    };
    const ed = mockEditor(storage as never, { setUseRegex });
    const s = createFindState({
      messages: DEFAULT_MESSAGES,
      getEditor: () => ed,
      getContainerEl: makeContainer,
      getReadonly: () => false,
    });
    s.findTerm = "plain text";
    s.applyFindTerm();
    expect(setUseRegex).toHaveBeenCalledWith(false);
    s.destroy();
  });

  it("re-pushes the regex mode only when it actually changes", () => {
    // The extension starts reporting `false` and the bar wants `false`, so
    // under this rule the first commit pushes NOTHING — which is the point of
    // reading the extension rather than guessing from a memo. The pushes the
    // test counts are therefore all attributable: the toggle, then the term
    // that follows it.
    //
    // Why it matters: `setUseRegex` is a plugin-meta set, so it dispatches a
    // transaction. Running it on EVERY committed term makes one debounced
    // find keystroke cost 3 transactions instead of 1 — and each transaction
    // re-enters the whole per-transaction path (the code-block grammar probe,
    // find's own sync, a coalesced toolbar + bubble refresh).
    // `setUseRegex` writes through to the extension's storage, because
    // `afterFindCommand` re-syncs the bar's mirror from it — a stub that only
    // records the call would leave the mirror reading `false` and make the
    // next toggle compute the wrong direction.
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
    const s = createFindState({
      messages: DEFAULT_MESSAGES,
      getEditor: () => ed,
      getContainerEl: makeContainer,
      getReadonly: () => false,
    });
    // Matches → no push, however many terms are committed.
    s.findTerm = "a";
    s.applyFindTerm();
    s.findTerm = "ab";
    s.applyFindTerm();
    s.findTerm = "abc";
    s.applyFindTerm();
    expect(setUseRegex, "an unchanged mode is never re-pushed").not.toHaveBeenCalled();

    // Toggling the mode DOES reach the extension, in both directions, and a
    // committed term after a toggle does not push again.
    s.toggleFindOption("regex");
    expect(setUseRegex).toHaveBeenLastCalledWith(true);
    s.findTerm = "abcd";
    s.applyFindTerm();
    s.toggleFindOption("regex");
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
    const s = createFindState({
      messages: DEFAULT_MESSAGES,
      getEditor: () => ed,
      getContainerEl: () => null,
      getReadonly: () => false,
    });
    s.toggleFindOption("regex");
    // A genuinely unparseable pattern. Any syntax heuristic is the wrong tool
    // here: `(?<=x)y` is valid ES2018 (Safari 16.4+, so every webview Tauri
    // ships), and a heuristic that rejects any backslash-digit makes a Windows
    // path like `C:\Users\1photo` unsearchable in regex mode.
    s.findTerm = "(unclosed";
    s.applyFindTerm();
    expect(s.findPatternRefused).toBe(true);
    s.stepFind(1);
    s.replaceCurrent();
    s.replaceAll();
    expect(goToNextResult).not.toHaveBeenCalled();
    expect(replaceAll).not.toHaveBeenCalled();
    s.destroy();
  });

  it("a pattern the user has already FIXED is navigable, not just the committed one", () => {
    // The regression, and it is a window rather than a state: the error row
    // describes the term as of the last COMMIT, so for the whole
    // `FIND_DEBOUNCE_MS` after a fix the bar is showing an error for a
    // pattern that is not the one in the box. `withFindCommand` reading
    // that stale value FIRST and returned, so Enter / Shift+Enter / both
    // replace keys were dead for that window.
    //
    // The case above (`(unclosed` + immediate command) cannot catch it: its
    // error is already COMMITTED, so the post-flush read still sees it and
    // both orders agree. The fix is only observable while a debounce is
    // pending, which is why this asserts against the input's own text.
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
    const s = createFindState({
      messages: DEFAULT_MESSAGES,
      getEditor: () => ed,
      getContainerEl: () => null,
      getReadonly: () => false,
    });
    s.toggleFindOption("regex");
    // Unparseable, and let the debounce commit it so the error row is real.
    s.findTerm = "(unclosed";
    s.applyFindTermDebounced();
    vi.advanceTimersByTime(FIND_DEBOUNCE_MS + 10);
    expect(s.findPatternRefused).toBe(true);

    // The user types the missing paren. The box now holds a VALID pattern;
    // its commit is still 150ms away, so the COMMITTED verdict is stale by
    // design — but the row the bar renders has to follow the box.
    s.findTerm = "(unclosed)";
    s.applyFindTermDebounced();
    expect(s.findPatternRefused, "the committed verdict is still the old one").toBe(true);
    expect(s.findPatternUnusable, "but the bar has nothing to complain about").toBe(false);

    s.stepFind(1);

    // The command flushed the pending term, so the extension searched the
    // pattern the user can SEE, and navigation happened in that same call.
    expect(setSearchTerm).toHaveBeenLastCalledWith("(unclosed)");
    expect(goToNextResult).toHaveBeenCalled();
    expect(s.findPatternRefused).toBe(false);
    vi.useRealTimers();
    s.destroy();
  });

  it("reports a pending term until the commit that makes the results describe it", () => {
    // The bar's counter mirrors the EXTENSION, so `findTotal`/`findIndex` belong
    // to the last COMMITTED term while `findTerm` is the live box. Showing the
    // pair during the debounce reported "1/12" for a query nobody had run, and
    // the counter has no flush to save it (Replace does). `findPending` is the
    // third fact that makes the difference sayable.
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
    const s = createFindState({
      messages: DEFAULT_MESSAGES,
      getEditor: () => ed,
      getContainerEl: () => null,
      getReadonly: () => false,
    });
    expect(s.findPending, "an empty box describes an empty result set").toBe(false);
    s.findTerm = "needle";
    s.applyFindTermDebounced();
    expect(s.findPending, "typed, not committed").toBe(true);
    s.applyFindTerm();
    expect(s.findPending, "the commit made the result set describe this term").toBe(false);
    // A close ends the session's claim: the extension's search is cleared, so
    // the next open starts pending until `afterOpened` re-commits.
    s.findTerm = "other";
    s.close();
    expect(s.findPending).toBe(true);
    vi.useRealTimers();
    s.destroy();
  });

  it("keeps the replace draft when the extension cannot take it, and never throws", () => {
    // THE MUTATION THIS GUARDS: `findCommands()?.setReplaceTerm(term)` with no
    // `try` and no `typeof`. This command is the one call site that is not
    // guarded, and both callers sit outside a `try` — the panel's `oninput` and
    // `afterOpened`, whose remaining steps (apply, focus) a throw skips.
    //
    // The mirror is written FIRST and unconditionally: it is the source of truth
    // (the extension exposes no `replaceTerm` to read back), so a draft typed
    // before the editor exists is delivered by `afterOpened`'s re-push rather
    // than reverted by the one-way `value` the panel binds.
    const throwing = mockEditor(
      { results: [], currentIndex: -1 },
      {
        setReplaceTerm: () => {
          throw new Error("no such command");
        },
      },
    );
    const s = createFindState({
      messages: DEFAULT_MESSAGES,
      getEditor: () => throwing,
      getContainerEl: () => null,
      getReadonly: () => false,
    });
    expect(() => s.setReplaceTerm("draft")).not.toThrow();
    expect(s.findReplaceTerm).toBe("draft");
    s.destroy();

    // …and a host that wired the editor without the extension has no command at
    // all, which must be the same answer rather than a TypeError per keystroke.
    const missing = mockEditor({ results: [], currentIndex: -1 }, { setReplaceTerm: undefined });
    const s2 = createFindState({
      messages: DEFAULT_MESSAGES,
      getEditor: () => missing,
      getContainerEl: () => null,
      getReadonly: () => false,
    });
    expect(() => s2.setReplaceTerm("later")).not.toThrow();
    expect(s2.findReplaceTerm).toBe("later");
    s2.destroy();
  });

  it("shows the hint for a pattern that is invalid AS TYPED, before any commit", () => {
    // The other half of the same window: the bar cannot wait for a commit to
    // say anything, or an invalid pattern would have NO feedback for the first
    // `FIND_DEBOUNCE_MS` — and every re-armed debounce restarts that clock, so
    // a user typing at speed never sees it at all.
    vi.useFakeTimers();
    const ed = mockEditor(
      { currentIndex: 0, results: [], caseSensitive: false, wholeWord: false, useRegex: true },
      { setSearchTerm: vi.fn(), setReplaceTerm: vi.fn(), setUseRegex: vi.fn() },
    );
    const s = createFindState({
      messages: DEFAULT_MESSAGES,
      getEditor: () => ed,
      getContainerEl: () => null,
      getReadonly: () => false,
    });
    s.toggleFindOption("regex");
    s.findTerm = "(unclosed";
    s.applyFindTermDebounced();
    expect(s.findPatternRefused, "nothing is committed yet").toBe(false);
    expect(s.findPatternUnusable, "but the box already holds a bad pattern").toBe(true);
    vi.useRealTimers();
    s.destroy();
  });

  it("refuses a regex past the size ceiling without compiling it", () => {
    const setSearchTerm = vi.fn();
    const ed = mockEditor(
      { currentIndex: 0, results: [], caseSensitive: false, wholeWord: false, useRegex: true },
      { setSearchTerm, setReplaceTerm: vi.fn(), setUseRegex: vi.fn() },
    );
    const s = createFindState({
      messages: DEFAULT_MESSAGES,
      getEditor: () => ed,
      getContainerEl: () => null,
      getReadonly: () => false,
    });
    s.toggleFindOption("regex");
    // Valid syntax, so only the ceiling can refuse it — and the compile is what
    // the ceiling exists to avoid on a per-keystroke path.
    s.findTerm = "a".repeat(2049);
    expect(s.findPatternUnusable).toBe(true);
    s.applyFindTerm();
    expect(setSearchTerm).not.toHaveBeenCalled();
    s.destroy();
  });

  // The FALLBACK gate — the platform engine, which is what the module uses
  // when the extension's own compiler has not been installed (the state
  // layer's standalone-test configuration; in the shipped path the compiler
  // is installed at mount, before the bar can be opened).
  //
  // The contract it states is the PLATFORM's: lookbehind and a
  // backslash-digit are valid ES2018 and valid to `new RegExp`. Whether the
  // SEARCH accepts them is the extension's engine's question, and the test
  // below with the real compiler installed is the one that answers it.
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
    const s = createFindState({
      messages: DEFAULT_MESSAGES,
      getEditor: () => ed,
      getContainerEl: () => null,
      getReadonly: () => false,
    });
    s.toggleFindOption("regex");
    for (const term of ["(?<=x)y", "(?<!x)y", "C:\\Users\\1photo"]) {
      s.findTerm = term;
      s.applyFindTerm();
      expect(s.findPatternRefused, term).toBe(false);
    }
    s.destroy();
  });

  // The SHIPPED gate, with the extension's own compiler installed — the
  // configuration the editor mounts into.
  //
  // The severe direction is the first one: a pattern the search engine
  // cannot compile used to be ACCEPTED (the gate was the platform's), and
  // the extension swallows the compile failure into an empty result set, so
  // the bar reported "No results" for a pattern that was never searched.
  // Refusing it with a visible error is the honest answer.
  it("refuses a pattern the SEARCH engine cannot compile, and does not commit it", async () => {
    const { createSearchRegex } = await import("@tiptap/extension-find-and-replace");
    setFindRegexValidator(
      (term, caseSensitive) =>
        createSearchRegex(term, { useRegex: true, caseSensitive, wholeWord: false }) !== null,
    );
    try {
      const setSearchTerm = vi.fn();
      // A STATEFUL storage: `reconcileFindState` mirrors `useRegex` back out
      // of it, so a mock whose `setUseRegex` does not write would flip
      // regex mode off again before the term is committed.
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
      const s = createFindState({
        messages: DEFAULT_MESSAGES,
        getEditor: () => ed,
        getContainerEl: () => null,
        getReadonly: () => false,
      });
      s.toggleFindOption("regex");
      s.findTerm = "(?<=foo)bar";
      s.applyFindTerm();
      expect(s.findPatternRefused, "the error is on screen").toBe(true);
      expect(setSearchTerm, "and the pattern never reached the extension").not.toHaveBeenCalledWith(
        "(?<=foo)bar",
      );

      // And the other direction: a pattern RE2 accepts and the platform
      // does not is committed, with no error.
      s.findTerm = "(?i)hello";
      s.applyFindTerm();
      expect(s.findPatternRefused, "(?i) is valid RE2").toBe(false);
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
    const s = createFindState({
      messages: DEFAULT_MESSAGES,
      getEditor: () => ed,
      getContainerEl: () => null,
      getReadonly: () => false,
    });
    s.syncFindState();
    s.findTerm = "(unclosed";
    s.applyFindTerm();
    s.toggleFindOption("case");
    expect(setCaseSensitive).toHaveBeenCalledWith(true);
    expect(s.findPatternRefused).toBe(true);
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
      const s = createFindState({
        messages: DEFAULT_MESSAGES,
        getEditor: () => ed,
        getContainerEl: () => makeContainer(),
        getReadonly: () => false,
      });
      s.findTerm = "a";
      s.applyFindTermDebounced();
      s.findTerm = "ab";
      s.applyFindTermDebounced();
      s.findTerm = "abc";
      s.applyFindTermDebounced();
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
      const s = createFindState({
        messages: DEFAULT_MESSAGES,
        getEditor: () => ed,
        getContainerEl: () => null,
        getReadonly: () => false,
      });
      s.findTerm = "new query";
      s.applyFindTermDebounced();
      s.stepFind(1);
      expect(setSearchTerm).toHaveBeenCalledWith("new query");
      expect(goToNextResult).toHaveBeenCalledTimes(1);
      s.destroy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("setters work", () => {
    const s = createFindState({
      messages: DEFAULT_MESSAGES,
      getEditor: () => null,
      getContainerEl: () => null,
      getReadonly: () => false,
    });
    s.findTerm = "hello";
    expect(s.findTerm).toBe("hello");
    s.setReplaceTerm("bye");
    expect(s.findReplaceTerm).toBe("bye");
    s.toggleReplaceRow();
    expect(s.findReplaceOpen).toBe(true);
    s.toggleReplaceRow();
    expect(s.findReplaceOpen).toBe(false);
  });

  it("close without a panel still clears search and refocuses the editor", async () => {
    const clearSearch = vi.fn();
    const run = vi.fn();
    const ed = {
      storage: {},
      commands: { clearSearch },
      chain: () => ({ focus: () => ({ run }) }),
    } as unknown as import("@tiptap/core").Editor;
    const s = createFindState({
      messages: DEFAULT_MESSAGES,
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
    const s = createFindState({
      messages: DEFAULT_MESSAGES,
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
      // Full command surface (see `mockEditor`), because it now has to be one:
      // `destroy()` retires the extension-side search through the real
      // extension verb, so a double that carries only the two commands these
      // tests assert on makes teardown throw — which is the double's
      // incompleteness, not the store's behaviour.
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
    const s = createFindState({
      messages: DEFAULT_MESSAGES,
      getEditor: () => ed,
      getContainerEl: () => null,
      getReadonly: () => readonly,
      getPanel: () => panel,
    });
    // Hooks must be registered BEFORE any open fires them — as in Editor.svelte.
    panel.setPanelHooks(s.panelHooks);
    return { s, panel };
  }

  it("open-ness is owned by the panel slot (find bar renders when the slot says so)", () => {
    const { s, panel } = makeWired(null);
    const el = document.createElement("button");
    panel.toggleMenu("find", el);
    expect(panel.openMenu).toBe("find");
    panel.toggleMenu("color", el);
    expect(panel.openMenu).toBe("color");
    expect(s.findTerm).toBe("");
  });

  it("the OPEN verb refuses after destroy, so a dead store cannot open the bar", () => {
    // The latch guards every exported entry point, and the doc says so by
    // name: "the term appliers, the option toggles, the steppers, the
    // replace verbs, the scroll, **the open and close verbs**, and every
    // settable field". `open()` was the one that did not carry the guard, so
    // a host that tore the find store down and then hit Ctrl+F got a LIVE
    // find bar whose store was dead — Enter and Replace are guarded
    // no-ops — and it DISPLACED whatever palette was open.
    //
    // THE MUTATION: dropping the `latch.guard()` from `open()` fails this.
    const { s, panel } = makeWired(null);
    const el = document.createElement("button");
    panel.toggleMenu("color", el);
    expect(panel.openMenu).toBe("color");

    s.destroy();
    s.open(el);

    expect(panel.openMenu, "the dead store did not take the slot").toBe("color");
  });

  it("the OPEN verb still opens the bar while the store is live (non-vacuity)", () => {
    // The converse of the fence above: a guard that refuses everything would
    // satisfy it. audit lesson §3 — a gate needs a test that a SAFE value
    // PASSES.
    const { s, panel } = makeWired(null);
    const el = document.createElement("button");
    s.open(el);
    expect(panel.openMenu).toBe("find");
  });

  it("a host with NO panel still gets the input focused", async () => {
    // `getPanel` is OPTIONAL — "a host that drives the bar itself (tests, a
    // custom shell)" — and defaults to `() => null`. The focus gate read
    // `getPanel()?.openMenu !== 'find'`, so for exactly that configuration
    // `null?.openMenu` is `undefined`, `undefined !== 'find'`, and the input was
    // never focused. The gate exists to suppress focus after a DISPLACEMENT, so
    // it should ask "did anything take the slot?", not "does something own it?".
    const ed = mockSelectableEditor("hello world");
    const s = createFindState({
      messages: DEFAULT_MESSAGES,
      getEditor: () => ed,
      getContainerEl: () => null,
      getReadonly: () => false,
    });
    const input = document.createElement("input");
    document.body.append(input);
    s.findInput = input;
    try {
      // The host drives the bar itself, so it fires the hook itself rather
      // than going through a `PanelState`. It has no slot to report, which is
      // exactly what the default says.
      s.panelHooks.onOpen("find");
      // Two flushes: `onOpen` fires the hook FORGET, and the hook's own
      // `await tick()` has to resolve before the focus it guards lands.
      await tick();
      await tick();
      expect(document.activeElement).toBe(input);
    } finally {
      input.remove();
      s.destroy();
    }
  });

  it("open() with NO panel still seeds, searches and focuses (the documented host)", async () => {
    // `getPanel` is OPTIONAL precisely for "a host that drives the bar itself
    // (tests, a custom shell)", and `open()` was `getPanel()?.openMenuForced(
    // 'find', …)` and nothing else — the optional chain WAS the whole body. So
    // for exactly that configuration Ctrl/Cmd+F did nothing at all: no seed,
    // no `applyFindTerm`, no focus.
    //
    // The fix reuses `afterOpened` — which is what the panel path runs through
    // `panelHooks.onOpen` — so the seed → apply → `tick` → focus order and the
    // epoch ticket stay one implementation rather than a second spelling.
    const setSearchTerm = vi.fn();
    const ed = mockSelectableEditor("hello world", { setSearchTerm });
    const s = createFindState({
      messages: DEFAULT_MESSAGES,
      getEditor: () => ed,
      getContainerEl: () => null,
      getReadonly: () => false,
    });
    const input = document.createElement("input");
    document.body.append(input);
    s.findInput = input;
    try {
      s.open();
      // The synchronous half, matching the panel path exactly: `afterOpened`
      // seeds and commits the term before its first `await`.
      expect(s.findTerm).toBe("hello world");
      expect(setSearchTerm).toHaveBeenCalledWith("hello world");
      // …and the focus half, which lands a tick later.
      await tick();
      await tick();
      expect(document.activeElement).toBe(input);
    } finally {
      input.remove();
      s.destroy();
    }
  });

  it("still refuses focus when the slot moved to another panel", async () => {
    // The half that must keep working: this is the DISPLACEMENT the gate was
    // written for, and dropping it would focus an input the user has already
    // navigated away from.
    const ed = mockSelectableEditor("hello world");
    const panel = createPanelState({ getReadonly: () => false });
    const s = createFindState({
      messages: DEFAULT_MESSAGES,
      getEditor: () => ed,
      getContainerEl: () => null,
      getReadonly: () => false,
      getPanel: () => panel,
    });
    panel.setPanelHooks(s.panelHooks);
    const input = document.createElement("input");
    document.body.append(input);
    s.findInput = input;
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
    expect(s.findTerm).toBe("hello world");
    expect(setSearchTerm).toHaveBeenCalledWith("hello world");
  });

  it("toolbar open path (toggleMenu find) behaves like Ctrl+F: seeds and searches", () => {
    const setSearchTerm = vi.fn();
    const ed = mockSelectableEditor("hello world", { setSearchTerm });
    const { s, panel } = makeWired(ed);
    panel.toggleMenu("find", document.createElement("button"));
    expect(panel.openMenu).toBe("find");
    expect(s.findTerm).toBe("hello world");
    expect(setSearchTerm).toHaveBeenCalledWith("hello world");
  });

  it("open() keeps an empty term when the selection is empty", () => {
    const setSearchTerm = vi.fn();
    const ed = mockSelectableEditor("", { setSearchTerm });
    (ed.state.selection as { empty: boolean }).empty = true;
    const { s } = makeWired(ed);
    s.open(null);
    expect(s.findTerm).toBe("");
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
    s.findTerm = "";
    s.open(null); // second Ctrl+F
    expect(panel.openMenu).toBe("find");
    expect(s.findTerm).toBe("hello world");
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
    const s = createFindState({
      messages: DEFAULT_MESSAGES,
      getEditor: () => ed,
      getContainerEl: () => null,
      getReadonly: () => false,
    });
    s.findTerm = "(unclosed";
    s.toggleFindOption("regex");
    expect(s.findPatternRefused).toBe(true);
    expect(s.findRegex).toBe(false);
    expect(setUseRegex).not.toHaveBeenCalled();
    s.destroy();
  });

  it("explains a refused regex toggle instead of silently popping the switch off", () => {
    // The toggle flips the mode before committing and rolls the flip back when
    // the term is not a valid pattern — which left the bar saying NOTHING: the
    // restored pair is a valid LITERAL search, so every render gate derived
    // from the live pair answered "nothing is wrong" while the switch visibly
    // popped back off. The refusal is recorded against the term so it survives
    // the rollback.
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
    const s = createFindState({
      messages: DEFAULT_MESSAGES,
      getEditor: () => ed,
      getContainerEl: () => null,
      getReadonly: () => false,
    });
    s.findTerm = "(unclosed";
    s.toggleFindOption("regex");
    expect(s.findRegex, "the mode rolled back").toBe(false);
    expect(s.findPatternUnusable, "and the bar says why").toBe(true);
    expect(setUseRegex).not.toHaveBeenCalled();

    // A term the refusal was not about retires it rather than leaving the hint
    // standing over a pattern nobody typed.
    s.findTerm = "(unclosed)";
    expect(s.findPatternUnusable).toBe(false);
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
    const s = createFindState({
      messages: DEFAULT_MESSAGES,
      getEditor: () => ed,
      getContainerEl: () => null,
      getReadonly: () => false,
    });
    s.syncFindState();
    s.findTerm = "(unclosed";
    s.toggleFindOption("regex");
    expect(s.findRegex).toBe(false);
    expect(s.findPatternRefused).toBe(false);
    expect(setUseRegex).toHaveBeenCalledWith(false);
    s.destroy();
  });

  // Replace-all is the one find action whose OUTCOME the user cannot see
  // afterwards: the bar reads "1/38" before and after, and the document
  // simply has fewer matches. So the count is a feature, and these are its
  // states — none, some, and the singular sentence. See
  // docs/details/editor-find-replace.md § "A committed term is a new result
  // set".

  it("reports nothing until a replace-all has run", () => {
    const state = createFindState({
      messages: DEFAULT_MESSAGES,
      getEditor: () => null,
      getContainerEl: () => null,
      getReadonly: () => false,
    });
    expect(state.replaceOutcome).toBe(null);
  });

  /**
   * An editor double whose match COUNT the test drives, so a replace-all can be
   * run against a term whose match total differs from the last committed
   * one. `setSearchTerm` re-seeds `results` from `pendingTotal`, standing in for
   * the extension recomputing matches: that recompute is what `syncFindState`
   * reads back, and it is the step that makes the pre-flush and post-flush
   * counts differ.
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
        // Must write THROUGH to storage: `syncFindState` re-reads
        // `findRegex` from it, so a double that only records the call has
        // the toggle silently reverted by the post-command sync — which
        // is the extension's actual contract.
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
    // Two casts, deliberately: `as never` to satisfy the `Editor` slot (this
    // file's existing idiom for the double), then re-asserted so `seed` is
    // still typed on the way out. Collapsing them to one loses `seed`.
    return editor as never as Editor & { seed: (n: number) => void };
  }

  it("reports the singular form for one match", () => {
    // The sentence lives in `constants.ts` beside every other user-facing
    // string, and the singular is the case a template gets wrong: "Replaced 1
    // matches" beside a button labelled "Replace all" is a grammar error a
    // screen-reader user hears. Pinned here because the state owns the COUNT
    // and the constants own the WORDING, so nothing else would catch a change
    // to one half.
    expect(replaceAllMessage(1)).toBe("Replaced 1 match.");
    expect(replaceAllMessage(0)).toBe("Replaced 0 matches.");
    expect(replaceAllMessage(38)).toBe("Replaced 38 matches.");
  });

  it("clears the outcome when a single replace supersedes it", () => {
    // Otherwise the bar would sit on "Replaced 38 matches" beside a counter
    // that has moved on — a claim about a document state that does not
    // hold, and the exact failure the module's stale-copy rules exist for.
    const state = createFindState({
      messages: DEFAULT_MESSAGES,
      getEditor: () => null,
      getContainerEl: () => null,
      getReadonly: () => false,
    });
    state.replaceCurrent();
    expect(state.replaceOutcome).toBe(null);
  });

  it("reports the matches it replaced even when the replacement re-matches the term", () => {
    // The case every other replace-all case modelled away. They all made
    // `replaceAll` collapse `results` to `[]` — the shrink-only world in which
    // a delta of two match COUNTS happens to be the right answer.
    //
    // The extension does not shrink: `replaceAllResults` makes the transaction
    // docChanged, so `refreshDocumentState` re-runs `searchDocument` over the
    // NEW document. Replace `cat` with `catalog` and the two matches are still
    // there, so `Math.max(0, before - findTotal)` was `2 - 2` and the bar said
    // "Replaced 0 matches." — for the single most common reason to run a
    // replace-all. Same for `cat` → `cats`, `a` → `and`.
    //
    // The count is `findTotal` read inside the command, before the run,
    // because that is what the extension replaces.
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
    const state = createFindState({
      messages: DEFAULT_MESSAGES,
      getEditor: () => editor,
      getContainerEl: () => null,
      getReadonly: () => false,
      getPanel: () => panel,
    });
    panel.setPanelHooks(state.panelHooks);
    state.open();
    state.syncFindState();
    expect(state.findTotal).toBe(2);
    expect(total).toBe(2);

    state.replaceAll();

    expect(state.replaceOutcome).toBe("Replaced 2 matches.");
    // And the delta it must NOT be computing is pinned too, so a future
    // "optimisation" back to a difference is visibly wrong on this fixture
    // rather than silently right on every shrink-only one.
    expect(total - state.findTotal, "the count is not a delta").toBe(0);
  });

  it("counts the matches a replace-all removed, and forgets it when the bar closes", () => {
    // A reopened bar must not open showing a count from the previous session.
    //
    // The count is the DIFFERENCE across the command, because the extension's
    // `replaceAll` reports nothing: three matches before, zero after, so three
    // is the only number available and it is the honest one ("replaced 3
    // matches", not "3 edits" — a replace that rewrites identical text changes
    // nothing an edit count would see).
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
        // `syncFindState` then re-reads that from storage.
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
    const state = createFindState({
      messages: DEFAULT_MESSAGES,
      getEditor: () => editor,
      getContainerEl: () => null,
      getReadonly: () => false,
      getPanel: () => panel,
    });
    // The shell wires the bar's hooks onto the panel; a test that does not is
    // not a rewiring host, it is a bar whose CLOSE path nothing calls — and
    // `afterClosed` is what forgets the count.
    panel.setPanelHooks(state.panelHooks);
    // The bar skips its storage read entirely while closed (see
    // `syncFindState`), so it has to be OPEN before the count means anything.
    state.open();
    state.syncFindState();
    expect(state.findTotal).toBe(3);
    state.replaceAll();
    expect(state.replaceOutcome).toBe("Replaced 3 matches.");
    expect(total).toBe(0);
    state.close();
    expect(state.replaceOutcome).toBe(null);
  });

  it("counts the matches of the term it flushed, not the one before it", () => {
    // The regression, and it needs a PENDING DEBOUNCE to exist at all — which
    // is why every other replace-all case missed it (they all ran with
    // nothing pending, so the pre-flush and post-flush counts coincided and
    // the assertion passed vacuously).
    //
    // `replaceAll` read `findTotal` for its "before", but `withFindCommand`
    // flushes the pending term FIRST (`flushForCommand` → `flushFindTerm` →
    // `commitFindTerm` → `setSearchTerm` → a transaction → `syncFindState`),
    // which rewrites `findTotal` to the NEW term's count. So the reported
    // number belonged to the PREVIOUS search. Type "alpha" (25), type "gamma"
    // (19), hit Replace-All inside the 150ms window: the bar announced
    // "Replaced 25 matches."
    vi.useFakeTimers();
    try {
      const editor = makeReplaceAllEditor();
      const state = createFindState({
        messages: DEFAULT_MESSAGES,
        getEditor: () => editor,
        getContainerEl: () => null,
        getReadonly: () => false,
      });
      state.open();
      state.syncFindState();

      // "alpha" → 25 matches, typed the way `FindPanel`'s input types it:
      // the setter is a bare state write, and `applyFindTermDebounced` is
      // what arms the timer.
      editor.seed(25);
      state.findTerm = "alpha";
      state.applyFindTermDebounced();
      vi.advanceTimersByTime(FIND_DEBOUNCE_MS);
      state.syncFindState();
      expect(state.findTotal).toBe(25);

      // "gamma" → 19, typed but NOT yet committed (inside the window).
      editor.seed(19);
      state.findTerm = "gamma";
      state.applyFindTermDebounced();
      expect(state.findTotal, "still the committed count").toBe(25);

      // Replace-All flushes "gamma" and removes 19.
      state.replaceAll();
      expect(state.replaceOutcome).toBe("Replaced 19 matches.");
    } finally {
      vi.useRealTimers();
    }
  });

  it("clears the outcome when replace-all is refused", () => {
    // `replaceCurrent` clears `lastReplaceCount` on entry; `replaceAll` only
    // overwrote it on the success tail, so a REFUSED replace-all (here: a
    // term that trips the invalid-regex check, committed by the flush) left
    // the previous run's sentence on screen — beside a counter and a term
    // that had both moved on. The refusal path was the missing third writer.
    vi.useFakeTimers();
    try {
      const editor = makeReplaceAllEditor();
      const state = createFindState({
        messages: DEFAULT_MESSAGES,
        getEditor: () => editor,
        getContainerEl: () => null,
        getReadonly: () => false,
      });
      state.open();
      state.syncFindState();

      editor.seed(3);
      state.findTerm = "alpha";
      state.applyFindTermDebounced();
      vi.advanceTimersByTime(FIND_DEBOUNCE_MS);
      state.syncFindState();
      expect(state.findTotal).toBe(3);
      state.replaceAll();
      expect(state.replaceOutcome).toBe("Replaced 3 matches.");

      // Now a term the engine rejects, inside the debounce window.
      // `toggleFindOption` is the public way in (`findRegex` is a getter).
      state.toggleFindOption("regex");
      expect(state.findRegex).toBe(true);
      editor.seed(0);
      state.findTerm = "(unclosed";
      state.applyFindTermDebounced();
      state.replaceAll();
      expect(state.findPatternRefused).toBe(true);
      expect(state.replaceOutcome, "the stale sentence is gone").toBe(null);
    } finally {
      vi.useRealTimers();
    }
  });

  it("clears the outcome when the TERM changes, and keeps it across a step", () => {
    // The shipped defect this list grew to answer. Nothing cleared
    // `lastReplaceCount` when the SEARCH changed. So: search `cat`, Replace
    // all, type one more character, and `FindPanel` renders role="status"
    // "Replaced 38 matches." directly beneath a counter that has moved to
    // 3/12.
    vi.useFakeTimers();
    try {
      const editor = makeReplaceAllEditor();
      const state = createFindState({
        messages: DEFAULT_MESSAGES,
        getEditor: () => editor,
        getContainerEl: () => null,
        getReadonly: () => false,
      });
      state.open();
      state.syncFindState();

      editor.seed(3);
      state.findTerm = "alpha";
      state.applyFindTermDebounced();
      vi.advanceTimersByTime(FIND_DEBOUNCE_MS);
      state.syncFindState();
      state.replaceAll();
      expect(state.replaceOutcome).toBe("Replaced 3 matches.");

      // One more keystroke in the term: a new result set. Re-seed because
      // `replaceAll` zeroed the match count, as the extension does.
      editor.seed(3);
      state.findTerm = "alphaX";
      state.applyFindTermDebounced();
      vi.advanceTimersByTime(FIND_DEBOUNCE_MS);
      state.syncFindState();
      expect(state.findTotal).toBe(3);
      expect(
        state.replaceOutcome,
        'a stale "replaced 3" beside a counter that has moved on is a false claim',
      ).toBe(null);

      // …and the sentence is still true across a STEP, which moves the cursor
      // without changing the document. Collapsing that into the same list
      // would over-clear, and the docstring now says so.
      editor.seed(3);
      state.replaceAll();
      expect(state.replaceOutcome).toBe("Replaced 3 matches.");
      state.stepFind(1);
      expect(state.replaceOutcome).toBe("Replaced 3 matches.");
    } finally {
      vi.useRealTimers();
    }
  });

  it("clears the outcome when an option changes the result set", () => {
    // `case` / `word` change which results the extension holds, so a sentence
    // about the previous result set is equally stale. `regex` goes through
    // `commitFindTerm`, which clears for the term reason.
    const editor = makeReplaceAllEditor();
    const state = createFindState({
      messages: DEFAULT_MESSAGES,
      getEditor: () => editor,
      getContainerEl: () => null,
      getReadonly: () => false,
    });
    state.open();
    state.syncFindState();
    editor.seed(2);
    state.findTerm = "alpha";
    state.applyFindTerm();
    state.replaceAll();
    expect(state.replaceOutcome).toBe("Replaced 2 matches.");
    state.toggleFindOption("case");
    expect(state.replaceOutcome).toBe(null);
  });
});

/**
 * A case/whole-word toggle must not resurrect a pattern error the flush it
 * performs has just disproved.
 *
 * The defect is an ORDERING one, which is why no assertion of the shape "the
 * error is still shown" would have caught it: `toggleFindOption` snapshotted
 * `findPatternRefused` BEFORE `flushForCommand` and re-asserted it AFTER, so
 * fixing an invalid regex and pressing a toggle inside `FIND_DEBOUNCE_MS`
 * validated the term (the flush) and then put `true` back. The user was left
 * staring at "That pattern is not a valid regular expression" over a search
 * with results, and every nav/replace control disabled.
 *
 * Both cases below are POSITIVE — the error must be ABSENT afterwards, and the
 * command must have run — because the broken code also satisfied the negative
 * form ("the error is showing"), which is the form that lets a bug pass. See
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
    const find = createFindState({
      messages: DEFAULT_MESSAGES,
      getEditor: () => ed,
      getContainerEl: () => null,
      getReadonly: () => false,
    });
    return { find, cmds };
  }

  /** Regex on, an invalid term committed, so the error row is on screen. */
  function withInvalidPattern(find: ReturnType<typeof harness>["find"]) {
    find.toggleFindOption("regex");
    expect(find.findRegex).toBe(true);
    find.findTerm = "[";
    find.applyFindTermDebounced();
    vi.advanceTimersByTime(FIND_DEBOUNCE_MS + 5);
    expect(find.findPatternRefused, "the error is on screen").toBe(true);
  }

  it("leaves no error standing after a toggle fixed the term", () => {
    vi.useFakeTimers();
    const { find, cmds } = harness();
    withInvalidPattern(find);

    // The user fixes the regex but does not wait out the debounce, then
    // presses the Match case toggle. The toggle's flush validates `[a-z]`.
    find.findTerm = "[a-z]";
    find.applyFindTermDebounced();
    find.toggleFindOption("case");

    expect(cmds.setCaseSensitive, "the flag was applied").toHaveBeenCalledWith(true);
    expect(find.findPatternRefused, "the flush proved the term valid, so no error may stand").toBe(
      false,
    );
  });

  it("flushes a pending term even when the whole-word toggle is refused in regex mode", () => {
    // Whole word is unreachable while regex is on (the panel disables it), so the
    // store refuses the FLAG — but only after the flush, because the flush is what
    // validates the term the user just fixed. Refusing before it would resurrect
    // the stale error the test above exists to prevent.
    vi.useFakeTimers();
    const { find, cmds } = harness();
    withInvalidPattern(find);

    find.findTerm = "(a|b)";
    find.applyFindTermDebounced();
    find.toggleFindOption("word");

    expect(cmds.setWholeWord, "the flag is refused under regex").not.toHaveBeenCalled();
    expect(find.findWholeWord, "the store agrees with the extension").toBe(false);
    expect(find.findPatternRefused, "no resurrected error").toBe(false);
  });

  it("still leaves a GENUINE error standing, so the control is not a blind clear", () => {
    // The other half of the rule, and the reason the fix is not "always
    // clear at the tail": a term that is STILL invalid after the flush must
    // keep its error. Here nothing is pending, so the flush is a no-op and
    // the snapshot and the current value agree.
    vi.useFakeTimers();
    const { find } = harness();
    withInvalidPattern(find);

    find.toggleFindOption("case");

    expect(find.findPatternRefused, "the term is still invalid, so the error stands").toBe(true);
  });

  it("leaves the mirror agreeing with the extension when the dispatch throws", () => {
    // `findCommands`' own docstring states this hazard for exactly this
    // shape, and these two calls were the last two callers outside a try.
    // The mirror must not be flipped before a failing dispatch.
    const { find, cmds } = harness();
    const boom = new Error("extension refused");
    cmds.setCaseSensitive.mockImplementationOnce(() => {
      throw boom;
    });
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => find.toggleFindOption("case")).not.toThrow();
    expect(find.findCaseSensitive, "the mirror did not move").toBe(false);
    expect(err, "the throw is reported, not swallowed").toHaveBeenCalled();
    err.mockRestore();
  });
});

/**
 * Undo for replace-all: the sentence the bar prints after a batch used to be a
 * dead end.
 *
 * The extension writes every replacement into ONE transaction
 * (`replaceAllResults` loops the groups on a single `tr`), so one `undo` reverts
 * the whole batch — the affordance is about the HISTORY STACK, not about
 * re-running the replacement in reverse. That is also why it has to be
 * withdrawn: `undo` reverts the newest step, and after any edit the newest step
 * is that edit. The three cases below are the three states the promise has —
 * offered, withdrawn by a sync, and refused on its own evidence — and the
 * refused case is the one that would silently eat the user's typing.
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
    const find = createFindState({
      messages: DEFAULT_MESSAGES,
      getEditor: () => ed,
      getContainerEl: () => makeContainer(),
      getReadonly: () => false,
      getPanel: () => panel,
    });
    panel.setPanelHooks(find.panelHooks);
    find.open();
    find.syncFindState();
    return { find, ed, undo, replaceAll, before };
  }

  it("offers an undo after a batch, and reverts the batch in ONE step", () => {
    const { find, undo } = harness();
    expect(find.findTotal, "the fixture has a result set").toBe(2);

    find.replaceAll();

    expect(find.replaceOutcome).toBe(replaceAllMessage(2));
    expect(find.canUndoReplaceAll).toBe(true);

    find.undoReplaceAll();

    // One call, and that is the extension's contract rather than an
    // optimisation: a per-match loop here would leave N-1 replacements behind.
    expect(undo).toHaveBeenCalledTimes(1);
    expect(find.replaceOutcome, "the sentence is false once reverted").toBeNull();
    expect(find.canUndoReplaceAll).toBe(false);
  });

  it("withdraws the offer on the first transaction that changed the document", () => {
    const { find, ed, undo } = harness();
    find.replaceAll();
    expect(find.canUndoReplaceAll).toBe(true);

    // A content edit after the batch. `syncFindState` is the hot path the
    // transaction hook drives, and doc IDENTITY is what tells an edit from a
    // metadata dispatch: this is a new object, so the newest history step is no
    // longer ours.
    (ed.state as unknown as { doc: unknown }).doc = { content: { size: 41 } };
    find.syncFindState();

    expect(find.canUndoReplaceAll).toBe(false);
    expect(find.replaceOutcome, "the count described the pre-edit document").toBeNull();

    find.undoReplaceAll();
    expect(undo, "a withdrawn offer must not undo the user’s edit").not.toHaveBeenCalled();
  });

  it("keeps the offer across a metadata-only transaction, which changes no doc", () => {
    // The accept direction, or the check could be "any transaction retires it"
    // — which would withdraw the offer on the bar's own scroll dispatch.
    const { find } = harness();
    find.replaceAll();
    find.syncFindState();
    expect(find.canUndoReplaceAll).toBe(true);
  });

  it("refuses on its own evidence when nothing has synced since the edit", () => {
    // A host on the `internals` seam can dispatch without the panel the hot path
    // is gated on, so the verb may not trust the flag it is handed.
    const { find, ed, undo } = harness();
    find.replaceAll();
    (ed.state as unknown as { doc: unknown }).doc = { content: { size: 40 } };

    find.undoReplaceAll();

    expect(undo).not.toHaveBeenCalled();
    expect(find.canUndoReplaceAll).toBe(false);
    expect(find.replaceOutcome).toBeNull();
  });

  it("offers nothing when the commit was refused", () => {
    // No matches, so `withFindCommand` never runs the batch: there is no step
    // to undo, and an Undo here would revert whatever came before the press.
    const panel = createPanelState({ getReadonly: () => false });
    const ed = mockEditor({ results: [], currentIndex: -1 });
    const find = createFindState({
      messages: DEFAULT_MESSAGES,
      getEditor: () => ed,
      getContainerEl: () => makeContainer(),
      getReadonly: () => false,
      getPanel: () => panel,
    });
    panel.setPanelHooks(find.panelHooks);
    find.open();
    find.syncFindState();
    find.replaceAll();
    expect(ed.commands.replaceAll).not.toHaveBeenCalled();
    expect(find.canUndoReplaceAll).toBe(false);
  });
});
