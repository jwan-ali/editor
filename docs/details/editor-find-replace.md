# Editor find and replace

`state/find.svelte.ts` owns the find bar's state and every command it sends;
`components/FindPanel.svelte` renders it. The matches belong to
`@tiptap/extension-find-and-replace`: the store mirrors the extension's storage. The bar is open while
it holds the panel slot, and opening and closing it runs through the panel's hooks
([editor-shell.md](editor-shell.md#the-panel-slot-and-its-hooks)).

## The store's shape

| Field                                                  | Meaning                                                              | Source                       |
| ------------------------------------------------------ | -------------------------------------------------------------------- | ---------------------------- |
| `find.term`                                            | what the input holds                                                 | the panel                    |
| `find.replaceTerm`                                     | the replacement; the extension has a copy that cannot be read back   | `setReplaceTerm`             |
| `find.replaceOpen`                                     | whether the replace row is unfolded                                  | `toggleReplaceRow`           |
| `find.index`, `find.total`                             | the current match (0-based, or `-1`) and the number of matches       | the extension                |
| `find.caseSensitive` / `find.wholeWord` / `find.regex` | the three flags                                                      | the extension                |
| `find.pending`                                         | the results still belong to an earlier term                          | `term` and the searched term |
| `find.patternRefused`                                  | the last search was refused                                          | the refusal record           |
| `find.patternUnusable`, `find.patternTooLong`          | what the bar shows: the pattern in the box cannot be used, and why   | derived                      |
| `find.replaceOutcome`, `find.canUndoReplaceAll`        | the sentence after a replace-all, and whether one undo takes it back | the last batch               |

**The term in the box and the searched term are two values.** Typing searches after a pause
(`FIND_DEBOUNCE_MS`), because a search reads the whole document. The counts always describe the
searched term, so the bar blanks its counter while `find.pending`. Its buttons stay live: `prepare`
searches for what is in the box before any command runs. The two TERMS decide that, not the timer,
since a term set by code starts none and `replaceAll` would otherwise rewrite the previous term's
matches.

**`find.total > 0` means there is a current match.** The panel shows `find.index + 1` of `find.total`,
so `reconcile` clamps an index that names nothing to the first match.

**`commit` is the one place a term reaches the extension**, for typing and for the regex switch. It
sends `setUseRegex` only when the flag differs from the extension's own: every command is a
transaction, which refreshes the whole editor.

**Reading the results has two forms.** `sync` runs on every transaction and does nothing while the bar
is closed. `reconcile` reads unconditionally, and every command calls it, because its mirrors may be
stale.

**The selection seeds the term on open**, bounded before it is read
([editor-bubbles.md](editor-bubbles.md#the-link-forms-seed-is-bounded-the-way-the-find-bars-is)).

**A close keeps the term, the flags, the replacement and the unfolded row; `destroy()` clears all but
the last.** Every open sends the replacement to the extension again: it may be a new one (a retry
after a failed load), or hold what an earlier session left, and Replace uses the EXTENSION's copy.

## The regex gate

**The pattern is checked by the engine that compiles it, which is RE2.** The extension turns a pattern
it cannot compile into "no results", so the bar has to refuse it first. The browser's `RegExp` answers
another question: it refuses `(?i)hello`, which RE2 accepts, and accepts `(?<=foo)bar`, which RE2
rejects. The compiler comes through a seam (`find-regex.ts`), which `mount-editor.ts` fills, because an
import would put tiptap in the bundle every page loads. Without it the check falls back to the
platform's engine.

**A pattern over `MAX_SHAPE_TEST_LENGTH` is refused without being compiled**, since the check runs on
every keystroke. The bar says "too long" for it, not "invalid".

## The refusal paths

**A refusal is ONE record of what was refused**: the term, the mode and the case flag. It stands only
while that is what the box holds, so nothing has to clear it when the user types.

- A refused **search** (`find.patternRefused`) stops every command until the pattern is fixed.
- A refused **switch to regex** is switched back, and the term is again a valid plain search. The
  record keeps the hint on screen, or the switch would pop back without a reason; it stops nothing. It
  depends on the case flag too, because the pattern was compiled with it.

**The bar shows `find.patternUnusable`, not `find.patternRefused`.** The second is about the last
search, up to one pause behind the box, and would keep an error on screen that the user has fixed.

**A case or whole-word toggle is about a flag, not about the pattern.** Only a refusal that its own
search brought up stops it, while stepping and replacing are stopped by any that stands.

**Replacing needs a match; stepping does not.** A refused replace-all leaves no sentence, rather than
"Replaced 0 matches."; a refused single replace leaves the last batch's sentence, which is still true.

**A dead editor refuses everything**: `getCommands` answers `null` for one that is gone.

**A match the document no longer has is not scrolled to.** The scroll runs a frame later and reads the
match again; a position past the end is clamped, and a `coordsAtPos` that still throws ends the frame.

## A committed term is a new result set

"Replaced N matches." is about the results it was run on, so everything that changes them clears it: a
new term, a flag, a single replace, another batch, a close. A refused search and a step change
nothing, and leave it.

**The count is the number of matches before the run**, not a difference of two counts: replacing `cat`
with `catalog` leaves as many matches as before.

## Undo for the batch

**`replaceAll` is ONE transaction, so one `undo` reverts the batch.** But `undo` reverts the NEWEST
step, so the offer ends with the first edit after the batch. `replaceRun.doc` holds the document it
produced; a ProseMirror document is a new object after every content edit and the same one after a
selection, a scroll or a flag, so identity is the test. `sync` drops the record on a mismatch and
`undoReplaceAll` checks again.

**In the panel the button is a SIBLING of the outcome paragraph, not a child**: a control inside a
`role="status"` region is announced as part of the message.

## The teardown latch

**A latch refuses entry points; an epoch invalidates a continuation.** Every method the store returns
is wrapped with `latch.whileOpen`, and every setter checks the latch, so nothing reaches the document
after `destroy()`. `openEpoch` is for the one thing that outlives its turn: `afterOpened` waits for
`tick()` before it focuses the input, and a close in between must stop it. See
[editor-audit-lessons.md](editor-audit-lessons.md#27-an-epoch-guards-a-continuation-a-latch-guards-entry-points-and-they-are-not-substitutes).

`destroy()` closes the latch first and does not go through the close hook, which would hand the focus
to the document. It ends the extension's search too, whose highlights would outlive the store.

## The panel's text

The control strings live in `names.findControls` and can be overridden per key through
`EditorLabels.findControls`. Where the visible word is also the name, one key feeds both, so a rename
keeps the name containing the visible label (WCAG 2.5.3). The replace and undo buttons have a short
visible word (`replaceVisible`, `undoVisible`) beside a longer name (`replaceOne`, `undoReplaceAll`).

## The panel

`components/FindPanel.svelte` renders the bar inside a `PanelShell` with
`role="dialog"`. It owns the two text fields and the three option toggles, and it
writes the live term and the replacement text; everything else it reads.

**The count is ONE derivation, and the label is rendered from the STATE.**
`countState` is `'hits' | 'miss' | 'idle' | 'error' | 'pending'`, derived from
`find.patternUnusable`, `find.pending`, `find.total` and `find.term`. The counter's
text and its amber `miss` styling are both read from it.

Deriving the styling from the rendered LABEL would put a user-facing English
string in load-bearing position for a CSS class: rewording the counter, adding an
ellipsis or localising it drops the styling with no compile error and no test
failure. One expression for the state, one for the pair it renders.

**Stepping and replacing have DIFFERENT disabled states.** `find.stepReason` is the one expression
behind the steppers' `disabled` and the sentence in their tip: the pattern cannot be used, or there is
no term. It never asks for `find.total`, which is 0 until the pause after typing ends, while Enter
would still search and step. `find.replaceDisabled` does need a match, but only from a count that
belongs to the term in the box.

**Whole word and regex are mutually exclusive, and the STORE owns it.** The panel
disables Whole word in regex mode, so `find.toggleOption('regex')` retires the flag
when it turns regex on (dispatching `setWholeWord(false)` to the extension), and
`find.toggleOption('word')` refuses the flag while regex is on — after the flush,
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
