/**
 */
import { afterEach, describe, expect, it } from "vitest";
import { existsSync, readdirSync } from "node:fs";
import { blankSourceComments, moduleSources as walkModule } from "./testing/fence-blank";
import { resolve } from "node:path";
import {
  anchorVisibleInContainer,
  attachBelowOrFlipAbove,
  bubbleFlipFor,
  chromeHeightPx,
  clampBubbleY,
  clampCenter,
  clampLeft,
  flipAboveBelow,
  getViewport,
  HOVER_CLOSE_GRACE_MS,
  isValidCssLength,
  REPOSITION_EPSILON_PX,
  rectMidX,
  rectMidY,
  resolveContentCap,
  scrollItemIntoContainer,
  SLASH_POPUP_Z_INDEX,
  TABLE_BUBBLE_HEIGHT_PX,
  TOOLTIP_DELAY_MS,
  TOOLTIP_MAX_WIDTH_PX,
  VIEWPORT_MARGIN_PX,
} from "./placement";
import { readSource } from "./testing/read-source";

describe("chromeHeightPx", () => {
  // One normalization for the panel's sticky offset, the readonly find clamp and `--ed-header-h`,
  // refusing NaN and negative heights.
  it("passes a real height through and drops everything unusable", () => {
    expect(chromeHeightPx(112)).toBe(112);
    expect(chromeHeightPx(0)).toBe(0);
    expect(chromeHeightPx(-40)).toBe(0);
    expect(chromeHeightPx(NaN)).toBe(0);
    expect(chromeHeightPx(Infinity)).toBe(0);
    expect(chromeHeightPx(null)).toBe(0);
    expect(chromeHeightPx(undefined)).toBe(0);
  });
});

describe("clampLeft", () => {
  it("keeps an on-viewport left untouched", () => {
    expect(clampLeft(100, 200, 1024)).toBe(100);
  });

  it("clamps the right edge to the margin", () => {
    // 1024 - 200 - 8 = 816 is the largest accepted left.
    expect(clampLeft(900, 200, 1024)).toBe(816);
  });

  it("clamps to the left margin", () => {
    expect(clampLeft(-50, 200, 1024)).toBe(8);
  });

  it("never goes negative on an absurd width", () => {
    expect(clampLeft(0, 5000, 100)).toBe(8);
  });

  it("falls back to the margin on non-finite inputs (never NaNpx)", () => {
    expect(clampLeft(NaN, 200, 1024)).toBe(8);
    expect(clampLeft(100, NaN, 1024)).toBe(8);
    expect(clampLeft(100, 200, NaN)).toBe(8);
    expect(clampLeft(Infinity, 200, 1024)).toBe(8);
    expect(attachBelowOrFlipAbove({ top: NaN, bottom: 140 }, 50, 800, 12)).toBe(8);
  });
});

describe("clampCenter", () => {
  // The centred counterpart of `clampLeft`.
  it("leaves a centre that fits untouched", () => {
    expect(clampCenter(512, 200, 1024)).toBe(512);
  });

  it("clamps a centre whose surface would spill off an edge", () => {
    // The right edge lands on 1024 - 8 = 1016, so the centre is 1016 - 100.
    expect(clampCenter(1000, 200, 1024)).toBe(916);
    expect(clampCenter(20, 200, 1024)).toBe(108);
  });

  it("round-trips to the same answer as the hand-written expression", () => {
    // The four callers share the centring math.
    const naive = (c: number, w: number, vw: number) => clampLeft(c - w / 2, w, vw) + w / 2;
    for (const [c, w, vw] of [
      [512, 200, 1024],
      [0, 200, 1024],
      [1024, 200, 1024],
      [600, 40, 800],
      [100, 900, 1000],
    ]) {
      expect(clampCenter(c!, w!, vw!)).toBe(naive(c!, w!, vw!));
    }
  });

  it("pins the wider-than-viewport case once, instead of at each call site", () => {
    // A surface too wide to fit is PINNED by its left edge to the margin, not centred. CSS
    // `max-width` makes this unreachable; the test fixes the decision.
    expect(clampCenter(500, 5000, 1000)).toBe(VIEWPORT_MARGIN_PX + 5000 / 2);
  });

  it("answers the non-finite case with the SAME pin, not a bare margin", () => {
    // An unmeasurable centre pins the left edge to the margin too: a bare margin read as a centre
    // would put it off screen.
    expect(clampCenter(NaN, 200, 1024)).toBe(VIEWPORT_MARGIN_PX + 100);
    expect(clampCenter(512, 200, NaN)).toBe(VIEWPORT_MARGIN_PX + 100);
    // Width itself unmeasurable: there is no pin to express, so the bare
    // margin is the only finite answer available.
    expect(clampCenter(512, NaN, 1024)).toBe(VIEWPORT_MARGIN_PX);
    // Never NaN, whichever input is bad.
    for (const bad of [
      [NaN, NaN, 1024],
      [512, 200, Infinity],
      [NaN, 200, 1024],
    ]) {
      expect(Number.isFinite(clampCenter(bad[0]!, bad[1]!, bad[2]!))).toBe(true);
    }
  });
});

