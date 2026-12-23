# Editor context menus

The editor's floating menus — table cell, link, image and text-selection bubble —
are one config-driven system in `src/lib/editor/editor-menus.ts` (global default,
overridable per instance via the `menus` prop) rendered by a single generic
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
  `readonlySafe`, so a host registering custom read-only actions sets the flag
  instead of relying on the list alone. The readonly view has no toolbar: the click fallback (see below) makes
  this menu the only link/image affordance there, and its text bubble (just
  Copy) the only way to copy a selection. ProseMirror syncs DOM selections and
  fires `selectionUpdate` in non-editable views too, so the bubble works
  there. Table handles also read this config: the row/column bubbles list the
  band's actions from `edit` filtered by `TABLE_BAND` — the row entries
  (`addRow*/toggleHeaderRow/moveRow*/deleteRow`) on a row handle, the column
  ones (`addColumn*/toggleHeaderColumn/moveColumn*/deleteColumn`) on a column
  handle — and delete-table renders only when `deleteTable` is configured.

`resolveMenuActions(type, isReadonly, menus = editorMenus)` turns ids into registry entries.
An unknown id, a missing section, or a missing/non-array list is DEV-warned per fault and
dropped, so a config edit can never crash the renderer. The shape guard is
`sectionActionIds`, shared with the table band's resolver — `table-handle-actions.svelte.ts`
read `config.table.edit` directly, so a partial host config (`{ enabled: true, table: { event:
'handle' } }`) passed its enablement check and then threw `TypeError: undefined is not
iterable` _inside_ `TableHandles`'s `$derived`, which blanked the band bubble and took the
click handler with it. Two resolvers of one config, two answers; there is now one.

**The config is deep-frozen, and the failure mode is a THROW rather than a silent no-op.**
The module is ESM (strict mode), so assigning to a frozen property raises `TypeError: Cannot
assign to read only property`. That is the desired outcome — a host that tries it learns
immediately — but it means "my config did not take" debugs start here, not in the consumer.

**…and the shape guard has to be REACHED, not merely exist.** `openTableMenu` re-derived the same
answer inline — `menus.table?.event !== 'handle' || menus.table.edit.length === 0`, optional-chained
on the section and unguarded on its list three lines apart — so the very config the resolver was
created to survive threw again, this time from `context-menu.svelte.ts` rather than from the
component. It was reachable from `mount-editor.ts`'s ContextMenu key, which has already called
`e.preventDefault()` by that point: the browser's own menu was eaten, an uncaught `TypeError`
reached `window.onerror`, and nothing opened. `Alt+Shift+T` failed the same way. A shared predicate
nobody calls is a documented answer, not the answer.

**And the two band lists are now ONE list.** `resolveBandActions` INTERSECTS `menus.table.edit`
with `TABLE_BAND`, so a band key that never reached the config rendered nothing — and reported
nothing, because `resolveMenuActions`' `warnOnce` never fires for an id that IS in the registry and
merely absent from the configuration. The `satisfies` on `TABLE_BAND` fenced it against
`tableHandleCommands` and nothing fenced it against the config; there was no test on `TABLE_BAND`
at all. `menus.table.edit` is now `[...Object.keys(TABLE_BAND)]`, including the two band-less ids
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

**`sectionActionIds` also DE-DUPLICATES, and that is not cosmetic.** `resolveMenuActions` used to
carry its own `seen` Set; the band's resolver did not. `TableHandles.svelte` keys its band as
`{#each … as a (a.id)}`, so a host config naming `deleteRow` twice reached Svelte's
`each_key_duplicate` — which unmounts the WHOLE component, in production as well as in dev.
`menus` is a plain-JS prop nothing type-checks, so a repeated entry is an ordinary authoring slip
rather than a malformed type: the same class of input the `Array.isArray` guard exists for, reached
by a typo instead of a missing field. Both resolvers now read the one answer, so they cannot
disagree about whether a repeat is legal.
The registry
has a null prototype, and `registerContextAction` validates the id, label, and
single implementation before freezing the entry; unregistering restores an
overridden built-in or removes a custom action.

