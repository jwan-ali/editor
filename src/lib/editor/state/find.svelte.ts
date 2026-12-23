// Find & replace state — wraps the FindAndReplace extension storage.
// Owns the find bar's full lifecycle: opening it (panel slot + selection
// seeding + input focus), closing it (clear + refocus), and the search
// surface. The editor instance and the panel state are injected so this
// module stays testable without a DOM or Svelte scheduler.

import { tick } from "svelte";
import type { Editor } from "@tiptap/core";
import {
  FIND_REPLACE_UNAVAILABLE_REASON,
  FIND_SEED_MAX_CHARS,
  FIND_STEP_INVALID_PATTERN_REASON,
  FIND_STEP_NO_TERM_REASON,
  MAX_SHAPE_TEST_LENGTH,
  SEED_POSITIONS_PER_CHAR,
  replaceAllMessage,
} from "../constants";
import { liveEditor, refocusIfSlotFree } from "../panel-focus";
import { isSupportedFindRegex } from "../find-regex";
import { createFindScroller } from "./find-scroll";
import { createLatch, createTimeout, fireAndForget, reportDegradation } from "./defer";
import type { MenuId, PanelState } from "./panel.svelte";

// The extension's commands and storage are typed BY THE PACKAGE: its `.d.ts`
// declares `FindAndReplaceStorage` and augments `@tiptap/core`'s `Storage` and
// `Commands` interfaces, which `extensions.ts` pulls into the program with its
// dynamic import. So neither shape is re-declared here — a hand-copied
// definition of someone else's type keeps type-checking after the dependency
// renames a field, and the only symptom is a counter reading `-1`/`0`.
//
// Both are read off the `Editor` TYPE this file already imports, so nothing here
// adds a `@tiptap/*` value import and the eager-graph fence is untouched.
type FindCommands = Editor["commands"];
type FindStorage = Editor["storage"]["findAndReplace"];

/** Keystroke debounce for the find input: the extension searches
 * synchronously (`searchDebounceMs: 0`), so without this every keystroke in
 * a large document pays a full-document scan + decoration pass. Programmatic
 * paths (open-seed, toggles, stepping) stay immediate — only typing debounces.
 * Exported (like placement.ts's timing constants) so hosts and tests can pin
 * the contract instead of re-deriving it. */
export const FIND_DEBOUNCE_MS = 150;

// The selection-seed caps are DECLARED in `constants.ts`, because the link form
// and the bubble store apply the same ceiling and neither should import this
// store to read a number. `FIND_SEED_MAX_CHARS` is re-exported here for the
// `internals.ts` barrel, the docs and the tests that pin it; the positions
// factor is not part of that surface.
export { FIND_SEED_MAX_CHARS };

