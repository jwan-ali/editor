# Editor focus: the editor-access seam and focus policies

"Is there an editor I can talk to?" has one answer, in `panel-focus.ts`. Everything a
floating surface needs from the instance goes through it, and the module fences it.

Shadow-root-safe DOM reads are in [editor-dom-seams.md](editor-dom-seams.md).

## The seam: `focusEditor` and `deferDocumentRefocus`

`focusEditor(editor)` is the reclaim seam, in two halves with one policy.
`deferDocumentRefocus({ getEditor, getOccupied? })` defers a microtask and does nothing when focus
is parked on a real element, for a close that walks away from live focus (a wheel scroll, an outside
press on nothing focusable). `focusEditor` is the same call SYNCHRONOUSLY, and every keyboard close
has to use it: Svelte unmounts asynchronously, so the deferred check would run while the pressed
button is still connected, and the caret would land on `<body>`.

Both pass `scrollIntoView: false`: returning the caret is not a request to move the page.
`focusedChain(editor, opts)` in `selection-commands.ts` is the one spelling (`focusedChain(target,
false)` for the reclaim, `focusedChain(editor)` for commands), and `dom.dom.test.ts` fences the
shorthand out.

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
`isFocused` must be treated as focused, so the default is `true`.

A hand-written `isFocused ? chain.focus() : chain` is invisible to a fence that looks for the other
two, which is why the third policy has a name.

**A command that opens a form takes NO focus.** tiptap's `focus` lands a frame later, after the
form has focused its own field, so `editLink` and the image alt opener use a bare
`editor.chain()` (`selectImageElement(…, takeFocus = false)`). A mouse press hides the fault: the
editor still holds focus, so `focus` is a no-op. A keyboard press does not.

**A bubble action gets the text focused before it runs.** By keyboard the pressed button holds
focus, and the bubble unmounts under it. An action may open a dialog, and a reclaim made after it
lands a frame late, behind that dialog. So `runBubbleAction` (`state/bubble-view.svelte.ts`) calls
`view.focus()`, which is synchronous and is none of the three policies above, and only when the
bubble holds focus. The dialog then returns focus to the text when it closes. A `copies` action
and a `hook` are left alone. A failed action keeps the bubble and hands focus back to its button,
so the editor's `blur` handler in `mount-editor.ts` ignores focus moving into the bubble.

## The panel-focus seam

`focusPanelOnOpen(rootEl, triggerEl, selector)` is the conditional contract for
focusing a floating panel on open, and it is one home for a rule that `MenuPanel`, `PalettePanel` and `TableGrid` share: focus the given
selector only when focus is ALREADY inside the panel (a re-render) or the opener
was keyboard-driven (`trigger` matches `:focus-visible`). A mouse open keeps focus
on the trigger instead of yanking it.

Two details are load-bearing. The active element is read through
`composedActiveElement`, so inside a shadow root the `contains` test is not
failing on the HOST. And a disabled preferred row falls through to the first
enabled match, because landing on a disabled control is the stuck-focus symptom
the roving filter exists to prevent.

**Every swallowed catch in `panel-focus.ts` names its cause.** The `:focus-visible` one covers an
engine that does not know the pseudo-class, where the mouse-open path keeps focus. The
`querySelector` catch has NO benign cause: an invalid selector means a typo or a renamed class, and
the panel would silently never receive focus, so it is logged in DEV with the selector.

`escapeToClose(close)` closes a form and calls `stopPropagation`, so the enclosing panel does not
close too. `FormShell` binds it once on the `<form>`. It exempts an IME composition.

**A floating surface that unmounts while it holds focus leaves the caret on `<body>`.** Both bubbles
reclaim through `deferDocumentRefocus` on any close, but only when the bubble held focus. The table
handles also refuse to `clearHandles()` while a handle holds focus, and every teardown arm that
wants that has to go THROUGH `clearHandles()`.

### Focus reclaim: the slot probe

`deferDocumentRefocus` takes `getOccupied` because the answer is per caller: the PANEL slot must not
cancel a bubble's reclaim, and a bubble re-open must. The bubble passes a guard that reads its own
`bubble.current`, not `getOpenMenu`, which is the panel slot.

**The probe is asked twice, now and on the microtask**, so a close that is followed by an open in
the SAME turn is cancelled too.

On the microtask it also skips the reclaim when the editor was torn down or SWAPPED
(`isSameLiveEditor(opts.getEditor, target)`): a user who just rebuilt the editor should not have
the caret moved into it. On a server it returns before building anything.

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

A trailing transaction or rAF can land between editor teardown and shell teardown, so every store's
refresh, the dispatch surface and the table surfaces check.

`code-block-view.svelte.ts` reads liveness through `liveEditor` too but deliberately
skips the IDENTITY half — it is only ever reached from tiptap extension hooks, which
hand it the instance rather than an owner getter, and a tiptap remount always destroys
the previous instance.

## The seam is fenced

A destroyed instance is non-null, so `?.` reads it and no `try` fires: a raw read degrades quietly
into a snapshot of a torn-down document.

`panel-focus.dom.test.ts` walks the module and fails on a raw read, the same way
`defer.dom.test.ts` bans `clearTimeout` outside its helper. Its exemptions are all seams that
apply the check themselves: the `panel-focus.ts` and `actions.ts` files outright, any
line containing `liveEditor(`, any line calling `activeEditor()`, and raw reads within two
lines of `makeEditorSeam(`, its own input.
`activeEditor()`, which `makeEditorSeam` returns, is the one sanctioned way to read the instance
bare.

`surface.dom.test.ts` asserts that `contextMenuRegistry` — the one mutable map in the module, whose
own policy says only its entries are sealed — is not on the barrel.

## The editor-level reclaim

`Editor.svelte` returns the caret to the text from two places, both for a button that goes away when it
is pressed:

- **The upload row's three verbs** (retry, cancel, dismiss) call `focusDocument`: `focusEditor` after a
  `tick()`, never a raw `.focus()`. It is floated through `fireAndForget`, because `tick()` rejects when
  any `$effect` throws.
- **Retry of a failed load** asks for `autofocus` again. `onMounted` runs for the live attempt only, so
  several presses are one focus, and `focusIfIdle` leaves the focus alone if the user has gone elsewhere
  while the editor loaded.

## Reactivity: the accessor a surface hands over

`$derived` tracks a `$state` read through any number of plain functions, so indirection alone does
not break reactivity. What it needs is an input that changes when the instance does:
`Editor.svelte` passes the surfaces an `editor` PROP, re-bound on mount and on a load retry.

`makeEditorSeam(getEditor)` (`panel-focus.ts`) composes the liveness check (`activeEditor()`) and
the reclaim (`focusDocument`) in one call, so that they cannot drift. **Its argument is a GETTER**
(`() => getProps().editor ?? null`): a prop read at component top level is the value at mount. It
returns a record, since both names matter at the call site. `bubble-view.svelte.ts` and
`createTableSurface` use it.

`panel-focus.dom.test.ts`'s fence also walks the module for a parameter _named_
`getEditor` that is not a pre-wrapped seam, which is why `bubble-actions.ts` folds a
host-supplied `getEditor` through `makeEditorSeam` rather than trusting it pre-wrapped.

**Neither the prop nor the getter tracks the CARET**: `editor.isActive(…)` reads ProseMirror, not
Svelte. `state/caret-tick.svelte.ts` is the counter the editor-reading deriveds read; see
[editor-bubbles-actions.md](editor-bubbles-actions.md#the-caret-tick-statecaret-ticksveltets).
