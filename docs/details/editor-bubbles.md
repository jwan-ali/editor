# Editor bubbles: targets, opening and the slot

The selection/link/image bubble and the table bubble are two surfaces over one dispatch surface.
This file covers how a target is resolved and when a bubble opens. Related:
[hover and tooltips](editor-bubbles-hover.md), [link URL, actions and view
state](editor-bubbles-actions.md), [config and renderer](editor-context-menus.md),
[keyboard](editor-keyboard.md). The shared predicates are in `bubble-actions.ts`.

## Which element opens a bubble

**"Is this `a` or this `img`?" is `resolveBubbleTarget(target, container?)`** (`editor-dom.ts`), and
**the link wins**: `closest('a')` first, then `closest('img')`. For a link spanning an image the
press activates the LINK. A combined `closest('a, img')` would return the nearer `img`. Press
paths read `composedElementFromEvent`, since a raw `event.target` is retargeted in a shadow root.

`mount-pointer.ts`'s `pressBubbleTarget(event, deps, opts)` adds the config gate. It takes `scoped`
explicitly: tiptap's `editorProps` handlers are scoped already, the readonly ContextMenu key bound
to `document` is not. `hover.ts`'s open path uses the same resolver.

**"May this trigger open this section?" is one predicate per trigger**, in `menu-config.ts` beside
the config: `sectionOpensOnPress` for the pointer, click and tap paths, and the narrower
`sectionOpensOnHover`, since a `click` section must not arm on hover. The table handles ask
`menusEnableTableHandles`. A `'selection'` section opens on none of them: that is the text bubble,
which follows the caret.

**The asymmetry on a MISSING section is deliberate** and stated on
`sectionOpensOnPress`: the press path is additive, so an absent section must not turn a
working click into a dead one, while the hover path is strict because there the section
is what arms the timer.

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

**The forms are closed last**, because a panel's close hook can call `link.openForm` synchronously
and set the flag again.

The reset arms and the subordination rules they exist for are in
[editor-shell.md](editor-shell.md#subordination-invariants-context-menu).

## One gate for the bubble's surface

The bubble's RENDER gate is `bubble.current` alone. `menus.enabled` is read at EVENT time (the
funnel's open guards, `bubble.refresh`'s close arm, `hover.ts`), and one `$effect` in
`Editor.svelte` turns a config flip into a close. A second gate in the template would disagree with
these when a host mutates `menus` in place.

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

`selectionBlock: 'pointer' | 'outside' | null`, and **each release names the reason it clears**:
`onDocPointerUp` releases `pointer`, `mount-editor`'s `selectionUpdate` releases `outside`, and a
release naming another reason is a no-op. A `selectionUpdate` fires throughout a drag, so one
boolean cleared there would reopen the menu on every `pointermove`.

**A blur is an outside press only when focus actually left the editable DOM.** The code
block's scroll container is `tabindex="0"`, and Chrome focuses that `<pre>` on a press
inside the block before handing focus back to the editable root. Reading that intermediate
blur as `outside` set the reason for a drag that had just started, and the next
`selectionUpdate` cleared it — so the selection bubble opened mid-drag in a code block and
on release everywhere else. `mount-editor`'s blur handler therefore ignores a
`relatedTarget` inside `editor.view.dom`; a `null` target still counts as leaving.

`bubble.refresh` has one guard for both, with `pointer` named inside it because a drag in progress
closes a TEXT bubble.

## The link form is its own store

The shared link form (the bubble's Edit form and the toolbar's link panel) is
`state/link-form.svelte.ts`. The bubble owns a floating surface and a geometry; the form owns a
form, its drafts and a mirror of the URL. The bubble drives the form's lifecycle, and the form reads
the bubble only for whether the current target is a LINK, which decides what it commits to.
Components bind `bubble.link.url` and the rest.

### And so is the image-alt form

`state/image-alt-form.svelte.ts` has the same shape: the bubble decides WHEN the form closes, and
the store owns the draft, the bound field and the teardown latch. Its opener (`editImage` →
`openForm`) selects the image first, so there is nothing to decide at commit. Components read it
as `bubble.imageAlt`.

## The focus latch is a PAIR

