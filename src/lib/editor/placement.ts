// Shared viewport math for the editor's floating surfaces — the clamp /
// flip / gap arithmetic. Deliberately a primitive, not a positioning engine:
// each surface keeps its own anchoring and thresholds (they are per-surface UX
// decisions — see docs/editor.md); only the arithmetic below is shared. All
// functions take plain rects so tests need no layout engine.

/** Horizontal margin every floating surface keeps from the viewport edge.
 * Single source of truth for the same number in CSS: `--ed-viewport-margin`
 * in `tokens.css` — keep the two in sync (pinned by `placement.dom.test.ts`). */
export const VIEWPORT_MARGIN_PX = 8;

/**
 * "Are all of these finite?", for the placement guards below.
 *
 * The FALLBACKS are genuinely per-surface — a margin, a centre point, a flip,
 * the layout viewport — and they stayed separate. The predicate is one
 * question, so it is one function.
 *
 * Named `allFinite` rather than `isFinite` so a call site cannot be misread as
 * the single-argument builtin it shadows, and it is spread rather than a
 * fixed-arity function because the guards genuinely differ in how many operands
 * they check.
 */
const allFinite = (...values: number[]): boolean => values.every(Number.isFinite);

/**
 * Clamp a horizontally-anchored left coordinate into the viewport.
 * `left` is the unclamped anchor x (panel's left edge / menu's right edge).
 * When the surface is wider than the viewport the CSS `max-width` shrink
 * (see .ed-panel) is the real guard — here we pin to the margin so the math
 * never returns a negative or NaN coordinate. Non-finite inputs fall back to
 * the margin instead of producing `NaNpx` (which would hide the surface).
 */
export function clampLeft(left: number, width: number, viewportWidth: number): number {
  if (!allFinite(left, width, viewportWidth)) {
    return VIEWPORT_MARGIN_PX;
  }
  if (width + VIEWPORT_MARGIN_PX * 2 >= viewportWidth) return VIEWPORT_MARGIN_PX;
  return Math.max(VIEWPORT_MARGIN_PX, Math.min(left, viewportWidth - width - VIEWPORT_MARGIN_PX));
}

/**
 * The horizontal midpoint of a rect — the anchor every centred floating surface
 * hangs from, and the input `clampCenter` exists to clamp.
 *
 * It accepts EITHER rect shape: `width` when it is there, `right` when it is
 * not, because the two spellings agree only for a complete rect, and
 * `placeAtSelectionGeometry` builds its geometry from tiptap's edge-only
 * `coordsAtPos`. `Number.isFinite` rather than a truthiness test, so `width: 0`
 * is honoured as the rect's real width.
 *
 * See docs/details/editor-placement.md §One question, one answer.
 */
export function rectMidX(rect: { left: number; width?: number; right?: number }): number {
  if (!Number.isFinite(rect.left)) return 0;
  if (Number.isFinite(rect.width)) return rect.left + (rect.width as number) / 2;
  // The edge pair, with `right` absent meaning the rect has only a left edge —
  // which is the degenerate case, and its midpoint is that edge. Falling back to
  // `left` rather than `NaN` keeps a position comparable with the previous
  // frame's, which is what `sameContextMenu` depends on.
  const right = rect.right;
  return Number.isFinite(right) ? (rect.left + (right as number)) / 2 : rect.left;
}

/**
 * The vertical midpoint of a range's two edges — see {@link rectMidX}.
 *
 * **The finite guard is load-bearing, and it is the same one every other
 * geometry helper here carries.** `clampLeft`, `clampCenter`,
 * `attachBelowOrFlipAbove`, `flipAboveBelow` and `bubbleFlipFor` all funnel
 * through `allFinite`, because the module's promise is that it cannot produce
 * a `NaNpx` coordinate. This one did not: a non-finite edge produced `NaN`,
 * which is exactly the outcome the promise forbids — and `NaN` compares false
 * against every bound, so it also defeated the clamps downstream.
 *
 * A non-finite edge answers with the OTHER edge, which is the degenerate case
 * the pair describes: a rect with only a top edge has its midpoint at that
 * edge.
 */
