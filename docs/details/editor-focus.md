# Editor focus: the editor-access seam and the ambient DOM

"Is there an editor I can talk to?" has one answer, in `panel-focus.ts`. Everything a
floating surface needs from the instance goes through it, and the module fences it.

## The seam: `focusEditor` and `deferDocumentRefocus`

`focusEditor(editor)` is the reclaim seam and it comes in two halves with ONE policy.
`deferDocumentRefocus({ getEditor, getOpenMenu? })` defers a microtask and
self-suppresses when focus is parked on a real element — right for a close that walks
away from live focus (a wheel scroll, a scrollbar drag, an outside press that landed
on nothing focusable). `focusEditor` is the same call SYNCHRONOUSLY, and every
keyboard close has to use it: the deferred half checks on the microtask, and Svelte
unmounts asynchronously, so for a close driven from inside the surface the check runs
while the pressed button is still connected, the reclaim self-suppresses, and the
caret lands on `<body>` when the surface does unmount.

Both pass `scrollIntoView: false`, and that is a policy rather than a default:
tiptap's `focus` defaults to `true`, so the bare `chain().focus()` the two bubbles
spelled inline scrolled the viewport to the caret on every Escape and every dispatched
table action, while every panel and find-bar close refocused without scrolling.
Returning the caret is not the same request as showing the user where it is.
**That policy is a seam rather than a fact about one line**: the module spelled
`chain().focus()` out dozens of times and exactly one of those passed `false`, so no
reader could tell which were the intentional scroll. `focusedChain(editor, opts)` in
`menu-dom.ts` is the one spelling — the reclaim is `focusedChain(target, false)` and
every command is `focusedChain(editor)` — and `menu-dom.dom.test.ts` fences the shorthand
back out.

**The DEFER is what stops a close from yanking focus off a host field the user just
clicked.** A pointerdown outside the surface moves focus by the browser's own default
action, and a synchronous reclaim on the way out fights that default back — with a
scroll jump as the two pull against each other. Deferring one microtask lets the
browser's default focus (and a Tab move) land first, and then the reclaim is
conditional: focus parked on a live element stays exactly where it is, and focus
about to be lost to nowhere — `<body>`, or the just-unmounted panel's detached node —
is reclaimed.

Both bubbles' Escape paths and `TableHandles`' post-action reclaim go through
`focusEditor`; the two are not redundant, because `closeBubble` queues the DEFERRED
reclaim only when the BUBBLE held focus, and a table action is dispatched from a
handle button.

**A bubble's Escape reclaim is SYNCHRONOUS, and its Tab dismissal is not a reclaim at all.**
`handleBubbleKeys` reclaims the caret on Escape — `focusDocument`, which is `focusEditor`, so it
carries the same `scrollIntoView: false` policy as every other reclaim — and deliberately does NOT
reclaim on Tab, because the browser is already moving focus somewhere else and pulling it back
would trap the user. The asymmetry is why the dismissal arm reads the key it saw rather than
refocusing on every dismissal, and it is why the bubble's reclaim cannot be the DEFERRED one: the
deferred half self-suppresses when focus is parked on a real element, which is exactly where a Tab
puts it.

## The three focus policies

The module has three named focus policies, and each answers a DIFFERENT question
about the same `chain().focus()` call:

| Policy                          | Question it answers                                    | Where it lives                              |
| ------------------------------- | ------------------------------------------------------ | ------------------------------------------- |
| `focusedChain(editor)`          | "run this command, and let the caret scroll into view" | every command dispatch                      |
| `focusedChain(editor, false)`   | "run this command, and do NOT move the page"           | the reclaim (`focusEditor`)                 |
| `focusedChainIfFocused(editor)` | "run this command only if I still hold focus"          | an upload that resolves after the user left |

The first axis is `scrollIntoView`, and tiptap's `focus` command defaults it to
`true`. **Returning the caret is not the same request as showing the user where
it is**, so the reclaim is the one place that passes `false`.

The third policy is about TAKING focus at all. An upload that finishes after the
user has clicked away must not yank the caret back into the document they left,
so `focusedChainIfFocused` focuses only when the editor still holds focus. The
`!== false` is deliberate and is `upload.ts`'s: a test double with no
`isFocused` must be treated as focused, so the default (`true`) is the side that
preserves the shipped behaviour.

**A policy written inline is invisible to a fence that greps for the other
policies.** A hand-written `editor.isFocused !== false ? chain.focus() : chain`
against a local `chain` reads as nothing to `focusedChain`, so a fence over the
first two reports zero offenders while the site sits outside the seam. Naming
the third policy is the only repair: exempting the site would leave the fence
honest and the module not.

**A command that opens a form takes NO focus.** tiptap's `focus` lands a frame later, after the
form has focused its own field, so `editLink` and the image alt opener use a bare
`editor.chain()` (`selectImageElement(…, takeFocus = false)`). A mouse press hides the fault: the
editor still holds focus, so `focus` is a no-op. A keyboard press does not.

