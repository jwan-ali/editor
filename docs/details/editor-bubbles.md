# Editor bubbles: targets, hover, selection blocking, and copy flash

The selection/link/image bubble and the table-handle bubble are two surfaces over one
dispatch surface. This file covers how a target is resolved, when one opens, when it is
suppressed, and how the copy confirmation is keyed. The config and the renderer are in
[editor-context-menus.md](editor-context-menus.md); the shared predicates live in
`bubble-actions.ts`; the keyboard contract is in
[editor-keyboard.md](editor-keyboard.md).

## Which element opens a bubble

Two questions the module answers, in six spellings across three
files. Both have one home.

**"Is this `a` or this `img`?" is `resolveBubbleTarget(target, container?)`**
(`menu-dom.ts`), and the answer is **the link wins**: `closest('a')` first, then
`closest('img')`. For a link mark spanning an image — `<a href><img></a>`, which
`extendMarkRange` can produce — the press activates the LINK, so the link bubble is the
one that belongs to it. Three sites already gave that answer and two used a combined
`closest('a, img')`, which returns the NEARER match and so the `img`. The observable
result was a touch tap on a linked image opening the **image** bubble and a mouse click
on the same pixels opening the **link** one. The combined-selector form also lost the
containment scoping on the press paths, and read raw `event.target` rather than
`composedElementFromEvent` — which is why the tiptap `handleDOMEvents` click path was
entirely inert inside a shadow root.

`mount-editor.ts`'s `pressBubbleTarget(event, deps, opts)` composes it with the config
gate, and takes `scoped` explicitly because the two tiptap `editorProps` handlers are
already scoped by tiptap (so the check is redundant there) while the ContextMenu key
binds to `document` in readonly and is not. `resolveBubbleTarget` is also the whole of
the hit-test answer for `hover.ts`'s open path, which keeps that file's containment
scope and the press paths' identical.

**"May this trigger open this section?" is three named predicates** in
`editor-menus.ts` — `sectionOpensOnPress`, `sectionOpensOnHover`,
`sectionOpensOnHandle` — beside the config they read, rather than the inline
`event !== 'hover' && event !== 'click'` at seven call sites. Three and not one because
the three questions differ: `press` is the union the pointer/click/tap paths want,
`hover` is narrower (a `click` section must NOT arm on hover), and `handle` is the
table band. A `'selection'` section opens on none of them — that is the text bubble,
caret-driven and never resolved from a target element.

**The asymmetry on a MISSING section is deliberate** and stated on
`sectionOpensOnPress`: the press path is additive, so an absent section must not turn a
working click into a dead one, while the hover path is strict because there the section
is what arms the timer.

## The hover tracker (`state/hover.ts`)

The file holds no runes; the `.svelte` extension was dropped for exactly that reason and
`hover.ts:10-16` records it.

**The tracked target outlives the open timer — and that is a rule about SUCCESSFUL
fires only, which the first version of it read far too widely.** The fire callback drops
just `hoverTimer`, never `hoverTargetEl`, so a pointer resting on a link re-fires
`openMenu` (a forced layout plus a fresh `setMenu` identity — a full bubble re-render)
on every `showDelay` if the handle is cleared there. But every ABORTED fire has to
release it: the timer is gone once it fires, so each of the abort arms left
`hoverTargetEl` naming an element nothing would ever act on again, the next
`pointermove` over the SAME link failed the `hoverTargetEl !== el` test, and hover-open
was dead until the pointer left the link entirely. The reachable arm is `isFormOpen()`:
press a link, close its form with Escape, and the link is un-hoverable from then on.
One `abort()` closure carries the release so the arms cannot disagree.

`hover.dom.test.ts` covers the form and the detached-anchor cases with the form opened
DURING the delay; arming with it already open takes the early gate at the top of
`trackHoverTarget` and never arms a timer at all, so a test written the other way passes
against the broken version.

**The grace-close's hit test is coalesced; the window pointermove is not.**
`doc-listeners.ts` deliberately leaves `pointermove` uncoalesced because "their own guards
already make them cheap" — and the grace close's `document.elementFromPoint` was the one that
was not. It ran once per `pointermove` anywhere on the page for as long as a link or image
bubble was open, which is exactly the state the pointer is in while resting on a link, and it was
the module's only per-frame layout read outside `createRafCoalescer`. The probe is now queued
through one and collapses a burst to a single hit test; the cheap gates (is a link/image bubble
open at all; is the link form open) stay synchronous above it, so the common idle path queues
nothing. A frame of latency is free because the decision exists to start a 120 ms grace timer.

**The probe asks the composed element first, and hit-tests only for the NEGATIVE answer.** The
element resolved at schedule time (while the event was in flight) already answers "on the card"
for the state the probe lives in — the pointer resting on the bubble — so the three-way
containment check runs against it with no layout read at all. The hit test still decides the
"outside" case, where z-order and shadow retargeting make it the authority and a null hit must
not stick the bubble open forever. Running it first meant a forced layout every frame to
re-derive what the event had already said; `hover.dom.test.ts` now asserts BOTH halves — zero probes
while the composed element is inside, exactly one per frame when it is not.
`clearTimers` cancels the pending frame and `destroy` drops the coalescer, because a probe queued
before a close would otherwise arm a timer for a menu that no longer exists. `hover.dom.test.ts`
needed the same deterministic rAF harness `find.dom.test.ts` uses — and `toFake` must EXCLUDE
`requestAnimationFrame`, because sinon's fake rAF never fires under `advanceTimersByTime` and so
silently measured a probe that had not run.

**The fire-time `elementFromPoint` hit-tests through `getContainerEl()`**, never the
ambient document: inside a shadow root the ambient lookup returns the shadow _host_,
which the link does not contain, so `el.contains(under)` is false and both callers invert
their decision — hover-open suppressed and a grace close armed on the bubble the pointer
is sitting on.

**The cheap container gate answers only the OPEN half.** `onWindowPointerMove` runs a
cheap reject FIRST, because this listener is on `window` and `composedPath()` + two
`closest` walks per event is real money for a pointer over the host's own chrome. The
gate returns early for a pointer outside the container — but only after `clearHover()`,
and it must still run **`graceCloseHoverMenu`**. A hover-opened bubble is open precisely
because the pointer IS on the card, so a move off the card is the clearest possible "not
on it" signal; returning first stranded the bubble until a click, Escape or scroll.

