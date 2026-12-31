# Editor styling: viewport clamps, colour and fallbacks

The cascade, scoping and tokens are in [editor-styling.md](editor-styling.md).

## The viewport clamp and its `@supports` gates

`--ed-clamp` and `--ed-clamp-lg` hold `vw` and are redefined to `dvw` inside
`@supports (width: 1dvw)`; `--ed-vh` holds `100vh` and is redefined to `100dvh` inside
`@supports (height: 1dvh)`. A use site spends ONE declaration.

**A `vw` line followed by a `dvw` line does not work when a `var()` is involved.** The cascade
discards the first before values are computed, and an unsupported unit then makes the declaration
invalid at computed-value time, so the clamp is dropped rather than falling back. A media query
cannot express this either: it asks about the viewport, not about what the engine can parse. The two
axes are separate queries, since an engine may support only one unit.

Both gates are declared on all four token roots. They do not repeat the dark roots, so the dark
token block must not declare a clamp or `--ed-vh`.

Every read carries a `var()` fallback restating the token (`100vh` for `--ed-vh`): outside the token
roots an undeclared property makes `max-width` or `max-height` `none`, removing the on-screen guard
without a sign. That matters most for the slash popup, which mounts on `document.body`.

`media-queries.test.ts` checks the gates, that no `dvw`/`dvh` value is declared outside them, that
no use site spells the pair by hand, and that no `@media` block precedes a same-selector rule that
overwrites it, reading component `<style>` blocks too. `placement.dom.test.ts` checks the fallbacks.

## Authored text colour

The document stores the colour the author picked (`--ed-authored-color`); the stylesheet decides
how it is painted. On a light page it caps OKLCH lightness at 0.48 (`oklch(from … min(l, 0.48) c h)`),
which keeps the hue, leaves dark colours alone and reads at 4.5:1 on the darkest light surface for
any colour, pasted ones included. A percentage of black could not: enough to rescue yellow muddies
every other swatch. `tokens-contrast.test.ts` reads the cap from the stylesheet and measures it.

On a dark page the 72% white mix stays, and lightness is then floored at 0.66. The mix alone left
dark authored colours unreadable (pasted black was 2:1). Every swatch already sits above the floor,
so only those colours move.

Each rule sits in its own `@supports`; an engine without relative colour syntax keeps the 90% mix.
Highlighted text is unaffected (the constant ink). The swatches still show the picked colour, so a
yellow swatch paints as a dark gold on a light page.

## The syntax-highlighting palette: `--ed-code-*`

Eight tokens, declared in both theme branches of `tokens.css` (`--ed-code-comment`, `-keyword`,
`-string`, `-number`, `-title`, `-attr`, `-builtin`, `-deletion`), so that
`tokens-contrast.test.ts` measures each against the `pre` background in both themes, and a host can
retune them. The dark branch gives attributes and built-ins one amber, because the light pair is
unreadable on a dark background. `pre` sits inside a token root, so no dark block is needed in
`editor-prose.css`. The print arm in `editor-floating-overrides.css` overrides the palette, which is
low-contrast on paper.

## The fallback pairs

**`color-mix()` is used without a fallback, as in the kit.** Every browser released since May 2023
has it (Chrome 111, Safari 16.2, Firefox 113). An older one loses the tints, the find highlight
included.

**A relative colour (`oklch(from …)`, `rgb(from …)`) is newer, so it is an ENHANCEMENT behind a
feature query, never a second declaration in the same rule.** A two-declaration pair is INERT
whenever either half contains a `var()`: neither is checked at PARSE time (a declaration
containing `var()` is grammar-checked only when its value is computed), so the cascade discards
the plain half outright; only the winner's value is computed, and there the unsupported function
makes the declaration invalid AT COMPUTED-VALUE TIME → `unset`. The plain value never paints.
Measured in Chromium, `.ed-scrollmore`'s fade written that way became `background-image: none`.

So the plain declaration sits in the rule and the relative colour in an `@supports` block after it,
the only place a browser without it never sees the value. `placement.dom.test.ts` fences the shape:
a relative colour outside an `@supports` block fails the suite.

**A `var()` fallback is a DUPLICATE of the token's value, and the duplicate is what rots.** The
fallbacks exist for a surface loaded without `tokens.css`. `placement.dom.test.ts` asserts that each
`var(--ed-*, …)` quotes a value the token declares in either theme, resolving nested `var()`s.

A second fence fails on a bare `#hex`/`rgb()` whose channels equal a token's value. It excludes a
literal inside a `var()` fallback, a `color-mix()` partner (mixing toward `#000`/`#fff` in both
themes is deliberate), and `constants.ts`, whose swatch colours must not move with a re-skin.
