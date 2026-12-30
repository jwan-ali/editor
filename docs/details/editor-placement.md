# Editor placement

Five surfaces position themselves in fixed coordinates: the panel, the context bubble (flip
threshold `CONTEXT_MENU_FLIP_PX` = 140), the tooltip (`TOOLTIP_FLIP_PX` = 70), the code-block
language menu, and the table handle bubble (flip at `TABLE_BUBBLE_HEIGHT_PX` = 210). Their
anchoring, flip thresholds, gaps and alignment are per-surface UX decisions and stay local — but
the _arithmetic_ is shared through `placement.ts`. When adding a floating surface, use these
primitives rather than re-deriving the clamp; only the per-surface thresholds and anchoring are
yours to choose.

## The shared helpers

| Helper                                                      | Contract                                                                                                                                                                                                                                                                                                              |
| ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `clampLeft` / `clampCenter`                                 | The viewport-margin clamp every surface applies horizontally. **Both of `clampCenter`'s fallback answers now agree**: a surface too wide to fit is PINNED (left edge on the margin), and the non-finite case returns that same pin instead of a bare margin. One question, one answer.                                |
| `attachBelowOrFlipAbove`                                    | Menu-style attach-below / flip-above vertical placement (the code-block language menu and the toolbar panels, which flip only when below would spill past the viewport bottom).                                                                                                                                       |
| `flipAboveBelow`                                            | The bubble rule: sit above, flip below near the top (`y` + `below`). Non-finite inputs fall back to the viewport margin instead of producing `NaNpx`.                                                                                                                                                                 |
| `clampBubbleY(anchorY, below, height, viewportHeight, gap)` | The bubble's vertical clamp, applied AFTER the flip has picked a side: a tall surface (link card + edit form) can still overflow the half it chose. Above clamps `[y - height, y]`, below clamps `[y, y + height]`; an unmeasured height (0) returns the raw anchor, so the first frame is not dragged to the margin. |
| `bubbleFlipFor(openRect, bubbleHeight, viewportHeight?)`    | The table bubble's flip decision, re-exported via `table-handles.ts` as `tableBubbleFlipsBelow`. The `openRect` / `bubbleHeight` arguments are the load-bearing part; `viewportHeight` alone does not decide it.                                                                                                      |
| `anchorVisibleInContainer(box, containerRect, viewport)`    | Viewport AND editor-container visibility — the rule that keeps a bubble from floating over chrome when a clipping ancestor scrolled the anchor away.                                                                                                                                                                  |
| `getViewport()`                                             | The single read site for the viewport.                                                                                                                                                                                                                                                                                |

`clampCenter`'s too-wide case PINS rather than centres, and the non-finite case answers with
the SAME pin. Centring a surface too wide for the viewport overflows BOTH edges equally — it
moves the overflow rather than removing it — whereas a bare margin read as a centre puts the
left edge at `margin - width / 2`, i.e. off-screen. One question, one answer; the full
argument is under §One question, one answer below.

**The too-wide branch is PINNED and the pin is fenced.** A surface wider than the viewport
cannot fit with a margin at both edges, so something has to give: `clampLeft` puts the left
edge on the margin, the round trip turns that into a centre of `margin + width / 2`, and the
rendered left edge is back on the margin — the surface hangs off the right, which is a
DECISION and not an accident, and the same one every `.ed-panel` / `.ed-bubble` surface
makes for the same input. (Centring on the viewport instead overflows BOTH edges equally:
it moves the overflow rather than removing it.) The branch is unreachable in practice — the
CSS `max-width` guards mean no surface reaches this width — and `placement.dom.test.ts` pins the
pinned value so it stays a decision rather than drifting back into an accident.

Placement math returns the viewport margin on non-finite inputs instead of `NaNpx`, and that
includes the `gap` argument of `attachBelowOrFlipAbove`.

## A collapsed caret has no box