**The registry map is exported, and the export is on no barrel.** `contextMenuRegistry` is
exported for the module's own tests, which need an observation point — they assert what a
built-in id resolves to, that an entry is frozen, and that a registration stack unwinds in
order, none of which is reachable through `lookupContextAction` alone. Only the ENTRIES are
sealed; the map itself stays extensible so registration keeps working, and a host that
reached it could assign over it and change every later instance. `surface.dom.test.ts` fences the
map off both barrels, so "not on any barrel" is checked rather than asserted.

**The disposer `registerContextAction` returns is ORDER-INDEPENDENT**, because the registry
entry is always the TOP of a per-id stack and emptying the stack falls back to the built-in.
Two registrations of one id disposed in registration order otherwise leave the first host's
action installed forever, silently. See
[editor-public-surface.md](editor-public-surface.md).

**The memo has FOUR inputs, and two of them are not arguments.**
`resolveMenuActionsMemo` is keyed on `(menus, type, isReadonly, registryVersion)` plus the
CONTENTS of `menus[type][mode]`. The
answer is read out of `contextMenuRegistry`, which `registerContextAction` mutates at
RUNTIME, so an argument-only key served a pre-registration array to a host that overrode
`editLink` or `open` after a bubble had already rendered — and then `runMenuAction`'s
identity check failed and ran the STALE `action.run`, so the override was not merely
unrendered but unreachable. `writeRegistryEntry` is the only writer, so the version bump is a
fact rather than a promise. The outer key is a `WeakMap` on the config: the previous single
shared slot retained a host config for the module's lifetime _and_ missed on every call when
two editors used different configs, so the saving only materialised with exactly one caller.
The inner map is bounded by the `(type × isReadonly)` pairs — a stale entry is overwritten,
not left beside a new versioned key.

**And the fourth input is the one a key built from arguments cannot see.** `resolveMenuActions`
reads `menus[type][mode]`, and the outer key compared only the container's **identity** — so a
host whose config object is stable while it mutates that list in place (`push` an action when a
feature is enabled, the ordinary thing to do from plain JS) got a permanently stale array.
That is §18's shape reached from the other direction, and it carried the same second half:
the stale array is what `runMenuAction`'s `action === registered` identity check fails on, so
the override was not merely unrendered, it was **unreachable**. `editorMenus` itself was safe
only because `deepFreeze` seals its arrays by aliasing; a host config gets no such treatment
and `types.ts` documents `menus` as a live swappable prop, not an immutable one.

The inner key therefore carries `sameIdList(hit.sourceIds, sourceIds)` — an element-wise
compare against a stored **copy**, because an in-place mutation keeps the array's identity.
It is not a string fingerprint: joining allocates on the keystroke path the cache exists to
protect, and the list is a handful of ids, so the walk is cheaper than the ~10 registry lookups
it guards. `configuredIdList` is the one place that knows which key holds the list, shared with
`sectionActionIds` — a second spelling of "where do the ids live" is how the memo's key came to
cover the container and not its contents. It is deliberately NOT exported: a name on a barrel
is a second way to spell an answer, and `sectionActionIds` is the public one.

