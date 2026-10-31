// Find & replace state — wraps the FindAndReplace extension storage.
// Owns the find bar's full lifecycle: opening it (panel slot + selection
// seeding + input focus), closing it (clear + refocus), and the search
// surface. The editor instance and the panel state are injected so this
// module stays testable without a DOM or Svelte scheduler.

import { tick } from 'svelte';
import type { Editor } from '@tiptap/core';
import { MAX_SHAPE_TEST_LENGTH, replaceAllMessage } from '../constants';
import { liveEditor, refocusIfSlotFree } from '../panel-focus';
import { isSupportedFindRegex } from '../find-regex';
import { createFindScroller } from './find-scroll';
import { createLatch, createTimeout, fireAndForget, reportDegradation } from './defer';
import type { MenuId, PanelState } from './panel.svelte';

// The extension's commands and storage are typed BY THE PACKAGE: its `.d.ts`
// declares `FindAndReplaceStorage` and augments `@tiptap/core`'s `Storage` and
// `Commands` interfaces, which `extensions.ts` pulls into the program with its
// dynamic import. So neither shape is re-declared here — a hand-copied
// definition of someone else's type keeps type-checking after the dependency
// renames a field, and the only symptom is a counter reading `-1`/`0`.
//
// Both are read off the `Editor` TYPE this file already imports, so nothing here
// adds a `@tiptap/*` value import and the eager-graph fence is untouched.
type FindCommands = Editor['commands'];
type FindStorage = Editor['storage']['findAndReplace'];

/** Keystroke debounce for the find input: the extension searches
 * synchronously (`searchDebounceMs: 0`), so without this every keystroke in
 * a large document pays a full-document scan + decoration pass. Programmatic
 * paths (open-seed, toggles, stepping) stay immediate — only typing debounces.
 * Exported (like placement.ts's timing constants) so hosts and tests can pin
 * the contract instead of re-deriving it. */
export const FIND_DEBOUNCE_MS = 150;

/** Selection-seed cap for the find input: a multi-paragraph selection is a
 * navigation accident, not a query — longer selections leave the term alone.
 * Named (like FIND_DEBOUNCE_MS) so hosts and tests pin it, not the literal. */
export const FIND_SEED_MAX_CHARS = 100;

/** ProseMirror positions per seeded character, for the range pre-bound.
 *
 * A seed is capped in CHARACTERS; the range check runs in POSITIONS, and the two
 * are not the same unit — a position counts node boundaries, block separators
 * and marks, so a 100-character selection can easily span 400 positions. Four is
 * generous enough that no real selection of {@link FIND_SEED_MAX_CHARS} is ever
 * rejected, while still refusing `Ctrl+A` on a large document before
 * `textBetween` walks it.
 *
 * Exported because the same ceiling governs `openLinkForm`'s selection seed in
 * `context-menu.svelte.ts`, which imports it rather than carrying a second copy.
 */
