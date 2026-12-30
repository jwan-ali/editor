# Editor keyboard contract

`roving.ts` is the single source for the wrap math (`wrapIndex` — `-1` on
empty/non-finite, never a bogus `0`), focus roving (`roveFocus` — from nowhere, Down lands
first, Up lands last; disabled/hidden items are skipped), Escape-to-close (`handleEscape`),
the arrow-to-direction mapping (`arrowAxis`), and the floating-menu keydown shape
(`handleMenuKeys`: Escape closes and refocuses the
trigger, Tab/Shift+Tab dismisses without trapping so the browser moves focus out, arrows
rove). A DIALOG with several controls opts out of the Tab half through
`PANEL_TRAITS[id].dialog` (find and link): dismissing on Tab made every control after the
first field pointer-only, so Tab stays native and the panel closes when focus LEAVES it.
A `dialog` BUBBLE (link card, link form, alt-text form) does the same: see
[A dialog bubble keeps Tab](#a-dialog-bubble-keeps-tab).

Consumers: panel state (`panelKeys` — Escape closes even from inputs and `preventDefault`s
so the mount handler skips its double-close; the find bar's own inputs stopPropagation
first), the toolbar itself (arrows + Home/End among its buttons), the palette menus
(arrows + Home/End among swatches), the code-block language menu, and the table grid.

## The roving contract

`roving.ts` has one piece of arithmetic, one filter, and one origin rule, and
the three of them are what every floating surface inherits.

### The wrap maths

`wrapIndex(index, length, delta)` is `((i + delta) % len + len) % len`, and it
answers `-1` when there is nothing to rove to — a non-finite input or an empty
list. **The `-1` is the point**, not an oversight: it is not a valid index, so a
caller cannot mistake it for one and land on an unrelated row. The double
modulo is what makes the negative case work, so `delta: -1` from the first item
wraps to the last rather than to `-1`.

### The roving-tabindex convention

**From nowhere, Down lands first and Up lands last.** That is the convention
every surface inherits, and it is why the roving special-cases "not in the set"
rather than treating it as an error: a keydown that arrives while focus is
outside the set is not a mistake to report, it is a request to ENTER the set,
and the direction decides which end it enters from.

`focusEdge` (Home / End) reuses the same maths rather than spelling a first/last
lookup of its own, so every floating surface jumps identically.

### The item filter

`rovingItems(container, selector)` collects the rovable rows in DOM order, with
everything the user cannot land on filtered out. **A disabled, hidden or
`aria-disabled` item is not rovable**, because landing on one looks like stuck
focus. The filter has three arms — the `disabled` attribute, `hidden` /
`aria-hidden`, and `inert` — and one exception: TipWrap's disabled-action proxy
(`span.ed-tbc[tabindex]`, a plain focusable span exposing the tip + label of
an action whose inner button left the tab order) STAYS rovable. It is the
keyboard path to an action the mouse cannot reach.

**The filter is extracted so the EMPTINESS question can be asked before the
consumption decision.** `handleMenuKeys` has to know whether there is anything to
rove to before it decides to swallow a keystroke, and asking it once also means
the set is collected once per keypress instead of once to decide and again to
act.

### The origin rule

Where to rove FROM is a question with two obvious candidates, and both are wrong in general:

- `e.target` is right for a listener bound inside the same tree and WRONG at a
  shadow boundary, where the target is retargeted to the shadow HOST. That host
  is not one of the items, so the index is `-1` and every arrow press lands on
  the first (or last) item instead of advancing.
- `composedActiveElement()` is right at a boundary and wrong when focus is
  elsewhere entirely — a keydown reaching a menu whose items are not focused —
  where it points at an unrelated surface.

**The origin is chosen relative to the SHADOW BOUNDARY, not the document.** The set the roving
acts on is the container's own items, and the origin has to be a MEMBER of that set — so the
composed read is the candidate that crosses the boundary (`composedActiveElement` descends through
open shadow roots, bounded at 32 hops), and the event's own target is the candidate that is right
when the boundary is not involved. A nullish-coalescing form (`e.target ?? composedActiveElement()`)
cannot express the split, because at a boundary the retargeted host is not null: the coalesce never
reaches the composed read, the host is not one of the items, and every arrow press lands on the
first (or last) item instead of advancing.

So the answer is whichever candidate actually IS one of the items, tested against
the same set the roving will act on. Order is only a tie-break: `e.target` first,
being the cheaper read and correct whenever it is a member. A candidate from
another document is not a candidate either — `asElement` answers it by capability
rather than by `instanceof`, so a node from another realm is rejected as "not one
of ours" rather than crashing the walk.

The origin rule also resolves an INNER target — a lucide `<svg>` inside a button
— through `closest(selector)`, so focus sitting on a descendant roves from the
matching ancestor instead of restarting at the first item. That is why the
collected set carries its SELECTOR alongside its items: both the origin rule and
the roving need it, and a bare array would force one of them to re-derive it.

## The axis a surface CONSUMES is the axis it DECLARES

`arrowAxis` is the one mapping from a key to a roving direction, and it takes the axis as
an argument (`'vertical'` default, `'both'` for a genuinely two-dimensional surface,
`'horizontal'` for a single horizontal rail). That third value exists because the two
halves had drifted apart in both directions, and neither could see the other from its own
file — the axis is in the markup's `aria-orientation` and in the handler's behaviour:

- The toolbar declared `aria-orientation="horizontal"`, `preventDefault`ed **all four**
  arrows and stepped ±1 in DOM order. So ArrowUp/ArrowDown moved horizontally and, being
  consumed, took page scrolling away from a keyboard user with focus in the bar — which
  matters here because the editor sits inside a tall scrollable card. It now consumes
  Left/Right only, via `arrowAxis(e, TOOLBAR_ARROWS)`.
- `Swatches` is a `role="menu"` on a `flex-wrap` **row**, so horizontal by layout,
  and inherited the `'vertical'` default: ArrowLeft/ArrowRight were neither consumed nor
  acted on, while Up/Down stepped sideways along the strip — the inverse of the spatial
  mapping ARIA expects, and a composite widget a keyboard user cannot traverse in its own
  orientation. `PalettePanel` now passes `arrows="both"` to `PanelShell`, which threads it
  to `panelKeys`.

`PanelShell`'s `arrows` is a prop rather than a constant in `panel.svelte.ts` because the
axis is a property of the surface's CONTENT, which is why it sits beside that surface's
`role`. The rule is the pair and neither file can assert it alone, so the fences do:
`Toolbar.dom.test.ts` dispatches real keydowns at a MOUNTED bar and reads `defaultPrevented`
against the container's declared `aria-orientation`, and `PalettePanel.dom.test.ts` asserts
focus MOVES on all four axes — focus movement rather than consumption, because the defect
consumed the vertical arrows and so a consumption-only fence saw nothing.

**The two BUBBLES repeated the toolbar's defect, and fixing it needed the axis to be DERIVED
rather than passed.** `handleBubbleKeys` hardcoded `arrows: 'both'`, so both
`ContextBubble`'s action row and `TableHandles`' band bubble declared
`aria-orientation="horizontal"` and consumed all four arrows: Up/Down roved SIDEWAYS along a
single-row flex pill — the inverse of the spatial mapping ARIA expects — and, being consumed,
took page scrolling away from a keyboard user in a tall scrollable card. `Toolbar` had already
been repaired for exactly this, which is why the fix took the same shape rather than a new one.

The options type had **no `arrows` member at all**, so no caller could opt out; it does now. But
passing it would have left the same defect one edit away, because the half that makes it a rule is
already in the markup. So `BubbleShell` derives the axis from its own `role` — a
`dialog` (controls that genuinely stack) is `'both'`, a `toolbar` is `'horizontal'` — and
the same derivation supplies `aria-orientation`, so the declared axis and the consumed one
are one value. `orientation` is not a prop: as a separate prop a caller could state
`role="dialog"` with `orientation="horizontal"`, and no test of the real call sites would
catch a combination nobody uses.

The one exception is stated at the call site rather than inferred: the **link preview card** stacks a
URL above a row of action buttons, so it really is two-dimensional, and `ContextBubble` passes
`arrows: 'both'` for it with a note that reflowing the card to a single row must drop that to
`'horizontal'` with it. `BubbleShell.dom.test.ts` now carries the same mounted
`defaultPrevented`-vs-`aria-orientation` fence `Toolbar.dom.test.ts` has, plus the form-surface and
explicit-override arms.

## A nested component must NOT add its own arrow-key handler

The event still bubbles to the panel's, so focus would move twice. `PanelShell`'s
`panelKeys` owns arrows/Home/End for the whole panel via `PANEL_ROVE_SELECTOR`; a nested
handler is a double-step. `Swatches` correctly registers none — and that deferral is now
PAIRED with `arrows="both"` on the `PanelShell` call, because deferring the axis to the
panel is only correct once the panel has been told which axis the surface has. The comment
in `Swatches` that recorded the deferral read as though it were self-sufficient, and a
reader could not have supplied the missing half.

## The toolbar is one Tab stop

Arrows and Home/End move among its controls; Tab and Shift+Tab leave it (the ARIA toolbar
pattern). `toolbar-tab-stop.ts`, attached to the bar, keeps `tabindex="0"` on one control: the
one last focused, or before that the first enabled button. It watches the DOM, because
`disabled` flips as the caret moves and each flip swaps a button for its TipWrap proxy. So a
rove selector matches a proxy by having a `tabindex`, not by its value.

## A dialog panel keeps Tab

A menu is one tab stop, so dismissing on Tab costs nothing. A DIALOG is not: the find bar
has option toggles, steppers, a close button and the replace row after its search field,
and the link panel has a second field plus Apply/Cancel. The shared dismissal made all of
them pointer-only — focus started in the search field, so the first Tab closed the bar.

`PANEL_TRAITS[id].dialog` says which contract a panel follows: `false` (the default, menus)
focuses the trigger and closes on Tab, so the browser moves on from where the menu was opened; `true` (find, link) leaves the key to the browser
so focus moves through the panel's controls, and `PanelShell`'s `focusout` closes the panel
once focus lands on a node OUTSIDE it — otherwise Tab walked into the page behind an open
dialog. A focus lost to nowhere (`relatedTarget` null: a window blur, a click on the panel's
own padding) does not close. Dialogs also close on Escape, on their own close button and on
an outside pointerdown.

## A dialog bubble keeps Tab

`BubbleShell` derives this from its `role`, as it does the arrow axis. A `toolbar` bubble (the
action rows) is dismissed by Tab. A `dialog` bubble passes `nativeTab`, so `handleBubbleKeys`
leaves the key to the browser, and the shell closes the bubble once that Tab has put focus on a
node outside it.

It differs from `PanelShell` in one way: only a departure caused by TAB closes. A bubble form's
Cancel, Apply and Escape hand focus back to the document while the shell is still a `dialog`, and
closing on any `focusout` would take the preview card away with the form. The shell calls the
caller's `onfocusout` before `close`, so the focus latch is released and the close does not pull
the caret back from wherever Tab went.

## A surface that closes on Escape claims the press

The kit's `Dialog` and `Drawer` listen for Escape on `document`, so a press that closes something
in the editor would close the host too. Every handler that closes on Escape calls the kit's
`claimEscape(event)`, and only when it closes something: an idle Escape must still reach the host.
`escape-claim.test.ts` fails on a file that reads the key and does not claim it. It cannot see a
surface that never reads the key, so each surface that opens something needs its own test.

A table handle keeps focus when clicked, outside the bubble it opens, so `BubbleShell` never hears
that press. `TableHandles` and `TableCellHandle` listen on `document` in the capture phase, skip a
press inside the bubble, and answer only a press the editor owns (`pressIsForEditor`,
`menu-dom.ts`). A live row or column drag takes Escape from anywhere.

- `stopPropagation` does not do this job. The dialog is portaled to `body`, so Svelte's delegated
  handlers run on `document`, the same node as the dialog's listener.
- `defaultPrevented` does not either: ProseMirror prevents every Escape in the text.
- The claim has to happen before the dialog's listener runs. A readonly editor's keydown listener
  is on `document` and registered after it, so `mount-editor.ts` claims for it in a second,
  capture-phase listener.
- The tooltip claims the press it is dismissed by, as the kit's own tooltip does, so the first
  Escape hides the tip and the next one reaches the dialog. It listens on `document`, where the
  dialog's listener is the older one if the editor mounted after the dialog opened, so it is bound
  in the capture phase. It still prevents no default: an editor panel behind the tip closes on that
  same press.

## Escape, then Tab, leaves the document

Tab indents in a code block and moves between cells in a table, adding a row at the last one, so it
never leaves either (WCAG 2.1.2). Escape hands the next Tab or Shift+Tab to the browser
(`tab-exit.ts`). Any other key, a press or a blur ends that. It works wherever the caret is, but
only matters where Tab was taken.

- It runs from `handleDOMEvents.keydown`, ahead of every keymap. Returning `true` there keeps the
  key from ProseMirror without preventing its default; `handleKeyDown` would prevent it.
- In a code block or a table the first Escape is claimed, so a kit dialog stays open for it and
  closes on the second. Elsewhere it is not claimed.
- A Tab whose target is a control inside the document (a code block's frame, a task's box) is
  always the browser's. That frame is where Tab goes first after Escape, and the caret has not
  moved: without this the next Tab indented or added a row from there.
- The surface is described by a sentence saying so (`labels.tabExitHint`), in edit mode. The
  same element shows at the bottom edge once a Tab has been kept in a code block or a table, and
  goes on the next key, a press or a blur. So a sighted keyboard user is told when it matters,
  and nobody else sees it.

## An IME owns Escape and Tab while it is composing

`isComposing` (`roving.ts`) is checked by `handleEscape`, by `handleDismissKeys`' Tab arm,
by `escapeToClose` (`panel-focus.ts`), by `editorKeydown` (`mount-keyboard.ts`) and by
`findInputKeys` (`FindPanel.svelte`). Five sites, one predicate — because the module's own
rule is that a seam its callers duplicate is not a seam, and this one has four consumers
plus the mount path.

**The find bar's fields are the case that is not a dismissal key.** `findInputKeys` owns
`Enter`/`Shift+Enter` (step, replace) there, and during a composition `Enter` COMMITS the
candidate — so stepping on that keydown jumps the selection against a query string that
does not yet contain the composed text. The guard therefore covers the confirmation key as
well as the dismissal ones wherever a text field owns the binding.

**What it is for.** The browser reports a `keydown` for every keystroke during a
composition, and the keys this module acts on are the input method's while it runs:
`Escape` cancels the candidate window in most IMEs, `Tab` cycles candidates in several, and
`Enter` commits the candidate. Closing the find bar or the link form on a dismissal key
throws away a half-typed word, and `handleEscape`'s `preventDefault` is worse — it cancels
the composition in the field being typed in. That is why the guard is not a blanket "let
IMEs through": it sits on the keys that belong to the input method specifically, and
`handleMenuKeys`' arrow handling is untouched.

**ProseMirror is not a net for this.** Its own `editHandlers.keydown` opens with
`inOrNearComposition(view)`, which is why the slash palette was always safe — but every
handler here is a raw DOM listener, and `inTextField()` is no substitute because the
editor's own `contenteditable` is deliberately exempt from it. That exemption is exactly
where a user composes Japanese, Chinese or Vietnamese.

**The composition guard and the typing guard answer DIFFERENT questions, and neither is a
blanket "let the key through".** `isComposing(e)` asks "is this keystroke part of an IME
composition?", and it reads a boolean on the event, so it has no failure direction at all.
`isTypingTarget(e.target)` asks "did this press land in a text field?", and it probes the DOM,
so it has one — and it fails OPEN (see
[A probe whose failure has a safe direction](#a-probe-whose-failure-has-a-safe-direction-must-return-the-safe-one)).
The composition guard covers the two DISMISSAL keys; the typing guard covers the ARROWS. A key
that is exempt from one is not thereby exempt from the other: an Escape pressed inside a
composing field is the input method's, and an Arrow pressed inside a plain text field is the
field's.

**The non-vacuity half matters here.** "Escape does nothing" would satisfy a fence that
only checked the composing case, so `roving.dom.test.ts` asserts the same keys still dismiss
outside one, and `mount-editor.dom.test.ts` asserts each arm leaves the event
`defaultPrevented === false` — which is both the proof the arm never ran and the property
that actually matters, since a swallowed keystroke is what breaks the IME.

## Escape and Tab are NOT the same callback

**Escape and Tab are separate, and a surface where they were the same is a bug the
docstring did not describe.** The contract is "no return-focus is needed" for Tab, because
the browser is about to move on by itself — but `buildLanguageMenu` passed the same `close`
for both keys, and its `close(true)` refocuses. That is harmless for a panel trigger and
actively wrong for this one: the code-language trigger is a button INSIDE the ProseMirror
document, so refocusing it put focus back inside the `contenteditable` and the browser's
next Tab stop was a control in the document — the user was teleported backwards out of
wherever they were tabbing to and into the code block they were editing. `onTabOut` is a
separate callback now, so the panel consumer (which already passed a non-refocusing close)
and the code-block menu no longer disagree about a shared handler.

**Dismissal is not a typing-target question, and the guard that swallowed it is the
lesson.** `handleBubbleKeys` and the panel slot both open with `isTypingTarget`, because
arrows must not be hijacked inside a text field. That guard also sat ABOVE the Escape/Tab
handling, because Escape and Tab reached it through `handleMenuKeys` rather than ahead of
it. So Tab out of the bubble's link form (URL, display text, alt) was consumed by nothing
at all: focus left the `role="dialog"`, the blur-close is exempted while `contextLinkOpen`
is true, and the bubble stayed mounted describing a selection the user had left — with no
dismiss and no caret reclaim. The same shape hit the panel-slot link panel.

The fix is `handleDismissKeys`, extracted so the two keys are handled _before_ anything a
caller puts above them, and called from three places. A guard one level up silently
reaching keys it was not written for is the recurring failure here: the guard was correct
about ARROWS and was never asked whether it was correct about dismissal. `panelKeys` keeps
its own Tab arm (scoped close, no `preventDefault`, no trigger refocus) because the panel's
Escape arm carries policy — the `find`/`link` trigger-refocus exception — that a shared
helper does not, and collapsing those two would have been the wrong repair.

**A bubble's dismissal is ASYMMETRIC, and the asymmetry is the point.** (Tab dismisses only a
`toolbar` bubble; a `dialog` one [keeps it](#a-dialog-bubble-keeps-tab).) Escape reclaims the
caret — a bubble has no trigger, so the document is the only thing to send focus back to — and
Tab does not, because the browser is already moving focus somewhere else and yanking it back
would trap the user. That is why the dismissal arm reads the key it saw rather than refocusing
on every dismissal. See
[editor-focus.md](editor-focus.md#the-seam-focuseditor-and-deferdocumentrefocus).

## Consuming a key means moving something

**A keydown handler that consumes a key has to actually consume it, and a roving key is
only consumed when there is something to rove.** `handleMenuKeys` returns `true` for "I
handled this, stop", and its roving branches reached that answer with a null `container`:
`focusEdge` and `roveFocus` both early-return on one, so Home/End and the arrows
`preventDefault()`d and reported `true` having moved no focus at all. That swallows a
keystroke the browser still wanted — and it is reachable, because the panel slot can name a
menu whose `openPanelEl` is not bound yet, or has just been released by a displaced panel's
unmount while the keydown that displaced it is still being dispatched.

The guard sits BELOW Escape and Tab, which stay above it on purpose: both close the surface
and both still work with no container, so refusing them would strand a panel open.
`handleBubbleKeys` had carried the same guard all along, and the two halves of one contract
disagreeing is what made it worth fixing in the base function.

**A null container was half the condition, and that half is the other one.** A LIVE
container whose rows all filter out is the same defect one render away, and it was still
consuming. A find-family panel mid-upload, the `Whole word` state that disables its
neighbours, a host whose `menus` config resolves to no actions — each gave a dead arrow key
that moved no focus and let the page scroll not either. The guard now asks whether there is
anything to ROVE TO, via a `rovingItems` helper shared with `roveFocus`, which is also what
stopped the per-keypress `querySelectorAll` from running twice. The test asserts BOTH shapes
and adds the converse — a populated menu must still consume, or the fix would pass by never
consuming.

**A non-empty set is still only a promise of a move.** Every collected row can be
un-focusable — CSS `display:none`, a hidden ancestor — and `focus()` on one is a silent
no-op. So the roving branches attempt the move FIRST and consume only when
`roveFocusItems` reports that focus actually landed (via `focusMoved`); `preventDefault()`
sits after that answer. That is the same contract one state further along, and it is why a
fixture whose buttons cannot take focus correctly reports "not consumed" rather than being
fixed by loosening the rule.

The table grid was a third site and it disagreed with itself: its `Home`/`End` branch
defines an answer for the no-cell case (the preview row) so it can consume unconditionally,
while the arrow branch had `preventDefault()` above its `if (!cell)` guard and so consumed a
key having moved nothing. Same defect, one file over, and the inconsistency inside a single
function is what gave it away.

## A probe whose failure has a safe direction must return the safe one

`isInert` asks "is this element unfocusable?", so its `catch` must return `true` — returning
`false` admits an item whose `focus()` is a silent no-op, which is the stuck-focus symptom
the whole roving filter exists to prevent. `isTipProxy` returns the same literal with the
opposite meaning (it asks "may I rove onto this proxy?", so no means skip). Both now return
the value that skips, and the test asserts the direction rather than the literal.

**`isTypingTarget` fails OPEN, and the two probes disagree because the QUESTIONS do.**
`isTypingTarget` asks "is this a text-entry field?", and a target it cannot read is not one, so
its `catch` returns `false` and the guard does not suppress the arrows. `isInert` asks "is this
element unfocusable?", and an element whose inertness cannot be established must be treated as
unfocusable, so its `catch` returns `true` and the item is skipped. Each returns the answer that
makes the CALLER's decision safe: the typing guard exists to stop the arrows being hijacked inside
a field, and an unreadable target is not a field; the filter exists to keep the roving off an item
whose `focus()` would be a no-op, and an element whose inertness cannot be read is one whose
focusability cannot be established.

**The composition guard has no failure direction at all**, because it reads a boolean on the event
rather than probing the DOM: `isComposing(e)` is `e.isComposing === true`. The IME guard therefore
cannot fail OPEN or CLOSED, and it does not have to pick a direction — see
[An IME owns Escape and Tab while it is composing](#an-ime-owns-escape-and-tab-while-it-is-composing).

## Two symbols keep the surrounding contract single-sourced

**`isRovingNavKey(e)` is the one "is this a navigation key we own, and does it carry no
modifier" test**: `isNavKey(e)` plus the modifier exemption, with both halves exported. The
toolbar and the table grid each spelled it by hand beside the module that owns it (the
toolbar enumerated the four arrows plus Home/End, the grid six keys), and the grid cannot
call `handleMenuKeys` at all — a spatial grid that wraps reads as a bug — so without a
shared predicate a future navigation key gets the modifier exemption in every panel and
silently steals it in the grid.

The predicate was only ever HALF shared: two of its three consumers pre-guarded with the key
test and then called the predicate, so `Home || End || startsWith('Arrow')` appeared three
times against one definition — a new navigation key reached the toolbar (which has no
pre-guard) and was silently dropped by the other two. The slash palette needed the same
split for a fourth spelling (a four-way enumeration beside the one modifier test it could
not share, since it deliberately EXCLUDES shift).

**The PREFIX was the one spelling the file could not fence.** `roving.dom.test.ts` fences
`startsWith('Arrow')` to `roving.ts` — but `roving.ts` itself spelled it twice, once in
`isNavKey` and once a hundred lines below it in `handleMenuKeys`, and a fence on the FILE
cannot see the two occurrences inside it. A fence that can only see the file is a fence on
the file, not on the definition. The prefix is now one module-private `isArrowKey`, and
`isNavKey` — the seam's answer to "is this a navigation key" — is the one that reads it.

The modifier exemption itself swallowed Shift+Arrow / Shift+Home / Shift+End until the palette's
local `isNavKey(e) && (ctrlKey || metaKey || altKey)` was replaced with the shared
predicate. A bare `ctrlKey || metaKey` scan is deliberately NOT the fence —
`mount-keyboard.ts`'s three modifier-COMBO branches and the palette's own `modified` binding
for Tab/Enter all read the same way and answer a different question, so the offence is the
PAIR.

### The keydown handler is a MODULE-LEVEL function, not a closure's interior

`mount-keyboard.ts`'s `editorKeydown` was 145 lines of five bindings, two scoping regimes
(document vs wrapper) and the readonly arbitration — and it was a CLOSURE inside
`wireEditorInstance`, so its dependencies were whatever that function happened to have in
scope. It is now `createEditorKeydown(ctx)`, with the dependency set NAMED in an
`EditorKeydownCtx` record, and the three helpers it shares with the portal bridge
(`isModCombo`, `inTextField`, `contextTargetAtSelection`) are module-level functions
beside it.

**Naming the set is the point.** A closure's dependencies are invisible until you read its
body top to bottom, and a 500-line function whose interior is 145 more lines is where a
reader stops looking. The named record also says what the handler actually needs, which is
the question a rewiring host asks.

The handler is built AFTER the instance exists, because it reads the editor — a closure
captured `editor` by reference and got that for free; a record cannot.

### Enter is dispatched ABOVE the roving gate

**`isRovingNavKey`'s key set is `Home` / `End` / `Arrow*`, which does NOT include Enter — so
a caller that routes Enter through it makes the Enter branch dead code.** The slash palette
did: its Enter arm sat below `if (!isRovingNavKey(event)) return false;`, so Enter returned
`false` at that guard, `@tiptap/suggestion` has no Enter fallback, and ProseMirror's
`baseKeymap` split the block instead of running the highlighted command. The awkward part is
that nothing was wrong anywhere you looked: the guard is correct, and `roving.dom.test.ts`
**asserts** `isRovingNavKey('Enter') === false`, so the fence confirmed the bug.

**A shared predicate that rejects a key is a statement about which keys a caller must handle
BEFORE it, and that ordering is invisible in the predicate's own file.** Enter is therefore
dispatched above the roving gate, which is also what makes the gate's own comment true again.

The fence for it is a SHAPE, on the ordering, because the behavioural chain is not
constructible from a test: `onKeyDown` gates on the popup state's `items`, which
`@tiptap/suggestion` fills only after an async `items` fetch, and activating a real
suggestion mounts `SlashCommandList`, which renders `@lucide/svelte` leaves that a suite
stubs as plain objects. `roving.dom.test.ts` fences the key set with the PREFIX FORM rather than
"no `Home`/`End` anywhere": a consumer legitimately has to tell Home from End once it passes
the guard, so a per-key `===` after the gate is dispatch, not a second spelling of the set,
while `startsWith('Arrow')` has no such use.

**The modifier test is the arm's OWN, and it has to stay that way:** the shared
`isRovingNavKey` cannot express "Enter, but not Shift+Enter", so hoisting the arm above that
gate does not inherit its modifier handling. **Shift+Enter is explicitly NOT a selection** —
it is a soft line break and falls through to the editor. The palette's `modified` flag covers
Ctrl/Meta/Alt but deliberately excludes Shift, because Shift is load-bearing for the Tab
branch, so the Enter branch tests `shiftKey` itself.

The slash palette adds Home/End, Tab selects the active item (like Enter — without this Tab
would fall through to the editor with the palette still open), Shift+Tab dismisses the
suggestion without invoking the editor's tab fallback, and resets the selection to the
first **selectable** row whenever the query changes (the uploading Image row is never
selectable, so index `0` would be a dead stop).

## `bubbleFocusLatch`

`bubbleFocusLatch` is the shared `focusout` handler that clears a "focus is inside me" latch;
the two bubbles each carried a byte-identical copy of it, comment included. The keydown
wrapper was extracted precisely to stop that class of drift, and the latch was left behind —
which is the higher-stakes half, since both bubbles' close paths gate their
`deferDocumentRefocus` reclaim on the value it writes, so a divergence either steals the caret
back or strands it on `<body>`.

**The rule it encodes is module-wide, so it is fenced module-wide.** A `focusout` fires on the
node being LEFT and bubbles, so on any ancestor-bound handler the event's own `target` is inside
the container for EVERY event that can arrive — a test on it is true by construction.
`relatedTarget` is where focus moved TO, and it is the only read that can tell "roving between
two of my controls" from "focus left". Three sites make that read (`bubbleFocusLatch`,
`ImageStatusRow.onStatusFocusOut`, `tooltip.onDocFocusOut`) and the third had it wrong, with a
comment above it claiming the opposite, which is the argument for a fence rather than a fourth
comment. `roving.dom.test.ts` derives every `onfocusout={…}` / `addEventListener('focusout', …)`
binding in the module and asserts two things: the binding is a NAMED handler (an inline arrow is
where the read gets re-derived), and the file that defines that name mentions `relatedTarget` —
with the shared-pair fallback for `onBubbleFocusOut`, which has no definition of its own.

Both bubbles share `handleBubbleKeys` — `handleMenuKeys` plus the typing guard, with
`trigger: null` and a document refocus standing in for the trigger a bubble does not have.
They had each carried the same ten-line wrapper (arrows in both axes rove among `.ed-cmb` +
`.ed-linkcard-act` in the link card, Home/End jump, Escape closes and refocuses the document),
so a change to the contract had to land in two files and could land in one.

## The typing guard

`isTypingTarget` — input/textarea/every contenteditable flavor including `plaintext-only` —
is shared by the panel keydown and `roving.ts`'s `handleBubbleKeys`. The mount keydown
shares the LISTS rather than the predicate, for a reason of its own: it must also exempt
the editor's own document, which it handles inline. So its local `inTextField(e)` tests
`TEXT_FIELD_SELECTOR` (one of the two exported halves) and is called at all FIVE sites that
need it (ContextMenu key, Ctrl+K, Alt+Shift+T, Ctrl+F, the portal bridge). The two arms
that must also exempt foreign contenteditable hosts apply `CONTENTEDITABLE_SELECTOR`
themselves, right where the exemption is needed.

**`roving.dom.test.ts` fences every `closest`/`querySelector`/`matches` call in the module,
outside `roving.ts`, to either omit the editable family or be built by interpolating the
exported lists.** A fourth site — `ContextBubble.svelte`'s `pointerdown` guard — used a bare
`[contenteditable]`, which also matches `[contenteditable="false"]` and any flavor the list
does not know. The drift is invisible (the bare attribute is a superset, so it throws nothing
and fails no type check).

**That fence's allowance must be derived from the thing being fenced and never from a set
that OVERLAPS the violation.** The first version allowed any selector built from the exported
lists to add "any token the lists themselves already contain" — derived, so it could not drift
from the lists. That made it structurally unable to see `ContextBubble`'s
`a, input, textarea, ${CONTENTEDITABLE_SELECTOR}`: it interpolates the contenteditable list,
so it took the interpolating branch, and the hand-written `input, textarea` were then "allowed
extra" because the lists happen to contain those same tokens. The allowance is therefore exactly
`a` and nothing else. The one allowance the fence still carries is the opposite shape — an EXACT
selector string, with its reason, for a selector that names an editable element structurally
rather than to ask "is this a typing target?" (`mount-editor.ts` disabling task-list
checkboxes in readonly). An exact entry cannot blanket-allow a hand-written list, because it
stops matching the moment the list is edited.

## `mount-keyboard.ts` keydown

| Binding               | Target                                        | Notes                                                                                                                                                                                                                                                                                                                                                               |
| --------------------- | --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Escape`              | `document` (readonly) / `.tiptap-wrap` (edit) | The edit-mode binding is on the wrapper that CONTAINS the find bar, so toolbar/panel focus still reaches it.                                                                                                                                                                                                                                                        |
| `Ctrl/Cmd+F`          | same                                          | Opens find, except from a modal the editor is not in (`enclosingModal`: `aria-modal`, or a native `showModal()` dialog), where native find keeps the key. Plus a document-capture bridge that re-opens find from the code-language menu, which mounts on the editor's `.tiptap-wrap` when one exists and only reaches the document for a host that renders no wrap. |
| `Ctrl/Cmd+K`          | same                                          | Opens the shared link form.                                                                                                                                                                                                                                                                                                                                         |
| `ContextMenu` / `F10` | same                                          | Focuses the Markdown paste offer's Convert while it is shown, else the editor action bubble. A selected image gets the image actions. In a table with nothing to merge or split, a text selection gets the text bubble and a bare caret keeps the browser's menu.                                                                                                   |
| `Alt+Shift+T`         | same                                          | Over a merged cell or a multi-cell selection, opens the merge/split bubble. Elsewhere in a table, focuses the current row's handle ([editor-tables.md](editor-tables.md#reaching-the-handles-from-the-keyboard)). Outside a table the press is left alone. Runs the typing guard, so it cannot fire mid-query in the find bar.                                      |
| `Ctrl/Cmd+Shift+M`    | same                                          | Merges the selected cells, or splits the caret's merged cell. A raw-DOM arm because `extensions.ts` cannot statically reach `table-handles`; no toolbar row advertises it, so it is not in `SHORTCUTS`.                                                                                                                                                             |

The floating tooltip has its own Escape arm outside this bundle: `doc-listeners.ts` hands
`keydown` in the capture phase to `tooltip.onDocKeyDown`, which hides the tip without preventing
the key, so an open panel still closes on the same press. It claims the press from a kit dialog
around the editor ([above](#a-surface-that-closes-on-escape-claims-the-press)).

Five of the six rows run the typing guard first (`inTextField` in `mount-keyboard.ts`) —
every modifier combo plus the ContextMenu key. The `Escape` arm deliberately does not: it
skips a prevented press and scopes to the readonly container instead. Shift/Alt-modified
variants are left to the browser/host. Server extension sets stay keymap-free.

The Markdown paste offer has no keydown handler of its own: this arm dismisses it, from the
text or from its buttons, before anything else of the editor's closes. Tab from a paragraph
reaches it too, since it follows the document in the DOM.

**A prevented Escape from the text is not a spent one.** ProseMirror prevents every Escape in
editable text, so the arm ignores `defaultPrevented` for a press from there. Honouring it left
the selection bubble and link card up, and in a kit `Dialog` closed the dialog instead. The
slash popup is the one surface that answers from the text, so it calls `stopPropagation`:
without that, one press would close it and whatever else is open.

**The `Escape` arm's ownership check is a DOM question, not an event question.** It
used to be `e.defaultPrevented` alone, on the reading that the floating surfaces had
already handled the key and called `preventDefault()`. They had not: Svelte 5
**delegates** `keydown`, so the surfaces' handlers are dispatched from the app's
mount target — ABOVE `.tiptap-wrap`, where this listener lives — and native
propagation runs this listener FIRST. `defaultPrevented` was still `false`, and
Escape in the bubble's link form tore down the whole bubble instead of dismissing
the form.

So the arm now asks whether the key is aimed at a surface that owns its own
Escape — the panel's element or the bubble's element, both DOM descendants of the
wrapper — and returns without acting when it is. The surfaces then handle it, a
frame later, in their own terms. See
[editor-audit-lessons.md](editor-audit-lessons.md) §37.

The client keymap also backs the toolbar's Divider (`Mod-Alt--`) and Task list
(`Mod+Shift+9`, next to bullet/ordered `Mod+Shift+8`/`Mod+Shift+7`) labels.

**A mount that resolves `null` and the reader that claims the attribute is absent** —
`mount-editor.ts` stamps `data-ed-editor-owner` on the editor's view DOM **best-effort**,
and the portal Ctrl+F bridge read it back with a fails-OPEN test. The attribute can
legitimately be absent (`code-block-highlight.ts` omits it whenever the trigger has no
`.tiptap` ancestor), so "absent" meant "nobody's" and every mounted editor on the page
claimed the key: two editors, two find bars. The write is best-effort and the read now fails
**closed**, and an editor that could not stamp does not install the bridge at all. The cost
is the mirror image and much cheaper: no bridge means the browser's own find, and nothing
happens twice. **A write that cannot be guaranteed puts an obligation on the reader, and the
reader is a different function in a different file.**

## The advertised shortcuts are a claim about somebody else's code

`state/toolbar.svelte.ts`'s `SHORTCUTS` record feeds both halves of a button's shortcut presentation
— the `kbd` chip in its tooltip and the `aria-keyshortcuts` value a screen reader announces
— from one row. That pairing is why the record exists: it replaced a `KEYS` record plus a
parallel `K` of getters passed as two positional arguments at fourteen call sites, so a
rename in one was silent. The record is module scope and **exported**, so the fence reads the
same rows the buttons render from rather than a copy the test typed out.

**The rule beneath it: a row may carry `keys` only once the keymap actually binds it.**
`extensions.ts` gives the reason in concrete terms ("tiptap ships no binding for
`toggleTaskList`, so without this the toolbar's shortcut label would promise a key that does
nothing"), and `taskListKeymap` there is the fix — a right fix that left the rule unfenced.
The rule sentence itself lives in `Toolbar.svelte`. It matters more than an ordinary unfenced
rule because **ten of the fifteen rows are `@tiptap/starter-kit` defaults this module does not
own**: a StarterKit major bump, or a host that `disable()`s one of those marks, turns an
announced binding into a lie with nothing failing.

`BLOCK_TYPES` carries **no** `keys` at all, which is the point: declaring `Alt+0`…`Alt+4` on
the block rows would announce a binding the keymap never registered (and `Alt+1..9` is the
browser's own tab switch). `ALIGN_OPTIONS` never had any, which is why it never drifted.
`MenuPanel` used to render a row's `keys` as a `<kbd>` chip plus `aria-keyshortcuts`, and no
production row ever carried one — so the field and its rendering are gone. A row may
advertise a shortcut only once a keymap binds it, which today means the toolbar's
`SHORTCUTS` record and nothing else.

`aria-keyshortcuts` is on the toolbar buttons and the table handles, but NOT on the
find steppers, which deliberately omit it: Enter/Shift+Enter only step while focus is in the
find inputs, so advertising them as button shortcuts would imply they work globally.

### The fence

`shortcuts.dom.test.ts` presses every advertised key on a REAL editor and asserts the document
changed in the way the button is labelled. Three properties of that choice are the point:

- **It is behavioural, not a keymap read.** The first version read
  `editor.extensionManager.plugins[i].keymap.getHandler(key)`; no plugin in the assembled
  set exposes a `keymap` key, so the loop registered nothing and only a non-vacuity floor
  stood between it and a green suite. Reading the keymap is also the weaker property: it
  checks that a handler exists, where pressing the key checks that it does the right thing.
- **The synthetic event has to carry `keyCode`.** `prosemirror-keymap` matches
  `modifiers(event.key)` and lowercases neither, so a real `Ctrl+Shift+S` (which a browser
  reports as `key: 'S'`, `keyCode: 83`) reaches `Mod-Shift-s` only through the keyCode
  fallback its own source cites. An event without a `keyCode` reports **working shift
  bindings as dead**.
- **Every event is browser-accurate, including the shifted glyph.** `Shift+8` is `key: '*'`,
  `-` is `keyCode: 189` (not char code 45), and a row's own capital letter is the SHIFTED key.
  A synthetic `key` no keyboard produces tests something a user cannot do.

The two rows `mount-keyboard.ts` dispatches from its own keydown listener (`Mod-k`, `Mod-f`)
are in no extension keymap and cannot be pressed here, so they are covered behaviourally in
`mount-editor.dom.test.ts` — and the fence **checks that by name**, deriving each chord from
the row rather than typing it.

The fence closes with an **accounting**: a new shortcut is either pressed here, named in the
`DISPATCHED_ELSEWHERE` list, or the balance assertion fails. Without it the fence would cover
only the rows that existed when it was written.

`Toolbar.dom.test.ts` mounts the toolbar for the one thing it owns that nothing else can: the
shortcut table. It asserts every control's visible `kbd` chip and its `aria-keyshortcuts` are
derived from the same `SHORTCUTS` row, pins the whole keymap, and adds a second case pinning
the _other_ direction — a toolbar binding `mount-keyboard.ts` registers that no row advertises.
Add the row when you add the keymap branch, not after. A binding no button performs has no row:
`Alt+Shift+T` (the menu or row handle of a table the caret is in) and `Mod+Shift+M` (merge or split).

Shortcut labels are platform-aware via `kbShortcut` (the platform is sniffed lazily once and
memoized — `userAgentData.platform` with `navigator.platform` fallback, never baked in at
module load; `resetPlatformMemo` is the re-sniff test seam, imported directly from
`state/toolbar.svelte` because `internals` deliberately does not re-export it, and
`kbShortcut`'s
second parameter the override seam) and `ariaShortcut(keys)` is its machine-readable twin
(`Meta+b` / `Control+Shift+z` — the display labels are not valid `aria-keyshortcuts` values).
SSR and the first client render use neutral `Ctrl`/`Control` labels; marking the platform
known (`markPlatformKnown()` page-wide, or a store's `markPlatformReady()`) switches to the detected
platform after mount, preventing hydration mismatches.

**Platform readiness is per-INSTANCE, with a browser-wide half.** The reactive edge that
decides when `⌘` may replace `Ctrl+` belongs to one editor, so it is a `$state` on
`createToolbarState`, read by `Toolbar` as `toolbar.platformReady`. It was module-level
`$state`, which made "the platform is knowable" a property of the _page_: mounting a second
editor invalidated the first one's toolbar, and `markPlatformKnown` — which is on the
`internals` seam — flipped every editor's labels mid-hydration, the exact mismatch the
flag exists to prevent. `Editor.svelte`'s `onMount` now calls `toolbar.markPlatformReady()`,
which sets the instance's flag _and_ the module-level plain boolean the `kbShortcut` /
`ariaShortcut` defaults read, in one function so the two views cannot drift. `MenuPanel` is
the only caller that does not thread an instance formatter, and it is sound: a dropdown
panel cannot be open before the editor mounts.

**The neutral label has exactly one home: `kbShortcut`'s default formatter.** `Toolbar`'s
`memoShortcut` used to short-circuit the pre-mount window with its own `'Ctrl+' +
keys.join('+')`, which is the same string the formatter already returns for an unknown
platform — and because the local copy ran _before_ the call, it also overrode the
`formatter` seam for that whole window, so a host formatter returning anything else was
honoured for zero keystrokes. `memoShortcut` now delegates for the uncached path and caches
only once the platform is known; `surface.dom.test.ts` fences the literal by scanning the
module for it, because a fence that enumerated the sites could not see the fourth.
