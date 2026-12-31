# Editor accessibility: roles, focus stops and ARIA wiring

`components/a11y.dom.test.ts` is the mechanical half of this file. Read it before adding an
ARIA attribute: it tells you which rule your change is about to break.

What is announced is in [editor-announcements.md](editor-announcements.md); names, tooltips and
pressed state are in [editor-names-and-tips.md](editor-names-and-tips.md).

## Popup roles are not uniform, on purpose

The container is `role="dialog"` when it holds form fields or freeform content (find bar,
palettes, table grid, the link form) and `role="menu"` + `menuitemradio`/`aria-checked` when
it is a pure single-select command list (dropdowns; focus is always visible via
`:focus-visible` + `.is-on`).

The find bar focuses its input on every open via `find.afterOpened`, unlike other panels
which focus only on keyboard open — a find bar without focus is useless.

`menuPanelRole(itemCount)` in `panel.svelte.ts` owns the question (a `.ts` module, because a
runtime import of a `.svelte` file's exports is not a supported Svelte 5 shape). When adding
a popup, pick by content, not by consistency.

## `role="menu"` containers hold exactly ONE tab stop

`MenuPanel` roves (`-1` on every row, `0` on the active one). It has to: the panel's keydown
dismisses on Tab WITHOUT `preventDefault`, so a container full of tab stops is one the browser
is computing a Tab-out of while Svelte tears it down in the same keydown. The code-language
menu and the slash palette keep EVERY row at `-1` for the same reason: their selection is
tracked with `.is-on` plus the live region, and Tab never lands inside the popup.

**A panel whose `activeKey` is not in the list focuses its FIRST row, not nothing.** The
focus selector (`PanelShell`'s `focusSelector`) names the row to focus on a keyboard open,
and without one focus stays on the trigger, OUTSIDE the element that handles the panel's keys, where
neither Escape, the arrows nor Home/End reach it. A first row is not a
claim about which row is current: no row is `aria-checked` and none is a tab stop, so the
roving tabindex still says nothing is selected; the row is only where focus starts.
`MenuPanel.svelte.dom.test.ts` covers it.

## The trigger's `aria-haspopup` and the panel's `role` are ONE fact

`MenuPanel` decides its role from its items (`menuPanelRole`): an empty command list is a
`dialog`, not a `menu`. A trigger must therefore not decide `aria-haspopup` from the menu's name.
The toolbar's `toolDropdown` snippet takes `haspopup` from each caller.

`a11y.dom.test.ts` fences it. A LITERAL `aria-haspopup` is fine, because only a value computed in
the markup can be a second source of truth. The literals are listed with a length assertion, and
the code-language trigger's `listbox` is checked against the role its list renders.

`components/PanelTrigger.svelte` implements the four-part contract once:
`panel.triggerAttachment` + `aria-expanded` + `panel.toggleMenu` + `aria-haspopup`. Its
`class` is a parameter, because a trigger that steals `.ed-cmb` / `.ed-linkcard-act` / `.ed-tbc`
is styled as an action button as a side effect of being keyboard-reachable.

## `aria-controls` is wired through one pair

Every `PanelShell` trigger gets `aria-controls` + `aria-expanded`, wired centrally in the shell
rather than per trigger family: `PanelShell` allocates the panel's instance-scoped id and an
effect points the opening trigger's `aria-controls` at it (an effect, not a read at mount,
because the id is allocated in `onMount` and does not exist on the first render). The code-
language menu sets and removes the pair itself, and the table handles wire the same pair onto
the bubble they open.

**`aria-haspopup` is deliberately absent on a `toolbar` popup.** The table handle advertises its
bubble with `aria-expanded` + `aria-controls` only, because the bubble is a `role="toolbar"` and
`aria-haspopup` has no `toolbar` value — `dialog` (the value the panels use) would promise a role
the surface does not render, which is the rule `PanelTrigger`'s `haspopup` parameter exists to keep.
A toolbar popup is the one case where the pair without `haspopup` is the honest announcement, and
`TableHandles.dom.test.ts` pins the absence so it is not "fixed" back.

**The pair is `setAriaControls(trigger, id)` (`dom.ts`), which returns the release** — one
implementation for all four wiring sites, because the RELEASE half is where the rule lives and
four hand-written copies of it is four chances to get the ownership check subtly wrong. A displaced panel tearing down late must not strip the value its replacement wrote, and pressing
the row handle and then the column handle never closes the bubble in between. `setAriaControls`
removes the token only when the id still matches.

## A palette with no checked row says "not selected" about a selection that exists

The swatches are `role="menuitemradio"` in a `role="menu"`, and the current colour is the checked
one. A colour the palette does not carry (brought in by a document) is rendered as a swatch of its
own, so it is the checked row, the tab stop and what the menu announces. Its name falls back to
the hex.

## A swatch pick DISMISSES the surface, so the rows are `menuitemradio`s, not radios

A `radiogroup` promises a group that STAYS; picking a swatch applies a colour and CLOSES the panel
(`makePalette`'s `pick`), which is the `menu` model `MenuPanel` implements. The keyboard contract
is in [editor-keyboard.md](editor-keyboard.md).

## `role="none"` exists for the wrapper between a group and its members

A composite (`menu`, `toolbar`) owns its widgets or groups of them. A generic element between
them is what `role="none"` is for. Correct roles on each element do not show that they are
correctly NESTED.

| Site                            | Wrapper                    | Role                           |
| ------------------------------- | -------------------------- | ------------------------------ |
| `Swatches.svelte`               | `.ed-pal-grid`             | `role="none"`                  |
| `ContextBubble.svelte`'s row    | `.ed-row`                  | `role="none"`                  |
| `TipWrap.svelte`'s two wrappers | `.ed-tbc`, `.ed-tbc-inner` | `role="none"` **when enabled** |

In its disabled state `TipWrap`'s outer span IS the control and takes `role="button"`, and the
inner wrapper is `aria-hidden`, which `role="none"` does not support, so its role is `undefined`.

**The fence is `testing/a11y-nesting.ts`, and it reads the RENDERED tree**, since a role can
arrive from a prop or a `setAttribute`. Tests that mount the surfaces share it.

- **Only a box without a role is reported.** A `role="group"` between a toolbar and its buttons is
  what a group is for.
- **`[]` is also the answer for a tree with no composite**, so every caller pairs it with a
  non-vacuity probe.

## A control band needs a name, not just names on its controls

`TableHandles` wraps its row and column handles in `role="group"` with the name "Table controls",
so that "Row 2 actions" says what it belongs to. The bubble stays outside the group. The overlay
comes AFTER the document host, which keeps the handles last in tab and reading order; they are
`position: fixed`, so this costs no layout.

Each handle takes `Alt+Arrow` along its own axis (`aria-keyshortcuts`), so reordering is not
pointer-only. See [editor-tables-moving.md](editor-tables-moving.md#moving-a-band).

### The band's instruction is a DESCRIPTION, not a name

Alt+Arrow reorder is the only pointer-free way to move a row or column, and a
handle's name (`Row 2 actions`) says nothing about it. A name is an identity, not
an instruction: appending "Alt+Arrow to move" to it would break the
Label-in-Name match voice control relies on, and it would make the name change
with the gesture set. The band's `role="group"` therefore carries an
`aria-describedby` pointing at one `.ed-sr-only` sentence
(`messages.tableBandInstruction`), so the gesture is announced once on entering the band
while the names stay stable.

## The loading toolbar

The bar renders before the tiptap chunk resolves, so two gates keep a press from reaching
`withEditor`'s silent no-op. `inert` is the primary one: it removes the whole bar from the tab
order and from the accessibility tree while `ready` is false. `aria-disabled="true"` plus the
stylesheet's `.ed-tb[aria-disabled='true'] > *` rule is the fallback for engines that ignore
`inert`, and **the two cover different input devices** — `pointer-events: none` stops a mouse,
while `toolbarKeys` swallows Enter/Space itself so a focused child cannot activate, because
`aria-disabled` is a state and does not remove a control from the tab order. The failure the pair
prevents is not cosmetic: `withEditor` is a no-op without an instance, so an ungated press looks
exactly like a press that worked.

## Menu shortcut hints

Menu shortcut hints render as `aria-hidden` `<kbd>` (they would otherwise pollute the accessible
name) with the binding exposed via `aria-keyshortcuts`; find's steppers split label and key the
same way (`data-tip` + `data-kbd`, not baked parens). Palettes expose
`menu`/`menuitemradio` + `aria-checked`.

The code-language menu keeps the `listbox` role on the scroll list itself (the outer panel stays
a plain container). Its trigger is opacity-hidden but remains in the keyboard flow;
`:focus-visible` reveals it, and touch keeps it always visible.

## The class-existence fence

`components/a11y.dom.test.ts` walks every class the module emits and asserts a stylesheet defines
it. Its reader is a scanner, not a regex, and it reads all three mechanisms the module puts a
class on a DOM node: `class="…"` in markup, `class={…}` expressions, and `className` /
`classList` / `setAttribute('class', …)` in `.ts` — the last resolving an identifier-valued
`setAttribute` through the file's module-level `const`s. Its scoped-style exemption reads the
component's own `<style>` block rather than keying on a filename, so "styled by its own
component" is the rule and a new unstyled class in a styled component is still an offender.

The CSS check strips comments first, because the rules' comments name the attributes.

## The table-size grid: coordinates, without grid semantics

The 100 cells are `<button>`s with coordinate names inside a `role="group"`, deliberately not
`role="grid"`: the cells are buttons that insert a size, not editable cells. The limitation is
that assistive tech announces no row position or count, so every name carries both numbers.

## The status row's Dismiss is DESCRIBED, not just tipped

`ImageStatusRow`'s Dismiss button carries its tip and an `aria-describedby` to a visually hidden
node with the same string. The tip is the only place that says why the row can disappear on its
own, so it cannot be a CSS-only affordance. Cancel and Retry are described by the message.

## Per-instance ids

Every component takes its `id`/`aria-describedby` targets from `$props.id()` plus a surface
prefix (`ed-link-${uid}-url`), so the server HTML and hydration agree and co-mounted editors
cannot share an id.
