# Editor styling: the stylesheet scope contracts and the selector policies

This file holds the half of the styling contract that is about the stylesheets
rather than the tokens: the per-file SCOPE contracts and the two selector
policies they implement, the sticky row, the utility-scope policy, the popover
surface's three names, the print block, the monospace stack, the state-class
spelling, the dark trigger list and the focus ring.

The token contract and the two `var()`-fallback fences are in
[editor-styling.md](editor-styling.md). The two `@media` blocks that adapt the
module to the user's environment — forced colors and reduced motion — are in
[editor-styling-motion.md](editor-styling-motion.md).

Read `editor-floating.css`'s own scope contract at the top of that file before
adding an unscoped rule. The selector policies below are the thing that contract
implements.

## Deep dives

- [editor-styling.md](editor-styling.md) — the token contract, the `box-sizing`
  root/descendant-arm rule and its fence, the size tokenization, the viewport
  clamp and the two `@supports` gates, and the two `var()`-fallback fences.
- [editor-styling-motion.md](editor-styling-motion.md) — the `forced-colors`
  block and the `is-on` counterparts it requires, its dark counterpart's
  specificity, the `prefers-reduced-motion` block, the loading skeleton and the
  contrast gap.

## The four scope contracts

The module's stylesheets are four files with four different jobs, and each file
states its own contract in its header. The contracts are not interchangeable, and
a rule added to the wrong one inherits the wrong one.

