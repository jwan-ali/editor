# Editor names, tooltips and pressed state

How a control is named, described and shown as pressed. Roles and ARIA wiring are in
[editor-accessibility.md](editor-accessibility.md).

## `aria-pressed` needs a visible class

**An `aria-pressed` a sighted user cannot see is half an implementation.** Every on/off state is
an `is-on` class, and no stylesheet rule keys off `aria-pressed` / `aria-checked`, so a button
that sets the attribute without the class announces a state nobody can see.

The mirror has three owners: `TipWrap`, `IconToggle` and `BubbleButton`. `a11y.dom.test.ts` pins
that set and both halves: every `<button>` with such a binding renders `is-on` in the same tag,
and every toggle class has a non-empty `.is-on` rule, matched on a class boundary. The class list
is derived from the markup. The swatches' "None" row binds `aria-checked` itself, with a
`.ed-clear.is-on` rule.

**The class must also be seen.** The `is-on` fill is one step off the bar it sits on (identical in
dark), so the pressed toolbar and bubble buttons carry an inset ring in `--ed-ctl-border`, which
`tokens-contrast.test.ts` holds at 3:1 against both surfaces (WCAG 1.4.11).

**In forced colors a pressed control is filled with `Highlight`, and a selected swatch wears a
thick border.** The outline there is the focus ring: used for "pressed" too, a pressed button
looked the same focused or not (WCAG 2.4.7).

**A selected image wears the focus ring**: a node selection has no caret, and the context-menu key
needs a visible target.

**The slash menu's selected row is ringed the same way.** The arrows move it and Enter runs it,
and its fill is one step off the popup's own colour.

## `IconToggle` is a shared component with a DELIBERATE boundary

`IconToggle.svelte` is a tip-wrapped icon button with a pressed state, shared by the toolbar and
the find bar: a `TipWrap` proxy, `aria-pressed` on both elements, a class that follows the state,
and a `kbd` chip from the same row as the label. The class is a parameter (`.ed-tbb` or
`.ed-ftgl`, each with its own hover, `.is-on`, focus and forced-colors rules).

A disabled control passes a `reason`, never its name, which reaches the tip and
`aria-description`.

It deliberately does not absorb every `TipWrap`-wrapped button. `BubbleButton` in particular has
no `TipWrap` wrapper, takes `ed-danger` and its icon from the action registry and owns its tip
through `data-tip`. The risk of that duplication is drift in the `aria-pressed` / `is-on` pair,
which the derived fence covers for both.

### `expanded` SUPPRESSES `aria-pressed` rather than adding a second state

`expanded` is for a DISCLOSURE, such as the find bar's replace chevron: `aria-expanded` (and
`aria-controls`) instead of `aria-pressed`, with the same `is-on` class. A control carrying both
would answer "is it on?" twice.

**It is mirrored onto the disabled PROXY, as a pair.** Once the inner button leaves the tab order
the proxy is the only element AT can reach. `aria-keyshortcuts` is mirrored for the same reason.

## The toolbar's `cmd` welds three policies into one expression

