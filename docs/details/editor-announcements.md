# Editor announcements: live regions

What the editor says to a screen reader, and when. Roles and ARIA wiring are in
[editor-accessibility.md](editor-accessibility.md).

## The always-mounted live region

Dynamic result counts (find's `ed-count`, the slash popup's status, the table-size picker's
hover region, `Editor.svelte`'s load status, `MenuPanel`'s empty state) sit in a single
always-mounted `aria-live="polite"` + `aria-atomic` region. **A span re-mounted per
keystroke is announced unreliably**, and a region and its text mounting in the same frame
announce **nothing** — not unreliably, which is the failure this rule normally describes, but
not at all.

So the region is always mounted and only its BODY is conditional — the shape
`components/LiveRegion.svelte` exists to make unrepresentable.

The find bar shows "1/3" (`.ed-count`, `aria-hidden`) and announces "1 of 3" from a region beside
it, since a screen reader reads the slash form as a fraction or a slash.

**Saying the same sentence twice needs a blank first.** A live region speaks a text CHANGE, so it
is emptied for one task before the write. `createLiveMessage()` in `state/live-message.svelte.ts`
does this, refuses a write after teardown, and blanks the region on `destroy()`. The upload status
row keeps its own repaint, because its value is `{ message, kind }` with a focus-policy guard.

**A live region announces TEXT, and the controls beside it are not text.** An `aria-atomic` region
reads its whole content, so the role goes on the MESSAGE alone, a sibling of any buttons. A region
whose content can arrive after mount (a load failure that follows a retry) is mounted empty
beforehand, and the visible row stays plain text.

**An always-mounted region does not help a surface that publishes a value it does not have yet.**
`@tiptap/suggestion` calls `onStart` with `items: []` and `loading: true`, then `onUpdate` with
the real list. So `mountPopup` waits for a lifecycle call with `!loading`, which is also true of a
genuinely empty result, and `onUpdate` writes nothing while `loading`. The mount is one function
called from both hooks.

**A region that mounts WITH its text announces nothing.** `.sc-empty` is `aria-hidden` so the
sentence is not in the tree twice, which leaves the region as the only accessible copy. For a
popup whose first result is empty, `SlashCommandList`'s `emptyReady` withholds the sentence for
one task, so that the region mounts blank and the write is a change.

## `LiveRegion` is the shape, and its `srOnly` prop is a VISUAL switch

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
DIFFERENT component: `StatusAnnouncer`, below.

## The inventory: several regions, one per channel

One edit-mode editor keeps these mounted: in `Editor.svelte`, `<LiveRegion>`s for the bubble, the
panel family, the table band and the Markdown paste offer; in `LoadStatus` and `ImageStatusRow`, a
`StatusAnnouncer` each. Each channel's sentence is ticketed by its own `createLiveMessage()`, so
one surface's announcement cannot retire another's, which a merged region could.

What the split does NOT fix is the screen reader's queue: polite regions are serialised, so
two channels announcing in the same frame speak one after the other, and a long sentence on
one channel delays the other. The two `role="alert"` regions are assertive and can interrupt
each other. Keep the per-channel split — merging would trade a rare ordering artefact for a
lost announcement — and add a new announcement to an existing region only when it has no
channel of its own.

## Who scheduled the text

Some elements mount _with_ their message: the `FormShell` error paragraph, the find bar's
pattern error and replace-all outcome. Each follows a press the user just made, so announcement
and action belong to one interaction. The always-mounted rule is for `aria-live="polite"` regions
whose text arrives on someone ELSE's schedule: a keystroke, a scroll frame, a caret move.

## Whether a region may be a `<LiveRegion>` depends on its ANCESTRY