export function rectMidY(top: number, bottom: number): number {
  if (!Number.isFinite(top)) return Number.isFinite(bottom) ? bottom : 0;
  if (!Number.isFinite(bottom)) return top;
  return top + (bottom - top) / 2;
}

/**
 * The CENTER x for a surface positioned by its midpoint (the tooltip, the
 * selection bubble, the table-handle bubble: all three render the anchor
 * centered via `translate(-50%)`).
 *
 * A `clampLeft` round-trip in one expression, rather than the four call sites
 * across three files, so every surface gets the same answer for the same inputs.
 *
 * The too-wide case PINS rather than centres, and the non-finite case answers
 * with that same pin rather than a bare margin. See
 * docs/details/editor-placement.md §One question, one answer.
 */
export function clampCenter(centerX: number, width: number, viewportWidth: number): number {
  // ONLY `width` is load-bearing, and the other two terms were not carrying
  // their weight:
  //
  //   - `centerX` non-finite: `clampLeft(NaN, …)` returns the MARGIN, and the
  //     round trip then yields `margin + width / 2` — a DIFFERENT number from the
  //     `margin` this guard returns, for every non-zero width.
  //   - `viewportWidth` non-finite: `clampLeft(…, NaN)` likewise returns the
  //     margin, same round trip, same difference.
  //   - `width` non-finite: without the guard the round trip computes
  //     `margin + NaN / 2` = `NaN`, which is not a position at all.
  //
  // So the first two are NOT parity with the guard, and they are not meant to
  // be: pinning the LEFT edge to the margin is the correct degradation for a
  // surface too wide to place, and it is the same left-edge pin the too-wide
  // branch of `clampLeft` produces. `width` is the only term whose non-finite
  // value changes the ANSWER rather than the pin.
  //
  // The reason the other two are dropped is not parity — it is that they were
  // coupled by a REPEATED condition rather than by the single `clampLeft` call
  // the note above credits, so changing `clampLeft`'s fallback would have
  // silently changed this guard too. Narrowing it to the term that decides the
  // answer removes the coupling; it does not change what the function does in
  // either case.
  if (!allFinite(width)) return VIEWPORT_MARGIN_PX;
  return clampLeft(centerX - width / 2, width, viewportWidth) + width / 2;
}

/**
 * Vertical attach/flip decision shared by the menu-style surfaces:
 * prefer below the anchor at `gap`; flip above when the surface would spill
 * past the viewport bottom (keeping the same margin). Returns the top
 * coordinate. `gap` is finite-checked alongside the rect and the viewport:
 * a non-finite gap produces `rect.bottom + NaN` on the first line, and
 * `Math.max(margin, NaN)` is `NaN` — which renders as `top: NaNpx` and
 * silently hides the surface, the one outcome every helper here promises it
 * cannot produce.
 */
export function attachBelowOrFlipAbove(
  rect: { top: number; bottom: number },
  height: number,
  viewportHeight: number,
  gap: number,
): number {
  if (!allFinite(rect.top, rect.bottom, height, viewportHeight, gap)) {
    return VIEWPORT_MARGIN_PX;
  }
  const below = rect.bottom + gap;
  if (below + height <= viewportHeight - VIEWPORT_MARGIN_PX) return below;
  return Math.max(VIEWPORT_MARGIN_PX, rect.top - height - gap);
}

/**
 * The selection/context bubble's rule: sit above the anchor, flip below when
 * the anchor is nearer the top than `flip` px. `y` is the bubble's bottom
 * edge (above) or top edge (below) — the template subtracts the bubble's own
 * height for the `below` case via CSS transform. Non-finite inputs fall back
 * to the viewport margin (same contract as clampLeft/attachBelowOrFlipAbove)
 * instead of producing `NaNpx`, which would hide the surface.
 */
export function flipAboveBelow(
  rect: { top: number; bottom: number },
  flip: number,
): { y: number; below: boolean } {
  if (!allFinite(rect.top, rect.bottom, flip)) {
    return { y: VIEWPORT_MARGIN_PX, below: false };
  }
  const below = rect.top < flip;
  return { y: below ? rect.bottom : rect.top, below };
}

