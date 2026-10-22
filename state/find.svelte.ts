// Find & replace state — wraps the FindAndReplace extension storage.
// Owns the find bar's full lifecycle: opening it (panel slot + selection
// seeding + input focus), closing it (clear + refocus), and the search
// surface. The editor instance and the panel state are injected so this
// module stays testable without a DOM or Svelte scheduler.

import { tick } from 'svelte';
import type { Editor } from '@tiptap/core';
import { getViewport, rectMidY } from '../placement';
import { replaceAllMessage } from '../constants';
import { isSameLiveEditor, liveEditor, refocusIfSlotFree } from '../panel-focus';
import { isSupportedFindRegex } from '../find-regex';
import { createRafCoalescer } from './raf-coalesce';
import { fireAndForget } from './defer';
import { createLatch, createTimeout, reportDegradation } from './defer';
import type { MenuId, PanelState } from './panel.svelte';

/** Commands added by @tiptap/extension-find-and-replace (declared in its d.ts). */
type FindCommands = {
	setSearchTerm: (term: string) => void;
	setReplaceTerm: (term: string) => void;
	setCaseSensitive: (v: boolean) => void;
	setWholeWord: (v: boolean) => void;
	setUseRegex: (v: boolean) => void;
	goToNextResult: () => void;
	goToPreviousResult: () => void;
	replace: () => void;
	replaceAll: () => void;
	clearSearch: () => void;
};

/** Storage shape of the same extension (`editor.storage.findAndReplace`). */
type FindStorage = {
	currentIndex?: number | null;
	results: Array<{ from: number; to: number }>;
	caseSensitive: boolean;
	wholeWord: boolean;
	useRegex: boolean;
};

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

/** Sub-pixel slack for a scroll comparison, in px.
 *
 * Layout rounds, so `scrollHeight > clientHeight` is true for a box that is not
 * actually scrollable. One px is the smallest slack that still absorbs the
 * rounding on a fractional-zoom surface without hiding a one-pixel overflow the
 * user could not scroll anyway.
 */