`Toolbar.svelte`'s `cmd` joins `withEditor` (drops the press before the editor mounts),
`focusedChain` (the module's focus policy, see
[editor-focus.md](editor-focus.md#the-three-focus-policies)) and `.run()`. Dropping any of the
three at one site still compiles and fails silently. `cmd` takes the chain STEP
(`cmd((c) => c.toggleBold())`), so a call site cannot commit in the middle of a chain.

## `TipWrap`'s proxy contract

`TipWrap` is required only when the control can disable, since it keeps tip and label reachable by
keyboard; always-enabled controls use a plain `data-tip`.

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

**…and the inner button is `aria-hidden` in that state, because the tab order and the
accessibility tree are different sets.** `disabled` alone leaves the child exposed, so every
disabled control would be announced twice, with two copies of `aria-pressed` that can disagree.

**The REASON travels as `aria-description` on the proxy, not only in the tip.** The tip's
`aria-describedby` exists only while the tip is SHOWING, after a delay. `TipWrap` renders
`description` in the disabled state only, and drops a value that merely restates the name.

**The sentence is ALSO referenced by id, because `aria-description` is not enough on its own.** It
is ARIA 1.3, and support is uneven in older AT and webviews — the ones this module still supports
for the picker's sake. So the same text is rendered once as a visually-hidden node (`$props.id()`
for a hydration-stable id) and the proxy carries `aria-describedby` at that node alongside
`aria-description`. `aria-describedby` wins where both exist, so the redundant pair cannot be
announced twice, and the static node lives OUTSIDE `ed-tbc-inner` — which is `aria-hidden` in the
disabled state and would have hidden the text the proxy points at.

**Taking the description away is TOKEN-SCOPED.** `aria-describedby` has more than one writer (a
host attribute, a status row, a second editor's tip), so the tip removes its own id and leaves the
rest, as `setAriaControls` does.

The wrapper carrying the `aria-hidden` is `display: contents` (`ed-tbc-inner` in
`editor-chrome.css`), so it adds no box — the same treatment `.ed-tgrid-row` gets; without it
the proxy's `inline-flex` would lay its child out one element deeper and shift every disabled
control in the module. That is also what makes it free to render in BOTH states.

**The two states are ONE DOM TREE, and that is load-bearing.** Separate `{#if}` branches would
destroy the button when a control became unavailable, dropping focus to `<body>`. So each attribute
is computed (`disabled ? … : undefined`); the `svelte-ignore` beside the markup covers a false
positive.

**A keyboard handler belongs on the WRAPPER, not on the inner control.** The two states
have different controls: the enabled state has a real `<button>`, and the disabled state has
the proxy span as a focusable control with the button `disabled` and `aria-hidden`. A
handler bound to the button therefore fires in one state and not the other — and the state
where it does not fire is the one where the control is still a TAB STOP.

The bubble's link form listens for Escape on the form around both, for this reason.

Controls flip to disabled under the user's cursor (Replace-all on the last match, a link field
mid-typing). Focus then rests on the `.ed-tbc` span, and the inner button is never unmounted.
`roving.ts` skips `aria-disabled` items.

`components/TipWrap.dom.test.ts` pins that the proxy is not hidden, that `.ed-tbc-inner` is, that
the control is inside that wrapper, and that the check ran. `aria-hidden` on the PROXY would
remove its name and state altogether.

Disabled bubble buttons dim via the shared `:disabled` rule so the unsafe-Open state is visible,
and their tooltips live on the wrapper span (same pattern as Toolbar/FindPanel — `disabled`
suppresses pointer events on the button itself).

## An accessible name and the tip that describes it are ONE value

A name and tip written as two literals drift. They share one `{const}`.

`a11y.dom.test.ts` checks three pairs:

- **`aria-label` against `data-tip` on one tag.** The same literal twice fails. Two different
  literals are allowed: the unsafe Open button is named "Open link" and described with the reason
  (WCAG 2.5.3). Two different EXPRESSIONS fail unless listed in `DELIBERATE_SPLITS`.
- **`TipWrap`'s `label` against the name of what it wraps.** Here the two must MATCH, since
  `label` is the name rendered by a second element.
- **`tip`, `label` and the child's `aria-label` in one `TipWrap`**, which must be equal
  expressions or registered in the same list.

**A name must not become a STATUS.** The Image button stays "Image" during an upload; the tip says
it is uploading and the proxy carries `aria-busy`.

## A `<button>`'s Enter activation IS the keydown's default action

**If a control advertises a `kbd` chip, do not `preventDefault` its activation key on it**: that
cancels the click. To deny Enter, use `disabled`. `IconToggle` takes no `onkeydown`.

## Disabled reasons on links and palette rows

`LinkPreviewCard` derives safety from the `href` alone, so no caller can render a link for an
unsafe one with a stale flag. `PanelTrigger` takes `disabled` and `dataTip`: when a `TipWrap`
wraps it, the wrapper owns the tip, so it passes `dataTip={null}`.

**Link-preview-card actions follow WCAG 2.5.3 (Label in Name): the accessible name is the
visible label and the _reason_ rides in `aria-describedby` via the `data-tip`.** Naming the
button "Unsafe link — not opened" instead breaks voice control ("click Open link") and
announces a label with no visible counterpart. The card itself is `role="dialog"`, not
`toolbar`: its first child is a link, and a toolbar manages its children's arrow navigation.

The bubble's action row and the link card read the reason from one predicate in
`bubble-actions.ts`.

## The tooltip's description must not RESTATE the name

`TipWrap` puts `data-tip` on the wrapper and the accessible name on the inner button, so the
tooltip state compares the tip's TEXT with the element's accessible NAME, not two attributes of
one element. A tip that also shows a `kbd` chip adds something, and is described.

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

The document-level `focusout` listener hides the tip only when `relatedTarget` is outside the tip
target (inside a `try`, since a foreign-realm node can throw on `contains`). `target` cannot
answer this: every event that reaches a `document` listener bubbled from a descendant.
`roving.dom.test.ts` fences the shape for every `onfocusout` binding. See
[editor-bubbles.md](editor-bubbles.md) on the focus latch.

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

A page can hold two editors, so a surface's name comes from outside; otherwise a screen-reader
user cannot tell two "Editor toolbar"s apart. Every string, including status and error text, is
overridable ([editor-public-surface.md](editor-public-surface.md#wording)): a partially
translated editor is worse than an English one. Names that vary per control are FUNCTIONS
(`rowHandle`, `tableCell`, `paletteGroup` and the like), and the handles' role descriptions are
fields too.

Module state that is per EDITOR (the degradation sinks, the readonly `lastReadonlyEditor`
arbitration, DOM ids) must never be per page.

## Why a trigger's name may carry its STATE

A disabled reason or a transient phase never rides in the name, but a trigger's CURRENT VALUE
does: toolbar triggers append `(active)` and the menu triggers name their value
(`Align text: center`). Both keep the visible label as a prefix (WCAG 2.5.3), and the prefix is
the string the panel is named with. State the user has to ACT on (a locked row, a failed upload)
goes in `aria-disabled` plus a description.