**`registryVersion` makes the memo CORRECT; it does not make the SURFACES re-render, and that
was a separate bug.** A plain module `let` is not a rune, so a `$derived` that calls the memo
tracks nothing about a later registration: a text bubble survived it (the caret rewrites
`contextMenu` every transaction, dragging the derived along), but a link or image bubble has no
such invalidation and kept rendering the row set from before the write — with the same
second-half as above, the row that stayed on screen after `unregisterContextAction` being one
whose `runMenuAction` identity check then fails. `editor-menus.ts` publishes the change
(`onRegistryChange`) and the surfaces that render registry rows subscribe and `void` a tick
inside their deriveds; see
[editor-bubbles.md](editor-bubbles.md#a-registry-write-is-a-reactive-edge).

**A host should hand this memo a STABLE `menus` object, and `types.ts` says so on the prop.**
The outer key is the config's identity, so an inline literal rebuilt per render is a new key
every time and misses on every keystroke: the memo is what keeps the registry walk off the
caret path, and a per-render config turns it back into a per-keystroke walk. Swapping the
object is for a meaningful change (a flag, a surface), not for re-serialising the same config.

## The trigger gates

A section's `event` answers "how is this menu summoned"; three predicates in `editor-menus.ts`
answer "may THIS trigger open THIS section's bubble at all":

- `sectionOpensOnPress` — the pointer / click / tap path.
- `sectionOpensOnHover` — the pointer-RESTING path.
- `sectionOpensOnHandle` — the table row/column band.

They are three and not one because the three questions genuinely differ, and collapsing them
would change behaviour. `press` is the union the pointer/click/tap paths want; `hover` is the
narrower one, so a host that moves a section to `click` does not also get the hover bubble — a
`click` section must NOT arm on hover. A section declaring `'selection'` opens on none of
them: the text bubble is caret-driven and never resolved from a target element.

**An absent section is NOT a denial on the press path, and IS one on the hover path.** The
press path is additive — a tap or click that finds a link opens the bubble for it — so an
absent section must not silently turn a working click into a dead one. The hover path is
strict about absence because there the section is what ARMS the timer: no section, nothing to
arm. A real `EditorMenusConfig` carries all four sections, so the two only diverge for a
partial config.

**The table handles get the whole predicate, not one half.** `menusEnableTableHandles` is
`menus.enabled && sectionOpensOnHandle(menus.table)`, and it is one function because the
composite test is a POLICY rather than an incidental condition: a host that moves
`menus.table.event` to `'click'` wants the handles to disappear entirely, not merely to stop
opening bubbles. `menus.enabled` is the half most likely to be dropped — it is the global
switch, and a surface that forgets it still works in a test whose config leaves menus
enabled.

## Action registry

Each action is `{ id, label, icon, run | hook | palette, danger? }`. **Exactly one of `run`,
`hook` and `palette` is required** — `run` and `hook` are optional in the TYPE, because
`palette` is an alternative to them rather than an addition, and a host action list is plain
JS that nothing type-checks. `registerContextAction` enforces it by throwing; the other
validator, `state/context-menu.svelte.ts#runMenuAction`, now enforces it by DECLINING.

It used to dispatch such an action as a **success**: `action.run?.()` yields `undefined`, and
`settleActionResult` folds that as `raw !== false`, so the bubble closed as if the command had
run and `ContextBubble.runBubbleAction` took its `ok` arm. There was no decline path and no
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
  STATE store implements them in `runMenuAction` (`state/context-menu.svelte.ts`) and the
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
lives beside the `readonlySafe` field it reads — a predicate that has to be imported from a
second module to check a second module's type is one refactor away from being wrong in one of
them. `runContextAction` and `runMenuAction` test the live editor at DISPATCH time;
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
from the tuple, so a fifth palette fails to compile at the type, fails the runtime guard in
`registerContextAction`, and is reported at render time rather than silently rendering no
trigger.

**The three id-lists are frozen EXPLICITLY, at their own declarations.**
`COPY_ACTION_IDS`, `TOGGLE_ACTION_IDS` and `HREF_GATED_ACTION_IDS` are the module's only "a
host adds its own id here" lists, and `freezeIdList` freezes each of them where it is
declared — unconditionally, because the throw is the documented outcome (a host that mutates
one of these learns immediately rather than leaking the change across instances) and a list
that threw only in DEV would be a third answer. `deepFreeze` cannot do it: it reaches the
config's arrays by ALIASING, so `link.readonly` and `image.readonly` (which ARE
`HREF_GATED_ACTION_IDS`) are frozen while `text.edit` (a SPREAD COPY of `TOGGLE_ACTION_IDS`)
is not — the policy would be an accident of which layout modifier the caller passed. These
are flat string arrays, so `Object.freeze` is enough.