/**
 * The selection bubble's VERTICAL clamp, applied after the flip has decided a
 * side: a tall surface (the link card plus its edit form) can still overflow
 * the viewport even when `flipAboveBelow` picked the roomier half.
 *
 * `anchorY` is the anchor's `top` (below) or `bottom` (above) — the same edge
 * the flip returned — and `gap` is the space the pill keeps from it. Above
 * occupies `[y - height, y]` and below `[y, y + height]`, so each branch clamps
 * the edge that can leave the viewport. `height` is capped at the space a
 * full-viewport pill would have, so a bubble taller than the viewport lands in
 * the top margin instead of oscillating between the two bounds.
 *
 * Non-finite inputs return the margin rather than `NaN`: the same contract as
 * every other clamp here, and the reason it lives here instead of in the
 * component — `ContextBubble` was the last surface computing its own Y, and
 * placement math in a view is math no test in this file can see.
 */
export function clampBubbleY(
  anchorY: number,
  below: boolean,
  height: number,
  viewportHeight: number,
  gap: number,
  margin: number = VIEWPORT_MARGIN_PX,
): number {
  // `margin` is part of the guard AND part of the answer: a host that passed a
  // custom margin got `VIEWPORT_MARGIN_PX` from this branch while every finite
  // frame honoured its own number, so one unusable frame moved the bubble by
  // the difference. The module default answers only when the margin is itself
  // unusable — the one case where honouring it would produce `NaNpx`.
  if (!allFinite(anchorY, height, viewportHeight, gap, margin)) {
    return allFinite(margin) ? margin : VIEWPORT_MARGIN_PX;
  }
  const raw = anchorY + (below ? gap : -gap);
  // Unmeasured (first frame, jsdom): the raw anchor is what the caller wants,
  // and clamping against a 0-height pill would drag it to the margin.
  if (height <= 0) return raw;
  const available = Math.max(0, viewportHeight - margin * 2);
  const h = Math.min(height, available);
  if (below) {
    return Math.min(Math.max(raw, margin), Math.max(margin, viewportHeight - h - margin));
  }
  return Math.min(Math.max(raw, margin + h), viewportHeight - margin);
}

/** The viewport `getViewport` reports when there is no `window` (SSR, and any
 * test that has not stubbed one). A conventional desktop viewport, and only a
 * fallback: no surface positions during SSR, so the numbers exist to keep the
 * math finite — which is the property callers actually depend on, and which
 * the non-finite branches above and below are there to guarantee. */
const SSR_VIEWPORT_FALLBACK = { width: 1024, height: 768 } as const;

/** A dimension a viewport can be positioned against. `0` and negatives are
 * rejected alongside `NaN`/`Infinity`: all four describe a viewport that is not
 * measurable yet, and every clamp in this module treats a smaller viewport as
 * "the surface does not fit", which for a 0-sized one means "it fits nowhere" —
 * see the `getViewport` note. */
function isUsableViewportSize(size: number): boolean {
  return Number.isFinite(size) && size > 0;
}

/**
 * Viewport snapshot — single read site for placement math (injection seam for tests).
 *
 * **LAYOUT-VIEWPORT COORDINATES, clipped to the visual viewport when it is
 * smaller.** Every caller clamps a number it got from
 * `getBoundingClientRect()` or tiptap's `coordsAtPos()`, and those are layout
 * -viewport coordinates. `visualViewport.width/height` are their own box's
 * size, sitting at `visualViewport.offsetLeft/offsetTop` INSIDE the layout
 * viewport — so returning them verbatim answered a different question than the
 * one the clamps ask, and a pinch-zoomed or keyboard-panned visual viewport put
 * every surface on the wrong edge.
 *
 * What the visual viewport is still the right source for is its EDGES: the
 * on-screen keyboard shrinks the visible height without changing `innerHeight`
 * on most mobile engines, and a magnified viewport is narrower than the layout
 * one. `Math.min` takes that edge and keeps the origin at `(0, 0)`, which is
 * the conservative side — a surface clamped into the smaller box is visible in
 * both spaces.
 *
 * Values are rounded: fractional viewports would produce sub-pixel fixed
 * coordinates that shimmer on scroll.
 *
 * POSITIVE, not merely finite: a webview that has not laid out yet reports
 * `{0, 0}`, and `Number.isFinite(0)` is `true`, so the finite check alone
 * takes it. A 0-wide viewport makes every clamp collapse to the margin
 * (`clampLeft` → 8, `clampCenter` → margin + width/2, `attachBelowOrFlipAbove`
 * → the top of the screen) and stops `bubbleFlipFor` flipping at all, so
 * every floating surface in the module jumps into the corner. The layout
 * viewport is the right fallback for a viewport that does not exist yet.
 */
