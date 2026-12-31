# Editor shell: the state graph and the panel slot

`state/shell.ts` (`createEditorShellState`) builds the whole state graph —
panel, toolbar, find, bubble, caret tick, tooltip and table grid — plus their cross-wiring via
panel hooks, the palette config map, and the shared `actions` dispatch surface.
`Editor.svelte` keeps only the DOM bindings, the mount lifecycle and the template; every
consumer below it reaches the graph through a prop. The copy confirmation
(`state/copy-flash.svelte.ts`) is mounted by the selection bubble, its only
surface.

Logging, teardown, listeners, forms and `$state` rules are in
[editor-shell-lifecycle.md](editor-shell-lifecycle.md).

## The panel slot and its hooks

All floating panels — toolbar dropdowns, palettes, link form, find bar, table grid,
the selection bubble's palettes — share **one slot**: `panel.openMenu`, a `MenuId`.
Opening one closes any other; the slot is the single source of truth for open-ness.

Choreography on open/close (seed inputs, focus, clear searches, notify the host)
lives in **domain states**, registered onto the panel via
`panel.setPanelHooks({ onOpen, onClose })`:

- **find** (`state/find.svelte.ts`) — seeds the input from the selection, runs the
  search, focuses the input (generation-guarded against close→reopen races);
  clears the extension's search on every close and refocuses the document on
  explicit close only, because displacement to another panel leaves focus for the new
  panel. The refocus is deferred one microtask (`deferDocumentRefocus` in
  `panel-focus.ts`, shared with the toolbar link form's close): an outside press that
  closed the bar lets the browser focus the click target first, so the editor never
  yanks focus off a host control. `Editor.svelte` mirrors the transitions to the
  yanks focus off a host control. `Editor.svelte` mirrors the transitions to the host's
  `onfindopenchange` (opens in readonly only, a close in any mode). The shell latches the last
  mirrored value, since `openMenuForced` re-runs `onOpen` for an open slot and the host must not see
  two `true`s for one open.
- **bubble** (`state/bubble.svelte.ts`, `bubble.link.panelHooks`) — seeds and
  focuses the toolbar-opened link form on open; always clears the active context-form
  state on close (a displaced `link` panel must not gate `bubble.refresh`
  forever) but refocuses the document on explicit close only.
- **table grid** — resets its hover state on open.

The reactions no state module owns (the `onfindopenchange` mirror, the grid's hover reset and the
ctx-palette guard) are one inline registration in `shell.ts`.

New open/close behaviour joins this pattern — add a hook, not an `$effect` watching
`panel.openMenu` in `Editor.svelte`.

Registrations **accumulate**; dispatch iterates over a snapshot in registration
order, each hook guarded so one throw cannot starve the rest. `onClose` fires with
the closed menu's id on every close path — Escape, outside press, and _displacement_
by another panel — so subordinate state never outlives its panel. `openMenuForced`
(Ctrl+F) re-fires `onOpen` for a re-open of the same panel; `toggleMenu` does not
(its second click closes).

`closeIfMenu(id)` closes only when `id` owns the slot, and every close originating
from a panel's own keydown goes through it (capturing the owner first): Svelte
unmounts a displaced panel asynchronously, so a keydown can land in the frame after
the slot changed hands, and an unscoped `closeMenu()` would shut whatever panel now
owns it. The same rule covers a panel's own **dispatch**: `MenuPanel` takes its
`menuId` from the `PanelSwitch` entry and closes with `closeIfMenu(menuId)` after its
`await`, because the result settles a turn later than the press. Every panel that
closes from a continuation must name itself this way.

**Announcing from a continuation needs its own ticket.** `panel.openEpoch` increments on every
OPEN (never on a close), so a dispatch that settles after another surface opened stays silent. The
palette picks in `state/shell.ts` use it, and the bubble's `stillOnTarget` is the same gate on its
own identity.

`setPanelHooks` returns an unsubscribe and the panel owns its own disposers, so the
shell keeps none: `panel.destroy()` drains both registries itself. `shell.destroy()`
fans teardown out over every child it created, so Editor teardown is one call.

The order in which a find term is searched, and what refuses it, is in
[editor-find-replace.md](editor-find-replace.md#the-stores-shape).

## Subordination invariants (context menu)

Every write to `bubble.current` goes through the `setCurrent` funnel:

1. **Closing, or replacing the target with another, resets both forms.** A stale flag would gate
   `refresh` and silence the selection menu for good. It is keyed on the **target changing**, never
   on the new bubble's type: `reposition` runs on every capture-phase window scroll and rewrites the
   same `(type, el)`, so a reset keyed on the type would close a form while it is being typed in. A
   bubble that opens with none before it, while a form is open in the toolbar's panel, is the one
   case a target change does not cover, and is stated separately (`takesOverForm`).

   **Order matters:** what the funnel needs to know about the bubble before the write is read before
   the write. After it, "there was no bubble" is false for every bubble.

2. **Closing fires the `closeOrphanPalettes` callback.** The bubble's palettes are subordinate and
   die with it, wherever it dies (selection change, outside press, blur, Escape, scroll-away).

**There is ONE shared `LinkForm` and TWO render gates for it**, the panel slot in `Editor.svelte`
and the bubble's `link.open`. Only one may be true, or two dialogs edit one draft and their inputs
are bound twice. This is reachable with no document `pointerdown` (Ctrl/Cmd+K over a selection, a
link tap while the toolbar panel is open), so:

- `panelHooks.onOpen` closes the bubble FIRST, since `close()` is what clears `link.open`.
- `setCurrent` resets the forms whenever one is LIVE (`link.open || imageAlt.open`), whatever the
  new target's type.

The tests assert the invariant: exactly one gate is true.

**`LinkForm`'s `href` is a REQUIRED prop**, so each caller names its own reactive source. A prop
default would be read once at init.

Escape in the mount wiring's keydown and the editor-blur handler both call
`bubble.close()` (not a raw null assignment) for the same reason. The shared link
form has one entry point, `bubble.link.openForm(seedHref, mode)` — `replace` (the
ADD-LINK path, `bubbleLink`: nothing to accumulate, the selection is not a link yet) vs
`accumulate` (the EDIT path — `editLink`, the preview card's Edit — and the toolbar form
keep a typed draft only for the same anchor/selection of the same document: `setValue` forgets
it) — covering `bubbleLink`, `editLink`,
the toolbar trigger and the preview card's Edit. Opens are generation-guarded
(`openEpoch`, the same pattern as find's `openEpoch`), so a rapid A → B re-open
never lets A's tick focus or reseed B.

**The shared link form takes the link form's store, not one binding per field.**
`components/LinkForm.svelte` reads and writes the drafts, the two inputs and
`link.hasLink` on the `link` store it is given (`bubble.link`), so its two callers (`PanelSwitch` and
`ContextBubble`) pass only what differs: `href`'s expression, `variant` and `onclose`. A new
field is added in the store and the form, and neither caller can leave it unbound.

## Write protection

The slot is **write-protected**: `openMenu`, `openTriggerEl` and `openPanelEl` are
read-only; every write goes through `toggleMenu` / `openMenuForced` / `closeMenu` /
`closeIfMenu` (or `panelAttachment` for `openPanelEl`), so the hooks and slot invariants
cannot be bypassed. The same discipline applies to `bubble.current` —
read-only outside the module, every write through the `setCurrent` funnel.

The two forms are their own stores, `bubble.link` and `bubble.imageAlt`. Two-way bindable flags
keep their setters because Svelte `bind:` needs them:
`link.url`, `link.input`, `link.text`, `link.textInput`,
`find.input`, `tableGrid.hover`, `tableGrid.gridEl`.

`find.replaceOpen` is get-only, with a latch-guarded `toggleReplaceRow()`: the flag lives in the
store because `PanelSwitch` remounts the panel on every open.

`replaceRun` (the last replace-all's count and document) is cleared by every path that makes its
sentence false: both replace verbs, `commit`'s success tail, `find.toggleOption` and close or
teardown. `find.step` does not clear it, since stepping changes neither document nor results.
`find.dom.test.ts` pins both halves.

`tableGrid.hover` is reset on the panel's `onOpen` hook, because it survives a close by Escape.

`link.open` and `imageAlt.open` are settable from outside, and they are the flags the
subordination rule is about: a stale one gates `bubble.refresh` and arms the hover tracker's
`isFormOpen`. `link.hasLink` and `link.href` are written through `closeToCard`, so their resolution
stays in one place.

**The funnel clears both mirror fields**: `setCurrent` routes through `link.close`, and also clears
`link.href` for any target that is not a link, or its URL could reach another bubble's Open/Copy
gate. No opener clears it. `link.href` is `$state` rather than `$derived` because it is re-seeded
per open, last writer wins.

## The palette vocabulary

`PALETTE_IDS` lives in `constants.ts`; `panel.svelte.ts` re-exports it, because
`menu-actions.ts` types and validates a `ContextMenuAction.palette` against the same
four names and importing a `.svelte.ts` from there would have put runes into a module
that has none. `PaletteId` and `MenuId` are both derived from it, so
`isPaletteMenu` cannot silently return `false` for a new palette, and
`Record<MenuId, …>` / `Record<PaletteId, …>` all fail to compile until the new id is
handled. An `Extract<MenuId, …>` plus a hand-written predicate body cannot do it:
`Extract` excludes a new id without erroring and the body still type-checks, so a
fifth palette compiles and then never renders, with no test failure.
`isCtxPaletteMenu` is the other half of the idea, and it reads `CTX_PALETTE_IDS` — a
literal tuple in `constants.ts`, `satisfies readonly PaletteId[]`. It is deliberately NOT
a `startsWith('ctx')` filter over `PALETTE_IDS`: a spelling is not a declaration that an
id belongs to the bubble, and the filter made any future `ctx*` id bubble-owned by
accident (an action registered against it, with no `PaletteConfig` behind the id).

**A context action's `palette` takes all FOUR ids.** A bubble must not displace the toolbar form in
the panel slot, so an action shown in a bubble names a `ctx*` panel, and which one is the host's
decision. The bubble's mapping is a `Partial<Record<PaletteId, …>>`, so an id without an entry
falls through to a plain button.

## Panel dispatch and shared chrome

`components/PanelSwitch.svelte` is the single-slot panel dispatcher: one snippet per panel, in an
object that is `satisfies`-checked against `MenuId`, so a missing entry is a COMPILE error rather
than a panel that never opens. Ids that share a component (block type and align, the four palettes)
share a snippet, so the panel stays mounted when the slot moves between them.

`components/BubbleShell.svelte` is the floating-bubble element shared by `ContextBubble` and
`TableBubble`: the `ed-bubble` class and `is-below` flip, role, label, orientation, the
`handleBubbleKeys` bridge, the focus-latch pair and the pointer policy. Position and body stay with
the caller. `pointer: 'stop'` stops less than it seems: Svelte 5 delegates `pointerdown`, so it
cannot retract native propagation that reached the root, which is enough for the module's
window-level gates.

`components/PanelTrigger.svelte` implements the FOUR-part trigger contract once:
`panel.triggerAttachment` + `aria-expanded` + `panel.toggleMenu` + the `aria-haspopup`
PROMISE. `class` is a parameter, because `roving.ts`'s `BUBBLE_ROVE_SELECTOR` keys
arrow navigation on `.ed-cmb` / `.ed-linkcard-act` / `.ed-tbc` — a trigger that steals
one of those classes is styled as an action button as a side effect of being
keyboard-reachable.

`components/PanelShell.svelte` owns focus-on-open behind `focusSelector` and `focusKey`. `focusKey`
exists because `ctxColor` ↔ `ctxHighlight` swap in place, and is `panel.openMenu` joined with the
label. Omitting `focusSelector` declares a panel not keyboard-reachable.

`components/LiveRegion.svelte` is the always-mounted polite region
([editor-announcements.md](editor-announcements.md)).

`components/IconToggle.svelte` is a `TipWrap`-wrapped button with the `is-on` ↔ `aria-pressed`
mirror. **`busy` defaults to `undefined`, not `false`**, since `TipWrap` renders `aria-busy`
verbatim.

`components/TextField.svelte` is one labelled field: the sr-only label and the
`PLAIN_TEXT_INPUT_ATTRS` / `PROSE_INPUT_ATTRS` spread beside `class="ed-in"`. The label texts belong
to the form. Its `value` is ONE-WAY, with `oninput` the only report of an edit, so that a write
cannot bypass the store's setter (such as `setReplaceTerm`).

`components/ImageStatusRow.svelte` is the upload status row. Its callbacks stay with the shell
because each ends in a focus reclaim. The `{#key}` on the success flag is load-bearing: changing a
live region's `role` in place would re-attach it mid-announcement.

`components/LinkPreviewCard.svelte` is the link card: the URL first, then the labeled
actions. It carries two policies that must not be re-derived — the WCAG 2.5.3 split
and the stable name across the copy flash — and renders the action row's own `BubbleRow`s. See
[editor-names-and-tips.md](editor-names-and-tips.md).

`components/BubbleButton.svelte` is the `.ed-cmb` button CHROME; the `TipWrap`
wrapper around it is NOT shared. `ContextBubble` needs the wrapper (it can disable) and
`TableBubble` deliberately does not (it never disables, and `.ed-tbc` is an
`inline-flex` box that would sit between the bubble's flex row and the button) — a
decision `editor-chrome.css` states at the `.ed-tbc` rule. `data-tip` is therefore a
`BubbleButton` prop that only `TableBubble` passes.

`components/Swatches.svelte` deliberately registers **no** keydown handler of its own
— `PanelShell`'s `panelKeys` owns arrows/Home/End for the whole panel via
`PANEL_ROVE_SELECTOR` (which includes `.ed-sw` / `.ed-clear`), and a nested handler
would double-step because the event still bubbles. Keep it that way.

## Mount-only props

`initialValue` is read once at mount, so a post-mount change is a silent no-op.
`state/mount-props.ts` reports it, once, on the DEV console and through `reportDegradation` — a
production host has no console channel, so `onEditorError` is the only place the mistake can be seen.
The caller's `$effect` passes the prop itself, so the read is UNCONDITIONAL: inside a `DEV` (from
`esm-env`) guard it would fold away in production and leave the effect with no sources — it would
run once and never again.
