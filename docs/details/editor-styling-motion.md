# Editor styling: the forced-colors and reduced-motion blocks

This file holds the half of the styling contract that adapts the module to the
user's ENVIRONMENT rather than to the host's cascade: the `forced-colors` block
in `editor-floating.css` — the two portalled families it has to cover, the
`is-on` counterpart each toggle needs, the dark counterpart's specificity and the
two gaps it leaves — the `prefers-reduced-motion` block in `tokens.css`, the
loading skeleton's own forced colours, and the contrast gap.

The token contract and the two `var()`-fallback fences are in
[editor-styling.md](editor-styling.md). The per-stylesheet scope contracts and the
two selector policies are in
[editor-styling-chrome.md](editor-styling-chrome.md).

## Deep dives

- [editor-styling.md](editor-styling.md) — the token contract, the `box-sizing`
  root/descendant-arm rule and its fence, the size tokenization, the viewport
  clamp and the two `@supports` gates, and the two `var()`-fallback fences.
- [editor-styling-chrome.md](editor-styling-chrome.md) — the four per-stylesheet
  scope contracts, the bare-class-wins-by-order rule, the sticky row, the two
  unscoped utility classes, the popover surface's three names, the print block,
  the monospace stack, the state-class spelling, the dark trigger list and the
  focus ring.

## Forced colors has to cover both portalled families

**Forced colors has to cover BOTH portalled families, and a SCOPED family carries its own
arm.** The two surfaces outside `.tiptap-wrap` are `.code-lang-opt` and `.sc-*`, and they
are NOT the same case: the code-language menu is written in the module's own unscoped
sheets, so the HCM block in `editor-floating-overrides.css` can carry its rules. The slash
popup is written in a Svelte-scoped sheet inside `SlashCommandList.svelte`, and **an
unscoped sheet cannot outrank a scoped one — the difference is exactly one class.**
Svelte compiles `.sc-item:focus-visible` to `.sc-item.svelte-<hash>:focus-visible`, which
is (0,3,0) against the module block's (0,2,0), so the module's `outline: 2px solid
Highlight` was outranked by the popup's own `--ed-ring-outline` rule and never applied: the
slash rows kept a `CanvasText` inset ring under Windows HCM, on the one subject the block
itself calls "the one whose fallback path is least predictable".

So the popup's forced-colors arm lives BESIDE the rules it amends, in the same scoped
sheet, and AFTER them — a media query adds no specificity, so a block placed above the base
rule it overrides is INERT. That is the same reason its `(pointer: coarse)` arm sits where
it does, and the same shape the module's other scoped family already had.

Four rules hold it together, and the fourth is the one that generalises:

1. Both portalled families appear in the block, and `media-queries.test.ts`
   names each selector explicitly rather than matching "some rule".
2. The block carries a `:focus-visible` group, so the claim is true.
3. **A base `.is-on` rule and a forced-colors `.is-on` rule are different
   things, and a fence that reads the base rules cannot tell them apart.**
   `a11y.dom.test.ts` asserts that
   every toggle class has a base `.is-on` rule — and the forced-colors block
   carries one for every one of the eight derived toggle classes, so a deleted
   base rule leaves the fallback to satisfy the
   check. Emptying `button.ed-ftgl.is-on` to `{
     }`, which the "at least one
   declaration" clause exists to catch, keeps the suite green. The search runs
   on a stylesheet with its `@media` blocks stripped, which is the same blindness
   the block's comment documents pointing the other way ("it checks that a base
   rule exists, not that a forced-colors fallback does"). Both directions are one
   missing distinction.
4. **Every `:focus-visible` rule in a SCOPED sheet needs a forced-colors arm in
   that same sheet**, and the fence derives the set from the sheets rather than
   from a list of known rules. The module's block cannot stand in for it — it
   cannot outrank the scoped rule — so a scoped sheet's focus ring is the
   scoped sheet's own business. `media-queries.test.ts` reads the component
   sheets for this, which is also what lets it fence the slash popup's arm
   where it now lives.

**One subject, two stylesheets, and no fence between them.** The generated classes the editor
cannot rename — tiptap's `.selectedCell` and the find extension's `.find-and-replace-result*` —
are styled by a base rule in `editor-prose.css` and by a print arm AND a forced-colors arm in
`editor-floating-overrides.css`. That split is deliberate (the overrides file is where the
reduced-capability arms live), and it is the one place the "bare class, adjacent" reading fails:
neither arm names the other, so retuning a find-decoration colour is a two-file edit and
`media-queries.test.ts` checks each arm's SHAPE, not that the pair agree. Retune both, or move
the base rule beside its arms.

**An ON state is never an outline.** `Highlight` outlines are the focus ring, so the `is-on`
group fills (`forced-color-adjust: none`, `Highlight` behind `HighlightText`) and the selected
swatch takes a 3px border. `media-queries.test.ts` fences both.

## The fallback question needs a fence in either direction

**And the fallback question needs a fence in either direction.** The block's `is-on`
group names five of the module's ON-state toggles and the sixth is
`button.ed-btn--ghost`, whose ON state is `background` + `color`, both FORCED — so without a
counterpart rule it collapses into the OFF state while `aria-expanded` still says the control
is open.