export function getViewport(): { width: number; height: number } {
  if (typeof window === "undefined") return { ...SSR_VIEWPORT_FALLBACK };
  const layoutWidth = window.innerWidth;
  const layoutHeight = window.innerHeight;
  const vv = window.visualViewport;
  if (vv && isUsableViewportSize(vv.width) && isUsableViewportSize(vv.height)) {
    return {
      // A magnified viewport is narrower than the layout one; a zoomed-out
      // visual viewport is WIDER, and that number is not a coordinate bound
      // at all — the layout width is.
      width: Math.round(Math.min(layoutWidth, vv.width)),
      // The visual viewport's bottom edge is `offsetTop + height`: 0 while
      // the page is at the top (the keyboard case this exists for) and the
      // scrolled-down position otherwise. Never above the layout height.
      height: Math.round(Math.min(layoutHeight, vv.height + (vv.offsetTop || 0))),
    };
  }
  return { width: Math.round(layoutWidth), height: Math.round(layoutHeight) };
}

/**
 * TableHandles' bubble flip: keep the bubble above the handle unless the
 * remaining viewport below the handle can fit it. `below` flips the bubble's
 * transform instead of recomputing y, so the anchor y is stable. The
 * `openRect` / `bubbleHeight` arguments are the load-bearing part;
 * `viewportHeight` alone does not decide it.
 */
export function bubbleFlipFor(
  openRect: { bottom: number; top?: number },
  bubbleHeight: number,
  viewportHeight: number = getViewport().height,
): boolean {
  if (!allFinite(openRect.bottom, bubbleHeight, viewportHeight)) {
    return false;
  }
  const top = openRect.top;
  if (typeof top === "number" && Number.isFinite(top)) {
    const above = top - VIEWPORT_MARGIN_PX;
    const below = viewportHeight - VIEWPORT_MARGIN_PX - openRect.bottom;
    if (above >= bubbleHeight) return false;
    if (below >= bubbleHeight) return true;
    return above < below;
  }
  return openRect.bottom + bubbleHeight > viewportHeight;
}

/**
 * The selection bubble's reposition rule: keep the bubble attached only while the
 * anchor is visible in BOTH the viewport and the editor container (clipping
 * ancestors make the viewport check alone insufficient — see
 * `repositionContextMenu`). Shared so the container check can't drift between
 * surfaces. See docs/details/editor-placement.md §anchorVisibleInContainer.
 */
export function anchorVisibleInContainer(
  box: { top: number; bottom: number; left: number; right: number },
  containerRect: { top: number; bottom: number; left: number; right: number } | null | undefined,
  viewport: { width: number; height: number } = getViewport(),
): boolean {
  if (!containerRect) return false;
  return (
    box.bottom > 0 &&
    box.top < viewport.height &&
    box.right > 0 &&
    box.left < viewport.width &&
    box.bottom > containerRect.top &&
    box.top < containerRect.bottom &&
    box.right > containerRect.left &&
    box.left < containerRect.right
  );
}

/**
 * Scroll `container` just far enough to bring `item` fully into view, and
 * report whether it had to.
 *
 * Never `scrollIntoView()`: that scrolls EVERY scrollable ancestor, so a
 * keyboard step through a floating row would also yank the page (and, on a host
 * page, whatever else scrolls). The rect form is the one both floating row
 * lists want — it is the only one that works when the container is not the
 * row's offset parent — and it costs the two rects a caller already had.
 *
 * A row taller than the container is aligned to the container's TOP rather
 * than its bottom: bottom-aligning would scroll the row's beginning, which is
 * where the user's eye is, out of view.
 *
 * A list can be measured while its opening animation still scales it. Rects are then in scaled
 * pixels and `scrollTop` is not, so the distance is converted; without that the row stayed
 * clipped once the animation ended. See
 * docs/details/editor-placement.md §scrollItemIntoContainer.
 */
