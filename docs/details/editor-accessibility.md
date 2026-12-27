# Editor accessibility conventions

`components/a11y.dom.test.ts` is the mechanical half of this file. Read it before adding an
ARIA attribute: it will tell you which of the rules below your change is about to break.

## Popup roles are not uniform, on purpose

The container is `role="dialog"` when it holds form fields or freeform content (find bar,
palettes, table grid, the link form) and `role="menu"` + `menuitemradio`/`aria-checked` when
it is a pure single-select command list (dropdowns; focus is always visible via
`:focus-visible` + `.is-on`).

The find bar focuses its input on every open via `find.afterOpened`, unlike other panels
which focus only on keyboard open — a find bar without focus is useless.

`menuPanelRole(itemCount)` in `panel.svelte.ts` owns the question (a `.ts` module, because a
runtime import of a `.svelte` file's exports is not a supported Svelte 5 shape). When adding
a popup, pick by content, not by consistency.

## The always-mounted live region

Dynamic result counts (find's `ed-count`, the slash popup's status, the table-size picker's
hover region, `Editor.svelte`'s load status, `MenuPanel`'s empty state) sit in a single
always-mounted `aria-live="polite"` + `aria-atomic` region. **A span re-mounted per
keystroke is announced unreliably**, and a region and its text mounting in the same frame
announce **nothing** — not unreliably, which is the failure this rule normally describes, but
not at all.

So the region is always mounted and only its BODY is conditional — the shape
`components/LiveRegion.svelte` exists to make unrepresentable.

The find bar shows "1/3" (`.ed-count`, `aria-hidden`) and announces "1 of 3" from a region
beside it, since a screen reader reads the slash form as a fraction or a slash.

**The blank-then-write repaint is one implementation.** A live region speaks a text CHANGE, so
saying the same sentence twice means emptying the region for one task first. That choreography (a
`''` write followed by a 0 ms timer) lived in `state/panel.svelte.ts` and
`state/context-menu.svelte.ts` separately; it is now `createLiveMessage()` in
`state/live-message.svelte.ts`, whose own latch refuses a write after teardown and whose
`destroy()` blanks the region. The upload status row keeps a third repaint because it is a payload
envelope (`{ message, kind }`) with a focus-policy guard rather than a message. `Editor.svelte`'s load status
and `MenuPanel`'s empty state were both `role="status"` elements sitting INSIDE the `{#if}`
that renders their text; a screen-reader user got no "Loading editor…" on a cold tiptap chunk
load, and a block-type or align menu configured with zero items opened as a silently-labelled
dialog.

**A live region announces TEXT, and the controls beside it are not text.** The upload
status row mounted its `role="alert"` region on the ROW — the element that also holds the
Cancel / Retry / Dismiss buttons. An `aria-atomic="true"` region reads out its whole
content, so the row announced "Image upload failed. Cancel Retry Dismiss" and the user could
not tell which words were the message and which were the controls.

The role rides on the MESSAGE alone now — a span of its own, a sibling of the buttons — and
the row is an ordinary container. `Editor.svelte`'s load-failure announcement takes the
sibling rule one step further: its `role="alert"` is an always-mounted `ed-sr-only` span
whose body is conditional, because a failure can arrive after mount (a retry) and a span
inserted in the same frame as its text announces nothing. The visible row keeps the message
as plain text and stays an ordinary container. This is the same rule the popup states for itself ("the
live region is a SIBLING of the panel, not a child of it"), and the same one the module
states for every dispatch surface that can decline: a surface that reports says so, and
says it in words.

**An always-mounted region does not save a surface that publishes a value it has not got yet.**
The slash palette's region is always mounted and its message is derived from `items.length` —
which meant the guarantee was met and the outcome still wrong. `@tiptap/suggestion` fills
`props.items` only after its async fetch resolves (`minQueryLength` defaults to 0), so the
lifecycle for one keystroke is `onStart(items: [], loading: true)` → `onUpdate(items: real,
loading: false)` one microtask later. The popup mounted on the first call, so the region
announced **"No matching commands — press Esc to dismiss"** for a palette with thirteen
matches, then announced the real count a moment later: two announcements per keystroke, the
first one false. The empty frame reaches the DOM rather than being coalesced away, because
Svelte flushes on a real `queueMicrotask` and the suggestion continuation's microtask is queued
after that flush.

The same held for every later keystroke, on the mounted list: `onUpdate` now writes nothing while
`loading`.

So `mountPopup` is deferred until a lifecycle call arrives with `!loading` — the exact question
rather than a heuristic, since `!loading` is also true for a genuinely empty result, where
`.sc-empty` is the correct thing to paint. The mount lives in one function called from both
hooks, so "both call sites are gated" is a fact about the file rather than two guards that can
drift. See [details/editor-audit-lessons.md](editor-audit-lessons.md) on fences whose reader
cannot construct the consequence.

**A region that mounts WITH its text announces nothing, and that is the other half.** `.sc-empty`
is `aria-hidden` so the sentence is not in the tree twice, which leaves the always-mounted region
as the only accessible copy — and the region is created in the same frame as the popup, with the
sentence derived from `items.length === 0`. A popup whose FIRST settled result is empty (an empty
host catalog, a query matching nothing at open) therefore said nothing at all: the region was
inserted full, and `aria-hidden` removed the visible copy. `SlashCommandList`'s `emptyReady`
withholds the empty sentence for one task, so the region mounts blank and the write is a change;
a list that renders at all opens it immediately, so a later transition to empty announces exactly
as before. Not a `role="status"` on the visible div — that is the mount-per-keystroke failure
above.

### `LiveRegion` is the shape, and its `srOnly` prop is a VISUAL switch

`components/LiveRegion.svelte` is where the rule above becomes unrepresentable: the node is
always mounted and only its BODY is conditional, so a caller renders
`<LiveRegion message={count} />` unconditionally and lets `message` go empty. Five identical
correct sites are five chances to lose the `aria-atomic`, and the shared `class` is what makes
`components/a11y.dom.test.ts`'s class fence cover all five at once.

**`srOnly={false}` MEANS "not hidden by this component", and that is NOT the same claim as
"visible".** The prop is a boolean rather than a `className` composition because `ed-sr-only` is
a VISUAL contract (the clip-rect technique) and a caller must not be able to drop it by editing
a class string — but it does not say what else might hide the region. The only caller that uses
it, the slash popup's `.sc-live`, is hidden by a stylesheet selector on its PARENT WRAPPER
(`.sc-pop-wrap .sc-live` in `tokens.css`), so the region stays a keystroke-announcing live
region while reading as visually hidden.

**That coupling is fragile and LOAD-BEARING.** `tokens.css` says outright that anyone
"simplifying" the selector to a bare `.sc-live` would silently un-hide a region that announces
every keystroke of the slash query, and the prop is half of that hazard: a caller who passes
`srOnly={false}` to mean "visible" gets a region that announces on every keystroke with nothing
on screen to show for it. Ask what hides it before passing `false`.

**`aria-live="polite"` is a literal rather than a `role="status"` parameter.** `role="status"` is
`polite` with `aria-atomic="true"` implied, and both of those are what this component already
sets, so the explicit attributes say what a reader — and a screen reader's announcement cadence —
actually depends on. A caller that needs `role="alert"` for an assertive interruption wants a
DIFFERENT component, and `Editor.svelte`'s load-failure announcement is its own always-mounted
`ed-sr-only` span rather than a `<LiveRegion>`.

The popup's own rules — the catalog, the filter, the keyboard contract and the unavailable
row — are in [editor-slash-commands.md](editor-slash-commands.md).

### The inventory: several regions, one per channel, and the limit that comes with it

One edit-mode editor mounts SIX always-mounted regions in `Editor.svelte` — four
`<LiveRegion>`s (the panel family, the bubble, the table band, the Markdown paste offer) plus the loading
`role="status"` and the load-failure `role="alert"` — and `ImageStatusRow` adds its own
`role="status"`/`role="alert"` pair. That count is deliberate: each channel's sentence is
ticketed by its own `createLiveMessage()`, so one surface's announcement cannot retire
another's, which a single merged region could (the newest write blanks the region for a
task and the older sentence never speaks).

What the split does NOT fix is the screen reader's queue: polite regions are serialised, so
two channels announcing in the same frame speak one after the other, and a long sentence on
one channel delays the other. The two `role="alert"` regions are assertive and can interrupt
each other. Keep the per-channel split — merging would trade a rare ordering artefact for a
lost announcement — and add a new announcement to an existing region only when it has no
channel of its own.

## Every control in a form's action row binds the Escape handler it was handed

`FormShell` passes `onEscape` into BOTH snippets rather than each button binding it again, and
`FormShell.svelte`'s `actions` docstring calls the attribute **load-bearing**: Escape on a control
inside a bubble reaches the bubble's own keydown, whose `isTypingTarget` guard does not cover a
button — so a button without the handler turns "dismiss the form" into "dismiss the whole selection
bubble AND reclaim the caret".

`LinkForm`'s **"Open link"** icon button did not have it. Cancel, Remove link and Apply all did,
and the a11y fence was green: the test that covers this (`ContextBubble.dom.test.ts`'s "Escape on a form
button closes only the form") drives the **submit** button, which is the one the docstring names as
the one that mattered when it was written. It was reachable exactly when the URL is valid — i.e.
the user tested the link and pressed Escape to back out, which is the path the control exists to
serve. The fence now drives the LAST enabled control in the row rather than a named one, so a
control added to the row later is covered without being added to the test.

## `FormShell`'s skeleton, and what it deliberately leaves to each form

`FormShell.svelte` is the skeleton both of the module's inline forms share: a `novalidate` form
with a `preventDefault` submit, a per-control `escapeToClose`, a `role="alert"` error paragraph
wired to an id the invalid control points `aria-describedby` at, a `.ed-form-row` holding the
action row, and an `ed-sr-only` label per field paired with an `aria-label` that is the pre-mount
fallback for when the id does not exist yet.

**Three things stay with the form that owns them, and the submit handler is the one that
genuinely differs.** `LinkForm` may fail to apply and must keep the form open with an inline
error; `ImageForm` writes one attribute and closes. Collapsing that into a prop would mean a
discriminated-union return, which is a worse shape than the duplication it removes. The labels and
the field ids belong to the form that knows what its fields are MEANT to be, and the error id is
passed in for the same reason: `aria-describedby` on a field and the `id` on the paragraph cannot
come from two `createFormIds` calls.

**The error paragraph is the schedule exception, and it is a consequence of a press.** It mounts
WITH its message, which is safe here for a reason worth keeping: the announcement and the action
belong to the same interaction. The always-mounted rule exists for regions whose content arrives
on someone ELSE's schedule — a keystroke, a scroll frame — not for one the user just triggered.
`FindPanel`'s pattern error is the SAME exception, not a counter-example: it is its own
`role="alert"` paragraph, which also mounts with its message.

## A palette with no checked row says "not selected" about a selection that exists

The palette's swatches are `role="menuitemradio"` in a `role="menu"` (see
§"A swatch pick DISMISSES the surface"), and the current colour is the checked one. A RETIRED hex — one the palette no longer carries, or one a document
brought with it — matched no swatch, so every swatch reported `aria-checked="false"` while a
colour really was applied to the text: a screen-reader user was told "not selected" about a
selection that existed.

The fallback that covered the keyboard path — the FIRST swatch taking the tab stop — fixed
the tab stop and not the announcement, and it also put the "on" highlight on a swatch that was
not the applied colour. So the applied colour is rendered as a swatch of its own: it is then
the checked row, the tab stop, and the one the menu announces. Its name falls back to the
hex, which is the same answer the component already gives a colour it has no name for.

## A swatch pick DISMISSES the surface, so the rows are `menuitemradio`s, not radios

A `radiogroup` promises a group that STAYS and a selection that persists; picking a swatch
here applies a colour and CLOSES the panel (`makePalette`'s `pick`), which is the `menu`
model `MenuPanel` already implements. `role="radio"` inside `role="radiogroup"` therefore
told a screen-reader user they were in a persistent radio group that then vanished under
them on the first press.

The repair is the role pair only: `menu` + `menuitemradio`, still carrying `aria-checked`,
still one roving tab stop, still the same `.ed-sw` / `.ed-clear` classes the roving selector
and `focusPanelOnOpen` key on — so the keyboard contract documented in
`editor-keyboard.md` is unchanged.

## A derived boolean must not depend on a user-facing STRING

`FindPanel`'s counter rendered `countLabel` and computed `countIsMiss` from `countLabel === 'No
results'`. The intent was to remove a coupling — two deriveds of one question that had disagreed —
and it reintroduced a worse one: a user-facing English string was load-bearing for a CSS class.
Rewording the counter, adding an ellipsis, or a host localising it silently drops the `.ed-miss`
styling with no compile error and no test failure, and it did so invisibly because the `ed-count`
span is EMPTY in both styling states today. There is a `countState` (`hits` / `miss` / `idle` /
`error`) now, and both the label and the class are rendered from it — the shared definition,
rather than one string read twice.

## The rule has exceptions, and they are about the SCHEDULE, not the surface.** Several

elements mount _with_ their message: the `FormShell` error paragraph, the find bar's
pattern-error paragraph and replace-all outcome, `ImageStatusRow`, and `Editor.svelte`'s
load-failure div. Each is a consequence of a press the user just made (or a load that just
failed), so the announcement and the action belong to the same interaction. The rule exists
for `aria-live="polite"` regions whose text arrives on someone ELSE's schedule — a keystroke,
a scroll frame, a caret move. The question a new region has to answer is **who scheduled the
text**.

### Whether a region may be a `<LiveRegion>` is decided by its ANCESTRY, not by its content

`LiveRegion`'s own docstring records the two reasons it is not universal, and both are
placement rather than semantics:

- **A panel that owns a region cannot be a `role="menu"` child, and cannot be announced at
  all when it opens empty.** Both halves are answered by NOT giving the panel a region:
  `MenuPanel` renders none, and announces through `panel.announce`, whose single reader is the
  always-mounted region `Editor.svelte` renders. Inside the menu, a region would be an illegal
  direct child; mounted with the panel, it and its text would enter the tree in the same frame
  for an empty catalog opened by KEYBOARD — the case the rule is most often cited for.

  The channel is the panel store's (`state/panel.svelte.ts`), so a panel state can announce
  without owning markup, and the `''`-then-message pair is what lets the same sentence speak
  twice. `a11y.dom.test.ts` fences the shape — `MenuPanel` keeps no region, the shell renders the
  channel — and `MenuPanel.svelte.dom.test.ts` fences the effect, asserting `panel.announce` is
  called with the empty-state sentence. The effect is gated on the SLOT
  (`panel.openMenu === menuId`), not latched per mount: the region outlives the panel, so a
  sentence queued by a panel that has since been DISPLACED would otherwise be spoken for its
  replacement.

  **The gate is not the whole mechanism.** `announce` blanks and then writes on a `0`-tick
  repaint, and re-running the effect does not cancel it — so a catalog that fills inside that
  window still said "No options" over a menu that was no longer empty. `announce` therefore
  RETURNS a retire, and the effect returns it as its cleanup: a sentence that stopped being true
  before it spoke is dropped. The retire is scoped by ticket, because the channel is shared — a
  retire that ran after another surface had announced would cancel THAT sentence, and one that
  ran after its own had spoken would be reaching for a region it no longer owns.

  **The empty state's own text is NOT `aria-hidden`, and that is the half the region cannot
  cover.** With the text hidden, the opened-empty case was a labelled `role="dialog"` with no
  readable content at all; exposing it costs nothing, because the element is not a live region,
  so its appearance announces nothing on its own and cannot double up with the region's message
  on the swap. It is heard when the reader NAVIGATES to the panel, which is the only thing
  available there — not on open. Both directions are fenced: `MenuPanel.svelte.dom.test.ts` asserts
  the text is exposed and that the swap still announces from the region.

- **`ImageStatusRow`'s announcements are hand-written `role="status"` / `role="alert"`
  spans**, not a `<LiveRegion>`, and that is a distinction rather than an inconsistency: a
  semantic ROLE is what a screen reader keys its announcement cadence off, so the two
  spellings are not interchangeable and `a11y.dom.test.ts` pins them apart.

  **They are always mounted, ONE PER URGENCY, outside the `{#if message}` that
  gates the visible row.** That placement is the whole fix: the row mounts with its message,
  and while `role="alert"` insertion is generally still announced, the success arm's
  `role="status"` commonly is not — so "Image inserted." and the batch summaries were the
  messages most likely never spoken. Two regions rather than one keyed on the kind, because a
  keyed region re-mounts WITH its message when the kind flips; here the wrong-urgency region
  is simply empty, so `role` never mutates in place and the visible text carries no role at
  all (nothing is announced twice). The split is by URGENCY, not by "not success": only the
  store's `error` kind reaches `role="alert"`, while `success` and `notice` — the cancel row —
  share the polite region, because a notice is something the user asked for and must not
  interrupt. `ImageStatusRow.dom.test.ts` pins the regions existing before any message and pins
  the notice arm, and `a11y.dom.test.ts` pins that they sit above the gate.

- **A GESTURE that carries its meaning in paint gets a sentence.** The table band's drag is the
  case: `is-drop` and `is-dragging` are classes on a div and a button, so a screen-reader user
  could start a reorder and had no way to steer it or to learn where it was aimed — the outcome
  was announced (`bandMovedMessage`), the aim was not. `move` (in `state/band-drag.svelte.ts`) now announces
  `bandDropTargetMessage(side, index)` whenever the destination band changes, which is the same
  debounce the region wants (one sentence per band crossed, silence inside one) expressed as a
  compare against the previous target rather than as a timer. The keyboard path does not depend
  on it — the four `moveRow*`/`moveColumn*` band actions are the accessible route — so this is the
  gesture's channel, not its substitute.

`Editor.svelte`'s load-status `role="status"` row and its always-mounted load-failure
`role="alert"` span are likewise deliberately NOT `<LiveRegion>`.

### Keep selection state out of an `aria-atomic` region

The slash popup's live region carried `state.uploading` alongside the selected row, and since
every arrow press deliberately SKIPS the uploading row, the pair read aloud as "Uploading
image… Divider, 1 of 13" on every arrow press and every keystroke. The message belongs to the
row, and it is carried there, where it already is visually: the UPLOADING row's
`aria-describedby` resolves its own description span, which is what makes a visually-present
`<span>` inside a `<button>` part of that button's accessible description at all.

**Every** row resolves its description span, and every row names itself with `aria-label` — ONE rule
with two halves. `role="menuitem"` on a `<button>` takes its name from its contents, so the
description sat inside the name as well as being the described-by target: spoken twice. The fix is
the pairing, not hiding the span. An explicit `aria-label` (the row's title) REPLACES
name-from-content, so the description is announced once, as the description. Hiding the span on
ordinary rows — what this doc used to describe — took the description out of the accessible tree
altogether and left the title as the only thing a screen-reader user heard. Both halves of the
pairing are fenced in `SlashCommandList.dom.test.ts`.

## Every dispatch surface that can decline says so, or says nothing at all

`ContextBubble#runBubbleAction` announces a failed action ("Could not copy" / "Action could not be
completed"), gated on `stillOnTarget()` so a rejection that lands after the bubble moved on is not
heard against a selection the user never acted on. The table-handle band arm is the one dispatch
path that could not reach that ladder: it returns before the shared `settleActionResult` exists, so
it had a DEV-only `console.warn` and nothing else. Since `bandCommand(...) === false` is that
path's **documented normal answer** for a stale band, the consequence was a production user pressing
a row action on a table deleted underneath them and getting a bubble that silently vanished — and
the teardown, which does run, made it look deliberate.

`TableHandles` now takes an `announce` CALLBACK (not the `bubble` store: the one thing this surface
needs from it is the ability to say something) and uses `ContextBubble`'s own user-facing string, so
the two surfaces cannot each invent a phrasing for one failure. That callback is the BAND's own
channel (`shell.announceBand`, read by a third always-mounted `LiveRegion`), not the bubble's: a drop
target and a copy confirmation share neither subject nor timing, so one region would let either
retire the other's sentence — the argument that gave the panel family a channel of its own.

**A move DECLINED BY THE EDGE says so too.** `moveByKeyboard` returns before `commitDrop`
when `bandCount` says the band is already first or last, so the sentence has to be made there:
`bandEdgeMessage(side, 'start' | 'end')`. The pointer gesture cannot reach that state
(`dropTargetIndex` clamps inside the table), which is why the keyboard edge was the one band
outcome with no spoken result at all.

**A COMMITTED action says so too, and a drag needed it most.** `commitDrop` announces
`bandMovedMessage(side)` on success, not only `ACTION_FAILED_MESSAGE` on refusal: a row that
changed place is a visual outcome, and the pointer-only gesture had no keyboard sibling or spoken
result at all. The sentence names the AXIS rather than the indices, so it cannot introduce a second
numbering convention beside the handle labels. The DEV-diagnostic
`contextActionFailedMessage` stays in the console, where it belongs. The generalisable form: **a
declining branch is a user-facing outcome, and a log is a developer-facing one** — a path whose
documented answer is "this is normal" is exactly the path where nobody is watching the console.

## A DEV-only log is not a substitute for a DEV-only fence

The band decline was also the one place in the module where a failure had no fence at all, because
`surface.dom.test.ts`'s latch walk and `defer.dom.test.ts`'s logging walk both key on the _shape_ of a
`$state` writer and a `console` call, and this branch had neither. The test now asserts both halves
together — the teardown ran AND `announce` received the string — because either alone is satisfied
by code that has the other defect.

## `role="none"` exists for the wrapper between a group and its members

`Swatches.svelte`'s swatch container owned fourteen `role="radio"` buttons and the `.ed-clear`
radio through a plain `<div class="ed-pal-grid">`. A `radiogroup` (now a `menu`) owns `radio`
(or nested groups; `menuitemradio` for the menu), and a generic element between them is what
`role="none"` is for. Browsers
resolve it by descending so the practical AT impact was small — but every individual role was
correct, which is why `a11y.dom.test.ts` (which pins roles, names and tip pairings) could not see it.
**A fence that asserts each role is right is not a fence that the roles are correctly NESTED.**

Three sites have now needed it, and two of them were the _same_ wrapper in the _same_ component:

| Site                            | Wrapper                    | Repair                               |
| ------------------------------- | -------------------------- | ------------------------------------ |
| `Swatches.svelte`               | `.ed-pal-grid`             | `role="none"` (the original finding) |
| `ContextBubble.svelte`'s row    | `.ed-row`                  | `role="none"`                        |
| `TipWrap.svelte`'s two wrappers | `.ed-tbc`, `.ed-tbc-inner` | `role="none"` **when enabled**       |

`TipWrap` is the one worth arguing for, because it is the shared component and therefore
every control in the module. In its **enabled** state it is a passthrough — the inner button
owns the semantics, the span exists only to anchor the tip — and it shipped as
`toolbar → ed-tbc → ed-tbc-inner → button`, two unnamed boxes in the path. In its **disabled**
state the outer span _is_ the control (a focusable, named, unavailable button) and takes
`role="button"` instead, so `role` is computed rather than static. The inner wrapper's role is
`undefined` in the disabled state, because there it is `aria-hidden="true"` and out of the
tree anyway — and `role="none"` does not support `aria-hidden`, which Svelte's compiler
correctly warns about.

`.ed-tbc-inner` is already `display: contents`, so it contributes no box in CSS; saying so in
ARIA as well is what keeps the CSS-only reader and the tree reader from disagreeing.

`ContextBubble` and `TableHandles` render the **same** `BubbleButton`s through the **same**
`BubbleShell`, and disagreed on this — which is the cost of a component extracted to unify two
surfaces and then not held to the property it was extracted for.

**The fence is `testing/a11y-nesting.ts`, and it reads the RENDERED tree.** A source reader would
see neither a `role` arriving from a prop nor one written by `setAttribute` in a `.ts` file, and
the property is about the DOM that ships. It lives in `testing/`, outside `*.test.ts` (the
`testing/fence-blank.ts` precedent) because both `ContextBubble.dom.test.ts` and
`TableHandles.dom.test.ts` ask it about trees only they can mount — and a copy per file is a reader
that will disagree between copies.

Two things it deliberately does NOT do, both learned the hard way here:

- **Only an UNNAMED box is the defect.** An element carrying any real role is a legitimate
  labelled bridge — `role="group"` between a toolbar and its buttons is exactly what a group is
  FOR — so the reader must not report it. A first version flagged everything that was not
  `none`/`presentation` and failed on correct code, which is §12: a reader that fires on correct
  code is grounds for distrusting the next one.
- **It asserts `[]`, and `[]` is also the answer for a tree with no composite at all.** So
  every caller pairs it with a non-vacuity probe, and the reader ships its own evidence: the
  mutation that must fail it, the repaired shape that must satisfy it, and a real mounted
  component so it is not exercised only on `innerHTML`.

## A control band needs a name, not just names on its controls

`TableHandles` used to render its row/column handles as two sibling
`<button aria-label="Row 2 actions">`s and nothing else. Every name was correct, which is
exactly why no fence saw it: `a11y.dom.test.ts` pins roles, names and tip pairings per control,
and the missing fact was one level UP — what the controls belong to. `Editor.svelte` rendered
that overlay BEFORE the document host, so in reading order a screen-reader user met "Row 2
actions" / "Column 1 actions" with no table in sight — and because tab order follows the DOM,
a keyboard user's first stops were the band's buttons, ahead of the article.

The repair has two halves. `role="group" aria-label="Table controls"` around the handles says
what they belong to (the bubble stays outside it — it is its own named surface with its own
keyboard contract), and the overlay moved AFTER the document host so the band is the last thing
in tab and reading order instead of the first: each handle is `position: fixed`, so the move
costs no layout and no paint order, but it does stop the band from preceding the content it
acts on. Two alternatives to the GROUP were
wrong: an unnamed wrapper, which the naming fence in `testing/a11y-nesting.ts` is right to flag,
and `role="none"`, which deletes the only context the element was added for.

The band also had no keyboard way to REORDER: the drag was the only path to `moveBandTo`. Each
handle now takes `Alt+Arrow` along its own axis (`aria-keyshortcuts` names the pair), dispatches
the drag's command and announces the drag's own sentences, so the capability is no longer
pointer-only. See [editor-tables.md](editor-tables.md#moving-a-band).

### The band's instruction is a DESCRIPTION, not a name

Alt+Arrow reorder is the only pointer-free way to move a row or column, and a
handle's name (`Row 2 actions`) says nothing about it. A name is an identity, not
an instruction: appending "Alt+Arrow to move" to it would break the
Label-in-Name match voice control relies on, and it would make the name change
with the gesture set. The band's `role="group"` therefore carries an
`aria-describedby` pointing at one `.ed-sr-only` sentence
(`TABLE_BAND_INSTRUCTION`), so the gesture is announced once on entering the band
while the names stay stable.

## Hover announcements are separated from focus announcements by event

The table-size picker gives every cell an `aria-label` of "Insert 3 by 4 table" and mounts
no live region on its FOCUS path, because the cell's own label speaks when focus lands — a
region saying the same sentence would make every arrow press speak twice. The one region it
does mount is written from `onmouseenter` only, and only when the primary pointer can hover
(`(hover: hover) and (pointer: fine)`): touch exploration synthesizes `mouseenter`, so an
ungated region repeats the cell's own name under a screen-reader user's finger. See
[editor-tables.md](editor-tables.md#the-size-grid).

The region is CLEARED when the pointer leaves the grid, and the clearing is what makes re-entry
speak. `announceHover` compares against the string the region already holds (an equal write would
invalidate the region for nothing, and the pointer re-enters the same cell constantly), so without
the clear, leaving and coming back to the same cell wrote an equal message and announced nothing —
while the region still described a cell the pointer had left. Bound to the container's
`mouseleave`, which does not bubble, so it fires on the exit and never on a move between cells.

## `role="menu"` containers hold exactly ONE tab stop

`MenuPanel` roves (`-1` on every row, `0` on the active one). It has to: the panel's keydown
dismisses on Tab WITHOUT `preventDefault`, so a container full of tab stops is one the browser
is computing a Tab-out of while Svelte tears it down in the same keydown. The code-language
menu and the slash palette keep EVERY row at `-1` for the same reason — their selection is
tracked with `.is-on` plus the live region, and Tab never lands inside the popup at all.

**A panel whose `activeKey` is not in the list focuses its FIRST row, not nothing.** The
focus selector (`PanelShell`'s `focusSelector`) names the row to focus on a keyboard open,
and "no row matches the active key" used to mean no focus at all — which left focus on the
trigger, OUTSIDE the element that handles the panel's keys: the menu was open and neither
Escape, the arrows nor Home/End reached it, and Tab is a dismissal. A first row is not a
claim about which row is current: no row is `aria-checked` and none is a tab stop, so the
roving tabindex still says nothing is selected; the row is only where focus starts.
`MenuPanel.svelte.dom.test.ts` covers it.

## The trigger's `aria-haspopup` and the panel's `role` are ONE fact

A trigger deciding from a NAME list (`name !== 'blockType' && name !==
'align'`) has no access to the items, while `MenuPanel` decides from its DATA — so
a zero-item command list promised `aria-haspopup="menu"` over a `role="dialog"`, exactly the
silently-labelled popup the empty state was fixed for. The toolbar's shared `toolDropdown`
snippet now takes `haspopup` as a parameter so each caller states the panel it opens, and the
toolbar passes it as a parameter rather than a list.

`a11y.dom.test.ts` fences the rule, and **the fence's narrowness IS the rule**: a LITERAL
`aria-haspopup` is fine, because only a value COMPUTED in the markup can be a second source of
truth. The literals go through a register with a length assertion — a hand-typed list with no
floor drifts by omission, and the list is the whole fence. The one literal whose correctness is
a claim about ANOTHER element (the code-language trigger promising `listbox` over a list that
renders `listbox`) is fenced by reading both values out of the source, because two literals
typed the same is exactly how that pair rots.

`components/PanelTrigger.svelte` implements the four-part contract once:
`use:panel.triggerAction` + `aria-expanded` + `panel.toggleMenu` + `aria-haspopup`. Its
`class` is a parameter, because a trigger that steals `.ed-cmb` / `.ed-linkcard-act` / `.ed-tbc`
is styled as an action button as a side effect of being keyboard-reachable.

## `aria-controls` is wired through one pair

Every `PanelShell` trigger gets `aria-controls` + `aria-expanded`, wired centrally in the shell
rather than per trigger family: `PanelShell` allocates the panel's instance-scoped id and an
effect points the opening trigger's `aria-controls` at it (an effect, not a read at mount,
because the id is allocated in `onMount` and does not exist on the first render). The code-
language menu sets and removes the pair itself, and the table handles wire the same pair onto
the bubble they open.

**`aria-haspopup` is deliberately absent on a `toolbar` popup.** The table handle advertises its
bubble with `aria-expanded` + `aria-controls` only, because the bubble is a `role="toolbar"` and
`aria-haspopup` has no `toolbar` value — `dialog` (the value the panels use) would promise a role
the surface does not render, which is the rule `PanelTrigger`'s `haspopup` parameter exists to keep.
A toolbar popup is the one case where the pair without `haspopup` is the honest announcement, and
`TableHandles.dom.test.ts` pins the absence so it is not "fixed" back.

**The pair is `setAriaControls(trigger, id)` (`menu-dom.ts`), which returns the release** — one
implementation for all four wiring sites, because the RELEASE half is where the rule lives and
four hand-written copies of it is four chances to get the ownership check subtly wrong. The
ownership check is the point: a displaced panel tearing down asynchronously must not strip the
value its replacement just wrote, and — the case that motivated the helper — the table handles'
document-capture pointerdown deliberately ignores a press on `.tbl-handle`, so clicking the row
handle and then the column handle never closes the bubble in between. Assigning the trigger
field directly stranded the row handle's token forever, pointing at an id no longer in the DOM.
`setAriaControls` removes the token only when the id still matches. It also let `TableHandles`
drop its `openTriggerEl` field entirely: the handle closes over the trigger, so the release is
the only state that was ever needed.

## `aria-pressed` needs a visible class

**An `aria-pressed` a sighted user cannot see is half an implementation.** The module expresses
every on/off state as a `class:is-on`, and no stylesheet rule keys off `aria-pressed` /
`aria-checked` at all — so a button that sets the attribute without the class announces its
state only to AT. The bubble's mark toggles (bold/italic/strike/code) did exactly that: select
bold text and the bubble's Bold button was pixel-identical to its neighbours while a screen
reader announced "Bold, toggle button, pressed". Its two header toggles went further and
rendered with no state at all.

The mirror now has exactly three owners — `components/TipWrap.svelte`,
`components/IconToggle.svelte` and `components/BubbleButton.svelte` — and `a11y.dom.test.ts`
pins that set, so a fourth hand-rolled `class:is-on` is a finding rather than a variation.
The controls that moved onto them are the table-handle bubble's `bubbleButton` snippet
(onto `BubbleButton`) and the find bar's replace-fold chevron (onto `IconToggle`). The
palette's "None" swatch was fixed the other way: it keeps its hand-written
`aria-checked` + `class:is-on` in `Swatches.svelte`, and what it lacked was a
`.ed-clear.is-on` rule.

`a11y.dom.test.ts` enforces both halves mechanically — every `<button>` with an
`aria-pressed`/`aria-checked` binding must render `class:is-on` in the same tag, every toggle
class the module uses must have a matching `.is-on` rule, and the premise (no rule keys off the
ARIA attribute) is asserted too, so the day that changes is the day the fence needs rethinking
rather than extending. Three properties of that fence are load-bearing: the toggle-class list is
**derived from the markup** rather than typed out; the rule check requires a non-empty body,
because an emptied rule styles as little as no rule; and the class-existence check tests a class
**boundary** rather than `includes`.

**The class must also be seen.** The `is-on` fill is one step off the bar it sits on (identical in
dark), so the pressed toolbar and bubble buttons carry an inset ring in `--ed-ctl-border`, which
`tokens-contrast.test.ts` holds at 3:1 against both surfaces (WCAG 1.4.11).

**In forced colors a pressed control is filled with `Highlight`, and a selected swatch wears a
thick border.** The outline there is the focus ring: used for "pressed" too, a pressed button
looked the same focused or not (WCAG 2.4.7).

**A selected image wears the focus ring.** A node selection has no caret, so arrowing onto an
image showed nothing, and the context-menu key that opens its actions had no visible target.

**The slash menu's selected row is ringed the same way.** The arrows move it and Enter runs it,
and its fill is one step off the popup's own colour.

## `IconToggle` is a shared component with a DELIBERATE boundary

`IconToggle.svelte` is a tip-wrapped icon button that carries a pressed state, and it exists
because the toolbar's `toolButton` and the find bar's `findToggle` are the same contract in two
shapes — a `TipWrap` proxy, a button whose class flips on the pressed state, `aria-pressed` on
BOTH, and a `kbd` chip derived from the same row that produced the label. One surface learning a
rule and the other being left to remember it is the module's recurring shape, so the find bar's
half lives in a shared component rather than a patch, and a THIRD toggle surface cannot arrive
already-missing it.

**The class is a PARAMETER, because the two callers style their buttons differently.** The
toolbar's are square icon buttons (`.ed-tbb`) and the find bar's are wide toggles (`.ed-ftgl`),
and both classes carry their own `:hover`, `.is-on` and `:focus-visible` rules, including the
forced-colors fallbacks. The shared half is everything else: the proxy, the pressed mirror, the
single source for the label, and the "reason in the tip" rule.

**The toolbar's disabled controls used to withhold the reason.** Undo, Redo and Remove-image
rendered through `TipWrap`'s proxy with no description, so the proxy's tip restated the name and a
screen-reader user heard "unavailable" with nothing about what would make it available — the dead
end the find bar had already solved with `FIND_STEP_*_REASON`. `IconToggle`'s `reason` prop is that
same channel (tip + `aria-description`), and `Toolbar` now passes a sentence per control
(`TOOLBAR_*_UNAVAILABLE_REASON`), never the name.

**It is deliberately NOT widened to absorb every `TipWrap`-wrapped button in the module.** A
component that takes eleven optional props to cover six call sites is the "component with eleven
boolean props" trap `BubbleShell` documents, and the boundary is a bespoke `class` plus per-row
data, not "has a text child".

**`BubbleButton` is not a merge candidate either, and the refusal is worth recording because a
reader who finds the two will ask.** Most of its props overlap `IconToggle`'s, but the
four axes they differ on are all load-bearing: `BubbleButton` renders NO `TipWrap` wrapper, it
carries `class:ed-danger` from the action registry, it falls back to `action.icon` and then a
caller-supplied `fallbackIcon`, and it owns its tooltip through `data-tip` instead of a wrapper.
Absorbing them means four more props AND a `wrapper?: boolean` escape hatch — the trap the
boundary exists to reject.

**What the duplication actually risks is DRIFT in the `aria-pressed` / `class:is-on` pairing**, and
`a11y.dom.test.ts` already fences that: its PROPAGATOR set is DERIVED from the source rather than
typed out, so both components are covered for free and a third would be too.

### `expanded` SUPPRESSES `aria-pressed` rather than adding a second state

`IconToggle` takes an `expanded` prop for a DISCLOSURE: `aria-expanded` instead of
`aria-pressed`, and the same `is-on` class the pressed toggle gets, so the pixel state and the
promise cannot disagree. `aria-pressed` says "this is one of two buttons and it is currently the
one pressed"; `aria-expanded` says "this shows and hides the region I name". The find bar's replace
row is the second thing — not the pressed member of a set but a panel — and announced as the first
it is announced as something the reader cannot navigate to.

**Supplying `expanded` therefore SUPPRESSES `aria-pressed` entirely rather than adding a second
state attribute**, because a control carrying both is a control whose "is it on?" question has two
answers. `undefined` (the default) keeps the toggle contract byte for byte, which is what the
three real toggles rely on.

**It IS mirrored onto the disabled PROXY, as a PAIR.** `TipWrap` mirrors `pressed` for a toggle and
`expanded` + `ariaControls` for a disclosure, for the same reason in both cases: once the inner
button leaves the tab order the proxy is the only element AT can reach, and a disclosure that lost
its `aria-expanded` there would promise a region it could not name. A disclosure is not also a
toggle, so `IconToggle` passes `pressed={undefined}` whenever `expanded` is set — `TipWrap` renders
`aria-pressed={disabled ? pressed : undefined}`, and a control carrying both attributes would give
"is it on?" two answers. `expanded` without `ariaControls` is still half a promise, which is why
the pair travels together. `aria-keyshortcuts` is mirrored on the same rule: the inner button
that carries it is `aria-hidden` in the disabled state, so leaving it there announced a shortcut
on a control nothing can reach — and the disabled controls are exactly the ones whose shortcut a
reader needs to learn before they can enable them.

## The toolbar's `cmd` welds three policies into one expression

`Toolbar.svelte`'s `cmd` is a toolbar button's action as a bare tiptap command, and three
policies are welded into that one expression: `withEditor`, which drops the press while the editor
has not mounted (the silent no-op `ready` exists to make visible); `focusedChain`, whose whole job
is to make the module's focus policy greppable rather than a property of one line (see
[editor-focus.md](editor-focus.md#the-three-focus-policies)); and `.run()`, the only place the
chain is committed.

**Any of the three can be dropped at one site and the button still compiles, still type-checks, and
fails silently in the way that policy prevents.** A bare `chain()` loses the focus policy; a
missing `.run()` builds a chain and discards it; dropping `withEditor` runs a command against a
null editor. Restating the triple per call site is that many chances to spell one of them
differently.

`cmd` takes the chain STEP rather than a finished closure, so a call site cannot smuggle in its
own `.run()` in the middle of the chain: `cmd((c) => c.toggleBold())`. That also makes the
multi-command case (`unsetAllMarks().clearNodes()`) read as the chain it is instead of as two
nested callbacks.

**`ToolbarChain` is `ReturnType<Editor['chain']>`, derived the way `menu-dom.ts`'s `focusedChain`
derives its own return type.** tiptap does not export a `Chain` type by that name, and
`Editor['chain']` is the one spelling that cannot go stale against a tiptap upgrade — the
alternative, hand-writing the chain's shape, is exactly the duplication this helper removes one
level down. `WithEditor` is generic, so `Parameters<WithEditor>` cannot reach the editor type:
the concrete `Editor` is imported instead.

## The loading toolbar

The bar renders before the tiptap chunk resolves, so two gates keep a press from reaching
`withEditor`'s silent no-op. `inert` is the primary one: it removes the whole bar from the tab
order and from the accessibility tree while `ready` is false. `aria-disabled="true"` plus the
stylesheet's `.ed-tb[aria-disabled='true'] > *` rule is the fallback for engines that ignore
`inert`, and **the two cover different input devices** — `pointer-events: none` stops a mouse,
while `toolbarKeys` swallows Enter/Space itself so a focused child cannot activate, because
`aria-disabled` is a state and does not remove a control from the tab order. The failure the pair
prevents is not cosmetic: `withEditor` is a no-op without an instance, so an ungated press looks
exactly like a press that worked.

## `TipWrap`'s proxy contract

`TipWrap` is required only when the control can disable (it keeps tip + label
keyboard-reachable through the proxy); always-enabled controls use plain `data-tip`.

**The table HANDLES are the one always-enabled control with NO tip, in either form.** Each handle is
a positional grabber rendered at the band's own edge, so a tip would paint over the preview band the
same hover just started — a label covering the thing it labels — and what the control IS comes from
that preview and from the bubble it opens, whose own buttons are labelled. `data-tip` is the entire
tooltip channel (the store anchors with `closest('[data-tip]')`, and `aria-label` is only consulted to
check whether a description would restate the name), so omitting the attribute is the whole
mechanism; the name (`"Row 2 actions"`) stays, because that is what assistive tech announces.

**A disabled action renders its proxy as a focusable `role="button" aria-disabled="true"`
span** — a role-less span drops `aria-label` in most screen readers, and a real `disabled`
element cannot be focused at all — so the tip + label stay keyboard-reachable, and the proxy
**mirrors `aria-pressed`** for a wrapped toggle. The inner button leaves the tab order when it
disables, so without the mirror the on/off state is announced by nothing.

**…and the inner button is `aria-hidden` in that state, because the tab order and the a11y
tree are different sets.** `disabled` is a STATE, not `display:none`, so the child stayed fully
exposed: every disabled control in the module was announced TWICE, Voice Control had two
matching targets, and the mirrored `aria-pressed` was duplicated, so a screen reader could
report the two out of step. Reachable in the default config (regex on disables Whole word) and
on every disabled toolbar action, stepper and form button.

**The REASON travels as `aria-description` on the proxy, not only in the tip.** A disabled
control's tip is a TooltipOverlay node, and the tooltip's `aria-describedby` is attached only
while that node is SHOWING — after the hover/focus delay. So a keyboard user tabbing through a
disabled control heard the name and "unavailable" and could reach the next control before the
reason arrived, if it arrived at all. `TipWrap` takes `description`, renders it on the proxy in
the disabled state only, and drops a value that would merely restate the name; `IconToggle`
forwards its `reason` to it as well as into the tip. Both can be present without double
announcement: `aria-describedby` takes precedence over `aria-description`.

**The sentence is ALSO referenced by id, because `aria-description` is not enough on its own.** It
is ARIA 1.3, and support is uneven in older AT and webviews — the ones this module still supports
for the picker's sake. So the same text is rendered once as a visually-hidden node (`$props.id()`
for a hydration-stable id) and the proxy carries `aria-describedby` at that node alongside
`aria-description`. `aria-describedby` wins where both exist, so the redundant pair cannot be
announced twice, and the static node lives OUTSIDE `ed-tbc-inner` — which is `aria-hidden` in the
disabled state and would have hidden the text the proxy points at.

**Taking the description away is TOKEN-SCOPED, not a snapshot restore.** The tip appends its own
id to whatever `aria-describedby` already held, and the release used to write back the value it
read at link time — which silently reverted any description added in between (a host attribute,
an image status row, a second editor's tip on the same control). It now removes its own token and
leaves the rest, the same ownership-checked discipline as `menu-dom.ts`'s `setAriaControls`: an
`aria-*` attribute has more than one writer, so the writer that finishes must prove it still owns
what it is removing. Idempotent, because the token is simply not there the second time.

The wrapper carrying the `aria-hidden` is `display: contents` (`ed-tbc-inner` in
`editor-chrome.css`), so it adds no box — the same treatment `.ed-tgrid-row` gets; without it
the proxy's `inline-flex` would lay its child out one element deeper and shift every disabled
control in the module. That is also what makes it free to render in BOTH states.

**The two states are ONE DOM TREE, and that is load-bearing.** They were `{#if disabled}` /
`{:else}` over two sets of static attributes, which meant a flip DESTROYED the wrapper and the
button inside it — so a control that merely became unavailable silently lost focus to `<body>`
with no reclaim. The attributes are computed now, each one `disabled ? … : undefined`, so the
enabled wrapper carries no name, state or role at all. The `svelte-ignore` next to the markup
suppresses the a11y warnings the two-branch form was avoiding, and it is a false positive of the
same kind `BubbleShell`'s `tabindex` carries.

**A keyboard handler belongs on the WRAPPER, not on the inner control.** The two states
have different controls: the enabled state has a real `<button>`, and the disabled state has
the proxy span as a focusable control with the button `disabled` and `aria-hidden`. A
handler bound to the button therefore fires in one state and not the other — and the state
where it does not fire is the one where the control is still a TAB STOP.

That was not hypothetical. The bubble's link form binds Escape to its "Open link" button, so
the key closes the FORM rather than the whole selection bubble — and the file's own comment
called that handler load-bearing. With an empty URL the button is disabled, so the proxy
took the tab stop, the handler never ran, and Escape reached the bubble's keydown and closed
the WHOLE bubble: the exact outcome the handler was there to prevent. `TipWrap` therefore
takes an `onkeydown` prop, bound to the wrapper, and `LinkForm` passes it.

Six sites flip it on a value the user can change under the cursor — find's `replaceDisabled`
(Replace-all on the last match empties the result set under the focused button), the link
form's `!canOpen` mid-typing, the link card's `isActionDisabled`, and every `IconToggle`, the
toolbar's Image button among them. Note the direction of the enable transition: focus rests on
the `.ed-tbc` span, which is the element that was already focused, and the inner button is one
Tab away — it is never unmounted. `roving.ts` already skips `aria-disabled` items.

`components/TipWrap.dom.test.ts` pins **four** things, and the count is the point — the proxy is
asserted NOT hidden, `.ed-tbc-inner` IS, the control really is inside that wrapper, and — because
the loop is a no-op on a proxy with no wrapped control — that it ran at all. The first version
asserted only that the inner button had an `aria-hidden` ancestor, via `closest`, which walks
ANCESTORS and so was equally satisfied by putting `aria-hidden` on the PROXY. That mutation is
strictly worse than the bug the test exists for: it takes `role="button"`, the name and the
mirrored state out of the tree together, so every disabled control is announced as nothing at
all — and a fence that only bans the double-exposure also bans the fix.

Disabled bubble buttons dim via the shared `:disabled` rule so the unsafe-Open state is visible,
and their tooltips live on the wrapper span (same pattern as Toolbar/FindPanel — `disabled`
suppresses pointer events on the button itself).

## An accessible name and the tip that describes it are ONE value, never two writes of one string

The table handle buttons were the counter-example: `aria-label` and `data-tip` were the same
`"Row N actions"` template written twice, with nothing linking them, so renaming one left the
other describing a control that is not there. They share an `{@const handleName}`.
Five more sites had drifted back into the identical-literal form and are each one `{@const}`
(or a script-level constant in `Swatches`, since the clear button is not inside a block):
`FindPanel`'s replace-fold chevron, `LinkForm`'s open-current-link anchor, its remove-link
button, the `TipWrap`'d open button, and `Swatches`' "None" swatch.

`a11y.dom.test.ts` fails on any `<button>`/`<a>` whose `aria-label` and `data-tip` are the same
literal. It does not ban two different **literals**: the unsafe-Open button is named "Open
link" and described as "Open link — unavailable until the URL is valid" (WCAG 2.5.3), and
`FindPanel`'s close button pairs a full name with the deliberately shorter "Close" tip. It
does ban two different **expressions** unless the pair is registered in `DELIBERATE_SPLITS`,
since two independent spellings of one string can drift apart silently in a way two literals
cannot.

**A name must not become a STATUS either, and the toolbar's Image button was the counter-example.**
It swapped its name to `UPLOADING_IMAGE_MESSAGE` (`"Uploading image…"`) for the duration of an
upload, which is the same rule as the disabled reasons above with a time dimension: the control's
IDENTITY changed twice per upload, voice control's "click Image" stopped matching while the
upload ran, and the state was already carried twice over — `aria-busy` on the disabled proxy and
the tip. The name is now `"Image"`, the tip says `"Uploading image…"`, and `busy` still puts
`aria-busy` on the proxy. The slash palette's row already had the noun-preserving form
(`"Image (uploading…)"`), so the two surfaces had disagreed about the rule; `Toolbar.dom.test.ts`
pins the name, the tip and the proxy's busy state together.

**A second rule pairs each `TipWrap`'s `label` prop against the accessible name of whatever it
wraps, and its rule is the INVERSE of the tip's, which is the point** — there `data-tip` is a
DESCRIPTION and WCAG 2.5.3 wants the two to differ, while `label` IS the name rendered by a
second element, so the two must MATCH. Reading the pair with the other rule's polarity would
have demanded that every `TipWrap` label differ from the control it names.

What neither rule can enforce is "written once": the wrapper and the control are different
elements, so no text-level rule can see that they are one value rather than two derivations that
currently agree. `BubbleButton.svelte` is on the deliberate-splits list for that reason — its
`aria-label` and `data-tip` are two props the fence cannot see through, and they are one value
by construction.

**A THIRD spelling lives inside a single tag, and it needed its own rule because both rules
above compare ACROSS tags.** `FindPanel`'s Replace and Replace-all buttons each wrote their
sentence three times: the `TipWrap`'s `tip`, the same wrapper's `label`, and the child's own
`aria-label`. The rules above read `label` against the child (so they saw the label/child pair,
which agreed) and `aria-label` against `data-tip` on the SAME tag (so they saw neither, because
when the button is disabled `TipWrap` suppresses pointer events and the tip lands on the
`<span class="ed-tbc">` wrapper). A rename that missed one of the three therefore left a control
whose announced name and description describe something that is not there, with the suite green.

It is worse than a rename hazard while DISABLED: `TipWrap` renders the tip as `data-tip` **and**
`aria-label={disabled ? (label ?? tip) : undefined}` on the same element, so a byte-identical name
and description is what ships — exactly what the WCAG 2.5.3 rationale above exists to avoid. The
new rule therefore asks the INVERSE question of the name/tip rule and the SAME question as the
proxy/child rule (equal expressions good, two different ones are the drift), and it reuses
`DELIBERATE_SPLITS` rather than opening a second list: `IconToggle` and `LinkPreviewCard` are
already on it for the prop-boundary reason above, and `LinkForm` for the WCAG 2.5.3 split.
Two lists would drift, and a reader would have to check both to learn what is exempt.

The `{@const}`s for those two controls live immediately inside `{#if !readonly && findReplaceOpen}`
rather than beside the buttons — `{@const}` must be the IMMEDIATE child of a block, and inside
the `.ed-row` div Svelte rejects the placement. That is stated in the template because the error
message names a rule rather than the site.

### A `<button>`'s Enter activation IS the keydown's default action

Find's Replace button carried `onkeydown={(e) => e.key === 'Enter' && e.preventDefault()}` while
advertising `kbd="Enter"`, and `IconToggle` forwarded it to the inner `<button type="button">`.
Cancelling the keydown cancels the activation, so `replaceCurrent()` never ran from the keyboard;
Space still worked, which made it a broken ADVERTISED shortcut rather than an unreachable control,
and `FindPanel.dom.test.ts` had no keydown case at all.

The handler's own justification was the thing to read: it existed to "keep the field's handler out
of it", but the replace FIELD is a SIBLING of the button, so `findInputKeys` could never receive
that keydown. There was nothing to keep out. The general rule is narrow and worth stating, because
the pattern looks like defensive plumbing and is not: **if a control has a `kbd` chip, do not
`preventDefault` its activation key on the control.** To deny Enter, use `disabled`. `IconToggle`
no longer takes an `onkeydown`, so the mistake cannot be repeated there.

**The replace fold is a DISCLOSURE, and it was wired as a toggle.** `IconToggle` renders
`aria-pressed` when given a `pressed`, and the replace chevron is a button that shows and hides a
region — so a screen-reader user was told "toggle button, pressed" and given no way to reach what
that controls. APG's pattern is `aria-expanded` + `aria-controls`, and every other popup in the
module wires that centrally through `PanelShell`. `IconToggle` now takes an `expanded` prop that
renders `aria-expanded` (and an optional `aria-controls`) INSTEAD of `aria-pressed`, with
`class:is-on` following it so the pixel state and the promise are one value; the three real
toggles keep the `aria-pressed`/`is-on` pair byte-for-byte, which is what lets the existing fence
stand unchanged.

**`LinkPreviewCard` no longer takes a `safe` prop beside the `href` it is a pure function of.**
Two props that must agree, where one decides whether an anchor with an arbitrary scheme is
rendered — so a caller passing a stale `safe` rendered `<a href="javascript:…">`. It is derived
inside the card now, which makes the unsafe combination unrepresentable rather than merely
discouraged. Related: the bubble's palette action row renders a bare `PanelTrigger` with no
`isActionDisabled` guard while its twin one branch down is disabled through `TipWrap`, which is
two implementations of "how one row's state is expressed". Safe today only because
`bubble-actions.ts#disabled` returns `false` for every palette id — and the `menus` prop
explicitly invites host-registered palette ids. `PanelTrigger` takes `disabled` now, and the
palette branch wraps it in `TipWrap`, so the row's REASON has somewhere to land. `PanelTrigger`
still takes no `reason` — a trigger's tooltip is its visible label — but it does take `dataTip`,
because the wrapper owns the tip: `TipWrap` is the node the pointer and the focus land on, while
a `data-tip` on the trigger itself is the NEAREST one and shadows it (the store anchors on
`closest('[data-tip]')`). So the one caller that wraps passes `dataTip={null}` — the same
prop-boundary split `BubbleButton`'s `dataTip` expresses — and every other trigger keeps the
default, where the tip and the label are one value.

**Link-preview-card actions follow WCAG 2.5.3 (Label in Name): the accessible name is the
visible label and the _reason_ rides in `aria-describedby` via the `data-tip`.** Naming the
button "Unsafe link — not opened" instead breaks voice control ("click Open link") and
announces a label with no visible counterpart. The card itself is `role="dialog"`, not
`toolbar`: its first child is a link, and a toolbar manages its children's arrow navigation.

**And the bubble's ACTION ROW now says the same thing, because it did not say anything.** The
card had the split and the row had no channel for it — so a disabled `Open` on an unsafe
target announced _"Open, unavailable"_ with no explanation, while the card a few pixels away
was saying exactly why. One surface learned a rule and the other was left to remember it, which
is the module's recurring shape.

The repair is a shared PREDICATE rather than a second copy of the sentence:
`bubble-actions.ts#disabledReason` answers "why is this action unavailable", and both the row
and the card read it. The reason still rides in the TIP and never in the accessible NAME — so
the name stays the action's own label, and voice control still matches it.

**The tooltip's description must not RESTATE the name, and the guard compares the NAME with
the DESCRIPTION — not two attributes of one element.** `TipWrap` splits a control's two
strings across two elements: `data-tip` on the `.ed-tbc` wrapper, the accessible name on the
inner `<button>`. So the guard cannot compare each element's own `aria-label` with its own
`data-tip` — for the button, whose `data-tip` is `null`, that comparison never fires. And it
did not: every ENABLED `IconToggle` — which backs the whole toolbar and the find bar's toggles
— got an `aria-describedby` pointing at a tooltip whose text was exactly its own name, and
announced itself twice.

The state now threads the tip's TEXT through and compares it with the element's accessible
name, so the comparison is between the two values the claim is about. The `kbd` chip is why
the comparison is not a plain equality: the tooltip renders the label AND the shortcut, so a
tip whose LABEL matches the name still carries information the name does not — and describing
it is the point. Only a tip that is the name and nothing else is the redundancy.

The guard also refuses to attach a global `aria-*` to an element that is not in the
accessibility tree: `role="none"` (which `TipWrap` uses on the ENABLED wrapper, precisely so
the span is not a `generic` box in a composite widget's path) and `aria-hidden="true"`. On a
presentational-role element a global `aria-*` triggers the presentational-role conflict
resolution, and the browser then exposes the element with its implicit role — the `generic`
box the role was there to remove.

### The two exclusions are NOT the same test, and the difference is the SUBTREE

`state/tooltip.svelte.ts#isExposedToAt` refuses a description on two grounds, and they are
not interchangeable:

- **`aria-hidden="true"` is an ANCESTOR test** (`closest`), because the attribute removes the
  whole SUBTREE. That is exactly what `TipWrap`'s DISABLED state does to the button it wraps —
  the button is `aria-hidden`, so a description attached to it would be inert at best.
- **`role="none"` is NOT an ancestor test.** It removes only the element's OWN semantics, so a
  DESCENDANT of a `role="none"` element is still in the tree and still needs its description.
  The `role="none"` wrapper is the ENABLED state, where the inner button IS the control.

Neither exclusion loses anything: the description reaches AT through the CONTROL — the inner
button, or the disabled proxy that IS the control — and that is where the announcement is
wanted. The check lives in the tooltip state rather than in `TipWrap` because it is a property
of the ELEMENT, not of the component: any surface that pairs a `data-tip` with an equal
accessible name gets the same fix, and a caller that genuinely needs the same string in both
is describing nothing either.

### Focus leaving the tip is read from `relatedTarget`

The document-level `focusout` listener decides whether the tip survives by asking where focus
went TO (`asNode(e.relatedTarget)`, inside a `try` because a foreign-realm node can throw on
`contains`), and hides only when that is outside the tip target. Testing the event's own
`target` is the trap the module documents in three places and still fell into here: the handler
is bound on `document`, so every `focusout` that reaches it bubbles from a descendant — a
`contains(target)` test is true for every event that can arrive, which made tabbing between two
controls inside one tip target a hide/re-show cycle, and threw outright on the `null` cast.
`roving.dom.test.ts` now fences the shape module-wide: every `onfocusout` binding must be a NAMED
handler, and the file defining that handler must read `relatedTarget`. See
`docs/details/editor-keyboard.md` § `bubbleFocusLatch`.

### The pointer can move onto the tip

WCAG 1.4.13 wants hover content to be hoverable. The tip takes pointer events, a strip
(`.ed-tip::after`) bridges the gap to its control, and `tooltip.holds(event)` keeps it up. A
press on it is not an outside press: `doc-listeners.ts` returns early, the table handles count
`.ed-tip` as their own, and the overlay prevents `mousedown` so focus and the selection stay.

### The surface names the shortcuts nothing else does

Shift+F10 and Alt+Shift+T have no control to carry `aria-keyshortcuts`, so the surface's
description says them, in edit mode. Each sentence is there only while it works: the first
with menus on, the second while tables have their menu.

### Escape dismisses the tip, and nothing else

A tooltip has no focusable content, so Escape cannot "belong" to it. `doc-listeners.ts` routes
`keydown` to `tooltip.onDocKeyDown`, which hides the visible tip and calls neither
`preventDefault` nor `stopPropagation`, so a panel or menu beneath the tip still receives the
same Escape. A kit dialog around the editor does not: the tip claims the press from it (see
[editor-keyboard.md](editor-keyboard.md#a-surface-that-closes-on-escape-claims-the-press)).
It also leaves focus where it was — and because hiding does not re-fire
`focusin`, the tip stays dismissed instead of springing back on the next render.

## Two editors on one page: the chrome's names are props

**A surface's name comes in from outside, because a page can hold two of it.** The editor surface
already took `aria-label` / `aria-labelledby`; the CHROME did not, so two mounted editors shipped
two toolbars both named `"Editor toolbar"`, and a screen-reader user rotating through the page's
landmarks/dialogs could not tell them apart. `EditorProps.labels` is that seam for the surfaces a
reader navigates BY — `toolbar`, `find`, `table`, `tableSize`, `tableSizeForm`, `link`, `tableControls`,
`tableActions`, plus the FUNCTION fields for names that vary per control — `rowHandle`,
`columnHandle`, `tableCell`, `tablePreview` (the size grid's visible strip, the twin of the
cells' accessible name) and `paletteGroup` (a swatch menu's WHOLE name, because the module's
" options" noun has to be replaced with the palette's name rather than appended to it) — and the
two handle ROLE descriptions `rowHandleRole` / `columnHandleRole`, every field optional and
defaulting to the string the module always shipped,
so a host that passes none renders byte-identical markup. The roles are fields because a
translated name followed by an English role ("Row 2 actions, row handle") is the same partial
translation in the other direction. The function form is
what a localised host needs for the generated names ("Row 2 actions", "Insert 3 by 4 table");
the size grid reaches its one across `PanelSwitch`, and `TableGrid` builds the overridden table
once per labels change rather than once per cell per render. `tableSize` is the size grid's `role="group"`
name inside the `table` dialog, and it was the one name a host could not reach: it sat in
`TableGrid.svelte` as an English literal while every surface around it was overridable, so a
translated panel still announced "Table size" in English. `tableSizeForm` closes the same gap for
the typed form's own name, which stayed a bare constant after every sibling had become a prop.

It is deliberately NOT every user-facing string. Status sentences and the forms' error copy stay
at their sites: those need a message catalogue rather than a prop, because a partially translated
editor (an English error paragraph inside a localised dialog) is worse than a uniformly English
one. The CONTROL half is complete: `findControls`, `imageStatusActions`, `linkFormControls` and
`imageFormControls` are keyed records with one shipped English default each
(`FIND_CONTROL_LABELS`, `IMAGE_STATUS_LABELS`, `LINK_FORM_LABELS`, `IMAGE_FORM_LABELS`), so a host
translating the chrome gets a translated body for the link and alt-text forms rather than a
translated dialog label over English fields. `labels` was the first slice, chosen because it is
the slice that has a second bug behind it rather than only localisation.

The two editors are not hypothetical: `KbPageForm` mounts the editable editor and a readonly
preview, and the degradation-sink registry, the readonly `lastReadonlyEditor` arbitration and
`createFormIds`' per-instance ids all exist for the same reason — module state that is per-EDITOR
must never be per-PAGE.

### Why a trigger's name may carry its STATE

**The module's rule is that a disabled reason or a transient phase never rides in the accessible
name** (`Image (uploading)` would make the row's own label the progress indicator) — but a trigger's
CURRENT VALUE does, and the two must not be confused. Three toolbar triggers append `(active)`
(`PanelTrigger`'s one `ariaLabel` expression) and the two menu triggers name their value
(`Align text: center`): both describe what the control IS right now, both keep the visible label as
a prefix so WCAG 2.5.3 holds, and neither duplicates `aria-expanded`/`aria-pressed` as the only
carrier. The PREFIX is the same value the panel is named with — `labels.align`/`labels.blockType`,
falling back to the shipped English in `Toolbar` — so a host renaming the menu renames the control
that opens it and the composed label together. The state that does NOT belong there is the one a reader needs to ACT on — a locked row, a
failed upload — which is why those live in `aria-disabled` plus the row's description.

## Menu shortcut hints

Menu shortcut hints render as `aria-hidden` `<kbd>` (they would otherwise pollute the accessible
name) with the binding exposed via `aria-keyshortcuts`; find's steppers split label and key the
same way (`data-tip` + `data-kbd`, not baked parens). Palettes expose
`menu`/`menuitemradio` + `aria-checked`.

The code-language menu keeps the `listbox` role on the scroll list itself (the outer panel stays
a plain container). Its trigger is opacity-hidden but remains in the keyboard flow;
`:focus-visible` reveals it, and touch keeps it always visible.

## The class-existence fence

`components/a11y.dom.test.ts` walks every class the module emits and asserts a stylesheet defines
it. Its reader is a scanner, not a regex, and it reads all three mechanisms the module puts a
class on a DOM node: `class="…"` in markup, `class={…}` expressions, and `className` /
`classList` / `setAttribute('class', …)` in `.ts` — the last resolving an identifier-valued
`setAttribute` through the file's module-level `const`s, which is why `buildIcon` takes no class
parameter and `buildCheck` applies `ICON_CLASS` itself. Its scoped-style exemption reads the
component's own `<style>` block rather than keying on a filename, so "styled by its own
component" is the rule and a new unstyled class in a styled component is still an offender.

The CSS check strips comments first, because the rules' own comments legitimately name the
attributes. `definesClass` says in its docstring that it is the whole check, because a guard that
cannot fail reads like coverage and is not.

## The table-size grid: coordinates, without grid semantics

The 100 cells are `<button>`s with coordinate names ("Cell 2, 3") inside a
`role="group"`, deliberately not `role="grid"`/`gridcell`: the cells are buttons that
insert a size, not a grid of editable cells. The cost is that assistive tech never
announces a row position or a cell count — the coordinate name is the whole story. That
is a recorded limitation, and it is why every cell's name carries both indices.

## The status row's Dismiss is DESCRIBED, not just tipped

`ImageStatusRow`'s Dismiss button carries `data-tip` for the sighted tooltip and, for
the same string, an `aria-describedby` pointing at a visually hidden node. The tip is the
only place that says why the row can disappear on its own (the auto-expiry), so it cannot
be a CSS-only affordance. Cancel and Retry are described by the message they act on
instead, which is why only Dismiss has a hidden description.

## Per-instance ids

`state/form-ids.svelte.ts` allocates every `id`/`aria-describedby` target the module
needs. It must run in `onMount`, never at init: a counter read during render drifts
across SSR requests on a long-lived server, so the server HTML and the client's first
render would disagree. The contract is that SSR and the first client render both see
`null` (the id is omitted and the control keeps a plain `aria-label`), after which each
mounted instance takes a unique prefix — so co-mounted editors cannot share an id and
there is no duplicate-id frame. `nextFormUid` is the explicit variant for a surface that
is not a component (`code-block-highlight.ts`'s language menu), where the caller owns
uniqueness and the id is passed in rather than allocated.
