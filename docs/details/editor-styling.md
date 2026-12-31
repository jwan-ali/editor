# Editor styling: the cascade, scoping, box sizing and tokens

Index: [../editor.md](../editor.md). Fences named here are described in
[editor-fences.md](editor-fences.md).

- [editor-styling-values.md](editor-styling-values.md): the viewport clamps, authored colour, the
  code palette and `var()` fallbacks.
- [editor-styling-chrome.md](editor-styling-chrome.md): per-stylesheet scope contracts, the sticky
  row, utilities, popover names, print, the state-class spelling, the focus ring.
- [editor-styling-motion.md](editor-styling-motion.md): the `forced-colors` and
  `prefers-reduced-motion` blocks, the loading skeleton, contrast.
- [editor-placement.md](editor-placement.md): the placement maths.

## The floating module is ONE CASCADE in five files

`editor-floating.css` is a barrel that imports, in order:

- `editor-floating-panels.css`: panels, command list, find bar, palette, table size picker, form
  chrome, utility classes.
- `editor-floating-bubble.css`: the selection, link and image bubble and the link card.
- `editor-floating-tables.css`: table handles, band preview and table bubble.
- `editor-floating-chrome.css`: loading skeleton, load-failure row, tooltip.
- `editor-floating-overrides.css`: coarse-pointer, narrow-viewport, forced-colors and print blocks.

**The ORDER is the contract.** A CSS `@import` is inlined in the order written, and the
bare-class-wins-by-order rules assume it. **The overrides file is LAST**: a media query adds no
specificity, so an override above the rule it amends is inert.

**A scoped sheet carries its own media arm.** Svelte scoping adds a class to every rule, so the
global forced-colors and coarse-pointer blocks cannot outrank the slash popup's rules; its arms live
in `SlashCommandList.svelte`, after the base rules.

**The fences read the CASCADE, not one file.** `media-queries.test.ts` derives the stylesheet set
from the directory and expands the barrel. Class names are checked both ways:
`a11y.dom.test.ts` that a class the components name is defined, and `media-queries.test.ts` that a
module-prefixed class (`ed-`, `tbl-`, `sc-`, `code-`) a sheet defines is still named in the source.

## What the cascade costs

- The overrides file is a patch layer: a base rule that a coarse-pointer or print arm amends has to
  be remembered there.
- The `.tiptap-wrap` prefix is a specificity cost for hosts: a re-skin needs `(0,2,0)`.
- A `var(--ed-*)` without a fallback is not marked as deliberate or not; `placement.dom.test.ts` is
  where the required fallbacks are checked.

## The host reset and the box-sizing contract

**The module does not inherit a host reset.** `editor-chrome.css` resets `font`, `color`,
`background`, `border` and `padding` on its buttons, so a host without Tailwind still gets them, and
`tokens.css` sets `box-sizing: border-box`, because **every dimension in this module is authored as
a border box**. Without it `.ed-panel`'s viewport clamp would overflow by its padding and border,
and table cells would desynchronise from the rect maths.

The border-box rule covers the four token roots and, through `:where()`, their descendants, so its
specificity stays `(0,1,0)`. `.ed-panel`, `.ed-bubble` and the `.tbl-*` handles are descendants of
`.tiptap-wrap` that only paint outside it; `.sc-portal`/`.sc-pop` and `.code-lang-menu` mount on
`document.body` and need their own root. **A new portalled surface goes in the root list**, and
carries `font: inherit` itself (the button reset is scoped to the wrap). The font size stays in a
later sheet, because the `font` shorthand resets it. `SlashCommandList.dom.test.ts` checks the order.

`placement.dom.test.ts` fences that each root family has a root rule AND a `:where(*)` descendant
arm (`.sc-pop` is covered by `.sc-portal`'s), and that no sheet says `content-box`. A rule-by-rule
check is not possible: the sheets are unscoped, so a selector does not say whether its element is
inside the wrap.

## Size tokens

- Control pitch: `--ed-ctl-panel` (2rem controls), `--ed-target` / `--ed-target-touch`,
  `--ed-ctl-text-min-w` (Replace, Replace all, Apply, Cancel).
- Small type: `--ed-fs-xxs`, `--ed-fs-xxxs`, below `--ed-fs-xs`.
- Radius: `--ed-radius-pill`, beside the other radii. The swatch overlap is tuned to a circle.
- Padding and margin step off `--ed-pad-{3xs,2xs,xs,sm,md,hair}`, not `--ed-gap-*`. `hair` is a 2px
  inset. A `gap` below `--ed-gap` uses a `pad` step, since the gap scale has none.
- Document rhythm: `--ed-doc-gap-{xs,sm,md,lg,xl,2xl}`, a separate axis from control spacing.

The coarse-pointer blocks list their controls by hand, so a new control needs the class they name
(`.ed-btn--icon`, `.ed-btn--find` in the find bar) or an entry there.

## The shared token home

**`tokens.css` is the only home for a colour or a dimension that more than one module reads**, and
the only file that declares `--ed-*`; the other sheets read them. Every token carries the `--ed-`
prefix, which is the host's re-skin surface. Some constants are deliberately theme-independent:
`--ed-on-tint` (ink over a pastel highlight) and `--ed-print-surface` / `--ed-print-ink` (paper is
light). `--ed-find-match` / `--ed-find-current` are their own highlight tints, not `--ed-amber`.
`--ed-sw-hairline` rings the swatches, and `--ed-sw-hairline-hcm` is its forced-colors value, which
must stay visible on a forced Canvas.

**A token is a name for a DECISION, not a value.** `.tbl-preview` draws its own 1px outline rather
than the 2px `--ed-ring-outline`, which would read as focus.

**A field in a panel or bubble takes the raised field colour**: `PanelShell` and `BubbleShell` carry
the kit's `ui-raised-fields` class. A new surface that holds a field needs it too.

## A custom property resolves where it is declared

A `var()` on an element outside a token's scope falls back. So the tokens are declared on
`.tiptap-wrap, .sc-portal, .sc-pop, .code-lang-menu`, and `slash-command.svelte.ts` classes the
wrapper it sets `z-index: var(--ed-z-slash)` on. `TABLE_GRID_SIZE` is the TS source of truth and
`--ed-tgrid-size` its CSS twin (`table-grid.dom.test.ts`); `--ed-viewport-margin` is pinned the same
way (`placement.dom.test.ts`).