describe("scrollItemIntoContainer", () => {
  /** jsdom has no layout, so both rects are stubbed. */
  function pair(list: Partial<DOMRect>, row: Partial<DOMRect>) {
    const container = document.createElement("div");
    const item = document.createElement("div");
    container.getBoundingClientRect = () => ({ top: 0, bottom: 300, ...list }) as DOMRect;
    item.getBoundingClientRect = () => ({ top: 0, bottom: 20, ...row }) as DOMRect;
    container.scrollTop = 0;
    return { container, item };
  }

  it("leaves a row already in view alone", () => {
    const { container, item } = pair({}, { top: 100, bottom: 120 });
    expect(scrollItemIntoContainer(container, item)).toBe(false);
    expect(container.scrollTop).toBe(0);
  });

  it("scrolls up by exactly the overflow when the row is above the top", () => {
    const { container, item } = pair({}, { top: -20, bottom: 0 });
    expect(scrollItemIntoContainer(container, item)).toBe(true);
    expect(container.scrollTop).toBe(-20);
  });

  it("scrolls down by exactly the overflow when the row is below the bottom", () => {
    const { container, item } = pair({}, { top: 290, bottom: 310 });
    expect(scrollItemIntoContainer(container, item)).toBe(true);
    expect(container.scrollTop).toBe(10);
  });

  it("aligns an over-tall row to the TOP, not the bottom", () => {
    // The slash palette and the language menu both render the active row
    // with a text label at its start; bottom-aligning an over-tall row would
    // scroll the user's eye point out of view.
    const { container, item } = pair({}, { top: 280, bottom: 600 });
    scrollItemIntoContainer(container, item);
    expect(container.scrollTop).toBe(280);
  });

  it.each([
    ["down", { top: 0, bottom: 150 }, { top: 145, bottom: 155 }, 10],
    ["up", { top: 0, bottom: 150 }, { top: -10, bottom: 0 }, -20],
  ])("scrolls %s by the unscaled distance while the list is scaled", (_way, box, row, by) => {
    // Drawn at half size: 5px on screen is 10px of scroll.
    const { container, item } = pair({ ...box, height: 150 }, row);
    Object.defineProperty(container, "offsetHeight", { value: 300 });
    expect(scrollItemIntoContainer(container, item)).toBe(true);
    expect(container.scrollTop).toBe(by);
  });

  it("reports false rather than throwing when a rect cannot be read", () => {
    const container = document.createElement("div");
    const item = document.createElement("div");
    container.getBoundingClientRect = () => {
      throw new Error("detached");
    };
    expect(scrollItemIntoContainer(container, item)).toBe(false);
  });
});

describe("attachBelowOrFlipAbove", () => {
  it("attaches below at the gap when it fits", () => {
    // anchor 100..140, height 50, viewport 800: below = 152, 152+50=202 ≤ 792.
    expect(attachBelowOrFlipAbove({ top: 100, bottom: 140 }, 50, 800, 12)).toBe(152);
    expect(attachBelowOrFlipAbove({ top: 100, bottom: 140 }, 50, 800, 4)).toBe(144);
  });

  it("flips above when below would spill past the bottom margin", () => {
    // anchor 720..760, height 50: below 764+50=814 > 792 → flip from rect.top: 720-50-4=666.
    expect(attachBelowOrFlipAbove({ top: 720, bottom: 760 }, 50, 800, 4)).toBe(666);
  });

  it("never flips above past the top margin", () => {
    // anchor at the very top, tall surface: flip target is negative → 8.
    expect(attachBelowOrFlipAbove({ top: 0, bottom: 770 }, 600, 800, 4)).toBe(8);
  });
});

describe("flipAboveBelow", () => {
  it("sits above (y = rect.top) when the anchor clears the flip threshold", () => {
    expect(flipAboveBelow({ top: 200, bottom: 240 }, 140)).toEqual({ y: 200, below: false });
  });

  it("flips below (y = rect.bottom) when the anchor is nearer the top", () => {
    expect(flipAboveBelow({ top: 100, bottom: 130 }, 140)).toEqual({ y: 130, below: true });
  });

  it("flips exactly at the threshold", () => {
    expect(flipAboveBelow({ top: 140, bottom: 170 }, 140).below).toBe(false);
    expect(flipAboveBelow({ top: 139, bottom: 170 }, 140).below).toBe(true);
  });

  it("falls back to the margin on non-finite inputs (never NaNpx)", () => {
    expect(flipAboveBelow({ top: NaN, bottom: 240 }, 140).y).toBe(8);
    expect(flipAboveBelow({ top: 200, bottom: NaN }, 140).y).toBe(8);
    expect(flipAboveBelow({ top: 200, bottom: 240 }, NaN).y).toBe(8);
  });
});

describe("bubbleFlipFor", () => {
  it("stays above while the bubble fits below the handle", () => {
    window.resizeTo(800, 800);
    expect(bubbleFlipFor({ bottom: 400 }, 210)).toBe(false);
  });

  it("flips below when the remaining viewport cannot fit the bubble", () => {
    window.resizeTo(800, 800);
    expect(bubbleFlipFor({ bottom: 700 }, 210)).toBe(true);
  });

  it("places a top-edge handle below when above would clip", () => {
    window.resizeTo(800, 800);
    expect(bubbleFlipFor({ top: 20, bottom: 100 }, 210, 800)).toBe(true);
  });

  it("stays above when that side has room even if below does not", () => {
    expect(bubbleFlipFor({ top: 650, bottom: 700 }, 210, 800)).toBe(false);
  });

  it("never flips on non-finite inputs (never NaNpx)", () => {
    expect(bubbleFlipFor({ bottom: NaN }, 210)).toBe(false);
    expect(bubbleFlipFor({ bottom: 700 }, NaN)).toBe(false);
  });
});

