# Editor context menus: triggers and renderer

The config and dispatch are in [editor-context-menus.md](editor-context-menus.md).

## Trigger mechanics (Editor)

- **Hover** — window-level `pointermove`: a timer (config `showDelay`, 350 ms)
  opens the menu for the element under the pointer; hovering while a drag is in
  progress is ignored (`e.buttons`). `showDelay` goes through
  `hoverShowDelayMs`, because it is the config's only NUMERIC field: a
  `undefined` / `NaN` / negative / string value is coerced by `setTimeout` to
  `0`, which opened the bubble on contact and re-opened it on every
  pointermove. Anything unusable becomes `DEFAULT_SHOW_DELAY_MS` (350). While open, the menu stays open only while
  the pointer is on the menu or its anchor, with a 120 ms grace for the gap
  between them. A press inside the editor dismisses it (in readonly the click's
  own `handleClick` re-opens it for a link/image). The timer guards against
  detached anchors — an element deleted while the timer was pending opens
  nothing.
- **Click fallback** — in the readonly view, a click on a link/image opens the
  menu instead of navigating away, and a KEYBOARD activation (Enter on a focused
  link) opens it too: a keyboard press dispatches a `click` with no mouseup, so
  the mouseup path never sees it. In edit mode, a touch `pointerup` on a
  link/image opens the same menu for links/images configured for `hover` or
  `click`, so touch users do not need a hover-only affordance.
- **Where the navigation guard lives** — on the CLICK, not on the mouseup.
  ProseMirror delivers its `handleClick` prop from its MOUSEUP handler
  (`MouseDown.up()` → `handleSingleClick` → `someProp('handleClick')`), and
  there is no `click` listener anywhere in prosemirror-view — so a
  `preventDefault()` inside `handleClick` lands on the mouseup, whose default
  action is not link activation. The navigation is the CLICK's default action,
  so the guard that stops it is a `handleDOMEvents.click` arm, and the press
  that opened the bubble leaves a CLAIM naming the element whose click is
  swallowed. A keyboard activation is the same arm's other case: with no
  mouseup, `detail === 0` is the only thing that distinguishes it from a
  pointer click.
- **Selection** — `bubble.refresh` runs on every transaction/selection
  change, but a pointer selection is held until the matching document-level
  `pointerup`/`pointercancel`; only then does a non-empty selection show the
  text menu. This prevents the bubble from flashing while the mouse is still
  dragging text. When the selection collapses, the bubble closes. A
  `CellSelection` (a drag across cells, or the merged cell left selected after a
  merge) is not a text selection and never opens it: merge/split is ON DEMAND
  through the cell handle (`TableCellHandle`). This is also
  why mutating actions feel sticky: the menu re-opens for as long as its
  condition still holds. Runs in both modes (edit + readonly). The table menu
  is available from row/column handles, the cell handle, via `Alt+Shift+T`
  (the one bubble that carries the table group, alone — `tableMenu` on the
  target; only over a merged cell or a multi-cell selection), and `Mod+Shift+M` dispatches merge/split from the document with no
  selection at all — see `resolveSelectionTableActions` and
  [editor-tables.md](editor-tables.md#merge-and-split).
- **Blur suppression** — losing focus to the toolbar, the find/link panels or
  the page dismisses selection-driven menus and keeps them closed until the
  next real selection change (`selectionUpdate`); without this, the refocusing
  transaction of a toolbar action would pop the bubble straight back under the
  pointer. The find panel is skipped too — navigating results moves the
  selection and would otherwise summon the text menu over the bar. Opening a
  palette panel is exempted (its trigger's press is preventDefault'd by the
  bubble, so focus should never leave) — it must not dismiss the bubble.
  Outside presses set the same suppression via the pointerdown handler, so
  the exemption can't leak.

- **One menu at a time** — the bubble targets (`text`/`link`/`image`) share a
  single `bubble.current` state slot; opening one replaces any other. The table
  handle bubble is separate (it lives in `TableHandles.svelte` and closes on
  scroll/outside-press), so the two never fight over the slot.

## Renderer

One `fixed` popover anchored above the target (flipped below it when near the
viewport top), re-anchored on scroll via a capture-phase listener, themed like the
toolbar. `onpointerdown` preventDefault keeps the editor focused so the selection a
text menu acts on survives the button press; Escape and any press outside
menu + editor close it. A divider renders before `danger` actions. Copy actions
(`copy`/`copyText`) keep the bubble open and announce success or failure via
the editor-owned polite live region with a stable button label (no visual
flip to bare "Copied"); Open on an unsafe href renders disabled ("Unsafe link — not opened")
instead of silent no-op. The failure sentence is `messages.actionFailed` on every surface
that dispatches the registry (menu, bubble, table band); `contextActionFailedMessage` is
the DEV breadcrumb, never the announcement.
The palette actions render as dropdown panels in the component's shared
`openMenu` slot (the two are mutually exclusive with every other panel);
their triggers are the shared `PanelTrigger` carrying the module class `ed-cmb`,
styled by the unscoped `editor-chrome.css` — extracted precisely so the toolbar's
copy and this one cannot drift. A press inside an open panel is recognised directly
(the pointerdown handler knows `openPanelEl`) and never counts as outside.
Palette panels close with the menu — a stale open picker can never survive a
menu re-open.

For a text or link menu, the in-place link form (`bubbleLink` / `editLink`)
swaps the button row for the shared two-field `LinkForm` (Display text + Link
URL) with Apply, a Cancel, an Open-link icon and a Remove-link icon; Cancel renders
in BOTH variants, because the alt-text form in the same bubble shows the same
dismiss control and one dismissive action must not be two different controls. For an image target,
`editImage` swaps in the alt-text form (`ImageForm.svelte`) with the same
command-result handling: a failed update — including the form's own refusal when
the selection no longer sits on the image it was opened for, since
`updateAttributes` writes at the current selection — keeps the form open and
exposes an inline error. The URL field accepts relative,
site-relative, and dot-relative values as well as safe absolute URLs; the form's
action is marked `novalidate` and only closes when the underlying editor operation
returns success. The fields keep native focus because `BubbleShell`'s `onpointerdown`
returns early for `TEXT_FIELD_SELECTOR`. A wrapper `stopPropagation` there would break Svelte's
delegated walk, so the document-phase `pointerdown` handlers in `doc-listeners.ts` would never run.
Both
context form states are exempt from blur
and hover dismissal. They also gate `bubble.refresh` so caret transactions
cannot flash a table menu underneath an open form. Link hrefs and `hasLink` are
read from the current selection/anchor, so editing one link cannot leave another
link's URL or draft active. The form closes when the menu closes, another target
replaces it or `setValue` replaces the document.