export function scrollItemIntoContainer(container: HTMLElement, item: HTMLElement): boolean {
  try {
    const box = container.getBoundingClientRect();
    const rect = item.getBoundingClientRect();
    const scale = (container.offsetHeight && box.height / container.offsetHeight) || 1;
    if (rect.top < box.top) {
      container.scrollTop -= (box.top - rect.top) / scale;
      return true;
    }
    if (rect.bottom > box.bottom) {
      container.scrollTop += Math.min(rect.bottom - box.bottom, rect.top - box.top) / scale;
      return true;
    }
    return false;
  } catch {
    // A detached list (closed between the state change and this read) — the
    // caller has nothing left to keep in view.
    return false;
  }
}

/** TableHandles: assumed bubble height used for the below-flip decision. */
export const TABLE_BUBBLE_HEIGHT_PX = 210;
/** Context menu bubble: flip threshold (per-surface UX decision). */
export const CONTEXT_MENU_FLIP_PX = 140;
/** Tooltip: flip threshold. */
export const TOOLTIP_FLIP_PX = 70;
/** Ctx hover menus: grace period before closing when the pointer leaves menu+anchor. */
export const HOVER_CLOSE_GRACE_MS = 120;
/** Tooltip: hover delay before showing. */
export const TOOLTIP_DELAY_MS = 450;
/** Tooltip: how long after a touch pointerdown a resulting focus is silenced,
 * so a tap that just activated a control does not flash its tooltip. */
export const TOUCH_FOCUS_QUIET_MS = 500;
/** Slash popup: stacking above editor chrome (see --ed-z-* in tokens.css).
 * A `var()` expression (not a bare number) so a re-skinned host follows its
 * own `--ed-z-slash` — falls back to 50, the bubble tier. Assigned straight
 * to `popup.style.zIndex`.
 * Stacking scale, bottom to top: toolbar (20) → selection bubble + slash popup (50) →
 * table handles + table bubble (60) → toolbar panels (70) → tooltip (90).
 * The slash popup ties the bubble instead of floating above everything: it is
 * caret-anchored inside the document, while handles/panels anchor to chrome
 * the popup must never cover. */
export const SLASH_POPUP_Z_INDEX = "var(--ed-z-slash)";
/** Iterations `createFocusReclaim`'s `focus` (`state/focus-reclaim.ts`) will spin waiting for the
 * async tiptap mount to resolve before focusing the surface anyway. ~2s at
 * 60fps: long enough to cover a slow chunk load on a cold cache, short enough
 * that a mount that never lands (a failed import) still hands focus back
 * promptly. A count of iterations, not a deadline, and each iteration is raced
 * against {@link MOUNT_WAIT_SLICE_MS} — so the loop also exits as soon as
 * `ready`/`loadFailed` flips, and it cannot park on a frame that never comes. */
export const MOUNT_WAIT_FRAMES = 120;
/** Upper bound, in ms, on ONE iteration of `Editor.svelte`'s mount-wait spin.
 *
 * A frame is the right unit while the tab is visible — but `requestAnimationFrame`
 * is PAUSED in a hidden tab, so a frame-only wait parked the continuation until
 * the tab came back and then handed focus to an editor the user had stopped
 * waiting for. Racing each iteration against this slice keeps
 * {@link MOUNT_WAIT_FRAMES} progress-based instead of a count of frames that may
 * never arrive. It is NOT a wall-clock deadline: a hidden tab throttles timers
 * too, so the slice can arrive ~1s late there and the whole spin stretches with
 * it. What the slice guarantees is that every iteration completes, so the loop
 * re-reads `unmounted`/`ready`/`loadFailed` rather than waiting forever. */
export const MOUNT_WAIT_SLICE_MS = 50;

