# Editor shell: the panel slot, hooks, and teardown

`state/shell.svelte.ts` (`createEditorShellState`) builds the whole state graph —
panel, toolbar, find, bubble, caret tick, tooltip and table grid — plus their cross-wiring via
panel hooks, the palette config map, and the shared `actions` dispatch surface.
`Editor.svelte` keeps only the DOM bindings, the mount lifecycle and the template; every
consumer below it reaches the graph through a prop. The copy confirmation
(`state/copy-flash.svelte.ts`) is mounted by the selection bubble, its only production
surface, and exported to a host on the `internals` seam.

## The panel slot and its hooks

All floating panels — toolbar dropdowns, palettes, link form, find bar, table grid,
the selection bubble's palettes — share **one slot**: `panel.openMenu`, a `MenuId`.
Opening one closes any other; the slot is the single source of truth for open-ness.

Choreography on open/close (seed inputs, focus, clear searches, notify the host)
lives in **domain states**, registered onto the panel via
`panel.setPanelHooks({ onOpen, onClose })`:

- **find** (`state/find.svelte.ts`) — seeds the input from the selection, runs the
  search, focuses the input (generation-guarded against close→reopen races);
  clears the extension's search on every close and refocuses the document on
  explicit close only, because displacement to another panel leaves focus for the new
  panel. The refocus is deferred one microtask (`deferDocumentRefocus` in
  `panel-focus.ts`, shared with the toolbar link form's close): an outside press that
  closed the bar lets the browser focus the click target first, so the editor never
  yanks focus off a host control. `Editor.svelte` mirrors the transitions to the
  host's `onFindOpen` callback (readonly only) — TRANSITIONS literally: the shell
  latches the last mirrored value, because the hooks fire per OPEN and
  `openMenuForced` re-enters `onOpen` for an already-open slot, so without the
  latch a host would see two `true`s for one open.
- **context menu** (`state/context-menu.svelte.ts`, `bubble.panelHooks`) — seeds and
  focuses the toolbar-opened link form on open; always clears the active context-form
  state on close (a displaced `link` panel must not gate `refreshContextMenu`
  forever) but refocuses the document on explicit close only.
- **table grid** — resets its hover state on open.

The three reactions with no owning state module — the `onFindOpen` mirror, the table
grid's hover reset and the ctx-palette guard — are ONE inline registration at that call
site, in the order they run there. They used to be three separate `setPanelHooks` calls
with their own inline predicates, which made "what happens when a panel opens" something
a reader had to reconstruct from three places. The deprecated `ctx.setPanel`
late-binding wrapper has been removed.

New open/close behaviour joins this pattern — add a hook, not an `$effect` watching
`panel.openMenu` in `Editor.svelte`.

Registrations **accumulate**; dispatch iterates over a snapshot in registration
order, each hook guarded so one throw cannot starve the rest. `onClose` fires with
the closed menu's id on every close path — Escape, outside press, and _displacement_
by another panel — so subordinate state never outlives its panel. `openMenuForced`
(Ctrl+F) re-fires `onOpen` for a re-open of the same panel; `toggleMenu` does not
(its second click closes).

`closeIfMenu(id)` closes only when `id` owns the slot, and every close originating
from a panel's own keydown goes through it (capturing the owner first): Svelte
unmounts a displaced panel asynchronously, so a keydown can land in the frame after
the slot changed hands, and an unscoped `closeMenu()` would shut whatever panel now
owns it. The same rule covers a panel's own **dispatch**: `MenuPanel` takes its
`menuId` from the `PanelSwitch` entry and closes with `closeIfMenu(menuId)` after its
`await`, because the result settles a turn later than the press. Every panel that
closes from a continuation must name itself this way.

**Announcing from a continuation needs its own ticket.** `panel.openEpoch` increments
on every OPEN (never on a close), so a dispatch that settles after the user has opened
another surface compares the epoch it started on and stays silent. `closeMenu()` +
`await` + `announce()` is otherwise a message written into whatever panel is up now —
the palette picks in `state/shell.svelte.ts` are the shipped case, and the bubble's
`stillOnTarget` is the same gate on its own identity.

`setPanelHooks` returns an unsubscribe and the panel owns its own disposers, so the
shell keeps none: `panel.destroy()` drains both registries itself. `shell.destroy()`
fans teardown out over every child it created, so Editor teardown is one call.

### The find panel's commit ordering

`withFindCommand` tested `findPatternRefused` FIRST and returned, so the flush below it
never ran: Enter/Shift+Enter in the find input and both replace keys did nothing for
the debounce window, and the corrected term was not committed either. The flush is
now first and the post-flush read is the only check.

**The error gate is a function of the last COMMIT, not of what is in the box.** The
error row describes the term as of the last commit, so for the whole
`FIND_DEBOUNCE_MS` after the user fixes a pattern the bar is still showing an error
for a pattern that is no longer on screen. That is the identical defect the
`requireMatch` note in the same docstring says stepping must NOT have — "gating
there would make Enter/Shift+Enter a dead key for that frame" — reintroduced one
line earlier, for the same key.

**The case/whole-word toggles must not RE-ASSERT the error, which is the half of
that rule that reads like a contradiction.** `toggleFindOption` acts on a FLAG, and
a stale pattern error (which is about the TERM) is no reason to refuse it — hence
`refuseIfNew` rather than `refuseIfStands`. Snapshotting `findPatternRefused`
before the flush and writing it back afterwards is the same ordering bug with
the opposite sign: the flush validates the term, and the write-back puts `true` back
over it. Nothing now re-asserts the pre-flush value.

The mirror (`findCaseSensitive` / `findWholeWord`) is written AFTER the dispatch and
both calls share one `try` — a throw here would escape through Svelte's dispatch with
no status row and no log, and a mirror flipped before a failing call disagrees with
`storage.findAndReplace` until some later transaction's `syncFindState` re-syncs it.

**The transaction-driven mirror is gated on the panel owning the slot; the COMMAND
path is not, and the two have to be different functions.** `syncFindState` is wired to
every editor transaction, so skipping the storage read while the bar is closed is
correct — `afterClosed` cleared the search, so there is nothing to sync. But
`flushForCommand` and `replaceAll` read the same mirrors to decide whether a command
has anything to act on, and reading them through the gated `syncFindState` made
`replaceAll()` / `replaceCurrent()` refuse outright and `stepFind` blind whenever the
bar was closed — which is the normal state for a host on the `internals` seam driving
its own find input (a command palette, a shortcut-driven search). So the read is split:
`reconcileFindState()` publishes the storage unconditionally and both the command prologue
and `afterFindCommand` call it, while the hot path keeps its gate. `flushForCommand`
reads it UNCONDITIONALLY rather than only after a flush, because a caller that assigned
`find.findTerm` programmatically and called `replaceAll()` with nothing pending has
exactly as stale a mirror as one inside the debounce window.

An invalid regex never reaches the extension: the bar keeps the previous highlights
and shows an inline hint. The hint reads `findPatternUnusable`, not the committed
`findPatternRefused`, because the box is up to one debounce ahead of the last commit
and a hint about a pattern the user has already fixed is a lie the same keystroke
disproved. The hint owns its own `role="alert"` and the count live region is left
EMPTY on a pattern error, so the message speaks once rather than twice.

Typing searches through `applyFindTermDebounced` (`FIND_DEBOUNCE_MS`, so a large
document pays one scan per burst, not per keystroke); programmatic paths stay
immediate. **A debounced keystroke costs three transactions instead of one** if
`commitFindTerm` re-pushes `setUseRegex` on every committed term even though only
the regex toggle can have changed the flag, and that is a plugin-meta set — a
dispatch, which re-enters the whole per-transaction path for a value it was setting
to what it already was. The guard now reads the extension's own storage
(`findStorage()?.useRegex`, and **not** a memo variable) against the requested value,
starting from `null` so the first commit always pushes.

## Subordination invariants (context menu)

Every write to `bubble.contextMenu` goes through the `setMenu` funnel:

1. **Closing, or replacing with a table/image target, resets both context form
   flags.** Stale flags would gate `refreshContextMenu` and silence selection menus
   forever. Keyed on the **target changing**, never on the new menu's type alone:
   `repositionContextMenu` runs on every capture-phase window scroll (so any scroller
   on the page reaches it) and rewrites the same `(type, el)`, and keying on the type
   dismissed the image alt-text form on a single trackpad scroll. The one case a type
   test was covering that a target-change test cannot is a bubble opening with no
   prior bubble while a subordinate form is live — the panel-slot toolbar link form
   sitting open behind it — so that is stated separately, as `formTakesOver`.

   **Order matters:** `setMenu` assigns `contextMenu` partway through, so both
   predicates (`replacesTarget`, and the `noPriorBubble` that `formTakesOver` reads)
   are captured _before_ that write, by `captureFunnelState`. Read after it,
   `contextMenu === null` is false for every non-null menu, `formTakesOver` can
   never fire, and the toolbar-link-form case is silently uncovered.

2. **Closing fires the `closeOrphanPalettes` callback.** The shell closes any open
   `ctx*` palette via a `startsWith('ctx')` prefix-match — not the `PaletteId` union,
   so future `ctx` palettes orphan too. The bubble's palettes are subordinate and
   die with it, wherever it dies (selection change, outside press, blur, Escape,
   scroll-away).

3. **`activeContextEl` is the one field the funnel does not write**, and the two
   openers of a `text` target — the only menu shape with no element anchor — are the
   two that clear it, **after** the placement and not before: `placeAtSelection` can
   return `null` (a `coordsAtPos` throw on a detached view), and a write paired with a
   fallible call belongs after it. The failure is silent and the two guards that key
   on that field both INVERT when it is null: `anchorIsVisible` skips the
   container-clipping check it exists for, and `repositionContextMenu` runs neither
   the text branch nor the anchor branch — the bubble freezes at its last coordinates
   and never closes on a detached anchor.

**There is ONE shared `LinkForm` and TWO independent render gates for it** — the
panel slot in `Editor.svelte` and the bubble's own `contextLinkOpen` — and neither
was aware of the other, so both could be true at once: two visible "Edit link"
dialogs editing one URL, with `BubbleLinkForm`'s four `bind:`/`bind:this` targets
bound twice. Whichever unmounted first wrote `null` over the survivor's node, and
`openLinkForm`'s post-tick focus landed in an arbitrary one — or nowhere, leaving the
caret on `<body>`. This is reachable with **no document `pointerdown`**: Ctrl/Cmd+K
over a selection, or a tap on a link while the toolbar link panel is already open.
`panelHooks.onOpen` now closes the bubble first, and the order is load-bearing —
`setMenu(null)` is what clears `contextLinkOpen`, so closing afterwards would put us
straight back where we started. The test asserts the INVARIANT (the bubble is gone,
so exactly one gate is true) rather than "the panel opened", which was not what was
broken.

**And `setMenu`'s own reset arm was narrower than the rule its comment stated**, so the
invariant above had a second hole the panel hook does not cover. The comment claims a
bubble opening with NO prior bubble must close the subordinate forms; the predicate was
`menu.type === 'image'`. For a `text` or `link` target the forms were **not** reset, and
`ContextBubble`'s `showForm` is true for exactly those two types — so the bubble rendered
its own `LinkForm` while `PanelSwitch` still rendered the panel-slot `BubbleLinkForm`, both
with `bind:linkUrl` / `bind:linkInput` / `bind:linkText` / `bind:linkTextInput` wired to
the same four store fields. That is the state this section declares IMPOSSIBLE, one layer
down. It is reachable with no pointer at all (`openTableMenu` via `Alt+Shift+T` or
`Shift+F10` writes a `text` target) and through the `internals` rewire seam, whose
justification for the neighbouring re-assertion arm is exactly those grounds.

The predicate now asks whether a subordinate form is **LIVE** —
`(contextLinkOpen || contextImageAltOpen)` — which covers every target type and retires
the special case. The `image` arm had only been correct by accident: `contextImageAltOpen`
cannot be true without a prior menu, which is an argument the comment never made and a
reader could not have supplied. Two existing tests asserted the old behaviour as intent
("a link bubble opening behind the toolbar form is a legitimate continuation, not a
takeover"); they were rewritten to assert the invariant, because the continuation reading
is what made the duplication look acceptable.

**`BubbleLinkForm`'s `href` is a REQUIRED prop, and both callers pass a tracked
expression.** It was `href = bubble.linkHref`, a prop DEFAULT — read once at component
init — so the panel-slot form carried whatever `linkHref` held when it mounted while the
bubble's form, which passes its own `liveHref` `$derived`, tracked it. Same store, same
field, two answers, and nothing said which was which. The two render gates coincided for
as long as the panel branch remounted per open, so nothing failed; making the prop
required means each caller names its own reactive source and the divergence cannot be
reintroduced by forgetting an argument.

Escape in the mount wiring's keydown and the editor-blur handler both call
`bubble.close()` (not a raw null assignment) for the same reason. The shared link
form has one entry point, `bubble.openLinkForm(seedHref, mode)` — `replace` (the
ADD-LINK path, `bubbleLink`: nothing to accumulate, the selection is not a link yet) vs
`accumulate` (the EDIT path — `editLink`, the preview card's Edit — and the toolbar form
keep a typed draft only for the same anchor/selection) — covering `bubbleLink`, `editLink`,
the toolbar trigger and the preview card's Edit. Opens are generation-guarded
(`linkFormEpoch`, the same pattern as find's `openEpoch`), so a rapid A → B re-open
never lets A's tick focus or reseed B.

**The shared link form is bound to the bubble state in exactly one file.**
`components/BubbleLinkForm.svelte` owns the bind list; `LinkForm.dom.test.ts` reads both
files' SOURCE and fails if a `$bindable` prop is unbound in the wrapper, or if a
second component renders `LinkForm` directly. Only `href`'s expression and the
bubble-only `variant`/`onclose` actually differ, and the duplication's failure mode
is silent: add a fifth bindable, wire it in one caller, and the other surface's draft
is permanently stale — no type error, because all four default to `''`/`null`.

## Write protection

The slot is **write-protected**: `openMenu`, `openTriggerEl` and `openPanelEl` are
read-only; every write goes through `toggleMenu` / `openMenuForced` / `closeMenu` /
`closeIfMenu` (or `use:panel` for `openPanelEl`), so the hooks and slot invariants
cannot be bypassed. The same discipline applies to `bubble.contextMenu` —
read-only outside the module, every write through the `setMenu` funnel.

Two-way bindable flags keep their setters because Svelte `bind:` needs them:
`contextLinkUrl`, `contextLinkInput`, `contextLinkText`, `contextLinkTextInput`,
`findInput`, `tableHover`, `tableGridEl`.

`findReplaceOpen` is NOT on that list, and it is the one field whose ownership needed
deciding rather than documenting. Its accessor once had a public setter that `FindPanel` wrote
directly, so the store held the value while the view wrote it; the same docstring also claimed a
reset that could not happen, because the flag outlives every mount of the panel. It is now
get-only, with a latch-guarded `toggleReplaceRow()` as the only write — and because the panel is
remounted by `PanelSwitch`'s `{#if resolved}` on every open and close, it stays in the store: a
component-local fold would collapse each time the bar came back.

`replaceRun` (the last replace-all's count + document, as one record) is the mirror image, and the claim about it was the one the store's own
docstring made: cleared by "the first `replaceCurrent` and by the close hook". Both were
true and both were incomplete, because **the sentence describes the document, and the two
omitted paths are the ones that change what it describes.** Nothing cleared it when the
SEARCH changed, so search `cat` → Replace all → type one more character and the bar
renders `role="status"` "Replaced 38 matches." directly beneath a counter that has moved to
`3/12`. The clearing list is now every path that makes the sentence false — both replace
verbs, `commitFindTerm`'s success tail, `toggleFindOption`, and the close/teardown pair —
and what deliberately does **not** clear it is `stepFind`, because stepping moves the cursor
without changing the document or the result set, so the sentence is still true. The fence is
`find.dom.test.ts`'s "clears the outcome when the TERM changes, and keeps it across a step",
which asserts both halves.

`tableHover` sits in the same list and IS reset on the panel's `onOpen` hook (`shell.svelte.ts`),
because the hover survives a close (Escape mid-hover) and the hook is what resets it on the way back
in. Its public setter therefore has a real production writer — the shell's `null` — which is worth
recording because `clampCell`'s docstring used to name that setter as the path that could hand it a
non-number, when every actual reader uses the GETTER and the setter's only value is `null`.

The write-protection claim is about `contextMenu`, and the list above is narrower
than "no invariant sits behind them" makes it sound. `contextLinkOpen` and
`contextImageAltOpen` are also settable from outside, and they are exactly the flags
the subordination rule above is about: a stale one gates `refreshContextMenu` and arms
the hover tracker's `isFormOpen`. `contextLinkHasLink` and `linkHref` are driven from
`ContextBubble` for the same reason, but through the exported verb `adoptLinkMirror`
rather than through setters — so the policy for resolving them stays in one place and
a third writer cannot spell a different one.

**BOTH mirror fields are reset by the FUNNEL, and this file said otherwise for long
enough to be believed.** `setMenu` routes through `closeSubordinateForms`, which calls
`adoptLinkMirror('', false)` — so it clears `linkHref` too, on every close and on
every target replacement. The claim that it "never touches `linkHref`" appeared here and
on the field's own docstring, and sites hand-wrote a `linkHref = …` while citing it. Those
clears were answering a hole rather than making a second home: the reset above reaches only
`!menu`, `replacesTarget` and `formTakesOver`, and a non-link target opening with no prior
bubble and no live form is none of them — so a text or table bubble could carry the previous
link's URL into its Open/Copy gate. **The clear therefore lives in the funnel too, for any
target that is not a link** (`setMirrorHref('')`), and no opener writes it. What is left in
the field's own file are WRITERS, not clears: the mirror verb (`writeMirror`, reached by
`adoptLinkMirror` and `setMirrorHref`), the anchor read (`syncHrefFromAnchor`), the form seed
(`openLinkForm`) and the `editLink` mark re-seed.

The distinction worth keeping straight is still _last-writer-wins_ (`linkHref`, re-seeded
per open) versus _funnel-reset_ (`contextLinkHasLink`, cleared on the way out) — but only
as an explanation for why `linkHref` is a `$state` field and not a `$derived`, which is
the field's own docstring's point. A false claim in a comment is not a small thing here
even when the code is right: this module's rule is that a docstring is a claim, and a
reader who trusts a false one stops auditing the thing it describes.

## The one logging policy

`state/defer.ts#reportDegradation` is the module's ONE logging seam, and it is the rule in
[editor.md](../editor.md#repairs-and-degradation) as code: **every swallowed `catch` needs a
named benign cause, and "it threw" is not one.** The judgement each time is whether the failure
is RECOVERABLE-BY-DESIGN (the module's default) or DEGRADES-SILENTLY-AND-FOREVER (a panel that
never focuses, a node stranded in the DOM, a listener never released). **Only the second earns a
log, and a log in DEV only.**

**Only the SECOND kind earns a log, because the first is already reported where the user can
see it.** A failed mount renders the `role="alert"` Retry row, a failed upload writes the status
row, and a rejected document goes out through `onContentError`. Logging those again here would
be a SECOND report of a thing that was reported — and a second report of the same fault is
exactly the noise that buries the first occurrence.

**DEV only, because a failure on a hot path is a failure per keystroke.** `callHostCallback`
wraps `onUpdate`, which runs at most once per frame while the user types, so a host handler that
throws emits one unguarded `console.error` per keystroke in production. That is not diagnostics; it is console
spam that trains every reader to ignore the console, and it buries the first occurrence of the
config mistake that caused it.

**Every host callback is CONTAINED, and the containment is what decides what a failure MEANS.**
`onUpdate`, `onImageFiles`, `onContentError`, both upload error handlers and the panel hooks all
route through `callHostCallback`. `onReady` is the member where the distinction is sharpest: the
handoff runs at the end of `wireEditorInstance`, so a throw there is indistinguishable from a
failed mount unless it is contained — and it used to be rethrown after a teardown, which made
`Editor.svelte` report "the editor failed to load" and render the Retry row over an editor that
had mounted fine. A host callback that throws is the host's coding error, not the module's, so it
is reported through this policy and the mount stands.

**That is the rule for DIAGNOSTICS, and the module has a second tier the rule does not cover:**
a fault whose CAUSE no surface can carry logs in **production**, once per occurrence. The
criterion is the surface, not the severity — if the user-facing message already says everything
there is to say ("Upload failed."), the console is the only place the cause can exist, and
suppressing it leaves a report with no diagnosis:

- the dynamic tiptap chunk failing to load (`Editor.svelte`) — the Retry row cannot say
  _offline / stale deploy / CDN_;
- a failed transfer or a host `uploadImage` that threw (`upload.ts`) — the status row carries
  one sentence for every cause, and `uploadFailedMessage(source)` names which half faulted;
- a stored document that fails schema validation (`mount-editor.ts`) — the user is told the
  document could not be read, and the validation error is the only explanation of WHY;
- the Word exporter answering 200 with an empty document (`server/word/export.ts`) — a server
  has no status row at all;
- a slash-command upload failure with no host `onError` wired (`slash-command.svelte.ts`) —
  `if (onError) onError(message); else console.error(message)` is that tier as one line.

Two consequences worth stating, because both are load-bearing rather than incidental. A site in
this tier must log **once per occurrence**, never per frame or per keystroke — which is why the
`onUpdate` path above cannot use it. And it may not invent a second sentence: it logs the
`Error` or the shared message helper, so the console and the surface say the same thing about
the same event.

**`warnOnce` (`editor-menus.ts`) is the third answer to "how should this module log", and it is
DEV-gated too** — hence this seam rather than a fourth spelling. The two differ in WHAT they
report: `warnOnce` is a CONFIG fault (an unknown action id, a missing `ctx.type`), repeated
once per fault; `reportDegradation` is a RUNTIME fault (an action threw, an upload failed).

**A host can take the same events in PRODUCTION through `HostProps.onError`.**
`installDegradationSink` (`state/defer.ts`) installs the host's channel, and `reportDegradation`
calls it **before** the `DEV` (from `esm-env`) gate — the ordering is the property, because a call
below the gate would only ever fire under Vitest. Without it the DEV-only console meant exactly
what it was trying to avoid for the silent class: a shipped build threw the failure away and the
user got only the live region's `ACTION_FAILED_MESSAGE`.

Three constraints on that channel, all stated where it is installed:

- **the sinks are a MODULE-scoped REGISTRY, and a report broadcasts to every live entry** — one
  entry per mounted editor. The failures are raised from modules with no host reference
  (`menu-dom.ts`, `bubble-actions.ts`, `table-handles.ts`), and threading a host parameter through
  every one of them would put an argument on functions whose design is that they take none. A
  single "the newest mount owns the channel" pointer was the first model and it lied about two
  editors: editor A's failure reached B's `onError`, and B's unmount emptied the slot so A had no
  channel afterwards. Broadcasting cannot misroute or silence, at the cost of a duplicate delivery
  when two editors are given the SAME handler — a host that wants one report per fault shares one
  handler.
- **each release is ownership-checked**, like `setAriaControls`: an editor unmounting after its
  replacement installed a sink must remove only its own entry — clearing the newer one leaves the
  older one live rather than muting the module.
- **the sink is called inside a `try`**, and the host hook's own throw is dropped — reporting a
  broken error channel through the error channel is a loop.

The console half is unchanged and is what a host with no `onError` still gets in DEV.

**A bare `if (DEV) console.warn(…)` is NOT one of the three, and the sites
that still spell it are the STARTUP FENCES rather than reports.** `constants.ts` (the two
swatch ramps drifting) and `code-languages.ts` (a labelled id with no group, a grouped id with
no label) run once at module evaluation, have no runtime event, and take no error — they are
"fail fast in DEV" checks, and routing them through a seam that exists to carry an `Error`
would lose what they say without gaining consistency. Everything that reports a fault AT
RUNTIME uses a seam: `menu-dom.ts`, `panel-focus.ts` and `link-url.ts` were the last three
files spelling the DEV walk by hand, and their `console.warn`s are `reportDegradation` calls
now. The production tier above is the only unguarded `console.*` left outside those fences,
and the list of its members is the paragraph that closes the previous section.

## Teardown

**Every store the shell owns has a `destroy()`, and the shell calls all of them.** The
fan-out is the list — `tableGrid`, `toolbar`, `bubble`, `caretTick`, `tooltip`, `find`,
`panel` — so a store added to `createEditorShellState` without its `destroy()` shows up in
one place. Upload state is the exception: the component owns it and destroys it there. A
store whose reset is hand-written in the fan-out rather than through its own `destroy()` —
as `tableGrid.tableHover = null` was — has no disposer and no compile-time signal the
moment it grows a timer.

**A store's `destroy()` also releases the DOM nodes its `bind:this` fields hold, and
that is a per-field list, so it has to be read off the `bind:` sites.** Svelte's
unmount nulls a `bind:this` on the way out, so the shipped path retains nothing
either way and this is pure insurance — but `createContextMenuState` and
`createFindState` are `internals` seams, so a rewiring host that drives a store with
no component never runs that teardown and every handler on the store stays reachable.
The fields are `contextMenuEl`, `contextLinkInput`, `contextLinkTextInput`,
`contextImageAltInput`, `tableGridEl`, `findInput`. The list must be written from the
`bind:` sites rather than from the components: `contextLinkTextInput` is bound in two
places (`ContextBubble.svelte` and `Editor.svelte`) and a component-derived list
missed it. The teardown test binds each field before asserting it is null, because an
assertion against a field nothing ever set is trivially true — that is how the
original `contextMenuEl` claim ("`setMenu(null)` clears it", which it does not)
survived uncontested.

**A `destroy()` that releases FIELDS is not the same as one that retires SIDE EFFECTS,
and the second is the one that was missing.** `find.destroy()` hand-wrote nine fields and
claimed the set was "a strict superset" of what `afterClosed` touches — but `afterClosed`
ends with `clearSearch()`, which is not a field, and `clearSearch` is LATCH-GUARDED, so
it cannot be reached from inside `destroy()` after the latch closes. `shell.destroy()`
runs `find.destroy()` BEFORE `panel.destroy()`, whose `closeMenu()` dispatches
`afterClosed()`, which also refuses. On the `internals` seam — where a host owns the
tiptap instance and calls `shell.destroy()` against a LIVE editor — the bar's mirrors
read zeroed while the extension still held its results, its decorations and four flags.
The store now has a `retireSearch()` verb: unguarded, called only from `destroy()`, so
the close path and the teardown path are two named spellings of one line rather than one
function trying to be both.

**A store that REPORTS state has to stop reporting it.** `toolbar.destroy()` closed its
latch and its coalescer and left `tb` and `platformReady` exactly as they were, and every
sibling store releases its reported state on the way out. Because the latch closes first,
nothing can ever republish them, so they freeze at the last live read — and
`shell.palettes.color.current` IS `() => toolbar.tb.color`, meaning a destroyed shell
still reports a swatch as current. It resets both now, and `markPlatformReady` grew a
latch guard for the one reported field a caller could still write; the browser-wide
`markPlatformKnown` deliberately stays unguarded, because one destroyed toolbar must not
veto what other editors on the page need.

**The same asymmetry is why `contextLinkUrl`, `contextLinkText` and `contextImageAlt`
are in `createContextMenuState`'s teardown.** Those are user-typed DRAFTS, and a close
must not clear them — the palette's accumulate mode depends on a draft surviving a
re-open. A teardown ends the component that owns them, so there is nothing left to
accumulate into. The distinction is worth stating because it is not visible in either
list: `closeSubordinateForms` clears the two OPEN FLAGS and the mirror, and every one of
those is a flag.

**`createContextMenuState`'s teardown carries the latch too, and the latch is set
AFTER teardown's own final `setMenu(null)`** — setting it first is the one ordering
that strands `contextMenu` and the anchor the call exists to release. Before the
latch, `destroy(); openContextMenu('link', el)` resurrected the store, because the
openers reached a funnel that had no `destroyed` check and only no-op'd by accident of
the state already being empty. `openContextMenu`, `openTableMenu` and `openLinkForm`
each need their own check too, since they write `activeContextEl` and the form flags
BEFORE reaching the funnel.

`triggerAction` / `panelAction` return Svelte-action destroy handlers so unmount
releases trigger and panel nodes instead of leaving them dangling on detached
zero-rects.

**A Svelte action's `destroy` runs when the ELEMENT unmounts, not when the STORE is
destroyed — and on the `internals` seam those are different events.** `panelAction`
installed a `ResizeObserver` and captured its release in the action's own `destroy`, so a
host that owns the panel state directly and destroys the STORE while the element is
still mounted left a live observer — and the closure it holds — watching for the rest of
the element's life. The store now holds every live release too — a `Set`, because a slot
swap leaves the displaced panel mounted while its replacement's action runs, so a single
slot only ever held the LAST one — and drains it in its own `destroy()`. `observeSize`'s
release is idempotent, so the two owners can both call it.

**A slot change can KEEP the element, so adoption is not only `panelAction`'s.** `setSlot`
drops `openPanelEl` on every id change, because the replacement is usually a different
component whose action re-binds. Two pairs are backed by the SAME component — `blockType` ↔
`align` (`MenuPanel`) and `ctxColor` ↔ `ctxHighlight` (`PalettePanel`) — and there Svelte
re-renders props in place: the node survives, `panelAction` does not re-run, and the store
would be left with no element for a panel that is on screen. `PanelShell` re-adopts it on
every slot change (`adoptPanelEl`; position only, the size observer is still the action's).
Without that the panel keeps the previous trigger's coordinates, `repositionPanels` skips it,
and `panelKeys` roves against a null container — arrows, Home and End were dead keys.

**The same rule applies to a DOM node a tracker holds outside a `bind:this`.** The hover
tracker kept its anchor element after `destroy()` — the anchor OUTLIVES the timer on
purpose, but it must not outlive the TRACKER: the context-menu store owns that tracker,
so the retained anchor kept that node, and its subtree, alive for the host's lifetime.
The sibling stores release their `bind:this` nodes on teardown for exactly this reason,
and this one is the same shape without the `bind:`.

**And an EXPORTED WRITER carries the latch, like every other one.** `bumpCaretTick()`
was the exception in the context-menu store: a bump after teardown re-armed the counter,
because `caretTick.destroy()` only reset it. The store's writer is latched, and so is the
counter itself: `createCaretTick()` now closes its own `createLatch()`, so `bump()` refuses
after teardown and `destroy()` writes nothing at all (a `tick = 0` reset was a reactive
write during teardown — see [editor-bubbles.md](editor-bubbles.md) §The caret tick).
`surface.dom.test.ts` fences the ACCESSORS — it derives the class from them — so a METHOD
with the same shape is invisible to it.

**The counter itself is the shell's, not the bubble's.** It is an editor-wide "the document
or caret moved" signal — the bubble's editor-reading deriveds and `state/more-below.svelte.ts`'s
content-edge effect are two independent consumers — so `createEditorShellState` creates it
beside `panel`/`toolbar`, passes it into the context-menu store (which forwards it for
`mount-editor.ts` and `ContextBubble`) and destroys it after `bubble.destroy()`. Owned by the
bubble it used to die with a surface it is not about, and the layout hint had to read
`bubble.caretTick` to reach an editor-wide fact. The opt stays optional because the store is on
the `internals` seam, where a host can drive it with no shell.

`state/hover.ts` and the other stores use `createLatch()` (`state/defer.ts`) rather
than a hand-written `let destroyed`. Nine stores had that field with three different
disciplines: `copy-flash` alone made `destroy()` idempotent, `hover` called
`clearTimers()` and then `destroy()`ed the two timers `clearTimers` had already
cleared, `find` had **no boolean** (it used its epoch instead, so the rule was
invisible at the declaration), and `table-grid` had a `destroy()` and **no latch at
all** — so `insertTableFromGrid` still reached
`focusedChain(editor).insertTable(...)` after teardown, the only editor-MUTATING call
in the state layer (it now dispatches through `withEditor(…, { mutating: true })`, so a
readonly document is refused too — see editor-tables.md). The latch is deliberately NOT reactive: `closed` is read inside
imperative entry points and callbacks, never rendered. `shell.svelte.ts` is the one
exemption, because it fans out over the children that each latch themselves and holds
nothing of its own — apart from the caret tick, whose latch travels with the counter it
owns (see the paragraph above).

**Every public accessor latches, including the bindable ones — and the one that
did not was the one the ORDER made matter.** `set tableGridEl` wrote straight through while
`set tableHover`, `setHover` and `clearHover` all carried `if (!latch.guard()) return`. It is
the only setter a `bind:this` drives, and `destroy()` nulls the field BEFORE closing the latch
(release first, because `clearHover` is the mechanism doing the releasing), so Svelte's unmount
write lands in exactly that window and hands the store a DETACHED node it still believes it
owns — which `tableGridKeys` and `focusCell` then operate on. A sibling accessor that refuses
teardown writes makes the omission visible without reading the destroy order.

**And the second instance was HALF a class, in the largest store.** `context-menu.svelte.ts`
had exactly that shape: the four `bind:this` setters carried `if (!latch.guard()) return`,
and `contextLinkOpen`, `contextLinkUrl`, `contextLinkText`, `contextImageAltOpen`,
`contextImageAlt`, `bubbleFocused`, `blockSelectionMenu`, `clearSelectionBlock` and
`adoptLinkMirror` did not. The omission was invisible _precisely because_ its siblings
refused — which is the whole argument, and it cuts both ways: a uniform invariant is what
makes the odd one out readable.

`surface.dom.test.ts` now derives the class from the accessors themselves rather than listing
it, because a hand-written list is satisfied by the members that happen to be on it today —
which is how this survived next to four correct neighbours. The set is read per accessor
body, so one guarded member cannot cover an unguarded one.

Two boundaries are worth stating, because both look like gaps:

- `find.svelte.ts`'s close HOOK (`afterClosed`) now latches too. It did not, and the
  docstring claimed it was correct because "`destroy()` calls into the same cleanup from
  inside the latch's own `close()`" — which it does not: `destroy()` hand-writes a _larger_
  reset and never calls `refocusIfSlotFree`. The claim was false and the two paths had
  drifted. It is a latch rather than an epoch because it is an entry point (§27), and
  `destroy()` therefore cannot delegate to it — the guard would refuse.
- `caret-tick.svelte.ts#destroy` _writes_ `tick = 0` rather than releasing anything. It is
  the opposite shape from every other `destroy()` in the family and is called mid-teardown
  from `context-menu.svelte.ts`. Harmless, but a teardown verb that mutates is worth
  knowing about when reading the epoch-tick chain.

**Four entry points in `context-menu.svelte.ts` reached state with no guard, and eleven siblings
had one.** `refreshContextMenu`, `repositionContextMenu`, `onDocPointerDown` and `onDocPointerUp`
were not neutralised by reaching an empty `$state` the way `runMenuAction` is: the first two write
`activeContextEl` — and the reposition path also the link mirror — BEFORE the funnel refuses,
`onDocPointerDown` writes
`selectionBlock` on two arms (the very latch `blockSelectionMenu`'s docstring names), and the two
reposition paths each pay two `coordsAtPos` layout reads per keystroke against a destroyed store.
All four guard now, with the one-line shape the other eleven use.

What they were actually fenced by is worth recording, because it is the §27 failure one store over:
`Editor.svelte`'s teardown ORDER — `detachListeners()`, then `instance.teardown()`, then
`shell.destroy()` — means the listeners are already gone and the editor already dead by the time the
latch closes. That is an accident of order, not a guard, and a host on the `internals` seam — which
owns the tiptap instance and can call `shell.destroy()` against a live editor — does not get it.
`surface.dom.test.ts` fences ACCESSORS, not methods, so nothing caught it either.

**A `destroy()` that ignores its latch's answer is not idempotent, and only one store's was.**
`upload.svelte.ts` called `latch.close()` for its side effect; a second call re-ran the whole body
(the abort loop, `clearImageStatus()`, `progress = null`). Every resource released happens to be
idempotent, which is exactly why nothing noticed. `find.destroy()` already used the conditional
form (`if (!latch.close()) return;`) so a caller can release conditionally on being first; upload
matches it now, and `upload.dom.test.ts` asserts the property rather than the absence of a throw.

## The global listener bundles

Two bundles of window/document listeners exist, and they are deliberately
separate. `doc-listeners.ts` owns the editor-WIDE bundle — pointer, scroll,
resize and focus handlers, all of them delegating to the state stores — and
`mount-editor.ts` owns the four listeners that belong to the tiptap INSTANCE:
the keydown pair, the two readonly owner-rememberers, and the portal keydown.

**Each bundle has ONE `AbortController`, so the add and the remove are the same
statement.** The hazard a hand-written pair has is not brevity, it is that
nothing stops the two halves from disagreeing, and the concrete place they
disagree is the OPTIONS: removal matches on `capture` only, so a listener added
with `{ passive: true }` has to be removed with no options at all, while the
capture-phase ones have to repeat `{ capture: true }` in both halves. With a
signal the options are written once.

**The `capture` flag is orthogonal to the abort wiring.** It is still passed
where the listener needs the capture PHASE, and it does not merge with the
signal.

**The visual-viewport half is captured once and released through the helper
that owns the capture.** `listenOnVisualViewport` closes over the object it
registered on, so re-reading `window.visualViewport` at teardown cannot target
a different object and silently miss the removals.

**The teardown order matters in one place only:** the coalescer's latch has to
be set before anything can schedule a frame, and `abort()` is synchronous.

The keydown bindings themselves — the ContextMenu key, Ctrl+K, Alt+Shift+T,
Escape and Ctrl+F, and the modifier policy they share — are described in
[editor-keyboard.md](editor-keyboard.md).

## The form boundary

**The module's own `<form>`s are NESTED inside the host's form, so a submit must not leave them.**

`FormShell` (the link and image forms) and `TableGrid`'s size picker are real forms, and they have
to be: `Enter` in a field is the submit affordance, and a synthetic keydown handler would have to
re-derive implicit submission and the submit button's own activation. The consequence is that a
drop-in host which wraps the editor in a form — WebLARS does, `KbPageForm` renders `<Editor>`
inside `<form method="POST" use:enhance>` — gets a nested form, and `submit` bubbles. Three
consequences, all reachable from one `Apply` press:

- **Invalid HTML.** Svelte builds elements with `createElement`, so the DOM keeps the nesting a
  parser would have dropped; a host that server-rendered a panel would get the parser's answer
  (the inner form silently discarded, and its `onsubmit` with it).
- **`use:enhance` throws.** Its handler is attached to the HOST form and reads `event.submitter`;
  on a submit that originated in the inner form the submitter is not a member of that form, so
  `new FormData(hostForm, submitter)` throws a `DOMException` — an unhandled rejection on every
  dialog press, and the host's own `loading` state never engages.
- **A hand-written host `onsubmit` simply runs**, saving the page on a press that belonged to a
  dialog.

The fix is one statement at each site — `e.stopPropagation()` beside `e.preventDefault()` — and it
lives in the two components rather than in the host, because the rule is about what this module
renders inside somebody else's page. `components/form-boundary.dom.test.ts` fences it behaviourally
and mounts the components: the rule is an event-propagation statement, so a reader of the markup
cannot see it, and the file carries a CONTROL case that runs the same experiment on a plain nested
form — the instrument is seen to report the defect it forbids.

The other half of the same rule already lived in the find bar: its replace inputs stay UNMOUNTED
while the fold is closed, because a mounted input inside the host form is a SUBMITTED input — the
user's replace term would arrive in the host's POST body. Same boundary, the input side.

## The code-block language menu is not a panel-slot surface

The code block's language picker is a floating surface the panel slot does not
own. It is built and mounted by the node view in `code-block-highlight.ts`,
portalled to the editor's `.tiptap-wrap` (or the shadow root, or
`document.body`), and it carries its own keyboard contract rather than the
panel's: Escape refocuses its trigger and Tab dismisses WITHOUT refocusing,
because the trigger is a button inside the ProseMirror document.

It therefore registers no panel hooks, never appears in `panel.openMenu`, and is
never closed by the panel's close path. The rest of the code-block subsystem —
the shared `language` render-gate, the node view, the grammar load and the
language catalog — has its own home:
[editor-code-blocks.md](editor-code-blocks.md).

## Two stores read an OPTIONAL dependency as though it were required

`getPanel` is optional on `createFindState` — "a host that drives the bar itself (tests, a custom
shell)" — and defaults to `() => null`. The focus gate after open read
`getPanel()?.openMenu !== 'find'`, so in exactly that configuration `null?.openMenu` is
`undefined`, `undefined !== 'find'`, and the input could never be focused. The gate exists to
suppress focus after a DISPLACEMENT, so it asks "did anything take the slot?", not "does something
own it?"; the two-fact form (`panel && panel.openMenu !== 'find'`) is what makes both correct.
The same shape in `resolveBubbleButtons` was worse — see
[editor-context-menus.md](editor-context-menus.md), where a partial `menus.table` threw a
`TypeError` from inside a `$derived`.

**The general form: a dependency declared optional is a question you may not be able to ask, and
the code that treats "absent" as "answers no" has silently inverted an answer.** Read the
dependency, then branch on its presence, before asking it anything.

## `$state` vs `$state.raw`

Reach for `raw` when a value is only ever REPLACED wholesale and never mutated
field-wise. The complete list, because the rule is only useful if it is exhaustive:

- `contextMenu` (`state/context-menu.svelte.ts` — a fresh proxy per replacement, and
  `repositionContextMenu` rewrites it on every capture-phase window scroll)
- `tip` (`state/tooltip.svelte.ts`), `failedFiles` and `progress`
  (`state/upload.svelte.ts`), `live` (`state/copy-flash.svelte.ts`)
- `tableHover` (`state/table-grid.svelte.ts`)
- in `TableHandles.svelte`: `handles`, `openHandle`, `openRect`, `preview`,
  `handlesTableEl`, `openTableEl`
- in `TableGrid.svelte`: `roving` (the live-region message beside it is a plain
  `$state` string — it is a primitive, so `raw` has nothing to gain)
- the `instance` / `editorFns` handoffs in `Editor.svelte`

**The reason is invalidation granularity, not proxy `get` traps.** `raw` writes one
signal for the whole value, where `$state` builds a per-field source map and
deep-compares on write — and for a plain object literal (which Svelte _does_
deep-proxy) every field read also costs a trap on whatever path touches it. It is
NOT because the value has prototype accessors: Svelte 5 does not proxy class
instances at all, so a `DOMRect` or a DOM node was never wrapped in the first place.
Reach for `raw` on DOM nodes and class instances for reason 1 even though they would
not have been proxied, and on plain literals for both reasons.

**In practice the DOM-node fields are `$state`, not `raw`** — `openTriggerEl` /
`openPanelEl` (`panel.svelte.ts`), `contextMenuEl` (`context-menu.svelte.ts`),
`tableGridEl`, `findInput`, and the `bind:this` nodes in `TooltipOverlay` /
`TableHandles`' `bubbleEl`. Svelte never proxied them, so there is no behaviour
difference and no cost either way; the list above is the list of fields where the
choice DOES matter, which is the sense in which it is complete.

`toolbar.tb` is `$state.raw` too — it was the record the rule was originally written
about, and it is replaced by one object literal per frame rather than written field by
field. Likewise the panel's two-way bindable flags keep `$state`: Svelte `bind:` needs
the reactivity, and the one case where an invariant DOES sit behind a settable flag is
called out in [Write protection](#write-protection).

### Module scope is a scope, and this library hosts N editors

`state/toolbar.svelte.ts` keeps TWO halves of the platform-readiness flag, and the
split is the whole rule:

- the **browser-wide** half is at module scope and is a PLAIN boolean
  (`platformKnown`), deliberately not `$state` — whether `navigator` is readable is a
  fact about the BROWSER, not about an editor;
- the **per-instance** half lives inside `createToolbarState` and is a `$state`
  (`platformReady`) — "has THIS store's toolbar mounted" is a fact about an EDITOR.

**A module-scope `$state` in a library that hosts N editors is ONE instance shared by
every host.** Mounting editor B would invalidate editor A's toolbar, so "ready" would
be a property of the PAGE rather than of an instance; and `markPlatformKnown` is on the
`internals` rewire seam, so a host calling it flips the labels of every editor on the
page mid-hydration — the exact mismatch the flag exists to prevent.

The two views are written from ONE function: `markPlatformKnown()` resets the memoized
platform sniff and sets the module flag, and the store's own `markPlatformReady()`
calls it and then sets the instance's reactive edge. The two used to share the name
`markPlatformReady` while marking different things, so a host importing "the" one had no way to
tell which half it got; the module-level export is now named after what it sets. — behind the store's latch, because
one destroyed toolbar must not veto what the other editors on the page still need.
`destroy()` releases the instance half (`platformReady = false`) and leaves the
browser-wide one alone, which is the same asymmetry every other released field has.

`state/toolbar.test.ts`'s "platform readiness is per-instance" fence is the shape: two
stores, each neutral, each flipping only when IT is marked; and the module flag is a
plain read, so marking it cannot invalidate a render.

**Generalisation:** a module-scope `$state` is not a shared constant — it is a shared
INSTANCE, and the scope decides how many objects own it. In a library that hosts N of
anything, that number is not one. Keep the fact where the fact is true and keep the
reactive edge where the instance is: `platformKnown` keeps its module scope and loses
only its reactivity, and `platformReady` moves into the store.

## The palette vocabulary

`PALETTE_IDS` lives in `constants.ts`; `panel.svelte.ts` re-exports it, because
`editor-menus.ts` types and validates a `ContextMenuAction.palette` against the same
four names and importing a `.svelte.ts` from there would have put runes into a module
that has none. `PaletteId` and `MenuId` are both derived from it, so
`isPaletteMenu` cannot silently return `false` for a new palette, and
`Record<MenuId, …>` / `Record<PaletteId, …>` all fail to compile until the new id is
handled. An `Extract<MenuId, …>` plus a hand-written predicate body cannot do it:
`Extract` excludes a new id without erroring and the body still type-checks, so a
fifth palette compiles and then never renders, with no test failure.
`isCtxPaletteMenu` is the other half of the idea, and it reads `CTX_PALETTE_IDS` — a
literal tuple in `constants.ts`, `satisfies readonly PaletteId[]`. It is deliberately NOT
a `startsWith('ctx')` filter over `PALETTE_IDS`: a spelling is not a declaration that an
id belongs to the bubble, and the filter made any future `ctx*` id bubble-owned by
accident (an action registered against it, with no `PaletteConfig` behind the id).

**A context action's `palette` is all FOUR ids, which is what the `ctx*` half of the
tuple was FOR.** It was typed `'color' | 'highlight'` and guarded against the same
two by name, while the bubble's render ladder matched those two toolbar names and
opened the `ctx*` panels — so the case a context action most obviously is, a host
registering a _bubble_ palette action, was refused by the type, refused by the guard,
and unreachable at render. The reason the ids are not derivable is worth keeping: a
bubble must not displace the panel-slot toolbar form, so an action rendered inside a
bubble has to name a different panel than the same action would from the toolbar, and
that is a decision the host makes rather than one this module can infer. The bubble's
mapping is a `Partial<Record<PaletteId, …>>`, so a `PaletteId` with no entry falls
through to a plain button instead of rendering no trigger at all.

## Panel dispatch and shared chrome

`components/PanelSwitch.svelte` is the single-slot `MenuId` → panel map, replacing six
`{#if panel.openMenu === '…'}` arms in `Editor.svelte`. The map is `satisfies`-checked over
`Exclude<MenuId, PaletteId | 'link'>`, so a missing entry is a COMPILE error rather than
a panel that never opens. The `link` panel stays an explicit branch because it wraps its
content in `PanelShell` itself — it renders the shared form the bubble also renders.

`components/BubbleShell.svelte` is the floating-bubble ELEMENT shared by
`ContextBubble` and `TableHandles`: the `ed-bubble` class and its `is-below` flip,
the role/label/orientation trio, the `handleBubbleKeys` bridge, the focus-latch pair
and the pointer policy. Both surfaces had written it out themselves, and they had
ALREADY diverged on the first frame (the table bubble hides until measured, the
selection bubble paints unclamped). The position maths and the body stay with the
caller — a shared component with eleven boolean props is how a shared component stops
being one. `pointer: 'stop'` is documented against what it actually stops: Svelte 5
DELEGATES `pointerdown`, so the handler cannot retract native propagation that already
reached the root, which is still the right level since both of the module's
window-level pointer gates live on `window`.

`components/PanelTrigger.svelte` implements the FOUR-part trigger contract once:
`use:panel.triggerAction` + `aria-expanded` + `panel.toggleMenu` + the `aria-haspopup`
PROMISE. `class` is a parameter, because `roving.ts`'s `BUBBLE_ROVE_SELECTOR` keys
arrow navigation on `.ed-cmb` / `.ed-linkcard-act` / `.ed-tbc` — a trigger that steals
one of those classes is styled as an action button as a side effect of being
keyboard-reachable.

`components/PanelShell.svelte` owns focus-on-open behind `focusSelector` +
`focusKey`. Hand-writing the effect in each panel means each declaring its own
`rootEl` binding purely to hand the node to `focusPanelOnOpen` — a node the shell
already exposes as `$bindable` — and the two `$effect` copies had already disagreed
about how "the current row" is found (`PalettePanel` by ATTRIBUTE, `MenuPanel` by
CLASS) in a pair whose comments both call it the same contract. `focusKey` exists
because `ctxColor` ↔ `ctxHighlight` swap in place; omitting `focusSelector` is how a
panel declares it is not keyboard-reachable, since `focusPanelOnOpen` is what tells a
mouse open from a keyboard one. The key is `panel.openMenu` JOINED with the label rather
than the label alone: the slot id is what changes on a swap, and the label half keeps a
host relabelling one slot from needing a remount to regain focus.

`components/LiveRegion.svelte` is the always-mounted polite live region. It is a
component rather than a fence because the rule is STRUCTURAL and already correct
everywhere it is written: given the region exists, a conditional BODY is right by
construction. `srOnly={false}` covers a VISIBLE region too, because `ed-sr-only` is
the clip-rect VISUAL contract and a caller must not be able to drop it by editing a
string.

`components/IconToggle.svelte` is a `TipWrap`-wrapped button whose `pressed` prop
emits the `class:is-on` ↔ `aria-pressed` MIRROR once. It is deliberately NOT widened
to every `TipWrap`-wrapped button: the sites carrying a TEXT CHILD and no pressed
state are a different contract, not a variant, and `pressed = undefined` is exactly
how a button with no pressed state says so. **`busy` defaults to `undefined`, not
`false`,** because `TipWrap` renders `aria-busy` verbatim and a `false` default put
`aria-busy="false"` on every proxy in the module.

`components/TextField.svelte` is one labelled text field: the sr-only `<label for>`,
the PRE-MOUNT `aria-label` fallback (`createFormIds` allocates in `onMount`, so the
attribute is omitted during SSR and the field would otherwise ship with no accessible
name), and the `PLAIN_TEXT_INPUT_ATTRS` / `PROSE_INPUT_ATTRS` spread beside
`class="ed-in"`. `FormShell` deliberately does NOT own this: it covers the error row
and the action row, and its docstring's claim that "the labels and the field ids
belong to the form that knows what its fields are MEANT to be" is right about the
strings and wrong about the shape. The strings stay as a `label` prop; the shape is
shared.

Its `value` is deliberately ONE-WAY: the caller owns the text and `oninput` is the only
channel that reports an edit. It was `$bindable` once, which meant `bind:value` and
`oninput` both wrote the same state — harmless while every handler merely assigned, and
wrong in the find bar, whose replace handler goes through `setReplaceTerm` (latch-guarded,
and the write that reaches the extension) so the bound write bypassed both.

`components/ImageStatusRow.svelte` is the image-upload status row, extracted because
it was 80 lines of markup with three one-line handlers as its entire behaviour and
therefore no unit anything could mount. Every decision is already answered by the
store; the three callbacks stay with the shell because each ends in its focus reclaim.
The `{#key}` on the success flag is load-bearing: `role` is a live-region SELECTOR, so
mutating it in place from `alert` to `status` would detach and re-attach the
live-region identity mid-announcement.

`components/LinkPreviewCard.svelte` is the link card: the URL first, then the labeled
actions. It carries two policies that must not be re-derived — the WCAG 2.5.3 split
and the stable name across the copy flash. See
[editor-accessibility.md](editor-accessibility.md).

`components/BubbleButton.svelte` is the `.ed-cmb` button CHROME; the `TipWrap`
wrapper around it is NOT shared. `ContextBubble` needs the wrapper (it can disable) and
`TableHandles` deliberately does not (it never disables, and `.ed-tbc` is an
`inline-flex` box that would sit between the bubble's flex row and the button) — a
decision `editor-chrome.css` states at the `.ed-tbc` rule. `data-tip` is therefore a
`BubbleButton` prop that only `TableHandles` passes.

`components/Swatches.svelte` deliberately registers **no** keydown handler of its own
— `PanelShell`'s `panelKeys` owns arrows/Home/End for the whole panel via
`PANEL_ROVE_SELECTOR` (which includes `.ed-sw` / `.ed-clear`), and a nested handler
would double-step because the event still bubbles. Keep it that way.

## Mount-only props

`readonly`, `initialValue`, `ariaLabel` and `ariaLabelledby` are read once at mount, so a
post-mount change is a silent no-op. `state/mount-props.ts` reports it once per prop, on
the DEV console and through `reportDegradation` — a production host has no console
channel, so `onError` is the only place the mistake can be seen. One row per prop owns
its snapshot, its live getter and its message: a parallel snapshot record plus a
`warned` set would need three edits per new mount-read prop, with nothing checking that
the three agreed. The snapshot read is UNCONDITIONAL, because a read inside an
`DEV` (from `esm-env`) guard folds away in production and leaves the caller's `$effect`
with no sources — it would run once and never again.