The fence that covers it is derived from the STYLESHEETS, not the markup, and the reason
is a reach problem rather than a style choice: the ghost variant's class reaches its button
through a local `const GHOST_BTN = 'ed-btn ed-btn--icon ed-btn--ghost'` in
`FindPanel.svelte`, and `a11y.dom.test.ts`'s own toggle-class derivation reads a button's STATIC
`class` plus the classes a shared component's `class` PROP carries — so a local constant falls
out of both. A derivation that cannot see the thing is not a derivation of "the classes that need
covering". The CSS route sees it directly, and its criterion is the rule's own: **a rule that paints a
FORCED property (`background` / `color`) on an `.is-on` state is a state HCM erases, so it
needs a forced-colors counterpart.** The match is boundary-aware — a substring test answers
yes for `.ed-btn--ghost.is-on-removed` as readily as for `.ed-btn--ghost.is-on`, so renaming
the rule to something else satisfies the check while removing the coverage.

## Three more subjects the block carries

The block covers three more subjects, and they are recorded here because the block's own
comments are what a reader trusts:

- **The ANCHOR focus ring.** The light-mode ring covers `:where(button, input, a)`, so
  an anchor DOES get a ring — but `--ed-ring-outline` resolves to `CanvasText` under HCM, and
  this block exists to move focus indication onto `Highlight`, the system colour HCM designs
  it around. The anchor is the subject the block has to carry, while its own HOVER group
  already carries one (`.ed-form-open:hover`).
- **The destructive actions.** `button.ed-danger` paints `color: var(--ed-destructive)` and
  nothing else, and `color` is forced — so without a counterpart rule every destructive control
  renders in `CanvasText`, indistinguishable from every other button. The block covers purely
  STATEFUL differences and even purely decorative ones, so
  the one SEMANTIC difference is the one it has to carry. It uses `Mark` (the system colour HCM
  reserves for a region of text the user needs to pick out) rather than `Highlight`, which means
  "selected". `Mark` is a BACKGROUND colour, so it goes behind with `MarkText` on it; as a text
  colour it is yellow on white in a light high-contrast theme.
- **The text-level error states.** `.ed-form-err`, `.ed-miss` and a failed `.ed-imgstatus` each
  differ from the ordinary text BESIDE them only by `color` — a rejected link protocol versus a
  standing hint, "no results" versus an ordinary count, an upload failure versus the success
  confirmation — and `color` is forced, so each pair collapsed. The block marks only the
  failure/attention half; marking both halves would collapse the pair again. In the status row
  it marks the message span alone, so `forced-color-adjust: none` does not reach the row's
  buttons and progress bar. The
  success row also keeps its check glyph and its `status` role, so the distinction survives even
  where `Mark` is ignored.

## The block has to tie its dark counterpart's specificity

**The HCM block has to TIE its dark counterpart's specificity, because a host sets `data-theme="dark"`
on `<html>` independently of the OS setting.** That independence is the whole hazard: a user can be in
forced colors AND a dark theme, and then the dark rules are live alongside the HCM block. Most pairs
in the block are safe either way — the dark rule beats the base on specificity, or it touches a
property the HCM block does not (`.ed-tip`, `.ed-panel`/`.ed-bubble`,
`find-and-replace-result*`). `.tbl-preview` is the one place both blocks write the SAME
property: dark at (0,3,0) against HCM at (0,2,0), so under both the dark rule wins outright and
the band preview's outline becomes a 1px `color-mix()` that forced-colors rewrites to `CanvasText` —
the `2px solid Highlight` the rule exists to supply never applies. The rule carries the dark
subject inside the HCM block, and the fence asserts the RULE rather than the intent (the dark
subject is present in the forced-colors block, which is the shape that survives a rename of the
base).

**…and the fix must not DROP the light subject.** Tying the HCM rule to the dark subject
fixed dark mode and broke light mode: the rule then only matched when a dark theme was in
play, so a light-mode table's band preview fell back to the base rule's `1px solid
color-mix(…)` outline — which forced-colors rewrites to `CanvasText`, the very outcome the
`2px solid Highlight` exists to avoid. So the rule carries ALL THREE subjects: the plain
one, the two dark ones. The light subject is (0,2,0), the same as the base rule it
overrides, and the HCM block is LATER in the cascade — so it wins on order, which is the
ladder the floating module states at the top.

## Two HCM gaps of the same kind

