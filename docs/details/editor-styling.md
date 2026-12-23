# Editor styling: the token contract, the fallback fences, and the two selector policies

Extracted from [../editor.md](../editor.md) so the styling argument can be read in
one place. Nothing here is a rule the code does not have — `../editor.md` is the
index and each fence named here carries its own mutation; this file is the styling
half of the contract. The placement maths has its own file:
[editor-placement.md](editor-placement.md).

This file holds the TOKEN contract and the FALLBACK fences: the host reset the
module does not inherit, the `box-sizing` root/descendant-arm rule and the fence
on it, the size tokenization, the viewport clamp and the two `@supports` gates,
and the two `var()`-fallback fences. The two selector policies the title names
live in the sibling: [editor-styling-chrome.md](editor-styling-chrome.md) holds
the per-stylesheet scope contracts and everything that hangs off them, and
[editor-styling-motion.md](editor-styling-motion.md) holds the two `@media` blocks
that adapt the module to the user's environment.

## Deep dives

- [editor-styling-chrome.md](editor-styling-chrome.md) — the four per-stylesheet
  scope contracts, the bare-class-wins-by-order rule, the sticky row, the
  utility-scope policy, the popover surface's three names, the print block, the
  monospace stack, the state-class spelling, the dark trigger list and the focus
  ring.
- [editor-styling-motion.md](editor-styling-motion.md) — the `forced-colors`
  block, the `is-on` counterpart it requires, its dark counterpart's specificity,
  the `prefers-reduced-motion` block, the loading skeleton and the contrast gap.

## The floating module is ONE CASCADE in five files

`editor-floating.css` is a BARREL: it carries the module's header and the scope contract,
and it imports five parts in order. The parts are

- `editor-floating-panels.css` — the panels, the command list, the find bar, the colour
  palette, the table size picker, the shared form chrome and the utility-shaped classes.
- `editor-floating-bubble.css` — the selection / link / image bubble, the link preview
  card and the bubble variant of the shared link form.
- `editor-floating-tables.css` — the table row/column handles, their band preview and the
  table bubble.
- `editor-floating-chrome.css` — the loading skeleton, the chunk-load failure row and the
  tooltip.
- `editor-floating-overrides.css` — the coarse-pointer, narrow-viewport, forced-colors and
  print blocks.

**The ORDER is the contract, and the split preserves it exactly.** A CSS-native `@import`
is INLINED by the pipeline, so the emitted sheet is the barrel's own text with each import
replaced by the part it names, in the order the barrel writes them — the same order the
single sheet carried, and the order the bare-class-wins-by-order rules assume. (The reason
`tokens.css` is imported as a JS-side import instead is the same one, and it is written up
in `editor.css`.)

**The overrides file is LAST, and that is the whole point.** Every rule in it OVERRIDES a
rule above, and a media query adds no specificity — so an override that sits above the rule
it amends is INERT. The same reason the slash popup's own `(pointer: coarse)` arm sits
after its base rule in the component's scoped sheet.

**A SCOPED sheet carries its own media arm, because an unscoped sheet cannot outrank it.**
The slash popup's rules are Svelte-scoped, which adds one class to every one of them, so
the module's forced-colors block could not override the popup's focus ring — the difference
is exactly one class. The popup's arm therefore lives beside the rules it amends, in
`SlashCommandList.svelte`. See
[editor-styling-motion.md](editor-styling-motion.md).

**The fences read the CASCADE, not one file of it.** `media-queries.test.ts` derives the
stylesheet set from the directory and expands the barrel the way the pipeline does, so a
block that MOVED between files is reported by the reader rather than by whichever describe
forgot to look — and the floating module's five parts are covered for free.

**The class fences run in BOTH directions, and the second one is the quiet half.**
`a11y.dom.test.ts` goes markup → sheet: a class the components name must be defined somewhere.
`media-queries.test.ts` goes sheet → source: a module-prefixed class (`ed-`, `tbl-`, `sc-`,
`code-`) that a stylesheet defines must be named by the module's own source — because a rule
whose element was renamed, or whose last consumer was deleted, keeps matching nothing while
still reading as coverage. Framework and modifier names (`.ProseMirror`, `.is-on`) are out of
scope in that direction: they belong to a library or to a structural state, not to a component
that can be deleted.

## What the cascade costs: the patch layer, the prefix, and unmarked fallbacks

Three costs are real, and the one-cascade claim does not hide them:

- **`editor-floating-overrides.css` is a PATCH LAYER.** Its 638 lines exist to
  out-order the four files above it (11 `!important`s, mostly the print and
  forced-colors arms). A base rule that a coarse-pointer or print arm must amend
  has to be remembered in that file or it silently loses — the same two-place
  contract `SlashCommandList`'s scoped sheet already had to move around. Folding
  each arm beside its base rule (the module's own precedent) is the change that
  would make "one cascade in five files" literally true.
- **The `.tiptap-wrap` prefix (196 selectors) is a specificity cost for hosts.** A
  host re-skin needs `(0,2,0)` and still loses ties to component chrome. That is
  the price of scoping rather than a defect, but it is the price, and it was not
  written down.
- **Fallbacks are per-site decisions with no marker.** 94/96/89 `var(--ed-*)` uses
  in `editor-chrome.css` / `editor-floating-panels.css` / `editor-prose.css` carry
  no fallback. Some must not (theme-branched tokens), some are the portability
  fallbacks `placement.dom.test.ts` fences, and a reader cannot tell which without
  reading that fence. A one-line marker convention would turn the audit into a
  lookup.

## The host reset and the box-sizing contract

**The module does not inherit a host reset, and that is literally true.**
`editor-chrome.css` hand-rolls five of the six Tailwind
preflight resets its buttons need (`font`, `color`, `background`, `border`,
`padding`) so a ported host without Tailwind still gets buttons, and the sixth —
`box-sizing: border-box` — would otherwise be supplied by the host. Tailwind
v4's preflight is `*, ::before, ::after { box-sizing: border-box }`, so WebLARS
does not notice it is missing. Without it a ported host gets `content-box`, the CSS initial
value, and **every dimension in this module is authored as a border box.**

**Portalled surfaces must carry the button reset themselves, and ORDER is part of
it.** `.tiptap-wrap :where(button) { font: inherit; … }` is the preflight reset, and it is
SCOPED to the wrap — because the two portalled families (`.sc-portal`/`.sc-pop` and
`.code-lang-menu`) mount on `document.body`, outside the wrap, where it cannot reach. They each
carry their own `font: inherit` — `.code-lang-opt` and `.sc-item` — declared BEFORE any
`font-size`, because the `font` shorthand
re-resets font-size to the inherited value and would otherwise make the size line dead. A
portalled surface without it renders in the UA default `<button>` typeface while the rest of the
editor renders in the host's — a popup that is otherwise styled as part of the editor, one typeface
off. A new portalled surface needs both halves, and `SlashCommandList.dom.test.ts` reads the sheet (with comments
blanked, since a prose comment containing a brace truncates any regex reading the rule below it)
to assert the ordering rather than the presence alone.

The slash popup's own rules — the catalog, the filter, the body-portalled list and the keyboard
contract — are in [editor-slash-commands.md](editor-slash-commands.md).

The consequence concentrates in `.ed-panel`, because it is the one rule that
states its own contract and is defeated by its own next declaration:

```css
max-width: calc(100dvw - (var(--ed-viewport-margin, 8px) * 2)); /* the guard */
padding: 0.5rem; /* breaks it */
```

Its comment says the clamp "keeps it on-screen instead of overflowing right". As a
border box that is true with an 8px gutter per side; as a content box the padding
and the 1px border fall OUTSIDE the clamp and the border box is `100dvw + 2px`.
The guard inverts into the overflow it exists to prevent, on the narrow viewports
that motivated it. ~18 rules are box-model-sensitive for the same reason, several
with named costs: `button.ed-tcell` grows from its 24px `--ed-target` to 26px,
which desynchronises the rect maths in `table-handles.ts` from the cell geometry
`TableGrid` measures.

`tokens.css` therefore declares `box-sizing: border-box` on the module's four
token-scope roots, using `:where()` on the descendant arms so the specificity is
`(0,1,0)` — the same idiom as chrome's `:where(button)` reset, and what keeps the
host-override contract intact. **The root list is the one above, deliberately, not
a second list**: per the scope contract
([editor-styling-chrome.md](editor-styling-chrome.md)), `.ed-panel`, `.ed-bubble` and the `.tbl-*`
handles are `.tiptap-wrap` DESCENDANTS that merely paint outside it via `position:
fixed`, so only the two genuinely portalled families (`.sc-portal`/`.sc-pop` and
`.code-lang-menu`) need a root of their own. A new surface that portals somewhere
else goes in both places, which is the point of sharing the list.

**It is fenced, and the fence is deliberately narrower than the claim.** `grep -rn
"box-sizing" --include='*.ts' src/` returns hits only inside the fence itself, so any
claim that "every rule
setting a box dimension alongside padding/border must be covered by a
`box-sizing: border-box` rule whose subject is a prefix of its own" is enforced
has to be checkable here. See `placement.dom.test.ts`.

The derived check cannot be built as described, for a reason that is a property of
this module rather than of the fence: the three stylesheets are UNSCOPED, so
`.ed-in` and `.ed-tb` name no ancestor and rely on DOM nesting instead. "Is this
element inside `.tiptap-wrap`?" has no answer in the selector text at all, and a
prefix test reports every unscoped rule in the module — which is nearly all of
them, correctly.

So `placement.dom.test.ts` fences the half that IS answerable from source, which is
also the half with the real defect: **every root family needs a root rule AND a
`:where(*)` descendant arm**, and no stylesheet may spell a raw `content-box`.
`.sc-pop` is the one deliberate exception — it is a descendant of `.sc-portal`, so
`.sc-portal`'s arm already covers it and a second would be redundant; the fence
asserts that relationship (`ROOT_FAMILIES` omits it, with a test naming the reason)
rather than restating it.
That is what the fence catches: a root rule with no descendant arm leaves the menu element a
border box while its rows are `content-box`, and
`code-block-highlight.ts` mounts it on `document.body` for any host rendering no
wrap.

The generalisation worth keeping: **a root rule with no descendant arm looks
correct from the outside.** It exists, it names the element, it applies to it — and
it fails only on the children, and only in the mount configuration the element's own
docstring lists as a fallback.

## The size tokenization

**`--ed-fs-md` is the last bare font-size literal the scale governs, and a claim
that the scale was fully tokenized is itself an audit error.** `tokens.css` records the scale as "the one scale that was never
tokenized while radius, duration, shadow and z-index all were", and counts
`0.75rem` at 14 sites and `0.875rem` at 8 — both already tokenized. `0.8125rem`
is the one that survives, at exactly the two sites it governs (the small primary
button and find's Replace / Replace-all), so a re-skin that moved the scale kept
the buttons. Same shape as `.ed-gap` in the same paragraph: the module ships a
NAME for the value, and a rule that restates the literal gives the value a second
home. Declared as `--ed-fs-md`; the two sites read the token.

**A claim read off the FONT scale does not generalise to every size in the
module — the same shape as several other claims this file has had to correct.**
The literals it misses are in the CONTROL boxes, not the type scale:

- eight `2rem` at control sites, beside an existing `--ed-ctl-h`, and a
  coarse-pointer block that wants a LARGER pitch than any of them. That is
  `--ed-ctl-panel`, declared and read at all eight.
- a bare `1.5rem` (i.e. `--ed-target`) in that same coarse block, where every
  sibling reads `--ed-target-touch` — a restatement of the desktop value wearing
  no token, which `media-queries.test.ts` already fences for the other controls.
  **The desktop half of that same class carries the same restatement**:
  `.code-lang-opt` states `min-height: 1.5rem` while its coarse arm re-declares
  the height at a larger value, so the value has two homes and a re-skin moving
  `--ed-target` leaves those rows at the desktop height while every sibling moves.
  The fence is a LITERAL-vs-TOKEN test rather than an equality check, because the
  coarse arm's larger number has no token and must not be forced into one.
- two font sizes BELOW the scale floor (`0.6875rem`, `0.625rem`), with nothing
  between them and `--ed-fs-xs`. Those are `--ed-fs-xxs` and `--ed-fs-xxxs`.

**The coarse-pointer block's coverage is a hand-written ENUMERATION, which is the
same failure as a checklist.** `.tiptap-wrap button.ed-tbb, .ed-cmb, .ed-linkcard-act,
.ed-clear, .ed-form-open` are listed by hand, and the list grows by hand with it:
a control that is not on it keeps the desktop pitch. The find bar's six
`ed-btn--icon` / `ed-btn--find` buttons are on it, and both still clear 24px, so
this is **not** an a11y failure — and a defect whose only symptom is benign survives a block that
is repaired for the same class only when somebody remembers it. The visible symptom is
narrower and purely visual: the same block bumps `.ed-in`
to `--ed-ctl-panel`, so on a phone the find bar's inputs grow to 2rem while its
Replace / Replace-all / stepper / close buttons stay at 1.7rem, in the one panel whose entire
layout premise is "all three rows are the same height" (`.ed-findbox`'s row rules).

A hand-written list of what a media query covers is the §7 lesson in another file: it is
satisfied by the members somebody thought of. The pair reads off the components instead —
`.ed-btn--icon` and `.ed-btn--find` are the classes `FindPanel.svelte`'s `GHOST_BTN` and the
two find actions actually render, so a new find-bar button inherits the block by carrying the
class rather than by being remembered.

A companion finding in the same shape: the coarse arm of the table-size grid's `repeat()` did
not carry the `, 10` fallback its base rule carries, even though `tokens.css` documents the fallback as
load-bearing for a host rendering the grid outside the four token roots. Small, and the same
"two sites did not move together" shape. **Fixed**: both arms now carry the fallback, so a
grid rendered outside the four token roots is a single-column grid on touch — where the picker
is widest — rather than an invalid `repeat()` that resolves to `none`.

**The PADDING axis was the half of the spacing scale the gap axis did not cover, and one
rule could carry the same length twice.** The `gap` declarations read tokens while the
`padding` declarations beside them spelled `0.125rem`, `0.25rem`, `0.375rem`, `0.5rem` and
`2px` as bare literals — thirty-odd sites across three files. So a re-skin that moved the
scale moved the gap and left the padding, and `.ed-imgstatus`'s row gap became a different
length from its own padding.

**Padding and margin step off the `--ed-pad-*` axis, not the `--ed-gap-*` one** — the same
lengths and the same decisions, and reading them as "the gap past `-lg`" is what made the
holes invisible. The axis is `--ed-pad-3xs` (0.125rem), `--ed-pad-2xs` (0.25rem),
`--ed-pad-xs` (0.375rem), `--ed-pad-sm` (0.5rem), `--ed-pad-md` (0.625rem, the step that
already existed) and `--ed-pad-hair` (2px, which is an inset of one device pixel rather than
a step on a scale — and a name that says so is what keeps it from being "the smallest
padding").

**The axis had residue after it landed, and the residue is in the TWO properties that are
neither padding nor margin: `gap`.** `.ed-linkcard`'s chip row, `.ed-trig--lbl` and the
slash popup's `.sc-pop` said `gap: 0.25rem` / `0.125rem`, and `SlashCommandList.svelte`
spelled four `padding` declarations as literals — `0.25rem`, `0.375rem 0.5rem` twice and
`0.5rem` — in the one file that mounts on `document.body` and imports only `tokens.css`,
which is exactly where a missing token is hardest to notice: it renders correctly on its
own and drifts alone. Every one of them now reads a `--ed-pad-*` rung.

**A `gap` in that range reads the PAD axis, and that is not a cross-axis read.** The gap
scale has no rung below `--ed-gap` (0.375rem) except `--ed-gap-xs` (2px), so the 0.125rem and
0.25rem steps only exist on the padding axis — and they are the same length and the same
decision, which is the whole argument the paragraph above makes. What the axis split forbids
is reading `--ed-pad-md` (0.625rem) as "the gap past `-lg`" (`0.5rem`), not reading a named
length because its own axis has no name for it.

**The DOCUMENT rhythm was a third axis, and it was not tokenised at all.** Every chrome gap
read a token while `editor-prose.css` spelled its own vertical scale as literals — `2rem`,
`1.75rem`, `1.5rem`, `1rem`, `0.75rem` at ten sites — so a re-skin could move the whole
toolbar and not one line of the article. Two of the ten read `--ed-pad-sm` instead, which is
how a document rule came to take its spacing from the toolbar's axis. The scale is now
`--ed-doc-gap-{xs,sm,md,lg,xl,2xl}` (0.5 / 0.75 / 1 / 1.5 / 1.75 / 2rem), declared beside
`--ed-doc-min-h` and **with the values unchanged**: this was a naming change, so an unthemed
host renders exactly the pixels it did before. The axes stay separate because they answer
different questions — a control's padding versus a paragraph's breathing room — and they
only coincide by accident (a heading's bottom is 0.5rem, a paragraph's is 0.75rem).

**The PILL radius was the one radius with no token, and the swatch geometry depends on
it.** `9999px` sat as a bare literal at three sites in two files (the scroll-more label, the
upload bar and the colour swatch), and the fourteen-swatch row's `--sw-overlap` is tuned to a
circle — so a re-skin that squared one of the three broke the row while the other two kept
the old value. It is `--ed-radius-pill` now, beside the other four radii.

**The text buttons' min-width was two homes for one length.** The find bar's Replace /
Replace-all and the link form's Apply / Cancel are MEANT to share it — the floating sheet
says so in a comment — and `3.25rem` sat as a bare literal at both sites, so a re-skin that
moved one left the two rows the module calls "one notch under the 2rem panel default" no
longer matching. It is `--ed-ctl-text-min-w` now.

## The viewport clamp and its `@supports` gates

The same pass tokenized the **viewport clamp**, the single
most-repeated expression in the module — ten `vw`/`dvw` pairs across the four
`--ed-clamp-*` tokens, composing
`calc(100{d,}vw - (var(--ed-viewport-margin…, Npx) * 2))` by hand.

**The clamp tokens are gated on `@supports`, and the reason is that the fallback question is a
PARSE-TIME question rather than a viewport condition.** `--ed-clamp` and `--ed-clamp-lg` hold `vw`
unconditionally and are redefined to `dvw` inside `@supports (width: 1dvw)`, so a browser that
cannot parse the block never sees a `dvw` value at all, and a use site spends ONE declaration that
resolves correctly in both worlds.

**A pair of tokens at each use site cannot work, whatever a fence asserts about the pairing.** The
cascade runs FIRST: within one rule the later declaration wins outright and the `vw` line is
discarded — it never becomes a candidate. Only then is the winner's value computed, and a `var()`
whose substitution contains an unsupported unit makes the DECLARATION invalid at computed-value
time, which resolves to `unset` → `initial` → `none`. The un-enhanced browser therefore drops the
clamp entirely rather than falling back to it, so a fence that checks the SHAPE of the pairing
makes the shape reliable and the effect invisible.

**A bare `calc(100dvh …)` is a parse-time error, and that is not a defence.** Every height pair in
the module contains a `var()`, which is precisely what defers the parse check to computed-value
time — so the exemption granted to them holds the same defect the token rewrite removes.

**The height axis is gated the same way, in a SEPARATE query.** `--ed-vh` holds `100vh`
unconditionally and is redefined to `100dvh` inside `@supports (height: 1dvh)` — not an `and` with
the width query, because nothing guarantees an engine gained both units, and one query per unit
means an engine that gained only one gets only that one. The four `max-height` reads (the editor
scroller, `.ed-panel`, `.ed-bubble`, `.sc-pop`) are one declaration each, and the slash popup's
scoped sheet reads the tokens declared on itself rather than hand-writing a clamp.

**Both gates are declared on all FOUR token roots** — `.tiptap-wrap`, `.sc-portal`, `.sc-pop` and
`.code-lang-menu` — because the floating surfaces float at document level: a token declared on one
root set and overridden on another leaves the slash popup and the code-language menu on the
un-enhanced value while the editor moves. The dark roots are inside the gate as well, so the
override does not depend on the dark token block declining to mention the clamp.

**A media query cannot express this**, because `width: 1dvw` is not a condition on the viewport —
it is a question about whether the ENGINE can parse the unit at all. A media query asks what the
viewport is like, and an un-enhanced engine answers that exactly as an enhanced one does.

`media-queries.test.ts` asserts that both `@supports` bodies redefine their token on all four
roots, that no `dvw`/`dvh` value is declared outside a block, that no use site names a retired
`-vw`/`-dvw` token, and that no use site still spends two declarations.

**Both of those fences read the component `<style>` blocks too**, and that is
the half that catches the four `dvh` pairs. A reader that walks only the four
MODULE stylesheets cannot see a Svelte-scoped sheet at all, so a six-line
hand-written clamp in the slash popup and an
`@media (pointer: coarse)` block placed **above** the base rule it overrides are
both invisible to it — and the placement is inert, because a media query adds no
specificity and the later rule wins outright. Every touch user gets the desktop
row padding, the one thing the block exists to change, and nothing fails. Two fences
cover it: a "no stylesheet or component spells the `vh` → `dvh` pair by hand" shape
check, and a derived check that no `@media` block is positioned before a
same-selector rule that overwrites it.

**Every `--ed-clamp` / `--ed-clamp-lg` read also carries a `var()` fallback
restating the token's own value.** All nine sites are inside the four token roots
today, so the fallbacks are unreachable in the shipped build — which is exactly
why the gap stays invisible. A use site outside them resolves an undeclared
custom property to nothing, and a property with no valid value falls back to its
initial: `max-width: none`, i.e. the on-screen guard silently disappearing, in a
rule whose own comment says the guard exists. `placement.dom.test.ts` already fences
every such fallback against what `tokens.css` declares, so a retune cannot
strand one.

**…and the HEIGHT axis carries no fallback at all, at any of its four reads.**
`--ed-vh` is
`max-height`'s token, and `max-height` is a `max-` property, so an invalid value at
computed-value time hands it back its initial (`none`) — exactly the failure the
width axis's fallback prevents. The asymmetry is invisible because the two axes
look the same and fail the same way: the editor's scroll clamp, the panel's and the
bubble's all lose their height guard while their width guard holds.

The slash popup is where it bites hardest, because it is the surface a host is most
likely to render without `tokens.css`: it mounts on `document.body` outside the
wrapper, and a host that renders it that way gets a working width cap and NO height
cap — a ~45-row
list rendering at full height, off-screen, with the width clamp still in force.

The fence for the ABSENT half exists, and it is the half the quoting fence cannot
see: `placement.dom.test.ts` checks that a fallback QUOTES the token's value, which
says nothing about a fallback that is not there. So a check asserts that every
`--ed-vh` read carries one — the same question the width axis had, asked of the
height axis.

The generalisation, and it is §1 again: **a fence that checks the SHAPE of a
progressive-enhancement pair is checking that the pair is written down, not that
the fallback happens.** Only a reader that asks "what does the browser do with
this value" can tell the difference, and no amount of green says otherwise. The
second half is the reader's own scope: a fence that walks four stylesheets and
calls itself covered will not see the fifth kind of file, and "I checked
everything the checker looks at" is not the same claim as "I checked
everything".

## The shared token home

**`tokens.css` is the only home for a colour or a dimension that more than one
module reads**, including ones that are not theme-branched and the ones a host
re-skins: `--ed-find-match`/`--ed-find-current` (the find wash is a _highlight_
tint and cannot borrow `--ed-amber`, which is a body-text amber with a
different value in each theme — a literal fallback matching
neither branch is the trap), `--ed-on-tint` (ink over an authored highlight;
constant across themes by design, since every `HIGHLIGHT_COLORS` entry is a light
pastel), `--ed-sw-hairline` (the swatch separation ring, inverted in dark for the
same reason the shadow alphas are lifted) and its forced-colors twin
`--ed-sw-hairline-hcm` (a third value on purpose — HCM opts the swatch out of the
adjustment, so the ring is a real border, and 0.16-alpha black is near-invisible
against a forced Canvas, which is the failure the HCM block exists to prevent),
and `--ed-print-surface`/
`--ed-print-ink` (paper is always light, which is the point of the print block —
the print block reads both, including the `pre code` and authored-colour ink
overrides, so a paper re-skin reaches all three sites). The print block's own list
is in [editor-styling-chrome.md](editor-styling-chrome.md).

**Every token carries the `--ed-` prefix, and the prefix IS the host's re-skin surface.**
That is the reason a new token may not be declared without it, and the reason a host is told
to override `--ed-*` rather than to reach for a class: a property without the prefix is
indistinguishable from the host's own, so a value the module reads and the host writes would
have no way to be told apart in a stylesheet, a devtools panel, or a bug report. `tokens.css`
is the only file that DECLARES them; the five cascade files only read, and the four root
selectors (`.tiptap-wrap`, `.sc-portal`, `.sc-pop`, `.code-lang-menu`) are the only places a
token is in scope — see the section below, which is that rule's consequence rather than a
separate one.

## A token is a decision, not a name

**`--ed-hairline-outline` exists because a focus ring is not every outline.**
`.tbl-preview` draws a 1px outline around a large translucent rectangle; routing
it through `--ed-ring-outline` would give it 2px, which on a band highlight
reads as a focus state it is not — so it has its own token at the same
`1px`, and the duplication is gone without the rendering changing. The rule:
**a token is not a name for a value, it is a name for a DECISION.** Two surfaces
wanting the same colour is not a reason to share the token.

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

**The palette is eight tokens, declared in both theme branches of `tokens.css`**
(`--ed-code-comment`, `-keyword`, `-string`, `-number`, `-title`, `-attr`, `-builtin`,
`-deletion`). The dark branch folds attributes and built-ins onto one amber, because the
light pair (`#953800` brown / `#116329` green) is unreadable on `#262626`; the two NAMES
stay separate because the light branch distinguishes them.

**It used to be fifteen literals in `editor-prose.css`, split across a light and a dark
block, and that is exactly why the defect it carried survived.** The palette was the one
group of colours in the module outside every fence: `tokens-contrast.test.ts` reads
`tokens.css`, so it measured the tokens and never the syntax colours, and the light
comment had drifted to `#6e7781` — **4.17:1 on `--ed-muted-bg`**, a shade under AA, on the
most common code token there is. Tokenizing puts it inside the fence: all eight families
are measured against the `pre` background in both themes, and the light comment is now
`#57606a` (5.87:1).

**The dark block in `editor-prose.css` is gone, not converted.** `pre` sits inside
`.tiptap-wrap`, one of the four token roots, so a token BRANCHES with the theme on its
own; a second copy of the same values could only disagree with the first, and while it
existed a host's `--ed-code-*` override worked in light mode only.

What it costs, stated rather than implied: a host retuning `--ed-*` can now retune code
colours too, which is the point (a host with its own code surface was previously stuck
with a palette it could not fix). The defaults still track the upstream GitHub palette,
so an unthemed host renders exactly what it always did. The print arm in
`editor-floating-overrides.css` still overrides the palette explicitly, because it is
low-contrast on paper — and its `!important` is now argued against the `.hljs-*` rules'
specificity rather than against a dark block that no longer exists.

## A custom property resolves where it is declared

A CSS custom property only resolves where it is **declared**, so a
`var()` set on a wrapper the token is not scoped to silently falls back:
`--ed-z-slash` is
declared on `.tiptap-wrap, .sc-portal, .sc-pop, .code-lang-menu` precisely because
the slash popup's `z-index: var(--ed-z-slash)` is assigned to the `sc-portal`
wrapper `slash-command.svelte.ts` creates, and an unclassed wrapper makes every
host's own value a no-op. `TABLE_GRID_SIZE` keeps the TS source of truth and
`--ed-tgrid-size` is its CSS twin, pinned by `table-grid.dom.test.ts` the same way
`--ed-viewport-margin` is by `placement.dom.test.ts`.

## The fallback pairs

**A `color-mix()` value is an ENHANCEMENT behind a feature query, never a
second declaration in the same rule.** The old policy was a two-declaration
pair — plain first, `color-mix()` second — and the module documented it as
"every `color-mix()` site honours it, because an invalid declaration is
dropped WHOLE and the later one never paints". That reasoning is wrong, and
wrong in the way the `vh`/`dvh` pair was wrong.

**A two-declaration pair is INERT whenever the plain half contains a `var()` —
and in this module it always does, because the plain half is a token read.**
Both halves are then unchecked at PARSE time (a declaration containing `var()`
is grammar-checked only when its value is computed), so the cascade discards
the plain half outright and it never becomes a candidate; only the winner's
value is computed, and there the unsupported function makes the declaration
invalid AT COMPUTED-VALUE TIME → `unset` → `initial`. The plain value never
paints.

The pair only works when the plain half contains **no** `var()` — then the
`color-mix()` declaration is grammar-checked at parse time, found invalid, and
DROPPED, so the plain one survives. That is a spelling rule, not a policy, and
the module's own values cannot satisfy it: the fallbacks are token reads.

Measured in Chromium, with the `color-mix()` function made unavailable:

| rule                       | intended              | actual                                                                                                |
| -------------------------- | --------------------- | ----------------------------------------------------------------------------------------------------- |
| `.find-and-replace-result` | amber match highlight | `background: transparent`, `box-shadow: none` — the bar said "3 matches" and the document showed none |
| `.ed-skel`                 | the loading card      | `transparent`                                                                                         |
| `.tbl-preview`             | the band preview      | no background AND no outline                                                                          |
| `.ed-scrollmore`           | a fade to the surface | `background-image: none` — not even the hard cut                                                      |

So the shape is now: the plain declaration in the rule, and the `color-mix()`
(or relative-colour) declaration in an `@supports` block immediately after it.
`@supports` is the only place the enhancement can live, because it is the only
place the un-enhanced browser never sees the value at all. The query is
`@supports (color: color-mix(in srgb, red 50%, blue))` at every site:
`color-mix()` is a `<color>` function, so an engine that supports it accepts it
wherever a colour is accepted, and one query shape is one spelling of the
answer. `placement.dom.test.ts` fences the shape: a `color-mix()` outside an
`@supports` block fails the suite.

**A `var()` fallback is a DUPLICATE of the token's value, and the duplicate is
what rots.** The `var(--ed-*, <fallback>)` second argument exists for a host that
loads a surface without `tokens.css`, and the module's four token scopes cover
every consumer today — so the fallbacks are unreachable in the shipped build,
which is exactly why they need a fence. The slash popup's scoped
stylesheet is where the drift shows: a popover ink that is not the popover
ink (`#171717` against a `#0a0a0a` token), a muted that is Tailwind
`neutral-500`, and a focus ring carrying `#a3a3a3` — lifted from the DARK
branch's muted — which is **2.5:1 against white where the token is 7.8:1**,
below the 3:1 non-text floor. `placement.dom.test.ts`
reads `tokens.css` and asserts every `var(--ed-*, …)` fallback in the module
quotes a value the token actually declares, resolving nested `var()`s first and
accepting either theme branch. The token NAME cannot rot, so it is not the half
being checked; the literal is.

**And the same drift in the one form that fence structurally cannot read is
fenced separately.** A `var(--ed-*, <fallback>)` is what the fence parses, so a BARE
literal beside it is invisible — and the find decorations are eight of them,
`rgb(245 158 11 / α)` sitting next to
`color-mix(in srgb, var(--ed-find-match) α, transparent)` where `245 158 11` **is**
`--ed-find-match`'s light value. Retuning the token moves the `color-mix` line
and leaves the fallback beside it on the previous hue, in precisely the
`color-mix`-less webview the fallback exists to serve, which is also the one
nobody tests in. The hue is written once, in `--ed-find-rgb` (the channel triplet)
declared in the theme branch. The companion fence in
`placement.dom.test.ts` walks the same files and fails on any bare `#hex`/`rgb()`
whose channels equal a value `tokens.css` declares, and its two exclusions are
STRUCTURAL rather than a name list, because a name list is how a fence of that shape backtracks
(a negative lookahead after an optional group lets the
engine skip the group and match anyway): a literal inside a `var()` fallback
belongs to the fence above, and a literal that is a `color-mix()` **partner** is
a derivation input rather than a declaration — the authored-colour rules mix
toward pure `#000`/`#fff` deliberately in BOTH themes, which is the opposite of
a theme-branched token. One file is exempt by path, `constants.ts`, and the
reason is the kind worth keeping: its colours are the authored swatch palettes,
so `#f59e0b` is there because it reads as amber on white — the same reason
`--ed-find-match` is that hue, but retheming the decoration must not move a
user's swatch. Coupling them would be the bug, not the fix.

## The deferred grammar chunk and its fallback

The chunk's own contract is in
[editor-code-blocks.md](editor-code-blocks.md); it is here because it is the
module's other progressive-enhancement pair, and the pair has the same asymmetry
the `@supports` gates have.

**The grammar chunk is loaded only when the document can contain a code block.**
`extensions.ts#mayHaveCodeBlock` answers that question before the `Promise.all`, so the 37
`common` grammars — measured at 389 KB raw / **124 KB gzip** — stay off the critical path of
every editor mount, including a readonly view of a document with no code block in it.

The probe is deliberately ONE-SIDED, and the asymmetry decides its shape. A false POSITIVE
costs a wasted chunk fetch; a false NEGATIVE costs the reader a document whose code blocks
render unhighlighted and whose language menu does not exist — far worse than bytes. So
anything not cheaply decidable answers YES: a non-string, empty content, multi-line content,
a fence of either character, an **indented** markdown block (which has no marker, so "no
fence" is not "no code block"), or the stored-JSON node type. Only a single line with no
marker of any kind answers no — and inline code is deliberately NOT matched, because
`` `x` `` is a `code` MARK, not a `codeBlock` node.

When the chunk is declined, `baseExtensions` asks StarterKit for its own plain `CodeBlock`
instead of passing `null`. `null` would drop the `codeBlock` node from the schema entirely —
StarterKit's is configured off and this slot is the replacement — and a stored document
containing one would then fail to LOAD, which is worse by an order of magnitude than
rendering it unhighlighted. (`StarterKitOptions.codeBlock` is `false | Partial<CodeBlockOptions>`:
leaving StarterKit's own enabled means OMITTING the key, not passing `true`.)
