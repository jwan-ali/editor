# Editor content height: the sticky toolbar and the scroll clamp

Floating-surface placement is in [editor-placement.md](editor-placement.md).

## The sticky toolbar and the document clamp

The toolbar sticks below `--ed-header-h` on `.tiptap-wrap`, the `headerHeight` prop (default `0`): an
app passes the height of its own sticky chrome. The `max-height` clamp and the readonly find bar
read the same value. `chromeHeightPx` normalises it (finite and non-negative), and each reader
applies it exactly once: `Editor.svelte` for `--ed-header-h`, while the shell is handed the raw prop.

The toolbar's measured height is published as `--ed-toolbar-h`, so wrapped rows count. The clamp also
subtracts `--ed-below-h`, page chrome below the editor, which a host sets.

`contentMaxHeight`: `undefined` keeps the clamp, `null` removes it (for hosts without docked
chrome), a string or a number of pixels sets a cap and limits the minimum height to it. Readonly has
no scroller and ignores it. Under 720px the toolbar wraps to two rows; wider, it scrolls on one row
and keeps a keyboard-focused trigger visible with `scrollLeft`, never `scrollIntoView`.

## Which cap values are refused

`resolveContentCap` (`placement.ts`) owns the interpretation and returns `{ cap, invalid }`, so the
template and the DEV warning read one decision. `invalid` always means refused (`cap` is
`undefined`, and the stylesheet's clamp stays).

The cap also feeds `min(var(--ed-doc-min-h), cap)`, so a bad value would remove BOTH limits. Refused:
a non-finite or negative number (not turned into `null`, which means "uncap"), a negative string, a
unitless non-zero string (only `0` needs no unit in CSS) and a string that is not a CSS length.
`+12px` and functions such as `calc()` pass. `isValidCssLength` is a SHAPE check, so a made-up unit
still reaches the browser and is dropped there.

## The "More below" hint

`.ed-scrollmore` says that a clamped article continues. It is the editor's, because only the editor
knows its scroller. It is read-only, `aria-hidden` and not focusable.

`createMoreBelow` (`state/more-below.svelte.ts`) owns it. **The measurement is a rAF-coalesced
`$state` write, not a `$derived`**: reading `scrollHeight` forces layout, and a derived is read in
the middle of the render pass. It measures again on a document change (`caretTick`, skipping
selection-only ticks), the container's `scroll`, its `childList`, its own box resizing, and a
descendant `load` (captured, since `load` does not bubble: a lazy image changes the height with no
other signal). Readonly and a `null` cap arm nothing. `state/more-below.svelte.dom.test.ts` pins
these rules.