No test caught that because only four cases pass a real `getContainerEl`; every other
case uses `document.body`, which the tracker cannot reject anything against. The case
that would have caught the retargeting problem has to DISPATCH a real composed event and
handle it DURING dispatch — a hand-defined `e.target` is a value no window listener ever
receives, and `composedPath()` is empty after dispatch, so a probe that captured the event
and read it afterwards would fail a second, unrelated way and hide the first.

**That warning was written, and the code then did the thing it warns about.** The
grace-close probe captured the `PointerEvent` and called `composedElementFromEvent(e)`
one frame later, inside the coalescer's callback. `composedPath()` is only populated while
an event is IN FLIGHT, so the walk found nothing and fell through to `e.target` — which for
a `window` listener inside a shadow root is the retargeted HOST. `menuEl.contains(host)` is
false, so `inside` was false and the bubble closed 120 ms later with the pointer still
resting on it: the module's only per-frame coalesced read carrying the defect the
paragraph above it is about. The code's own comment claimed the fallback "is taken at
schedule time too, because the event object does not survive" — which is precisely what the
code violated, and the reason the claim is the load-bearing part of this entry rather
than the code.

`composedElementFromEvent(e)` is now resolved at **schedule** time and the resolved
`Element | null` is what the frame receives; only the coordinates and the layout probe
defer, which is the half that is a pure function of them. The lesson generalises past this
file: **a coalescer changes WHEN a value may be read, and the comment asserting the right
half was deferred is not evidence that the other half was.** The fence had to be written to
force `elementFromPoint` to be ABSENT so the fallback arm was the one under test — with it
stubbed, as every neighbouring case does, the defect is invisible.

## The funnel: one slot, and the predicates read before the write

`contextMenu` is ONE slot, and every write to it goes through `setMenu`. The funnel
is what keeps the bubble's subordinate surfaces subordinate: the link and
image-alt forms, the selection bubble's palettes, the retained anchor node and the
mirror fields all die with the bubble, wherever it dies — selection change, outside
press, blur, Escape, scroll-away.

**The predicates are read BEFORE the write, because after it they are
unreachable.** `setMenu` assigns `contextMenu` partway through, so a predicate that
reads `contextMenu === null` afterwards is false for every non-null menu. Statement
ORDER is the only thing enforcing the rule, and the predicates invert cleanly, so a
violation is a silently wrong boolean rather than a type error. `captureFunnelState`
makes the rule unrepresentable instead of remembered: one function returns the
values the funnel needs both before and after the write, and the name says what the
block of values IS.

**A null write on a FULLY CLOSED state is a no-op, but a null write with a live FORM
still runs.** Outside presses and Escape funnel through `setMenu` unconditionally, so
the closed case has to be harmless. The toolbar's link form is the case that makes the
rule more than a formality: it lives in the PANEL slot, so `contextMenu` is already
`null` while the form is open — and the write is what clears the stale flag that would
otherwise gate `refreshContextMenu` forever. A write skipped because the state "looked
closed" would leave the selection menu gated for good.

Three predicates, and what each one is:

- `replacesTarget` — the incoming target is a DIFFERENT target from the live one
  (`sameContextTarget`, inverted). The subordinate forms and the palettes are reset,
  the hover timers are cleared, and the focus latch is dropped.