describe("clampBubbleY", () => {
  it("leaves a below-anchored pill that fits exactly where the gap put it", () => {
    expect(clampBubbleY(100, true, 40, 800, 10)).toBe(110);
  });

  it("leaves an above-anchored pill that fits exactly where the gap put it", () => {
    expect(clampBubbleY(400, false, 40, 800, 10)).toBe(390);
  });

  it("pulls a below-anchored pill back above the bottom margin", () => {
    // raw 790, but 800 - 100 - 8 = 692 is the lowest top edge that fits.
    expect(clampBubbleY(780, true, 100, 800, 10)).toBe(692);
  });

  it("pushes an above-anchored pill down inside the top margin", () => {
    // raw 50, but an above pill occupies [y - 100, y], so y >= 8 + 100.
    expect(clampBubbleY(60, false, 100, 800, 10)).toBe(108);
  });

  it("pins an over-tall pill to the margin on its own side instead of oscillating", () => {
    // Height is capped at the space a full-viewport pill would have, so both
    // bounds of each branch collapse onto one edge: below lands in the TOP
    // margin, above lands in the BOTTOM one (the pill spans [8, 792] there),
    // and neither answer depends on which way the raw anchor leaned.
    expect(clampBubbleY(100, true, 2000, 800, 10)).toBe(VIEWPORT_MARGIN_PX);
    expect(clampBubbleY(700, false, 2000, 800, 10)).toBe(800 - VIEWPORT_MARGIN_PX);
  });

  it("returns the raw anchor while unmeasured, so the first frame is not clamped to nothing", () => {
    expect(clampBubbleY(100, true, 0, 800, 10)).toBe(110);
    expect(clampBubbleY(100, false, 0, 800, 10)).toBe(90);
  });

  it("falls back to the margin on non-finite inputs (never NaNpx)", () => {
    expect(clampBubbleY(NaN, true, 40, 800, 10)).toBe(VIEWPORT_MARGIN_PX);
    expect(clampBubbleY(100, true, NaN, 800, 10)).toBe(VIEWPORT_MARGIN_PX);
    expect(clampBubbleY(100, true, 40, NaN, 10)).toBe(VIEWPORT_MARGIN_PX);
    expect(clampBubbleY(100, true, 40, 800, NaN)).toBe(VIEWPORT_MARGIN_PX);
  });

  it("falls back to the CALLER’s margin, not the module default, when an input is unusable", () => {
    expect(clampBubbleY(NaN, true, 40, 800, 10, 24)).toBe(24);
    expect(clampBubbleY(100, false, 40, NaN, 10, 24)).toBe(24);
    // A margin that is itself unusable cannot be honoured: `NaNpx` is the one
    // answer this branch forbids.
    expect(clampBubbleY(NaN, true, 40, 800, 10, NaN)).toBe(VIEWPORT_MARGIN_PX);
  });
});

describe("anchorVisibleInContainer", () => {
  const container = () => ({ top: 100, bottom: 700, left: 50, right: 1200 });

  it("accepts a box inside both viewport and container", () => {
    expect(
      anchorVisibleInContainer({ top: 200, bottom: 300, left: 100, right: 400 }, container()),
    ).toBe(true);
  });

  it("rejects a box outside the container even while in the viewport", () => {
    // The scrolled-out-of-the-card case: viewport-visible, container-clipped.
    expect(
      anchorVisibleInContainer({ top: 20, bottom: 60, left: 100, right: 400 }, container()),
    ).toBe(false);
  });

  it("rejects a box outside the viewport", () => {
    expect(
      anchorVisibleInContainer({ top: 900, bottom: 950, left: 100, right: 400 }, container()),
    ).toBe(false);
  });

  it("rejects when there is no container rect", () => {
    expect(anchorVisibleInContainer({ top: 200, bottom: 300, left: 100, right: 400 }, null)).toBe(
      false,
    );
  });
});

describe("magic numbers are pinned, not drifted", () => {
  it("table bubble flip height", () => expect(TABLE_BUBBLE_HEIGHT_PX).toBe(210));
  it("hover close grace", () => expect(HOVER_CLOSE_GRACE_MS).toBe(120));
  it("tooltip delay", () => expect(TOOLTIP_DELAY_MS).toBe(450));
  it("slash popup stacking", () => expect(SLASH_POPUP_Z_INDEX).toBe("var(--ed-z-slash)"));
  it("viewport margin matches the CSS twin (--ed-viewport-margin in tokens.css)", () => {
    // The margin lives in TS and in CSS; this keeps them equal. Resolved from the package root,
    // since Vite rewrites `import.meta.url`.
    const css = readSource(resolve(process.cwd(), "src/lib/editor/tokens.css"));
    const match = /--ed-viewport-margin:\s*(\d+)px/.exec(css);
    expect(match?.[1]).toBe(String(VIEWPORT_MARGIN_PX));
  });

  it("tooltip width cap matches the kit's --size-tooltip-max", () => {
    // The pill's CSS cap is the kit's token; the first placement is estimated from
    // this number before the pill has been measured.
    const css = readSource(
      resolve(process.cwd(), "node_modules/@ja/ui/dist/components/ui/tokens.css"),
    );
    const match = /--size-tooltip-max:\s*(\d+)px/.exec(css);
    expect(match?.[1]).toBe(String(TOOLTIP_MAX_WIDTH_PX));
  });

  it("every OTHER restatement of the margin in the module matches it too", () => {
    // Every `var(--ed-viewport-margin, Npx)` fallback in the module quotes this number, component
    // styles and `server/` included. Test files are not stylesheets and are left out.
    const offenders: string[] = [];
    let uses = 0;
    for (const { rel, source } of walkModule([".css", ".svelte"], { includeServer: true })) {
      for (const m of source.matchAll(/var\(\s*--ed-viewport-margin\s*,\s*([\d.]+)px\s*\)/g)) {
        uses += 1;
        if (Number(m[1]) !== VIEWPORT_MARGIN_PX) {
          offenders.push(`${rel}: ${m[0]}`);
        }
      }
    }
    expect(offenders).toEqual([]);
    // …and the token is still actually read somewhere, so this cannot pass
    // by the module deleting every reference.
    expect(uses).toBeGreaterThan(0);
  });

  it("every --ed-vh read carries a fallback, like every --ed-clamp read", () => {
    // Every read of the height token carries a fallback too: an undeclared custom property makes a
    // `max-height` `none`, so the clamp disappears. The slash popup, mounted on `document.body`, is
    // the surface most likely to lack `tokens.css`.
    const offenders: string[] = [];
    let reads = 0;
    for (const file of moduleStylesheets()) {
      const rel = file.slice(resolve(process.cwd(), "src/lib/editor").length + 1);
      // Comments blanked, for the same reason the fence above blanks them:
      // a docstring that writes out a fallback deliberately would otherwise
      // be read as a use site.
      const source = blankSourceComments(readSource(file));
      for (const m of source.matchAll(/var\(\s*--ed-vh\s*([,)])/g)) {
        reads += 1;
        // `,` is a fallback; `)` is a bare read.
        if (m[1] !== ",") offenders.push(`${rel}: ${m[0]}`);
      }
    }
    expect(offenders).toEqual([]);
    // …and the token is still read, so this cannot pass by the module
    // deleting every reference.
    expect(reads).toBeGreaterThan(0);
  });
});