`bubbleFocusLatchPair` returns both halves, `onfocus` setting the "focus is inside me" latch and
`onfocusout` clearing it from `relatedTarget`, so a rule change reaches every surface. It takes a
`getContainer` getter, since an element would freeze whichever was read first. The table surfaces
get it from `createTableBubble`.

**The teardown bumps the epoch first**, so an open still awaiting its `tick()` resolves `false`
instead of focusing a form that is going away. Each form has one `destroy()`, and the bubble's own
calls them after its last `close()`, which still needs their latches open.

## The focus latch is released with the view, and where the shell is rebuilt

A view can go away WITHOUT a close (`menus.enabled = false` while the link form is open), and a
removed focused node does not reliably fire `focusout`. A latch left set makes the next close take
`deferDocumentRefocus` and pull the caret out of whatever the user clicked. So an `$effect` in
`bubble-view.svelte.ts`, keyed on `isDialog`, sets `bubble.focused = false` in its cleanup, which
covers both the remount below and teardown.

## The bubble's role is a KEY, not an attribute rewrite

The shared shell's role is the SURFACE's: an action row is a `toolbar`, a form is a
`dialog`, and so is the link card. A `role` rewritten in place on an element already in the
accessibility tree is one browsers are free to ignore, while `aria-orientation` and the keydown
axis (both derived from it) would move at once. So the shell is wrapped in `{#key view.isDialog}`:
the element is re-created when the role changes, and the three are never out of step. Switching
between two surfaces of the SAME role (the card and the link form) does not remount.

## The link form has one action-error channel

`linkError` is the URL's: it drives the field's `aria-invalid`, `aria-describedby` and the focus
move. A refused `withEditor` (readonly, torn down, a thrown command) is reported on `FormShell`'s
`actionError`, where no field is marked invalid and focus stays on the button pressed.

A channel holds one message, and the form reports one outcome at a time: the next
thing the user does supersedes the last. A keystroke in EITHER field retires the
action errors — clicking Apply is not a keystroke, which is why `apply` clears them
itself — while only the URL field's keystroke retires `linkError`, since editing
the display text cannot make a blocked or missing URL valid.

## The action row is one list

`ContextBubble.svelte` renders one `{#each}` over `view.rows`, keyed on `action.id`: the selection
actions for the automatic bubble, or the table group ALONE for the on-request table bubble, whose
one action (`mergeOrSplit`) acts on the selection rather than on a band. The only divider is the
one before the first danger action.

**Why the group is one action.** The other entries of `menus.table.edit` are addressed by a row or
column handle and live in the band menu (`resolveSelectionTableActions`). A host's action for a text
selection, inside a table or not, goes in `menus.text.edit`.

**Listing one action in both `menus.text.edit` and `menus.table.edit` is supported.** The merged
list is de-duplicated by id, or the keyed `{#each}` would throw. There is one loop and one
`TipWrap` wrapper for every kind of row, a palette trigger included.

**The row and the open gate read one list.** `bubbleRowActions(type, menus, readonly, inCodeBlock,
tableMenu)` in `menu-resolve.ts` returns the actions: `bubble-view.svelte.ts` builds the rows from them, and
an empty list means the store refuses to open and `view.visible` closes a bubble whose config
just emptied. A host can empty `menus.text.edit` between opens or while a bubble is up.

The two booleans are the CALLER's because only the view state can subscribe to `caretTick`
(`isActive('codeBlock')` is a read, not a reactive edge). The store reads `inCodeBlock`
imperatively through `isNodeActive`, which also absorbs the throw a destroyed instance raises.

The on-request table bubble renders the table group only; a merged cell's pointer route is the
cell handle ([editor-tables.md](editor-tables.md#merge-and-split)).

**Inside a code block the text row is the copy actions and nothing else.** A `codeBlock`
holds no marks and no link, so Bold/Italic/… would be dead controls there and
`bubbleLink` would write a mark the node cannot hold. `resolveCodeBlockSelectionActions`
is the ONE filtered list, which `bubbleRowActions` returns there.

## The bubble is mounted per OPEN, and that is a decision

`Editor.svelte` renders `ContextBubble` behind `{#if bubbleOpen}`, so each open constructs its
stores and teardown releases them. Rendering it unconditionally was rejected: the `{#key}` remount,
focus latch, measured size and `bubble.el` adoption all assume a live surface.
