# Editor styling: stylesheet scopes and selector policies

The tokens are in [editor-styling.md](editor-styling.md); forced colors and reduced motion are in
[editor-styling-motion.md](editor-styling-motion.md). Read the scope contract at the top of
`editor-floating.css` before adding an unscoped rule.

## The four scope contracts

| File                  | Contract                                                                                                                                                                    |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tokens.css`          | The token home, and the only file that DECLARES a custom property, on the four token roots (`.tiptap-wrap`, `.sc-portal`, `.sc-pop`, `.code-lang-menu`). Styles no surface. |
| `editor-chrome.css`   | **Host override**: one class `(0,1,0)`, source order decides, so a host's plain-class rules win. Holds the `.tiptap-wrap :where(button)` reset.                             |
| `editor-prose.css`    | The document surface: `.tiptap-wrap .tiptap` and its descendants. No chrome.                                                                                                |
| `editor-floating.css` | Prefix with `.tiptap-wrap` unless the node is in a portalled family (`.sc-*`, `.code-lang-*`). Most of its rules are still bare; new rules take the prefix.                 |

**`tokens.css` is a JS-side import**, from `Editor.svelte` (before `editor.css`) and from
`SlashCommandList.svelte`. A CSS `@import` is inlined, so it would not be deduplicated: the token
block would appear twice, the second copy after the other sheets, and an equal-specificity tie would
then depend on whether the slash palette had opened.

## Two selector policies coexist deliberately

`editor-chrome.css` wants one class and lets order decide, because it is in flow inside the host's
card. `editor-floating.css` wants a `.tiptap-wrap` prefix `(0,2,0)`, because its surfaces paint above
host chrome and two are body-portalled. Floating is not there yet: prefixing old rules would break
the order that chrome, `.code-lang-menu` and `button.ed-danger` rely on. Follow the policy of the
file you are editing. Two floating blocks mix them on purpose: `@media print` uses bare selectors
(`display: none` on our own names cannot leak), and `forced-colors` takes the prefix only where it
has to outrank a `button.` rule.

## The sticky row

**The toolbar's offset is `var(--ed-header-h, 0px)`**, set from the `headerHeight` prop, so it
starts below the host's own chrome instead of sliding under it
([editor-content-height.md](editor-content-height.md)). The fence checks the token, not the
fallback. `media-queries.test.ts` also pins that `.ed-tb` and `.ed-tabhint` are the only
`position: sticky` rules in `editor-chrome.css`, so a new sticky surface is a deliberate edit.

`.ed-tb` is bare, so the narrow-screen block scopes its own subject (`.tiptap-wrap .ed-tb`).

## Utility classes are wrap-scoped

`.ed-grow` and `.ed-gap` are scoped to `.tiptap-wrap`: a bare `ed-*` utility matches host elements
too, and can shadow the host's layout classes. A new utility is scoped the same way, or given a
portalled root.

## Contextual control sizing is a token

The kit's `<Button size>` sets the height. The text buttons' minimum width is
`var(--ed-btn-min-w, var(--ed-ctl-text-min-w))`, so a container that wants a tighter pitch sets
`--ed-btn-min-w` on itself. A panel rule that out-ranked the base rule would apply everything in it
to every subject, a fixed `width` on a text button included.

## A destructive control needs a specificity of its own

`button.ed-danger` paints only `color`, which is the one signal that the control is destructive. The
icon hover rules are `(0,2,1)` and would repaint it, so the rule names
`button.ed-danger`, `button.ed-cmb.ed-danger`, `button.ed-btn--icon.ed-danger` and
`button.ed-linkcard-act.ed-danger`. The forced-colors block does the same.

## Do not write counts beside rules

No comment or doc states how many sites use a token or repeat a block. Nothing checks the number, and
the argument does not need it. The accent hover/active pair is repeated on purpose: the slash popup's
scoped sheet could not join a shared list, and the order between blocks matters.

## The popover surface has three names

`tokens.css` declares the popover surface once for `.sc-pop`, `.ed-panel` and `.ed-bubble`; only the
viewport clamp and padding differ per surface. A bubble outside that rule would miss the entrance
animation and drift in radius and colour.

`.ed-bubble--unmeasured` hides the table bubble until it is measured. It is a CLASS rather than an
inline style, so the class fences see it and `BubbleShell.dom.test.ts` can assert it.

**`.ed-panel` is the one deliberately bare floating rule** (the code-language menu is a
`.ed-panel--menu` node). It is therefore reachable from a stored link `class`, which
`safe-link.ts` drops ([editor-safe-content.md](editor-safe-content.md)). Weigh that before adding
another bare rule.

## The print block's list is the contract

`media-queries.test.ts` compares the `display: none` list for set EQUALITY, with comments stripped,
and checks that each entry is defined by a stylesheet. A containment check passes when the CSS and
the expectation omit the same selector.

## The monospace stack is one token

`--ed-font-mono` is the stack, and no rule spells it out. Use sites write
`var(--ed-font-mono, monospace)`: the generic tail cannot drift, and `placement.dom.test.ts` exempts
it by name (`GENERIC_TAIL`). The fence reads whole `font-family` declarations, since a `var()` can
wrap across lines.

## A class that EXISTS is not a class that is REACHED

A check that every class in the markup is defined cannot see a selector that never applies.
`.ed-form-row .ed-form-open` is a DESCENDANT selector because `LinkForm`'s bubble variant wraps the
anchor in `TipWrap`'s two spans; a test forbids the child combinator.

## The state classes have one spelling

State modifiers are `is-on`, `is-open`, `is-loading`, `is-ok` (an upload row that is not a fault) and
`is-below`. `ed-danger` and `ed-copy-check` are a variant and an icon swap, not states. Every class
carries a prefix.

**The dark trigger list gives every token root both spellings**, `[data-theme='dark'] X` and
`X[data-theme='dark']`. `.sc-portal` needs the second most: it is the wrapper, and may set the
attribute on itself.

## The focus ring

**One rule supplies the chrome's focus ring**:
`.tiptap-wrap :where(button, input, a):focus-visible`. `[contenteditable]` is left out on purpose:
the document surface paints `outline: none` in every state, because the caret is the focus
indication. Under forced colors the surface gets its own `Highlight` ring.
`a11y.dom.test.ts` fences all three, matching `\.tiptap(?![\w-])` and reading the `:where(...)` list.

The list names only elements the module renders: a dead `<select>` entry would give the first one
added a ring nobody reviewed. The portalled families are outside the wrap and carry their own rings
(`.code-lang-opt:focus-visible`, `.sc-item:focus-visible`). `pre` uses an inset-safe `2px` offset
where others use `-2px`, since it is a scroll container.