/**
 * Every file that can emit a `var(--ed-*, …)` fallback or a colour literal: `.css`, `.svelte` and
 * `.ts` (the image's inline `style` in `extensions.ts`, `SLASH_POPUP_Z_INDEX`). `server/` is out,
 * since no cascade runs there (`MODULE_WALKER_USERS` records each fence's policy).
 */
function moduleStylesheets(): string[] {
  return walkModule([".css", ".svelte", ".ts"], { includeServer: false }).map((f) => f.path);
}

describe("every var() fallback quotes a value tokens.css declares", () => {
  // A fallback in `var(--ed-*, …)` is a COPY of the token's value, used where `tokens.css` is not
  // loaded, so each must quote a declared value. The name cannot rot; the literal can.

  /** Host-set chrome metrics: read from a host custom property, never ours. */
  const HOST_OWNED = new Set(["--ed-header-h", "--ed-toolbar-h", "--ed-below-h"]);
  /**
   * A token whose fallback is its generic tail (`monospace`) cannot drift, so the fallback need not
   * copy the whole stack.
   */
  const GENERIC_TAIL = new Set(["--ed-font-mono"]);
  /** Set by an inline `style:` on a component; the module's fallback is 0. */
  const INLINE_SET = new Set(["--ed-editor-min-height", "--ed-tgrid-size", "--ed-authored-color"]);

  /** Whitespace-insensitive, 3-digit hex expanded, case-folded. */
  function normalize(value: string): string {
    return value
      .replace(/\s+/g, " ")
      .trim()
      .replace(
        /#([0-9a-f])\1([0-9a-f])\2([0-9a-f])\3/gi,
        (_m, ...c) => `#${c.slice(0, 3).join("")}`,
      )
      .toLowerCase();
  }

  /** `var(--ed-x, <value>)` with the value read across nested parentheses. */
  function* varFallbacks(source: string): Generator<{ token: string; fallback: string }> {
    const re = /var\(\s*(--ed-[a-z0-9-]+)\s*,/g;
    for (const m of source.matchAll(re)) {
      let depth = 1;
      let i = m.index + m[0].length;
      while (i < source.length && depth > 0) {
        if (source[i] === "(") depth += 1;
        else if (source[i] === ")") depth -= 1;
        i += 1;
      }
      yield { token: m[1]!, fallback: source.slice(m.index + m[0].length, i - 1) };
    }
  }

  /** Every value declared for a token, across BOTH theme branches. */
  function declaredValues(): Map<string, Set<string>> {
    const css = blankSourceComments(
      readSource(resolve(process.cwd(), "src/lib/editor/tokens.css")),
    );
    const out = new Map<string, Set<string>>();
    for (const m of css.matchAll(/(--ed-[a-z0-9-]+):\s*([^;]+);/g)) {
      if (!out.has(m[1]!)) out.set(m[1]!, new Set());
      out.get(m[1]!)!.add(normalize(m[2]!));
    }
    return out;
  }

  /**
   * Nested `var(--ed-x, …)` is resolved on both sides, so a fallback and its token compare alike.
   */
  function resolveNested(value: string, declared: Map<string, Set<string>>): string {
    let out = value;
    for (let guard = 0; guard < 8; guard += 1) {
      const next = out.replace(/var\(\s*(--ed-[a-z0-9-]+)\s*[^)]*\)/g, (whole, token: string) => {
        const own = declared.get(token);
        // First declaration is the light branch, which is what a
        // fallback is written against.
        return own ? [...own][0]! : whole;
      });
      if (next === out) break;
      out = next;
    }
    return out;
  }

  it("has no drifted fallback anywhere in the module", () => {
    const declared = declaredValues();
    const offenders: string[] = [];
    let checked = 0;
    // The file types read, asserted so that the glob cannot quietly narrow.
    const extensions = new Set(moduleStylesheets().map((f) => f.slice(f.lastIndexOf(".") + 1)));
    for (const ext of ["css", "svelte", "ts"]) {
      expect([...extensions].includes(ext), `the fence does not read .${ext}`).toBe(true);
    }
    for (const file of moduleStylesheets()) {
      const rel = file.slice(resolve(process.cwd(), "src/lib/editor").length + 1);
      // Comments blanked, or a docstring quoting a fallback would be counted.
      for (const { token, fallback } of varFallbacks(blankSourceComments(readSource(file)))) {
        if (HOST_OWNED.has(token) || INLINE_SET.has(token) || GENERIC_TAIL.has(token)) continue;
        const values = declared.get(token);
        if (!values) {
          offenders.push(`${rel}: ${token} is read but never declared in tokens.css`);
          continue;
        }
        checked += 1;
        // Accept ANY branch, not just light: a fallback only has to be
        // a value this token actually takes.
        const resolved = normalize(resolveNested(fallback, declared));
        if (![...values].some((v) => normalize(resolveNested(v, declared)) === resolved)) {
          offenders.push(
            `${rel}: var(${token}, ${fallback}) — declared: ${[...values].join(" | ")}`,
          );
        }
      }
    }
    expect(offenders).toEqual([]);
    // The fence must not pass by finding nothing to check.
    expect(checked).toBeGreaterThan(10);
  });
});

