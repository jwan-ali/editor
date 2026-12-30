# Editor context menus

The editor's floating menus — table cell, link, image and text-selection bubble —
are one config-driven system: `menu-config.ts` holds the config (global default, overridable per
instance via the `menus` prop), `menu-actions.ts` the actions and `menu-resolve.ts` which of them a
bubble shows. They are rendered by a single generic
popover in `Editor.svelte`.

## Config

`editorMenus` maps a target type (what the pointer/caret is over) to:

- `event` — how the menu is summoned: `hover` (link/image, the default trigger),
  `click` (readonly link/image fallback and touch edit-mode fallback),
  `handle` (table: the Notion-style row/column handles own the table UX — the
  old caret-triggered table bubble is gone; the bubble state's target type is
  now only `text`/`link`/`image`. Handles follow the hovered table, with the
  caret's table as fallback; hovering a handle button previews its band),
  `selection` (text: bubble menu over a non-empty selection).
- `edit` / `readonly` — action id lists per mode. Edit gets the mutating actions;
  readonly only consuming ones (`open`, `copy`, plus `copyText` for selected
  text). The dispatch guard is per-action, not per-list: `runContextAction`
  no-ops mutating actions on a non-editable editor unless the action carries
  `showInReadonly`, so a host's own read-only action sets the flag; it needs no list. The readonly view has no toolbar: the click fallback (see below) makes
  this menu the only link/image affordance there, and its text bubble (just
  Copy) the only way to copy a selection. ProseMirror syncs DOM selections and
  fires `selectionUpdate` in non-editable views too, so the bubble works
  there. Table handles also read this config: the row/column bubbles list the
  band's actions from `edit` filtered by `TABLE_BAND` — the row entries
  (`addRow*/toggleHeaderRow/moveRow*/deleteRow`) on a row handle, the column
  ones (`addColumn*/toggleHeaderColumn/moveColumn*/deleteColumn`) on a column
  handle — and delete-table renders only when `deleteTable` is configured.

`resolveMenuActions(type, isReadonly, menus = editorMenus)` turns ids into registry entries. An
unknown id, a missing section or a missing list is warned about once and dropped, so a config can
never break the renderer. `menuActionIds(menus, type, mode)` is the one reader of a configured list,
for the bubbles, the table handles and `openTableMenu`: `menus` is a plain-JS prop that nothing
type-checks, and a second reader without the guard throws inside a `$derived`.

**The config is deep-frozen, and the failure mode is a THROW rather than a silent no-op.**
The module is ESM (strict mode), so assigning to a frozen property raises `TypeError: Cannot
assign to read only property`. That is the desired outcome — a host that tries it learns
immediately — but it means "my config did not take" debugs start here, not in the consumer.

**And the two band lists are now ONE list.** `resolveBandActions` INTERSECTS `menus.table.edit`
with `TABLE_BAND`, so a band key that never reached the config rendered nothing — and reported
nothing, because `resolveMenuActions`' `warnOnce` never fires for an id that IS in the registry and
merely absent from the configuration. Nothing fenced it against the config, and there was
no test on `TABLE_BAND` at all. `menus.table.edit` is now `[...Object.keys(TABLE_BAND)]`, including the two band-less ids
(`deleteTable`, `mergeOrSplit`), so there is no literal left to keep in step.

**KEY ORDER IS THE MENU ORDER**, which is a new consequence of that derivation and the reason the
assertion is a list rather than a set: the resolved ids are what the bubble renders top to bottom,
so `TABLE_BAND` is where a row is inserted, and reordering it changes the UI.

The one place that needed the band-less id by NAME is `resolveBubbleButtons`, whose delete slot used
to read "the first `side: null` key in `TABLE_BAND`". That was correct while `deleteTable` was the
only band-less entry and became wrong the moment `mergeOrSplit` joined it — key order puts
`mergeOrSplit` first, because the menu wants it there — so the caret's merge/split was resolved into
the Delete-table slot. It is `DELETE_TABLE_BAND_ID` now, typed `keyof typeof TABLE_BAND`, so a
rename fails to COMPILE. The menu order and this filter were two answers to one question and only
one of them was asked out loud.

**`menuActionIds` also drops a repeated id.** The bands are keyed by id (`{#each … as a (a.id)}`), and
a repeated key unmounts the whole component, in production too.

**The registry map is exported, and the export is on no barrel.** `contextMenuRegistry` is
exported for the module's own tests, which need to see what a built-in id resolves to and that an
entry is frozen. `surface.dom.test.ts` fences the map off the barrel.

**A format or a table action is defined once, elsewhere.** The registry builds bold, italic, strike
and code from `FORMATS` (`formats.ts`), which the toolbar and the slash menu read too, and its table
rows from `TABLE_BAND` (`table-commands.ts`). Two things stay apart on purpose: the slash menu never
switches a format off (see [editor-slash-commands.md](editor-slash-commands.md#the-block-commands)),
and the bubble's **Clear formatting** removes marks only, where the toolbar's also resets the block.

## A host's own actions

`<Editor actions={[…]} />` takes `ContextMenuAction[]`: `id`, `label`, `menu` (`text`, `link` or
`image`), `run`, and the optional flags `icon`, `pressed`, `copies`, `needsSafeHref`, `showInReadonly`
and `danger`. An action without an `icon` shows its label (the built-in rows are icon-only), and
the link card and bubble rows wrap. `Editor.svelte` puts them on the menus config as `hostActions` (`ActiveMenus`), so every
resolver that already takes `menus` sees them and nothing is shared between editors. They render
after the built-ins of their menu; an action with a built-in's id takes its place in the row. The
table bubbles and the code-block selection keep the built-ins (the latter still shows an action
with `copies`). The resolver drops an action without an id, a label, a `run` and a known menu,
and a repeated id, with a warning: a repeated key would throw in the menu's `{#each}`.

The array is read as a value: a change inside it is not seen, so pass a new one.

**`run` and `pressed` get a `signal`** (`run-signal.ts`, one per editor). `setValue`, leaving edit
mode and unmount abort it, and a run that starts afterwards gets a fresh one. A `run` that awaits
would otherwise write into the next record. The editor cannot stop that write by itself: it is the
same instance and the same commands, so the run has to check. In readonly and disabled it need not,
as `edDocumentLock` drops every document change there
([editor-safe-content.md](editor-safe-content.md#refused-documents)).

`setValue` aborts last before the load, after the handlers it runs, so it reaches a run they
started. An aborted run is silent: its `AbortError` is not logged, and the bubble announces nothing
and stays open. The bubble has to check this itself, because `readonly` reopens it on the same
selection, which its target check cannot tell from the old one.

**The memo is keyed on the config and the list's CONTENTS.** The outer key is a `WeakMap` on the
config object, so a host's config is not kept alive and two editors do not evict each other. Below it
there is one entry per type and mode, which holds a **copy** of the configured ids and is compared
element by element: a host may keep its config object and push an id into the list, which the
object's identity cannot show. A stale answer would not only render the wrong buttons;
`runAction` tells a built-in from a host's action by identity, so an override would never run.

**A host should hand this memo a STABLE `menus` object, and `types.ts` says so on the prop.**
The outer key is the config's identity, so an inline literal rebuilt per render is a new key
every time and misses on every keystroke: the memo is what keeps the registry walk off the
caret path, and a per-render config turns it back into a per-keystroke walk. Swapping the
object is for a meaningful change (a flag, a surface), not for re-serialising the same config.

## The trigger gates

A section's `event` answers "how is this menu summoned"; two predicates in `menu-config.ts` answer
"may THIS trigger open THIS section's bubble at all":

- `sectionOpensOnPress`: the pointer, click and tap path.
- `sectionOpensOnHover`: the resting pointer. It is narrower, so a host that moves a section to
  `click` does not also get the hover bubble.

A section declaring `'selection'` opens on neither: the text bubble follows the caret and is never
resolved from a target element.

**An absent section is NOT a denial on the press path, and IS one on the hover path.** The
press path is additive — a tap or click that finds a link opens the bubble for it — so an
absent section must not silently turn a working click into a dead one. The hover path is
strict about absence because there the section is what ARMS the timer: no section, nothing to
arm. A real `EditorMenusConfig` carries all four sections, so the two only diverge for a
partial config.

**The table handles get the whole predicate, not one half.** `menusEnableTableHandles` is
`menus.enabled` and a `table.event` of `'handle'`, and it is one function because the
composite test is a POLICY rather than an incidental condition: a host that moves
`menus.table.event` to `'click'` wants the handles to disappear entirely, not merely to stop
opening bubbles. `menus.enabled` is the half most likely to be dropped — it is the global
switch, and a surface that forgets it still works in a test whose config leaves menus
enabled.

## Action registry

Each action is `{ id, label, icon, run | hook | palette, danger? }`. **Exactly one of `run`,
`hook` and `palette` is required** — `run` and `hook` are optional in the TYPE, because
`palette` is an alternative to them rather than an addition, and a host action list is plain
JS that nothing type-checks. `state/bubble-dispatch.ts` enforces it by
DECLINING. A host's own action has `run` only.

It used to dispatch such an action as a **success**: `action.run?.()` yields `undefined`, and
`settleActionResult` folds that as `raw !== false`, so the bubble closed as if the command had
run and the bubble's `runBubbleAction` took its `ok` arm. There was no decline path and no
log. The gate lives in the store because that is where the two validators meet — §21: move the
answer rather than re-spell it. It `warnOnce`s, since the shape is a config fault and a per-press
warning would be a flood on the render path this module already documents as the only one that
runs on every keystroke.

- `run(ctx)` — acts on `{ editor, type }` plus an optional menu anchor

- `run(ctx)` — acts on `{ editor, type }` plus an optional menu anchor
  (`el`, `href`, `src`). Hover/selection targets always pass a real anchor.
  Handle-bubble actions (row/column insert/delete/header-toggles) focus the
  handle's band first via `focusCellAt`, so they act on the clicked handle,
  not the caret; the MOVE actions instead pass their source cell's document
  position to `moveTableRow`/`moveTableColumn`, which resolves the table from
  it without a focus side-effect. The selection bubble's merge/split and plain
  caret-driven dispatches act through the editor alone, so `run`
  implementations that read the anchor must guard on it. Link/image actions place the caret on the
  hovered element first (`posAtDOM`), because the caret is wherever the user
  last clicked, not where the mouse is; the config-agnostic renderer never
  guesses targets itself.
- `hook` — `editLink` / `bubbleLink` / `editImage` need component state, so the bubble
  STATE store implements them in `runAction` (`state/bubble-dispatch.ts`) and the
  component calls it. Link hooks transform the menu in place into a link form (a
  Display-text and a Link-URL field, then Apply plus an Open-link icon and a
  Remove-link icon; Enter applies, Escape cancels); `bubbleLink` (text menu) edits the live
  selection, while `editLink` first
  places the caret one position INSIDE the hovered link so the prefill and `extendMarkRange`
  apply to it. At the link's start the caret counts as outside it whenever text precedes, and
  Apply inserted a second link. `editImage` selects the anchored image and opens the alt-text form.
  The hook pattern keeps the registry free of component state.
- `palette` — `color` / `highlight` render as swatch-grid dropdown panels
  anchored to their trigger (like the toolbar's) instead of buttons — text
  menu only.
- `danger` — destructive actions (`removeLink`/`removeImage`,
  `deleteRow`/`deleteColumn`/`deleteTable`) render with danger styling and a
  preceding divider. The renderer keys off the flag, not the id prefix, so a
  renamed action keeps its treatment. Vocabulary: `Delete` for table structure,
  `Remove` for link/image; `Copy URL` (the anchor's href/src) vs `Copy` (the
  selection text); `…` suffix always marks in-flight (`Uploading image…`).

**The readonly gate is ONE definition, and it has three call sites of two shapes.**
`actionAllowedInReadonly` answers "may this action run on a non-editable editor", and it
lives beside the `showInReadonly` flag it reads — a predicate that has to be imported from a
second module to check a second module's type is one refactor away from being wrong in one of
them. `runContextAction` and `runAction` test the live editor at DISPATCH time;
`resolveMenuActions` filters a list at RENDER time and additionally warns per dropped id. All
three are needed and none is redundant, but a fourth spelling would be a fourth place to
forget the flag — and the failure is quiet in the dispatch halves, where an action dropped
where nothing is rendered looks identical to an action that was never registered.

**The flag is per-action, never computed once and applied to every action in a loop.** A
loop-invariant expression over-gates everything, and here it would disable exactly the two
actions that RECOVER an unsafe link — `editLink` and `removeLink`, which are deliberately not
href-gated.

**The palette vocabulary is FOUR ids, and the `ctx*` pair belongs to the bubble.**
`PALETTE_IDS` carries `color` / `highlight` for the toolbar and `ctxColor` / `ctxHighlight`
for a bubble: the `ctx*` ids exist because a bubble must not displace the panel-slot toolbar
form, so an action rendered IN a bubble has to open the `ctx*` one. `PaletteId` is derived
from the tuple, so a fifth palette fails to compile until it is handled.

**What a row does besides running is a flag on its action**, not a list of ids: `pressed`
(toggle), `copies` (confirmation, bubble stays open), `needsSafeHref` (disabled on an unsafe link)
and `showInReadonly`.

Every fault the resolution path can hit — an unknown id, a missing section, a
non-array list, an action that ran without a `ctx.type` — reports through
`warnOnce(key, message)`. "One resolution, one warning" is a REQUIREMENT here, not a
nicety: `resolveMenuActions` runs inside a `$derived` on every `bubble.current` write, so
an unwarned site emitted hundreds of identical lines per caret move, which buries the
first occurrence and trains a reader to skip the one that matters. The key is the
caller's own identity, so "once" means once per FAULT. The ledger is a plain `Set`,
not a reactive one, because it is read from `TableHandles`' `bubbleButtons` `$derived`
and a reactive collection there would make the derived self-invalidating.

**The one fault the resolution path cannot see is a section that never opens.** Every
warning above runs inside a RESOLVER, so a section whose `event` its own target type never
asks for — `text` is caret-driven (`'selection'`), `table` is handle-driven (`'handle'`),
and only `link`/`image` open on a press or a hover — is never resolved at all: the host
sees a bubble that does not appear and no line explains it. `warnUnreachableMenus` is
therefore called from the WIRING (`wireEditorInstance`), the one path a host's config
always passes through, rather than from a resolver. It reports a section that names
actions and can never open them, is quiet for an empty section and for
`menus.enabled: false` (the documented global switch), and goes through the same
`warnOnce` ledger, since a mount retry re-runs it.

**The "resolve an id, and if it is unknown warn once" ladder is ONE function:
`lookupOrWarn`.** The two halves that MUST agree are the ledger KEY
(`unknown-action:${id}`, so one typo is reported once rather than once per site) and
the miss VALUE — and a ladder written out at several sites agrees on the key by hand
and drifts on the miss: `false` at the dispatch site, no push at all in the resolver's
loop, `null` at the band resolver. `lookupOrWarn(id)` is the single definition — the
lookup, the key and the `null` miss in one place — so "warn once" means once rather
than once per site. `lookupContextAction` stays exported for the one caller that
legitimately does not want the warning: `resolveMenuActions`' own loop, which also
reports a readonly-unsafe action and so has its own branch. The dispatch half lives in
`actions.ts`; see
[editor-public-surface.md](editor-public-surface.md#actionsruncontextaction).

**The dispatch ladder itself lives in `actions.ts`**, and `settleActionResult` is its ONE
answer to "did it work": `false` is a decline, a rejection is a fault reported DEV-only
through `state/defer.ts#reportDegradation`, and the ladder never rejects and never throws.
See [The dispatch ladder](#the-dispatch-ladder) below.

## The dispatch ladder

`actions.ts#settleActionResult` is the ONE answer to "did it work", and every surface that
dispatches an action settles through it — `runContextAction` (the programmatic half) and
the bubble state's `runAction` (the state half) alike.

**`false` is a DECLINE, and a REJECTION is a fault.** The action ran and said no — an
unsafe Open, a declined copy — and nothing is said about it: a decline is an ordinary
answer, not an event. A rejection is a fault about the ACTION, so it is logged through
`contextActionFailedMessage` (the same string the synchronous throw uses) and folded to
`false`, so the callers cannot each invent their own answer to "what do I do now".

**It NEVER rejects and NEVER throws.** That is the property the callers depend on: they
float it from an `onclick` with no handler anywhere, and a host-registered action is
third-party code by definition.

**What it does NOT promise is that it SETTLES.** It waits on whatever it is handed, and a
host-registered thenable whose `then` invokes neither callback leaves the returned promise
pending forever. The consequence is inert: nothing escapes unhandled, and a bubble simply
never reaches its announce. A timeout would be the repair, and a timeout misreports a
merely SLOW host action as a fault — strictly worse than the gap it closes.

**`onOk` runs on the resolved path only.** A rejection must not close a panel or clear a
form, because the action did not report success. It receives the normalized boolean and
returns what the caller should hand back; it is wrapped like the promise read, because it
is a host continuation and cannot be allowed to fault its caller.

**Every report goes through `reportDegradation`** (`state/defer.ts`), which is DEV-only —
the reporting policy is in
[editor-shell.md](editor-shell.md#the-one-logging-policy).

`runContextAction` applies the ladder to the registry's answer: `false` for an unknown
id, a missing editor or an unsafe-URL reject; `true` for a void dispatch; the Promise for
an async copy action. The registry half is in
[editor-public-surface.md](editor-public-surface.md).

## The other host-supplied list

The slash palette's catalog is host-extensible too, and answers a repeated entry the same way:
the resolver drops it, not the template. It caches nothing. See
[editor-slash-commands.md](editor-slash-commands.md#the-filter).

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
returns early for `TEXT_FIELD_SELECTOR` — a wrapper `stopPropagation` there was
removed deliberately, since it broke Svelte's delegated walk so the document-phase
`pointerdown` handlers in `doc-listeners.ts` never ran, and bought nothing. Both
context form states are exempt from blur
and hover dismissal. They also gate `bubble.refresh` so caret transactions
cannot flash a table menu underneath an open form. Link hrefs and `hasLink` are
read from the current selection/anchor, so editing one link cannot leave another
link's URL or draft active. The form closes when the menu closes, another target
replaces it or `setValue` replaces the document.

## Adding a menu

1. Add the target type + `event` + action lists to `editorMenus`.
2. Add the built-in actions to `contextMenuRegistry` (a table action to `TABLE_BAND`), with their flags (`pressed`, `copies`,
   `needsSafeHref`, `showInReadonly`).
3. If a host should be able to add to the new menu, add its type to `ContextMenuAction.menu` and
   to the check in `hostActionsFor`.
4. Wire the detection: selection-driven targets go into `bubble.refresh`;
   pointer targets go into the hover handler / readonly `handleClick`.
5. The renderer needs no change unless a new `palette` kind is added.
