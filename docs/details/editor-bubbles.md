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

`mount-pointer.ts`'s `pressBubbleTarget(event, deps, opts)` composes it with the config
gate, and takes `scoped` explicitly because the two tiptap `editorProps` handlers are
already scoped by tiptap (so the check is redundant there) while the ContextMenu key
binds to `document` in readonly and is not. `resolveBubbleTarget` is also the whole of
the hit-test answer for `hover.ts`'s open path, which keeps that file's containment
scope and the press paths' identical.

**"May this trigger open this section?" is one predicate per trigger**, in `menu-config.ts` beside
the config: `sectionOpensOnPress` for the pointer, click and tap paths, and the narrower
`sectionOpensOnHover`, since a `click` section must not arm on hover. The table handles ask
`menusEnableTableHandles`. A `'selection'` section opens on none of them: that is the text bubble,
which follows the caret.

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
`openMenu` (a forced layout plus a fresh `setCurrent` identity — a full bubble re-render)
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

`current` is ONE slot, and every write to it goes through `setCurrent`. The funnel is what keeps the
bubble's subordinate surfaces subordinate: the link and image-alt forms, the palettes, the mirrored
link and the focus it held all end with the bubble, wherever it ends.

**What it asks about the previous bubble is read BEFORE the write.** After it, "there was no bubble"
is false for every bubble, and nothing but the order of the statements would show it.

- `replaced`: the next bubble has a DIFFERENT target (`sameTarget`, inverted). The forms and the
  palettes are reset, the hover timers cleared and the focus latch dropped.
- `takesOverForm`: there was no bubble, and a form is open in the toolbar's panel. The bubble opening
  over it closes the form.

**A close with nothing open is a no-op, but a close with a live FORM still runs.** Outside presses
and Escape close unconditionally. The toolbar's link form lives in the panel slot, so `current` is
already `null` while it is open, and the close is what clears the flag that would otherwise gate
`refresh`.

**The same target with a new position resets nothing.** `reposition` rewrites it on every
capture-phase window scroll, and a form must survive that.

**The forms are closed last**, because a panel's close hook can call `openLinkForm` synchronously
and set the flag again.

