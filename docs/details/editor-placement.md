# Editor placement

Five surfaces position themselves in fixed coordinates: the panel, the context bubble (flips at
`CONTEXT_MENU_FLIP_PX`), the tooltip (`TOOLTIP_FLIP_PX`), the code-block language menu and the
table handle bubble (`TABLE_BUBBLE_HEIGHT_PX`). Their anchoring, thresholds, gaps and alignment are
per-surface decisions and stay local; the ARITHMETIC is shared through `placement.ts`. A new
floating surface uses these primitives rather than deriving its own clamp.

The sticky toolbar and the document's height clamp are in
[editor-content-height.md](editor-content-height.md).

## The shared helpers

| Helper                                                      | Contract                                                                                                                                    |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `clampLeft` / `clampCenter`                                 | The horizontal viewport-margin clamp.                                                                                                       |
| `attachBelowOrFlipAbove`                                    | Menu-style placement: below, flipping above only when below would spill past the bottom (language menu, toolbar panels).                    |
| `flipAboveBelow`                                            | The bubble rule: above, flipping below near the top (`y` + `below`).                                                                        |
| `clampBubbleY(anchorY, below, height, viewportHeight, gap)` | Vertical clamp AFTER the flip has picked a side, since a tall bubble can overflow it. A height of 0 (unmeasured) returns the raw anchor.    |
| `bubbleFlipFor(openRect, bubbleHeight, viewportHeight?)`    | The table bubble's flip decision (`tableBubbleFlipsBelow` in `table-handles.ts`). `below` flips the transform, so the anchor `y` is stable. |
| `anchorVisibleInContainer(box, containerRect, viewport)`    | Is the anchor visible in the viewport AND the editor?                                                                                       |
| `scrollItemIntoContainer(container, item)`                  | Scroll one list to show a row.                                                                                                              |
| `getViewport()`                                             | The one place the viewport size is read.                                                                                                    |

All take plain rects and an optional viewport, so `placement.dom.test.ts` checks them without a
layout engine.

## One question, one answer

**A question the module asks more than once has one answer, and the answer is a function.**

- **A non-finite input answers with the viewport margin**, never `NaNpx`, which would hide the
  surface. `allFinite` is the shared predicate, and it covers the `gap` of
  `attachBelowOrFlipAbove` too.
- **`clampCenter` PINS a surface that cannot fit**: its left edge goes on the margin and it overflows
  to the right. Centring would overflow both edges. The non-finite case gives the same pin, since a
  bare margin read as a centre would put the left edge off screen. CSS `max-width` guards keep
  surfaces from reaching this.
- **`rectMidX` accepts either rect shape.** tiptap's `coordsAtPos` returns edges with no `width`, so
  it uses `width` when present and `right` otherwise; a `width` of 0 is honoured. A `NaN` midpoint
  would read as "the position changed" in `sameBubble` and re-render the bubble on every
  transaction.

## A collapsed caret has no box

Two `coordsAtPos` reads at one position give one zero-width point, so a surface that centres on a
selection box lands on the caret. That is right for a selection and wrong for a target that is a
whole element. The merge/split bubble anchors to a cell range's box (`cellActionTarget`) instead;
see [editor-tables.md](editor-tables.md#merge-and-split).

## The flip threshold and the epsilon

`REPOSITION_EPSILON_PX` (0.5) is the shared "this surface did not move" tolerance for the two
surfaces that re-derive their position on every scroll or resize: the tooltip and the context
bubble. It keeps an identical frame from allocating a new target. It is NOT the guard for the
per-keystroke path: `sameBubble` guards that, where a stale toggle is worse than a redundant render
([editor-performance.md](editor-performance.md#bubblerefresh)).

## `anchorVisibleInContainer`

The selection bubble stays only while its anchor is visible in BOTH the viewport and the editor: a
clipping ancestor can scroll it out of the editor while it is still on screen. A missing
`containerRect` is `false`. It applies no viewport margin, because the question is "is the anchor on
screen", not "where may a surface sit".

## `scrollItemIntoContainer`

**It never calls `scrollIntoView()`**, which scrolls every scrollable ancestor, so a keyboard step in
a floating list would move the page. A row taller than the container is aligned to its top. **The
distance is divided by the container's scale**: the slash palette opens with a scale animation, and
rects read during it are in scaled pixels while `scrollTop` is not.

## A surface is measured by its layout size

For the same reason, `layoutSize()` (`state/follow-size.ts`) reads `offsetWidth` and
`offsetHeight`, which a transform does not change. Use it for the size of anything that animates in;
a rect stays right for an anchor.

## `getViewport()` takes a fresh reading

It reads `window.visualViewport` on every call and attaches no listener (`followAnchor` listens; see
[editor-dom-seams.md](editor-dom-seams.md#the-visual-viewport)). It returns **layout-viewport
coordinates, clipped to the visual viewport's edges when smaller**, since every caller clamps numbers
from `getBoundingClientRect()` or `coordsAtPos()`. The visual box gives the edges an on-screen
keyboard or pinch zoom moves; `offsetTop` is added so the height is its bottom edge. Without a
`window` it returns `{1024, 768}`.

**The test for a usable size is POSITIVE, not finite**: a webview that has not laid out reports
`{0, 0}`, which would collapse every clamp to the margin and stop the flips. Fall back to the layout
viewport then.

## The viewport margin has a CSS twin

`VIEWPORT_MARGIN_PX` is mirrored by `--ed-viewport-margin` in `tokens.css`; gutters read it (or
`--ed-viewport-margin-lg`) rather than a `rem`, which would scale with the host's root font size.
`placement.dom.test.ts` pins the pair, and every `var()` fallback quoting it. The CSS clamps are in
[editor-styling-values.md](editor-styling-values.md#the-viewport-clamp-and-its-supports-gates).

## Constants live in one place

Timing, stacking and gap constants are named exports of `placement.ts`, not call-site literals
(`HOVER_CLOSE_GRACE_MS`, `TOOLTIP_DELAY_MS`, `PANEL_GAP_PX`, `BUBBLE_GAP_PX` and so on).
`TOOLTIP_MAX_WIDTH_PX` is the px twin of the kit's `--size-tooltip-max`, used to estimate the pill
before it renders, and a test compares the two. `COPY_FLASH_MS` belongs to `clipboard.ts`, since
this module is geometry. In CSS the `--ed-z-*` scale and the `--ed-transition-quick` pair are tokens;
the one hand-written `z-index` is the file input's in `upload-picker.ts`
([editor-upload.md](editor-upload.md#the-picker-pickimagefile)).