export const SEED_POSITIONS_PER_CHAR = 4;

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
		getHeaderHeight = () => 0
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
	let findTerm = $state('');
	let findReplaceTerm = $state('');
	// Whether the replace fold is unfolded. STORE-OWNED, and written only through
	// `toggleReplaceRow()` below: the panel is remounted on every open and close,
	// so a component-local fold would collapse each time the bar came back. The
	// value outlives those mounts, which is the whole reason it lives here; the
	// accessor is get-only so the fold cannot be written by a component that the
	// latch no longer knows about.
	let findReplaceOpen = $state(false);
	// `-1`, not `0`: the accessor documents `-1` as "there is no current
	// match", and `readFindState` produces `-1` for every empty result set. The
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
	let findInput = $state<HTMLInputElement | null>(null);
	// The term the extension's result set belongs to. `findTotal`/`findIndex`
	// mirror the EXTENSION, so they describe the last COMMITTED term while
	// `findTerm` is the live box — and the two are up to `FIND_DEBOUNCE_MS`
	// apart. This is the third fact that makes the difference sayable, so the
	// bar can decline to show a count that belongs to another term instead of
	// reporting "1/12" for a query with no matches. Written on every successful
	// commit, cleared with the session (`afterClosed`, `destroy`).
	let findCommittedTerm = $state('');

	/** The extension's commands, typed. Returns null when no LIVE editor.
	 *
	 * The liveness half matters here specifically: this is the accessor for
	 * EVERY command call in the module (`setReplaceTerm`, `toggleFindOption`,
	 * `withFindCommand`), and none of those callers is in a try/catch — two are
	 * Svelte event handlers, so a throw escapes through dispatch with no
	 * status row and no log. `Editor.destroy()` nulls `commandManager`, so
	 * `get commands()` throws `TypeError: Cannot read properties of null`
	 * (it is the COMMAND getter that fails, not the view getter).
	 *
	 * Reachable: `panelHooks.onOpen` → `afterOpened()` runs `seedFromSelection`
	 * + `applyFindTerm` synchronously before its first `await`, so a find
	 * re-open after `instance.teardown()` walks straight into it. */
	function findCommands(): FindCommands | null {
		const editor = liveEditor(getEditor());
		return editor ? editor.commands : null;
	}

	/** The extension's storage, typed. Returns null when no editor yet — or
	 * when the one we have is gone. `liveEditor` for the same reason
	 * `findCommands` above uses it and not just the presence half: the only
	 * caller is `syncFindState`, which is wired to `editor.on('transaction')`,
	 * so a trailing transaction can land after editor teardown but before shell
	 * teardown. Reading a destroyed instance's storage cannot throw (it is a
	 * plain field), which is exactly what makes the unguarded form safe-looking
	 * and wrong: it republishes the dead instance's match count into the bar
	 * instead of reporting nothing to sync. */
	function findStorage(): FindStorage | null {
		const editor = liveEditor(getEditor());
		if (!editor) return null;
		return editor.storage.findAndReplace ?? null;
	}

	/** Publish the extension's storage into the bar's mirrors.
	 *
	 * The UNCONDITIONAL read, and the reason it is a separate function from
	 * {@link syncFindState}: that one is gated on the panel owning the slot, which
	 * is a statement about the HOT PATH (a transaction fires for every keystroke,
	 * and a closed bar has nothing to sync because `afterClosed` cleared the
	 * search). The gate is not a statement about the COMMAND path, and reading it
	 * as one made every programmatic caller a silent no-op:
	 *
	 *  - `flushForCommand`'s `requireMatch && findTotal === 0` refusal, and
	 *  - `replaceAll`'s `before = findTotal` count,
	 *
	 * both read mirrors that `afterClosed` had just zeroed, so `replaceAll()` and
	 * `stepFind()` on a store whose bar is closed did nothing — on the `internals`
	 * seam, which is documented as the route for "a host wiring its own find input
	 * (a command palette, a shortcut-driven search)".
	 *
	 * So the gate stays where the hot path is and the commands read the truth. */
	function readFindState() {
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
		if (regexToggleRefusal !== null && regexToggleRefusal !== findTerm) regexToggleRefusal = null;
	}

	function syncFindState() {
		if (!latch.guard()) return;
		// Hot path: wired to every editor transaction. Skip the storage read
		// when the bar is closed — afterClosed clears the search, so there is
		// nothing to sync. A null panel (tests, a host driving the bar itself)
		// never skips.
		const panel = getPanel();
		if (panel && panel.openMenu !== 'find') return;
		readFindState();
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
		readFindState();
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
	 * A REFUSED regex toggle, recorded against the TERM it was about.
	 *
	 * The toggle flips `findRegex` before committing and rolls the flip back when
	 * the term is not a valid pattern — and that left the bar showing nothing at
	 * all: the verdict `commitFindTerm` recorded describes the mode the user asked
	 * for, while `findRegex` (and the render gate, which reads the live pair) had
	 * already returned to the literal one. The switch popped back off with no
	 * explanation. This is a second record rather than a second write to
	 * `patternErrorInput` because it answers a different question: the pair that
	 * now stands is perfectly searchable, so retracting it (`findPatternError`
	 * false) and explaining it (`findPatternInvalid` true) have to disagree.
	 * Retires with every other verdict — a term that no longer matches (in
	 * `readFindState`), a commit that succeeds, and the two paths that end the
	 * session whose attempt it explained (`afterClosed`, `destroy`).
	 */
	let regexToggleRefusal = $state<string | null>(null);

	/**
	 * The COMMITTED verdict — `findPatternError`, and the one the command paths
	 * read.
	 *
	 * It has to be retired when the `(term, useRegex)` pair it describes no
	 * longer exists, which `readFindState` does: without it, a programmatic
	 * `find.findTerm` write (the documented `internals` seam) leaves a verdict
	 * about a term the user has already replaced, and a host that assigns a
	 * now-valid term and calls `replaceAll` is refused by `refuseIfStands`
	 * because nothing re-committed the term.
	 *
	 * It is NOT recomputed from `isInvalidRegex(term, useRegex)`: the
	 * extension-rejection arm in `commitFindTerm` sets it for a term that
	 * pre-validation accepted, and a recompute would erase that genuine failure
	 * on the very next read. The BAR does not read this — see
	 * {@link patternErrorShown}.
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
	 *
	 * Two ways to be true, and they are both about the LIVE pair:
	 *
	 *  - the box's pattern does not compile ({@link isInvalidRegex}), which is
	 *    feedback the bar has to give during typing; or
	 *  - the last commit was refused for exactly this pair — the
	 *    extension-rejection arm, whose term pre-validation accepted and which a
	 *    recompute would erase; or
	 *  - a regex toggle was refused for the term in the box — see
	 *    `regexToggleRefusal`, the one refusal the rolled-back pair cannot carry.
	 *
	 * It is NOT `patternErrorStands || …`: the committed verdict is up to one
	 * `FIND_DEBOUNCE_MS` behind the box, and OR-ing it in kept the error on
	 * screen after the user had already typed the missing paren — a
	 * `role="alert"` row, the invalid-input chrome and both disabled button
	 * families, all announcing an error the same keystroke had disproved. The
	 * record has to describe the CURRENT pair, which is also the comparison
	 * `readFindState` makes when it retires it.
	 *
	 * A `$derived`, not a getter body: `isInvalidRegex` compiles the pattern
	 * with RE2JS, and the panel reads this five times per render.
	 */
	const patternErrorShown = $derived(
		(regexToggleRefusal !== null && regexToggleRefusal === findTerm) ||
			isInvalidRegex(findTerm, findRegex) ||
			verdictDescribes(patternErrorInput, findTerm, findRegex)
	);

	/** Whether the shown refusal is the size ceiling, so the panel can say "too
	 * long" rather than "invalid". Reads the LIVE pair, like the gate above. */
	const findPatternTooLong = $derived(isPatternTooLong(findTerm, findRegex));

	/** Whether a pattern-error record describes this `(term, useRegex)` pair.
	 *
	 * The ONE answer to "is this verdict current?": `readFindState` retires on it
	 * and `patternErrorShown` renders on it, so a fix to the comparison lands in
	 * both. `null` is "no verdict", which is not the same as "a verdict about
	 * another pair" — both are not-current, which is what the callers ask.
	 */
	function verdictDescribes(
		record: { term: string; useRegex: boolean } | null,
		term: string,
		useRegex: boolean
	): boolean {
		return record !== null && record.term === term && record.useRegex === useRegex;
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

	/** The last compile verdict, keyed on the triple it was about: the bar
	 * validates the LIVE pair per keystroke and `commitFindTerm` validates the
	 * pair it was handed, so both share one RE2JS compile. Plain, not `$state` — a
	 * cache of a pure answer, written inside a derivation. */
	let compiledVerdict: {
		term: string;
		useRegex: boolean;
		caseSensitive: boolean;
		invalid: boolean;
	} | null = null;

	function isInvalidRegex(term: string, useRegex: boolean): boolean {
		if (!useRegex || !term) return false;
		if (isPatternTooLong(term, useRegex)) return true;
		const cached = compiledVerdict;
		if (
			cached &&
			cached.term === term &&
			cached.useRegex === useRegex &&
			cached.caseSensitive === findCaseSensitive
		)
			return cached.invalid;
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
		const invalid = !isSupportedFindRegex(term, findCaseSensitive);
		compiledVerdict = { term, useRegex, caseSensitive: findCaseSensitive, invalid };
		return invalid;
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
		opts: { onReject?: () => void; skipEmptyTerm?: boolean } = {}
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
	 * there is one.
	 *
	 * **A pending TIMER is one way to have one, not the definition.** A
	 * programmatic `find.findTerm` write — the documented `internals` seam, for
	 * a host wiring its own find input — arms no debounce, so gating the flush on
	 * `findDebounceTimer.pending` alone made this sequence act on the PREVIOUS
	 * term: assign `findTerm = 'invoice'`, then `replaceAll()`. The command path
	 * re-read the stale result set, `requireMatch` passed on the old count, and
	 * Replace-all rewrote the old term's matches while `findPending` had already
	 * blanked the counter — nothing on screen disagreed with it.
	 *
	 * `findPending` is the same comparison the bar renders from ("the box holds
	 * a term the result set does not describe"), so the two agree by
	 * construction. The latch stays first: a torn-down store must not commit.
	 */
	function flushFindTerm() {
		if (!latch.guard()) return;
		if (!findDebounceTimer.pending && !findPending) return;
		cancelFindDebounce();
		applyFindTerm();
	}

	/**
	 * The replacement draft: the store is the source of truth and the extension
	 * gets a copy. **Guarded like every sibling dispatch** — the extension's
	 * command is the one thing here that can be absent (a host on the `internals`
	 * seam that wired the editor without `FindAndReplace`) or throw, and both
	 * callers are outside a `try`: the panel's `oninput` (a Svelte event handler)
	 * and `afterOpened` (a fire-and-forget continuation whose remaining steps —
	 * `applyFindTerm` and the focus — would be skipped by a throw).
	 *
	 * The mirror is written FIRST and unconditionally: it is the source of truth
	 * (`FindStorage` has no `replaceTerm` to read back) and `afterOpened`
	 * re-pushes it into the extension, so a draft typed before the editor exists
	 * is delivered on the next open rather than being reverted by the one-way
	 * `value` the panel binds. What is guarded is the DISPATCH, which is the only
	 * half that can throw or be absent.
	 */
	function setReplaceTerm(term: string) {
		if (!latch.guard()) return;
		findReplaceTerm = term;
		const cmds = findCommands();
		if (!cmds || typeof cmds.setReplaceTerm !== 'function') return;
		try {
			cmds.setReplaceTerm(term);
		} catch (error) {
			reportDegradation('find replace term could not be set.', error);
		}
	}

	function toggleFindOption(option: 'case' | 'word' | 'regex') {
		if (!latch.guard()) return;
		if (option === 'regex') {
			// No snapshot is taken on this path: `commitFindTerm` reads
			// `findCommands()` itself, after the cancel.
			if (!findCommands()) return;
			cancelFindDebounce();
			const next = !findRegex;
			// The rollback restores the previous mode if the extension refuses the
			// term — see `commitFindTerm` — and records WHY, because the restored
			// pair is a valid search and renders no error on its own.
			findRegex = next;
			commitFindTerm(next, {
				onReject: () => {
					findRegex = !next;
					regexToggleRefusal = findTerm;
				},
				skipEmptyTerm: true
			});
			return;
		}
		// `refuseIfNew`, not `refuseIfStands`: a case/whole-word toggle acts on a
		// FLAG, and a stale pattern error (which is about the TERM) is no reason to
		// refuse it. Nothing re-asserts the error afterwards either — see the tail.
		const cmds = flushForCommand(false, 'refuseIfNew');
		if (!cmds) return;
		// The mirror is written AFTER the dispatch, not before, and both calls are
		// inside one `try`: a throw here would otherwise escape through Svelte's
		// dispatch with no status row and no log — the hazard `findCommands`'
		// own docstring names — and a mirror flipped before a failing call
		// disagrees with `storage.findAndReplace` until some later transaction's
		// `syncFindState` happens to re-sync it.
		try {
			if (option === 'case') {
				cmds.setCaseSensitive(!findCaseSensitive);
				findCaseSensitive = !findCaseSensitive;
			} else {
				cmds.setWholeWord(!findWholeWord);
				findWholeWord = !findWholeWord;
			}
		} catch (error) {
			reportDegradation('find option toggle failed.', error);
			return;
		}
		// `case` / `word` change which results the extension holds, so a replace-all
		// sentence about the previous result set stops being true of the document.
		// `regex` takes the `commitFindTerm` path above, which clears it for the same
		// reason.
		clearReplaceOutcome();
		afterFindCommand();
		// **Do not re-assert the pre-flush error.** `flushForCommand` above runs
		// `flushFindTerm()`, and `commitFindTerm` sets `findPatternError` to the
		// CURRENT term's verdict (it clears it on success). Snapshotting the flag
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
	 * The prologue BOTH command paths share, and the one place its two policies
	 * are written down.
	 *
	 * Five statements belong to both command paths, and one clause is REVERSED
	 * between them — which is why it is a parameter rather than erased:
	 *
	 *   - `withFindCommand` (step / replace / replace-all) refuses while a pattern
	 *     error STANDS after the flush. It does NOT care whether the error was
	 *     there before: a user who has just fixed the term must be able to step
	 *     into the results they can now see, which is the whole point of flushing
	 *     first.
	 *     - `toggleFindOption` (the case / whole-word toggles) acts anyway, and
	 *     declines only if the flush PRODUCED A NEW error — a term rejected
	 *     right now. An error already on screen is no reason to
	 *     refuse: these act on a FLAG, which is valid input whatever the term is.
	 *
	 * Those are two different questions about the same flag, and **one inverted
	 * boolean cannot express the difference** — collapsing them into a single
	 * `tolerateExistingError` refuses a step into results the user has just
	 * fixed the term to reach. Hence two named policies.
	 *
	 * Returns the command handle to act on, or `null` for "do nothing" — so
	 * neither caller has to re-derive the three guards that make it `null`.
	 */
	function flushForCommand(
		requireMatch: boolean,
		errorPolicy: 'refuseIfStands' | 'refuseIfNew'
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
		readFindState();
		if (
			errorPolicy === 'refuseIfStands' ? patternErrorStands : !hadPatternError && patternErrorStands
		) {
			return null;
		}
		const cmds = findCommands();
		if (!cmds) return null;
		if (requireMatch && findTotal === 0) return null;
		return cmds;
	}

	/**
	 * Shared prologue + tail for the three result actions (step / replace /
	 * replace-all). Three guards apply to all of them, and re-deriving them per
	 * action is how one of the three comes to drop one: a bar showing a pattern
	 * error does nothing, a disconnected extension does nothing, and any pending
	 * debounced term is flushed before the command runs so the action applies to
	 * what the user can see.
	 *
	 * `requireMatch` is the one real difference: replacing needs a match
	 * (`findTotal` is synced by the flush above), but stepping must NOT be
	 * gated on it. The mirror `findTotal` is 0 for the frame between a
	 * keystroke and the extension's storage read, and gating there would make
	 * Enter/Shift+Enter a dead key for that frame.
	 *
	 * **The snapshot is taken AFTER the flush, and that ordering is the whole
	 * contract.** `editor.commands` is a getter, not a stable handle: it builds
	 * a fresh object closing over `state.tr` and `createChainableState({ state,
	 * transaction: tr })`, and that `state` is a by-value copy — the plugin's
	 * result set is frozen at ACCESS time. Reading it before `flushFindTerm()`
	 * therefore hands the command a snapshot whose results belong to the
	 * PREVIOUS term, and the four commands under this prologue act on exactly
	 * that set. On the first search after opening the bar the stale result set is
	 * empty, so the command returns `false` and Enter does nothing at all while
	 * the counter reads "1/12". The gate and the action have to read the same
	 * frame, so `requireMatch` below is likewise deliberately after the flush.
	 */
	function withFindCommand(
		run: (cmds: NonNullable<ReturnType<typeof findCommands>>) => void,
		{ requireMatch = false }: { requireMatch?: boolean } = {}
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
		const cmds = flushForCommand(requireMatch, 'refuseIfStands');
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
			reportDegradation('find command failed.', error);
			return false;
		}
		// NO `findPatternError = false` here, and its absence is deliberate.
		// `flushForCommand`'s `refuseIfStands` branch returns null WHENEVER the flag
		// is truthy, so reaching this line requires it to be falsy, and nothing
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
	 * The LAST `replaceAll`, as one record: how many matches it replaced and the
	 * document it produced. `null` when no batch has run in this bar's lifetime.
	 *
	 * ONE record, because the three facts it replaces — the count, the document
	 * and "Undo is live" — are one claim: "a batch ran and it is still the newest
	 * step". As three fields that invariant held only while `clearReplaceOutcome`
	 * was their sole writer; here `canUndoReplaceAll` is DERIVED from the record,
	 * so the impossible states (an Undo with no sentence, a document with no
	 * count) cannot be written at all.
	 *
	 * Replace-all is the one find action whose OUTCOME the user cannot see
	 * afterwards: the bar still reads "1/38" and the document simply has fewer
	 * matches, so "replaced 38", "replaced 3 of 38" and "replaced nothing" are
	 * indistinguishable without counting.
	 *
	 * The count is `findTotal` read INSIDE the command, before the run — the number
	 * the extension actually replaces, since `replaceAll` rewrites every entry of
	 * the plugin's current results. It is NOT a delta of two match COUNTS: the
	 * extension re-runs its search over the NEW document in the same transaction,
	 * so a replacement containing the search term leaves the count unchanged
	 * (`cat` → `catalog` replaced 2 and would report "Replaced 0 matches.").
	 *
	 * `$state.raw` because `doc` is a ProseMirror document: deep-proxying one to
	 * make it observable would be both pointless and wrong, and every read here is
	 * wholesale. The undo check compares `doc` by IDENTITY — a document is
	 * immutable, so a transaction that changed nothing keeps the same object,
	 * which is exactly the discrimination the affordance needs: metadata
	 * dispatches, selection moves and the bar's own scroll transaction leave it
	 * identical, while any content edit replaces it.
	 *
	 * See docs/details/editor-find-replace.md.
	 */
	let replaceRun = $state.raw<{ count: number; doc: Editor['state']['doc'] | null } | null>(null);

	/** Whether the outcome line may carry an Undo control — derived, so it cannot
	 * outlive the record it describes. A batch that replaced nothing dispatched no
	 * step, so `undo` would revert whatever came before it. */
	const replaceAllUndoable = $derived(
		replaceRun !== null && replaceRun.count > 0 && replaceRun.doc !== null
	);

	/**
	 * Retire the outcome line and its undo affordance together.
	 *
	 * ONE writer, because the two are two claims about one document state, and
	 * every path that falsified one falsified the other: a new term, a
	 * case/whole-word toggle, a single replace, a fresh replace-all, a close, a
	 * teardown, and a document edited after the batch. Written separately they
	 * would eventually disagree — a live "Undo" beside no sentence, or a sentence
	 * beside a disabled button — and the second is the state nobody tests.
	 */
	function clearReplaceOutcome() {
		replaceRun = null;
	}

	/** The outcome line, or `null` when there is nothing new to say.
	 *
	 * Cleared by every path that makes the sentence FALSE: the first
	 * `replaceCurrent` and `replaceAll`, which supersede it; `commitFindTerm`'s
	 * success tail and `toggleFindOption` — a new TERM or a new RESULT SET; and
	 * the close hook and `destroy`, which end the sentence's context entirely.
	 * A stale count beside a counter that has moved on is a claim about a
	 * document state that no longer holds.
	 *
	 * **What deliberately does NOT clear it: `stepFind`.** Stepping moves the
	 * cursor without changing the document or the result set, so the sentence
	 * about the last replace-all is still true of the document.
	 *
	 * See docs/details/editor-find-replace.md.
	 */
	const replaceOutcome = $derived(replaceRun === null ? null : replaceAllMessage(replaceRun.count));

	function replaceCurrent() {
		if (!latch.guard()) return;
		// A single replace supersedes the bulk one: the bar's own count moves, and
		// leaving "replaced 38" beside it is a claim about a document state
		// that no longer holds — and the bulk batch is no longer the newest step,
		// so its undo affordance goes with it.
		clearReplaceOutcome();
		withFindCommand((cmds) => cmds.replace(), { requireMatch: true });
	}

	function replaceAll() {
		if (!latch.guard()) return;
		// The BEFORE count has to be read AFTER the pending debounce is flushed
		// and BEFORE the command runs, and only `withFindCommand` can supply
		// that window — its prologue is the flush. **Reading `findTotal` out here,
		// before the call, puts the read on the wrong side of that flush:**
		// `flushForCommand` commits the pending term, the extension recomputes,
		// and `afterFindCommand` → `syncFindState` rewrites `findTotal` to the
		// NEW term's count — so the number reported is the PREVIOUS search's. The
		// `withFindCommand` docstring argues at length that this ordering is the
		// whole contract; the read has to be on the same side of it.
		//
		// `replaceRun` is cleared up FRONT, like `replaceCurrent`, so a
		// REFUSED replace-all does not leave the previous run's sentence on
		// screen beside a counter and a term that have both since changed. A bulk
		// replace that gets REFUSED (a pattern error committed by the flush, a
		// disconnected extension, no matches) attempted nothing, so leaving the
		// previous run's "Replaced 38 matches." on screen is a claim about a
		// document state that has moved on.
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
			{ requireMatch: true }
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
	 * Undo the LAST replace-all as one step, or withdraw the affordance.
	 *
	 * The batch is one transaction, so one `undo` reverts all of it — and that is
	 * the whole reason this verb exists rather than a rebuild: re-running the
	 * reverse replacements would have to re-derive the term, the flags and the
	 * count, and it would fight the history stack instead of using it.
	 *
	 * **The doc identity is re-checked HERE, not trusted from the flag.**
	 * `syncFindState` retires the affordance on every transaction, but it is
	 * gated on the panel owning the slot, and a host on the `internals` seam can
	 * dispatch without ever syncing. Between a stale flag and the user's typing
	 * there is no failure the user would recognise — the document would simply
	 * lose the wrong change — so the verb refuses on its own evidence.
	 *
	 * The sentence is cleared BEFORE the dispatch: the claim it makes is false the
	 * moment the batch is reverted, and a throw from the dispatch must not leave
	 * an "Undo" that can only ever refuse.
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
			reportDegradation('replace-all undo failed.', error);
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
		getHeaderHeight
	});

	/** Latch-guarded wrapper: the scroller itself has no teardown latch. */
	function scrollToCurrentMatch() {
		if (!latch.guard()) return;
		findScroller.scrollToCurrentMatch();
	}

	/** Retire the extension-side search — drop its result set and its
	 * decorations. **Deliberately UN-guarded**, and the split is the point: it is
	 * a verb, not an entry point.
	 *
	 * `clearSearch` below is the CLOSE path's spelling of this one line, and it
	 * carries the latch because it IS an entry point (exported on the rewire
	 * seam, and what `afterClosed` ends with). A verb reached from INSIDE teardown
	 * would be refused for exactly the same reason and drop the search on the
	 * floor.
	 *
	 * Safety is not re-derived: `findCommands()` returns null for a destroyed
	 * editor (see its docstring), so the optional chain is the liveness check the
	 * latch was standing in for, and `destroy()` calling this AFTER
	 * `latch.close()` is exactly the case the guard cannot serve.
	 *
	 * The `typeof` on the METHOD is teardown-must-be-total, not defensiveness:
	 * `destroy()` is fenced on being idempotent and non-throwing (the shell can
	 * fan it out more than once), and this is the one thing it calls that reaches a
	 * command rather than a field — so a host that wired this `internals` seam
	 * without the extension installed would otherwise discover the gap by throwing
	 * on unmount. A command that is not there means there is no extension-side
	 * search to retire, which is the answer rather than a fault. */
	function retireSearch() {
		const cmds = findCommands();
		if (typeof cmds?.clearSearch === 'function') cmds.clearSearch();
	}

	/** The session fields BOTH reset paths report on, in ONE body: the two
	 * hand-kept lists could drift, and a torn-down store must not keep reporting a
	 * search nobody is running. Terms/flags are separate — the plugin owns them
	 * and a close keeps them. */
	function resetReportedSession() {
		findIndex = -1;
		findTotal = 0;
		findCommittedTerm = '';
		clearReplaceOutcome();
	}

	/**
	 * End the search session: retire the extension's search AND the fields that
	 * report on it.
	 *
	 * **Not `retireSearch()` plus a latch, which is what this used to be.** It is
	 * exported on the `internals` seam for a host rendering its own match list,
	 * and such a host got a search gone from the document while `findTotal` / `findIndex` /
	 * `replaceOutcome` still described the retired set: a counter reading "1/12"
	 * for a search nobody was running, and an Undo offer for a replace-all it
	 * could no longer undo. `afterClosed` hand-wrote the reset after calling
	 * this, so the close path was correct and the documented host path was not —
	 * the reset belongs to the verb, not to its most privileged caller.
	 *
	 * `findCommittedTerm` is part of the reset for the reason `afterClosed` gave:
	 * the extension's search is gone, so no result set describes the box's term,
	 * and the next open re-commits it in `afterOpened`.
	 */
	function clearSearch() {
		if (!latch.guard()) return;
		// Guarded: `afterClosed` reaches this from `shell.destroy()` AFTER
		// `instance.teardown()` has destroyed the tiptap instance, and
		// `editor.commands.*` on a destroyed editor throws. `safeCallHook`
		// swallowed it as a console error on every unmount that had the find
		// bar open. The check belongs in `findCommands` itself — see its
		// docstring — so every caller gets it rather than just this one.
		retireSearch();
		resetReportedSession();
	}

	function destroy() {
		// The latch closes FIRST, and that is the whole point of adding it. Every
		// entry point above now refuses, so a `findInput` unmount write landing
		// between this line and the end cannot resurrect the store — the same
		// ordering argument `table-grid.svelte.ts#destroy` makes, and the reason
		// it nulls the bound element BEFORE `latch.close()`. Here the element is
		// released after, and the latch is what covers the window.
		if (!latch.close()) return;
		// Bump the epoch too: it is not the latch's job. `openEpoch` guards the
		// ONE continuation that survives the turn (`afterOpened`, which awaits
		// `tick()` and then focuses), and `afterClosed` invalidates the same
		// tickets on a close that is not a teardown.
		openEpoch++;
		findScroller.destroy();
		cancelFindDebounce();
		// `destroy`, not `clear`: the bar can be REOPENED, so this store's
		// teardown is only real for the component — and a pending debounce that
		// fired afterwards would search into a dead editor.
		findDebounceTimer.destroy();
		// Release the bar's only retained DOM node. Written only by the panel's
		// `bind:this` (`FindPanel.svelte`), and Svelte's unmount nulls it, so the
		// shipped path retains nothing — but `createFindState` is an `internals`
		// seam, so a rewiring host that drives this store without a component
		// never runs that teardown, and `findInput` would outlive the editor on a
		// store whose handlers stay reachable. Both sibling stores that hold a
		// `bind:this` node already do this (`tableGridEl`, `contextMenuEl`).
		findInput = null;
		// …and the session fields. A store reporting a live confirmation with
		// nothing left to retire it is the one shape a teardown must not leave
		// behind, so the fields the bar reports are cleared here.
		//
		// It deliberately does NOT delegate to `afterClosed`: that one is
		// latch-guarded, so calling it from inside `latch.close()` would refuse
		// and skip the reset entirely.
		//
		// The list below is NOT a superset of `afterClosed`'s: that one ends with
		// `clearSearch()` (latch-guarded, unreachable now) and calls
		// `refocusIfSlotFree`, which a teardown must not schedule.
		//
		// `findReplaceOpen` is deliberately NOT reset: it is a preference about
		// the bar, not session state.
		// See docs/details/editor-find-replace.md §The teardown latch.
		findTerm = '';
		findReplaceTerm = '';
		findCaseSensitive = false;
		findWholeWord = false;
		findRegex = false;
		setPatternError(false, '', false);
		regexToggleRefusal = null;
		// The counters, committed term and outcome come from `clearSearch`'s body.
		resetReportedSession();
		// …and the one non-field this store owns: the extension-side search. It
		// goes through the UN-guarded verb, because by this line the latch that
		// guards every other spelling of it is closed. Nothing reaches it
		// afterwards either —
		//
		//   shell.destroy() → find.destroy()      (this line)
		//                   → panel.destroy() → closeMenu() → afterClosed() → refused
		//
		// — so on the `internals` rewire seam, where a host owns the tiptap
		// instance and tears the shell down against a LIVE editor, the
		// decorations would outlive the store that owned them with nothing left
		// that could clear them.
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
		// Bound the WORK before doing it, not just the RESULT. The cap is the
		// guard against "a multi-paragraph selection is a navigation accident, not
		// a query", and that walk plus `.trim()`'s second copy are the two most
		// expensive steps on the open path — which this function exists to keep
		// responsive (it is called synchronously from `afterOpened` before its
		// first `await`, on every open AND every `openMenuForced` re-open).
		// `Ctrl+A` then `Ctrl/Cmd+F` in a large document built and discarded two
		// multi-megabyte strings to be rejected by a length test on the result.
		//
		// The pre-bound is a RANGE, not a character count, so it needs a conversion
		// factor: positions are ProseMirror offsets and a single character can span
		// several (an emoji is 2; a block separator or a node boundary is 1 apiece).
		// Four is generous enough that no selection of `FIND_SEED_MAX_CHARS`
		// characters can be rejected by the estimate, and it still refuses the
		// pathological case without reading it.
		if (to - from > FIND_SEED_MAX_CHARS * SEED_POSITIONS_PER_CHAR) return;
		const text = editor.state.doc.textBetween(from, to, ' ').trim();
		if (text && text.length <= FIND_SEED_MAX_CHARS) findTerm = text;
	}

	// After ANY open: seed the input from the selection, run the search on
	// it, and focus the input (next tick — the panel only renders after the
	// slot change). Generation-guarded: close → reopen races a stale frame
	// that must not focus after displacement.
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
		if (panel && panel.openMenu !== 'find') return;
		findInput?.focus();
	}

	// After ANY close (Escape, ✕, another panel taking the slot): clear the
	// extension's search — otherwise its decorations outlive the bar. Focus
	// returns to the document only on explicit close (slot empty); a
	// displacement to another panel leaves focus for the new panel. The
	// refocus is deferred (see deferDocumentRefocus): an outside pointerdown
	// that closed the bar lets the browser focus the click target first, so
	// the editor never yanks focus off a host control. Counters
	// reset so a reopened bar never flashes stale counts.
	function afterClosed() {
		// **LATCH-guarded, and the latch is the right instrument here.** This is
		// the panel's close HOOK — an entry point — not a continuation, so an
		// epoch (which invalidates outstanding tickets and does nothing to the
		// methods) would be the wrong tool; that distinction is §27.
		//
		// It needs the guard because `destroy()` does NOT call into this cleanup.
		// It reaches only the ONE step that has an un-guarded spelling of its own
		// (`retireSearch`, at its tail), hand-writes the rest, and never calls
		// `refocusIfSlotFree` — so the two teardown paths differ in BOTH
		// directions.
		//
		// What is still true, and is why the guard is load-bearing rather than
		// defensive: a host owning the tiptap instance through the `internals` seam
		// and calling `shell.destroy()` against a LIVE editor reaches this with a
		// live `getPanel()`, and without the guard the reclaim below would yank the
		// caret out from under it.
		if (!latch.guard()) return;
		openEpoch++;
		// `cancel`, not `destroy`: the bar can be reopened, and the coalescer
		// must survive that (see the note at its declaration).
		findScroller.cancel();
		cancelFindDebounce();
		setPatternError(false, '', false);
		// …and the refused-toggle record, which explained THIS session's attempt.
		regexToggleRefusal = null;
		// The bar is closing, so its outcome line goes with it — a reopened bar must
		// not open showing a count from the previous session.
		clearReplaceOutcome();
		// The REPLACEMENT text deliberately SURVIVES, and the field it is now
		// paired with is why: `findReplaceOpen` is kept for the same class of
		// reason and with the same lifetime, so resetting one and keeping the
		// other left a reopened bar UNFOLDED with an empty field — the fold
		// remembering a preference the draft did not.
		//
		// Keeping it means the extension's copy has to be brought back in line,
		// because `FindStorage` has no `replaceTerm` field to read it back from
		// (the extension declares only `currentIndex`, `results`,
		// `caseSensitive`, `wholeWord`, `useRegex`) and Replace would otherwise use
		// an extension-side term from before the close. `afterOpened` re-pushes it
		// with the store as the source of truth, which also covers the
		// load-failure retry path: `Editor.svelte`'s `retryEditorLoad` re-runs
		// `wireEditorInstance` against THIS SAME `find` object and a fresh
		// extension, which the reopen then re-seeds.
		//
		// `destroy()` still clears it: a preference about the bar outlives a
		// close, not the editor.
		// The mirrors it reports on are reset by the verb itself — the host path
		// needs the same reset, and a copy here is how the two drift.
		clearSearch();
		refocusIfSlotFree({ getEditor, getOccupied: () => getPanel()?.openMenu ?? null });
	}

	// Programmatic open (Ctrl/Cmd+F). Force-open: re-seeds and re-focuses even
	// when already open, unlike the toolbar trigger's toggle. `triggerEl`
	// anchors the panel (the toolbar trigger in edit mode; the wrapper in
	// readonly, which has no trigger).
	//
	// The no-panel arm is the same one `close()` carries below, and it exists
	// because `getPanel` is OPTIONAL precisely for "a host that drives the bar
	// itself (tests, a custom shell)". Without it, `open()` would be a total
	// no-op for that configuration: no seed, no `applyFindTerm`, no focus.
	//
	// `afterOpened` is reused rather than re-derived, because it IS the panel
	// path: `openMenuForced` fires `panelHooks.onOpen`, which calls the same
	// function. That is what keeps the seed → apply → `tick` → focus ORDER and
	// the epoch ticket (which is what makes a close → reopen race safe) from
	// growing a second spelling here.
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
		panel.openMenuForced('find', triggerEl ?? null);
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
		if (panel.openMenu === 'find') panel.closeMenu();
	}

	const panelHooks = {
		onOpen: (id: MenuId) => {
			// Fire-and-forget (focus lands after the tick); the catch keeps a
			// torn-down tick from rejecting unhandled.
			if (id === 'find') fireAndForget(afterOpened());
		},
		onClose: (id: MenuId) => {
			if (id === 'find') afterClosed();
		}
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
	const findStepDisabled = $derived(patternErrorShown || findTerm === '');
	const findReplaceDisabled = $derived(patternErrorShown || (!findPending && findTotal === 0));

	/**
	 * What the counter SAYS, and the one state its styling reads.
	 *
	 * `pending` blanks the counter instead of letting a count for the last
	 * COMMITTED term describe a query nobody has run yet, and the styling reads
	 * this same state so a silent counter can never carry the amber `.ed-miss`.
	 */
	type FindCountState = 'hits' | 'miss' | 'idle' | 'error' | 'pending';
	const findCountState = $derived<FindCountState>(
		patternErrorShown
			? 'error'
			: findPending
				? 'pending'
				: findTotal > 0
					? 'hits'
					: findTerm
						? 'miss'
						: 'idle'
	);
	const findCountLabel = $derived(
		findCountState === 'hits'
			? `${findIndex + 1}/${findTotal}`
			: findCountState === 'miss'
				? 'No results'
				: ''
	);

	return {
		get findTerm() {
			return findTerm;
		},
		set findTerm(v: string) {
			if (!latch.guard()) return;
			findTerm = v;
		},
		/**
		 * The replacement text, READ-ONLY: `setReplaceTerm` is the only write.
		 *
		 * Do not add a setter beside the method. Two writers with different
		 * effects means the mirror can move while the extension's own copy stays
		 * stale, and Replace then replaces with the PREVIOUS term. The same rule
		 * binds the component side: the field is one-way, because `bind:value`
		 * would write this value without going through the latch or the push into
		 * the extension. See `TextField`'s `value` docstring.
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
		 * counter that never starts at zero. `readFindState` clamps; this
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
		get findPatternError() {
			return patternErrorStands;
		},
		/**
		 * The invalid-pattern state the BAR renders — the pattern cannot compile
		 * as typed, or the last commit was refused for exactly this pair. See
		 * `patternErrorShown`.
		 *
		 * Separate from `findPatternError` because the two describe different
		 * things: this one answers "should the bar show the hint right now?", and
		 * a host rendering its own find input wants exactly that answer.
		 */
		get findPatternInvalid() {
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
		/** The replace controls' refusal — see `findReplaceDisabled`. */
		get findReplaceDisabled() {
			return findReplaceDisabled;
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
			// `table-grid.svelte.ts`'s setter carries the same guard and the same
			// reason: `destroy()` nulls this field and THEN closes its latch, so a
			// `bind:this` unmount write landing between the two was accepted while
			// every method refused — leaving a detached node the store still
			// believes it owns, which `scrollToCurrentMatch` then operates on.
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
		panelHooks
	};
}

export type FindState = ReturnType<typeof createFindState>;