export function createFindState(opts: {
  getEditor: () => Editor | null;
  getContainerEl: () => HTMLElement | null | undefined;
  getReadonly: () => boolean;
  /** The panel slot, for the open/close hooks. Optional: a host that drives
   * the bar itself (tests, a custom shell) has no panel to register with — so
   * this must be consulted as "may this host tell me the slot moved?", never
   * as "which panel owns the slot?". The second question has no answer here,
   * and reading it as though it did meant such a host could never focus the
   * input. */
  getPanel?: () => PanelState | null;
  /** Stacked sticky chrome above the document, for the readonly window-scroll
   * fallback. Normalized by `chromeHeightPx` in the scroller that consumes it
   * (`find-scroll.ts`), so a host passing a raw negative or NaN cannot scroll
   * up — the same clamp the panel's sticky offset uses. */
  getHeaderHeight?: () => number;
}) {
  const {
    getEditor,
    getContainerEl,
    getReadonly,
    getPanel = () => null,
    getHeaderHeight = () => 0,
  } = opts;
  // The teardown latch every sibling store in this directory owns: it refuses
  // every EXPORTED ENTRY POINT, so after `destroy()` no handler still reaches
  // `findCommands()` — and therefore the document.
  //
  // It is not observable in the shipped path, and the reason is an accident of
  // ORDER rather than a guard: `Editor.svelte` runs `instance?.teardown()` and
  // only then `shell.destroy()`, so the editor is already dead by the time this
  // store's teardown lands. A rewiring host using the `internals` seam OWNS the
  // tiptap instance itself, calls `shell.destroy()` against a LIVE editor, and
  // gets a find store that still searches and still replaces.
  //
  // `openEpoch` below is a different instrument: it invalidates the ONE
  // continuation, it does not refuse the methods. See
  // docs/details/editor-audit-lessons.md §27.
  const latch = createLatch();
  let findTerm = $state("");
  let findReplaceTerm = $state("");
  // Whether the replace fold is unfolded. STORE-OWNED, and written only through
  // `toggleReplaceRow()` below: the panel is remounted on every open and close,
  // so a component-local fold would collapse each time the bar came back. The
  // value outlives those mounts, which is the whole reason it lives here; the
  // accessor is get-only so the fold cannot be written by a component that the
  // latch no longer knows about.
  let findReplaceOpen = $state(false);
  // `-1`, not `0`: the accessor documents `-1` as "there is no current
  // match", and `reconcileFindState` produces `-1` for every empty result set. The
  // initial value was the one that disagreed — it reported "the first match
  // exists" for a bar with no results at all. `FindPanel` gates its counter
  // on `findTotal > 0`, so the disagreement was invisible there; the
  // `internals` seam exposes the store whole, so a consumer that reads
  // `findIndex` without that gate saw a lie.
  let findIndex = $state(-1);
  let findTotal = $state(0);
  let findCaseSensitive = $state(false);
  let findWholeWord = $state(false);
  let findRegex = $state(false);
  // Whether the mounted editor's extension carries a replace command at all.
  // Written by `setReplaceTerm` (the one call site that discovers it); read by
  // `findReplaceDisabled`, so a host wired without the extension's replace half
  // gets DISABLED controls with the reason in their tip rather than a live
  // Replace that inserts a term nothing on screen shows.
  let replaceUnsupported = $state(false);
  let findInput = $state<HTMLInputElement | null>(null);
  // The term the extension's result set belongs to. `findTotal`/`findIndex`
  // mirror the EXTENSION, so they describe the last COMMITTED term while
  // `findTerm` is the live box — and the two are up to `FIND_DEBOUNCE_MS`
  // apart. This is the third fact that makes the difference sayable, so the
  // bar can decline to show a count that belongs to another term instead of
  // reporting "1/12" for a query with no matches. Written on every successful
  // commit, cleared with the session (`afterClosed`, `destroy`).
  let findCommittedTerm = $state("");

  /** The extension's commands, typed — null when no LIVE editor.
   *
   * The liveness half is load-bearing: every command caller is outside a
   * try/catch (two are Svelte handlers), and `Editor.destroy()` nulls
   * `commandManager`, so `get commands()` throws. Reachable from
   * `afterOpened`, which runs synchronously before its first `await`. */
  function findCommands(): FindCommands | null {
    const editor = liveEditor(getEditor());
    return editor ? editor.commands : null;
  }

  /** The extension's storage, typed — null when no editor yet, or when the one we
   * have is gone. The liveness half matters because a trailing transaction can
   * land after editor teardown: reading a dead instance's storage cannot throw,
   * which is what makes the unguarded form look safe while republishing its
   * match count into the bar. */
  function findStorage(): FindStorage | null {
    const editor = liveEditor(getEditor());
    if (!editor) return null;
    return editor.storage.findAndReplace ?? null;
  }

  /** Publish storage into the mirrors AND retire the verdicts about inputs that
   * no longer exist — hence the name. UNCONDITIONAL, unlike `syncFindState`,
   * whose slot gate is about the hot path and not the command path. */
  function reconcileFindState() {
    const s = findStorage();
    if (!s) return;
    const total = s.results.length;
    const current = s.currentIndex;
    findTotal = total;
    // The index of the CURRENT match, and `-1` for "there is none".
    //
    // The two are read together because the panel renders `findIndex + 1`
    // against `findTotal`: a `-1` with results present renders `0/N`, a
    // counter that starts at zero. The extension keeps the two in step —
    // `currentIndex` is null only when `results` is empty — so this is the
    // guard for a host extension that does not, and for an index that
    // points past the end of the set.
    //
    // `0` is the fallback the extension itself uses when a result set has
    // no current index, so the clamped answer is the FIRST match rather
    // than a count from nowhere.
    findIndex = current != null && current >= 0 && current < total ? current : total > 0 ? 0 : -1;
    findCaseSensitive = s.caseSensitive;
    findWholeWord = s.wholeWord;
    findRegex = s.useRegex;
    // Retire a verdict about an input that no longer exists — see
    // `patternErrorInput`. A standing error for the CURRENT pair survives
    // (including the extension-rejection arm, which the compiler check would
    // disagree with), so the bar keeps its hint until the term or the mode
    // moves. One predicate with the render half below (`verdictDescribes`), so
    // retirement and rendering cannot answer "is this record current?"
    // differently.
    if (!verdictDescribes(patternErrorInput, findTerm, s.useRegex)) patternErrorInput = null;
    // The refused-toggle record retires on the same rule; before this it was
    // cleared only by a successful commit.
    if (!refusalDescribes(regexToggleRefusal, findTerm, findCaseSensitive))
      regexToggleRefusal = null;
  }

  function syncFindState() {
    if (!latch.guard()) return;
    // Hot path: wired to every editor transaction. Skip the storage read
    // when the bar is closed — afterClosed clears the search, so there is
    // nothing to sync. A null panel (tests, a host driving the bar itself)
    // never skips.
    const panel = getPanel();
    if (panel && panel.openMenu !== "find") return;
    reconcileFindState();
    // The undo affordance is a claim about the HISTORY STACK, so it dies on the
    // first transaction that changed the document. Content edits only: a doc
    // object survives every metadata dispatch, selection move and the bar's own
    // scroll transaction, which is what makes identity the right test rather
    // than "any transaction happened".
    if (replaceRun && liveEditor(getEditor())?.state.doc !== replaceRun.doc) {
      clearReplaceOutcome();
    }
  }

  /** Post-command housekeeping shared by every find action: re-read the
   * extension's storage, then scroll the current match into view. */
  function afterFindCommand() {
    reconcileFindState();
    scrollToCurrentMatch();
  }

  // Invalid-regex feedback: with regex mode on, a syntactically invalid
  // pattern never reaches the extension (which would throw or match
  // nothing with no explanation) — the bar keeps the previous highlights
  // and shows an inline hint until the pattern parses.
  //
  // **The verdict is a RECORD of the pair it is about, not a boolean.** A
  // boolean plus the pair it described was two states for one fact, kept in
  // step by one writer and one retirement comparison; the boolean is derived
  // from the record now, so "true with no input" is unrepresentable.
  let patternErrorInput = $state<{ term: string; useRegex: boolean } | null>(null);

  /**
   * A REFUSED regex toggle, recorded against the INPUT it was about: the toggle
   * rolls `findRegex` back, so without this the switch popped off silently.
   * `caseSensitive` rides in the record because it is an input to the gate that
   * refused (`isInvalidRegex`), so keying on the term alone left a refusal
   * standing across a case toggle that changed the verdict.
   */
  let regexToggleRefusal = $state<{ term: string; caseSensitive: boolean } | null>(null);

  /**
   * The COMMITTED verdict, for the command paths. Retired by `reconcileFindState` when
   * the pair it describes no longer exists, or a programmatic term write would
   * leave `replaceAll` refused by a verdict about a term already replaced.
   *
   * NOT recomputed from `isInvalidRegex`: the extension-rejection arm sets it for
   * a term pre-validation accepted, and a recompute would erase that failure. The
   * BAR does not read this — see {@link patternErrorShown}.
   */
  const patternErrorStands = $derived(patternErrorInput !== null);

  /** Whether the box holds a term the result set does not describe yet.
   *
   * True from a keystroke until the commit that follows it (the debounce, an
   * immediate `applyFindTerm`, or the flush a command performs). The bar reads
   * it to blank the counter rather than to disable a control: pressing Replace
   * or Enter FLUSHES the pending term first, so those actions are correct
   * during the window — only the count is a claim about the wrong term.
   */
  const findPending = $derived(findTerm !== findCommittedTerm);

  /**
   * What the bar RENDERS: "the pattern in the box cannot be used, right now".
   * True for a live pair that does not compile, for a commit refused on exactly
   * this pair, or for a refused regex toggle on this term.
   *
   * NOT `patternErrorStands || …`: the committed verdict is up to one debounce
   * behind the box, and OR-ing it in kept an `alert` row on screen after the
   * user had typed the missing paren. A `$derived` because the panel reads it
   * five times per render and it compiles the pattern.
   */
  /** The bar’s pattern verdict, derived once: the hint’s state and the
   * “too long” sentence answer two questions from one compile. */
  const patternVerdict = $derived.by(() => ({
    tooLong: isPatternTooLong(findTerm, findRegex),
    shown:
      refusalDescribes(regexToggleRefusal, findTerm, findCaseSensitive) ||
      isInvalidRegex(findTerm, findRegex) ||
      verdictDescribes(patternErrorInput, findTerm, findRegex),
  }));
  const patternErrorShown = $derived(patternVerdict.shown);
  /** Whether the shown refusal is the size ceiling, so the panel can say "too
   * long" rather than "invalid". */
  const findPatternTooLong = $derived(patternVerdict.tooLong);

  /** Whether a pattern-error record describes this `(term, useRegex)` pair — the
   * ONE answer to "is this verdict current?", read by both the retirement in
   * `reconcileFindState` and the render gate. */
  function verdictDescribes(
    record: { term: string; useRegex: boolean } | null,
    term: string,
    useRegex: boolean,
  ): boolean {
    return record !== null && record.term === term && record.useRegex === useRegex;
  }

  /** The same question for the refused-toggle record, keyed on the CASE flag:
   * the mode it describes was already rolled back. */
  function refusalDescribes(
    record: { term: string; caseSensitive: boolean } | null,
    term: string,
    caseSensitive: boolean,
  ): boolean {
    return record !== null && record.term === term && record.caseSensitive === caseSensitive;
  }

  /** The ONE writer of the record, so the verdict cannot describe no input. */
  function setPatternError(standing: boolean, term: string, useRegex: boolean): void {
    patternErrorInput = standing ? { term, useRegex } : null;
  }

  /** Whether the SIZE ceiling refuses this term — a different fault from a
   * syntax error, and the panel renders a different sentence for it. */
  function isPatternTooLong(term: string, useRegex: boolean): boolean {
    if (!useRegex || !term) return false;
    // The shared superlinear-shape ceiling, not a second `2048`: a bound
    // re-declared in a second file is a bound that drifts, and this is the same
    // question `extensions.ts#mayHaveCodeBlock` asks — how long an input this
    // module will hand to a backtracking parser.
    return term.length > MAX_SHAPE_TEST_LENGTH;
  }

  /** Whether the pattern engine refuses `term` in regex mode.
   *
   * PURE, and that is a requirement rather than a preference: `patternErrorShown`
   * calls this from inside a `$derived`, so a memo written here was a side effect
   * in a derivation (and its key carried `caseSensitive`, a value the derived did
   * not otherwise read). The derived caches the answer per
   * `(term, useRegex, caseSensitive)`; `commitFindTerm` compiles once per commit.
   */
  function isInvalidRegex(term: string, useRegex: boolean): boolean {
    if (!useRegex || !term) return false;
    if (isPatternTooLong(term, useRegex)) return true;
    // The engine that will COMPILE the pattern is the gate — and that
    // engine is RE2JS, not the platform's `RegExp`: the extension compiles
    // a regex-mode term with `RE2JS.compile` and swallows the failure, so
    // an unsupported pattern produces an EMPTY result set rather than an
    // error.
    //
    // A local `new RegExp(term)` check answered a DIFFERENT question, in
    // BOTH directions: it refused `(?i)hello` and `a{2,` (which RE2
    // accepts) and accepted `(?<=foo)bar` (which RE2 rejects) — and the
    // last one is the severe one, because the search then silently found
    // nothing and "No results" was indistinguishable from an empty
    // document.
    //
    // A hand-rolled syntax heuristic cannot fix that: it can only ever
    // add false positives.
    return !isSupportedFindRegex(term, findCaseSensitive);
  }

  /**
   * The one place a search term + regex mode reaches the extension. **Both
   * entry points (typing via `applyFindTerm`, the regex toggle) belong here** —
   * a second copy of this block drifts field by field: one forwards an EMPTY
   * term, another rolls its own state back on a throw, a third skips the
   * post-command housekeeping.
   *
   * `onReject` is the rollback for a caller that has already committed its own
   * state before calling (the regex toggle flips `findRegex` first). It runs
   * on both rejection paths — pre-validation and a throw from the extension.
   *
   * `skipEmptyTerm` is the one real difference between the callers: typing
   * must forward `''` (an emptied input is how the extension's search gets
   * cleared), while the regex toggle has nothing to re-push when the box is
   * empty and the extension's flags are already right.
   */
  function commitFindTerm(
    useRegex: boolean,
    opts: { onReject?: () => void; skipEmptyTerm?: boolean } = {},
  ): boolean {
    const cmds = findCommands();
    if (!cmds) return false;
    if (isInvalidRegex(findTerm, useRegex)) {
      opts.onReject?.();
      setPatternError(true, findTerm, useRegex);
      return false;
    }
    try {
      // `setUseRegex` ONLY on the regex toggle, which is the one path that
      // can have changed the flag. **A transaction is not free:** every one
      // re-enters the whole per-transaction path (the code-block grammar
      // probe, find's own sync, and a coalesced toolbar + bubble refresh),
      // so a debounced keystroke that dispatches one merely to re-set a
      // meta flag to the value it already had costs 3 refreshes instead of
      // 1. `toggleFindOption` sets `findRegex` first and passes the new
      // value in, so it still reaches the extension.
      //
      // `findStorage()?.useRegex`, and NOT a `lastPushedRegex` memo: that
      // would be a hand-maintained THIRD copy of a fact the module can read
      // through its own accessor. Two copies of a boolean that must agree are
      // one divergence waiting to happen; the memo's only saving would be a
      // property read.
      //
      // `?? null` is the UNKNOWN case: a null storage (no live editor)
      // compares unequal, so the first commit after a mount pushes — which
      // is right, since the extension's own initial value is not this
      // module's to assume.
      if (useRegex !== (findStorage()?.useRegex ?? null)) cmds.setUseRegex(useRegex);
      if (findTerm || !opts.skipEmptyTerm) cmds.setSearchTerm(findTerm);
    } catch {
      // The extension rejected the pattern (defensive: pre-validation
      // above should have caught syntax errors first).
      opts.onReject?.();
      setPatternError(true, findTerm, useRegex);
      return false;
    }
    setPatternError(false, findTerm, useRegex);
    // A term that compiles is no longer the term a refused toggle was about.
    regexToggleRefusal = null;
    // The result set now describes THIS term — the fact the bar's counter
    // reads to decide whether it has anything honest to say. Written here,
    // on the one path where the extension accepted the term.
    findCommittedTerm = findTerm;
    // A committed term is a new RESULT SET, so any "Replaced N matches." from
    // the previous one is no longer a claim about this document. See
    // docs/details/editor-find-replace.md.
    clearReplaceOutcome();
    afterFindCommand();
    return true;
  }

  function applyFindTerm() {
    if (!latch.guard()) return;
    commitFindTerm(findRegex);
  }

  // Generation guard for the bar lifecycle: every open takes a ticket and
  // every close (and `destroy`) invalidates the outstanding ones, so a
  // close → reopen race cannot let a stale frame focus or seed the new bar.
  let openEpoch = 0;
  // `createTimeout` — see `state/defer.ts`, and its `pending` flag rather
  // than an `!== undefined` test spelled at each of the three readers.
  const findDebounceTimer = createTimeout();

  function cancelFindDebounce() {
    findDebounceTimer.clear();
  }

  /** Debounced typing path for the find input (see FIND_DEBOUNCE_MS).
   * Rapid keystrokes collapse into one search; a pending search is dropped
   * on close/destroy so a torn-down bar never searches into a dead editor. */
  function applyFindTermDebounced() {
    if (!latch.guard()) return;
    findDebounceTimer.set(applyFindTerm, FIND_DEBOUNCE_MS);
  }

  /**
   * Commit a term the box holds but the result set does not describe yet, if
   * there is one. `findPending` (not `findDebounceTimer.pending`) is the test: a
   * programmatic term arms no timer, and gating on the timer made `replaceAll`
   * rewrite the PREVIOUS term's matches. The latch stays first.
   */
  function flushFindTerm() {
    if (!latch.guard()) return;
    if (!findDebounceTimer.pending && !findPending) return;
    cancelFindDebounce();
    applyFindTerm();
  }

  /**
   * The replacement draft: the store is the source of truth and the extension
   * gets a copy. The mirror is written FIRST and unconditionally (`FindStorage`
   * has no `replaceTerm` to read back, and `afterOpened` re-pushes it); only the
   * DISPATCH is guarded, because it is the half that can be absent or throw.
   */
  function setReplaceTerm(term: string) {
    if (!latch.guard()) return;
    findReplaceTerm = term;
    const cmds = findCommands();
    if (!cmds) return;
    // A host wired without the extension has no such command. Refusing the
    // write alone (which was the old behaviour) left the field typable while
    // Replace kept inserting the extension's own term — a WRONG edit rather
    // than a missing one, and silent. The flag turns that into `disabled`
    // controls whose tip says why; see `findReplaceReason`.
    replaceUnsupported = typeof cmds.setReplaceTerm !== "function";
    if (replaceUnsupported) return;
    try {
      cmds.setReplaceTerm(term);
    } catch (error) {
      reportDegradation("find replace term could not be set.", error);
    }
  }

  function toggleFindOption(option: "case" | "word" | "regex") {
    if (!latch.guard()) return;
    if (option === "regex") {
      // No snapshot is taken on this path: `commitFindTerm` reads
      // `findCommands()` itself, after the cancel.
      const cmds = findCommands();
      if (!cmds) return;
      cancelFindDebounce();
      const next = !findRegex;
      // Whole word has no separate meaning under RE2, and the panel disables it
      // in regex mode — so turning regex ON retires the flag instead of leaving
      // the extension holding a mode the bar can only show as
      // pressed-and-unavailable (and that the user could not clear).
      if (next && findWholeWord) {
        try {
          cmds.setWholeWord(false);
        } catch (error) {
          reportDegradation("find whole-word reset failed.", error);
        }
        findWholeWord = false;
      }
      // The rollback restores the previous mode if the extension refuses the
      // term — see `commitFindTerm` — and records WHY, because the restored
      // pair is a valid search and renders no error on its own.
      findRegex = next;
      commitFindTerm(next, {
        onReject: () => {
          findRegex = !next;
          regexToggleRefusal = { term: findTerm, caseSensitive: findCaseSensitive };
        },
        skipEmptyTerm: true,
      });
      return;
    }
    // `onlyNewError`, not the default: a case/whole-word toggle acts on a
    // FLAG, and a stale pattern error (which is about the TERM) is no reason to
    // refuse it. Nothing re-asserts the error afterwards either — see the tail.
    const cmds = flushForCommand({ onlyNewError: true });
    if (!cmds) return;
    // REFUSED AFTER THE FLUSH: whole word is unreachable while regex is on (the
    // panel disables it), so a programmatic call must not create a flag
    // combination the bar cannot show or clear. The flush still runs first,
    // because a toggle is also how the user validates a pending term — its
    // error-clearing half is the answer that term needs.
    if (option === "word" && findRegex) return;
    // The mirror is written AFTER the dispatch, not before, and both calls are
    // inside one `try`: a throw here would otherwise escape through Svelte's
    // dispatch with no status row and no log — the hazard `findCommands`'
    // own docstring names — and a mirror flipped before a failing call
    // disagrees with `storage.findAndReplace` until some later transaction's
    // `syncFindState` happens to re-sync it.
    // `next` is captured BEFORE the dispatch, and that is not style: the
    // command dispatches a transaction, and `syncFindState` (wired to
    // `transaction` in `mount-editor.ts`) mirrors the extension's NEW flag
    // back through `reconcileFindState` synchronously — so a
    // `!findCaseSensitive` read AFTER the call flips the mirror to the value
    // the extension no longer holds, and the toggle renders unpressed until
    // some later transaction re-syncs it. The regex branch above captures
    // `next` for the same reason.
    const next = option === "case" ? !findCaseSensitive : !findWholeWord;
    try {
      if (option === "case") {
        cmds.setCaseSensitive(next);
        findCaseSensitive = next;
      } else {
        cmds.setWholeWord(next);
        findWholeWord = next;
      }
    } catch (error) {
      reportDegradation("find option toggle failed.", error);
      return;
    }
    // `case` / `word` change which results the extension holds, so a replace-all
    // sentence about the previous result set stops being true of the document.
    // `regex` takes the `commitFindTerm` path above, which clears it for the same
    // reason.
    clearReplaceOutcome();
    afterFindCommand();
    // **Do not re-assert the pre-flush error.** `flushForCommand` above runs
    // `flushFindTerm()`, and `commitFindTerm` records the CURRENT term's
    // verdict through `setPatternError` (clearing it on success). Snapshotting the flag
    // before the flush and restoring it afterwards resurrects an error the
    // same call has just disproved: fix an invalid regex, press Match case
    // inside `FIND_DEBOUNCE_MS`, and the flush validates the term while this
    // line puts `true` back — which disables every stepper and replace control
    // (`findStepDisabled` / `findReplaceDisabled`) and makes Enter a dead
    // key via `withFindCommand`'s `refuseIfStands`, for a search with results on
    // screen. An error that genuinely stands is not cleared either — it simply
    // survives the toggle, because nothing wrote to it.
  }

  /**
   * The prologue both command paths share. `onlyNewError` is the one REVERSED
   * clause: `withFindCommand` refuses while an error stands after the flush
   * (a user who just fixed the term must be able to step into the results),
   * while `toggleFindOption` acts on a FLAG and declines only an error its own
   * flush introduced.
   *
   * Returns the command handle, or `null` for "do nothing".
   */
  function flushForCommand(
    opts: { requireMatch?: boolean; onlyNewError?: boolean } = {},
  ): ReturnType<typeof findCommands> {
    const hadPatternError = patternErrorStands;
    flushFindTerm();
    // AFTER the flush, for the same reason both call sites read the snapshot
    // there: `editor.commands` freezes the plugin state it is built over, so a
    // snapshot taken before the flush dispatches its `setPluginMeta` onto a
    // transaction rooted in the pre-flush state — one transaction behind, and a
    // throw if the document moved under it.
    //
    // UNCONDITIONAL, and not only when the flush actually committed. A caller
    // with nothing pending — `replaceAll` straight after assigning
    // `find.findTerm` programmatically — has exactly as stale a mirror as one
    // inside the debounce window, and reading the mirrors only when
    // `findDebounceTimer.pending` is what made the `requireMatch` refusal two
    // lines below swallow it. On the flush path this is a second read of the
    // same storage object in the same frame: `findStorage()` is one liveness
    // check plus a property access.
    reconcileFindState();
    if (opts.onlyNewError ? !hadPatternError && patternErrorStands : patternErrorStands)
      return null;
    const cmds = findCommands();
    if (!cmds) return null;
    if (opts.requireMatch && findTotal === 0) return null;
    return cmds;
  }

  /**
   * Shared prologue + tail for step / replace / replace-all: refuse a standing
   * pattern error, refuse a disconnected extension, and flush a pending term so
   * the action applies to what the user can see. The handle is taken AFTER the
   * flush, because `editor.commands` freezes the plugin state at ACCESS time.
   */
  function withFindCommand(
    run: (cmds: NonNullable<ReturnType<typeof findCommands>>) => void,
    { requireMatch = false }: { requireMatch?: boolean } = {},
  ): boolean {
    // Returns WHETHER the command ran, which is not the same as "did not
    // throw". Every existing caller ignored the result, so this is purely
    // additive — and `replaceAll` needs it, because the ONE thing a refused
    // action must not do is report that it replaced nothing: the refusal paths
    // (a pattern error, a disconnected extension, no matches) all leave the
    // match count exactly as it was, so the difference a replace-all computes
    // is 0 either way.
    //
    // The flush comes FIRST, and it is the only error check: the error row
    // on screen describes the term as of the last COMMIT, so a pattern the
    // user has already fixed in the input is still showing a stale error for
    // the whole `FIND_DEBOUNCE_MS` window. Gating on that stale value first
    // made Enter/Shift+Enter/Replace dead keys for that window. The
    // post-flush read is the current one, and it is the pair
    // `toggleFindOption` already takes.
    const cmds = flushForCommand({ requireMatch });
    if (!cmds) return false;
    // **GUARDED, like every sibling dispatch.** This path is behind Enter /
    // Shift+Enter / Replace / Replace-all — two of them are Svelte event
    // handlers, so a throw escapes through dispatch with no status row and no
    // log, on the one path where the user has just pressed a key.
    // `commitFindTerm` and `toggleFindOption` already wrap their dispatch for
    // exactly this reason; this was the one command path that did not.
    //
    // `false` on a throw, because the command did NOT run: `replaceAll` reads
    // this as "the action was refused" and must not report a replacement
    // count it never computed. `afterFindCommand` is skipped for the same
    // reason — it publishes the (unchanged) result set and clears the
    // previous replace sentence, which a torn-down command has not earned.
    try {
      run(cmds);
    } catch (error) {
      reportDegradation("find command failed.", error);
      return false;
    }
    // NO `setPatternError(false, …)` here, and its absence is deliberate.
    // `flushForCommand`'s default arm returns null WHENEVER the record stands,
    // so reaching this line requires it to be absent, and nothing
    // between that check and here writes it: `findCommands()` reads storage,
    // the count test reads `findTotal`, and `run(cmds)` only reaches the three
    // closures in this file, none of which touch it. The clear this line LOOKED
    // load-bearing for actually happens inside `commitFindTerm` during the
    // flush. Moving it ABOVE `run(cmds)` would erase the very error the flush
    // just refused on.
    afterFindCommand();
    return true;
  }

  function stepFind(dir: 1 | -1) {
    if (!latch.guard()) return;
    withFindCommand((cmds) => {
      if (dir === 1) cmds.goToNextResult();
      else cmds.goToPreviousResult();
    });
  }

  /**
   * The LAST `replaceAll` as ONE record — count, resulting document, and (by
   * derivation) whether Undo is live — because those three are one claim: "a
   * batch ran and it is still the newest step".
   */
  let replaceRun = $state.raw<{ count: number; doc: Editor["state"]["doc"] | null } | null>(null);

  /** Whether the outcome line may carry an Undo control — derived, so it cannot
   * outlive the record it describes. A batch that replaced nothing dispatched no
   * step, so `undo` would revert whatever came before it. */
  const replaceAllUndoable = $derived(
    replaceRun !== null && replaceRun.count > 0 && replaceRun.doc !== null,
  );

  /** The ONE writer of the two claims the outcome line and its Undo button are
   * — every path that falsifies one falsifies the other. */
  function clearReplaceOutcome() {
    replaceRun = null;
  }

  /** The outcome line, or `null` — cleared by every path that makes the
   * sentence FALSE: a new term, a new result set, the close hook, teardown, and
   * any document edit after the batch. */
  const replaceOutcome = $derived(replaceRun === null ? null : replaceAllMessage(replaceRun.count));

  function replaceCurrent() {
    if (!latch.guard()) return;
    // A single replace supersedes the bulk one: the bar's own count moves, and
    // leaving "replaced 38" beside it is a claim about a document state
    // that no longer holds — and the bulk batch is no longer the newest step,
    // so its undo affordance goes with it.
    //
    // Gated on `ran`, unlike `replaceAll`'s up-front clear: a REFUSED single
    // replace (`requireMatch` with no results, a standing pattern error)
    // dispatched nothing, so the batch is still the newest history step and
    // its sentence is still true — clearing first revoked the Undo offer for
    // a document nothing had touched.
    const ran = withFindCommand((cmds) => cmds.replace(), { requireMatch: true });
    if (ran) clearReplaceOutcome();
  }

  function replaceAll() {
    if (!latch.guard()) return;
    // The count is read INSIDE the command — after the flush, before the run —
    // because a read out here would see the PREVIOUS search's total. A refused
    // batch attempted nothing, so the previous sentence goes either way.
    clearReplaceOutcome();
    let replaced = 0;
    const ran = withFindCommand(
      (cmds) => {
        // Inside the command, so AFTER the flush and BEFORE the run.
        // This is the number the extension replaces: `replaceAll` rewrites
        // every entry of the plugin's current result set.
        replaced = findTotal;
        cmds.replaceAll();
      },
      { requireMatch: true },
    );
    // Gated on `ran`, and `replaced` would be 0 for every refusal anyway:
    // assigning unconditionally would turn a refusal into "Replaced 0
    // matches.", which is the sentence the up-front clear exists to avoid.
    if (!ran) return;
    // The doc the batch produced, read AFTER the dispatch — the same side of
    // the flush as the count above. `replaced > 0` is what gates the undo
    // affordance (see `replaceAllUndoable`): an empty batch dispatched no
    // step, so `undo` would revert whatever came before it.
    replaceRun = { count: replaced, doc: liveEditor(getEditor())?.state.doc ?? null };
  }

  /**
   * Undo the LAST replace-all as one step, or withdraw the affordance. The batch
   * is one transaction, so one `undo` reverts all of it; the doc identity is
   * re-checked here rather than trusted from the flag.
   */
  function undoReplaceAll() {
    if (!latch.guard()) return;
    const editor = liveEditor(getEditor());
    const run = replaceRun;
    if (!editor || !run || run.doc === null || editor.state.doc !== run.doc) {
      // Either the affordance was already stale, or there is nothing to undo.
      // Both leave the same honest answer: no sentence, no button.
      clearReplaceOutcome();
      return;
    }
    clearReplaceOutcome();
    try {
      editor.commands.undo();
    } catch (error) {
      reportDegradation("replace-all undo failed.", error);
      return;
    }
    afterFindCommand();
  }

  // The scroll geometry lives in its own module (it is the find bar's VIEW
  // concern and writes nothing this store reports). `cancel`, not `destroy`, on
  // the close path: the bar can be reopened, and a destroyed coalescer is a
  // permanent latch.
  const findScroller = createFindScroller({
    getEditor,
    getContainerEl,
    getReadonly,
    getStorage: findStorage,
    getHeaderHeight,
  });

  /** Latch-guarded wrapper: the scroller itself has no teardown latch. */
  function scrollToCurrentMatch() {
    if (!latch.guard()) return;
    findScroller.scrollToCurrentMatch();
  }

  /** Retire the extension-side search — its result set and decorations.
   * Deliberately UN-guarded: it is a verb, not an entry point, and `destroy()`
   * calls it AFTER `latch.close()`, which is the case a guard cannot serve.
   * `findCommands()` already answers null for a destroyed editor, and the
   * `typeof` on the method is teardown-must-be-total (a host without the
   * extension must not throw on unmount), not defensiveness. */
  function retireSearch() {
    const cmds = findCommands();
    if (typeof cmds?.clearSearch === "function") cmds.clearSearch();
  }

  /** The session fields BOTH reset paths report on, in ONE body: the two
   * hand-kept lists could drift, and a torn-down store must not keep reporting a
   * search nobody is running. Terms/flags are separate — the plugin owns them
   * and a close keeps them. */
  function resetReportedSession() {
    findIndex = -1;
    findTotal = 0;
    findCommittedTerm = "";
    clearReplaceOutcome();
  }

  /**
   * End the search session: retire the extension's search AND the fields that
   * report on it. The reset belongs to the VERB, not to `afterClosed`, which is
   * its most privileged caller — a host on the `internals` seam would otherwise
   * keep a counter and an Undo offer for a search nobody is running.
   */
  function clearSearch() {
    if (!latch.guard()) return;
    // The liveness check lives in `findCommands` itself, so every caller gets it
    // rather than just this one (`afterClosed` reaches here from `shell.destroy()`
    // after `instance.teardown()`).
    retireSearch();
    resetReportedSession();
  }

  /** The session fields a teardown clears, in ONE body — see `destroy`, which
   * spells out why each one goes and why `findReplaceOpen` does not. */
  function resetSessionFields() {
    findTerm = "";
    findReplaceTerm = "";
    findCaseSensitive = false;
    findWholeWord = false;
    findRegex = false;
    replaceUnsupported = false;
    setPatternError(false, "", false);
    regexToggleRefusal = null;
    // The counters, committed term and outcome come from `clearSearch`'s body.
    resetReportedSession();
  }

  function destroy() {
    // The latch closes FIRST, so a `findInput` unmount write landing later cannot
    // resurrect the store — the latch is what covers the window, here and in
    // `table-grid.svelte.ts#destroy`.
    if (!latch.close()) return;
    // Bump the epoch too: it is not the latch's job. `openEpoch` guards the
    // ONE continuation that survives the turn (`afterOpened`, which awaits
    // `tick()` and then focuses), and `afterClosed` invalidates the same
    // tickets on a close that is not a teardown.
    openEpoch++;
    findScroller.destroy();
    cancelFindDebounce();
    // `destroy`, not `clear`: a pending debounce that fired after teardown would
    // search into a dead editor.
    findDebounceTimer.destroy();
    // The only retained DOM node. Svelte's unmount nulls it on the shipped path;
    // this covers the `internals` seam, where a host drives the store without a
    // component and never runs that teardown.
    findInput = null;
    // Deliberately NOT `afterClosed`: that one is latch-guarded, so calling it
    // here would refuse and skip the reset. See
    // docs/details/editor-find-replace.md §The teardown latch.
    resetSessionFields();
    // The extension-side search goes through the UN-guarded verb, because by this
    // line the latch that guards every other spelling of it is closed — on the
    // `internals` seam the decorations would otherwise outlive the store.
    retireSearch();
  }

  // Bar lifecycle. `panel.openMenu === 'find'` stays the single source of
  // truth for open-ness (the one-slot rule lives in the panel state); the
  // hooks below carry the choreography so every open path — Ctrl/Cmd+F, the
  // toolbar trigger, a host button — behaves identically. Editor.svelte
  // wires them once via panel.setPanelHooks(find.panelHooks).

  /** Copy the current selection into the find input (whitespace-trimmed,
   * capped at FIND_SEED_MAX_CHARS). */
  function seedFromSelection() {
    if (!latch.guard()) return;
    // `liveEditor`, and this is the SAME reachability `findCommands` documents
    // above: `afterOpened` calls this synchronously before its first `await`,
    // so a find re-open after `instance.teardown()` walks straight in, and
    // `editor.state.doc.textBetween` on a torn-down view is a throw out of a
    // Svelte event handler — with no status row and no log to show for it.
    const editor = liveEditor(getEditor());
    if (!editor) return;
    const { from, to, empty } = editor.state.selection;
    if (empty) return;
    // Bound the WORK before doing it, not just the result: `Ctrl+A` then
    // `Ctrl/Cmd+F` in a large document used to build and discard two
    // multi-megabyte strings to reject them on length. The pre-bound is a RANGE,
    // so it needs `SEED_POSITIONS_PER_CHAR` (a character can span several
    // positions); four is generous enough that no real seed is rejected.
    if (to - from > FIND_SEED_MAX_CHARS * SEED_POSITIONS_PER_CHAR) return;
    const text = editor.state.doc.textBetween(from, to, " ").trim();
    if (text && text.length <= FIND_SEED_MAX_CHARS) findTerm = text;
  }

  // After ANY open: seed from the selection, push the replacement draft, run the
  // search, then focus — epoch-guarded, so a close → reopen race cannot let a
  // stale frame focus the new bar.
  async function afterOpened() {
    const epoch = ++openEpoch;
    seedFromSelection();
    // The replacement draft, pushed to the extension. The store is its only
    // home (no `replaceTerm` in `FindStorage`, so nothing to read back), and
    // the extension's copy is otherwise whatever an earlier session — or the
    // previous document, after a load-failure retry — left in it. Replace and
    // Replace-all read the EXTENSION's term, so a bar whose field showed the
    // draft while the extension held something else was one press from
    // replacing with text the user could not see. Unconditional, because the
    // empty draft is equally a value to assert.
    setReplaceTerm(findReplaceTerm);
    applyFindTerm();
    await tick();
    if (epoch !== openEpoch) return;
    // The DISPLACEMENT gate: skip focusing when another panel has taken the
    // slot. Tested as two facts rather than one, because the single
    // `getPanel()?.openMenu !== 'find'` test also refused the no-panel host —
    // `getPanel` defaults to `() => null`, and `null?.openMenu` is `undefined`,
    // which is not `'find'`. So for exactly the configuration `getPanel` is
    // optional FOR ("a host that drives the bar itself: tests, a custom shell")
    // the input could never be focused at all.
    const panel = getPanel();
    if (panel && panel.openMenu !== "find") return;
    findInput?.focus();
  }

  // After ANY close: clear the extension's search (or its decorations outlive the
  // bar), reset the counters, and refocus the document only on an explicit close
  // — a displacement leaves focus for the panel that took the slot.
  function afterClosed() {
    // LATCH-guarded: this is the panel's close HOOK — an entry point, not a
    // continuation — and a host on the `internals` seam can tear the shell down
    // against a LIVE editor, where the reclaim below would yank the caret.
    if (!latch.guard()) return;
    openEpoch++;
    // `cancel`, not `destroy`: the bar can be reopened.
    findScroller.cancel();
    cancelFindDebounce();
    setPatternError(false, "", false);
    regexToggleRefusal = null;
    clearReplaceOutcome();
    // The replacement text SURVIVES a close on purpose (like `findReplaceOpen`,
    // it is a preference about the bar), so `afterOpened` re-pushes it into the
    // extension — which also covers the load-failure retry, since a retry wires
    // this same store to a fresh extension. `destroy()` still clears it.
    clearSearch();
    refocusIfSlotFree({ getEditor, getOccupied: () => getPanel()?.openMenu ?? null });
  }

  // Programmatic open (Ctrl/Cmd+F). Force-open: re-seeds and re-focuses even
  // when already open, unlike the toolbar trigger's toggle. `triggerEl` anchors
  // the panel. The no-panel arm exists because `getPanel` is optional precisely
  // for a host that drives the bar itself; `afterOpened` is reused rather than
  // re-derived, which keeps the seed → apply → tick → focus order and the epoch
  // ticket in one spelling.
  function open(triggerEl?: HTMLElement | null) {
    // Latch-guarded like every other exported entry point: after `destroy()`
    // this must refuse, or a host that tears the find store down and then
    // hits Ctrl+F opens a LIVE find bar whose store is dead — Enter and
    // Replace are guarded no-ops — and it displaces whatever palette was
    // open. The latch is what makes that window impossible; `afterOpened`'s
    // epoch only invalidates the continuation.
    if (!latch.guard()) return;
    const panel = getPanel();
    // Fire-and-forget for the same reason its own hook is: the focus lands
    // after `tick()`, and a torn-down tick must not reject unhandled.
    if (!panel) {
      fireAndForget(afterOpened());
      return;
    }
    panel.openMenuForced("find", triggerEl ?? null);
  }

  // Programmatic close (✕ button, Escape inside the inputs). No-op unless
  // find owns the slot; panel.closeMenu fires the hook that cleans up.
  function close() {
    // The latch guard, for the same reason `open()` has one: `close()`
    // writes through to the PANEL store, so an unguarded call after
    // teardown closes a menu the dead find store no longer owns.
    if (!latch.guard()) return;
    const panel = getPanel();
    if (!panel) {
      afterClosed();
      return;
    }
    if (panel.openMenu === "find") panel.closeMenu();
  }

  const panelHooks = {
    onOpen: (id: MenuId) => {
      // Fire-and-forget (focus lands after the tick); the catch keeps a
      // torn-down tick from rejecting unhandled.
      if (id === "find") fireAndForget(afterOpened());
    },
    onClose: (id: MenuId) => {
      if (id === "find") afterClosed();
    },
  };

  /**
   * The bar's gates, as ONE derivation each, so the four questions the panel
   * asks about the same flags cannot disagree.
   *
   * `findStepDisabled` — a PATTERN ERROR or an EMPTY term refuses stepping, and
   * never `findTotal`: that is 0 for the frame between a keystroke and the
   * extension's read, and gating on it made Previous/Next dead for that window
   * while Enter still stepped.
   *
   * `findReplaceDisabled` — replacing needs a match to act on, but only from a
   * count that describes the CURRENT box: `!findPending` is what keeps a stale
   * count from disabling a press that would flush and then match.
   */
  /** WHY a stepper is unavailable, or `null` when it is not — the gate and the
   * sentence a disabled stepper shows in its tip, from ONE expression. The panel
   * used to carry a bare `disabled` sourced from a different pair of conditions,
   * so a disabled stepper's tip said nothing about the refusal. The sentences
   * live in `constants.ts`. */
  const findStepReason = $derived(
    patternErrorShown
      ? FIND_STEP_INVALID_PATTERN_REASON
      : findTerm === ""
        ? FIND_STEP_NO_TERM_REASON
        : null,
  );
  const findStepDisabled = $derived(findStepReason !== null);
  /** Why the replace controls are refused, or `null`. Only the UNSUPPORTED
   * case earns a sentence: a refusal for "no matches" is self-evident from the
   * counter, while a host wired without the extension's replace command has
   * nothing on screen that would explain a dead button. Same shape as
   * `findStepReason` — gate and sentence from ONE expression. */
  const findReplaceReason = $derived(replaceUnsupported ? FIND_REPLACE_UNAVAILABLE_REASON : null);
  const findReplaceDisabled = $derived(
    findReplaceReason !== null || patternErrorShown || (!findPending && findTotal === 0),
  );

  /**
   * What the counter SAYS, and the one state its styling reads.
   *
   * `pending` blanks the counter instead of letting a count for the last
   * COMMITTED term describe a query nobody has run yet, and the styling reads
   * this same state so a silent counter can never carry the amber `.ed-miss`.
   */
  type FindCountState = "hits" | "miss" | "idle" | "error" | "pending";
  const findCountState = $derived<FindCountState>(
    patternErrorShown
      ? "error"
      : findPending
        ? "pending"
        : findTotal > 0
          ? "hits"
          : findTerm
            ? "miss"
            : "idle",
  );
  /**
   * The counter's NUMBERS (`"3/12"`), or blank. The miss WORD is not here: this
   * store holds no labels, so a literal was the one find string a localising
   * host could not reach. `FindPanel` composes it from
   * `FIND_CONTROL_LABELS.noResults` (overridable through
   * `EditorLabels.findControls`), reading the state below.
   */
  const findCountLabel = $derived(findCountState === "hits" ? `${findIndex + 1}/${findTotal}` : "");

  return {
    get findTerm() {
      return findTerm;
    },
    set findTerm(v: string) {
      if (!latch.guard()) return;
      findTerm = v;
    },
    /**
     * The replacement text, READ-ONLY: `setReplaceTerm` is the only write. A
     * setter beside it would let the mirror move without the extension, and
     * Replace would then insert the PREVIOUS term.
     */
    get findReplaceTerm() {
      return findReplaceTerm;
    },
    /**
     * The replace FOLD's visibility — read-only, because the write is
     * {@link toggleReplaceRow}. `afterClosed` and `destroy()` deliberately
     * leave it alone: the fold is a preference about the BAR, not about the
     * search session, so it persists for the lifetime of the editor mount
     * across every close and reopen.
     *
     * The toggle rather than a setter is what fixes its ownership: with a
     * public setter the value had two owners (the store held it, the panel
     * wrote it), and nothing could say which one was allowed to reset it. The
     * accessor is get-only now, so the only write is a latch-guarded method on
     * this factory.
     */
    get findReplaceOpen() {
      return findReplaceOpen;
    },
    toggleReplaceRow() {
      if (!latch.guard()) return;
      findReplaceOpen = !findReplaceOpen;
    },
    /**
     * The index of the CURRENT match within the result set, or `-1` when
     * there is none.
     *
     * The invariant the panel depends on: `findTotal > 0` implies
     * `0 <= findIndex < findTotal`, so `findIndex + 1` is a one-based
     * counter that never starts at zero. `reconcileFindState` clamps; this
     * comment is the fence.
     */
    get findIndex() {
      return findIndex;
    },
    get findTotal() {
      return findTotal;
    },
    /**
     * Whether the box holds a term the current result set does not describe yet
     * — see `findPending`. A host rendering its own counter needs this for the
     * same reason the bar does: `findTotal` is the COMMITTED term's count, and
     * showing it during the debounce is a claim about a query nobody ran.
     */
    get findPending() {
      return findPending;
    },
    get findCaseSensitive() {
      return findCaseSensitive;
    },
    get findWholeWord() {
      return findWholeWord;
    },
    get findRegex() {
      return findRegex;
    },
    /** The COMMITTED verdict: the last commit was refused as an invalid
     * regular expression. See `patternErrorStands`. */
    get findPatternRefused() {
      return patternErrorStands;
    },
    /**
     * The invalid-pattern state the BAR renders — the pattern cannot compile
     * as typed, or the last commit was refused for exactly this pair. See
     * `patternErrorShown`.
     *
     * Separate from `findPatternRefused` because the two describe different
     * things: this one answers "should the bar show the hint right now?", and
     * a host rendering its own find input wants exactly that answer.
     */
    get findPatternUnusable() {
      return patternErrorShown;
    },
    /** Whether the hint above is the size refusal — the panel picks its sentence
     * from this. See `findPatternTooLong`. */
    get findPatternTooLong() {
      return findPatternTooLong;
    },
    /** The steppers' refusal — see `findStepDisabled`. A host rendering its
     * own Previous/Next wants this answer rather than a re-derivation of it. */
    get findStepDisabled() {
      return findStepDisabled;
    },
    /** Why the steppers are refused, for the disabled proxy's tip. */
    get findStepReason() {
      return findStepReason;
    },
    /** The replace controls' refusal — see `findReplaceDisabled`. */
    get findReplaceDisabled() {
      return findReplaceDisabled;
    },
    /** Why they are refused, for the disabled control's tip — `null` for the
     * ordinary "no matches yet" case, which the counter already explains. */
    get findReplaceReason() {
      return findReplaceReason;
    },
    /** Which of the counter's five states the bar is in. */
    get findCountState() {
      return findCountState;
    },
    /** The counter's text; empty whenever the counter must stay silent. */
    get findCountLabel() {
      return findCountLabel;
    },
    /**
     * The replace-all outcome line, for the bar to render under the counter.
     *
     * Exported on the state object rather than computed in the component so the
     * MESSAGE lives beside the count it describes — the module's rule for a
     * user-facing string, and the one `contextActionFailedMessage` states: two
     * copies of one sentence is how a host's UI ends up with two dialects.
     */
    get replaceOutcome() {
      return replaceOutcome;
    },
    /**
     * Whether the outcome line may carry an Undo control.
     *
     * Separate from `replaceOutcome`, and not folded into it as "the sentence is
     * actionable": the sentence is a fact about a past action and the button is
     * a promise about the history stack, and a host rendering the message alone
     * must still get the message. See `undoReplaceAll`.
     */
    get canUndoReplaceAll() {
      return replaceAllUndoable;
    },
    get findInput() {
      return findInput;
    },
    set findInput(v: HTMLInputElement | null) {
      // The guard refuses every write once `destroy()` has closed the latch —
      // including a `bind:this` unmount write, so a torn-down store cannot
      // re-adopt a detached node `scrollToCurrentMatch` would then operate on.
      if (!latch.guard()) return;
      findInput = v;
    },
    syncFindState,
    /**
     * The IMMEDIATE term application, alongside the debounced one the panel
     * types through. Nothing in this repo calls it by name — every keystroke
     * goes through `applyFindTermDebounced` — but a host wiring its own find
     * input (a command palette, a shortcut-driven search) wants the
     * un-debounced form, and reaching for the debounced one would put a
     * `FIND_DEBOUNCE_MS` stall in front of a programmatic search.
     */
    applyFindTerm,
    applyFindTermDebounced,
    // `flushFindTerm` is deliberately NOT exposed, and there is exactly ONE
    // reason: exposing it would give a rewire host a second, racing way to
    // drive the term alongside `applyFindTerm`. It exists for the two INTERNAL
    // paths that must apply a pending debounced term before a programmatic
    // option/step/replace reads the extension — a keystroke followed
    // immediately by Enter must step the match the user can see — and the seam
    // that owns both is `flushForCommand`, which is itself internal. The pair is
    // one decision, not two.
    setReplaceTerm,
    toggleFindOption,
    stepFind,
    replaceCurrent,
    replaceAll,
    undoReplaceAll,
    clearSearch,
    /**
     * The rewire seam for a host with its OWN find result list. In this module
     * both are driven from `panelHooks` (the close resets the search, and
     * scrolling to the current match follows the selection sync), so nothing
     * in the repo calls them by name. A host rendering its own matches needs
     * the reset (or it keeps highlighting a closed search) and the scroll (or
     * its list does not follow the caret). A hand-rolled equivalent of
     * `scrollToCurrentMatch` in particular has to re-derive the
     * `prefers-reduced-motion` read and the `storage/coords` path, which is
     * exactly the coupling the doc records as the reason it does not query the
     * extension's decoration classes.
     */
    scrollToCurrentMatch,
    destroy,
    open,
    close,
    panelHooks,
  };
}

export type FindState = ReturnType<typeof createFindState>;