/**
 * Whether `value` is a CSS LENGTH — a shape check, not a parser, and not the
 * question "can the editor's size cap use it" (that one is
 * {@link resolveContentCap}, which adds the non-negativity and the unit a
 * `max-height` needs on top of this answer).
 *
 * **The host's `contentMaxHeight` is a raw string, and an unparseable one is
 * dropped by the browser SILENTLY.** The inline `max-height` is invalid, so
 * the declaration is discarded and the stylesheet's own clamp applies — the
 * editor scrolls inside its card as it always does, and the host's requested
 * cap is simply not in effect. A typo (`'60 vh'`) is therefore a silent
 * wrong result with no error anywhere, which is why the prop is checked
 * rather than trusted.
 *
 * The check is deliberately about SHAPE and not about the CSS grammar: a
 * function form (`calc()`, `min()`, `max()`, `clamp()`, `var()`) is accepted
 * when its parentheses balance — the browser resolves the body, and a
 * hand-rolled grammar would reject legitimate values like
 * `calc(100% - 2rem)` or a nested `var()` with a fallback. A bare number
 * with an optional unit is accepted; `none` and `auto` are accepted because
 * they are valid `max-height` values.
 *
 * This is a SHAPE check, not a parser: it answers "could the browser read
 * this?", and a syntactically well-formed length the browser still rejects
 * (`60quidnicks`) passes it. The browser's own validation is the authority;
 * this exists to catch the typo, not to replace the parser.
 *
 * A LEADING SIGN IS ACCEPTED, and that is not an oversight: `-1px` is a
 * perfectly good CSS length (margins take one). Whether THIS property can use
 * it is the other question — see {@link resolveContentCap}.
 */
