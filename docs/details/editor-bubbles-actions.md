# Editor bubbles: link URL, view state and actions

What a bubble shows and does. Targets and the slot are in [editor-bubbles.md](editor-bubbles.md).

## `link.href` has TWO SOURCES

The anchor ELEMENT (`el.getAttribute('href')`) answers it on open, reposition and dispatch; the
DOCUMENT's link mark (`editor.getAttributes('link').href`) on the form seeds and the form close.
These are two questions, since each can hold a value the other lacks or has lost.

`syncHrefFromAnchor(el, fallback)` is the anchor writer, and it owns the fallback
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

**The two fields that SHOW the URL resolve it ONCE.** `link.href` (the preview card and its
Open/Copy gate) and `link.url` (the bound input) must not use opposite precedence, or a sanitised
anchor would show the difference only as the user commits. The MARK wins, because the form edits
the mark, and the seed covers a selection with no mark yet.

**The mirror is written through ONE verb.** `writeMirror(href, hasLink)` sets `link.href` and
`link.hasLink` together, because they are one datum: "the URL this link has" and "the mark is there".

**The funnel clears the mirror, and it is the only thing that does.** The mirror describes the open
link, so `setCurrent` clears it for any bubble that is not a link's. An opener cannot know which of
the funnel's arms will run, and a mirror left behind would make Open and Copy act on another link.
The link's own seed (`syncHrefFromAnchor`) runs after the funnel returns.

**`runAction` applies the settle ladder ONCE, and callers must not apply it again.** It
returns an already-settled `boolean | Promise<boolean>`: the store closes the bubble in `onSettled`,
which runs only when the action gave an answer. `ContextBubble` awaits that boolean directly.

**The link form's seed is bounded like the find bar's** (`FIND_SEED_MAX_CHARS *
SEED_POSITIONS_PER_CHAR`, applied to the range before `textBetween`), so `Ctrl+A` then `Cmd+K` does
not walk the whole document. See
[editor-find-replace.md](editor-find-replace.md#the-stores-shape).

`markHref(editor)` is the one reader of the mark. It returns `''` rather than throwing, since every
caller is a seed or a teardown, and reports the failure through `reportDegradation`. The two callers
write differently: `link.openForm` always writes (`markHref() || seedHref`), and the `editLink`
reseed only a non-empty value, so that an empty read does not clobber a draft.

**Three writers, three policies, all latch-guarded.** `syncHrefFromAnchor` does not clear when it
cannot read; `writeMirror` (through `closeToCard`) writes the pair and wants the mark's `''` to
land; `setMirrorHref` clears or re-seeds the href for the funnel.

## The caret tick (`state/caret-tick.svelte.ts`)

**The counter exists because two of the bubble's `$derived`s read the EDITOR, and
nothing in Svelte's graph changes when the caret does.** `inCodeBlock` asks
`editor.isActive('codeBlock')`, and `rows` asks the marks (and the merge/split probe) for every
action in the row. None is a reactive read, so neither recomputes when the caret moves.

**`rows` reads the tick only when some row's answer can move with the caret**:
`isEditorReadingAction` (`bubble-actions.ts`) covers a header toggle, a mark toggle or
`mergeOrSplit`. It asks the action, not the target type, since a host may put a `pressed` action on
the link menu.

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

**It is a COUNTER** because consumers need invalidating, not the value. `mount-editor.ts` bumps it
from the rAF-coalesced per-transaction refresh (`bubble.bumpCaretTick()`). `shell.ts` owns it, since
the "more below" hint reads it too. `destroy()` latches and writes nothing: a reactive write during
teardown would schedule a render on an unmounting component.

## The copy flash (`state/copy-flash.svelte.ts`)

`createCopyFlash<T>()` is a keyed payload shown for `COPY_FLASH_MS`, replaced rather than stacked,
with its own `destroy()` latch and the ownership test `valueFor(key, identity?)`. The payload is
the anchor identity (a link's href, an image's `src` or a selection range), since a flash must not
survive a move to another target. `clear()` and `value` have no caller; they are what a surface
without an anchor would need.

**The confirmation is keyed by action, anchor element and selection range**: URL strings collide
across anchors with one href, and the container element across selections.

**Both outcomes are gated on that identity, the FAILURE one above all**: a clipboard rejection
lands late, and the always-mounted region would speak "Could not copy" about another selection.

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

Pure functions of an editor accessor and four values: `pressed`, `disabled` (the href gate and
`mergeOrSplit`), `anchorExtra` (the copy flash's identity) and `state(action)`, which answers
`pressed`, `disabled` and the reason in ONE pass, so the URL is parsed once per row.

`anchorExtra` reads `opts.getAnchor()` once: the menu and href are compared as a pair.

**The identity is the TARGET's own `selFrom`/`selTo`, not the live selection**, which can have moved
before the coalesced refresh replaces `bubble.current`.

### `reason` — the sentence that says WHY

A disabled control with no reason is a dead end, so the reason is part of `state(action)` and both
the action row and the link card render it from one `BubbleRow`, with `messages.unsafeLink` and
`messages.mergeSplitUnavailable`. It rides in the tip and the proxy's description, never in the
accessible name (WCAG 2.5.3).

## The bubble's view state (`state/bubble-view.svelte.ts`)

`bubble.svelte.ts` owns the TARGET and the forms. `createBubbleView` turns them into what is
on screen: which surface, its rows, its clamped position, the copy flash, and what a press does.
`ContextBubble.svelte` is markup over it, which is the rule every other surface already followed
(`TableHandles` over `table-band.svelte.ts`).

**Both surfaces that show actions render the same `BubbleRow`s**, each with pressed, disabled, why,
copied and label.

It takes the component's props through a getter, as `createTableBand` does, and it is created at
component init because it registers effects. `destroy()` releases the viewport watch and the flash
timer; Svelte releases the effects.