**A bubble action gets the text focused before it runs.** By keyboard the pressed button holds
focus, and the bubble unmounts under it. An action may open a dialog, and a reclaim made after it
lands a frame late, behind that dialog. So `runBubbleAction` (`ContextBubble.svelte`) calls
`view.focus()`, which is synchronous and is none of the three policies above, and only when the
bubble holds focus. The dialog then returns focus to the text when it closes. A `copies` action
and a `hook` are left alone. A failed action keeps the bubble and hands focus back to its button,
so the editor's `blur` handler in `mount-editor.ts` ignores focus moving into the bubble.

`focusedChain` itself is the ONE spelling of the first two, and `menu-dom.dom.test.ts`
fences the shorthand back out. The reclaim half — the one caller that passes
`false` — is `focusEditor`, below.

## The panel-focus seam

`focusPanelOnOpen(rootEl, triggerEl, selector)` is the conditional contract for
focusing a floating panel on open, and it is one home for a rule three surfaces
used to spell separately (MenuPanel / PalettePanel / TableGrid): focus the given
selector only when focus is ALREADY inside the panel (a re-render) or the opener
was keyboard-driven (`trigger` matches `:focus-visible`). A mouse open keeps focus
on the trigger instead of yanking it.

Two details are load-bearing. The active element is read through
`composedActiveElement`, so inside a shadow root the `contains` test is not
failing on the HOST. And a disabled preferred row falls through to the first
enabled match, because landing on a disabled control is the stuck-focus symptom
the roving filter exists to prevent.

**Every swallowed catch in this file names its cause, and there is exactly one
that cannot.** The `matches(':focus-visible')` catch names jsdom, which does not
support the pseudo-class, and the mouse-open path keeps focus there. The
`querySelector` catch has NO benign cause: an invalid selector throws in every
engine, so it means a typo, or a class renamed in a component without the state
module following — and the symptom is a panel that never receives focus and never
says so. `selector` is caller-supplied on an `internals` seam, so it is logged in
DEV.

`escapeToClose(close)` is the form-level Escape handler, and it is two rules in
one function: it closes the form, and it `stopPropagation`s, so the key does not
also reach the enclosing panel's own keydown (which would close the panel too).
It is bound per control rather than once on the surrounding `<form>` — keydown
bubbles, so the behaviour is identical, but Svelte's a11y rule rejects a keydown
listener on a non-interactive element. It exempts the IME (`isComposing`),
because every control it is bound to is a real `<input>` and Escape is the input
method's cancel-candidate key.

**A floating surface that unmounts while it holds focus leaves the caret on
`<body>`.** Both bubbles reclaim through `deferDocumentRefocus` on **any** close (a
wheel scroll, a scrollbar drag, a mobile-keyboard resize, an outside press, a Tab off
the last button, not just Escape) — but only when the bubble held focus, so a close
driven from inside the surface does not steal the caret back — and the table handles
additionally refuse to `clearHandles()` while a handle button holds DOM focus, since
those are ordinary tab stops with nothing to fall back to. **That refusal is a property of `clearHandles()`,
so every teardown arm that wants it has to go THROUGH that function** — `onPointerMove`'s
container gate called `dropHandles()` directly, so it was the only arm of the five
that could unmount the button a keyboard user was standing on: caret in a table
(handles materialise from `syncHandlesFromCaret`, so no pointer is needed), `Tab` onto
the row handle, then move the mouse anywhere off `.tiptap-editor`.

### Focus reclaim: the slot probe

`refocusIfSlotFree()` (`panel-focus.ts`) replaced four five-line "slot occupied → skip"
ladders. The probe stays a parameter because the trap is real and per-caller: the
PANEL slot must not cancel a bubble's reclaim, and a bubble re-open must. The bubble's
funnel reads a `bubbleFocused` latch the component drives from `focusin`/`focusout`,
and passes a re-open guard that reads this module's own `contextMenu` — NOT
`opts.getOpenMenu`, which is the _panel_ slot and would wrongly let a `find`/`link`
panel cancel the reclaim.

**The probe is passed through to the microtask, so the same slot is checked twice.**
`refocusIfSlotFree` answers "is the slot occupied?" synchronously, and hands the
same probe to `deferDocumentRefocus` as its `getOpenMenu`: a close that is followed
by an open in the SAME turn is cancelled once, rather than twice by two mechanisms
that do not know about each other. The `?? null` at that boundary is the other half
of the same seam — the probe is allowed to answer `undefined` (an absent optional
getter is exactly that) and `deferDocumentRefocus` types its slot probe as
`string | null`, so normalising at the boundary keeps "no probe" ONE type at the
call sites rather than widening the downstream signature.

**A guard list on a seam is a CLAIM, and a false one is worse than none.**
`deferDocumentRefocus` lists three guards — another panel owns the slot, the editor
was torn down or swapped, and no document exists — and the SSR one is a real early
return at the TOP of the body, wrapping the whole body rather than only the "leave
focus where it is" block. A guard covering only that block would let the control
fall straight through to `focusEditor` and attempt the reclaim anyway, which is
harmless in the shipped host but is a false claim on an `internals` seam whose
contract is "nothing happens with no document". The sibling focus seam in the same
file (`focusPanelOnOpen`) does it the way its own docstring claims.

## Panel focus-on-open

