# Editor context menus: config, host actions and dispatch

The editor's floating menus (table cell, link, image and text-selection bubble) are one
config-driven system: `menu-config.ts` holds the config (a global default, overridable per instance
with the `menus` prop), `menu-actions.ts` the actions, and `menu-resolve.ts` which of them a bubble
shows. How a menu is summoned and rendered is in
[editor-context-menus-triggers.md](editor-context-menus-triggers.md).

## Config

`editorMenus` maps a target type (what the pointer/caret is over) to:

- `event`: how the menu is summoned. `hover` (link and image, the default), `click` (the readonly
  and touch fallback), `handle` (table: the row and column handles own the table UX) or `selection`
  (text: a bubble over a non-empty selection). A table is not a bubble target type: those are only
  `text`, `link` and `image`. Handles follow the hovered table, falling back to the caret's, and
  hovering a handle previews its band.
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

**The config is deep-frozen**, so a host that assigns to it gets a `TypeError` rather than a silent
no-op.

**The two table lists are ONE list.** `menus.table.edit` is `[...Object.keys(TABLE_BAND)]`, and
`resolveBandActions` intersects it with `TABLE_BAND`, so a new band key reaches the config by
itself. **KEY ORDER IS THE MENU ORDER**. The two ids with no side, `deleteTable` and
`mergeOrSplit`, are told apart by name (`DELETE_TABLE_BAND_ID`, typed
`keyof typeof TABLE_BAND`).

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
([editor-stored-documents.md](editor-stored-documents.md#refused-documents)).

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

**A host should hand the memo a STABLE `menus` object** (`types.ts` says so on the prop): the outer
key is the config's identity, so an inline literal rebuilt per render misses on every keystroke.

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

Each action is `{ id, label, icon, run | hook | palette, danger? }`. **Exactly one of `run`, `hook`
and `palette` is required.** A host action list is plain JS that nothing type-checks, so
`state/bubble-dispatch.ts` DECLINES an action with none (and warns once): treating a missing `run`
as a success would close the bubble as if a command had run. A host's own action has `run` only.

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

**The readonly gate is ONE definition**, `actionAllowedInReadonly`, beside the `showInReadonly` flag
it reads. `runContextAction` and `runAction` test the live editor at dispatch time, and
`resolveMenuActions` filters at render time and warns per dropped id.

**The flag is per action, never computed once for a whole list**, which would disable `editLink` and
`removeLink`, the two actions that recover an unsafe link.

**The palette vocabulary is FOUR ids, and the `ctx*` pair belongs to the bubble.**
`PALETTE_IDS` carries `color` / `highlight` for the toolbar and `ctxColor` / `ctxHighlight`
for a bubble: the `ctx*` ids exist because a bubble must not displace the panel-slot toolbar
form, so an action rendered IN a bubble has to open the `ctx*` one. `PaletteId` is derived
from the tuple, so a fifth palette fails to compile until it is handled.

**What a row does besides running is a flag on its action**, not a list of ids: `pressed`
(toggle), `copies` (confirmation, bubble stays open), `needsSafeHref` (disabled on an unsafe link)
and `showInReadonly`.

**Every fault on the resolution path reports through `warnOnce(key, message)`**, keyed by the
caller, because `resolveMenuActions` runs inside a `$derived` on every `bubble.current` write. The
ledger is a plain `Set`: a reactive one would make `bubbleButtons` self-invalidating.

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

**"Resolve an id, and warn once if it is unknown" is ONE function, `lookupOrWarn`**, so that the
ledger key and the miss value cannot drift. `lookupContextAction` stays exported for
`resolveMenuActions`' own loop, which has its own branch because it also reports a readonly-unsafe
action.

## The dispatch ladder

`actions.ts#runSettled(id, run, { signal, onSettled })` runs an action and is the ONE answer to "did
it work". The bubble, the table handles, the slash menu, the toolbar's panels and
`runContextAction` all go through it.

**`false` is a DECLINE, and a REJECTION is a fault.** The action ran and said no — an
unsafe Open, a declined copy — and nothing is said about it: a decline is an ordinary
answer, not an event. A rejection is a fault about the ACTION, so it is logged through
`contextActionFailedMessage` (the same string the synchronous throw uses) and folded to
`false`, so the callers cannot each invent their own answer to "what do I do now".

**It NEVER rejects and NEVER throws.** That is the property the callers depend on: they
float it from an `onclick` with no handler anywhere, and a host-registered action is
third-party code by definition.

A host thenable that never calls back leaves it pending; a timeout would report a slow action as a
fault.

**`onSettled` runs only when the action answered.** After a fault it does not: a rejection must not
close a panel or clear a form. A throw from it is reported like the action's own.

**Every report goes through `reportDegradation`** (`state/defer.ts`), which is DEV-only —
the reporting policy is in
[editor-shell-lifecycle.md](editor-shell-lifecycle.md#the-one-logging-policy).

`runContextAction` applies the ladder to the registry's answer: `false` for an unknown
id, a missing editor or an unsafe-URL reject; `true` for a void dispatch; the Promise for
an async copy action. The registry half is in
[editor-public-surface.md](editor-public-surface.md).

## The other host-supplied list

The slash palette's catalog is host-extensible too, and answers a repeated entry the same way:
the resolver drops it, not the template. It caches nothing. See
[editor-slash-commands.md](editor-slash-commands.md#the-filter).

## Adding a menu

1. Add the target type + `event` + action lists to `editorMenus`.
2. Add the built-in actions to `contextMenuRegistry` (a table action to `TABLE_BAND`), with their flags (`pressed`, `copies`,
   `needsSafeHref`, `showInReadonly`).
3. If a host should be able to add to the new menu, add its type to `ContextMenuAction.menu` and
   to the check in `hostActionsFor`.
4. Wire the detection: selection-driven targets go into `bubble.refresh`;
   pointer targets go into the hover handler / readonly `handleClick`.
5. The renderer needs no change unless a new `palette` kind is added.
