# Editor find and replace

The find bar is two files: `state/find.svelte.ts` owns the store and every command
it dispatches, and `components/FindPanel.svelte` renders the bar. The match state
itself lives in the `@tiptap/extension-find-and-replace` plugin — the store mirrors
the plugin's storage and never owns it. The bar's lifecycle (open, seed, focus,
close, refocus) rides the panel slot and its hooks, and that part is in
[editor-shell.md](editor-shell.md#the-panel-slot-and-its-hooks); the commit ordering
is in [editor-shell.md](editor-shell.md#the-find-panels-commit-ordering).

This file covers the store's shape, the rule that decides what the outcome line
means, the paths that refuse to act, the teardown instrument, and the panel's own
contract.

## The store's shape

**The extension's storage is the source of truth, and the store keeps MIRRORS of
it.** `reconcileFindState()` publishes `editor.storage.findAndReplace` into the bar's
fields: `currentIndex` → `findIndex`, `results.length` → `findTotal`, and the three
flags → `findCaseSensitive` / `findWholeWord` / `findRegex`. Every counter in the
bar is therefore a mirror of a plugin value, and `findCommands()` is the only way
back to the plugin.

| Field                                               | Meaning                                                                                              | Owner                                  |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | -------------------------------------- |
| `findTerm`                                          | the LIVE search term — what the input holds                                                          | the panel, via `value` + `oninput`     |
| `findReplaceTerm`                                   | the replacement text; the extension holds its own copy, the store holds this one                     | the store, via `setReplaceTerm`        |
| `findReplaceOpen`                                   | whether the replace fold is open                                                                     | the store, via `toggleReplaceRow`      |
| `findIndex`                                         | the index of the CURRENT match (0-based; the panel renders `findIndex + 1`), or `-1` for "none"      | the plugin, clamped by the store       |
| `findTotal`                                         | the plugin's `results.length`                                                                        | the plugin                             |
| `findCaseSensitive` / `findWholeWord` / `findRegex` | the plugin's three flags                                                                             | the plugin                             |
| `findPatternRefused`                                | whether the last COMMIT was refused as an invalid regular expression                                 | the store                              |
| `findPatternUnusable`                               | what the BAR renders: a pattern that cannot compile as typed, or the committed verdict for THIS pair | the store (derived)                    |
| `findCommittedTerm`                                 | the term the current result set belongs to — the third fact the live/committed gap needs             | the store, written by `commitFindTerm` |
| `findPending`                                       | `findTerm !== findCommittedTerm`: the box holds a term nobody has searched yet                       | the store (derived)                    |
| `replaceRun`                                        | the last replace-all as ONE record — `{ count, doc }` — or `null` when none has run                  | the store                              |
| `replaceOutcome`                                    | the outcome line derived from `replaceRun.count`, or `null`                                          | the store                              |
| `canUndoReplaceAll`                                 | derived from `replaceRun`: the batch replaced something and `doc` is still the newest document       | the store                              |
| `findInput`                                         | the bound `<input>` node                                                                             | the panel, via `bind:this`             |

**The LIVE term and the COMMITTED term are two different values, and the gap
between them is bounded by the debounce.** `findTerm` is whatever the box holds.
The COMMITTED term is whatever the plugin holds, and it only changes when
`commitFindTerm` reaches the extension — which typing reaches through
`applyFindTermDebounced` (`FIND_DEBOUNCE_MS`, so a large document pays one scan per
burst rather than one per keystroke). Programmatic paths commit immediately.

Every counter in the bar describes the COMMITTED term's result set, not the live
one. `flushForCommand` closes the gap before any command runs, and it is the reason
the counters and the commands can be trusted to describe the same frame.

**The flush is decided by the two TERMS, not by the debounce timer.** A pending
timer is one way to hold an uncommitted term; a programmatic `find.findTerm` write
(the `internals` seam, for a host driving its own input) arms no timer at all. A
flush gated on `findDebounceTimer.pending` therefore did nothing for that host, and
`replaceAll()` rewrote the PREVIOUS term's matches while `findPending` had already
blanked the counter — nothing on screen disagreed with it. `flushFindTerm` fires
whenever `findPending` is true, which is the same comparison the bar renders.

**`findPending` is what lets a surface SAY that, instead of lying during the gap.**
`findTotal` mirrors the plugin, so during the debounce it still counts the previous
term's matches — and the counter rendered "1/12" for a query nobody had run yet. The
store therefore records which term the result set belongs to (`findCommittedTerm`,
written on the one successful commit path and cleared with the session) and derives
`findPending` from it. The bar blanks its counter while pending and keeps its
buttons live: a press FLUSHES the term before acting, so Replace and Enter are the
one pair that is correct during the window — only the count is a claim about the
wrong term. "Live" includes the stale count being ZERO: gating Replace on
`findTotal === 0` disabled it for a term that does match whenever the previous term
did not, which is the same dead-button window the steppers are already exempt from.

**`findIndex` is a POSITION in the result set, and the store clamps it.** The panel
renders `findIndex + 1` against `findTotal`, so an index that names nothing renders
`0/N` — a counter that starts at zero. The bundled extension keeps the two in step
(`currentIndex` is null only when `results` is empty), so the clamp is the guard for
a host extension that does not, and for an index that points past the end of the set.
`0` is the answer when there are results, because it is the fallback the extension
itself uses when a result set has no current index; `-1` is the answer when there
are none. The invariant is one line: **`findTotal > 0` implies
`0 <= findIndex < findTotal`**, and the counter is built on it. The counter's WORDS are not the store's: `findCountLabel`
renders the numbers alone, and `FindPanel` composes the miss word from
`FIND_CONTROL_LABELS.noResults` (overridable through `EditorLabels.findControls`), so the one
string in the bar that is not a count is reachable like every other find string.

**`commitFindTerm` is the one place a term reaches the extension**, and both entry
points (typing and the regex toggle) go through it. It pre-validates the pattern,
pushes `setSearchTerm` (and `setUseRegex` only when the flag has actually
changed), clears `findPatternRefused` on success, and runs the post-command
housekeeping. `setUseRegex` is compared against `findStorage()?.useRegex` rather
than a memo, so there is no second copy of a boolean that must agree with the
plugin's.

**`isInvalidRegex` asks the engine that will COMPILE the pattern, and that engine is
RE2JS.** `@tiptap/extension-find-and-replace` compiles a regex-mode term with
`RE2JS.compile` and swallows a compile failure into an empty result set, so the
module's gate is the only validation there is — and it has to be the extension's
own compiler, not a near neighbour of it. Native `RegExp` is one: it refuses
`(?i)hello` and `a{2,` (which RE2 accepts) and accepts `(?<=foo)bar` (which RE2
rejects) — and the last one was a silent wrong answer, because the extension
turns the failure into "no results" and the bar said so.

The compiler reaches the module through a seam (`find-regex.ts`) rather than an
import, because a static `@tiptap/extension-find-and-replace` value import in
the state layer would put the whole tiptap graph in the eager host barrel.
`mount-editor.ts` fills the seam from the deferred graph it already loads. The
seam's fallback — no compiler installed, which is the state layer's
standalone-test configuration — is the platform engine, and it is the
CONSERVATIVE one.

**The seed is capped before the read, not after it.** `seedFromSelection` bounds the
RANGE first (`FIND_SEED_MAX_CHARS * SEED_POSITIONS_PER_CHAR` positions), because the
expensive part is the walk `textBetween` does, not the string it returns. The
positions-per-character factor exists because the cap is in characters and the
range check is in ProseMirror positions, which are not the same unit. The same two
constants govern `context-menu.svelte.ts#openLinkForm`'s selection seed, which
imports them rather than carrying a second copy — see
[editor-bubbles.md](editor-bubbles.md#the-link-forms-seed-is-bounded-the-way-the-find-bars-is).

**A close forgets the session; a teardown forgets everything but the fold.** The
two paths are deliberately different lists:

| Field                                                   | Cleared on close | Cleared on `destroy()` |
| ------------------------------------------------------- | ---------------- | ---------------------- |
| `findIndex`, `findTotal`, `findCommittedTerm`           | yes              | yes                    |
| `findPatternRefused`                                    | yes              | yes                    |
| `replaceRun` (so `replaceOutcome`, `canUndoReplaceAll`) | yes              | yes                    |
| `findTerm`                                              | no               | yes                    |
| `findCaseSensitive` / `findWholeWord` / `findRegex`     | no               | yes                    |
| `findReplaceTerm`, `findReplaceOpen`                    | no               | yes / no               |

A close is a displacement: the bar can come back, so the search TERM and the three
flags survive it — they are the plugin's own state and the plugin keeps them. A
teardown ends the store, so it retires everything it reports. `findReplaceOpen` is
the one field neither path touches, because it is a preference about the BAR rather
than about the session.

**The replacement DRAFT is the second field of that class, and it used to be reset on a
different schedule.** A close cleared it while keeping the fold, so a reopened bar
arrived UNFOLDED with an EMPTY field — the fold remembering a preference the draft had
forgotten. It now survives the close, like the fold and like the search term.

The safety argument for clearing it ("Replace all one keypress away against text the
user never typed") is answered by the other half instead: `afterOpened` **re-pushes the
draft into the extension** on every open. That is load-bearing rather than tidy,
because Replace reads the EXTENSION's term and `FindStorage` has no `replaceTerm` field
to read it back from — so after a re-wired extension (the load-failure retry path)
the two copies would otherwise disagree, and the visible field would say one thing
while Replace used another. `destroy()` still clears it: a preference about the bar
outlives a close, not the editor.

**`setReplaceTerm` writes the mirror first and guards only the dispatch.** The mirror
is the source of truth (there is nothing to read back), so a draft typed before the
editor exists is delivered by the next `afterOpened`; what is wrapped is the
`setReplaceTerm` COMMAND, which can be absent on a host that wired the editor without
`FindAndReplace` and can throw. It is the last command call site to get that guard, and
the reason it needs one is the two callers: the panel's `oninput` (a Svelte handler)
and `afterOpened` (a fire-and-forget continuation whose apply-and-focus steps a throw
would skip).

**The fold is store-owned, and its only write is `toggleReplaceRow()`.** It used to be
exposed as a public setter that `FindPanel` wrote directly, which gave one value two
owners: the store held it while the view wrote it, and nothing could say which side was
allowed to reset it. The accessor is get-only now; the toggle is latch-guarded like
every other entry point. It stays in the store rather than becoming component state
because the panel is remounted on every open and close — a local fold would collapse
each time the bar came back.

**The fold therefore persists for the lifetime of the editor MOUNT**, across every close
and reopen: the flag belongs to the store, which is never recreated (not on close, not
on displacement, not on the load-failure retry path, where `wireEditorInstance` is
re-run against the same `find` object), and `destroy()` does not reset it either —
`FindPanel` is mounted and destroyed by `PanelSwitch.svelte`'s `{#if resolved}` on EVERY
open and close, but the flag lives above that.

## A committed term is a new result set

**"Replaced N matches." describes the last COMMIT, not the live document.**

Replace-all is the one find action whose outcome the user cannot see afterwards:
the bar still reads "1/38" while the document simply has fewer matches, so
"replaced 38", "replaced 3 of 38" and "replaced nothing" are indistinguishable
without counting. The count is therefore kept, and the sentence beside it is a
claim about a document state that has to stay true.

**A successful commit is a new result set, so the sentence is cleared.** A new term
(`commitFindTerm`'s success tail), a new set of results from the case/whole-word
toggles, a single replace, a replace-all, the close hook and `destroy` all clear
`replaceRun`. The counter above the sentence moves to the new result set, and
a stale count beside it would be a claim about a document state that no longer
holds.

**A REFUSED commit is not a new result set, so the sentence survives.** The pattern
never reached the extension, the result set is the one it was, and the sentence is
still true of the document.

**Stepping deliberately does NOT clear it.** `stepFind` moves the cursor without
changing the document or the result set, so the sentence about the last replace-all
is still true.

**The count is read INSIDE the command, and it is a count rather than a delta.**
`replaceAll` rewrites every entry of the plugin's current result set, so the number
of edits is the size of that set — read after the flush and before the run, because
that is the only window in which the flushed term and the plugin's results agree.
A delta of two match COUNTS is wrong in exactly the case a replace-all is most
often used for: the plugin re-runs its search over the NEW document as part of the
same transaction, so a replacement that itself contains the search term leaves the
count unchanged (`cat` → `catalog` replaced 2 and reported "Replaced 0 matches.").

## Undo for the batch

**`replaceAll` is ONE transaction, so one `undo` reverts the whole batch.** The
extension's `replaceAllResults` groups the results and calls `replaceGroup` per
group, all on the `tr` the command was handed — nothing is dispatched per match, so
the history plugin records a single step. That is what makes the affordance a
button rather than a feature: `undoReplaceAll()` calls `editor.commands.undo()`
once, and the alternative (re-running the reverse replacements) would have to
re-derive the term, the flags and the count, and would fight the history stack
instead of using it.

**"Undo is available" is a stronger claim than "a batch ran", so it is a separate
claim — but not a separate field.** `replaceRun.doc` holds the document object the
batch produced; `canUndoReplaceAll` is DERIVED from it (`count > 0 && doc !== null`),
because the count, the document and "the affordance is live" are one fact and three
fields held together only by their shared writer. `undo` reverts the NEWEST history
step; after any content edit the newest step is that edit, so an Undo offered on
the strength of the sentence alone would silently undo the user's typing and call
it a replace-all. The affordance is therefore withdrawn by `syncFindState` on the
first transaction whose document is not `replaceRun.doc`, and re-checked inside
`undoReplaceAll` — a host on the `internals` seam can dispatch without the panel
the hot path is gated on, and the verb may not trust the flag it is handed.

**The test is DOC IDENTITY.** A ProseMirror document is immutable: a transaction
that changed nothing keeps the same object, so metadata dispatches
(`setPluginMeta`, `clearSearch`), selection moves and the bar's own scroll
transaction all leave it identical, while every content edit replaces it. That is
exactly the discrimination needed, and no transaction counter can make it.
`replaceRun` is `$state.raw` — never field-written, and `doc` is a ProseMirror
document, so deep-proxying the record to make it observable would be both pointless
and wrong.

**`clearReplaceOutcome()` is the ONE writer, and now there is nothing to keep in
step.** Every path that made the sentence false made the button false too — a new
term, a case/whole-word toggle, a single replace, a fresh batch, a close, a
teardown — which as three fields was an invariant held only by that single writer.
With the record plus a derived affordance, the states that writer could have drifted
into (a live button beside no sentence) are not representable.

**In the panel the button is a SIBLING of the outcome paragraph, not a child.**
Inside it, the control would live in a `role="status"` region (interactive content
in a live region is announced as part of the message, and a moving target for
`aria-atomic`), and the paragraph is a `flex-basis: 100%` hint with no room for a
sibling in the same row.

## The refusal paths

Several paths decline to act, and every one of them says nothing.

**An invalid pattern never reaches the extension.** `commitFindTerm` pre-validates
it; on refusal it rolls the caller back (the regex toggle restores its previous
mode), raises `findPatternRefused`, and returns `false`. The bar keeps the previous
highlights.

**A refused regex toggle keeps its explanation.** The rollback restores the
literal pair, which is a perfectly valid search — so `findPatternUnusable`, which
reads the LIVE pair, said nothing and the switch popped back off with no reason
given. `toggleFindOption` records the refusal against the term AND the case flag
the pattern was compiled with (`regexToggleRefusal`) — `isInvalidRegex` reads
both, so a term-only key left the hint standing across a case toggle that
changed the verdict — and the render gate ORs it in, so the hint survives the
rollback while `findPatternRefused` — a claim about the pair that now stands —
stays retracted. It retires like every other verdict, through `refusalDescribes`:
an input it was not about (`reconcileFindState`), a commit that succeeds, and the
two paths that end the session whose attempt it explained (`afterClosed`,
`destroy`).

**A pattern longer than the ceiling is refused without being compiled.** Validation
runs on the LIVE pair on every keystroke (`findPatternUnusable`), and the find box is
the one input a user can paste a megabyte into: an unbounded compile would put a
synchronous RE2JS pass in front of every keystroke and every control the panel
disables. `MAX_FIND_REGEX_CHARS` (`state/find.svelte.ts`) bounds it, and
`commitFindTerm` shares the same gate, so an over-long term is never forwarded to
the extension either. The direction is the CONSERVATIVE one `find-regex.ts`
documents for its fallback — refused rather than searched unvalidated — and the bar says SO, in its own sentence: a pattern that is long
is not an invalid pattern, and reporting it as one is a false claim about input
the user can see in the box. `findPatternTooLong` is that distinction, read from
the same gate the refusal uses, and `FindPanel` picks its sentence from it.

The **compiler verdict is cached** on the `(term, mode, case)` triple it was
about. The bar validates the LIVE pair on every keystroke and `commitFindTerm`
validates the pair it was handed, so the two calls per keystroke asked the same
question and each paid a RE2JS compile.

**The committed verdict and the rendered hint are two different questions, and
only the second is live.** `findPatternRefused` is a statement about the pair the
last COMMIT saw, so it is up to one `FIND_DEBOUNCE_MS` behind the box — and the
bar must not render it, because a user who types the missing paren has already
disproved it. The panel reads `findPatternUnusable`, which is derived from the
LIVE pair: the pattern does not compile as typed, or the last commit was refused
for exactly this pair (the extension-rejection arm, which a recompute would erase).
The commands keep reading the committed verdict, which the flush refreshes before
they act.

**A pattern error STANDS or is NEW — two different questions about one flag.**
`withFindCommand` (step / replace / replace-all) refuses while an error stands
after the flush. `toggleFindOption` (the case and whole-word toggles) refuses only
if the flush PRODUCED a new error, because those act on a FLAG, which is valid
input whatever the term is. One inverted boolean cannot express the difference:
collapsing the two policies refuses a step into results the user has just fixed
the term to reach.

**Replacing needs a match; stepping does not.** `requireMatch` is the one real
difference between the three result actions, and the mirror it reads is 0 for the
frame between a keystroke and the plugin's storage read — gating stepping there
would make Enter and Shift+Enter dead keys for that frame.

**A dead editor refuses everything.** `findCommands()` resolves the instance
through `liveEditor`, which covers a destroyed instance as well as a missing one,
and returns `null` for both. Nothing is dispatched.

**A refused replace-all must not report "Replaced 0 matches."** `replaceCurrent` and
`replaceAll` clear `replaceRun` up FRONT, and `replaceAll` writes it only when
`withFindCommand` reports that the command actually ran. A refusal therefore
leaves the previous sentence cleared rather than replacing it with a false one.

**A match the document no longer has is not scrolled to.** The scroll to the
current match runs in a coalesced frame that re-reads the match, because a
keystroke between schedule and run must scroll to the new one. A replace-all
rewrites the document, so the captured position can be past the new end — the
position is clamped into `doc.content.size`, and a `coordsAtPos` that still throws
bails out of the frame instead of rejecting into the rAF callback. The match is
still selected and still announced; the user loses the scroll nudge and nothing
else.

## The teardown latch

**A latch refuses entry points; an epoch invalidates a continuation.** The store
owns both, for two different jobs.

The **latch** (`createLatch()` from `state/defer.ts`) guards every exported entry
point: the term appliers, the option toggles, the steppers, the replace verbs, the
scroll, the open and close verbs, and every settable field. After `destroy()` they
all refuse, so a `findInput` unmount write landing between the teardown's own
statements cannot resurrect the store.

**`open()` was the one that did not, and the sentence above was the claim it
contradicted.** It called `panel.openMenuForced('find', …)` with no guard, so a host
that destroyed the find store and then hit Ctrl+F got a LIVE find bar whose store was
dead — Enter and Replace are guarded no-ops — and it DISPLACED whatever palette was
open. `afterOpened` also bumped `openEpoch` post-destroy. `close()` had the same shape:
its effects reached `afterClosed`, which IS guarded, but the call itself wrote through
to the panel store. Both carry the latch now.

The **epoch** (`openEpoch`) guards the ONE continuation that survives a turn:
`afterOpened` awaits `tick()` and then focuses the input. A close and a teardown
both bump it, so a stale frame cannot focus a bar that is gone. It invalidates
tickets; it does nothing to the methods.

The distinction is recorded in
[editor-audit-lessons.md](editor-audit-lessons.md#27-an-epoch-guards-a-continuation-a-latch-guards-entry-points-and-they-are-not-substitutes).

**The latch is a HANDLE, and the handle is what removes the differences a bare `destroyed` flag
lets through.** It is idempotent, so a re-run teardown body re-releases nothing; it is PRESENT, so
a reader scanning the `state/` family finds one shape rather than a flag each store spells its own
way; and it is NAMED, so `destroyed: true` set at the top of a teardown — which makes the releases
below it no-ops — is a decision each store would otherwise re-derive. `close()` returns whether it
actually closed, so a caller that needs to release conditionally on being first can say so instead
of guessing.

**The split is applied per SITE, and the close hook shows it.** `afterClosed` is the panel's close
HOOK — an entry point — so it carries the LATCH: an epoch invalidates outstanding tickets and does
nothing to the methods, and a close hook that ran after teardown would still schedule a reclaim
against an editor that is gone. `afterOpened` is the opposite kind of site — a continuation that
survives a turn — so it carries the EPOCH and nothing else.

**`destroy()` closes the latch FIRST**, so the window between the teardown's own
statements is covered, and it bumps the epoch next — the latch is not the epoch's
job. It then releases the debounce, the scroll coalescer, the bound node and the
session fields.

**The two reset paths are DELIBERATELY different lists, and neither is a superset of
the other.** `afterClosed` is the CLOSE path: the bar can come back, so it forgets
the fields a reopened bar must not show stale values for and keeps the search TERM and
the three flags, which are the plugin's own state. `destroy()` ends the store, so it
retires everything it reports. The fields BOTH paths reset live in one
`resetReportedSession()` body that each calls, so the two lists stay different
while their overlap cannot drift. It does not delegate to `afterClosed` — that one is
latch-guarded, so calling it from inside `latch.close()` would refuse and skip the
reset entirely — and it cannot absorb `afterClosed`'s list either: `afterClosed` ends
with `clearSearch()`, which is not a field and is itself latch-guarded, and the one
thing `afterClosed` does that `destroy()` does not is `refocusIfSlotFree`, which is
exactly what a teardown must not schedule.

**A store that REPORTS state has to stop reporting it.** `upload.svelte.ts#clearImageStatus`
and `copy-flash.svelte.ts#destroy` both release their reported state explicitly, and find is
the third store that reports one — a match count, an index and a replace outcome for a bar that
cannot be reopened. A store reporting a live confirmation with nothing left to retire it is the
one shape a teardown must not leave behind.

**`retireSearch()` is deliberately UN-guarded**, and the split is the point: it is
a verb, not an entry point. `clearSearch()` carries the latch; `retireSearch()` is
reached from inside the teardown, where the latch that guards the entry point has
already closed and would refuse. Its liveness check is `findCommands()` returning
`null`, and the `typeof` on the METHOD is teardown-must-be-total rather than
defensiveness — a command that is not there means there is no extension-side search
to retire, which is an answer rather than a fault.

**`clearSearch()` resets the reported FIELDS as well as the extension's search.**
It is exported, so a host rendering its own match list calls it — and that host had
no way to copy the reset `afterClosed` hand-wrote afterwards, so it kept rendering
"1/12" and an Undo offer for a search that no longer existed. The field reset
belongs to the verb; `afterClosed` no longer repeats it.

## The store is two subjects, and the panel's text is one policy

The pattern-verdict records are a separate concern from the session: nothing in
`patternErrorInput`/`regexToggleRefusal` reads the editor, the extension or the
panel — which is why `find-regex.ts`, the compiler gate, already lives outside.
Splitting them into `state/find-pattern.svelte.ts` would take ~200 lines out of a
1,265-line file and make the verdicts testable without a document.

The panel's control strings (`Find`, `Replace with`, `Match case`, `Whole word`,
`Search options` — the name of the three toggles' `role="group"` — `Previous match`,
`Replace all`, `Undo`, `Close`) live in `FIND_CONTROL_LABELS`
and are overridable per key through `EditorLabels.findControls`. They used to be
literals here, justified as "a fixed label inside one bar rather than a name a
host composes" — but that is not the line the rest of the module draws:
`toolbarActions` covers exactly this kind of fixed label (`Bold`, `Undo`), and a
translated dialog with an English bar inside it is the failure the seam exists to
prevent. Where the visible word is also the name, one key feeds both, so a rename
keeps the name containing the visible label (WCAG 2.5.3); the replace and undo
verbs keep a short visible word (`replaceVisible`, `undoVisible`) beside their
longer name (`replaceOne`, `undoReplaceAll`). A
host that needs more than wording still renders its own teardown of `FindState`,
which is why the gates (`findStepDisabled`, `findReplaceDisabled`,
`findCountLabel`, …) are exposed.

## The panel

`components/FindPanel.svelte` renders the bar inside a `PanelShell` with
`role="dialog"`. It owns the two text fields and the three option toggles, and it
writes the live term and the replacement text; everything else it reads.

**The count is ONE derivation, and the label is rendered from the STATE.**
`countState` is `'hits' | 'miss' | 'idle' | 'error' | 'pending'`, derived from
`findPatternUnusable`, `findPending`, `findTotal` and `findTerm`. `count` is the
rendered PAIR — the index and the total for `'hits'`, "No results" for a `'miss'`,
nothing for the rest — and its `miss` flag is what the amber styling is composed
from, so the label and the class are one read of one state.

Deriving the styling from the rendered LABEL would put a user-facing English
string in load-bearing position for a CSS class: rewording the counter, adding an
ellipsis or localising it drops the styling with no compile error and no test
failure. One expression for the state, one for the pair it renders.

**Stepping and replacing have DIFFERENT disabled states, and the split is
`withFindCommand`'s rule.** `findStepReason` is the ONE expression behind both the
steppers' `disabled` and the sentence a disabled stepper shows in its tip — the
rendered pattern hint, or "there is no term at all" — so the button follows the box
rather than the last commit, an empty query is refused without reopening the
`findTotal` window, and a refusal is never silent. `replaceDisabled` is the count
mirror plus that same hint. `findTotal` is 0 for the frame between a
keystroke and the extension's storage read, so gating the steppers on it made
Previous/Next dead buttons for exactly the window in which Enter and Shift+Enter still
stepped — the asymmetry `withFindCommand`'s docstring argues against. Replacing does
need a match to act on (`replaceCurrent`) and a count to report (`replaceAll`), so "no
results yet" is a real refusal there.

**Whole word and regex are mutually exclusive, and the STORE owns it.** The panel
disables Whole word in regex mode, so `toggleFindOption('regex')` retires the flag
when it turns regex on (dispatching `setWholeWord(false)` to the extension), and
`toggleFindOption('word')` refuses the flag while regex is on — after the flush,
not before, so a refused toggle still validates the term the user just fixed.
Without the pair the extension kept searching with a mode the bar could only show
as pressed-and-unavailable, and that the user could not clear.

**The replace fold is a DISCLOSURE, not a toggle.** It renders `aria-expanded`
rather than `aria-pressed`, and it names the region it controls with
`aria-controls` — an id from the panel's own allocator, so the chevron cannot point
at an id another generator owns.

**The controlled region is always mounted; the inputs inside it are not.** The
region stays in the DOM whether the fold is open or closed, so the `aria-controls`
IDREF resolves at every moment rather than only while the fold is open, and the id
is stable across the toggle. The fields stay conditional, because a mounted replace
input is a SUBMITTED input and the find bar lives inside the host's own form — a
mounted-but-hidden replace field would put the user's replacement into the host's
POST body. The wrapper carries `hidden` on a plain `div` rather than on the row,
because the row's own rule is `display: flex` and an author `display` beats the UA's
`[hidden] { display: none }`.

**Enter and Shift+Enter step the matches from both fields.** Shift+Enter is
"previous match" in the replace field too, so the shift test comes before the
replace split. "Replace current match" declares an `Enter` chip and takes no
`onkeydown` — Enter's activation of a `<button>` is the default action of the
keydown, so cancelling it would cancel the click as well, and the field's handler
is a sibling that could never have seen the keydown. The steppers and "Replace all"
declare no chip, because their bindings are scoped to the inputs (or, for replace
all, absent) and a chip would imply a global one.

**A control with no `pressed` state is a stepper, not a toggle.** `IconToggle`
says "not a toggle" by having no `pressed` prop, which is why the steppers and the
replace buttons omit it and the three option toggles do not.

## The replace controls' third refusal

`findReplaceDisabled` has three inputs, and the third arrived with the tip that
explains it: a host wired without the extension's `setReplaceTerm` command gets a
DISABLED Replace / Replace all and `findReplaceReason`'s sentence in their tooltip.
Before that, `setReplaceTerm` refused the write silently while Replace kept
inserting the extension's own term — a wrong edit rather than a missing one.