`PanelShell` owns the focus move (`focusSelector` + `focusKey`); what that selector
matches is a property of the panel KIND, so both policies live in
`state/panel.svelte.ts` beside `PANEL_CHECKED_SELECTOR`:

- `listPanelFocusSelector(hasActive, itemCount)` — the checked row, else the first row,
  else the empty state (`PANEL_FIRST_ITEM_SELECTOR` / `PANEL_EMPTY_ITEM_SELECTOR`). An
  UNKNOWN active key gets the FIRST row rather than nothing: the panel's keydown lives on
  the panel element, so focusing nothing leaves the trigger outside it and every key —
  arrows, Escape, Tab — is lost. That is reachable without a malformed host config (a
  `menus` prop swapped mid-open passes an empty active key against a populated list). The
  first row is not a claim about which row is current: `aria-checked` and the roving tab
  stop still say nothing is.
- `PALETTE_PANEL_FOCUS_SELECTOR` — the checked swatch, else the roving tab stop
  `Swatches` guarantees, which is where a retired (no longer offered) colour lands.

`MenuPanel` and `PalettePanel` each used to derive their own version, in two shapes
(a class vs the `aria-checked` attribute), which is why the policy moved here instead of
being re-spelled per component.

## Removing a focused editor

A browser fires `blur` as a focused element is removed, so it arrives while Svelte is still
updating the DOM, and a plain write to state then throws `state_unsafe_mutation`. tiptap turns the
blur into a transaction and emits it from inside `dispatchTransaction`, so the lock extension
(`stored-document.ts`) `untrack`s the whole dispatch. That covers every editor listener, now and
later, and keeps them synchronous. A DOM listener of the module's own is not covered and has to
defer, as the tooltip's `focusout` does. happy-dom fires no such `blur`;
`Editor.unmount-focused.dom.test.ts` emulates it.

## Liveness: `liveEditor` and `isSameLiveEditor`

`liveEditor(editor)` returns the editor or `null` when it is missing or destroyed.
`isSameLiveEditor(getEditor, e)` is its identity-aware sibling, for a read scheduled
against a _specific_ instance (a remount between scheduling and running would
otherwise touch another one).

A trailing transaction or rAF can land after editor teardown but before shell
teardown, so every state store's refresh, the dispatch surface, and `TableHandles` all
need the check. **One hand-written check per call site is one more spelling per
call site**, and the copy that reads the wrong accessor entirely —
`TableHandles.focusDocument` — costs a host passing
only the `editor` prop silently lost focus to `<body>` after every bubble close.

**`deferDocumentRefocus`'s identity half was a tautology.** It called
`isSameLiveEditor(opts.getEditor, current)` where `current` was `opts.getEditor()` on
the line above, so the comparison could only fire for an impure getter, while the
instance captured at schedule time was bound, null-checked and then never read again.
Both the docstring and the inline comment claimed a "torn down / swapped" half, the
destroyed half was implemented and the swapped half was not, and the test named
_"skips when the editor was torn down or swapped"_ asserted only that one instance
was not focused — which the tautology satisfies vacuously while the code goes on to
focus a different one. So the comparison is `isSameLiveEditor(opts.getEditor, target)`,
and the test asserts neither editor is focused, because the contract is "skip the reclaim
entirely": a user who just rebuilt the editor should not have the caret yanked into
the document they are still looking at.

`code-block-highlight.ts` reads liveness through `liveEditor` too but deliberately
skips the IDENTITY half — it is only ever reached from tiptap extension hooks, which
hand it the instance rather than an owner getter, and a tiptap remount always destroys
the previous instance.

## The seam is fenced, and the sites that missed it are why

Every `.ts` module reads the instance through the seam, which made the rule look
universal — and three surfaces did not: `ContextBubble` read `getEditor()` raw in five
places (two of them `$derived`s on a per-keystroke path), `TableHandles`' `activeEditor`
accessor skipped it, and `find.svelte.ts`'s `findStorage` sat directly beside the
`findCommands` that uses it. **Every one of them degrades quietly**, which is what kept
them alive: a destroyed instance is non-`null`, so `?.` reads fine and a surrounding
`try` never fires, and the cost is a snapshot of a torn-down document rather than a
visible error.

`panel-focus.dom.test.ts` walks the module and fails on a raw read, the same way
`defer.dom.test.ts` bans `clearTimeout` outside its helper. Its exemptions are all seams that
apply the check themselves: the `panel-focus.ts` and `actions.ts` files outright, any
line containing `liveEditor(`, any line calling `activeEditor()`, and raw reads within
two lines of `resolveActiveEditor(` / `makeEditorSeam(` — the definitions' own inputs.
`activeEditor()` is the one sanctioned way to read the instance bare, and
`TableHandles`' definition of it is the only permitted site.

Every export of `panel-focus.ts` is on `internals.ts`; a rewiring host must not have to
deep-import the module. `internals.ts` is complete by CHECK rather than by intention:
`surface.dom.test.ts` derives the expected set from `menu-dom.ts`'s own exports and diffs
it against the barrel, with a `DELIBERATELY_PRIVATE` list whose size is asserted. A
fence that enumerates a list cannot see an omission — the earlier pin list said "Menu
DOM helpers, ALL of them" over a list four short, missing the four a host rewiring its
own floating surface needs most. The same file asserts that `contextMenuRegistry` — the
one mutable map in the module, whose own policy says only its entries are sealed — is
on no barrel at all.

