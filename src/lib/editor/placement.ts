// The arithmetic of the floating surfaces: clamp, flip and gap. Each surface keeps its own anchor
// and thresholds. Plain rects in, so tests need no layout engine.

/**
 * What every floating surface keeps from the edge of the viewport. `--ed-viewport-margin` in
 * `tokens.css` is its twin; `placement.dom.test.ts` keeps them in step.
 */
export const VIEWPORT_MARGIN_PX = 8;

/**
 * Every helper below answers a non-finite input with a usable position: `NaNpx` would hide the
 * surface.
 */
const allFinite = (...values: number[]): boolean => values.every(Number.isFinite);

/**
 * A left edge, kept in the viewport. A surface wider than the viewport is pinned to the margin; its
 * CSS `max-width` does the rest.
 */
export function clampLeft(left: number, width: number, viewportWidth: number): number {
  if (!allFinite(left, width, viewportWidth)) {
    return VIEWPORT_MARGIN_PX;
  }
  if (width + VIEWPORT_MARGIN_PX * 2 >= viewportWidth) return VIEWPORT_MARGIN_PX;
  return Math.max(VIEWPORT_MARGIN_PX, Math.min(left, viewportWidth - width - VIEWPORT_MARGIN_PX));
}

/**
 * The middle of a rect, from `width` or, for tiptap's edge-only `coordsAtPos`, from `right`. A
 * `width` of 0 is honoured. See docs/details/editor-placement.md §One question, one answer.
 */
export function rectMidX(rect: { left: number; width?: number; right?: number }): number {
  if (!Number.isFinite(rect.left)) return 0;
  if (Number.isFinite(rect.width)) return rect.left + (rect.width as number) / 2;
  // Only a left edge: that edge, so that the position stays comparable with the previous frame's.
  const right = rect.right;
  return Number.isFinite(right) ? (rect.left + (right as number)) / 2 : rect.left;
}

/** The vertical middle of two edges; with only one of them finite, that one. */
export function rectMidY(top: number, bottom: number): number {
  if (!Number.isFinite(top)) return Number.isFinite(bottom) ? bottom : 0;
  if (!Number.isFinite(bottom)) return top;
  return top + (bottom - top) / 2;
}

/**
 * The centre of a surface that is placed by its middle. One wider than the viewport is pinned to
 * the margin, not centred. See docs/details/editor-placement.md §One question, one answer.
 */
export function clampCenter(centerX: number, width: number, viewportWidth: number): number {
  // `clampLeft` answers the other two with the pinned edge. A width that is not a number has no
  // answer there.
  if (!allFinite(width)) return VIEWPORT_MARGIN_PX;
  return clampLeft(centerX - width / 2, width, viewportWidth) + width / 2;
}

/**
 * Below the anchor at `gap`, or above it when the surface would pass the bottom of the viewport.
 * Returns the top.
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
 * The text bubble's side: above the anchor, or below when the anchor is nearer the top than `flip`.
 * `y` is the bubble's lower edge above, and its upper edge below; the CSS transform does the rest.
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
 * The text bubble's vertical clamp, after the side is chosen: a link card with its form can pass
 * either edge. Above occupies `[y - height, y]` and below `[y, y + height]`. One taller than the
 * viewport lands at the top margin.
 */
