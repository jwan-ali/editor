# Editor styling: forced colors, motion, contrast and media queries

The `forced-colors` blocks, the close animation, `prefers-reduced-motion`, contrast, and the fence on
media queries. Tokens are in [editor-styling.md](editor-styling.md), stylesheet scopes in
[editor-styling-chrome.md](editor-styling-chrome.md).

## Media queries are fenced textually

The test environments evaluate no media queries, so `media-queries.test.ts` reads every stylesheet
of the module and checks that each block exists with its selector list. It catches deletion and
selector-list regressions, not rendering.

- **Forced colors**: swatches, grid cells, find decorations, tooltip, panels, bubbles, the slash
  popup and the table band preview.
- **Print** hides every piece of editor chrome so only the document prints. The list is compared for
  EQUALITY with the rule's selectors, since containment passes when both omit the same one.
- **`pointer: coarse`** enlarges targets to the touch pitch, reading `--ed-target-touch` or
  `--ed-ctl-panel`. It is split because no wrap-scoped rule reaches the portalled `.code-lang-opt`.
- **`max-width: 720px`** wraps the toolbar and hides the group separators. Every selector carries
  `.tiptap-wrap`: the bubbles, table handles and find bar also render `.ed-sep`, and `.ed-tb` alone
  could match a host's element.
- **`max-width: 380px`** stacks the find bar's rows, and **`prefers-reduced-motion`** collapses
  durations to `0.01ms` so `transitionend` still fires.

## Forced colors has to cover both portalled families

**The code-language menu is in the unscoped sheets**, so the block in
`editor-floating-overrides.css` carries its rules. **The slash popup is Svelte-scoped**, and an
unscoped sheet cannot outrank a scoped one (the hash adds a class), so its arm lives beside its
rules in `SlashCommandList.svelte`, AFTER them: a media query adds no specificity. So every
`:focus-visible` rule in a scoped sheet needs a forced-colors arm in that sheet, and the fence
derives the set from the sheets.

**A base `.is-on` rule and a forced-colors one are different things.** `a11y.dom.test.ts` checks that
each toggle class has a base rule with `@media` blocks stripped, or the forced-colors arm would
satisfy it. The reverse check is derived from the stylesheets: a rule that paints a forced property
(`background`, `color`) on `.is-on` needs a forced-colors counterpart. It reads CSS rather than
markup, because a class set through a local constant (the find bar's ghost button) is invisible to a
markup walk. Match class boundaries, not substrings.

**An ON state is never an outline**, which is the focus ring: the `is-on` group fills with
`Highlight` behind `HighlightText` (`forced-color-adjust: none`), and a selected swatch takes a 3px
border.

The generated classes (`.selectedCell`, `.find-and-replace-result*`) have their base rule in
`editor-prose.css` and their print and forced-colors arms in the overrides sheet. The fence checks
each arm's shape, not that the pair agree, so retune both.

## Subjects that need their own rule

- **The anchor focus ring**: the light ring resolves to `CanvasText`, so anchors need `Highlight`.
- **Destructive actions** differ only by `color`, which is forced. They use `MarkText` on `Mark`;
  `Mark` as a text colour is unreadable on a light theme.
- **Text error states** (`.ed-form-err`, `.ed-miss`, a failed `.ed-imgstatus`) differ from the text
  beside them only by colour. Only the failure half is marked, and in the status row only its
  message span.
- **The `TipWrap` proxy** is a `span`, matched by no element selector, and is what a disabled
  control exposes.
- **The upload bar** is the kit's `<Progress>`, which handles forced colors and reduced motion
  itself; `.ed-imgbar` only sizes it. The fence reads the kit's built file, comments blanked (§17).

## Tie the dark counterpart's specificity

A host can set `data-theme="dark"` independently of the OS, so forced colors and dark rules can both
be live. `.tbl-preview` is the one place both write the same property: its forced-colors rule carries
the plain subject AND the two dark ones. Dropping the plain one would leave light mode uncovered.

## The loading skeleton

The bars are the kit's `<Skeleton>`, with its own forced-colors and reduced-motion handling. The card
(`.ed-skel`) is the module's.

## Closing

Panels and bubbles fade out as they fade in (`ed-pop-out`, `--ed-dur-pop`), through
`fade-on-close.ts`, an attachment on `PanelShell`, `BubbleShell`, `CodeLanguageMenu` and
`MarkdownOffer`.

**What fades is a copy, not the surface.** A Svelte `out:` transition would keep the real element
mounted, so focus could not be handed back, the trigger would keep `aria-controls`, and every "is it
open" check would answer for a closed surface. The surface unmounts at once and an inert,
`aria-hidden` copy without ids or field names stands in until the animation ends.

- A surface that is replaced does not fade, and one that opens during a fade ends it.
- No animation means no copy (forced colors sets `animation: none`, as does a host without the
  stylesheet).
- A query for `.ed-panel` or `.ed-bubble` can match the copy: exclude `.ed-leaving`.

The slash popup and the tooltip close at once.

## The reduced-motion block

**`0.01ms` turns an `infinite` animation into a strobe.** Infinite ones are opted out by name
(`.ed-spin` is slowed; the kit's `Progress` stops its own sweep). Portalled surfaces are outside
`.tiptap-wrap`, so the block names `*` descendants of each root as well as the root. The infinite
overrides use the same root list through `:is(…)`, whose specificity keeps them ahead of the blanket.

## The contrast gap

`tokens-contrast.test.ts` reads `tokens.css`, where both theme values are written, and measures the
pairs that render text (4.5:1) or the edge of a control and its focus ring (3:1), with alpha
composited over the backdrop. It reads the stylesheet because the test environments resolve no
cascade. The syntax palette is included.

**A `color-mix()` value is not in that table.** The tooltip's `kbd` chip mixes its background toward
the pill's (`--ed-primary`), so its ink must be `--ed-primary-fg`, not the pill's colour. Re-measure
it by hand if those tokens change.