Two `coordsAtPos` reads at the same position return one zero-width point, so any surface that
centres itself on a selection box (`translate(-50%)`, plus `rectMidX`) lands on the caret's left
edge. That is correct for a selection and wrong for a target that is a whole element. The only
whole-cell target used to be the empty merged cell's auto-opening bubble, which had its own
`cellAnchored` geometry arm; merge/split is now on demand through `TableCellHandle`, which anchors
to a cell RANGE's box (`cellActionTarget`) and places its own bubble from the handle's rect, so
`readSelectionGeometry` is the plain `coordsAtPos` pair again. See
[editor-tables.md](editor-tables.md#merge-and-split).

All placement helpers take plain rects and an optional `viewport` arg, so `placement.dom.test.ts`
pins the math without a layout engine. `rectMidX` / `rectMidY` are the midpoint arithmetic
`clampCenter` exists to clamp, and they accept **either** rect shape because the module genuinely
passes two. That is why `clampLeft` and `clampCenter` are not a single function: six copies of
`left + width / 2` spanned two shapes of input, and unifying them put a `NaN` on the path that
passes tiptap's edge-only `coordsAtPos`.

## One question, one answer

The arithmetic in `placement.ts` follows one rule, and the rule is about QUESTIONS
rather than about numbers: **a question the module asks more than once has one
answer, and the answer is a function.**

**A non-finite input has ONE answer: the viewport margin.** `allFinite` is the
shared predicate behind every guard, and the fallbacks it protects are genuinely
per-surface — a margin, a centre point, a flip, the layout viewport — so each
surface keeps its own. What cannot stay per-surface is the shape of the
question: "are all of these finite?" is one question, so it is one function. It is
named `allFinite` rather than `isFinite` so a call site cannot be misread as the
single-argument builtin it shadows, and it is spread rather than fixed-arity
because the guards genuinely differ in how many operands they check.

**`NaNpx` is the outcome the whole module promises it cannot produce.** A
non-finite `gap` in `attachBelowOrFlipAbove` makes `Math.max(margin, NaN)`
evaluate to `NaN`, which renders as `top: NaNpx` and silently hides the surface.
So the `gap` is finite-checked alongside the rect and the viewport.

**`clampCenter` answers the non-finite case with the SAME pin as the too-wide
case.** A bare margin read as a CENTRE puts the left edge at `margin - width / 2`
— off-screen — so a bare margin and a pin are two DIFFERENT answers to "I cannot
measure this". One question, one answer: both are the pin. The exception is
`width` itself, which is the only term whose non-finite value changes the ANSWER
rather than the pin: without it the round trip computes `margin + NaN / 2`, which
is not a position at all. `centerX` and `viewportWidth` are deliberately NOT
guarded separately — they are coupled by a REPEATED condition rather than by the
single `clampLeft` call, so guarding them would make a change to `clampLeft`'s
fallback silently change this guard too.

**`rectMidX` accepts EITHER rect shape, and the shapes are not the same
question.** `left + width / 2` and `(left + right) / 2` agree whenever
`right === left + width`, so for every `DOMRect` the choice is a tidiness
matter. It is NOT the same number for a rect carrying only the edges, and
`placeAtSelectionGeometry` builds its geometry from tiptap's `coordsAtPos`, whose
`{ top, bottom, left, right }` has no `width`. Written as `left + width / 2` there
it produced `NaN` — which `sameContextMenu`'s `x` comparison read as "the
position changed", so a no-op transaction replaced the whole context target and
re-rendered the bubble.

So `rectMidX` takes either edge pair and derives the missing half: `width` when
it is there, `right` when it is not. `Number.isFinite` rather than a truthiness
test, so `width: 0` is honoured as the rect's real (degenerate) width — a
zero-width rect and a rect with no width are different things, and only the
second is missing data. A rect with only a left edge has that edge as its
midpoint, which keeps the position comparable with the previous frame's.

`rectMidX` is deliberately NOT defensive about a non-finite RESULT: a `NaN`
midpoint passed to `clampCenter` already collapses to the margin by that
function's own contract, so a guard here would be a second answer to a question
the caller has already delegated.

## The flip threshold and the epsilon

**The flip thresholds are per-surface UX decisions and stay local** —
`CONTEXT_MENU_FLIP_PX` (140) for the context bubble, `TOOLTIP_FLIP_PX` (70) for
the tooltip, `TABLE_BUBBLE_HEIGHT_PX` (210) for the table-handle bubble. What is
shared is the ARITHMETIC of a flip, not the number at which a surface flips.

`bubbleFlipFor(openRect, bubbleHeight, viewportHeight?)` is that arithmetic. The
`openRect` and `bubbleHeight` arguments are the load-bearing part: `viewportHeight`
alone does not decide it, and the default parameter reads `getViewport()`, so the
table bubble inherits the same viewport read as every other surface. `below`
flips the bubble's transform rather than recomputing `y`, so the anchor `y` stays
stable.

**The epsilon is shared, because the QUESTION is shared.** `REPOSITION_EPSILON_PX`
(0.5) is the sub-pixel tolerance for "this surface did not actually move", and it
covers both floating targets that re-derive their position on every scroll/resize
frame — the tooltip's re-clamp and the context bubble's reposition. Both hold the
surface in a single replace-whole signal, so a frame that recomputes the same
coordinates would otherwise allocate a new object and invalidate everything
derived from it for a difference nobody can see. Half a pixel is the natural
threshold: it is the coarsest movement the compositor still rounds away.

The epsilon is NOT the guard for the per-keystroke path, and the two are easy to
confuse. `sameContextMenu` guards `refreshContextMenu`, where the content is the
SELECTION and a stale toggle is worse than a redundant re-render. The epsilon
guards a reposition, where only a sub-pixel MOVE is suppressed. See
[editor-focus.md](editor-focus.md) for that argument in full.

## `anchorVisibleInContainer`

`anchorVisibleInContainer(box, containerRect, viewport)` is the selection
bubble's reposition rule: keep the bubble attached only while the anchor is
visible in BOTH the viewport AND the editor container. The viewport check alone
is insufficient, because a clipping ancestor can scroll the anchor out of the
editor's own box while it is still on screen — and a bubble that floats over
the editor's chrome is worse than no bubble at all.

The container check lives here so it cannot drift between surfaces. A missing
`containerRect` answers `false`: with no container there is nothing to be
visible inside, and the honest answer to "is this attached?" is no.

**No viewport margin, deliberately.** Every other predicate and clamp in
`placement.ts` keeps `VIEWPORT_MARGIN_PX` from the edge, but this one answers a
different question: "is the anchor still on screen", not "where may a surface
sit". Reserving the margin here would detach the bubble while its anchor was
still seven pixels inside the viewport — the bubble would close on a selection
the user can plainly see, which is the failure this rule exists to prevent,
inverted.

## `scrollItemIntoContainer`

`scrollItemIntoContainer(container, item)` scrolls a floating list just far
enough to bring the active row fully into view, and reports whether it had to.

**It never calls `scrollIntoView()`.** That scrolls EVERY scrollable ancestor, so
a keyboard step through a floating row would also yank the page — and, on a host
page, whatever else scrolls. Both floating row lists (the slash palette and the
code-language menu) need "keep the active row visible WITHOUT moving the page".

The rect form is the one that works when the container is not the row's offset
parent, and it costs the two rects a caller already had. A row TALLER than the
container is aligned to the container's TOP rather than its bottom: bottom
aligning would scroll the row's beginning — where the user's eye is — out of view.

**The distance is divided by the container's scale.** The slash palette opens with a scale animation,
and rects read during it are in scaled pixels while `scrollTop` is not. Pressing End at once left the
last row clipped by up to 6px, and nothing scrolled again when the animation ended.

## A surface is measured by its layout size

Panels, bubbles and the language menu open with a scale animation, and a rect read during it is up
to a few percent too small. A surface clamped or flipped by that size ended up a few pixels off, and
the language menu jumped on the first scroll. `layoutSize()` (`state/follow-size.ts`) reads
`offsetWidth` and `offsetHeight`, which a transform does not change. Use it for the size of anything
that animates in; a rect stays right for an anchor.

## `getViewport()` takes a fresh reading, and its preference test is POSITIVE

A stale width would clamp a surface against a viewport that no longer exists, so `getViewport()`
reads `window.visualViewport` on every call by design and attaches no listener. It reports
**layout-viewport coordinates, clipped to the visual viewport when that is smaller**, and returns
`{1024, 768}` when there is no `window` (an injection seam for tests and SSR).

**Why clipped rather than returned verbatim.** Every caller clamps a number from
`getBoundingClientRect()` or `coordsAtPos()`, and those live in layout-viewport space.
`visualViewport.width`/`height` are the visual box's own size, positioned at
`visualViewport.offsetLeft`/`offsetTop` _inside_ that space — so returning them answered a
different question than the clamps ask, and a pinch-zoomed or keyboard-panned viewport put every
surface on the wrong edge. What the visual viewport is still the right source for is its EDGES:
the on-screen keyboard shrinks it without changing `innerHeight`, and a magnified viewport is
narrower than the layout one. `Math.min` takes that edge and keeps the origin at `(0, 0)`, the side
that is visible in both spaces; `offsetTop` is added back so the height is the visual viewport's
BOTTOM edge rather than its size.

**The preference test is POSITIVE, not finite, and it has to be.** A webview that has not laid out
yet reports `visualViewport` as `{0, 0}`, and `Number.isFinite(0)` is `true` — so a finite-only
check TAKES it, and every clamp in this module reads a smaller viewport as "the surface does not
fit". For a 0-sized one that means "it fits nowhere": `clampLeft` collapses to the 8 px margin,
`clampCenter` to `margin + width/2`, `attachBelowOrFlipAbove` puts the panel at the top of the
screen, and `bubbleFlipFor` (whose `viewportHeight` DEFAULT parameter reads this function) stops
flipping. Five surfaces, one bad read, and it only happens on the platform the desktop app ships as.
The layout viewport is the honest fallback until the visual one exists, so the test table pins `0`,
a mixed `{390, 0}`, and the negative values a pinch-zoom collapse can produce — alongside the
`NaN`/`Infinity` case the check was originally written for.

`placement.ts` is the one file outside the `captureVisualViewport` seam still reading
`window.visualViewport` directly. See
[editor-focus.md](editor-focus.md) (`listenOnVisualViewport`) for why every other site goes
through the seam instead.

## The viewport margin has a CSS twin, and both are fenced

`VIEWPORT_MARGIN_PX` in `placement.ts` has a CSS twin (`--ed-viewport-margin` in `tokens.css`)
for the panel and bubble clamps, and `placement.dom.test.ts` pins the two so they cannot drift. Every
viewport gutter in the CSS reads that token (or the wider `--ed-viewport-margin-lg`) rather than
restating `1rem`/`2rem` — `rem` also scaled with the host's root font-size, which is the whole
reason the token is not a literal.

Every viewport clamp is a `--ed-clamp-*-vw` / `--ed-clamp-*-dvw` token pair declared in
`tokens.css`, so a surface cannot exceed the _visual_ viewport on a phone with browser chrome
collapsed. No use site spells `100vw` literally any more, and `media-queries.test.ts` pins the
pairing against the tokens.

**The slash popup was the one stylesheet outside both fences**: a Svelte-scoped `<style>` in
`SlashCommandList.svelte` that neither `placement.dom.test.ts` (reads `tokens.css`) nor
`media-queries.test.ts` (reads all four stylesheets) saw, carrying
`var(--ed-viewport-margin, 8px)` four times. It now declares the token once on `.sc-pop`
(`--ed-sc-gutter`) and references it in the four clamps. `placement.dom.test.ts` walks every
`.css`/`.svelte` in the module asserting each `var(--ed-viewport-margin, Npx)` fallback quotes
`VIEWPORT_MARGIN_PX` — the token NAME cannot rot, the fallback literal can, and that is the half
a hand-written list per site leaves unwatched.

## Constants live in one place

Timing and stacking constants (`HOVER_CLOSE_GRACE_MS`, `TOOLTIP_DELAY_MS`,
`TOUCH_FOCUS_QUIET_MS`, `SLASH_POPUP_Z_INDEX`) are named exports, not scattered literals, as are
the surface gaps and tooltip width-estimate weights (`PANEL_GAP_PX`, `BUBBLE_GAP_PX`,
`TABLE_BUBBLE_OFFSET_PX`, `TOOLTIP_GAP_PX`, `TOOLTIP_MAX_WIDTH_PX`). `TOOLTIP_MAX_WIDTH_PX`
is the px twin of the kit's `--size-tooltip-max`, which caps the pill itself; it is used in the
estimate made before the pill renders, and `placement.dom.test.ts` compares the two. `COPY_FLASH_MS` is
deliberately NOT here — it is a copy-UI duration owned by `clipboard.ts`, and this module is
geometry. Gap
parameters are plain `number` (the old `AnchorGap` alias implied a branded type it never was and
is removed). Every gap is one of those named exports, not a call-site literal.

The same rule covers CSS: the `--ed-transition-quick` pair in `tokens.css` is the single home for
the `background-color`/`color` fade, so no rule restates those two properties (a rule that also
fades something else keeps it explicit alongside the token), and the whole `--ed-z-*` scale is a
token — including `--ed-z-preview` for the table band overlay, which was the one hard-coded
`z-index` in the module. The remaining hard-coded value is the transient file-picker input's
top-layer `z-index` in `upload.ts`; see [editor-upload.md](editor-upload.md#the-picker-pickimagefile)
for why it cannot be a token.

The type and spacing scale is tokenized: radius, duration, shadow, transition and z-index always
had a home in `tokens.css`; the type scale did not, and `font-size: 0.75rem` was written out 14
times, `0.875rem` 8, `gap: 0.375rem` 8, `font-weight: 500` 7 and `line-height: 1rem` 7, across
three files. The sharpest of them is the argument for the whole change: **the module already
shipped a class whose entire job was to name `0.375rem` — `.ed-gap` — and six rules restated the
literal anyway**, so the value had two homes and the class was the one nobody used.

Five tokens (`--ed-fs-xs`, `--ed-fs-sm`, `--ed-lh-sm`, `--ed-fw-medium`, `--ed-gap`) now cover 48
sites, all inside the module and all with the four token scopes in their ancestry, so they carry no
fallback. `--ed-tgrid-size` is the one that DOES carry a fallback, because it is read on a surface
a host can mount outside the wrap.

## The sticky toolbar and the document clamp

The toolbar sticks via `--ed-header-h` on `.tiptap-wrap` (the `headerHeight` prop, default `0` —
WebLARS passes the stacked sticky sum: `112` on edit pages (NavHeader 56 + form bar 56) and `56` on
the view page). The same value is shared with the editor's `max-height` clamp and the panel's
readonly find-bar positioning, so the shell opts once and cannot drift. `chromeHeightPx` is the one
normalization (finite and non-negative), and each reader applies it exactly ONCE: `Editor.svelte`
clamps it for `--ed-header-h`, and the shell is handed the RAW prop so the panel's sticky offset
and the readonly find clamp normalize it themselves. Handing the shell the already-clamped value
applied one clamp twice, which is idempotent today and would not be if the clamp ever learned a
rule (a minimum, a unit conversion) rather than a refusal.

The toolbar's measured height is published as `--ed-toolbar-h` with a `ResizeObserver`, so
wrapped/mobile rows are included in the clamp. The clamp also reads `--ed-below-h` (page chrome
below the editor card; WebLARS sets it on the form's editor card). A ported host passes its own
chrome heights; the editor no longer hard-codes `h-14` / `top: 3.5rem` / `calc(100vh - 8rem)`.

The `contentMaxHeight` prop configures the clamp: `undefined` (default) keeps it, `null` uncaps the
scroller (`max-height: none`, for hosts without docked chrome), a string sets an explicit cap and
caps the minimum height to the same value. Readonly has no scroller and ignores it. Under 720px the
toolbar wraps to two rows (separators hide) instead of horizontal-scrolling; desktop keeps the
single-row scroller, and a keyboard-focused trigger is kept in view with `scrollLeft`
math on the bar — never `scrollIntoView`, for the reason the helper below gives.

**The `.ed-scrollmore` hint is the module's to own.** The editor caps its own scroller to the space
under the sticky chrome, so a long article is scrollable inside a box that looks like it ends — and
on a page with no other cue, "the article stops here" is a real reading. The clamp is
`contentMaxHeight`, a prop this editor interprets, and a host that rendered the fade itself would
have to re-derive the same "is there more below" question against a scroller it does not know the
height of. A host that UNCAPS the scroller (`contentMaxHeight={null}`) gets neither the measure nor
its observers: with no clamp the container cannot scroll, so the answer is structurally `false`. The hint is read-only (it never writes to the scroller, so it cannot fight the find
bar's `scrollToCurrentMatch` or a user dragging the scrollbar), `aria-hidden` because it is a
VISUAL affordance, and not focusable because it is an indicator rather than a control. jsdom
reports every dimension as 0, which is why the guard is `> 1` rather than `> 0`.

**The hint is `createMoreBelow` (`state/more-below.svelte.ts`), not `Editor.svelte`'s script.** The
store owns the boolean, the frame, the doc-node memo and both effects; the component hands it
getters for the container, readiness, mode, cap, the caret tick and the doc, and reads `visible`.
`state/more-below.svelte.dom.test.ts` pins the rules a mounted editor cannot reach (jsdom measures 0):
a caret-only tick reads no layout, a burst is one measure per frame, view mode and a null cap arm
nothing, and a retry or a swapped container drops its queued frame.

**The measurement is a rAF-coalesced `$state` write, not a `$derived`.** It used to be a derived
over three invalidation edges, and the shape was wrong for one reason: `scrollHeight`,
`clientHeight` and `scrollTop` force a layout flush, and a `$derived` is read _during_ the render
pass — so the flush landed mid-frame, after ProseMirror had written and before the rest of the
chrome had finished rendering, once per keystroke (`caretTick` bumps on every coalesced
transaction). The measure now runs on the frame after the writes have settled, at most once per
frame (`state/raf-coalesce.ts`), and writes a plain boolean the template reads without touching
layout. The five "re-measure" edges are a document-changing `caretTick` bump
(selection-only ticks keep `state.doc` identical), the container's `scroll`, its `childList`,
its own box resizing, and a DESCENDANT `load` — a lazily decoded image changes `scrollHeight`
without mutating a node (its `src` was already there), resizing the clamped container, or
dispatching a transaction, so none of the other four fires. `load` does not bubble, which is why
that listener is capture-phase on the container.

`contentMaxHeight` also accepts a NUMBER, read as pixels. The reason is the same silent-drop failure
the DEV guard reports for an unparseable string: `style:max-height={12}` emits `max-height: 12`,
the browser discards the declaration, and the stylesheet's own clamp applies — the host gets a cap
it did not ask for with nothing in the console. `resolveContentCap` (`placement.ts`) owns the whole
interpretation and returns `{ cap, invalid }`, so the template and the DEV guard read ONE decision
rather than the guard re-deriving it. `invalid: true` always means REFUSED (`cap` is `undefined`),
so the flag cannot describe a value the template still emits.

**A value the property cannot use is REFUSED, not emitted, and a negative cap is why.** `max-height`
is non-negative, and a negative cap is worse than a dropped declaration: the same value feeds the
template's `min(var(--ed-doc-min-h), …)` floor, so one bad prop removed BOTH limits. Measured in
Chrome rather than assumed: `max-height: -12px` computes to `none` (declaration dropped) and
`min-height: min(400px, -12px)` computes to `0px` — the document's minimum height, gone. So a
non-finite number (`NaN` from a host's `height - 100` against an undefined `height`), a negative
number and a bare negative string (`'-12px'`) all resolve to `undefined`, which keeps the
stylesheet's clamp in force and makes the DEV warning fire; the old code turned a non-finite number
into `null`, which is the prop's "uncap me" value, so `NaN` silently REMOVED the clamp instead.
Two shapes are still passed through on purpose: `+12px` is a valid length, and a function form's
sign is the browser's to clamp (`calc(-12px)` computes to `0px`). `isValidCssLength` keeps accepting
`-1px` because it answers the different question "is this a CSS length at all" — margins take one.

**A unitless non-zero string is refused for the same reason, and `'0'` is the one exception.**
`'12'` is a legal unitless NUMBER, so the shape check accepts it — but `max-height: 12` is not a
length and is dropped, and `min(var(--ed-doc-min-h), 12)` is invalid at computed-value time, so the
floor collapses too: one bad prop, both limits gone, and the DEV guard stayed silent because the
shape check had said the value was readable. Only zero may be written without a unit in CSS, so
`'0'` and `'0.0'` still pass through.

**A string the shape check cannot read is refused for the same reason, not passed through.** This
was the last arm of the same failure: `'60 vh'`, `'red'` or an unbalanced `calc(` was emitted (with
`invalid: true`, so the DEV guard complained) into the same `min(var(--ed-doc-min-h), …)` floor —
the cap was dropped by the browser AND the floor collapsed, which is exactly the double loss the
negative arm was fixed for. The residue is stated rather than claimed away: `isValidCssLength` is a
SHAPE check, so `'60quidnicks'` still reaches the browser and is still dropped there, and it can
still poison the floor. Closing that needs the cap and the floor to be two properties rather than
one `min()`; until then the value is unrepresentable only for the shapes this side can prove are
unreadable. See `resolveContentCap`'s docstring.

## Media queries are fenced textually

jsdom evaluates no media queries, so `media-queries.test.ts` asserts the EXISTENCE of a block and
its selector list rather than its rendering. It reads all four module stylesheets —
`editor-chrome.css`, `editor-prose.css`, `editor-floating.css` and `tokens.css` — snapshots every
`@media` in every one of them (seven in all) so a block that MOVES between files is reported, and
asserts the `100dvw` twin of every `100vw` guard.

**This catches deletion and selector-list regression, not rendering.** A behavioural test cannot
tell you that 14 overlapping swatches collapsed into one blob under forced colors, which is a real
regression that was found by reading CSS.

### The four blocks the fence pins, and what each one owes

**`forced-colors` (`editor-floating.css`) covers the swatches, the cells, the find decorations, the
tooltip and the panels.** The subjects are `button.ed-sw`, `button.ed-tcell`,
`find-and-replace-result`, `.ed-tip`, `.ed-panel` and `.ed-bubble`, plus the portalled slash popup
(`.sc-pop`, `.sc-item:hover`, `.sc-item:focus-visible`, `.sc-item.is-on`) and the table band preview
(`.tbl-preview`).

Two things the mode does not give for free, and the block states both. A swatch's `background-color`
is forced to `Canvas` and its separation ring is a `box-shadow`, which forced-colors does not paint
— so the swatch opts out (`forced-color-adjust: none`, its colour _is_ the content) and re-expresses
the ring as a border, which paints. **That opt-out is the regression the block exists for: without
it 14 overlapping swatches collapsed into one blob and a core feature became unusable.** And because
the whole editor expresses hover as a background+color pair and **both** are forced, the block
carries a shared `:hover` outline rather than only `.is-on`. `forced-color-adjust` inherits, so the
tooltip's `kbd` chip needs its own `auto` re-declaration or it inherits the pill's opt-out and
vanishes into it.

**`@media print` hides every piece of editor chrome, so only the document prints.** The list IS the
contract — the toolbar, the table handles and band preview, the bubbles, the panels, the tooltip, the
portalled popup families, the image status row, the chunk-load failure row, the skeleton and the
"more below" hint — and the fence compares it for EQUALITY against the selectors the rule actually
names, because a containment check passes when the CSS and the expectation omit the same selector.
The document itself (`.tiptap`) prints normally, and the block un-caps the editor's scroll clamp,
keeps code blocks, tables and images intact, and forces the paper ink tokens.

**`@media (pointer: coarse)` enlarges the touch targets.** The grid cells, the swatches, the table
handles, the find toggles, the task checkboxes and the sub-24px chrome all move to the TOUCH pitch,
and the block reads `--ed-target-touch` / `--ed-ctl-panel` rather than restating the desktop
values: a rule that repeats the base pitch changes nothing under a coarse pointer. The block is
split in two, and that is a SCOPE split rather than a duplicate — the first is wrap-scoped and the
second carries the body-portalled `.code-lang-opt`, which no wrap-scoped rule can reach.

**`@media (max-width: 720px)` (`editor-chrome.css`) wraps the toolbar** instead of horizontal
scrolling, so every control stays visible without a scrollbar gesture, and the group separators hide
so a wrapped row never starts with a dangling rule.

### The 720px block is scoped, and the scope is load-bearing

**Every selector in the block carries the `.tiptap-wrap` prefix**, and the fence reads the selectors
rather than a substring, so a second unscoped rule in the same block is caught rather than hidden
behind the one that happens to be scoped.

**The classes it touches are shared, and three surfaces that render them never wrap.**
`ContextBubble` (the danger group AND the whole table section), `TableHandles` and `FindPanel` all
render `.ed-sep`, so an unscoped edit to this block reaches three surfaces whose rows are single
lines by design — the separators disappear from a bubble that was never going to wrap. The separator
rule is safe by DESCENDANT (`.ed-tb .ed-sep` cannot reach another surface's separators); the SUBJECT
is what is not, because a bare `.ed-tb` matches any element carrying the class, in a host's page as
much as in the editor.

### The two blocks the fence only snapshots

`@media (max-width: 380px)` in `editor-floating.css` stacks the find bar's rows rather than
squeezing one line, and `@media (prefers-reduced-motion: reduce)` in `tokens.css` collapses
durations to `0.01ms` so `transitionend` still fires. Both are in the snapshot, without a selector
list of their own.
