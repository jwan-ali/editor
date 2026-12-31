# Editor keyboard contract: roving, Tab and Escape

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

The [key bindings](#mount-keyboardts-keydown) are at the end. The typing guard and the advertised
shortcuts are in [editor-keyboard-shortcuts.md](editor-keyboard-shortcuts.md).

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

`rovingItems` is separate so that "is there anything to rove to?" can be asked before a key is
consumed.

### The origin rule

Where to rove FROM is a question with two obvious candidates, and both are wrong in general:

- `e.target` is right for a listener bound inside the same tree and WRONG at a
  shadow boundary, where the target is retargeted to the shadow HOST. That host
  is not one of the items, so the index is `-1` and every arrow press lands on
  the first (or last) item instead of advancing.
- `composedActiveElement()` is right at a boundary and wrong when focus is
  elsewhere entirely — a keydown reaching a menu whose items are not focused —
  where it points at an unrelated surface.

**The origin is whichever candidate is one of the items** the roving will act on: `e.target` first,
then `composedActiveElement()`, which descends through open shadow roots. A nullish-coalescing form
cannot express this, since a retargeted host is not null. A node from another realm is rejected by
`asElement`. An inner target (an icon inside a button) resolves through `closest(selector)`, which
is why the collected set carries its selector.

## The axis a surface CONSUMES is the axis it DECLARES

`arrowAxis` maps a key to a roving direction for an axis: `'vertical'` (default), `'both'` for a
two-dimensional surface, `'horizontal'` for one rail. It must match `aria-orientation`, and a
consumed arrow takes page scrolling away:

- The toolbar consumes Left/Right only (`TOOLBAR_ARROWS`).
- `Swatches` wraps in a row, so `PalettePanel` passes `arrows="both"` to `PanelShell`.
- `BubbleShell` derives the axis from its `role` (`dialog` is `'both'`, `toolbar` is
  `'horizontal'`), and the same value supplies `aria-orientation`, so the two cannot be set apart.
- The link preview card stacks a URL above its buttons, so `ContextBubble` passes `arrows: 'both'`;
  reflowing it to one row must drop that.

`Toolbar.dom.test.ts` and `BubbleShell.dom.test.ts` compare `defaultPrevented` with the declared
orientation on mounted surfaces, and `PalettePanel.dom.test.ts` asserts focus moves on all four
keys.

## A nested component must NOT add its own arrow-key handler

The event still bubbles to the panel's, so focus would move twice. `PanelShell`'s `panelKeys` owns
arrows, Home and End for the whole panel (`PANEL_ROVE_SELECTOR`); tell the shell the axis instead.

## The toolbar is one Tab stop

Arrows and Home/End move among its controls; Tab and Shift+Tab leave it (the ARIA toolbar
pattern). `toolbar-tab-stop.ts`, attached to the bar, keeps `tabindex="0"` on one control: the
one last focused, or before that the first enabled button. It watches the DOM, because
`disabled` flips as the caret moves and each flip swaps a button for its TipWrap proxy. So a
rove selector matches a proxy by having a `tabindex`, not by its value.

## A dialog panel keeps Tab

A menu is one tab stop, so dismissing on Tab costs nothing. A dialog has several controls, which a
dismissal would make pointer-only.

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
`editor-dom.ts`). A live row or column drag takes Escape from anywhere.

- `stopPropagation` does not do this job. The dialog is portaled to `body`, so Svelte's delegated
  handlers run on `document`, the same node as the dialog's listener.
- `defaultPrevented` does not either: ProseMirror prevents every Escape in the text.
- The claim has to happen before the dialog's listener runs. A readonly editor's keydown listener
  is on `document` and registered after it, so `mount-listeners.ts` claims for it in a second,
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

`roving.dom.test.ts` also asserts that the keys still dismiss outside a composition, and
`mount-editor.dom.test.ts` that each arm leaves the event unprevented.

## Escape and Tab do not return focus alike

`handleDismissKeys` calls the same `close` for both. Escape also focuses the `trigger`; Tab does not
prevent the key and returns no focus, because the browser is about to move it. That matters for the
code-language trigger, a button inside the document: refocusing it on Tab would pull the user back
into the code block. So a caller's `close` must not refocus by itself.

**Dismissal is not a typing-target question.** `handleDismissKeys` handles Escape and Tab BEFORE
the `isTypingTarget` guard that protects arrows in text fields, or Tab out of a bubble form would
be consumed by nothing and leave the bubble mounted. `panelKeys` keeps its own Tab arm, because the
panel's Escape arm carries policy (the `find`/`link` trigger-refocus exception).