The reset arms and the subordination rules they exist for are in
[editor-shell.md](editor-shell.md#subordination-invariants-context-menu).

## One gate for the bubble's surface

The bubble's RENDER gate is `bubble.current` alone. `menus.enabled` is read at
EVENT time instead — the funnel's open guards, `bubble.refresh`'s close arm and
`hover.ts` — and `Editor.svelte`'s one `$effect` is the only writer that turns a
config flip into a close. Both gates used to be in the template, and with a host that
mutates its `menus` object in place (the type is a plain object, and the module never
proxies it) they disagreed: every event-time reader saw `enabled: false` and refused,
while the frozen template kept painting an already-open bubble over its anchor. One
owner for "a bubble is open" removes the class — a surface can no longer be hidden by
a gate that the store does not know about.

## Two identities: `sameTarget` and `sameBubble`

Both are in `state/bubble-geometry.ts`.

**`sameTarget` is the ANCHOR: same type and same element.** The funnel's `replaced`, the end of an
action, the reseed of the link form and the view's copy flash all ask it, and they are halves of one
rule (reset the forms, or keep the bubble open), so there is one spelling. Position is not part of
it: the bubble moves with the page.

**`sameBubble` is every field that is rendered**, so replacing the bubble would change nothing. It is
stricter than `hasMoved`, whose epsilon only stops a render per sub-pixel scroll step. The selection
range is one of the fields, and it is the one that makes the skip safe: the mark buttons are read
again only when the identity changes, so a changed range must always replace the bubble.

**The range is compared BEFORE the layout is read.** An unchanged range cannot give a different text
bubble, and one keystroke reaches `refresh` twice (`transaction` and `selectionUpdate`). Comparing
two integers first spares both `coordsAtPos` reads. The comparison is exact, so it is not the epsilon
skip above.

**An empty selection closes the text bubble**, except the table menu a key asked for: see
[editor-tables.md](editor-tables.md#merge-and-split).

**A placement can fail** (`coordsAtPos` throws on a detached view), and then the open bubble is left
as it was.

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
cleared by the caret MOVING, not by the finger lifting. `bubble.refresh`'s guard is
therefore one branch rather than two, with `pointer` named inside it because it has a
distinct consequence — a drag in progress closes a TEXT bubble, since the caret is about
to be somewhere else and the menu is describing a position that no longer exists. Five
tests pin the four combinations plus the no-op.

## The link form is its own store

The shared link form — the state behind the bubble's Edit form and the toolbar's link
panel — is `state/link-form.svelte.ts`, and the bubble store delegates to it. It was a
half of the bubble store, and it is its own concern: the bubble owns a floating
surface and a geometry, and the form owns a form, a pair of drafts, and a MIRROR with two
sources and two named writers.

The relationship is a parent and a child, in both directions: the bubble DRIVES the form's
lifecycle — the funnel clears its flags, the image and text arms re-seed its mirror, the
panel's close hook focuses the document back — and the form reads the bubble for exactly
one thing, whether the current target is a LINK, which is what decides the draft target it
commits to. The form's OWN state — the drafts, the two bound elements, the mirror and the
epoch — is not in the bubble store, and nothing there writes it.

The public surface did not move: the components still bind `bubble.link.url` and
the rest, so the delegation is invisible to them, and it is the reason the form's state has
one home rather than two.

### And so is the image-alt form

The image bubble's alt-text form is `state/image-alt-form.svelte.ts`, the same shape for
the same reason: the bubble owns the funnel that decides WHEN the form closes, and the
store owns the draft, the bound field and the teardown latch. It has no draft-target
question (`getTarget`) because its opener — `editImage` → `openForm` — parks the
selection on the image before the form opens, so there is nothing to decide at commit
time. The components read it as `bubble.imageAlt`.

## The focus latch is a PAIR

`bubbleFocusLatchPair` returns both halves — `onfocus` sets the "focus is inside
me" latch, `onfocusout` clears it from `relatedTarget` — because composed per
bubble the setting half gets written by hand, and the copy is always the half that
cannot fail on its own, so a rule change reaches one surface and not the other. It
takes a `getContainer` GETTER rather than an element: the two callers hold
something different (a store field, a component-local `$state`), and an element
would freeze whichever was read first. The table surfaces do not compose it themselves:
`createTableBubble` (`state/table-bubble.svelte.ts`) composes it once and
`components/TableBubble.svelte`, which both render, hands its two halves to `BubbleShell`.

**The teardown bumps the epoch first**, so an open still awaiting its `tick()` resolves `false`
instead of focusing a form that is going away. Each form has one `destroy()`, and the bubble's own
calls them after its last `close()`, which still needs their latches open.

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

## `link.href` has TWO SOURCES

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
when it has one: `runAction` passes `bubble.href ?? link.href`, and `open`
passes `''` (a fresh open has no prior menu to inherit from, which is also why a link
with no `href` attribute must still clear the field rather than leave the previous
link's URL in it).

**An empty `href` attribute is not the URL.** A refused link renders `href=""`, and `''` passes the
disable check, which left Open, Copy URL and `needsSafeHref` actions live on it. `syncHrefFromAnchor`
reads the mark under such an anchor instead, so the card shows the stored URL as text and the gates
judge it. Actions still get `''`: `actionHref` blanks a URL that is not opened, for `run` and
`pressed` alike.

**The two fields that SHOW the URL resolve it ONCE.** `link.href` (which feeds the bubble's preview
card and its Open/Copy safety gate) and `link.url` (the bound `<input>`, i.e. what the form
commits) describe the same thing — "the URL this link has" — so they must not use OPPOSITE
precedence on the same two inputs. The document's link MARK and the anchor ELEMENT's `href`
disagree whenever a sanitising renderer has rewritten one, and a form whose mirror and whose input
hold different strings shows the divergence only at the moment the user commits over the correct
value. The MARK wins for both: the form wraps or edits the document's link mark, so the field must
show what the document currently holds, and the seed is the fallback for a selection with no mark
yet.

**The mirror is written through ONE verb.** `writeMirror(href, hasLink)` sets `link.href` and
`link.hasLink` together, because they are one datum: "the URL this link has" and "the mark is there".

**The funnel clears the mirror, and it is the only thing that does.** The mirror describes the open
link, so `setCurrent` clears it for any bubble that is not a link's. An opener cannot know which of
the funnel's arms will run, and a mirror left behind would make Open and Copy act on another link.
The link's own seed (`syncHrefFromAnchor`) runs after the funnel returns.

**`runAction` applies the settle ladder ONCE, and callers must not apply it again.** It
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
so a torn-down editor is handled three ways — and the form close's version
needs a `catch` whose catch clause discards the `isActive` result along with the href.
`markHref` is exported (the bubble store is not in this module) and `context-menu.dom.test.ts`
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
`closeToCard`, the bubble form's own close) writes the href/has-link PAIR and wants the mark's `''` to land;
`setMirrorHref` clears or re-seeds the href alone for the funnel. A fourth spelling is
the bug this section records, not a style preference. All three refuse after the link
store's teardown, like every other exported writer, so a late call cannot leave a
mirror `resolveDisplayHref` will still serve.

## The caret tick (`state/caret-tick.svelte.ts`)

**The counter exists because two of the bubble's `$derived`s read the EDITOR, and
nothing in Svelte's graph changes when the caret does.** `inCodeBlock` asks
`editor.isActive('codeBlock')`, and `rows` asks the marks (and the merge/split probe) for every
action in the row. None is a reactive read, so neither recomputes when the caret moves.

**`rows` gates its read on the ROWS, not on the target type.** A bubble has to read the tick
only when some row's answer can move with the caret, and that is a property of the ACTION rather
than of what the bubble is anchored to: `isEditorReadingAction` (`bubble-actions.ts`) is the one
definition — a header toggle, a mark toggle, or `mergeOrSplit`. The earlier gate tested
`type === 'text'` on the reasoning that an anchor bubble carries no selection for a transaction to
move, which holds for the built-in sections but not for a host's: any action may carry `pressed`,
so a host's toggle on the link menu would get an `aria-pressed` computed once and never recomputed
while the anchor bubble was open. One row that reads the editor keeps the tick; a bubble whose rows
are anchor facts (open/copy/editLink) pays nothing per keystroke.

**`tableActions` is gated on `tableMenu`, not on the caret.** It is non-empty only for the bubble
the user asked for (`openTableMenu`, `Alt+Shift+T` / the ContextMenu key), which marks its target
`tableMenu: true`; the AUTOMATIC selection bubble has no table group.

**An image bubble stays over its own selected image.** A node selection is non-empty, and moving
focus into the bubble blurs the editor, whose refresh then swapped in the text bubble. So
`bubble.refresh` leaves an `image` target alone while the selected node is its anchor. Arrowing
onto an image still shows the text bubble: the image actions are asked for with the context-menu
key, which `bubbleTargetAtCaret` answers from `nodeDOM` (`domAtPos` returns the parent).

**The on-request menu has its own lifetime.** It is a `text` target that opens at a bare caret or
over a `CellSelection`, both of which close an automatic text bubble. So `bubble.refresh` keeps
a `tableMenu` target while the selection is where it was opened and `mergeOrSplitEnabled` still
answers yes, and a scroll or resize repositions it. Without that the refresh after the opening
transaction closed it one frame later. `openTableMenu` declines when there is nothing to merge or
split: the row would be one disabled button.

**The header toggles used to be a third consumer and no longer are.** Their `aria-pressed` came
from a walk of the caret row's cells; the toggles are BAND actions, so the selection bubble can no
longer render one (see `resolveSelectionTableActions`) and that derived is gone with them.
`TableHandles` computes the answer for its own bubble with `headerPressedState`.

**What carried them before was an accident.** Every caret move that could change
the answer also rewrote `bubble.current`, so those deriveds were dragged
along by a dependency that has nothing to do with the question. Any transaction at
all while a bubble is open on an ANCHOR element (link/image) rather than a
selection leaves the bubble's table group — and, while they existed, the header
toggles' `aria-pressed` — reading against a caret that has moved, because an
anchor bubble carries no selection for the rewrite to be dragged along by.

**A caret move inside one visual line is not in that list either.** `sameBubble`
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
was created inside `bubble.svelte.ts`, so its lifetime ended with a surface it is not about
and every consumer had to reach through `bubble` to find it. `shell.ts` now creates it beside
`panel`/`toolbar` and passes it in; `mount-editor.ts` still bumps through `bubble.bumpCaretTick()`
and `bubble-view.svelte.ts` still reads `bubble.caretTick`, because both hold that handle.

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
the shell. Only the bubble survives, so this is a ONE-surface store today, and three sites were corrected
to say so: they asserted a second consumer that does not exist, which is the shape
`docs/details/editor-audit-lessons.md` calls a claim nothing checks. The `state/defer.ts` duplication it was extracted for is
real either way.

Shared: the window, the replace-don't-stack rule, the `destroy()` latch, and the whole OWNERSHIP
test, which is `valueFor(key, identity?)`. Not shared: the payload — it is the anchor identity (a
link's href, an image's `src`, or a selection range), because a flash must not survive the user
scrolling to a different target.

`clear()` and `value` have no in-tree caller today. They are kept, with that stated in the
docstring, because they are exactly what an anchor-less surface needs — retire early without
retiring the store, and read the envelope without an identity test — and an unmentioned extra
export is the "exposed, unfenced entry" shape `viewport-watch.svelte.ts` removed
its own `readNow()` for. A named one with a reason is not.

`valueFor` puts the key test and the null test here once and takes the surface-specific part as a
callback: `bubble-view.svelte.ts` passes its anchor element plus that anchor's "extra" identity, so a
callback-less caller passes nothing — which is why the callback is optional rather than a field
every payload must carry. The split is the second half of a reversal worth recording, because it
inverts the reasoning. The ownership test was first ruled deliberately NOT shared, on the grounds
that folding it in would mean a field only one caller reads — while `ContextBubble`
re-spelled it as three checks, `Editor.svelte` read the value and compared nothing, and the store's
own structurally drift-proof copy (`is()`) had zero production callers. So the drift-proof version
was the unused one, and folding it in is what removed the second spelling.

**The copy confirmation is keyed by action + anchor element + selection range.** URL
strings alone collide across same-href anchors; the container element alone collides
across text selections.

**Both outcomes of an action are gated on that identity, and the FAILURE half is the
one that has to be.** A `sameTarget` + range check guarded the flash, while the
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

Which actions get a confirmation is the action's `copies` flag, because two sites have to agree:
the state store's `runAction` keeps the bubble OPEN for exactly those, and the view's
flash predicate is what draws the Check icon. As two separate id tests, a third copy action added
to one only closed the bubble with no visual confirmation while `announce('Copied')` still spoke.

## The bubble's action predicates (`bubble-actions.ts`)

The per-action predicates — `pressed` (which rows carry `aria-pressed` at all, and from the band
axis or the caret's marks), `disabled` (the href gate plus `mergeOrSplit`) and `anchorExtra` (the
identity a copy flash is keyed on) — as pure functions of an editor accessor and four values, plus
`state(action)`, which answers `pressed`, `disabled` and the reason for a disabled one in ONE pass.

**`state` exists because the row asked three times.** Each question ran `isRenderableHref` over the
target's URL, so a six-row bubble parsed it up to eighteen times per caret tick. A surface renders
from one `state(action)` per row; `disabled` stays public for the click guard, which asks about a
single action. What is here has no browser and no runes in it: the `$derived`s that call it are
`bubble-view.svelte.ts`'s, and arrive as GETTERS.

The tell that the split was in the right place is that the component got SHORTER by the
logic and the new file needs no DOM: `bubble-actions.test.ts` asks
`pressed('toggleHeaderRow')` directly, which no mount could do.

**The inverse also held, and it is the half worth recording**: `hasTargetUrl` and
`unsafeOpen` were deleted rather than left behind "for the reader". Nothing read them,
`bubble-actions.ts#disabled` re-derives the pair from the single `getTargetUrl` it takes,
and the comment that claimed the template read them was wrong — which is how two copies of
one pair survived an extraction nobody noticed.

`anchorExtra` had its parameter default to `opts.getAnchor().menu` and
then read `opts.getAnchor().linkHref` on the next line: **two reads of a pair the
getter's own docstring says must be read once**, because the flash compares them as a pair
and two reads let the href come from a different frame than the menu. It was invisible
because both reads returned the same answer from the `opts` object the tests use, so only
a COUNT can see it. The fence counts.

**The identity is the TARGET's own `selFrom`/`selTo`, not the live selection.** A click can
land in the coalesced window between a caret move and the refresh that replaces
`bubble.current`, and reading `editor.state.selection` there gave ONE target two keys: the
click stored one and the row compared the other, so a successful copy drew no Check.
The recorded range is already what `sameBubble` compares, so the flash keys on the same
identity the bubble does rather than on a second, later read of the caret.

### `reason` — the sentence that says WHY

`disabled` answers "is this control unavailable"; it does not answer "what would make it
available", and a disabled control with no reason is a dead end for a screen-reader user.
The link PREVIEW CARD had that channel — a `TipWrap` tip carrying the reason while the
accessible NAME stays the action's own label (WCAG 2.5.3) — and the bubble's ACTION ROW
did not, so a disabled `Open` on an unsafe target announced _"Open, unavailable"_ with no
explanation while the card a few pixels away said exactly why.

So the reason is part of `state(action)` rather than a per-surface sentence, and both surfaces
render it from the same `BubbleRow`. `messages.unsafeLink` and `messages.mergeSplitUnavailable` are
the module's own constants, so the two surfaces cannot drift — which is the point, since
the drift WAS the defect.

The reason rides in the TIP and the proxy's description, and never in the accessible NAME. The visible label stays the
action's own, so voice control still matches it and AT announces a label with a visible
counterpart.

## The bubble's view state (`state/bubble-view.svelte.ts`)

`bubble.svelte.ts` owns the TARGET and the forms. `createBubbleView` turns them into what is
on screen: which surface, its rows, its clamped position, the copy flash, and what a press does.
`ContextBubble.svelte` is markup over it, which is the rule every other surface already followed
(`TableHandles` over `table-band.svelte.ts`).

**Both surfaces that show actions render the same `BubbleRow`s.** The action row used to read a
per-id map while the link card asked four predicate props and subscribed to the caret by itself, so
one action had two implementations of "pressed, disabled, why, copied". A row now carries all four
answers and its label.

It takes the component's props through a getter, as `createTableBand` does, and it is created at
component init because it registers effects. `destroy()` releases the viewport watch and the flash
timer; Svelte releases the effects.

## The action row is one list

`ContextBubble.svelte` renders the bubble's action row as ONE list (`view.rows`, a single
`{#each}` keyed on `action.id`): the selection-driven actions for the automatic
bubble, or the table group ALONE for the on-request table bubble — `mergeOrSplit`
and nothing else, the one table action that acts on the SELECTION rather than on a band. The two
are never mixed, so there is no group boundary and no group separator: the old `groupSeparatorAt`
went with the mix, and the only divider left is the one before the first danger action.

**Why the group is one action.** Every other entry in `menus.table.edit` inserts or
deletes a row/column or toggles a header, and each of those is addressed by a handle: the
`TableHandles` band menu exists for them, at the anchor they need. The selection bubble listed the
whole section, so a table selection showed a second and larger copy of that menu a few pixels
above the one the handles already own. `resolveSelectionTableActions` is the rule. A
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

**One wrapper, not one per kind of row.** The palette trigger and the ordinary button sit inside
the same `TipWrap`, fed from the same row, so a disabled palette row and a disabled button say the
same thing the same way. `copied` is a field of the row and is computed only for an action whose
`copies` flag is set.

**The row and the open gate read one list.** `bubbleRowActions(type, menus, readonly, inCodeBlock,
tableMenu)` in `menu-resolve.ts` returns the actions: `bubble-view.svelte.ts` builds the rows from them, and
an empty list means the store refuses to open and `view.visible` closes a bubble whose config
just emptied. A host can empty `menus.text.edit` between opens or while a bubble is up.

The two booleans are the CALLER's because only the view state can subscribe to `caretTick`
(`isActive('codeBlock')` is a read, not a reactive edge). The store reads `inCodeBlock`
imperatively through `isNodeActive`, which also absorbs the throw a destroyed instance raises.

**The on-request table bubble renders the table group ONLY**. The collapsed-caret-in-an-empty-merged-cell target that used to share this arm is gone:
its job (making the split pointer-reachable) is the cell handle's now. See
[editor-tables.md](editor-tables.md#merge-and-split).

**Inside a code block the text row is the copy actions and nothing else.** A `codeBlock`
holds no marks and no link, so Bold/Italic/… would be dead controls there and
`bubbleLink` would write a mark the node cannot hold. `resolveCodeBlockSelectionActions`
is the ONE filtered list, which `bubbleRowActions` returns there.

## The bubble's role is a KEY, not an attribute rewrite

The shared shell's role is the SURFACE's: an action row is a `toolbar`, a form is a
`dialog`, and so is the link card. A `role` rewritten in place on an element already in the
accessibility tree is one browsers are free to ignore, while `aria-orientation` and the keydown
axis (both derived from it) would move at once. So the shell is wrapped in `{#key view.isDialog}`:
the element is re-created when the role changes, and the three are never out of step. Switching
between two surfaces of the SAME role (the card and the link form) does not remount.

## The focus latch is released with the view

The bubble view's teardown is the one place that sees a bubble going away WITHOUT a
close — `menus` is a live host prop, so `enabled = false` while the link form is open
unmounts the component with the latch still `true`, and the next close then takes
`refocusIfSlotFree`'s reclaim and yanks the caret into a host control the user just
clicked. It sets `bubble.focused` to `false`, the same field its `onfocus` and `onfocusout` write.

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

`ContextBubble` wraps `BubbleShell` in `{#key view.isDialog}`, because a `role`
swapped in place on a node already in the a11y tree is one browsers may ignore.
That remount replaces the subtree that may hold focus, and a removed focused node
does not reliably fire `focusout` — so the latch is released at the same boundary,
in an `$effect` of `bubble-view.svelte.ts` keyed on `isDialog` whose cleanup
sets `bubble.focused = false`. Without it, a surface swap with focus on a row button left
`bubble.focused` set, and the next close took `refocusIfSlotFree` and pulled the
caret out of whatever the user had clicked. The same cleanup runs
at teardown, so the latch has one release and not two.

## The bubble is mounted per OPEN, and that is a decision

`Editor.svelte` renders `ContextBubble` behind `{#if bubbleOpen}`, so each selection that opens
the bubble constructs its stores: `createViewportWatch` (a `window` `resize` listener plus the
visual-viewport pair), a rAF
coalescer and the copy-flash timer. Teardown releases all three, so nothing leaks; the cost is a
handful of listener add/removes per open, paid against the tiptap transaction that opened the
bubble in the first place. Rendering the component unconditionally was considered and rejected:
its `{#key view.isDialog}` remount, focus latch, `observeSize` and the `bubble.el` adoption
all assume a live surface, and a permanently mounted, permanently surface-less shell is a new
state for each of them. Accepted, not overlooked.
