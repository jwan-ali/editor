# Editor performance: the per-keystroke and per-frame reads

`readToolbar` and `bubble.refresh` run on every keystroke, so a constant factor matters there.

## `readToolbar`

Two choices in `state/toolbar.svelte.ts` roughly halve its cost:

- **One `editor.can()`, not two.** `CommandManager.createCan()` rebuilds the entire
  chainable command table per call — a fresh transaction, a `createChainableState`,
  then `Object.entries(rawCommands).map(…)`, `Object.fromEntries(…)` and a spread over
  every registered command. Two calls per keystroke measured 53.5 µs against 20.7 µs
  for one reused instance, and the chain is stateless with respect to the undo/redo
  probes.
- **The align probe is one walk, not eight.** `isActive(state, { textAlign: a })` with
  a truthy-but-unknown name falls through to `isNodeActive(…) || isMarkActive(…)`, so
  each of the four candidate values cost two full `nodesBetween` walks over the
  selection. The mark half is provably dead: `type` is null there, so it keeps every
  mark range and then requires `objectIncludes(mark.attrs, { textAlign })`, and
  `TextAlign` is configured for `['heading', 'paragraph']` — two NODE types, so no mark
  in the schema declares the attribute. `activeAligns` reproduces the node half verbatim
  and `toolbar.align.dom.test.ts` pins that schema invariant AND pins behavioural
  equivalence against `editor.isActive` across a matrix of selection shapes.

The mark probes and the two `getAttributes` calls deliberately stay: they carry
tiptap's coverage semantics, and they cost ~0.6 µs and ~0.1 µs respectively on the
collapsed-caret case that every keystroke actually is.

## `bubble.refresh`

It skips a replacement only when `sameBubble` finds every rendered field equal, the selection range
included. **The sub-pixel epsilon of `bubble.reposition` must not be reused here**: on a keystroke
the content is what changed, and the row's `isActive` probes rerun only when the identity changes.
Staleness in a toggle is worse than a redundant render.

## The scroll frame

`bubble.reposition` runs on every capture-phase scroll and resize while a text bubble is open, and
`coordsAtPos` forces layout. The visibility test and the position share one
`readSelectionGeometry`, read only for a text target.

`mount-editor.ts` coalesces both `transaction`- and `selectionUpdate`-driven refreshes
into one shared rAF (`scheduleUiRefresh` calling the immediate
`bubble.refresh`/`refreshToolbar`): selection changes always ride a transaction in
tiptap, so an immediate read per event would probe every mark (and re-run `coordsAtPos`)
twice per keystroke.