- **A panel cannot own a region as a `role="menu"` child, and would not be heard when it opens
  empty.** So `MenuPanel` renders none and calls `panel.announce`, whose one reader is in
  `Editor.svelte`. `a11y.dom.test.ts` fences the shape and `MenuPanel.svelte.dom.test.ts` the
  effect. The effect is gated on the slot (`panel.openMenu === menuId`), since a sentence queued by
  a displaced panel would be spoken for its replacement.

  **`announce` RETURNS a retire**, and the effect returns it as its cleanup: the write happens a task
  later, so a catalog that fills in that window would otherwise hear "No options". The retire is
  scoped by ticket, since the channel is shared.

  **The empty state's own text is NOT `aria-hidden`**, or a dialog that opens empty would have no
  readable content. The element is no live region, so it cannot double the region's message.

- **A status row speaks through `components/StatusAnnouncer.svelte`**, a `role="status"` and a
  `role="alert"` side by side, used by the upload's row and by `LoadStatus`.

  **It is always mounted, outside the `{#if}` of the visible row.** A row mounts with its message, and
  an inserted `role="status"` commonly announces nothing. Two regions rather than one keyed on the
  kind, because a keyed region mounts again WITH its message when the kind flips; here the other
  one is empty. The visible text carries no role, so nothing is announced twice.

  The split is by URGENCY: only an error reaches `role="alert"`. A success and a cancelled upload are
  polite, because a cancel is something the user asked for. `ImageStatusRow.dom.test.ts` pins the
  regions existing before any message, and `a11y.dom.test.ts` that both rows mount theirs
  unconditionally.

- **A gesture whose meaning is in paint gets a sentence.** The table band's drag shows its target
  only with classes, so `move` in `state/band-drag.svelte.ts` announces
  `messages.bandDropTarget(side, index)` whenever the destination band changes. The keyboard route
  is the `moveRow*` / `moveColumn*` band actions.

## Keep selection state out of an `aria-atomic` region

Arrow keys skip the slash popup's uploading row, so a region that also carried the upload state
would repeat it on every press. The state belongs to the row, as its description.

**Every** row resolves its description span, and every row names itself with `aria-label` — ONE rule
with two halves. `role="menuitem"` on a `<button>` takes its name from its contents, so the
description sat inside the name as well as being the described-by target: spoken twice. The fix is
the pairing, not hiding the span: an explicit `aria-label` (the row's title) REPLACES
name-from-content, so the description is announced once, as the description. Hiding the span would
take the description out of the tree. `SlashCommandList.dom.test.ts` fences both halves.

## Every dispatch surface that can decline says so, or says nothing at all

`ContextBubble#runBubbleAction` announces a failed action ("Could not copy" / "Action could not be
completed"), gated on `stillOnTarget()` so that a rejection landing after the bubble moved on is
not heard against another selection. The table band announces through its own channel
(`shell.announceBand`): `bandCommand(...) === false` is a normal answer for a stale band, and
without a sentence the bubble would just vanish.

- **A move declined by the edge** says so: `messages.bandEdge(side, 'start' | 'end')`. Only the
  keyboard can reach this, since `dropTargetIndex` clamps a drag inside the table.
- **A committed move** says so too (`messages.bandMoved(side)`), because a changed place is a
  visual outcome. It names the axis, not indices.

**A declining branch is a user-facing outcome, and a log is a developer-facing one.** A test of
such a branch asserts both the teardown and the sentence.

## Hover announcements are separated from focus announcements by event

The table-size picker gives every cell an `aria-label` of "Insert 3 by 4 table" and mounts
no live region on its FOCUS path, because the cell's own label speaks when focus lands — a
region saying the same sentence would make every arrow press speak twice. The one region it
does mount is written from `onmouseenter` only, and only when the primary pointer can hover
(`(hover: hover) and (pointer: fine)`): touch exploration synthesizes `mouseenter`, so an
ungated region repeats the cell's own name under a screen-reader user's finger. See
[editor-tables-size-grid.md](editor-tables-size-grid.md#the-size-grid).

The region is CLEARED when the pointer leaves the grid. `announceHover` skips a write equal to the
region's content, so without the clear, returning to the same cell would announce nothing. It is
bound to the container's `mouseleave`, which does not fire on a move between cells.