Every fault the resolution path can hit — an unknown id, a missing section, a
non-array list, an action that ran without a `ctx.type` — reports through
`warnOnce(key, message)`. "One resolution, one warning" is a REQUIREMENT here, not a
nicety: `resolveMenuActions` runs inside a `$derived` on every `contextMenu` write, so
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
the bubble state's `runMenuAction` (the state half) alike.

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

## A host-supplied list: one cache, one resolver

The slash palette's catalog (`slash-command.svelte.ts`) is the module's other host-extensible
list, and it answers the menu resolver's two questions — which entries are in scope, and what
happens to a repeat — the same way. The surface itself is described in
[editor-slash-commands.md](editor-slash-commands.md); what follows is the general rule.

**The cache is keyed on the ORIGINAL array, and that is load-bearing twice over.** The
de-duplicated copy is allocated per call, so a `WeakMap` keyed on it could never hit and every
keystroke of a catalog containing a repeated object would redo the whole normalisation. The
invariant the key exists to hold is untouched by this: the list is host-overridable
(`addOptions`), so a host that swaps the catalog gets its own entry, and two editors on a page
with different catalogs cannot read each other's. A `WeakMap` so a discarded catalog is
collectable.

**The normalisation is not free, and the values it normalises never change.**
`normalizeFilterQuery` is two regex executions plus a `String.normalize` plus a handful of
intermediate strings per field, and `filterCommands` runs on every keystroke of the query —
over rows that are module constants.

**A plain `Map` inside, deliberately not a `SvelteMap`** (hence the eslint disable), and the
reasoning `state/panel.svelte.ts`'s `triggerEls` and `state/toolbar.svelte.ts`'s `activeAligns`
already give for scratch built and discarded inside one call: a reactive collection builds a
source per key and routes writes through Svelte's rune-aware `set()`, which buys nothing here
AND throws `state_unsafe_mutation` inside an active reaction. Nothing reads it from a
template, a `$derived` or an effect.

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
- **Selection** — `refreshContextMenu` runs on every transaction/selection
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
  selection at all — see `SELECTION_TABLE_ACTION_IDS` and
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
  single `contextMenu` state slot; opening one replaces any other. The table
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
instead of silent no-op. The failure sentence is `ACTION_FAILED_MESSAGE` on every surface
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
and hover dismissal. They also gate `refreshContextMenu` so caret transactions
cannot flash a table menu underneath an open form. Link hrefs and `hasLink` are
read from the current selection/anchor, so editing one link cannot leave another
link's URL or draft active. The form closes when the menu closes or another target
replaces it.

## Adding a menu

1. Add the target type + `event` + action lists to `editorMenus`.
2. Register the actions with `registerContextAction` (remove with
   `unregisterContextAction`). Built-in entries are frozen — direct
   assignment to `contextMenuRegistry` is not the path; the helpers freeze
   on add so a host extension cannot leak across instances.
3. If the action behaves like a copy, a toggle or an href-gated action, add its
   id to the matching list as well — `COPY_ACTION_IDS` / `TOGGLE_ACTION_IDS` /
   `HREF_GATED_ACTION_IDS`. Those are the module's only "a host adds its own id
   here" lists, and a host action left out of one renders without the state it
   was supposed to carry. See
   [editor-public-surface.md](editor-public-surface.md).
4. Wire the detection: selection-driven targets go into `refreshContextMenu`;
   pointer targets go into the hover handler / readonly `handleClick`.
5. The renderer needs no change unless a new `palette` kind is added.