const SCROLL_EPSILON_PX = 1;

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
	 * fallback. Clamped by the caller (Editor.svelte normalizes `headerHeight`),
	 * and clamped again here so a host passing a raw negative cannot scroll up. */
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
	// COMPONENT-OWNED: nothing in this factory writes it — see the note at the
	// accessor below, which also records that the field is NOT reset when the
	// panel remounts (it cannot be: it outlives every mount of the panel). It
	// stays exposed here rather than moving to `FindPanel` because the panel
	// reads every other field from `find`, and splitting one out would give the
	// bar two sources for its state.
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
		return editor ? (editor.commands as unknown as FindCommands) : null;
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
		return (
			((editor.storage as unknown as Record<string, unknown>).findAndReplace as
				FindStorage | undefined) ?? null
		);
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
	let findPatternError = $state(false);

	function isInvalidRegex(term: string, useRegex: boolean): boolean {
		if (!useRegex || !term) return false;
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
		opts: { onReject?: () => void; skipEmptyTerm?: boolean } = {}
	): boolean {
		const cmds = findCommands();
		if (!cmds) return false;
		if (isInvalidRegex(findTerm, useRegex)) {
			opts.onReject?.();
			findPatternError = true;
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
			findPatternError = true;
			return false;
		}
		findPatternError = false;
		// A committed term is a new RESULT SET, so any "Replaced N matches." from
		// the previous one is no longer a claim about this document. See
		// docs/details/editor-find-replace.md.
		lastReplaceCount = null;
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

	function flushFindTerm() {
		if (!latch.guard()) return;
		if (!findDebounceTimer.pending) return;
		cancelFindDebounce();
		applyFindTerm();
	}

	function setReplaceTerm(term: string) {
		if (!latch.guard()) return;
		findReplaceTerm = term;
		findCommands()?.setReplaceTerm(term);
	}

	function toggleFindOption(option: 'case' | 'word' | 'regex') {
		if (!latch.guard()) return;
		if (option === 'regex') {
			// No snapshot is taken on this path: `commitFindTerm` reads
			// `findCommands()` itself, after the cancel.
			if (!findCommands()) return;
			cancelFindDebounce();
			const next = !findRegex;
			// The rollback restores the previous mode if the extension refuses
			// the term — see `commitFindTerm`.
			findRegex = next;
			commitFindTerm(next, { onReject: () => (findRegex = !next), skipEmptyTerm: true });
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
		lastReplaceCount = null;
		afterFindCommand();
		// **Do not re-assert the pre-flush error.** `flushForCommand` above runs
		// `flushFindTerm()`, and `commitFindTerm` sets `findPatternError` to the
		// CURRENT term's verdict (it clears it on success). Snapshotting the flag
		// before the flush and restoring it afterwards resurrects an error the
		// same call has just disproved: fix an invalid regex, press Match case
		// inside `FIND_DEBOUNCE_MS`, and the flush validates the term while this
		// line puts `true` back — which disables every nav/replace control
		// (`FindPanel`'s `navDisabled`) and makes Enter a dead key via
		// `withFindCommand`'s `refuseIfStands`, for a search with results on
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
		const hadPatternError = findPatternError;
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
			errorPolicy === 'refuseIfStands' ? findPatternError : !hadPatternError && findPatternError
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
		run(cmds);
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
	 * How many matches the LAST `replaceAll` replaced, or `null` when none has
	 * run in this bar's lifetime.
	 *
	 * Replace-all is the one find action whose OUTCOME the user cannot see
	 * afterwards: the bar still reads "1/38" afterwards and the document simply
	 * has fewer matches, so "replaced 38", "replaced 3 of 38" and "replaced
	 * nothing" are indistinguishable without counting.
	 *
	 * The count is therefore `findTotal` read INSIDE the command, before the run —
	 * which is the number the extension replaces, because `replaceAll` rewrites
	 * every entry of the plugin's current `results`. It is NOT a delta of two
	 * match COUNTS: the extension re-runs `searchDocument` over the NEW document
	 * as part of the same transaction, so a replacement that itself contains
	 * the search term leaves the count unchanged — `cat` → `catalog` replaced 2
	 * and would report "Replaced 0 matches."; so do `cat` → `cats` and `a` →
	 * `and`. A `Math.max(0, …)` delta also made a negative delta
	 * indistinguishable from a real zero, so the field could only ever say two
	 * things — the exact ambiguity it was introduced to remove.
	 *
	 * `$state` and not `$derived`, because it is a fact about a PAST action, not
	 * a function of current state.
	 *
	 * See docs/details/editor-find-replace.md.
	 */
	let lastReplaceCount = $state<number | null>(null);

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
	const replaceOutcome = $derived(
		lastReplaceCount === null ? null : replaceAllMessage(lastReplaceCount)
	);

	function replaceCurrent() {
		if (!latch.guard()) return;
		// A single replace supersedes the bulk one: the bar's own count moves, and
		// leaving "replaced 38" beside it is a claim about a document state
		// that no longer holds.
		lastReplaceCount = null;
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
		// `lastReplaceCount` is cleared up FRONT, like `replaceCurrent`, so a
		// REFUSED replace-all does not leave the previous run's sentence on
		// screen beside a counter and a term that have both since changed. A bulk
		// replace that gets REFUSED (a pattern error committed by the flush, a
		// disconnected extension, no matches) attempted nothing, so leaving the
		// previous run's "Replaced 38 matches." on screen is a claim about a
		// document state that has moved on.
		lastReplaceCount = null;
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
		lastReplaceCount = replaced;
	}

	// One pending frame for `scrollToCurrentMatch`, through the module's shared
	// coalescer like every other per-frame site. This one is latest-wins rather
	// than coalesce-then-run: a second call in the same frame must scroll to
	// the NEW match, and `schedule()` alone is a no-op while a frame is
	// pending. Hence `reschedule()`, which is that pair — in the ORDER that pair
	// had to be written, and as one verb, since the wrong order looks correct.
	//
	// And hence `cancel()` (not `destroy()`) on the close path, because the bar
	// can be reopened and find-scrolling must survive that.
	const scrollCoalescer = createRafCoalescer();

	// Reduced-motion preference, read ONCE PER STATE INSTANCE rather than per
	// scroll frame: `matchMedia` allocates a fresh MediaQueryList on every
	// call. A `const` inside `createFindState` scopes it to one editor mount,
	// which is the right scope and is deliberately NOT hoisted to a module memo
	// the way the toolbar's platform sniff is: reduced motion is a setting the
	// user can change without a reload, so re-reading on a fresh mount is
	// correct behaviour, not a leak. Hoisted behind the same `typeof window`
	// guard a per-call read would need, so SSR still returns the default.
	const prefersReducedMotion =
		typeof window !== 'undefined' &&
		typeof window.matchMedia === 'function' &&
		window.matchMedia('(prefers-reduced-motion: reduce)').matches;

	/**
	 * "Is there a current match to scroll to?", as ONE predicate.
	 *
	 * `scrollToCurrentMatch` needs this BEFORE the frame and again inside it —
	 * the correct shape, because the frame's re-read is required and documented.
	 * The two calls must be the SAME question, though: the inner one adds a
	 * THIRD clause, "is the indexed result actually there" (a hole in `results`,
	 * which the frame's re-read can produce and the outer cannot), and needs an
	 * `as number` cast to index with a `number | null` — the compiler saying the
	 * two shapes differ. One function, and the cast goes with it.
	 *
	 * The return is the match itself, so the caller needs no second lookup.
	 */
	function currentMatch(s: FindStorage | null) {
		if (!s) return null;
		const index = s.currentIndex;
		if (index == null) return null;
		return s.results[index] ?? null;
	}

	/** Scroll behavior honoring reduced-motion (guarded: no matchMedia in SSR). */
	function scrollBehavior(): ScrollBehavior {
		return prefersReducedMotion ? 'auto' : 'smooth';
	}

	function scrollToCurrentMatch() {
		if (!latch.guard()) return;
		const containerEl = getContainerEl();
		// `liveEditor` even though this instance is only ever used after an
		// `isSameLiveEditor` check below: the identity check needs a CAPTURE to
		// compare against, and capturing a destroyed one is how that comparison
		// gets skipped rather than failed. `??` here is the early-out for a
		// scheduled frame that outlived the editor.
		const editor = liveEditor(getEditor());
		if (!containerEl || !editor) return;
		if (!currentMatch(findStorage())) return;

		// Decoration-class-free path: source from storage/coords rather than
		// querying the current-result decoration in the DOM (which would couple
		// us to the extension's decoration class names and to a layout flush).
		// coordsAtPos is also stable even while decorations are still flushing.
		scrollCoalescer.reschedule(() => {
			// Re-read inside the frame: a keystroke between schedule and run
			// must scroll to the new match, not the stale captured one.
			// (No isConnected guard: scrolling a detached node in tests is a
			// harmless no-op, and a detached editor scrolls nowhere visible.)
			const fresh = currentMatch(findStorage());
			if (!fresh) return;
			// The frame runs after the command: a keystroke in between can
			// leave `current.from` past the new document end (or the editor
			// destroyed), where coordsAtPos throws — clamp into range and
			// bail on anything still unresolvable instead of rejecting into
			// the rAF callback. The identity check matters as much as the
			// destroyed check: a remount (the load-failure Retry path builds a
			// new Editor) between schedule and run would scroll the OLD
			// instance's document, which is detached and scrolls nowhere.
			if (!isSameLiveEditor(getEditor, editor)) return;
			let top: number;
			let bottom: number;
			try {
				const maxPos = editor.state.doc.content.size;
				const from = Math.max(0, Math.min(fresh.from, maxPos));
				({ top, bottom } = editor.view.coordsAtPos(from));
			} catch {
				// Benign by design: `coordsAtPos` reads layout, and a match at a
				// position the document no longer has throws. Recoverable —
				// scrolling is a VIEW convenience and the match is still selected
				// and still announced, so the user loses the scroll nudge and
				// nothing else. No log: this is the expected result of a race
				// between typing and the rAF that follows it, which is the path
				// every keystroke takes.
				return;
			}
			// Single-point highlight is one line; using this thin anchor's
			// midpoint is the same centering an element-rect read would achieve
			// without touching the DOM.
			const mid = rectMidY(top, bottom);
			const behavior = scrollBehavior();
			// The editor's own scroller is the target in both modes — the
			// container scroll for edit, and for readonly whenever the
			// container actually scrolls. Only the fallback below (a readonly
			// editor inside a non-scrolling container) has to move the window.
			// `+ 1` and not `> 0`: jsdom (and a sub-pixel box) report every
			// dimension as 0, so a strict comparison reads "the panel scrolls" for a
			// panel that does not. Named because every sibling threshold in this
			// file is (`FIND_DEBOUNCE_MS`, `FIND_SEED_MAX_CHARS`,
			// `REPOSITION_EPSILON_PX`) and this pair were the only two bare literals
			// in it — a reader could not tell which were policy and which were
			// arithmetic.
			if (
				!getReadonly() ||
				containerEl.scrollHeight > containerEl.clientHeight + SCROLL_EPSILON_PX
			) {
				// One rect read, one midpoint formula. Writing this block
				// twice — once inside the readonly branch, once after it — is
				// how a fix to the centring math lands in one mode only.
				scrollContainerTo(containerEl, mid, behavior);
				return;
			}
			// Center the match in the visible area below the sticky chrome
			// (WebLARS passes 112 on edit pages): without the header offset
			// the match centers under NavHeader + form bar.
			const headerH = Math.max(0, getHeaderHeight() || 0);
			const visibleH = Math.max(0, getViewport().height - headerH);
			window.scrollTo({
				top: Math.max(0, window.scrollY + mid - headerH - visibleH / 2),
				behavior
			});
		});
	}

	/** Scroll `containerEl` so the point at viewport y `mid` sits in its middle. */
	function scrollContainerTo(containerEl: HTMLElement, mid: number, behavior: ScrollBehavior) {
		const scrollerMid = containerEl.getBoundingClientRect().top + containerEl.clientHeight / 2;
		containerEl.scrollTo({ top: containerEl.scrollTop + mid - scrollerMid, behavior });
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

	function clearSearch() {
		if (!latch.guard()) return;
		// Guarded: `afterClosed` reaches this from `shell.destroy()` AFTER
		// `instance.teardown()` has destroyed the tiptap instance, and
		// `editor.commands.*` on a destroyed editor throws. `safeCallHook`
		// swallowed it as a console error on every unmount that had the find
		// bar open. The check belongs in `findCommands` itself — see its
		// docstring — so every caller gets it rather than just this one.
		retireSearch();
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
		scrollCoalescer.destroy();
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
		// `findReplaceOpen` is deliberately NOT reset: it is COMPONENT-owned.
		// See docs/details/editor-find-replace.md §The teardown latch.
		findTerm = '';
		findReplaceTerm = '';
		findIndex = -1;
		findTotal = 0;
		findCaseSensitive = false;
		findWholeWord = false;
		findRegex = false;
		findPatternError = false;
		lastReplaceCount = null;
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
		scrollCoalescer.cancel();
		cancelFindDebounce();
		findPatternError = false;
		// The bar is closing, so its outcome line goes with it — a reopened bar must
		// not open showing a count from the previous session.
		lastReplaceCount = null;
		// …and the REPLACEMENT text goes with it too. Every other session-scoped
		// field above is reset here, and this one is the field that would otherwise
		// survive a close: a reopened bar would arrive pre-filled with the
		// previous document's replacement while its search term was empty — a
		// "Replace all" one keypress away against text the user never saw typed.
		//
		// It also closes the gap on the load-failure retry path: `Editor.svelte`'s
		// `retryEditorLoad` re-runs `wireEditorInstance` against THIS SAME `find`
		// object, so the extension's four flags reset to the new document's while
		// the store's replace term kept the old one's. `afterClosed` is the one
		// place that owns this field, and nothing else writes it.
		//
		// Deliberately NOT pushed to the extension: `FindStorage` has no
		// `replaceTerm` field (the extension declares only `currentIndex`,
		// `results`, `caseSensitive`, `wholeWord`, `useRegex`), so there is
		// nothing to read back and the store is the only home for it. The
		// extension's own copy is overwritten by the next `setReplaceTerm`.
		findReplaceTerm = '';
		clearSearch();
		findIndex = -1;
		findTotal = 0;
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

	return {
		get findTerm() {
			return findTerm;
		},
		set findTerm(v: string) {
			if (!latch.guard()) return;
			findTerm = v;
		},
		get findReplaceTerm() {
			return findReplaceTerm;
		},
		set findReplaceTerm(v: string) {
			if (!latch.guard()) return;
			findReplaceTerm = v;
		},
		/**
		 * The replace FOLD's visibility — COMPONENT-OWNED, the one field here this
		 * factory does not write. `FindPanel` toggles it, and that is the only
		 * writer; nothing derives it. It is LABELLED because the uniform accessor
		 * shape is otherwise indistinguishable from the fields beside it that
		 * this factory DOES write.
		 *
		 * `afterClosed` does NOT forget it, so the fold persists for the lifetime
		 * of the editor MOUNT, across every close and reopen.
		 *
		 * It stays here so the bar has one source for its state: a field the view
		 * writes is a seam, and labelling it beats splitting the object in two.
		 * See docs/details/editor-find-replace.md §The store's shape.
		 */
		get findReplaceOpen() {
			return findReplaceOpen;
		},
		set findReplaceOpen(v: boolean) {
			// Guarded for the same reason as its siblings, and worth the extra line
			// because this is the one field this factory does NOT own: without it,
			// a rewiring host's component could still write component-owned state
			// into a torn-down store.
			if (!latch.guard()) return;
			findReplaceOpen = v;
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
		get findCaseSensitive() {
			return findCaseSensitive;
		},
		get findWholeWord() {
			return findWholeWord;
		},
		get findRegex() {
			return findRegex;
		},
		get findPatternError() {
			return findPatternError;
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