**Two HCM gaps of the same kind, both covered.** The `TipWrap` proxy is a
`<span role="button" tabindex={disabled ? 0 : undefined}>`, matched by no element-shaped subject —
not in this block's focus group, not in the light-mode ring's list in `editor-chrome.css` — so a
DISABLED control (the whole population the proxy exists for) gets a `CanvasText` ring rather than
`Highlight`. And the upload bar's fill: HCM forces it and its track to `Canvas`, which leaves the
upload no visual indication. The bar is the kit's `Progress`, so the rule is the kit's. Both are
fenced (the second against the kit's built file), and the fence blanks comments before matching,
because an assertion that reads its own rule's comment passes with the rule deleted
([editor-audit-lessons.md](editor-audit-lessons.md) §17).

## The upload progress bar

The bar is the kit's `<Progress>`, which carries its own sweep, forced-colors and reduced-motion
handling and takes its colours from kit tokens. `.ed-imgbar` only sizes it in the status row. The
determinate and indeterminate forms get different accessible names, and only the determinate one
carries a value.

## The loading skeleton

The skeleton's bars are the kit's `<Skeleton>`, which carries its own forced-colors and
reduced-motion handling. The card around them (`.ed-skel`) is the module's.

## Closing

Panels and bubbles fade out the way they fade in (`ed-pop-out`, `--ed-dur-pop`). `fade-on-close.ts`
is an attachment on each root: `PanelShell`, `BubbleShell`, `CodeLanguageMenu` and `MarkdownOffer`.

**What fades is a copy, not the surface.** Svelte's `out:` keeps the real element mounted until it
ends. For that time focus could not be handed back, the trigger would keep its `aria-controls`, and
the focus latch and every "is it still open" check would answer for a surface the user has closed.
So the surface unmounts at once, as it always did, and an inert, `aria-hidden` copy without ids or
field names takes its place until the animation ends.

- **A surface that is replaced does not fade.** Card to form, or one panel to the next, would show
  two at once. One that opens during a fade ends it.
- **No animation means no copy.** Forced colors sets `animation: none`, and so does a host without
  the stylesheet. Reduced motion collapses it to a frame, through the block below.
- A query for `.ed-panel` or `.ed-bubble` can match the copy: `:not(.ed-leaving)` leaves it out.

The slash popup and the tooltip still close at once.

## The reduced-motion block

**The reduced-motion block's `0.01ms` blanket is a strobe on an `infinite` animation.**
Durations collapse rather than becoming `none` so `transitionend` still fires, which is sound for
a finite entrance and wrong for an `infinite` one: a 0.01 ms infinite animation is not a fade, it
is thousands of passes per second. The infinite cases are opted out by name —
`.ed-spin` → slowed. The upload bar's sweep is stopped by the kit's `Progress`, not here.

**Every portalled root carries a `*`, not just itself.** The panel, the bubble and the slash popup
land on `document.body`, outside `.tiptap-wrap`, so `animation-duration`/`transition-duration` on
the root alone leaves their descendants at full duration — and those descendants are where the
form fields, buttons and hover fades live. The blanket therefore names `.ed-panel *`,
`.ed-bubble *` and `.ed-tip *` beside the roots. The three infinite-animation overrides use the
same root list through `:is(…)`, so an animated element moved into a panel cannot start strobing:
`:is()` takes its most specific argument, which keeps the override ahead of the blanket.

## The contrast gap

**`.ed-tip-kbd` renders 10px shortcut text, and the chip's mix has to move TOWARD the pill's own
background — AND the chip's INK has to move with it.** The chip's
`color-mix(--ed-primary-fg 22%, --ed-primary)` composites against the tooltip pill, whose background
_is_ `--ed-primary`. So a 22% wash of the pill's own foreground lands at ≈`#494949` in light and
≈`#bebebe` in dark — and the text has to be `--ed-primary-fg` to read on either: ~8.6:1 light and
~9.7:1 dark.

It was not. The chip's `color` was `--ed-primary` — the pill's own BACKGROUND, which is the colour
_behind_ the chip — so the measured contrast was 1.99:1 light and 1.59:1 dark, at 10px, which fails
WCAG 1.4.3 by a factor of two. The rule's own comment computed 8.6:1 and ~10:1, because it was
reasoning about the INVERSE pair (the plain fallback, where the chip's background is
`--ed-primary-fg` and its text is `--ed-primary`, at ~17:1). The comment described the fallback's
ink and the rule used the enhanced background's ink.

**Nothing in the module tested contrast, which is how that chip shipped.** `tokens-contrast.test.ts`
now walks `tokens.css` — the only place the light and dark values are both written down — and
measures the pairs that render text (4.5:1, WCAG 1.4.3) or the edge of a control and its focus ring
(3:1, 1.4.11), in both themes, with alpha composited over its backdrop. It reads the stylesheet
rather than a rendered element on purpose: jsdom paints nothing and resolves no cascade, so a
rendering-based assertion would report green for every pair.

**A pair whose value is a `color-mix()` is deliberately NOT in that table** — the tooltip chip is the
one, because its ink is mixed from the pill's own tokens and the test file does not implement
`color-mix`. That rule's own docstring carries its measured ratio, and a token edit that moves it
still has to be re-measured by hand.

**The syntax palette joined that table by becoming tokens, and that was the point.** While the
`.hljs-*` colours were literals in `editor-prose.css`, this test could not see them — it reads
`tokens.css` — and the light comment had drifted to 4.17:1 on the `pre` background. As
`--ed-code-*` (see [editor-styling.md](editor-styling.md) §"The syntax-highlighting palette") all
eight families are measured in both themes. A palette that a fence cannot read is a palette that
drifts, however deliberate the exception was.