- `formTakesOver` — there was NO prior bubble, and a subordinate form is LIVE (the
  toolbar's panel-slot link form, which renders with `contextMenu` already null).
  The bubble opening behind it resets the form.
- `noPriorBubble` — a LOCAL, not a returned field: it is the condition
  `formTakesOver` reads, and nothing outside the capture needs it.

**A GEOMETRY-IDENTICAL refresh is deliberately not one of the arms.** Keying the
reset on the incoming TARGET is what stops every scroll frame dismissing the form
being typed in: `repositionContextMenu` rewrites the same target on every
capture-phase window scroll, and a reset keyed on the type would fire on each of
those frames.

**The `replacesTarget` arm is re-asserted at the tail of the funnel**, because a
rewiring host's panel-slot close hook can call the exported `openLinkForm`
synchronously between the two blocks and set the flag back.

The reset arms and the subordination rules they exist for are in
[editor-shell.md](editor-shell.md#subordination-invariants-context-menu).

## One gate for the bubble's surface

The bubble's RENDER gate is `bubble.contextMenu` alone. `menus.enabled` is read at
EVENT time instead — the funnel's open guards, `refreshContextMenu`'s close arm and
`hover.ts` — and `Editor.svelte`'s one `$effect` is the only writer that turns a
config flip into a close. Both gates used to be in the template, and with a host that
mutates its `menus` object in place (the type is a plain object, and the module never
proxies it) they disagreed: every event-time reader saw `enabled: false` and refused,
while the frozen template kept painting an already-open bubble over its anchor. One
owner for "a bubble is open" removes the class — a surface can no longer be hidden by
a gate that the store does not know about.

## Two identities: `sameContextTarget` and `sameContextMenu`

**`sameContextTarget` is IDENTITY: same type and same element.** Four call sites
depend on it being ONE rule with opposite polarity — `setMenu`'s `replacesTarget`,
`runMenuAction`'s `finish`, the `editLink` reseed, and `ContextBubble`'s flash
guard — and they gate the two halves of a single invariant (reset the subordinate
forms / keep the bubble open). Dropping the `type` half fails nothing today,
because a DOM element is either an `<a>` or an `<img>` and never both; that is not
a safety margin, because a divergence is silent. Geometry is deliberately not part
of it: the bubble is repositioned in place, so including `x`/`y` would make "same
target" depend on scroll position.

**`sameContextMenu` is FULL OBSERVABLE IDENTITY: every field the template reads.**
It is deliberately STRICTER than `sameContextTarget`, and stricter than `movedTo`'s
epsilon (which exists to stop a bubble re-rendering on a sub-pixel scroll frame).
All three groups the bubble derives from must match — the geometry, the anchor's
`href`/`src`, and the selection's own range — because all three reach the
template: the position, the Open/Copy safety gate and the preview card, and the
copy-flash key.

**The selection range is the field that makes the skip safe at all.** The bubble's
mark toggles are re-probed on every render, and a render happens only when the
identity changes, so a changed range must always go through `setMenu`. A bubble
whose selection genuinely moved always re-renders.

**The range is checked BEFORE the placement, and the epsilon trade still does not apply.** A
`coordsAtPos` pair is the layout cost of a refresh, and a refresh whose selection range is
IDENTICAL cannot produce a different target: every other field of a text target is constant for
that branch, and `x`/`y` are derived from the range. Comparing `selFrom`/`selTo` against
`editor.state.selection` is an integer read, so it runs first and skips both layout reads for the
calls that used to pay them for nothing — the second half of one keystroke's double fire
(`transaction` and `selectionUpdate` land in one coalesced frame, so the second call sees the same
range) and every command that leaves the selection alone. This is not `movedTo`'s epsilon
suppression: the comparison is exact, on the field the position is derived from, and a selection
that genuinely moved still takes the placement below — so the bubble's mark toggles are never
stale.

**An empty selection closes the text bubble.** There is no exception any more: the
empty-merged-cell target (and its `cellAnchored` geometry flag) went with the auto-opening
merge/split pill — see [editor-tables.md](editor-tables.md#merge-and-split).

**A replacement is not free, and that is half of what the skip buys.** Deciding to make one
costs a fresh `$state.raw` identity for `contextMenu`, which invalidates the bubble's `actions` /
`tableActions` deriveds and its `contentKey` — so a target IDENTICAL in every observable field
does not go through `setMenu` at all. That skip is a pure no-op, and it also covers the
DOUBLE-FIRE of one keystroke: a `transaction` and a `selectionUpdate` both reach this path
through the shared coalescer, and the second one carries an identical target.

**The anchor is cleared AFTER the placement too.** `placeAtSelection` can return `null`, and
clearing first leaves an OPEN link/image bubble with a nulled anchor element — which inverts both
guards that key on that field: the visibility check skips its container-clipping test and the
reposition path runs neither branch, so the bubble freezes and never closes on a detached anchor.
A write that has to be paired with a fallible call belongs after it.

## "No selection menu right now" is ONE field carrying a REASON

It was two booleans in two files: `selectionPointerActive` (set by an in-container
pointerdown, released by `pointerup`/`pointercancel`) and `suppressSelectionMenu` (set
by an outside press and by blur, released by `selectionUpdate` — which lives in
`mount-editor.ts` and so could only be cleared ACROSS a module boundary, through an
exposed setter on a store that owns it).

The latch is `selectionBlock: 'pointer' | 'outside' | null`, and **each release
names the reason it clears**: `onDocPointerUp` releases `pointer`, `mount-editor`'s
`selectionUpdate` releases `outside`, and a release naming a reason that is not current is
a no-op. That is not tidiness — a `selectionUpdate` fires continuously during a drag
inside the editor, so a single boolean cleared there reopened the selection menu on every
`pointermove` of a text selection, and a boolean setter has no way to say "clear this
one".

**A blur is an outside press only when focus actually left the editable DOM.** The code
block's scroll container is `tabindex="0"`, and Chrome focuses that `<pre>` on a press
inside the block before handing focus back to the editable root. Reading that intermediate
blur as `outside` set the reason for a drag that had just started, and the next
`selectionUpdate` cleared it — so the selection bubble opened mid-drag in a code block and
on release everywhere else. `mount-editor`'s blur handler therefore ignores a
`relatedTarget` inside `editor.view.dom`; a `null` target still counts as leaving.

**The two releases are not interchangeable in either direction:** an outside press is
cleared by the caret MOVING, not by the finger lifting. `refreshContextMenu`'s guard is
therefore one branch rather than two, with `pointer` named inside it because it has a
distinct consequence — a drag in progress closes a TEXT bubble, since the caret is about
to be somewhere else and the menu is describing a position that no longer exists. Five
tests pin the four combinations plus the no-op.

## The link form is its own store

The shared link form — the state behind the bubble's Edit form and the toolbar's link
panel — is `state/link-form.svelte.ts`, and the bubble store delegates to it. It was a
half of `context-menu.svelte.ts`, and it is its own concern: the bubble owns a floating
surface and a geometry, and the form owns a form, a pair of drafts, and a MIRROR with two
sources and two named writers.

The relationship is a parent and a child, in both directions: the bubble DRIVES the form's
lifecycle — the funnel clears its flags, the image and text arms re-seed its mirror, the
panel's close hook focuses the document back — and the form reads the bubble for exactly
one thing, whether the current target is a LINK, which is what decides the draft target it
commits to. The form's OWN state — the drafts, the two bound elements, the mirror and the
epoch — is not in the bubble store, and nothing there writes it.

The public surface did not move: the components still bind `bubble.contextLinkUrl` and
the rest, so the delegation is invisible to them, and it is the reason the form's state has
one home rather than two.

### And so is the image-alt form

The image bubble's alt-text form is `state/image-alt-form.svelte.ts`, the same shape for
the same reason: the bubble owns the funnel that decides WHEN the form closes, and the
store owns the draft, the bound field and the teardown latch. It has no draft-target
question (`getContextTarget`) because its opener — `editImage` → `openForm` — parks the
selection on the image before the form opens, so there is nothing to decide at commit
time. The public surface is unchanged, exactly as for the link form:
`bubble.contextImageAlt`, `…AltOpen` and `…AltInput` delegate.

## The focus latch is a PAIR

`bubbleFocusLatchPair` returns both halves — `onfocus` sets the "focus is inside
me" latch, `onfocusout` clears it from `relatedTarget` — because composed per
bubble the setting half gets written by hand, and the copy is always the half that
cannot fail on its own, so a rule change reaches one surface and not the other. It
takes a `getContainer` GETTER rather than an element: the two callers hold
something different (a store field, a component-local `$state`), and an element
would freeze whichever was read first. The table surfaces do not compose it themselves:
`createTableBubble` (`state/table-bubble.svelte.ts`) composes it once and both hand its
two halves to `BubbleShell`.

**The teardown is a VERB, because the ORDER is a contract.** The epoch must be bumped
before anything observable, so an open still awaiting its `tick()` resolves `false`
instead of focusing a form that is going away. So `beginTeardown()` is one call — epoch,
draft target, the two bound elements and the two drafts — and the bubble's own teardown
calls it FIRST, then runs its funnel (which clears the form's flags through the same verb
the live path uses), and closes the link store's latch LAST.

## The link form has one action-error channel

`linkError` is the URL's, and only the URL's: it drives the field's `aria-invalid`,
its `aria-describedby` and the focus move to the input. A refused `withEditor` — a
readonly editor, a torn-down chain, a thrown command — is a different fact, so the
form reports it on `FormShell`'s ACTION channel (`actionError`),
where no field is marked invalid and focus stays on the button the user pressed.
One channel for both outcomes announced the removal failure as an invalid URL: it
marked the field `aria-invalid`, described it as "The link could not be removed."
and moved focus there, telling the user the URL needed fixing when nothing about
it did.

A channel holds one message, and the form reports one outcome at a time: the next
thing the user does supersedes the last. A keystroke in EITHER field retires the
action errors — clicking Apply is not a keystroke, which is why `apply` clears them
itself — while only the URL field's keystroke retires `linkError`, since editing
the display text cannot make a blocked or missing URL valid.

## `linkHref` has TWO SOURCES

The anchor ELEMENT (`el.getAttribute('href')`) answers it on the open, the
scroll-driven reposition and the action dispatch; the DOCUMENT's link mark
(`editor.getAttributes('link').href`) answers it on the form seeds and the form close.
Those are not two spellings of one question — an anchor can carry an href the mark does
not have yet, and the mark can carry one the anchor's attribute has already lost — so the
field is last-writer-wins _within_ a source and free to disagree _across_ them. "Not
merely unlikely" is a consequence of there being a named writer per source and every
opener going through one.

`syncHrefFromAnchor(el, menuHref)` is the anchor writer, and it owns the fallback
chain's two rungs — element → the menu's own copy — with the caller supplying a third
when it has one: `runMenuAction` passes `menu.href ?? linkHref`, and `openContextMenu`
passes `''` (a fresh open has no prior menu to inherit from, which is also why a link
with no `href` attribute must still clear the field rather than leave the previous
link's URL in it).

**The two fields that SHOW the URL resolve it ONCE.** `linkHref` (which feeds the bubble's preview
card and its Open/Copy safety gate) and `contextLinkUrl` (the bound `<input>`, i.e. what the form
commits) describe the same thing — "the URL this link has" — so they must not use OPPOSITE
precedence on the same two inputs. The document's link MARK and the anchor ELEMENT's `href`
disagree whenever a sanitising renderer has rewritten one, and a form whose mirror and whose input
hold different strings shows the divergence only at the moment the user commits over the correct
value. The MARK wins for both: the form wraps or edits the document's link mark, so the field must
show what the document currently holds, and the seed is the fallback for a selection with no mark
yet.

**The mirror field beside it is written through ONE verb, and that claim was false for
three of its four writers.** `adoptLinkMirror(href, hasLink)` exists because `linkHref` and
`contextLinkHasLink` are one datum — "the URL this link has" and "the mark is actually
there" — and a caller holding the href has to set both or it has answered half a question.
`setMenu` reached around it with a bare `contextLinkHasLink = false` on its `!menu` arm,
while 76 lines later the same function called `closeSubordinateForms()`, whose `!menu`
predicate it already satisfies, and that verb routes the pair through `adoptLinkMirror('', false)`.
`openLinkForm` and `panelHooks.onClose` each had their own spelling too. Both docstrings
claimed a single writer, so **the code was the bug**; all three sites now go through the verb,
and `openLinkForm`'s is the one that had both halves at once.

**The funnel clears the mirror, and it is the only thing that does.** `setMenu` is the one writer of
`contextMenu`, and the mirror describes that target, so the funnel clears `linkHref` through
`setMirrorHref('')` for any target it installs that is not a link. The rule replaced three
hand-written clears — `openContextMenu`'s non-link arm, `openTableMenu`, `refreshContextMenu` — and
all three existed for the same hole: `setMenu` reaches `closeSubordinateForms()` only on `!menu`, on
`replacesTarget` and on `formTakesOver`, and a non-link bubble opening with NO prior bubble and no
live form is none of those. Missing the clear leaves a text or table bubble carrying the previous
link's URL, and the bubble's Open and Copy actions then gate on an unrelated link. Which of its arms
run is not a question an opener can answer, so the answer lives with the field's owner; the link
arm's own re-seed (`syncHrefFromAnchor`) runs after the funnel returns and is untouched by it. The
other `linkHref` write in that family, `openLinkForm`'s `linkHref = resolvedUrl`, is not a clear —
it is the form seeding the mirror and the bound field from one source.

**And `openContextMenu`'s text half is covered by construction now.** Its signature accepts
`'text'`, and a text bubble carries no link, so the field has nothing to preserve there — but
there was no `text` arm, so the exported `openMenu` seam could open a text bubble carrying the
previous link's URL. The shipped callers pass `'link' | 'image'` (`resolveBubbleTarget` returns
no other kind), so it was latent in-repo and live on the seam. With the clear in the funnel the
target's TYPE is the only thing that matters, so an image arm and a text arm are one rule rather
than two arms somebody has to keep byte-identical.

**`runMenuAction` applies the settle ladder ONCE, and callers must not apply it again.** It
returns an already-settled `boolean | Promise<boolean>` — the store owns the ladder and its
own `finish`, which closes the bubble only on the resolved path. `ContextBubble` fed that
value back through `settleActionResult` a second time, so the "did it work" contract ran
twice per click, the outer application was the one whose result the announce read, and the
outer one could never log because the inner had already folded a rejection to `false`. The
component now awaits the returned boolean directly.

**The link form's seed is bounded the way the find bar's is.** `openLinkForm` reads
`doc.textBetween(sel.from, sel.to)` with no pre-bound, where `find.svelte.ts#seedFromSelection`
caps the RANGE before the read — the cap has to bound the work, not only the string it
returns. `Ctrl+A` then `Cmd+K` on a large document walked the whole doc and assigned the
result into a `$state` a bound `<input>` holds. Both sites now share
`FIND_SEED_MAX_CHARS * SEED_POSITIONS_PER_CHAR`; the factor is imported, not restated.
The find side of that cap is in
[editor-find-replace.md](editor-find-replace.md#the-stores-shape).

`markHref(editor)` is the mark side, and it is a READER rather than a writer on purpose:
the two mark call sites have genuinely different write policies, not different reads —
`openLinkForm` always writes (`markHref() || seedHref`, a fresh form takes the seed) and
the `editLink` reseed writes only on a non-empty mark, so a stale draft is not clobbered
by an empty read.

What they did not share was the read: three readers, spelled `?.getAttributes('link').href
|| ''`, `typeof href === 'string' && href` and `?.href`, each in its own `try`/`catch`,
so a torn-down editor is handled three ways — and `ContextBubble.closeEditForm`'s version
needs a `catch` whose catch clause discards the `isActive` result along with the href.
`markHref` is exported (the bubble is not in this module) and `context-menu.dom.test.ts`
fences the call, because with more than one consumer the rule cannot be "only this file
may read it" — it has to be "nobody may spell the call", which is what the fence checks: it
walks the module and fails on any other `getAttributes('link')` spelling, with the comments
blanked first, so the paragraph a reader is most likely to copy from cannot satisfy the check
by itself.

**The read is GUARDED, and its throw is recoverable by design.** `markHref` returns
`''` rather than propagating: every caller is a form seed or a teardown, and there is
nowhere to report a read that failed during one. The catch names its benign cause —
the editor was torn down between the liveness check and the read — and routes it
through `reportDegradation`, so a form whose URL silently differs from the mark it
was seeded from is at least visible rather than merely different.

**Three writers, three policies, all latch-guarded.** `syncHrefFromAnchor` (the anchor
side) does not clear when it cannot read; `writeMirror` (reached from outside through
`adoptLinkMirror`) writes the href/has-link PAIR and wants the mark's `''` to land;
`setMirrorHref` clears or re-seeds the href alone for the funnel. A fourth spelling is
the bug this section records, not a style preference. All three refuse after the link
store's teardown, like every other exported writer, so a rewire host cannot leave a
mirror `resolveDisplayHref` will still serve.

## The caret tick (`state/caret-tick.svelte.ts`)

**The counter exists because two of the bubble's `$derived`s read the EDITOR, and
nothing in Svelte's graph changes when the caret does.** `inCodeBlock` asks
`editor.isActive('codeBlock')`, and `rowStates` asks the marks (and the merge/split probe) for every
action in the row. None is a reactive read, so neither recomputes when the caret moves.

**`rowStates` gates its read on the ROWS, not on the target type.** A bubble has to read the tick
only when some row's answer can move with the caret, and that is a property of the ACTION rather
than of what the bubble is anchored to: `isEditorReadingAction` (`bubble-actions.ts`) is the one
definition — a header toggle, a mark toggle, or `mergeOrSplit`. The earlier gate tested
`type === 'text'` on the reasoning that an anchor bubble carries no selection for a transaction to
move, which holds for the built-in sections but not for a host's: `pressed` answers for any id in
`TOGGLE_ACTION_IDS`, and both the registry and that list are documented extension points, so a host
registering `bold` in `menus.link.edit` got an `aria-pressed` computed once and never recomputed
while the anchor bubble was open. One row that reads the editor keeps the tick; a bubble whose rows
are anchor facts (open/copy/editLink) pays nothing per keystroke.

**`tableActions` is gated on `tableMenu`, not on the caret.** It is non-empty only for the bubble
the user asked for (`openTableMenu`, `Alt+Shift+T` / the ContextMenu key), which marks its target
`tableMenu: true`; the AUTOMATIC selection bubble has no table group.

**An image bubble stays over its own selected image.** A node selection is non-empty, and moving
focus into the bubble blurs the editor, whose refresh then swapped in the text bubble. So
`refreshContextMenu` leaves an `image` target alone while the selected node is its anchor. Arrowing
onto an image still shows the text bubble: the image actions are asked for with the context-menu
key, which `contextTargetAtSelection` answers from `nodeDOM` (`domAtPos` returns the parent).

**The on-request menu has its own lifetime.** It is a `text` target that opens at a bare caret or
over a `CellSelection`, both of which close an automatic text bubble. So `refreshContextMenu` keeps
a `tableMenu` target while the selection is where it was opened and `mergeOrSplitEnabled` still
answers yes, and a scroll or resize repositions it. Without that the refresh after the opening
transaction closed it one frame later. `openTableMenu` declines when there is nothing to merge or
split: the row would be one disabled button.

**The header toggles used to be a third consumer and no longer are.** Their `aria-pressed` came
from `caretHeaderPressedState`, which walks the caret row's cells; the toggles are BAND actions, so
the selection bubble can no longer render one (see `SELECTION_TABLE_ACTION_IDS`) and that derived is
gone with them. `TableHandles` still computes the same answer for its own bubble.

**What carried them before was an accident.** Every caret move that could change
the answer also rewrote `bubble.contextMenu`, so those deriveds were dragged
along by a dependency that has nothing to do with the question. Any transaction at
all while a bubble is open on an ANCHOR element (link/image) rather than a
selection leaves the bubble's table group — and, while they existed, the header
toggles' `aria-pressed` — reading against a caret that has moved, because an
anchor bubble carries no selection for the rewrite to be dragged along by.

**A caret move inside one visual line is not in that list either.** `sameContextMenu`
compares `selFrom`/`selTo`, so a selection change ALWAYS rewrites the target.

**It is a COUNTER rather than a version object or a re-read of the editor** because
none of the consumers need the value — they need to be INVALIDATED, and a `$state`
number read inside a `$derived` is exactly that with no per-consumer re-derivation
logic.

**It is bumped from the editor's own rAF-coalesced per-transaction refresh**
(`mount-editor.ts`'s `scheduleUiRefresh`), which is the same frame in which the
toolbar and the bubble re-read the document. A consumer that depends on the tick
therefore cannot be showing a frame the rest of the chrome has already passed.

**It is OWNED BY THE SHELL, not by the bubble.** The counter is an editor-wide signal — the
bubble's editor-reading deriveds and `state/more-below.svelte.ts`'s content-edge effect both read it — but it
was created inside `context-menu.svelte.ts`, so its lifetime ended with a surface it is not about
and every consumer had to reach through `bubble` to find it. `shell.svelte.ts` now creates it beside
`panel`/`toolbar` and passes it in; `mount-editor.ts` still bumps through `bubble.bumpCaretTick()`
and `ContextBubble` still reads `bubble.caretTick`, because both hold that handle, and the opt is
optional so a host driving this store alone from the `internals` seam keeps working — there the
store creates the counter and releases it in its own `destroy()`.

**`destroy()` latches and writes nothing.** It used to reset `tick` to 0, which was a reactive
WRITE during teardown: it invalidated every consumer (the bubble's two editor-reading deriveds,
`Editor.svelte`'s "more below" hint) and scheduled a render pass against a component whose
unmount was already running, to say what the unmount says anyway. The store now carries the
family's `createLatch()`, so `bump()` is a no-op afterwards and the counter is left alone.

**Two counters for one question is one too many.** `Editor.svelte` used to keep a local
`layoutEpoch` beside this tick, both of them there to say "re-read the layout"; the hint's measure
now hangs off the tick and the observers directly (see `docs/details/editor-placement.md`), so
`layoutEpoch` is gone. It was a real duplicate rather than two edges that needed naming: the
scroll/`childList`/resize handlers now schedule the measure themselves, which is the same
invalidation without a second number to keep in step.

## The copy flash (`state/copy-flash.svelte.ts`)

`createCopyFlash<T>()` is a keyed payload shown for `COPY_FLASH_MS` then retired. It began as two
surfaces' worth of hand-written state — `ContextBubble`'s copy / copy-link buttons, and a
copy-markdown confirmation bar in `Editor.svelte`'s readonly view that has since been removed from
the shell. Only the bubble survives, so this is a ONE-surface store today and its docstring, its
`internals.ts` note and `surface.dom.test.ts`'s fence entry were all corrected to say so: three sites
asserted a second consumer that does not exist, which is the shape
`docs/details/editor-audit-lessons.md` calls a claim nothing checks. The `state/defer.ts`
duplication it was extracted for is real either way, and it stays on the `internals` seam so a host
adding a second copy affordance reuses the window rather than hand-rolling another.

Shared: the window, the replace-don't-stack rule, the `destroy()` latch, and the whole OWNERSHIP
test, which is `valueFor(key, identity?)`. Not shared: the payload — it is the anchor identity (a
link's href, an image's `src`, or a selection range), because a flash must not survive the user
scrolling to a different target.

`clear()` and `value` have no in-tree caller today. They are kept, with that stated in the
docstring, because they are exactly what an anchor-less surface needs — retire early without
retiring the store, and read the envelope without an identity test — and an unmentioned extra
export on a rewire seam is the "exposed, unfenced entry" shape `viewport-watch.svelte.ts` removed
its own `readNow()` for. A named one with a reason is not.

`valueFor` puts the key test and the null test here once and takes the surface-specific part as a
callback: `ContextBubble` passes its anchor element plus that anchor's "extra" identity, so a
callback-less caller passes nothing — which is why the callback is optional rather than a field
every payload must carry. The split is the second half of a reversal worth recording, because it
inverts the reasoning. The ownership test was first ruled deliberately NOT shared, on the grounds
that folding it in would mean a field only one caller reads — while `ContextBubble.copiedFor`
re-spelled it as three checks, `Editor.svelte` read the value and compared nothing, and the store's
own structurally drift-proof copy (`is()`) had zero production callers. So the drift-proof version
was the unused one, and folding it in is what removed the second spelling.

**The copy confirmation is keyed by action + anchor element + selection range.** URL
strings alone collide across same-href anchors; the container element alone collides
across text selections.

**Both outcomes of an action are gated on that identity, and the FAILURE half is the
one that has to be.** A `sameContextTarget` + range check guarded the flash, while the
"Could not copy" announce went out ungated. That is the more consequential half, because
the region is always-mounted (so a stale write is always spoken) and the only async
result producer is a clipboard action, whose rejection (permission prompt, non-secure
context) lands genuinely later than the click that started it: move the caret in that
window and a screen reader hears "Could not copy" against a selection the user never
tried to copy. The converse is asserted too, or the guard would pass by never reporting
anything.

**The button's accessible name stays stable across the flash.** The live region is the
single announcement, so a "— copied" suffix in the `aria-label` would speak twice (and in
the action row, where the tip _is_ the name, three times). The visual confirmation is the
Check icon plus the label's styling — flipping the visible label to bare "Copied" would
lose which action confirmed.

Which ids get a confirmation at all is single-sourced in `COPY_ACTION_IDS` /
`isCopyAction`, because two sites have to agree: the state store's `runMenuAction` keeps
the bubble OPEN for exactly those ids, and the component's flash predicate is what draws
the Check icon. They were two `=== 'copy' || === 'copyText'` tests, and the failure mode
is silent rather than loud — a third copy id added to one file only makes the bubble close
with no visual confirmation while `announce('Copied')` still speaks. A host registering its
own copy-ish action adds its id to that list.

## The bubble's action predicates (`bubble-actions.ts`)

Four per-action predicates — `pressed` (which rows carry `aria-pressed` at all, and from
the band axis or the caret's marks), `disabled` (the href gate plus `mergeOrSplit`),
`disabledReason` (WHY it is unavailable), and `anchorExtra` (the identity a copy flash is
keyed on) — as pure functions of an editor accessor and four values, plus `state(id)`, which
answers the first three in ONE pass.

**`state` exists because the row asked three times.** The row read `disabled`, the shared
button snippet read it again, and `disabledReason` re-read it internally — and each call runs
`isSafeHref` over the target's URL, so a six-row bubble parsed that URL up to eighteen times per
caret tick while open. `rowStates` (`ContextBubble`) is one `state(id)` per row per render, and
the palette branch, the button branch and the tip all read from it. The individual predicates
stay for the preview card and the click guard, which ask about a single id. Cut on the same
boundary as `table-handle-actions.svelte.ts`: what moved is what has no browser in it, and
what stayed is what does. The component keeps every `$derived` (`actions`, `tableActions`,
`headerState`, `liveTargetUrl`) and passes them as GETTERS.

The tell that the split was in the right place is that the component got SHORTER by the
logic and the new file needs no DOM: `bubble-actions.test.ts` asks
`pressed('toggleHeaderRow')` directly, which no mount could do.

**The inverse also held, and it is the half worth recording**: `hasTargetUrl` and
`unsafeOpen` were deleted rather than left behind "for the reader". Nothing read them,
`bubble-actions.ts#disabled` re-derives the pair from the single `getTargetUrl` it takes,
and the comment that claimed the template read them was wrong — which is how two copies of
one pair survived an extraction nobody noticed.

`ContextBubble`'s `anchorExtra` had its parameter default to `opts.getAnchor().menu` and
then read `opts.getAnchor().linkHref` on the next line: **two reads of a pair the
getter's own docstring says must be read once**, because the flash compares them as a pair
and two reads let the href come from a different frame than the menu. It was invisible
because both reads returned the same answer from the `opts` object the tests use, so only
a COUNT can see it. The fence counts.

**The identity is the TARGET's own `selFrom`/`selTo`, not the live selection.** A click can
land in the coalesced window between a caret move and the refresh that replaces
`contextMenu`, and reading `editor.state.selection` there gave ONE target two keys: the
click stored one and `copiedFor` compared the other, so a successful copy drew no Check.
The recorded range is already what `sameContextMenu` compares, so the flash keys on the same
identity the bubble does rather than on a second, later read of the caret.

### `disabledReason` — the sentence that says WHY

`disabled` answers "is this control unavailable"; it does not answer "what would make it
available", and a disabled control with no reason is a dead end for a screen-reader user.
The link PREVIEW CARD had that channel — a `TipWrap` tip carrying the reason while the
accessible NAME stays the action's own label (WCAG 2.5.3) — and the bubble's ACTION ROW
did not, so a disabled `Open` on an unsafe target announced _"Open, unavailable"_ with no
explanation while the card a few pixels away said exactly why.

So the reason is a PREDICATE rather than a per-surface sentence: `disabledReason(id)`
answers it, and both surfaces read it. `UNSAFE_TARGET_REASON` and `MERGE_SPLIT_REASON` are
the module's own constants, so the two surfaces cannot drift — which is the point, since
the drift WAS the defect.

The reason rides in the TIP and never in the accessible NAME. The visible label stays the
action's own, so voice control still matches it and AT announces a label with a visible
counterpart.

## The action row is one list

`ContextBubble.svelte` renders the bubble's action row as ONE list (`rowActions`, a single
`{#each}` keyed on `action.id`): the selection-driven actions (`actions`) for the automatic
bubble, or the table group (`tableActions`) ALONE for the on-request table bubble — `mergeOrSplit`
and nothing else, the one table action that acts on the SELECTION rather than on a band. The two
are never mixed, so there is no group boundary and no group separator: the old `groupSeparatorAt`
went with the mix, and the only divider left is the one before the first danger action.

**Why the group is one action.** Every other entry in `menus.table.edit` inserts or
deletes a row/column or toggles a header, and each of those is addressed by a handle: the
`TableHandles` band menu exists for them, at the anchor they need. The selection bubble listed the
whole section, so a table selection showed a second and larger copy of that menu a few pixels
above the one the handles already own. `SELECTION_TABLE_ACTION_IDS` is the rule, and it is exported
through `internals` because a host rebuilding this bubble would otherwise re-derive it. A
host-supplied action for a text selection — inside a table or not — goes in `menus.text.edit`,
which applies to both.

**An overlap is a SUPPORTED configuration, not a broken one.** `menus` is a host prop, so
a host listing `mergeOrSplit` in BOTH `menus.text.edit` and `menus.table.edit` (one control,
reachable from either surface) is the overlap this mechanism exists for. **The overlap is not "harmless":** the merged `{#each}` is
keyed on `action.id`, and Svelte **throws** on a duplicate key (`each_key_duplicate`), in
production as well as in dev — the bubble dies with nothing in the config to say it was
wrong. One loop with an id-dedupe is what turns the overlap into a supported
configuration rather than a crash, so whether the throw fires is a fact about the
mechanism rather than a matter of taste.

**One loop, not two.** A second copy of the ladder over the table actions would be
quietly NARROWER by omission — it drops the palette branch and the copy-confirmation
hoist — so the two loops would answer "what does this row render" differently.

**`justCopied` is deliberately NOT folded into the merged list.** It re-reads the editor
selection on every evaluation, so it stays an `{@const}` in the loop body and is read per
action rather than once per list. The component-level `copied` flash state IS hoisted —
a loop body asking for it twice per action is what that hoist avoids.

**The `visible` gate is the STORE's predicate, called with the component's `tableMenu`.** A
host can empty `menus.text.edit` between opens — or while a bubble is up — so "does this
target have a row" has two callers: the store refusing an open, and `ContextBubble`'s
`surface.visible` closing a bubble whose config just emptied. They used to be two spellings
(`selectionBubbleHasRows` and `actions.length || tableActions.length`), which is how one side
could accept a target the other refused. Both now call
`bubbleActionRowVisible(type, menus, readonly, inCodeBlock, tableMenu)` from
`state/context-menu.svelte.ts`.

The two boolean arguments are the CALLER's because only the component can subscribe to
`caretTick` (`isActive('codeBlock')` is a read, not a reactive edge). The store reads
`inCodeBlock` imperatively through `isCodeBlockActive` (which also absorbs the throw a destroyed
instance raises) and `tableMenu` off the target it is installing; the component derives them from
`bubble.caretTick` and `contextMenu.tableMenu`. The predicate needs only the booleans, so neither
side restates the rule.

**The on-request table bubble renders the table group ONLY**, and `surface.visible` asks
`bubbleActionRowVisible` with `tableMenu` for it, so the open gate and the rendered rows cannot
disagree. The collapsed-caret-in-an-empty-merged-cell target that used to share this arm is gone:
its job (making the split pointer-reachable) is the cell handle's now. See
[editor-tables.md](editor-tables.md#merge-and-split).

**Inside a code block the text row is the copy actions and nothing else.** A `codeBlock`
holds no marks and no link, so Bold/Italic/… would be dead controls there and
`bubbleLink` would write a mark the node cannot hold. `resolveCodeBlockSelectionActions`
is the ONE filtered list: `ContextBubble.actions` renders it, and
`bubbleActionRowVisible` asks it whether there is a row at all — so the open gate cannot
accept a bubble the row does not have. The rule lives in the resolver rather than beside
each caller for the same reason the visible gate does: two spellings is how the row and
the gate came to disagree before.

## A registry write is a reactive edge

`registerContextAction` / `unregisterContextAction` change what the bubble should
render, and until recently **they did not invalidate the `$derived`s that render it**.
The resolver's memo is keyed on `registryVersion` — a plain module counter — so it was
correct on its next CALL while nothing re-ran the call: a text bubble self-healed because
the caret rewrites `contextMenu` on every transaction, but a link or image bubble has no
such invalidation, so a registration made while one was open rendered the previous row
set and an unregister left the row on screen.

`editor-menus.ts` now PUBLISHES the change (`onRegistryChange`), and the two surfaces
that render registry rows subscribe in `onMount` and `void` a `$state` tick inside
their `$derived`s (`ContextBubble`'s `actions` / `tableActions`, `TableHandles`'
`bubbleButtons`). The publish/subscribe split rather than a `$state` in the menus module
is the same boundary `panel.svelte.ts` states for its hooks: a rune belongs to the
component that renders, and a plain `.ts` module is not one. It is deliberately NOT on
the public barrel — a host that builds its own action row gets the same reactivity from
`resolveMenuActionsMemo`'s own invalidation on its next recompute.

## The bubble's role is a KEY, not an attribute rewrite

The shared shell's role is the SURFACE's: an action row is a `toolbar`, a form is a
`dialog`. `ContextBubble` used to pass `role={isFormSurface ? 'dialog' : 'toolbar'}` to a
persistent element, which meant opening the link form from an action row rewrote the
role of a node already in the accessibility tree — something browsers are free to ignore
until the node is replaced — while `aria-orientation` and the keydown axis (both derived
from the same value) moved under it. The shell is now wrapped in `{#key isFormSurface}`:
the element is re-created when the role changes, so role, orientation and the axis are
never out of step. Switching between two surfaces of the SAME role (a card and an action
row) does not re-mount, because nothing about the widget changed.

## The focus latch is the store's verb

`ContextBubble`'s teardown is the one place that sees a bubble going away WITHOUT a
close — `menus` is a live host prop, so `enabled = false` while the link form is open
unmounts the component with the latch still `true`, and the next close then takes
`refocusIfSlotFree`'s reclaim and yanks the caret into a host control the user just
clicked. It calls `bubble.releaseFocusLatch()` rather than writing the field: the latch
is the store's invariant (both close paths read it), and a view writing a store field it
does not own is the shape that grows a second writer.

## Tooltips

`state/tooltip.svelte.ts` and `components/TooltipOverlay.svelte`.

Tooltips link via `aria-describedby` (unique `ed-tip-N` ids) — including the inner button
when `data-tip` sits on a disabled wrapper span — and show immediately on keyboard focus
(hover keeps the delay). Touch taps never schedule a tip (touch `pointerover` hides
instead) and tap-driven focus stays silent for 500 ms, so a tap that just activated a
control does not flash its tooltip afterwards.

**Tooltip ownership is scoped to the editor wrapper**: foreign `data-tip` targets are
ignored, and the previous target's pre-existing `aria-describedby` tokens are preserved
while the temporary token is removed. `state/tooltip.svelte.ts` keeps the
`TOUCH_FOCUS_QUIET_MS` quiet window (the constant itself lives in `placement.ts`, with
the other geometry numbers) and `TooltipOverlay` re-clamps after render (the first
measurement happens before the tip has a size).

**A description that RESTATES the name is not a description — and the guard compares the
NAME with the DESCRIPTION, not two attributes of one element.** `TipWrap` splits a
control's two strings across two elements: the tip (`data-tip`) on the `.ed-tbc` wrapper,
the accessible name (`aria-label`) on the inner `<button>`. Comparing each element's own
`aria-label` with its own `data-tip` therefore never fires for the button, whose
`data-tip` is `null` — so every ENABLED `IconToggle` (the whole toolbar, and the find
bar's toggles) got an `aria-describedby` pointing at a tooltip whose text was exactly its
own name, and announced itself twice.

The state now threads the tip's TEXT through and compares it with the element's accessible
name. The `kbd` chip is why the comparison is not a plain equality: the tooltip renders
the label AND the shortcut, so a tip whose LABEL matches the name still carries
information the name does not — and describing it is the point.

The guard also refuses to attach a global `aria-*` to an element that is not in the
accessibility tree: `role="none"` (which `TipWrap` uses on the ENABLED wrapper, precisely
so the span is not a `generic` box in a composite widget's path) and `aria-hidden="true"`
(whose arm is an ANCESTOR test, because `aria-hidden` removes the whole subtree). On a
presentational-role element a global `aria-*` triggers the presentational-role conflict
resolution, and the browser then exposes the element with its implicit role — the
`generic` box the role was there to remove.

**The post-render re-clamp is `untrack`ed, and the effect's dependency list is `tipKey` ALONE.**
`tipKey` is the "which tip" identity — the label and the `kbd` chip — as a primitive, so it
compares by value: a reposition rewrites `tooltip.tip` with a new `x` for the SAME tip, and that
must not read as "a different tip". `reclampTip` READS `tip` (and writes it) and is called
synchronously from the effect body, so left to itself it would put `tip` on that same dependency
list; the store `untrack`s its own body, so the list really is `{ tipKey }`.

**The observable cost of widening that list is a write from OUTSIDE the effect.** `showTipFor`
replaces `tip` with a fresh object for the same (label, kbd) pair, so `tipKey` — the effect's
declared dependency — is unchanged, and a re-run would buy a second forced layout read for a pill
whose text and size have not moved. `retargetTip` reaches that path on every pointer move that
re-resolves to the same control. The measured consequence is two reads untracked and one tracked
per tip identity.

**The `untrack` belongs in the STORE rather than at the call site**, because the function owns the
decision "I read `tip`, but my caller must not depend on it": spelled as a call-site `untrack` it
is a detail of one component, and a second caller would have to rediscover it. Writing `tip` inside
an `untrack` is still a real write; only the READ is de-tracked, which is what was wanted.

`state/hover.ts` owns the open/grace timers and `components/Swatches.svelte`
deliberately registers no keydown handler of its own — see
[editor-shell.md](editor-shell.md#panel-dispatch-and-shared-chrome).

## The focus latch is released where the shell is rebuilt

`ContextBubble` wraps `BubbleShell` in `{#key isDialogSurface}`, because a `role`
swapped in place on a node already in the a11y tree is one browsers may ignore.
That remount replaces the subtree that may hold focus, and a removed focused node
does not reliably fire `focusout` — so the latch is released at the same boundary,
in an `$effect` keyed on `isDialogSurface` whose cleanup calls
`releaseFocusLatch()`. Without it, a surface swap with focus on a row button left
`bubbleFocused` set, and the next close took `refocusIfSlotFree` and pulled the
caret out of whatever the user had clicked. The component's teardown releases the
same latch for the same reason; `releaseFocusLatch` is idempotent so the two
owners cannot disagree.

## The bubble is mounted per OPEN, and that is a decision

`Editor.svelte` renders `ContextBubble` behind `{#if bubbleOpen}`, so each selection that opens
the bubble constructs its stores: `createViewportWatch` (a `window` `resize` listener plus the
visual-viewport pair), `createRegistryVersion` (an `$effect.root` on the registry), a rAF
coalescer and the copy-flash timer. Teardown releases all four, so nothing leaks; the cost is a
handful of listener add/removes per open, paid against the tiptap transaction that opened the
bubble in the first place. Rendering the component unconditionally was considered and rejected:
its `{#key isDialogSurface}` remount, focus latch, `observeSize` and the `contextMenuEl` adoption
all assume a live surface, and a permanently mounted, permanently surface-less shell is a new
state for each of them. Accepted, not overlooked.