export function clampBubbleY(
  anchorY: number,
  below: boolean,
  height: number,
  viewportHeight: number,
  gap: number,
  margin: number = VIEWPORT_MARGIN_PX,
): number {
  // The caller's own margin where it is usable: one bad frame must not move the bubble.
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

/** Without a `window`. Nothing is placed during SSR; the numbers only keep the maths finite. */
const SSR_VIEWPORT_FALLBACK = { width: 1024, height: 768 } as const;

/** A webview that has not laid out yet reports 0. */
function isUsableViewportSize(size: number): boolean {
  return Number.isFinite(size) && size > 0;
}

/**
 * The viewport to clamp against, in LAYOUT-viewport coordinates, because that is what
 * `getBoundingClientRect()` and `coordsAtPos()` give. The visual viewport supplies only its edges:
 * an on-screen keyboard shrinks the visible height without changing `innerHeight`.
 *
 * Read again on every call, and rounded, because fractional coordinates shimmer on scroll. See
 * docs/details/editor-placement.md.
 */
export function getViewport(): { width: number; height: number } {
  if (typeof window === "undefined") return { ...SSR_VIEWPORT_FALLBACK };
  const layoutWidth = window.innerWidth;
  const layoutHeight = window.innerHeight;
  const vv = window.visualViewport;
  if (vv && isUsableViewportSize(vv.width) && isUsableViewportSize(vv.height)) {
    return {
      // A visual viewport that is zoomed OUT is wider than the layout one, and no bound.
      width: Math.round(Math.min(layoutWidth, vv.width)),
      // Its bottom edge: `offsetTop` is not 0 once the page is panned under a keyboard.
      height: Math.round(Math.min(layoutHeight, vv.height + (vv.offsetTop || 0))),
    };
  }
  return { width: Math.round(layoutWidth), height: Math.round(layoutHeight) };
}

/** The table bubble's side: above the handle unless it only fits below. */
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
 * The bubble stays only while its anchor is visible in BOTH the viewport and the editor, whose own
 * scroller clips it. See docs/details/editor-placement.md §anchorVisibleInContainer.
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
 * Scroll `container` just far enough to show `item`, and report whether it had to. Never
 * `scrollIntoView()`, which scrolls every ancestor and so the page. A row taller than the container
 * shows its top.
 *
 * The rects are scaled while an opening animation runs and `scrollTop` is not, so the distance is
 * converted. See docs/details/editor-placement.md §scrollItemIntoContainer.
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
/**
 * A `var()`, so that a re-skinned host's own ladder applies. On the bubble's tier, below the
 * handles and panels: the popup hangs from the caret and must not cover the editor's chrome. See
 * `--ed-z-*` in tokens.css.
 */
export const SLASH_POPUP_Z_INDEX = "var(--ed-z-slash)";
/**
 * How many turns `createFocusReclaim` waits for the editor to mount, about 2 s at 60 fps, before it
 * focuses anyway. Each turn ends after {@link MOUNT_WAIT_SLICE_MS} at the latest.
 */
export const MOUNT_WAIT_FRAMES = 120;
/**
 * A hidden tab runs no animation frames, so a wait on frames alone would hold the focus until the
 * user came back.
 */
export const MOUNT_WAIT_SLICE_MS = 50;

/**
 * Whether the browser could read `value` as a CSS length: a check of its SHAPE, for the typo (`'60
 * vh'`) that a browser drops without a word. A function form counts when its parentheses balance,
 * and a sign is fine. Whether a cap can use the value is {@link resolveContentCap}'s question.
 */
export function isValidCssLength(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (trimmed === "none" || trimmed === "auto") return true;
  // Only the CSS maths functions: `url(…)` is no length. The browser resolves the body.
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
 * The host's `contentMaxHeight`, or `invalid` when it cannot be a `max-height`: negative, a number
 * without a unit other than 0, or unreadable.
 *
 * Refused rather than passed on, because the value also feeds the template's
 * `min(var(--ed-doc-min-h), …)`: one the browser cannot use would remove the cap AND the minimum
 * height. `calc(-12px)` is fine, the browser clamps it. See docs/details/editor-placement.md.
 */
export function resolveContentCap(value: string | number | null | undefined): {
  cap: string | null | undefined;
  /** Refused: `cap` is then `undefined`. */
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
  if (!isValidCssLength(value)) return { cap: undefined, invalid: true };
  // A negative length outside a function, which the browser would drop.
  if (/^-\s*[\d.]/.test(value.trim())) return { cap: undefined, invalid: true };
  // A bare unitless number is the same collapse — see the header. Only a zero
  // count is a length without a unit.
  const unitless = /^[+-]?(?:\d+\.?\d*|\.\d+)$/.exec(value.trim());
  if (unitless && Number(unitless[0]) !== 0) return { cap: undefined, invalid: true };
  return { cap: value, invalid: false };
}

/**
 * The height of a host's sticky chrome as a usable number: NaN and negatives count as 0. Everything
 * that stacks below that chrome reads it here.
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
/**
 * Movement, in px, that turns a press on a table handle into a drag: enough for the click of a
 * shaky hand.
 */
export const DRAG_THRESHOLD_PX = 4;

/** Sub-pixel scroll/zoom rounding must not read as "there is more below" on the
 * editor's own scroller (`Editor.svelte`'s layout hint). */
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
/**
 * A smaller move is no move, so a scroll frame that recomputes the same place writes nothing. Half
 * a pixel is what the compositor still rounds away.
 */
export const REPOSITION_EPSILON_PX = 0.5;

/** Do two rects agree in position AND size, within `epsilon` px? */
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
// `COPY_FLASH_MS` lives with the clipboard helper: this module is geometry.