## The editor-level reclaim: `createFocusReclaim`

`Editor.svelte` returns the caret to the document from two places: the upload row's three verbs
(retry, cancel, dismiss — each ends by putting the caret back where the author left it) and the
Retry button of the load-failure row, which has to WAIT for the mount it just restarted.
`state/focus-reclaim.ts` owns both. It takes three facts from the component — the mount state, the
mount epoch and the live editor — and nothing else, so it is testable without a mounted editor
(`state/focus-reclaim.dom.test.ts`; `Editor.mount.dom.test.ts` cannot reach it).

- **The latest call wins.** Every call takes a ticket; an earlier call still spinning (or awaiting
  `tick()`) drops out. Without it N Retry presses were N concurrent spins that all focused when the
  mount landed.
- **The spin has three exits and a budget.** It stops when the mount leaves `loading` (a failed
  chunk load hands focus back at once), when the epoch moves (an unmount abandoned the attempt —
  the mount's state alone cannot say so), and after `MOUNT_WAIT_FRAMES` iterations. Each iteration is a
  frame OR `MOUNT_WAIT_SLICE_MS`, because a hidden tab parks `requestAnimationFrame`, and the loser
  is cancelled so an iteration strands no timer.
- **It focuses through `focusEditor`, never `.focus()`** — the no-scroll policy above. The fence in
  `surface.dom.test.ts` reads both the store (the seam call, no raw `.focus()`) and the component (it
  creates the store and both callers go through it).
- **`reclaim()` is fire-and-forget on purpose.** `focus` awaits `tick()`, which rejects when any
  `$effect` throws, and there is no status row to report a failed reclaim; `fireAndForget` leaves a
  DEV warning.

The epoch itself stays in `Editor.svelte`: the mount owns it, and the store only reads it.

## Reactivity: the accessor a surface hands over

Liveness is only half of what a floating surface needs from the instance, and the
other half — REACTIVITY — is the reason `getEditor` alone is not the answer.

`getEditor` is `() => instance?.editor ?? null` over the shell's `$state.raw`, and a
`$derived` that reads the instance through a plain function is not tracking the value
behind it, so `ContextBubble`'s `tableActions` and `headerState` evaluated against
`null` on first render and only recomputed when `bubble.contextMenu` / `readonly` /
`menus` moved. `TableHandles` solved the identical problem in the identical file by
taking the live instance as a PROP — and said why, in a comment naming the failure
("a bare `getEditor()` inside the subscription effect would not re-run when the async
tiptap instance resolves") — while `ContextBubble` was given only the getter and
re-derived the same reads the hard way. It self-healed in practice, but only because
every caret move that could change the answer also rewrites `contextMenu`: an accident
of the dependency set, and the whole argument of the seam above is that "it happens to
work" is not a contract.

`ContextBubble` therefore takes the same optional `editor` prop and folds it into one
`activeEditor()` accessor, so the two surfaces cannot drift on either half.
`panel-focus.dom.test.ts` needed no change: it already recognised `activeEditor` as a seam
that applies the check itself, so naming a second one was free.

**Both surfaces now take the `editor` prop ALONE, and that narrowing is the fix for a
second, quieter defect: one dependency arriving as two props.** They used to take the
prop _and_ a `getEditor` accessor and hand both to `makeEditorSeam`, which folded them
with `resolveActiveEditor`'s `editor ?? getEditor()` precedence — a rule whose
correctness is a property of the ORDER two arguments land in, spelled at three call
sites (`ContextBubble`, `TableHandles`, and `Editor.svelte` passing both). The value
the prop carries IS what the accessor read: `Editor.svelte` computes both from the same
`$state.raw` instance, so the fold bought the surfaces nothing and cost a second input
to keep in step. `resolveActiveEditor` and its fold stay on the seam for a caller that
genuinely holds both shapes, which composes them where both are visible:
`makeEditorSeam(() => resolveActiveEditor(prop, get))`.

`makeEditorSeam()` (`panel-focus.ts`) is the shared composition of the two halves:
the liveness fold + `makeFocusDocument`. **Its argument is a GETTER**, which is what
Svelte's `state_referenced_locally` diagnostic says: `editor` is a prop, and a prop read
at component top level is the value at mount, so a value-captured seam leaves a bubble
addressing the instance that existed before the mount resolved. The **prop** is the
reactive edge (`$derived` cannot track a plain closure) and the getter is how the seam
reads it; both halves are load-bearing and neither is redundant.

**The seam is ONE call because the two bindings are one thing.** `ContextBubble` and
`TableHandles` each built the same pair — an `activeEditor()` accessor, and the
`focusDocument` reclaim built on it — and a pair built twice is a pair that can drift.
It is a RECORD rather than a tuple because both names are meaningful at every call
site, and a `const [activeEditor, focusDocument]` would trade the question for a
positional read.

`panel-focus.dom.test.ts`'s fence also walks the module for a parameter _named_
`getEditor` that is not a pre-wrapped seam, which is why `bubble-actions.ts` folds a
host-supplied `getEditor` through `makeEditorSeam` rather than trusting it pre-wrapped.

## Ambient-DOM seams

The editor can live inside a shadow root, and there the ambient `document` lies about
both focus and pointer targets. Three seams exist for that, and each has a mirror-image
failure mode that is why it is worth stating.

### `composedActiveElement` (`menu-dom.ts`)

Focus is tracked with focus/blur events rather than an `activeElement` read, because
the editor can live inside a shadow root where `document.activeElement` is the shadow
_HOST_ and every `contains` test fails. **Every focus read in the module goes through
`composedActiveElement`** — it was the one seam the six sites that read the ambient
document had missed, and in a shadow root that made `focusPanelOnOpen` never focus a
keyboard-opened panel, `deferDocumentRefocus` never reclaim, and every roving arrow
land first/last. `clipboard.ts` was the seventh focus site, and the last: its
`execCommand` fallback captured `document.activeElement` as "previous" and restored
focus to it, so inside a shadow root a copy silently moved the caret from the
ProseMirror surface to the shadow HOST.

The descent is bounded by `MAX_SHADOW_HOPS` (32), and the bound is a SAFETY net
rather than a policy: each hop strictly descends (`shadowRoot.activeElement` is
inside `el`), so a real document nests a handful of roots deep and 32 is far past
anything legitimate. What the bound buys is protection against a synthetic
`shadowRoot` that reports itself forever.

**Roving is NOT a third casualty of the shadow-root topology.** `handleMenuKeys`
reads `e.target` first and only falls back to the composed read, and `roveFocus`
takes its origin as a PARAMETER — so neither needs a document read of its own.
That is why `roving.ts` must not grow one on the theory that `menu-dom.ts`
already has one.

### `eventInsideContainer` (`menu-dom.ts`)

**Every pointer read on a WINDOW listener goes through this, for the mirror-image
reason**: `e.target` is retargeted where `activeElement` is opaque, and the two
window-level pointer gates (the hover tracker's and `TableHandles`' own) were the sites
that missed it — with the failure being silence, not a wrong value.

The seam keeps a cheap `container.contains(e.target)` test and falls back to the
composed read only on a miss, so a same-document move still costs one `contains`. Its
soundness argument is about `trackHoverTarget` alone ("nothing it would have acted on
is lost") — the close path is the half that has to survive it. See
[editor-bubbles.md](editor-bubbles.md).

`scrollMovesContainer(event, container)` is its scroll-side sibling for a capturing `window`
`scroll` listener: it accepts the page (a non-element target, the document or the scrolling
element) and anything inside `container`, and ignores every other scroller. Both table surfaces
use it, so "which scrolls make this geometry stale" has one answer.

`isContainingShadowHost(node, container)` is the `relatedTarget` half of the same
rule: a delegated `focusout` is seen from outside the shadow tree too, so a move
between a surface's own controls arrives with `relatedTarget` set to the HOST, and
`container.contains(host)` is false. Every containment test in the module (the panel
dialog's focus-out, the table grid's roving reset, the band's overlay test, the status
row's expiry hold, the tooltip, and `bubbleFocusLatch`) accepts it — otherwise Tab
between two of a dialog's own fields closed the dialog. The retargeted value cannot
name the node focus went to, so the answer is "still in that tree": the surface stays
open, and the next focusout from outside closes it.

**"Outside the container" is not "off the surface" for either overlay.** `Editor.svelte`
renders `TableHandles` next to the `.tiptap-editor` div it binds as `getContainerEl`, so
`container.contains(handleButton)` is false for every handle — the overlay chrome is a
SIBLING of the container, not a descendant. The gate asked only the container question,
so travelling onto a row or column handle answered "outside", `dropHandles()` unmounted
the button the pointer was reaching, and a click never landed; because `onpointerdown`
shares the handler, a tap could not reach one either. The row/column bubble was
unopenable by mouse in every table, and the unconditional test made the
`.tbl-handle, .tbl-bubble` early return below it unreachable, so nothing in the file
contradicted it. The gate now excludes the overlay through the same seam
(`overOverlayChrome`, local to the surface because the selector is its own), and
`components/TableHandles.dom.test.ts` mounts the two as siblings so the topology under test
is the shipped one.

### `listenOnVisualViewport(handler, events)` (`menu-dom.ts`)

Three sites attach a `visualViewport` listener pair, and the discipline that makes the
pair safe is that add and remove must hit the SAME object. Mobile engines **replace**
the `VisualViewport` when the on-screen keyboard opens or the URL bar collapses, so a
teardown that re-reads `window.visualViewport` targets a different object and leaks
both listeners plus every handler they hold: a retired editor keeps repositioning
panels on every scroll, a retired code-block node view keeps two live `scroll`
listeners per open→close cycle.
`captureVisualViewport()` was the first answer and all three sites kept hand-writing
the add and the remove as separate statements — which is exactly what lets them drift.
The helper is `listenOnVisualViewport`, which closes over the captured object and
returns an idempotent release, so the leak is **inexpressible to reintroduce**. Its
event set stays a parameter (a real UX decision; today every site takes the
`['resize', 'scroll']` default) and its third parameter is the `AbortSignal` all three
sites pass, which joins the pair to a controller. The `window.resize` bridge stays each
surface's own listener, because the window is not the object that gets replaced. The
handler is typed `EventListener` rather than `() => void` so a site can share ONE
handler between this and a plain `window` listener that reads the event.

**The capture is MODULE-PRIVATE, and that is a fence decision rather than a tidiness
one.** Exporting it told callers to "add conditionally and remove from the same
captured value" — an instruction `listenOnVisualViewport` exists to make unnecessary,
because a caller who follows it hand-writes the add and the remove as separate
statements and the second is the half that leaks. `menu-dom.dom.test.ts` bans the call
outside the file BY NAME (the name is what a re-introducing edit writes) and proves
the export is not there.

**`null` is a real answer, not a failure.** `captureVisualViewport()` answers `null` when
there is no `window` (SSR) or no `visualViewport` at all, and the helper turns that into a
no-op release rather than a fault: there is nothing to listen on, so there is nothing to
release, and a teardown path needs no guard of its own.

**No count is written beside the capture.** A stale count beside a "these are all of
them" claim is worse than no count: it goes stale the moment a site moves, and it
then reads as the authority while the doc disagrees. The count lives here and the
code names the CONTRACT rather than the census.

`placement.ts` is the one file outside the `captureVisualViewport` seam still reading
`window.visualViewport` directly, and deliberately — `getViewport()` takes a FRESH
reading per call by design (a stale width would clamp a surface against a viewport that
no longer exists) and attaches no listener. `menu-dom.dom.test.ts` fences every other module
in `src/lib/editor` out by walking the tree (it exempts `menu-dom.ts` and
`placement.ts` by name), and fences BOTH spellings: `captureVisualViewport` as well as
the raw property, since re-introducing the capture and then writing a bespoke add/remove
around it is the same leak wearing the seam's name.

## Every focus read has a home

`asElement` / `asNode` (`menu-dom.ts`) are the realm-safe node accessors:
`instanceof` compares against one realm's constructor, so a node from an `<iframe>`
fails it while being an ordinary node — which made `eventInsideContainer` answer
**false for a move genuinely inside the container** and `bubbleFocusLatch` clear on
every `focusout`, both silently. `asTableCell` already carried a `nodeName` fallback;
these are the rest of that, one home.

`isDetached(el)` is "one home for the check", and it is load-bearing rather than
tidiness: it tolerates a missing `isConnected` (a test double, a partial host polyfill)
and a bare `!el.isConnected` does not — on such a double the bare form answers `true`
and the guarded form `false`, which is an attached node treated as detached. One
exception, and it is a POLARITY exception: `panel-focus.ts` asks "is this CONNECTED"
(a positive test, to decide that focus is parked somewhere real and must be left
alone), where `isDetached` would be a double negative on a path that reads as a
decision about the user's focus.

### `clickTransientAnchor`

`clickTransientAnchor(anchor, container)` owns "build an `<a>`, mount it, click it,
take it back out". The anchor has to be ATTACHED for the click (older Safari/WebKit
ignores clicks on nodes outside the document) and REMOVED afterwards, and the two
copies drifted on exactly the second half: `downloadMarkdownFile` released in a
`finally`, while `openInNewTab`'s trailing `a.remove()` sat on the statement _after_
the throwing one — so a throwing `click()` left a live `<a target="_blank">` in the
caller's container. Actions are documented as throwable (`runContextAction` catches
and logs them), so that is reachable rather than theoretical. The seam defaults a null
container to `document.body` (matching both callers' documented default) and reports
`false` only when there is no body at all, which is the head-phase SSR case.

The default is `lastResortMount`'s to decide, not this function's: one home for
"where does a transient anchor go when there is no container", so a third edit
cannot change one answer and not the other.

Transient mounts otherwise share one rule: `editorMount(editor)` for editor-owned
nodes, `mountFromElement(el)` for element-owned ones (LinkForm's open-link anchor,
which owns no editor accessor by design) — both prefer `.tiptap-wrap`, then the shadow
root, then the body.

### The transient-mount ladder

`lastResortMount` (`menu-dom.ts`) owns "…and if even that fails", which several
sites wrote as a `?? document.body` plus a re-check. **The rule is: the document
body is the last resort, and its ABSENCE is a give-up, not a fallback.**

`document.body` is `null` before the parser reaches it and `undefined` when there
is no document at all (SSR), so `?? document.body` does not by itself produce a
usable node — every such caller has to test the result afterwards and bail, and
the two bail idioms are `false` and `Promise.resolve(null)`: the same answer to "I
could not mount this" in two vocabularies. One function owns the whole ladder, so
a caller passes what it has and gets `null` — meaning "cannot mount" — or a real
target.

**The `DocumentFragment` arm is load-bearing for the shadow-root case.** Inside a
shadow root `document.body` is the WRONG answer — the node would render outside
the tree the host owns — so `mountFromElement` returns the `ShadowRoot` and
`lastResortMount` passes it through untouched rather than prefer body.

The `catch` in `mountFromElement` has a named benign cause (a detached element,
whose `closest` throws), and the `catch` in `editorMount` names the same one (a
detached view). Neither falls through to a hand-written `?? document.body`: the
ladder is the only route to the body, so the one rule about the body's absence
has exactly one home.

### `observeSize`

`observeSize` binds a `ResizeObserver`'s guard to its own release, the same
argument as `listenOnVisualViewport`: **guard and release are the PAIR**, because
an observer outliving the binding it was made for measures a node nothing reads.
A `ResizeObserver` fires on a detached node too, and an `$effect` cleanup can run
after a re-init has already bound a new observer, so the two halves have to travel
together.

That is what makes them INEXPRESSIBLE to get wrong separately: a caller passes the
element and gets ONE function back, and there is no way to construct an observer
here and tear it down somewhere else. The release is idempotent, because
`disconnect` on an already-disconnected observer is a no-op in every engine but the
latch makes the double release harmless by construction rather than by
specification.

Two smaller facts are load-bearing. `observe` returns a no-op when
`ResizeObserver` is ABSENT rather than throwing, so a caller in an environment
without one (jsdom, an old webview) needs no guard of its own. And the callback
receives the element, so an identity re-check reads as
`if (openPanelEl === observed) …` rather than closing over a variable the observer
and the binding could disagree about.

**It watches ONE element, and a content observer is a different tool.** The scroll-more
hint ("More below") is not fed from here. It used to be, through a second `observe`
argument aimed at the container's first child, and that argument is the case this
section is about: a `ResizeObserver` on a child reports the child's own BOX, so a
child whose box is the content — which is what the editor's blocks are once the
scroller is pinned at its clamp — resizes nothing when text is typed into it. The
hint is fed by three invalidation edges instead: the caret tick (typing is a transaction, which
`mount-editor.ts` already coalesces into one frame), a `childList`-only `MutationObserver` on the
container (a node that appears without a transaction behind it), and the size observer above for the
box itself. The measurement itself is a `$derived`, so no handler reads layout synchronously. The
`subtree`/`characterData` halves of that observer are gone: they delivered a record per keystroke
for a fact the caret tick already announces one frame earlier. The extra-target argument had no
caller left and was deleted rather than kept as a second spelling.

### The caret-placement seam

The link/image actions act on the HOVERED element, not the caret — the caret is
wherever the user last clicked, so the caret is placed on the element first. Two
helpers do that, and they share their pieces:

- `posOfElement` is the ONE `posAtDOM` call, so the try/catch lives once. Any
  throw maps to `null`: ProseMirror surfaces a detached anchor as a `RangeError`,
  but other error types from a stale anchor must degrade to the same silent
  no-op rather than crash the click.
- `positionInDoc` is the ONE bounds check. `undefined` is `true` and that is the
  point, not an oversight: the size cannot be read from a test double or an
  editor mid-teardown, and every caller has always treated that as "no check"
  rather than "refuse".
- `docSize` is the ONE read of the document's end position, including the
  `as { content?: { size?: number } }` hole that a minimal editor double needs.

`selectElement` and `selectImageElement` are the twin pair, and they differ in one
step: the image variant has to find the image node itself, because a leaf node
reports its position one step after its start (hence the `+1` retry). Both carry
the same `warn` flag, which is what makes a detached anchor findable — the call
site that consumes the answer (`context-menu.svelte.ts`) returns `false` with no
breadcrumb of its own, so without the flag a detached image anchor was a dead
click with nothing anywhere. `warn: false` is for the callers where a detached
anchor is a NORMAL outcome (`table-commands`' `focusCellAt`, where the band was
just deleted).

## The per-keystroke reads (measured, not estimated)

`readToolbar` and `refreshContextMenu` are the only things that run on every
keystroke, so they are the only places where a constant factor is worth arguing about.
Measured against the real client extension set on the same editor instance both sides:

|                                                    | before  | after       |
| -------------------------------------------------- | ------- | ----------- |
| `readToolbar`, collapsed caret                     | 99 µs   | **60 µs**   |
| `readToolbar`, whole-document selection, 400 paras | 3.14 ms | **1.55 ms** |

Two changes, both in `toolbar.svelte.ts`:

- **One `editor.can()`, not two.** `CommandManager.createCan()` rebuilds the entire
  chainable command table per call — a fresh transaction, a `createChainableState`,
  then `Object.entries(rawCommands).map(…)`, `Object.fromEntries(…)` and a spread over
  every registered command. Two calls per keystroke measured 53.5 µs against 20.7 µs
  for one reused instance, and the chain is stateless with respect to the undo/redo
  probes.
- **The align probe is one walk, not eight.** `isActive(state, { textAlign: a })` with
  a truthy-but-unknown name falls through to `isNodeActive(…) || isMarkActive(…)`, so
  each of the four candidate values cost two full `nodesBetween` walks over the
  selection. The mark half is provably dead: `type` is null there, so it keeps every
  mark range and then requires `objectIncludes(mark.attrs, { textAlign })`, and
  `TextAlign` is configured for `['heading', 'paragraph']` — two NODE types, so no mark
  in the schema declares the attribute. `activeAligns` reproduces the node half verbatim
  and `toolbar.align.dom.test.ts` pins that schema invariant AND pins behavioural
  equivalence against `editor.isActive` across a matrix of selection shapes.

The mark probes and the two `getAttributes` calls deliberately stay: they carry
tiptap's coverage semantics, and they cost ~0.6 µs and ~0.1 µs respectively on the
collapsed-caret case that every keystroke actually is.

`refreshContextMenu` has the mirror-image problem, and the fix is a trap. It replaced
`contextMenu` unconditionally per keystroke, invalidating the bubble's
`actions`/`tableActions` deriveds, `contentKey`, and a re-render that re-probes
`isActive` per mark toggle. The obvious fix — reuse the epsilon guard
`repositionContextMenu` already has — is **wrong here and must not be applied**. That
guard is safe on the reposition path because it only suppresses a sub-pixel MOVE: the
anchor shifted and the content did not. On the per-keystroke path the content is the
selection, and `ContextBubble.bubblePressed` re-probes `editor.isActive(…)` on every
render — which happens _because_ the identity changed. Staleness in a toggle is worse
than a redundant re-render. The guard is `sameContextMenu`, which compares the FULL
observable identity — type, anchor element, `x`, `y`, `below`, `href`, `src`, and the
selection range — and skips only a genuinely identical replacement. Making the selection
range part of the target is what makes the skip safe, and it is not bookkeeping:
`ContextBubble.anchorExtra` already keys the copy confirmation on it, so a stale timer
could not confirm a different range's copy.

**The SCROLL frame is the third per-frame read, and the keystroke argument does not
cover it.** `repositionContextMenu` runs from `doc-listeners.ts`'s capture-phase window
scroll/resize bundle, so for as long as a text bubble is open it runs once per frame on
**every scroller on the page** — and `coordsAtPos` is the layout-forcing call. Two
decisions wanted the same box (is the anchor still visible inside the container, and
where does the bubble go) and each read it separately, for four `coordsAtPos` a frame.
It is one `readSelectionGeometry`, threaded into both, and gated on the target: a
link/image bubble is anchored to an element and takes none of it, so the shared read
must not become a cost that path never had. `repositionTextBubble` is its own function
precisely because the geometry has to be read before the branch is known to be worth
reading.

`mount-editor.ts` coalesces both `transaction`- and `selectionUpdate`-driven refreshes
into one shared rAF (`scheduleUiRefresh` calling the immediate
`refreshContextMenu`/`refreshToolbar`): selection changes always ride a transaction in
tiptap, so an immediate read per event would probe every mark (and re-run `coordsAtPos`)
twice per keystroke. A host that replaces the shell does the same with `createRafCoalescer`,
which is on `internals`.

## The reactive edge the `editor` prop does not provide

`panel-focus.ts#resolveActiveEditor` used to justify the `editor` prop with a claim that was
**false**: that "`getEditor` is a plain closure over the shell's `$state.raw` instance, and a
`$derived` that reads through a plain function does not track the value behind it." A `$derived`
that calls a plain function which reads a `$state` **does** register the dependency —
measured directly while fixing this: a `$derived` returning `getState()?.n ?? -1` recomputed
from `-1` to `7` on nothing but a write to the `$state.raw` behind the getter. Indirection
does not break tracking.

So the prop is about ORDERING, not tracking: `Editor.svelte` re-binds it on mount and on the
load-failure retry, so reading it makes the surface itself re-evaluate. Both inputs are real
edges, which is why the getter stays a fallback rather than becoming an error.

**What neither input tracks is the CARET.** `editor.isActive('table')` and
`editor.state.selection` read ProseMirror, not Svelte, so no amount of prop plumbing makes a
`$derived` containing one re-run when the selection moves. `state/caret-tick.svelte.ts` closes
that gap: a `$state` counter bumped from the editor's own rAF-coalesced per-transaction
refresh (`mount-editor.ts#scheduleUiRefresh`), read inside `ContextBubble`'s `tableActions`
and `headerState`. Those two deriveds previously leaned on an accident — every caret move
that could change the answer also rewrote `bubble.contextMenu` — which stopped being true in
one reachable way:

- an anchor (link/image) bubble carries no selection at all, so no transaction touches its
  `contextMenu` while it stays open.

This list used to carry a SECOND bullet — "`sameContextMenu` skips the write when every
observable field is unchanged, so a caret move inside one visual line does not rewrite it" —
and that bullet was false. `sameContextMenu` compares `selFrom`/`selTo`, and a caret move
changes them, so **every** caret move through a text bubble rewrites `contextMenu`; that is
precisely why the mark toggles used to work by accident. Leaving it in was not harmless: a
reader who believed the write was skipped would reasonably treat the counter as redundant for
text bubbles and remove it, which is the one edge that carries them. `ContextBubble`'s comment
and `state/caret-tick.svelte.ts` both record the correction.

The visible consequence was a table section that appeared or disappeared wrongly, and header
toggles carrying an `aria-pressed` describing a row the caret had left. The bump is inside the
coalesced frame so a consumer cannot lag the toolbar by one.