export function isValidCssLength(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (trimmed === "none" || trimmed === "auto") return true;
  // A function form: the NAME is checked against the CSS MATH functions, and
  // anything else is refused — `url(…)` is a function form too, and a
  // `max-height: url(…)` is not a length. The body is not parsed: the browser
  // resolves it, and a hand-rolled grammar would reject legitimate values
  // like `calc(100% - 2rem)` or a nested `var()` with a fallback.
  if (/^[a-z-]+\(/i.test(trimmed)) {
    const name = /^[a-z-]+/i.exec(trimmed)?.[0]?.toLowerCase() ?? "";
    if (!CSS_MATH_FUNCTIONS.has(name)) return false;
    // The parentheses must balance — an unclosed one is not a value the
    // browser can read.
    let depth = 0;
    for (const ch of trimmed) {
      if (ch === "(") depth++;
      else if (ch === ")" && --depth < 0) return false;
    }
    return depth === 0;
  }
  // A bare number with an optional unit: `0`, `60vh`, `12.5rem`, `50%`.
  return /^[+-]?(\d+\.?\d*|\.\d+)([a-z%]*)$/i.test(trimmed);
}

/** The CSS math functions a length may be written in. */
const CSS_MATH_FUNCTIONS = new Set(["calc", "min", "max", "clamp", "var"]);

/**
 * The host's `contentMaxHeight`, interpreted for the DOM.
 *
 * One function for both halves of the job, because a caller that normalized the
 * value without also knowing whether it had to be REFUSED would have to re-run
 * the check to decide whether to report it — which is exactly how the two
 * decisions drift.
 *
 * `cap: undefined` is the refusal, and for a NEGATIVE value it is the whole fix
 * rather than a nicety. `max-height` is a non-negative property: `-12` emits
 * `max-height: -12px`, which the browser drops, and the same value inside the
 * template's `min(var(--ed-doc-min-h), …)` floor collapses that floor to `0px`
 * (measured in Chrome: `max-height: -12px` computes to `none`, and
 * `min-height: min(400px, -12px)` computes to `0px`). One bad prop therefore
 * removed BOTH the cap and the document's minimum height, silently. Refusing
 * keeps the stylesheet's clamp in force — the documented answer for a cap the
 * editor cannot honor — and `invalid: true` is what lets `Editor.svelte`'s DEV
 * guard say so out loud.
 *
 * What is deliberately NOT refused: a function form (`calc(-12px)` is CLAMPED by
 * the browser to `0px`, a value it can read) and a `+` sign (`+12px` is a valid
 * length). The question here is "can this cap be honored", which is not the same
 * question as {@link isValidCssLength}'s "could the browser read this at all" —
 * `-1px` is a perfectly good CSS length and a useless `max-height`, which is why
 * the two questions are two functions.
 *
 * A UNITLESS NON-ZERO NUMBER is refused for the same reason a negative one is,
 * and it is the same failure the number arm above exists to prevent: `'12'`
 * passes {@link isValidCssLength} (it is a legal unitless number) but
 * `max-height: 12` is not a length, so the browser drops it — and
 * `min(var(--ed-doc-min-h), 12)` is invalid at computed-value time, so the
 * `min-height` floor collapses too. One bad prop, both limits gone, guard
 * silent because the shape check said the value was readable. `'0'` stays
 * accepted: zero is the one length CSS lets you write without a unit.
 *
 * A STRING THAT FAILS THE SHAPE CHECK is refused rather than passed through,
 * and that is the same failure a third time: the value feeds the same `min()`
 * floor, so `'60 vh'` (or `'red'`, or an unbalanced `calc(`) emitted as-is
 * removes the cap AND collapses the floor while the DEV guard merely says the
 * value was unreadable. The browser stays the authority for what the shape
 * check ACCEPTS — `'60quidnicks'` still reaches it and is still dropped there
 * — because nothing on this side can run the CSS grammar. `invalid: true` now
 * always means "refused", so the two outcomes are one outcome and the flag
 * cannot disagree with the cap it describes.
 *
 * See docs/details/editor-placement.md.
 */
export function resolveContentCap(value: string | number | null | undefined): {
  cap: string | null | undefined;
  /** Whether the value was REFUSED — `cap` is then always `undefined`, so a
   * refused value never reaches either the `max-height` or the `min()` floor.
   * One flag for one outcome: an emitted-but-invalid string was the shape that
   * let a typo poison the floor (see the header). */
  invalid: boolean;
} {
  // `undefined` keeps the stylesheet clamp and `null` uncaps the scroller;
  // both are the prop's own values and neither is a fault.
  if (value == null) return { cap: value, invalid: false };
  if (typeof value === "number") {
    // A number is PIXELS: `style:max-height={12}` would emit `max-height: 12`,
    // which the browser drops silently.
    return Number.isFinite(value) && value >= 0
      ? { cap: `${value}px`, invalid: false }
      : { cap: undefined, invalid: true };
  }
  // Shape first, so the DEV warning and the refusal cannot disagree about what
  // the browser can read. A string that fails the shape check is REFUSED rather
  // than passed through: it feeds the same `min(var(--ed-doc-min-h), …)` floor,
  // so emitting it removes the cap AND collapses the minimum height — the arm
  // above and this one are the same failure, reached by a different input.
  if (!isValidCssLength(value)) return { cap: undefined, invalid: true };
  // A bare negative length: valid CSS, invalid `max-height` (see above). The
  // FUNCTION form is not tested here — `calc(-12px)` is one value the browser
  // clamps rather than drops.
  if (/^-\s*[\d.]/.test(value.trim())) return { cap: undefined, invalid: true };
  // A bare unitless number is the same collapse — see the header. Only a zero
  // count is a length without a unit.
  const unitless = /^[+-]?(?:\d+\.?\d*|\.\d+)$/.exec(value.trim());
  if (unitless && Number(unitless[0]) !== 0) return { cap: undefined, invalid: true };
  return { cap: value, invalid: false };
}

/**
 * Normalize a host-supplied chrome height to a usable pixel offset.
 *
 * Every surface that stacks below sticky chrome — the panel's sticky offset and
 * readonly find-bar clamp, the find scroller's window fallback, and the
 * shell's `--ed-header-h` — needs the same answer, and it was spelled three
 * ways: `Editor.svelte` clamped NaN and negatives, `find-scroll` used
 * `Math.max(0, x || 0)`, and the panel used `?? 0` — so a host passing NaN or a
 * negative height through the `internals` seam put the panel above the
 * viewport. One function, so a fourth surface cannot pick a fourth spelling.
 */
export function chromeHeightPx(value: number | null | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 0;
  return Math.max(0, value);
}

/** Vertical gap between a toolbar panel and its trigger. */
export const PANEL_GAP_PX = 12;
/** Top offset for an unanchored panel open (sticky chrome + toolbar height). */
export const PANEL_UNANCHORED_TOP_OFFSET_PX = 56;
/** Viewport-width breakpoint for the unanchored panel margin. */
export const PANEL_UNANCHORED_BREAKPOINT_PX = 480;
/** Unanchored panel margin: wide viewports vs narrow. */
export const PANEL_UNANCHORED_MARGIN_WIDE_PX = 16;
export const PANEL_UNANCHORED_MARGIN_NARROW_PX = 8;
/** Readonly find-bar gap to the anchor / sticky chrome. */
export const READONLY_FIND_GAP_PX = 16;
/** Gap between the selection/context bubble and its anchor. */
export const BUBBLE_GAP_PX = 8;
/** Offset between a table-handle bubble and its handle rect. */
export const TABLE_BUBBLE_OFFSET_PX = 4;
/** Movement, in px, before a press on a table handle becomes a DRAG rather
 * than a click. Small enough that a deliberate drag starts immediately, large
 * enough that the click-to-open bubble survives a shaky hand.
 *
 * Here rather than in `components/TableHandles.svelte` because it is the same
 * kind of number as its neighbours (a gesture tolerance, like
 * `REPOSITION_EPSILON_PX`) and because a px tolerance declared in a component is
 * a constant a host on the `internals` seam cannot see or tune. */
export const DRAG_THRESHOLD_PX = 4;

/** Sub-pixel scroll/zoom rounding must not read as "there is more below" on the
 * editor's own scroller (`Editor.svelte`'s layout hint). Here for the reason
 * `DRAG_THRESHOLD_PX` gives: a px tolerance declared in a component is a constant
 * a host on the `internals` seam cannot see. */
export const SCROLL_EDGE_EPSILON_PX = 1;

/** Gap between a code block's language menu and its trigger. */
export const CODE_LANG_MENU_GAP_PX = 4;
/** Gap between the tooltip pill and its target. */
export const TOOLTIP_GAP_PX = 6;
/** Tooltip width cap for the px estimate below: the px twin of the kit's
 * `--size-tooltip-max`, which caps the pill itself. */
export const TOOLTIP_MAX_WIDTH_PX = 280;
/** Tooltip width estimate weights (label + kbd chip lengths). */
export const TOOLTIP_EST_BASE_PX = 24;
export const TOOLTIP_EST_PER_CHAR_PX = 7;
export const TOOLTIP_EST_KBD_BASE_PX = 8;
export const TOOLTIP_EST_KBD_PER_CHAR_PX = 6;
/** Sub-pixel tolerance for "this surface did not actually move".
 *
 * The one rule for both floating targets that re-derive their position on
 * every scroll/resize frame — the tooltip's re-clamp (`tooltip.svelte.ts`) and
 * the context bubble's reposition (`context-menu.svelte.ts`). Both hold the
 * surface in a single replace-whole signal, so a frame that recomputes the
 * same coordinates would otherwise allocate a new object and invalidate
 * everything derived from it for a sub-pixel difference nobody can see.
 *
 * Half a pixel is the natural threshold: it is the coarsest movement the
 * compositor still rounds away. See docs/details/editor-placement.md. */
export const REPOSITION_EPSILON_PX = 0.5;

/** Whether two rects agree on position AND size within `epsilon` px — ONE
 * comparison for the four surfaces that ask it (the table overlay had a fourth
 * hand-written copy of the walk). */
export function sameRectWithin(
  a: { top: number; left: number; width: number; height: number },
  b: { top: number; left: number; width: number; height: number },
  epsilon = REPOSITION_EPSILON_PX,
): boolean {
  return (
    Math.abs(a.top - b.top) <= epsilon &&
    Math.abs(a.left - b.left) <= epsilon &&
    Math.abs(a.width - b.width) <= epsilon &&
    Math.abs(a.height - b.height) <= epsilon
  );
}
// `COPY_FLASH_MS` is NOT re-exported here: it is a copy-UI duration that lives
// with the clipboard helper it belongs to, and this module is geometry. The four
// paths it does have — the owner, `pure.ts`, `internals.ts`, `index.ts` — are
// each deliberate and named in docs/details/editor-public-surface.md; a fifth
// would mean a host could pick a different one after an edit to any of them.
