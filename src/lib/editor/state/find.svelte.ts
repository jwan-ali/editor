// The find bar: what is typed in it, what the search extension answers, and what opening and
// closing it does. The extension's storage is the source of truth for the results and the flags;
// this store mirrors it. See docs/details/editor-find-replace.md.

import { tick } from "svelte";
import type { Editor } from "@tiptap/core";
import { FIND_SEED_MAX_CHARS, MAX_SHAPE_TEST_LENGTH } from "../constants";
import { isSupportedFindRegex } from "../find-regex";
import type { EditorMessages } from "../messages";
import { liveEditor, deferDocumentRefocus } from "../panel-focus";
import { boundedSelectionText } from "../selection-text";
import { createLatch, createTimeout, fireAndForget, reportDegradation } from "./defer";
import { createFindScroller } from "./find-scroll";
import type { MenuId, PanelState } from "./panel.svelte";

/** How long typing pauses before it searches: a search reads the whole document. */
export const FIND_DEBOUNCE_MS = 150;

type FindCommands = Editor["commands"];

export function createFindState(opts: {
  getEditor: () => Editor | null;
  getContainerEl: () => HTMLElement | null | undefined;
  getReadonly: () => boolean;
  /** The bar is open while it holds this panel's slot. */
  panel: PanelState;
  /** Sticky chrome above the document, for the readonly scroll of the window. */
  getHeaderHeight?: () => number;
  messages: Readonly<EditorMessages>;
}) {
  const { getEditor, panel, messages } = opts;
  const latch = createLatch();

  let term = $state("");
  let replaceTerm = $state("");
  let replaceOpen = $state(false);
  let index = $state(-1);
  let total = $state(0);
  let caseSensitive = $state(false);
  let wholeWord = $state(false);
  let regex = $state(false);
  let input = $state<HTMLInputElement | null>(null);
  /** The term the results belong to. `term` is ahead of it until the pause ends. */
  let committedTerm = $state("");
  /** A pattern that was refused, with what it was refused for: it stands only while that is still
   * in the box. `toggled` is a refused switch to regex, which was switched back. */
  let refusal = $state.raw<{
    term: string;
    regex: boolean;
    caseSensitive: boolean;
    toggled: boolean;
  } | null>(null);
  /** The last replace-all, and the document it produced: "undo" is offered while that is still
   * the document. */
  let replaceRun = $state.raw<{ count: number; doc: Editor["state"]["doc"] | null } | null>(null);

  const debounce = createTimeout();
  /** One per open. A close ends it, so a late frame cannot focus the next bar. */
  let openEpoch = 0;

  /** `null` without a live editor: `commands` throws on a destroyed one. */
  const getCommands = (): FindCommands | null => liveEditor(getEditor())?.commands ?? null;
  const getStorage = () => liveEditor(getEditor())?.storage.findAndReplace ?? null;

  const scroller = createFindScroller({
    getEditor,
    getContainerEl: opts.getContainerEl,
    getReadonly: opts.getReadonly,
    getStorage,
    getHeaderHeight: opts.getHeaderHeight ?? (() => 0),
  });

  const refusalStands = () =>
    refusal !== null &&
    refusal.term === term &&
    (refusal.toggled ? refusal.caseSensitive === caseSensitive : refusal.regex === regex);

  /** Not for a refused switch to regex: the search for the plain text goes on. */
  const searchRefused = () => refusal !== null && !refusal.toggled;

  /** Over the size limit, so it was never compiled: the panel says "too long", not "invalid". */
  const isTooLong = (pattern: string, asRegex: boolean) =>
    asRegex && pattern.length > MAX_SHAPE_TEST_LENGTH;

  /** Asks the engine that compiles it. The extension uses RE2, not the browser's `RegExp`, and
   * answers an unsupported pattern with no results. Pure, because a `$derived` calls it. */
  const isInvalid = (pattern: string, asRegex: boolean) =>
    asRegex &&
    pattern !== "" &&
    (isTooLong(pattern, asRegex) || !isSupportedFindRegex(pattern, caseSensitive));

  /** Reads the extension's results and flags. */
  function reconcile() {
    const storage = getStorage();
    if (!storage) return;
    const current = storage.currentIndex;
    total = storage.results.length;
    // The panel shows `index + 1` of `total`, so with results there is always a current one.
    if (total === 0) index = -1;
    else index = current != null && current >= 0 && current < total ? current : 0;
    caseSensitive = storage.caseSensitive;
    wholeWord = storage.wholeWord;
    regex = storage.useRegex;
    if (!refusalStands()) refusal = null;
  }

  /** On every transaction, so it does nothing while the bar is closed. */
  function sync() {
    if (panel.openMenu !== "find") return;
    reconcile();
    // The document object changes with its content only, not with a selection or a scroll.
    if (replaceRun && liveEditor(getEditor())?.state.doc !== replaceRun.doc) replaceRun = null;
  }

  function showResult() {
    reconcile();
    scroller.scrollToCurrentMatch();
  }

  /**
   * The one place a term reaches the extension. `toggled` is the switch of regex mode: it is
   * switched back when the pattern is refused, and has nothing to search for in an empty box, while
   * an emptied box has to clear the search.
   */
  function commit(toggled = false) {
    const commands = getCommands();
    if (!commands) return;
    const refuse = () => {
      refusal = { term, regex, caseSensitive, toggled };
      if (toggled) regex = !regex;
    };
    if (isInvalid(term, regex)) return refuse();
    try {
      // Only when it differs: every command is a transaction, which refreshes the whole editor.
      if (regex !== getStorage()?.useRegex) commands.setUseRegex(regex);
      if (term || !toggled) commands.setSearchTerm(term);
    } catch {
      return refuse(); // the extension refused what the check above let through
    }
    refusal = null;
    committedTerm = term;
    replaceRun = null;
    showResult();
  }

  function applyTerm() {
    debounce.clear();
    commit();
  }

  /**
   * The commands, with what is in the box searched for first. `null` when the action has to be
   * refused: without an editor, for a refused pattern, or, with `requireMatch`, without a match.
   * `flag` is for an option that is not about the pattern: only a refusal that this very search
   * brought up stops it.
   */
  function prepare({ requireMatch = false, flag = false } = {}): FindCommands | null {
    const refusedBefore = searchRefused();
    // The terms decide, not the timer: a term set by code starts none.
    if (debounce.pending || term !== committedTerm) applyTerm();
    reconcile();
    if (searchRefused() && !(flag && refusedBefore)) return null;
    if (requireMatch && total === 0) return null;
    // Read after the search: `commands` belongs to the state it was read in.
    return getCommands();
  }

  /** Runs a command on the results. Answers whether it ran. */
  function run(command: (commands: FindCommands) => void, requireMatch = false): boolean {
    const commands = prepare({ requireMatch });
    if (!commands) return false;
    try {
      command(commands);
    } catch (error) {
      reportDegradation("find command failed.", error);
      return false;
    }
    showResult();
    return true;
  }

  function step(dir: 1 | -1) {
    run((commands) => (dir === 1 ? commands.goToNextResult() : commands.goToPreviousResult()));
  }

  /** The store is the draft's only reader: the extension's storage does not show its copy. */
  function setReplaceTerm(value: string) {
    replaceTerm = value;
    try {
      getCommands()?.setReplaceTerm(value);
    } catch (error) {
      reportDegradation("find replace term could not be set.", error);
    }
  }

  function toggleRegex() {
    const commands = getCommands();
    if (!commands) return;
    debounce.clear();
    // Whole word means nothing to RE2, and the panel disables it in regex mode.
    if (!regex && wholeWord) {
      try {
        commands.setWholeWord(false);
      } catch (error) {
        reportDegradation("find whole-word reset failed.", error);
      }
      wholeWord = false;
    }
    regex = !regex;
    commit(true);
  }

  function toggleOption(option: "case" | "word" | "regex") {
    if (option === "regex") return toggleRegex();
    const commands = prepare({ flag: true });
    if (!commands || (option === "word" && regex)) return;
    try {
      // The mirrors follow from the storage, so a command that throws leaves both as they were.
      if (option === "case") commands.setCaseSensitive(!caseSensitive);
      else commands.setWholeWord(!wholeWord);
    } catch (error) {
      reportDegradation("find option toggle failed.", error);
      return;
    }
    replaceRun = null;
    showResult();
  }

  function replaceCurrent() {
    // A refused one changed nothing, so the last batch can still be undone.
    if (run((commands) => commands.replace(), true)) replaceRun = null;
  }

  function replaceAll() {
    replaceRun = null;
    let count = 0;
    const ran = run((commands) => {
      count = total;
      commands.replaceAll();
    }, true);
    if (ran) replaceRun = { count, doc: liveEditor(getEditor())?.state.doc ?? null };
  }

  /** The batch is one transaction, so one undo takes all of it back. */
  function undoReplaceAll() {
    const editor = liveEditor(getEditor());
    const doc = replaceRun?.doc;
    replaceRun = null;
    if (!editor || !doc || editor.state.doc !== doc) return;
    try {
      editor.commands.undo();
    } catch (error) {
      reportDegradation("replace-all undo failed.", error);
      return;
    }
    showResult();
  }

  /** Ends the search. The term, the flags and the replacement stay for the next open. */
  function clearSearch() {
    getCommands()?.clearSearch();
    index = -1;
    total = 0;
    committedTerm = "";
    replaceRun = null;
  }

  async function afterOpened() {
    const epoch = ++openEpoch;
    const editor = liveEditor(getEditor());
    const selected = editor ? boundedSelectionText(editor).trim() : "";
    if (selected && selected.length <= FIND_SEED_MAX_CHARS) term = selected;
    // The extension may be a new one, or hold what an earlier session left.
    setReplaceTerm(replaceTerm);
    applyTerm();
    await tick();
    if (epoch === openEpoch && panel.openMenu === "find") input?.focus();
  }

  function afterClosed() {
    openEpoch++;
    scroller.cancel();
    debounce.clear();
    refusal = null;
    clearSearch();
    deferDocumentRefocus({ getEditor, getOccupied: () => panel.openMenu });
  }

  // One derivation for each question the panel asks, so its controls cannot disagree.
  const pending = $derived(term !== committedTerm);
  /** From what is in the box now, not from the last search: the hint must go with the fix. */
  const patternUnusable = $derived(refusalStands() || isInvalid(term, regex));
  const patternTooLong = $derived(isTooLong(term, regex));
  const stepReason = $derived.by(() => {
    if (patternUnusable) return messages.findStepInvalidPattern;
    return term === "" ? messages.findStepNoTerm : null;
  });
  // A count for the previous term must not refuse a press that searches first.
  const replaceDisabled = $derived(patternUnusable || (!pending && total === 0));
  const countState = $derived.by((): "hits" | "miss" | "idle" | "error" | "pending" => {
    if (patternUnusable) return "error";
    if (pending) return "pending";
    if (total > 0) return "hits";
    return term ? "miss" : "idle";
  });
  const position = $derived(countState === "hits" ? { index: index + 1, total } : null);

  return {
    get term() {
      return term;
    },
    set term(v: string) {
      if (!latch.guard()) return;
      term = v;
    },
    /** Written through `setReplaceTerm`, which tells the extension too. */
    get replaceTerm() {
      return replaceTerm;
    },
    /** Whether the replace row is unfolded. Kept over a close, which unmounts the panel. */
    get replaceOpen() {
      return replaceOpen;
    },
    toggleReplaceRow: latch.whileOpen(() => {
      replaceOpen = !replaceOpen;
    }),
    /** The current match, or `-1`: `total > 0` means there is one. */
    get index() {
      return index;
    },
    get total() {
      return total;
    },
    /** The results are still those of an earlier term. */
    get pending() {
      return pending;
    },
    get caseSensitive() {
      return caseSensitive;
    },
    get wholeWord() {
      return wholeWord;
    },
    get regex() {
      return regex;
    },
    /** The last search was refused. The bar shows `patternUnusable` instead. */
    get patternRefused() {
      return searchRefused();
    },
    get patternUnusable() {
      return patternUnusable;
    },
    get patternTooLong() {
      return patternTooLong;
    },
    get stepDisabled() {
      return stepReason !== null;
    },
    /** Why stepping is refused, for the tip of the disabled button. */
    get stepReason() {
      return stepReason;
    },
    get replaceDisabled() {
      return replaceDisabled;
    },
    get countState() {
      return countState;
    },
    /** `"3/12"`, or empty. The word for "none" is the panel's, which has the labels. */
    get countLabel() {
      return position ? `${position.index}/${position.total}` : "";
    },
    get position() {
      return position;
    },
    get replaceOutcome() {
      return replaceRun && messages.replaced(replaceRun.count);
    },
    /** Not after a batch without a change: undo would take back the step before it. */
    get canUndoReplaceAll() {
      return replaceRun !== null && replaceRun.count > 0 && replaceRun.doc !== null;
    },
    get input() {
      return input;
    },
    set input(v: HTMLInputElement | null) {
      if (!latch.guard()) return;
      input = v;
    },
    sync: latch.whileOpen(sync),
    applyTerm: latch.whileOpen(applyTerm),
    applyTermDebounced: latch.whileOpen(() => debounce.set(applyTerm, FIND_DEBOUNCE_MS)),
    setReplaceTerm: latch.whileOpen(setReplaceTerm),
    toggleOption: latch.whileOpen(toggleOption),
    step: latch.whileOpen(step),
    replaceCurrent: latch.whileOpen(replaceCurrent),
    replaceAll: latch.whileOpen(replaceAll),
    undoReplaceAll: latch.whileOpen(undoReplaceAll),
    clearSearch: latch.whileOpen(clearSearch),
    scrollToCurrentMatch: latch.whileOpen(() => scroller.scrollToCurrentMatch()),
    /** Opens the bar, or searches for the selection in the open one. */
    open: latch.whileOpen((triggerEl?: HTMLElement | null) =>
      panel.openMenuForced("find", triggerEl ?? null),
    ),
    close: latch.whileOpen(() => {
      panel.closeIfMenu("find");
    }),
    /** What follows an open or a close, whoever asked for it. The shell hands these to the panel. */
    panelHooks: {
      onOpen: latch.whileOpen((id: MenuId) => {
        if (id === "find") fireAndForget(afterOpened());
      }),
      onClose: latch.whileOpen((id: MenuId) => {
        if (id === "find") afterClosed();
      }),
    },
    destroy() {
      if (!latch.close()) return;
      openEpoch++;
      scroller.destroy();
      debounce.destroy();
      clearSearch();
      input = null;
      term = "";
      replaceTerm = "";
      caseSensitive = false;
      wholeWord = false;
      regex = false;
      refusal = null;
    },
  };
}

export type FindState = ReturnType<typeof createFindState>;