| File         | Contract                                                                                                                                                                                          |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tokens.css` | The token home, and the only file that DECLARES a custom property. It declares them on the four token roots — `.tiptap-wrap`, `.sc-portal`, `.sc-pop`, `.code-lang-menu` — and styles no surface. |

**`tokens.css` is imported as a JS-side import, and that is load-bearing.** `Editor.svelte`
imports it directly, BEFORE `editor.css`; `SlashCommandList.svelte` imports it directly too.
It is NOT reached through a CSS-native `@import` inside `editor.css`, because the CSS pipeline
INLINES a native `@import` — so the two could not be deduplicated, and the built client
carried the whole token block TWICE: once in the editor's CSS chunk and once in the slash
chunk's, with the slash chunk's copy landing AFTER chrome/prose/floating in the document.

That breaks the order this file's whole contract rests on, in a way that is invisible until
it bites: an equal-specificity tie between a `tokens.css` rule and a chrome/prose/floating rule
would resolve differently depending on whether the slash palette had been opened once — the
presence of one surface silently changing another surface's rendering. Two JS-side imports of
the SAME file DO deduplicate, so the token block is now emitted once, in its own chunk, and
stays first.
| `editor-chrome.css` | The **host-override contract**: one class `(0,1,0)`, source order decides, bare classes so a ported host's plain rules win. The `.tiptap-wrap :where(button)` reset sits here. |
| `editor-prose.css` | The document surface. Its rules address `.tiptap-wrap .tiptap` and its descendants — typography, code blocks, tables, find highlights — and no chrome and no floating surface. |
| `editor-floating.css` | The **scope contract**: prefix with `.tiptap-wrap` unless the node is one of the two portalled families (`.sc-*`, `.code-lang-*`). Most of its rules are still bare, and only new rules take the prefix. |

The bare-class-wins-by-order rule is the chrome contract's, and the whole module
depends on it: in `editor-chrome.css` a tie in specificity goes to SOURCE ORDER,
so a host's plain-class rule beats the module's when the module's rule comes
first. That is what lets a host restyle the editor's chrome without a
specificity ladder, and it is why the destructive ramp, the code-language menu
and the accent hover group all have to state where they sit in the order.

## The sticky row

**Its offset is `var(--ed-header-h, 0px)`, not a bare `0`.** `--ed-header-h` is set by
`Editor.svelte` from its `headerHeight` prop — WebLARS passes the stacked sticky sum, `112` on the
edit pages (NavHeader 56 + form bar 56) and `56` on the view page — so the row starts below
whatever chrome the host owns instead of at the viewport top, where it slides under the header the
reader is scrolling past.

**The invariant is the TOKEN and not the literal `var(--ed-header-h, 0px)`.** A host stacking three
bars still wants the row to start below all of them, so a fence that pinned the fallback value would
be pinning the wrong thing.

**A second sticky row inherits the obligation, which is why the fence pins the COUNT as well as the
token.** `media-queries.test.ts` asserts that `.ed-tb` is the ONLY `position: sticky` rule in
`editor-chrome.css`, so the next sticky surface is a deliberate edit rather than a silent
divergence. The defect the rule prevents is a row whose own comment claims parity with the toolbar
while its offset says `top: 0`: that row sticks to the viewport top and slides under the host's
header, taking the only affordance it had with it.

**The row is BARE, in the file whose policy is one class per rule.** `editor-chrome.css` wants
`(0,1,0)` and lets source order decide, so `.ed-tb` carries no `.tiptap-wrap` prefix — which is
also why the `@media (max-width: 720px)` block below it scopes its own subject
(`.tiptap-wrap .ed-tb`) instead of relying on the base rule's scope. The print block in
`editor-floating.css` hides it by name, because `display: none !important` is the one declaration
where being unscoped cannot leak.

**The tokens the row leans on are pinned elsewhere**: `--ed-z-toolbar` is part of the `--ed-z-*`
scale, `--ed-tgrid-size` is the size grid's CSS twin and is pinned by `state/table-grid.dom.test.ts`
against `TABLE_GRID_SIZE`, `--ed-viewport-margin` is pinned by `placement.dom.test.ts`, and the `is-on`
rules are pinned by `a11y.dom.test.ts`.

## A count beside a "do not refactor this"

**The accent hover/active pair carries no count written next to it.** It
appears in twelve blocks across the four stylesheets and is deliberately not
collapsed — the slash popup's own scoped sheet could not join such a list even if
one existed, and this module depends on source order in ways its comments name
(`.code-lang-menu` after `.ed-panel--menu`, `button.ed-danger` after the shared
icon-square rule). A per-file tally beside that comment goes stale on the next button — one such
tally claimed 20 blocks with chrome at 8 rather than 5 — and the fix is the removal rather than a
corrected number: a count beside a
"do not refactor this" has to be re-audited every time a file gains a button, and
the argument does not need it.

## Utility classes are wrap-scoped

**Both utility classes are WRAP-SCOPED, and they used to be bare.** `.ed-grow`
(`editor-chrome.css`) and `.ed-gap` (`editor-floating-panels.css`) matched any
element carrying the class, in a host's page as much as in the editor — the class
of collision that once made the KB layout vanish when a bare `ed-*` utility
shadowed Tailwind's `hidden lg:block`. Every use is inside the editor's own
chrome, which is what makes `.tiptap-wrap` a sufficient scope as well as a
correct one.

**Why the record stays.** The previous version of this section recorded the pair as
deliberate exceptions, and that is exactly how a third bare utility arrives: "the
two unscoped classes" reads as a rule with a carve-out rather than as a defect that
was repaired. A new utility follows the same rule as every other rule here — scope
it to `.tiptap-wrap`, or give a portalled surface its own root.

## Contextual control sizing is a token, not a specificity fight

A container that wants a tighter control pitch sets `--ed-btn-h` (and, for text
buttons, `--ed-btn-min-w`) on ITSELF; the base rules in `editor-chrome.css` read
`var(--ed-btn-h, var(--ed-ctl-panel))`. The find bar is the model: it declares
`--ed-btn-h: var(--ed-ctl-h, 1.7rem)` on `.ed-panel--find` instead of restating a
height at a higher specificity.

The reason is the bug this replaced. The bar's size rule shared ONE selector list
between its icon buttons and `button.ed-btn--find` — a TEXT control — so `width:
1.7rem` applied to Replace / Replace all and their labels spilled out of their
borders (the base rule's `min-width` set the box, not the label). A panel-scoped
rule has to out-rank the base rule it overrides, and every subject added to that
rule inherits the whole override; a token the base rule reads keeps the override to
the one property the context means to change.

## A destructive control needs a specificity of its own

**A destructive control's colour needs a specificity of its own.**
`button.ed-danger` paints `color: var(--ed-destructive)` and nothing else, so the
colour is the ONLY signal that says "this one is destructive". A single
`button.ed-danger` rule is (0,1,1), and the hover rules it has to beat
(`.ed-cmb` and `.ed-btn--icon` are hovered at (0,2,1)) BEAT IT — a (0,1,1) rule
does not tie with a (0,2,1) one, it loses outright — so the hover rule wins and
the control turns from red to `--ed-accent-fg` while the pointer is on it. Only
`.ed-linkcard-act` keeps its colour, and only by accident of its hover rule
declaring no `color`.

The ramp therefore carries its own specificity, one rule with four subjects:
`button.ed-danger`, `button.ed-cmb.ed-danger`, `button.ed-btn--icon.ed-danger`
and `button.ed-linkcard-act.ed-danger`. The same argument reaches the
forced-colors block, where the destructive controls are the one SEMANTIC
difference the block would otherwise have left out (see
[editor-styling-motion.md](editor-styling-motion.md)).

## Site counts are not a contract either

**The same reasoning applies to the control-pitch tokens' own site counts**:
`tokens.css` states none, and the argument above is the reason — a count beside a token is a
claim about fan-out that goes stale on the next edit and is never checked. A count of that kind is
wrong by about half
(`--ed-target` claimed at 6 sites, read at 11; `--ed-target-touch` claimed 8, read at 13) and mixes
units — the two it quantifies in "sites" are wrong while the two it counts in
"rules" are right, so a reader cannot tell which numbers carry weight. The
clamp paragraph beside it has the same problem in a smaller way ("twelve … twenty-four
lines" counts the two `dvh` `max-height` pairs, which cannot read a `vw` token at all,
while this file already says "ten `vw`/`dvw` pairs"). Both are removed rather than
corrected, on the argument above.

## The popover surface has three names

**The popover surface is THREE names, not two.** `tokens.css` declares the shared
popover once for `.sc-pop`, `.ed-panel` and `.ed-bubble` — the context bubble and
the table-handle bubble (which render `class="ed-bubble …"`) are members of the one
rule, and the two declarations that genuinely differ (the viewport clamp and the
padding) stay with their surfaces. A bubble outside that shared rule declares
five of the seven shared values by hand — `border`, `background`, `color`,
`overflow-y`, `overscroll-behavior` — plus a sixth the shared rule does not have: a
`border-radius` of `--ed-radius-md` where the shared rule declares
`--ed-radius-lg`; and it declares no `animation` at all, so it is the one popover
that would not play the shared entrance, while the reduced-motion block
([editor-styling-motion.md](editor-styling-motion.md)) still lists `.ed-bubble` and
neutralises an `animation-duration` on an element that has none.

**One piece of presentation is a CLASS, and a class is a thing a fence can see.**
The table bubble hides until its first measurement settles: the rule is
`.ed-bubble--unmeasured`, beside `.ed-bubble.is-below`, and `BubbleShell.dom.test.ts` asserts the
CLASS rather than the computed style. The state it carries is a JS string — an inline `style`
attribute `BubbleShell.svelte` assembles from a ternary, `visibility: hidden; pointer-events: none;` —
and that shape has three problems: `a11y.dom.test.ts`'s "every emitted
class is styled by the module" reads class ATTRIBUTES and so skips it entirely (the one piece
of presentation in the module with zero fence coverage); an inline style is
unoverridable without `!important`; and it states the same logical state a SECOND way — `aria-hidden` + `inert` as
attributes, `visibility` + `pointer-events` as CSS — while everything else about the bubble
lives in `editor-floating.css`.

**A bare, unscoped utility class is a SINK, not just a naming convention.** `.ed-panel` is the
one rule in this module that must stay bare — the code-language menu is an `.ed-panel
ed-panel--menu` node — and that makes it the sink for a stored-content primitive: a link mark's
`class` attribute is the one untrusted attribute that reaches a rule
(`@tiptap/extension-link` declares five
attributes and none with a `validate`), so a stored `{"class":"ed-panel"}` would plant a
`position: fixed; z-index: 70` overlay inside a document — which is why the attribute carries a
re-gate of its own (`safe-link.ts`). See
[editor-urls-and-content.md](editor-urls-and-content.md) and audit-lessons §28; the point here
is that the scope contract's one documented exception is also the one place a class attribute
in untrusted content reaches a rule, and that is worth knowing when adding to the exception
list.

## The print block's list is the contract

**The print block's list is the contract, and a containment assertion cannot enforce a
contract both sides share.** A fence that asserts each expected selector APPEARS in the
`@media print` `display: none` list passes when the CSS and the expectation omit the same
selector — which is how `.ed-scrollmore` reaches paper: a `position: absolute; bottom: 0`
gradient and the literal words "More below" print
across the last line of every document taller than the clamp, i.e. every document worth
printing. The fence is set **equality** against the selectors the rule actually names
(comments stripped first, because a comment in the list may itself contain a brace), plus
a second direction: every selector in the list must be one a stylesheet defines, so an
entry can no longer be "right" in the list and match nothing. The generalisable form:
**a fence that checks `CSS ⊇ list` has not checked the list.**

## The monospace stack is one token

**The stack is `--ed-font-mono`, and every use site reads it.** The value is
`ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, 'Courier New', monospace` — one name
for four use sites, twice in prose (`pre code`, `kbd`) and twice in floating (`code`, a `kbd`
chip). On a host with no `Consolas` (any Linux, most Android webviews) every site reads the
same stack, so a `kbd` chip in a tooltip and one in a code block render in the same typeface
on the same screen.

**`'Courier New'` is the odd one out and is the one kept**, and the fence pins the sites
AGREEING rather than ruling on which entry is correct. The generic `monospace` at the end
already covers hosts without it, and `Courier New` is there to improve Windows, where
`Consolas` is present anyway.

**Every use site keeps a `var()` fallback, and the fallback is the stack's own GENERIC TAIL —
`var(--ed-font-mono, monospace)`.** The first version wrote the whole seven-family value out as the
fallback at each site, which put the five-line literal back four times and made a retune a five-file
edit — and the fallback fence could not object, because a verbatim copy DOES quote the declared
value. A fallback whose value is the token's own last entry cannot drift, so that one token is
exempted by name (`placement.dom.test.ts`'s `GENERIC_TAIL`) rather than by copying it four times.

**The fence is a SHAPE property — "no rule spells the stack out" — because the defect is the
presence of a fourth copy**: an output comparison cannot see a value that is currently correct. It
reads whole `font-family` **declarations** rather than lines, because Prettier wraps a long `var()`
across several and a line-based read would see the continuation `--ed-font-mono,` alone and fail a
site that is correct.

The reason it is worth writing down: the comment above the shared rule claims a COUNT —
"one declaration, **two** names" — so a reader auditing it checks two and finds two. The same
drift happens on the sibling utility directly above
(`.ed-sr-only` for `.ed-sr-only` and `.sc-live`), which is what the comment
cross-references. A shared rule that names its members is checkable; one that
claims a count is not.

## A class that EXISTS is not a class that is REACHED

**A class that EXISTS is not a class that is REACHED.** `.ed-form-row .ed-btn--icon`
(a DESCENDANT selector) normalises the action row's icon buttons to `--ed-ctl-h`, and the
rule's own comment names "the open/remove icon buttons" as its targets. A child combinator
misses one of the two it names: `LinkForm`'s bubble variant wraps its open-link button in
`TipWrap`, which renders `span.ed-tbc > span.ed-tbc-inner > button`, so `>` would leave it on
`--ed-ctl-panel` (2rem) while every sibling in the row sits at 1.7rem. The descendant form is
the fix — `.ed-tbc-inner` is `display: contents`, so the button's box is unchanged and nothing
shifts for the controls that match. `a11y.dom.test.ts` checks that every class in the markup is
_defined_ by some stylesheet, which is the opposite direction and cannot see a selector that
exists and does not apply. The fence asserts the ABSENCE of the child combinator and counts
`TipWrap`'s two wrapper elements, so a third level of nesting is caught here rather than as a
button quietly back at 2rem.

## The state classes have one spelling

**State classes have one spelling, and it is `is-*`.** The module's state modifiers are
`is-on` / `is-open` / `is-loading`, plus `is-ok` on the upload status row ("this row is not a
fault"), and the placement class `.is-below`; a bare `.below` and a second name for what
`is-on` already meant are the two spellings that do not exist. The prefixed classes that
remain (`ed-danger`, `ed-copy-check`) are a variant and an icon swap rather than state
modifiers, so they make no `is-` claim. The status row's non-fault state used to be
`ed-imgok`; it is now `.ed-imgstatus.is-ok`, so a search for the old name finds only this
sentence. The bare `.below` is the one worth noting: it is the
only class in the module that had no prefix at all, and `a11y.dom.test.ts`'s
`emittedClasses` reader has to see every class in the markup, so an
unconventional name is an unhedged one.

**The dark trigger list must give every token root both spellings.** The
token block names four roots (`.tiptap-wrap`, `.sc-portal`, `.sc-pop`,
`.code-lang-menu`) and the dark branch gives all four both of the kit's
`[data-theme='dark'] X` and `X[data-theme='dark']`. `.sc-portal` needs the second
most: it is the WRAPPER, and one that sets the attribute on itself and mounts the
popup elsewhere would otherwise match the **light** block and resolve
`color-scheme: light`. `.sc-pop` is a descendant and matches either way. The
The
lesson is the one the file's first rule already states: a token declared on N roots is a
list, and a list that is not checked against the rule that reads it is a count, not a
set.

## Two selector policies coexist deliberately

Two selector policies coexist deliberately, one per file, and the difference is
load-bearing: `editor-chrome.css` wants **one class** `(0,1,0)` and lets source
order decide (it is in-flow inside the host's own card, and bare classes are
what let a host's plain rules win), while `editor-floating.css` wants a
**`.tiptap-wrap` prefix** `(0,2,0)` (those surfaces paint above host chrome, and
two of them are body-portalled, so they must stay out of the host's cascade).
**This is each file's INTENT; floating is not there yet.** Retroactive
prefixing would raise its selectors from `(0,1,0)/(0,1,1)` to
`(0,2,0)/(0,2,1)` and re-break the bare-class-wins-by-order ladder that
`editor-chrome.css`, `.code-lang-menu` and `button.ed-danger` all document — so
most of floating is still bare, and only new rules take the prefix. Each file's
header says this and points at the other; never mix them in one selector. Two
block rules inside floating are deliberately MIXED and argue themselves
selector by selector, because `display: none` in the `@media print` block is
the one declaration where being unscoped cannot leak, while the
`forced-colors` block's overrides have to match the specificity of the base
rules they are overriding. Each header states its OWN policy, and the mirror in
the other one is a pointer, not a summary: `editor-chrome.css`'s header says
"prefix with `.tiptap-wrap`", which contradicts floating's own header and leads
the next rule added there out of the host's cascade by "fixing" the
deliberately-bare selectors. Read the header of the file you are editing.

## The focus ring

**The document surface paints no focus ring; the focus ring is ONE rule for chrome controls.**
`editor-chrome.css` carries
`.tiptap-wrap :where(button, input, a):focus-visible` as the
module's single focus-ring supplier for toolbar, panel and form controls, and
`[contenteditable]` is deliberately NOT in that list: the `.tiptap` surface
paints `outline: none` in every state (`editor-prose.css`), because the caret
is the focus indication (standard for rich-text editors) and a 2px outline
around the whole document on every click reads as a border.

The suppression and the focus indication are MUTUALLY EXCLUSIVE, and that is the
fence's whole claim: an unguarded `.tiptap-wrap .tiptap { outline: none }` would win
the cascade tie against chrome and leave keyboard users with no focus indication
anywhere, while the forced-colors twin supplies one — so high-contrast users
would see a ring nobody else does. The current design removes the ring on purpose
instead: no guard is needed because there is no ring to protect in normal modes, and
forced colors keeps its own `Highlight` ring for the surface (the one
environment where a suppressed indicator is load-bearing). `a11y.dom.test.ts`
fences all three halves: the unconditional suppression, the chrome ring
without `[contenteditable]`, and the HCM ring with it.

Two scoping decisions keep that fence from crying wolf:
`\.tiptap(?![\w-])` rather than a substring test — `.tiptap-wrap` and `.tiptap-editor` both
contain it — and, on the chrome side, reading the `:where(...)` subject list
rather than "any `outline` declaration", because the module
legitimately paints several different rings (`.tiptap pre:focus-visible` uses `2px` where
every other site uses `-2px`, since `pre` is a scroll container and an outset ring would clip).

**And a DEAD subject in that list is worse than no subject.** The rule's subject list is
`:where(button, input, a)` — the module renders no `<select>`, because the language and align
pickers are both `role="menu"` surfaces. A `<select>` in the list would match NOTHING, and the
first person to add one gets the ring by accident, with nobody reviewing it. If a `<select>`
ever lands in the module, it goes back in the list WITH a deliberate decision about its ring
rather than by inheriting the list.

**The subject list and the module's own surfaces are two different claims.** The document
surface is excluded on purpose (the caret is the focus indication), while the portalled
families carry their own rings (`.code-lang-opt:focus-visible` in `editor-prose.css`,
`.sc-item:focus-visible` in `SlashCommandList.svelte`) because the chrome rule's wrap class
does not reach them. Under forced colors the document surface is INCLUDED again — a suppressed
indicator is most likely to be load-bearing in that environment — so the two blocks answer
different questions and are fenced separately; the HCM half is in
[editor-styling-motion.md](editor-styling-motion.md).