describe("no raw colour literal copies a token it could read", () => {
  // The other form of drift: a bare colour literal that COPIES a token's value. Only that is
  // banned: a literal that matches no token is a choice (the `color-mix` partners). The `hljs-*`
  // colours are `var()` reads, checked in tokens-contrast.test.ts.

  /**
   * The source without its `var(--ed-x, …)` fallbacks, which the fence above owns. Paren-counted (a
   * shadow fallback spans lines), and the ranges are collected before anything is rewritten.
   */
  function withoutVarFallbacks(source: string): string {
    const ranges: [number, number][] = [];
    for (const m of source.matchAll(/var\(\s*--ed-[a-z0-9-]+\s*,/g)) {
      const at = m.index ?? 0;
      let depth = 1;
      let i = at + m[0].length;
      while (i < source.length && depth > 0) {
        if (source[i] === "(") depth += 1;
        else if (source[i] === ")") depth -= 1;
        i += 1;
      }
      ranges.push([at, i]);
    }
    if (!ranges.length) return source;
    let out = "";
    let cursor = 0;
    for (const [from, to] of ranges) {
      out += source.slice(cursor, from) + " ".repeat(to - from);
      cursor = to;
    }
    return out + source.slice(cursor);
  }

  /**
   * `#rgb`, `#rrggbb`, `rgb()` and `rgba()` as `r g b`, each with its offset, which the `color-mix`
   * test needs.
   */
  function* colourLiterals(
    code: string,
  ): Generator<{ literal: string; channels: string; at: number }> {
    for (const m of code.matchAll(/#([0-9a-f]{3}|[0-9a-f]{6})\b/gi)) {
      const hex = (m[1]!.length === 3 ? [...m[1]!].map((c) => c + c).join("") : m[1])!;
      const n = parseInt(hex, 16);
      yield {
        literal: m[0],
        channels: `${(n >> 16) & 255} ${(n >> 8) & 255} ${n & 255}`,
        at: m.index ?? 0,
      };
    }
    for (const m of code.matchAll(/\brgba?\(\s*([^)]*)\)/gi)) {
      // `rgb(var(--ed-x) / α)` names a token and is what this fence wants.
      if (m[1]!.includes("var(")) continue;
      const nums = m[1]!
        .split(/[\s,/]+/)
        .filter(Boolean)
        .map(Number)
        .filter((n) => Number.isInteger(n));
      if (nums.length < 3) continue;
      yield {
        literal: m[0],
        channels: `${nums[0]} ${nums[1]} ${nums[2]}`,
        at: m.index ?? 0,
      };
    }
  }

  /**
   * Only a token whose whole value is one colour: a shadow that embeds one does not license that
   * literal.
   */
  function colourTokens(): Map<string, Set<string>> {
    const css = readSource(resolve(process.cwd(), "src/lib/editor/tokens.css"));
    const out = new Map<string, Set<string>>();
    for (const m of css.matchAll(/(--ed-[a-z0-9-]+):\s*([^;]+);/g)) {
      const found = [...colourLiterals(blankSourceComments(m[2]!))];
      if (found.length !== 1) continue;
      if (!out.has(m[1]!)) out.set(m[1]!, new Set());
      out.get(m[1]!)!.add(found[0]!.channels);
    }
    return out;
  }

  /**
   * Files whose colours are CONTENT, not theme: `constants.ts` holds the swatches a user applies,
   * so retheming must not move them. The paths are asserted to resolve.
   */
  const CONTENT_PALETTES = new Set(["constants.ts"]);

  /**
   * A `color-mix()` partner is an input to a derivation, not a copy. Parens are depth-counted,
   * since a `var()` comes before it.
   */
  function isColorMixPartner(at: number, code: string): boolean {
    const open = code.lastIndexOf("color-mix(", at);
    if (open === -1) return false;
    // The count has to start AT the `color-mix` paren, since starting past it
    // reads the partner as a sibling.
    const paren = code.indexOf("(", open);
    let depth = 0;
    for (let i = paren; i < at; i += 1) {
      if (code[i] === "(") depth += 1;
      else if (code[i] === ")") depth -= 1;
    }
    return depth > 0;
  }

  it("finds no literal that a token already declares", () => {
    const byChannels = new Map<string, string[]>();
    for (const [token, channels] of colourTokens()) {
      for (const c of channels) byChannels.set(c, [...(byChannels.get(c) ?? []), token]);
    }
    const offenders: string[] = [];
    let checked = 0;
    for (const file of moduleStylesheets()) {
      const rel = file.slice(resolve(process.cwd(), "src/lib/editor").length + 1);
      // tokens.css is where values are DECLARED — a literal there is the
      // definition, not a copy of one.
      if (rel === "tokens.css" || CONTENT_PALETTES.has(rel)) continue;
      // The SAME blanked string the extractor reads, so the offset the
      // partner test gets is the offset the literal was found at.
      const code = withoutVarFallbacks(blankSourceComments(readSource(file)));
      for (const { literal, channels, at } of colourLiterals(code)) {
        checked += 1;
        if (isColorMixPartner(at, code)) continue;
        const tokens = byChannels.get(channels);
        if (!tokens?.length) continue;
        offenders.push(
          `${rel}: ${literal} duplicates ${[...new Set(tokens)].join(", ")} — read the token`,
        );
      }
    }
    expect(offenders).toEqual([]);
    // What is left to check after the exclusions is the two `color-mix` partners.
    expect(checked).toBeGreaterThanOrEqual(2);
    // The exemptions must not become the hole the fence is written around.
    expect(CONTENT_PALETTES.size).toBeGreaterThan(0);
    for (const rel of CONTENT_PALETTES) {
      expect(existsSync(resolve(process.cwd(), "src/lib/editor", rel))).toBe(true);
    }
  });
});

describe("getViewport", () => {
  // `getViewport()` is the one viewport read of the floating surfaces. jsdom has no
  // `visualViewport`, so it is stubbed here.
  afterEach(() => {
    Reflect.deleteProperty(window, "visualViewport");
  });

  it("prefers the visual viewport, so surfaces stay anchored with the mobile keyboard open", () => {
    Object.defineProperty(window, "visualViewport", {
      value: { width: 390.4, height: 100.6 },
      configurable: true,
    });
    // Rounded, and read from `visualViewport` rather than the layout viewport
    // — a keyboard-open phone has a much smaller visual height, and a panel
    // placed against `innerHeight` lands off-screen.
    expect(getViewport()).toEqual({ width: 390, height: 101 });
  });

  it("never reports a ZOOMED-OUT visual viewport larger than the layout one", () => {
    // The clamps work in layout-viewport coordinates, so a zoomed-out visual viewport is no bound.
    Object.defineProperty(window, "visualViewport", {
      value: { width: window.innerWidth * 2, height: window.innerHeight * 2, offsetTop: 0 },
      configurable: true,
    });
    expect(getViewport()).toEqual({
      width: Math.round(window.innerWidth),
      height: Math.round(window.innerHeight),
    });
  });

  it("adds the visual viewport offset back, so the height is its BOTTOM edge", () => {
    // The visible area ends at `offsetTop + height`.
    Object.defineProperty(window, "visualViewport", {
      value: { width: 390, height: 500, offsetTop: 120 },
      configurable: true,
    });
    expect(getViewport()).toEqual({ width: 390, height: 620 });
  });

  it("falls back to the layout viewport when there is no visual viewport", () => {
    expect(getViewport()).toEqual({
      width: Math.round(window.innerWidth),
      height: Math.round(window.innerHeight),
    });
  });

  it("falls back when visualViewport reports non-finite dimensions", () => {
    for (const bad of [
      { width: Number.NaN, height: 100 },
      { width: 390, height: Number.POSITIVE_INFINITY },
      {},
    ]) {
      Object.defineProperty(window, "visualViewport", {
        value: bad,
        configurable: true,
      });
      expect(getViewport(), JSON.stringify(bad)).toEqual({
        width: Math.round(window.innerWidth),
        height: Math.round(window.innerHeight),
      });
    }
  });

  it("falls back when visualViewport is not POSITIVE — a 0 viewport fits nothing", () => {
    // A webview that has not laid out reports 0, which is finite but would pin every surface into a
    // corner: the layout viewport is used until a positive size arrives.
    for (const bad of [
      { width: 0, height: 0 },
      { width: 0, height: 101 },
      { width: 390, height: 0 },
      // A collapsed visual viewport is the min/max the pinch-zoom gesture
      // drives to, so a negative is reachable for the same reason 0 is.
      { width: -1, height: 101 },
      { width: Number.NEGATIVE_INFINITY, height: 101 },
    ]) {
      Object.defineProperty(window, "visualViewport", {
        value: bad,
        configurable: true,
      });
      expect(getViewport(), JSON.stringify(bad)).toEqual({
        width: Math.round(window.innerWidth),
        height: Math.round(window.innerHeight),
      });
    }
  });

  it("still takes a fractional-but-positive visual viewport, rounded", () => {
    // A small positive height is still taken: it is a phone with the keyboard open.
    Object.defineProperty(window, "visualViewport", {
      value: { width: 390.4, height: 100.6 },
      configurable: true,
    });
    expect(getViewport()).toEqual({ width: 390, height: 101 });
  });
});

describe("reposition epsilon", () => {
  it("is the single shared sub-pixel tolerance", () => {
    // The tooltip and the bubble share one reposition tolerance.
    expect(REPOSITION_EPSILON_PX).toBe(0.5);
  });
});

/**
 * A rect's midpoint has one spelling, `rectMidX`/`rectMidY`, so the in-line shapes are banned by a
 * walk: `left + width / 2`, `(left + right) / 2`, `top + (bottom - top) / 2`, `top + height / 2`.
 */
describe("rect midpoint arithmetic is reached through the shared helpers", () => {
  const SELF = "placement.dom.test.ts";

  /** Every in-line midpoint spelling, as a regex per shape. */
  const MIDPOINT_SHAPES: readonly { name: string; re: RegExp }[] = [
    { name: "left + width / 2", re: /\bleft\s*\+\s*[A-Za-z_$][\w$.]*\.?width\s*\/\s*2/ },
    {
      name: "(left + right) / 2",
      re: /\(\s*[A-Za-z_$][\w$.]*\.left\s*\+\s*[A-Za-z_$][\w$.]*\.right\s*\)\s*\/\s*2/,
    },
    {
      name: "top + (bottom - top) / 2",
      re: /\+\s*\(\s*[A-Za-z_$][\w$.]*\s*-\s*[A-Za-z_$][\w$.]*\s*\)\s*\/\s*2/,
    },
    // `top + height / 2` needs its own arm: no other arm matches it.
    { name: "top + height / 2", re: /\btop\s*\+\s*[A-Za-z_$][\w$.]*\.?height\s*\/\s*2/ },
  ];

  it("rectMidX answers both rect shapes, and never NaN", () => {
    // Two shapes because the module genuinely passes two: a `DOMRect` (width
    // present) and tiptap's edge-only `coordsAtPos` (no width). `left +
    // undefined / 2` is `NaN`, which renders as `top: NaNpx` and silently
    // hides the surface — the one outcome every helper here promises it
    // cannot produce.
    expect(rectMidX({ left: 100, width: 50, right: 150 })).toBe(125);
    expect(rectMidX({ left: 100, right: 150 })).toBe(125);
    // Degenerate: only a left edge. Falls back to `left`, not `NaN`.
    expect(rectMidX({ left: 100 })).toBe(100);
  });

  it("rectMidY is the vertical midpoint of the edge pair", () => {
    expect(rectMidY(50, 150)).toBe(100);
    expect(rectMidY(50, 50)).toBe(50);
  });

  it("the fence finds no in-line midpoint anywhere in the module", () => {
    const offenders: string[] = [];
    for (const { rel, source } of walkModule(".ts")) {
      // `placement.ts` owns the definition; the test files are blanked of
      // comments first so this pattern cannot match the prose naming the rule.
      if (rel === "placement.ts" || rel === SELF) continue;
      const code = blankSourceComments(source);
      for (const [i, raw] of code.split("\n").entries()) {
        for (const { name, re } of MIDPOINT_SHAPES) {
          if (re.test(raw)) offenders.push(`${rel}:${i + 1} [${name}] ${raw.trim()}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it("the fence fails on every shape it is supposed to ban", () => {
    // The non-vacuity half asserts one input per shape.
    const banned = (raw: string) => MIDPOINT_SHAPES.some(({ re }) => re.test(raw));
    expect(banned("x: cell.rect.left + cell.rect.width / 2,")).toBe(true);
    expect(banned("x: (box.left + box.right) / 2,")).toBe(true);
    expect(banned("const mid = top + (bottom - top) / 2;")).toBe(true);
    expect(banned("y: cell.rect.top + cell.rect.height / 2,")).toBe(true);
    // And the permitted forms, including the half-width arithmetic a clamp
    // legitimately keeps (`rectMidX(rect) - width / 2` is a `clampLeft`
    // round-trip, not a midpoint).
    expect(banned("x: rectMidX(rect),")).toBe(false);
    expect(banned("left = Math.max(gap, rectMidX(rect) - width / 2);")).toBe(false);
    expect(banned("y: rectMidY(rect.top, rect.bottom),")).toBe(false);
  });
});

/**
 * Every root box family declares `box-sizing: border-box` for itself and its descendants: every
 * dimension in the module is a border box, and under `content-box` a clamp such as `.ed-panel`'s
 * `max-width` would be overrun by padding.
 *
 * Only roots are checked. The stylesheets are unscoped, so whether an element sits inside
 * `.tiptap-wrap` cannot be read from a selector.
 *
 * A family that can render outside the wrap needs a root rule AND a `:where(*)` arm: with the root
 * rule alone its rows are `content-box`, as `.code-lang-opt` would be.
 */
describe("every root box family is a border box, itself and its descendants", () => {
  const ROOT = resolve(process.cwd(), "src/lib/editor");
  const TOKENS_SRC = readSource(`${ROOT}/tokens.css`);
  // Comments stripped before the search, since the rule's own comment names the property.
  const TOKENS_CSS = TOKENS_SRC.replace(/\/\*[\s\S]*?\*\//g, "");

  // The families that need a rule of their own. `.sc-pop` sits inside `.sc-portal`, which covers
  // it.
  const ROOT_FAMILIES = [".tiptap-wrap", ".sc-portal", ".code-lang-menu"];

  // The selector list and declaration of the rule that sets the property.
  function borderBoxRule(): string {
    const at = TOKENS_CSS.lastIndexOf("box-sizing: border-box");
    expect(at, "tokens.css declares box-sizing: border-box").toBeGreaterThan(-1);
    const open = TOKENS_CSS.lastIndexOf("{", at);
    // Walk back to the `}` or `;` that ends the previous declaration.
    const start = Math.max(TOKENS_CSS.lastIndexOf("}", open), TOKENS_CSS.lastIndexOf(";", open));
    const end = TOKENS_CSS.indexOf("}", open);
    return TOKENS_CSS.slice(start + 1, end);
  }

  it("declares box-sizing: border-box for every root family", () => {
    const rule = borderBoxRule();
    expect(rule).toContain("box-sizing: border-box");
    for (const family of ROOT_FAMILIES) {
      expect(rule, `${family} is a border-box root`).toContain(family);
    }
  });

  it("gives every root family a DESCENDANT arm, not just a root", () => {
    // The descendant arm: a family without one looks right and fails only on the elements inside.
    for (const family of ROOT_FAMILIES) {
      const escaped = family.replace(".", "\\.");
      expect(
        TOKENS_SRC,
        `${family} carries a \`:where(*)\` descendant arm — a root rule alone leaves its children content-box`,
      ).toMatch(new RegExp(`${escaped}\\s*:where\\(\\*`));
    }
  });

  it(".sc-pop is covered by an ancestor arm rather than needing its own", () => {
    // `.sc-pop` mounts inside `.sc-portal`, whose arm already reaches it.
    expect(TOKENS_SRC, ".sc-pop still has its own ROOT rule").toMatch(/^\.sc-pop,/m);
    expect(borderBoxRule(), "and that root rule is in the same block").toContain(".sc-pop");
  });

  it("the module spells no raw content-box that would defeat this", () => {
    // A `content-box` anywhere would undo this.
    const offenders = readdirSync(ROOT)
      .filter((f) => f.endsWith(".css"))
      .flatMap((f) => {
        const source = readSource(`${ROOT}/${f}`).replace(/\/\*[\s\S]*?\*\//g, "");
        return [...source.matchAll(/box-sizing:\s*content-box/g)].map(
          () => `${f} declares content-box`,
        );
      });
    expect(offenders).toEqual([]);
  });
});

/**
 * The host's `contentMaxHeight` is a raw string, and an unparseable one is
 * dropped by the browser SILENTLY: the inline `max-height` is invalid, the
 * declaration is discarded, and the stylesheet's own clamp applies instead. The
 * host asked for a cap and got a different one, with no error anywhere — a typo
 * is indistinguishable from a cap that was never applied.
 */
describe("the size cap the host passes is checked for shape", () => {
  it("accepts the shapes a CSS length actually has", () => {
    for (const value of [
      "60vh",
      "0",
      "12.5rem",
      "50%",
      "-1px",
      "none",
      "auto",
      "calc(100% - 2rem)",
      "min(60vh, 40rem)",
      "max(10px, 2em)",
      "clamp(1rem, 5vw, 3rem)",
      "var(--ed-cap, 60vh)",
    ]) {
      expect(isValidCssLength(value), value).toBe(true);
    }
  });

  it("refuses the shapes a browser would drop", () => {
    for (const value of ["", "   ", "60 vh", "60vh;", "calc(100% - 2rem", "url(x)", "red"]) {
      expect(isValidCssLength(value), value).toBe(false);
    }
  });
});

/**
 * "Is it CSS?" and "can the cap use it?" differ: a negative `max-height` computes to `none`, and
 * the same value in `min(var(--ed-doc-min-h), …)` collapses the document's minimum height.
 */
describe("resolveContentCap", () => {
  it("keeps the two prop values that are not a fault", () => {
    expect(resolveContentCap(undefined)).toEqual({ cap: undefined, invalid: false });
    expect(resolveContentCap(null)).toEqual({ cap: null, invalid: false });
  });

  it("reads a number as pixels", () => {
    expect(resolveContentCap(480)).toEqual({ cap: "480px", invalid: false });
    expect(resolveContentCap(0)).toEqual({ cap: "0px", invalid: false });
  });

  it("refuses a number this property cannot use, and says so", () => {
    // `NaN` is the shape a host produces with `height - 100` against an
    // undefined `height` — a refusal, not an accidental uncap to `none`.
    for (const value of [NaN, Infinity, -Infinity, -12]) {
      expect(resolveContentCap(value), String(value)).toEqual({
        cap: undefined,
        invalid: true,
      });
    }
  });

  it("refuses a bare negative length, for the same collapse", () => {
    expect(resolveContentCap("-12px")).toEqual({ cap: undefined, invalid: true });
    expect(resolveContentCap(" -12.5rem ")).toEqual({ cap: undefined, invalid: true });
  });

  it("refuses a unitless non-zero number, which drops the cap AND the floor", () => {
    // `'12'` is a legal unitless NUMBER (so `isValidCssLength` accepts it) and
    // not a `max-height`: the declaration is dropped, and
    // `min(var(--ed-doc-min-h), 12)` is invalid at computed-value time, so the
    // document's minimum height collapses. Refusing keeps the stylesheet's
    // clamp and lets the DEV guard say so.
    for (const value of ["12", " 12.5 ", "+3"]) {
      expect(resolveContentCap(value), value).toEqual({ cap: undefined, invalid: true });
    }
    // Zero is the one length CSS lets you write without a unit.
    expect(resolveContentCap("0")).toEqual({ cap: "0", invalid: false });
    expect(resolveContentCap("0.0")).toEqual({ cap: "0.0", invalid: false });
  });

  it("passes the shapes the cap can honor straight through", () => {
    for (const value of [
      "60vh",
      "0",
      "50%",
      "none",
      "auto",
      "var(--cap, 60vh)",
      "calc(100% - 2rem)",
    ]) {
      expect(resolveContentCap(value), value).toEqual({ cap: value, invalid: false });
    }
    // `+12px` is a valid length, and a function form's sign is the browser's
    // to clamp (`calc(-12px)` computes to `0px` rather than being dropped).
    expect(resolveContentCap("+12px")).toEqual({ cap: "+12px", invalid: false });
    expect(resolveContentCap("calc(-12px)")).toEqual({ cap: "calc(-12px)", invalid: false });
  });

  it("refuses a string the shape check cannot read, instead of emitting it", () => {
    // THE MUTATION: returning `{ cap: value, invalid: true }`. An emitted `'60 vh'` removes the cap
    // and collapses the floor, so a refused value is not passed on.
    for (const value of ["60 vh", "red", "calc(100% - 2rem", "url(x)"]) {
      expect(resolveContentCap(value), value).toEqual({ cap: undefined, invalid: true });
    }
  });

  it("still leaves a shape-valid value the browser will drop to the browser", () => {
    // `isValidCssLength` checks shape only, so an unknown unit passes and the browser judges it.
    // See docs/details/editor-content-height.md.
    expect(resolveContentCap("60quidnicks")).toEqual({ cap: "60quidnicks", invalid: false });
  });
});

/**
 * Every relative colour (`oklch(from …)`) sits behind a feature query: it is newer than
 * `color-mix()`, and beside a `var()` a plain declaration is no fallback, so the colour would
 * vanish. The stylesheets are read from the directory.
 */
describe("every relative colour is behind a feature query", () => {
  function stylesheets(): { path: string; source: string }[] {
    const dir = resolve(process.cwd(), "src/lib/editor");
    return readdirSync(dir)
      .filter((f) => f.endsWith(".css"))
      .sort()
      .map((f) => ({
        path: f,
        source: blankSourceComments(readSource(`${dir}/${f}`)),
      }));
  }

  /**
   * Each relative colour with its line and whether it is in, or is, an `@supports`. A scanner,
   * since braces nest.
   */
  function relativeColours(source: string): { line: number; insideSupports: boolean }[] {
    const out: { line: number; insideSupports: boolean }[] = [];
    const supportsStack: boolean[] = [];
    let buf = "";
    let line = 1;
    for (let i = 0; i < source.length; i += 1) {
      const ch = source[i];
      if (ch === "{") {
        supportsStack.push(/^@supports\b/.test(buf.trim()));
        buf = "";
        continue;
      }
      if (ch === "}") {
        supportsStack.pop();
        buf = "";
        continue;
      }
      if (ch === "\n") line += 1;
      buf += ch;
      if (/\(\s*from\s$/.test(buf)) {
        // Inside an `@supports` block, OR the condition of one: the
        // condition is written BEFORE the block's `{`, so the block is
        // not on the stack yet and the accumulated text is what says
        // which it is.
        out.push({
          line,
          insideSupports: supportsStack.some(Boolean) || /^\s*@supports\b/.test(buf),
        });
      }
    }
    return out;
  }

  it("has no relative colour outside an @supports block", () => {
    const offenders: string[] = [];
    let total = 0;
    for (const sheet of stylesheets()) {
      for (const occurrence of relativeColours(sheet.source)) {
        total += 1;
        if (!occurrence.insideSupports) {
          offenders.push(`${sheet.path}:${occurrence.line}`);
        }
      }
    }
    expect(
      offenders,
      "without @supports, a browser that lacks relative colours gets no colour at all",
    ).toEqual([]);
    // Non-vacuity: the scan found the construct at all.
    expect(total, "the scanner found relative colours").toBeGreaterThan(4);
  });

  it("reads every stylesheet, so a new one is covered for free", () => {
    // The set includes the floating parts.
    const names = stylesheets().map((s) => s.path);
    for (const name of [
      "tokens.css",
      "editor-chrome.css",
      "editor-prose.css",
      "editor-floating.css",
      "editor-floating-panels.css",
      "editor-floating-bubble.css",
      "editor-floating-tables.css",
      "editor-floating-chrome.css",
      "editor-floating-overrides.css",
    ]) {
      expect(names, name).toContain(name);
    }
  });
});