**A bubble's dismissal is ASYMMETRIC, and the asymmetry is the point.** (Tab dismisses only a
`toolbar` bubble; a `dialog` one [keeps it](#a-dialog-bubble-keeps-tab).) Escape reclaims the
caret — a bubble has no trigger, so the document is the only thing to send focus back to — and
Tab does not, because the browser is already moving focus somewhere else and yanking it back
would trap the user. That is why the dismissal arm reads the key it saw rather than refocusing
on every dismissal. See
[editor-focus.md](editor-focus.md#the-seam-focuseditor-and-deferdocumentrefocus).

## Consuming a key means moving something

**A handler that consumes a key has to move something.** `handleMenuKeys` consumes a roving key only
when focus actually landed (`roveFocusItems` reports it, through `focusMoved`), so a null container
(a panel not bound yet, or just released), a set whose rows are all filtered out, or rows that
cannot take focus leave the key to the browser. The guard sits BELOW Escape and Tab, which still
close without a container. The table grid follows the same rule.

## A probe whose failure has a safe direction must return the safe one

`isInert` asks "is this element unfocusable?", so its `catch` returns `true` and the item is
skipped; `isTipProxy`, asking "may I rove onto this?", returns `false` to the same effect.

**`isTypingTarget` fails OPEN**: a target that cannot be read is not a text field, so the arrows are
not suppressed. `isComposing` reads a boolean on the event and cannot fail.

## `mount-keyboard.ts` keydown

| Binding               | Target                                        | Notes                                                                                                                                                                                                                                                                                                                                                               |
| --------------------- | --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Escape`              | `document` (readonly) / `.tiptap-wrap` (edit) | The edit-mode binding is on the wrapper that CONTAINS the find bar, so toolbar/panel focus still reaches it.                                                                                                                                                                                                                                                        |
| `Ctrl/Cmd+F`          | same                                          | Opens find, except from a modal the editor is not in (`enclosingModal`: `aria-modal`, or a native `showModal()` dialog), where native find keeps the key. Plus a document-capture bridge that re-opens find from the code-language menu, which mounts on the editor's `.tiptap-wrap` when one exists and only reaches the document for a host that renders no wrap. |
| `Ctrl/Cmd+K`          | same                                          | Opens the shared link form.                                                                                                                                                                                                                                                                                                                                         |
| `ContextMenu` / `F10` | same                                          | Focuses the Markdown paste offer's Convert while it is shown, else the editor action bubble. A selected image gets the image actions. In a table with nothing to merge or split, a text selection gets the text bubble and a bare caret keeps the browser's menu.                                                                                                   |
| `Alt+Shift+T`         | same                                          | Over a merged cell or a multi-cell selection, opens the merge/split bubble. Elsewhere in a table, focuses the current row's handle ([editor-tables-handles.md](editor-tables-handles.md#reaching-the-handles-from-the-keyboard)). Outside a table the press is left alone. Runs the typing guard, so it cannot fire mid-query in the find bar.                      |
| `Ctrl/Cmd+Shift+M`    | same                                          | Merges the selected cells, or splits the caret's merged cell. A raw-DOM arm because `extensions.ts` cannot statically reach `table-handles`; no toolbar row advertises it, so it is not in `SHORTCUTS`.                                                                                                                                                             |

The floating tooltip has its own Escape arm outside this bundle: `doc-listeners.ts` hands
`keydown` in the capture phase to `tooltip.onDocKeyDown`, which hides the tip without preventing
the key, so an open panel still closes on the same press. It claims the press from a kit dialog
around the editor ([above](#a-surface-that-closes-on-escape-claims-the-press)).

Every modifier combo is below one typing guard (`inTextField` in `mount-keyboard.ts`), and the
ContextMenu key asks it for itself, after the paste offer. The `Escape` arm deliberately does not: it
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

**The `Escape` arm's ownership check is a DOM question.** Svelte 5 delegates `keydown`, so this
listener on `.tiptap-wrap` runs BEFORE the floating surfaces' handlers and `defaultPrevented` is not
yet set ([editor-audit-lessons.md](editor-audit-lessons.md) §37). It returns without acting when
the key is aimed inside the panel's or bubble's element.

The client keymap also backs the toolbar's Divider (`Mod-Alt--`) and Task list
(`Mod+Shift+9`, next to bullet/ordered `Mod+Shift+8`/`Mod+Shift+7`) labels.

**The portal Ctrl+F bridge fails closed.** `mount-editor.ts` stamps `data-ed-editor-owner` on the
view DOM best-effort and `mount-listeners.ts` reads it back. An editor that could not stamp installs
no bridge; reading "absent" as "mine" would make every editor on the page claim the key.
