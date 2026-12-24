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
  // One normalization for the panel's sticky offset, the readonly find clamp
  // and the shell's `--ed-header-h`: three surfaces that each spelled it, and
  // one of them (`?? 0`) let a NaN/negative host height through.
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
  // The centred counterpart of `clampLeft`, extracted from four call sites
  // that each wrote the same `- width / 2 … + width / 2` round-trip.
  it("leaves a centre that fits untouched", () => {
    expect(clampCenter(512, 200, 1024)).toBe(512);
  });

  it("clamps a centre whose surface would spill off an edge", () => {
    // The right edge lands on 1024 - 8 = 1016, so the centre is 1016 - 100.
    expect(clampCenter(1000, 200, 1024)).toBe(916);
    expect(clampCenter(20, 200, 1024)).toBe(108);
  });

  it("round-trips to the same answer as the hand-written expression", () => {
    // The regression this exists to prevent: a fix to the centring math
    // landing in one of the four copies only.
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
    // `clampLeft` pins the LEFT edge to the margin when the surface cannot
    // fit, so the round-trip puts the centre at `margin + width / 2` and the
    // rendered left edge is back on the margin. PINNING, not centring, is the
    // contract — so a docstring claiming the opposite, describing the
    // naive round-trip as the bug, is describing the answer to itself. The
    // alternative overflows both edges equally; this pins one. The branch is
    // unreachable in practice (the CSS `max-width` guards), so what matters
    // here is that it stays a decision rather than drifting back by accident.
    expect(clampCenter(500, 5000, 1000)).toBe(VIEWPORT_MARGIN_PX + 5000 / 2);
  });

  it("answers the non-finite case with the SAME pin, not a bare margin", () => {
    // A bare margin read as a CENTRE puts the left edge at
    // `margin - width / 2` — off-screen — so the two "I cannot measure this"
    // answers disagreed about where the box lands. One question, one answer.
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
    // Two homes by necessity (TS math + CSS clamp) — this test is the
    // sync pin: changing one without the other fails here. Resolved from
    // the package root (Vite rewrites `import.meta.url` to an http-ish
    // URL under the test transform, so a relative read is unreliable).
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
    // The slash popup is a Svelte-scoped stylesheet, so it was outside the
    // pin above: it carried its own `var(--ed-viewport-margin, 8px)` four
    // times, in a file neither this test nor `media-queries.test.ts` reads.
    // The fallback literal is the thing that can rot — the token name
    // cannot — so this asserts every `var(--ed-viewport-margin, Npx)`
    // fallback anywhere in the module quotes this number.
    // The shared walker, and this fence is the one that reads `server/`:
    // the DOCX writers emit their own inline styling, and a
    // `var(--ed-viewport-margin, Npx)` in one of them is the same drift. It
    // also has to NOT exclude the test files:
    // a fixture quoting a wrong gutter would otherwise fail the module's own fence
    // — the tests are not a stylesheet and must not be policed as one.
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
    // The height axis had NO fallback at any of its four read sites, while
    // the width axis had one at all nine of its — and the asymmetry is a
    // defect rather than a difference, because the two axes fail the SAME
    // way.
    //
    // A use site outside the four token roots resolves an undeclared custom
    // property to nothing, and a `max-` property whose value is invalid at
    // computed-value time hands back its initial: `none`. So the guard
    // DISAPPEARS rather than clamping — which is precisely what the width
    // axis's fallback prevents and what the height axis's absence allowed.
    //
    // The slash popup is where it bites hardest: it mounts on `document.body`
    // outside the wrapper, so it is the surface a host is most likely to
    // render without `tokens.css`, and a host that did got a working width
    // cap and NO height cap — a ~45-row list rendering at full height,
    // off-screen.
    //
    // The existing fence above checks that a fallback QUOTES the token's
    // value; it cannot see a fallback that is ABSENT, which is the half that
    // was missing. This is the other half.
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
 * Every file that can EMIT a `var(--ed-*, …)` with a fallback literal —
 * `.ts` included, not just stylesheets — and every file that can carry a bare
 * colour literal (the companion fence below). Module scope, because two
 * describes read it and a per-describe copy is the drift this file exists to
 * catch.
 *
 * It was `.css`/`.svelte` only, which is a fence that reads the majority of
 * the sources and calls itself covered. The module emits CSS from a `.ts`
 * file in two places, and the first is the highest-consequence literal in it:
 * the image node's inline `style:` in `extensions.ts`, whose `var()` is the
 * only thing keeping the authored colour from rendering as `inherit` in the
 * server DOCX export and in a host rendering a bare fragment with no
 * stylesheet at all. `placement.ts`'s `SLASH_POPUP_Z_INDEX` is the other.
 *
 * `server/` is EXCLUDED here, and the reason is the opposite of the
 * `--ed-viewport-margin` fence's in this same file: that one reads the server
 * tree because the DOCX writers are a place a `var()` fallback can appear, and
 * this one does not because the fallback rule is about what a BROWSER cascade
 * resolves and the server never runs one. Both policies live in
 * `fence-blank.ts`'s `MODULE_WALKER_USERS`, with a test that reads the list, so
 * "which fence scans `server/` and why" has one answer instead of five private
 * `walk` closures and a comment on each.
 */
function moduleStylesheets(): string[] {
  return walkModule([".css", ".svelte", ".ts"], { includeServer: false }).map((f) => f.path);
}

describe("every var() fallback quotes a value tokens.css declares", () => {
  // A `var(--ed-*, <fallback>)` second argument is a DUPLICATE of the token
  // value, not an alternative — and nothing checked it, so the copies rotted
  // silently. The slash popup's scoped stylesheet had drifted three ways: a
  // popover ink that was not the popover ink (`#171717` against a `#0a0a0a`
  // token), a focus ring at 2.5:1 against white where the token is 7.8:1
  // (below the 3:1 non-text floor, and the token belongs to the
  // DARK branch's muted), and a muted hard-coded to Tailwind `neutral-500`.
  //
  // All three were unreachable in the shipped build — `.sc-pop` is one of the
  // four scopes the tokens are declared on — which is exactly why they were
  // invisible, and also why they had to be fixed rather than deleted: a ported
  // host that loads the popup without `tokens.css` gets the fallbacks.
  //
  // The rule this enforces: the token NAME cannot rot, so it is not checked;
  // the fallback LITERAL is the copy that can, so it is.

  /** Host-set chrome metrics: read from a host custom property, never ours. */
  const HOST_OWNED = new Set(["--ed-header-h", "--ed-toolbar-h", "--ed-below-h"]);
  /**
   * A token whose fallback is its own GENERIC TAIL, and therefore not a copy
   * that can rot.
   *
   * `--ed-font-mono` ends in `monospace` BY DEFINITION, so
   * `var(--ed-font-mono, monospace)` renders exactly what the token renders
   * when the token is missing — which is the whole job of a fallback.
   *
   * The four sites that used to spell the entire seven-family stack out as
   * their fallback were the module's own four-times-repeated stack coming back
   * in the shape the fence was built to protect: a ~5-line literal each, and a
   * retune of `--ed-font-mono` meant editing the token plus four copies. The
   * fence could not object, because a verbatim copy DOES quote the declared
   * value. A one-word tail cannot drift, so the copy is not worth having.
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
   * Resolve nested `var(--ed-x, …)` inside a value to `--ed-x`'s own declared
   * value, so a fallback and the token it copies are compared on the same
   * footing. Needed because `--ed-ring-outline` is itself declared as
   * `2px solid var(--ed-ring)`: a use site's `2px solid var(--ed-ring, #525252)`
   * is that value plus a defensive fallback for the inner token, and string
   * equality alone would call the two different.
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
    // Which file TYPES the fence reads. It was stylesheets only, which is a
    // fence that covers the majority of the sources and calls itself covered;
    // `.ts` is where the module emits the two literals with the most
    // consequence (`extensions.ts`'s inline node style, `placement.ts`'s
    // stacking token). Asserted so the glob cannot quietly narrow back.
    const extensions = new Set(moduleStylesheets().map((f) => f.slice(f.lastIndexOf(".") + 1)));
    for (const ext of ["css", "svelte", "ts"]) {
      expect([...extensions].includes(ext), `the fence does not read .${ext}`).toBe(true);
    }
    for (const file of moduleStylesheets()) {
      const rel = file.slice(resolve(process.cwd(), "src/lib/editor").length + 1);
      // Comments blanked first, because this fence counts
      // a docstring that writes out `var(--ed-x, #abc)` as a real fallback, so
      // the error direction here is a FALSE POSITIVE rather than a miss — safe,
      // and still wrong: it makes the fence's own report lie about how much it
      // checked, and this file's docstrings quote fallbacks deliberately (see
      // `resolveNested` two functions down). The same `fence-blank` reader the
      // other fences use, so one blanking discipline answers for all of them.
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
  // The fence above reads `var(--ed-*, <fallback>)` and nothing else, so the
  // one form of token-drift it structurally cannot see is a bare literal. The
  // find decorations were eight of them: `rgb(245 158 11 / α)` beside
  // `color-mix(in srgb, var(--ed-find-match) α, transparent)`, where
  // `245 158 11` IS `--ed-find-match`'s light value. Retuning the token moves
  // the color-mix line and strands the fallback beside it on a stale hue — in
  // precisely the color-mix-less webview the fallback exists to serve, which is
  // also the one nobody tests in. Fixed by declaring `--ed-find-rgb` (the
  // channel triplet) in the theme branch, so the hue is written once.
  //
  // The rule is deliberately narrow, because a broad "no literals in CSS" ban
  // would fail on work the module has already reasoned about: the `color-mix`
  // partners mix toward pure `#000`/`#fff`, which no token declares, so they are
  // not copies of anything. What is banned is the actual defect — a literal
  // that is a COPY of a value tokens.css declares, which puts one colour in two
  // homes with nothing tying them. A literal matching no token is a value this
  // module chose here, which is a decision rather than a copy. (The `hljs-*`
  // syntax hexes are not literals at a use site at all — they are
  // `var(--ed-code-*, …)` reads, which `withoutVarFallbacks` blanks, so their
  // drift is fenced where the token lives, in tokens-contrast.test.ts.)

  /**
   * The source with every `var(--ed-x, …)` fallback removed, paren-counted.
   *
   * A literal that is a `var()` fallback belongs to the fence ABOVE, which reads
   * those across nested parens and resolves nested tokens. Blanking the whole
   * `var()` keeps one owner per form — and the blanking has to count parens like
   * the fence does, because the popup's shadow fallback is a multi-line pair
   * whose first `rgb(...)` closes before the `var(` does. A non-greedy closer
   * stops there and exposes the second shadow's channels as a bare literal, so
   * the count it reports is the count of the exemptions it failed to honour.
   *
   * Ranges are collected before anything is rewritten, because mutating the
   * string from inside its own `replace` callback puts the scanner and the
   * output in different coordinate spaces — which produced thirteen and then
   * zero, from the same source.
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
   * `#rgb`/`#rrggbb` and `rgb(r g b)`/`rgba(r,g,b)` → `r g b`, with the offset
   * each was found at. The offset is load-bearing: the `color-mix` test has to
   * ask about the literal's POSITION, so searching the raw
   * source for a string found in a blanked one cannot answer it.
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
   * A COLOUR token, and only a colour token: one whose WHOLE declaration is
   * exactly one colour literal. `--ed-shadow-sm` embeds `rgb(0 0 0 / 0.4)` but
   * is a shadow, and nothing licenses `background: rgb(0 0 0 / 0.4)` — so the
   * distinction is the declaration's shape, not its name. A name test was the
   * first attempt and it was wrong twice over: a negative lookahead after an
   * optional group lets the engine skip the group and match anyway.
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
   * Files whose colours are CONTENT, not this module's theme, so a value
   * coinciding with a token is not a copy of one. Asserted non-empty, and
   * asserted to resolve — a typo in a path would otherwise silently widen the
   * fence's reach rather than narrow it.
   *
   * `constants.ts` holds the authored swatch palettes (`TEXT_COLORS`,
   * `HIGHLIGHT_COLORS`, `COLOR_NAMES`) and the code-language palette. Those are
   * values a USER applies to their content: `#f59e0b` is in the text palette
   * because it reads as amber on white, which is the same reason
   * `--ed-find-match` is that hue — but retheming the find decoration must not
   * move a user's swatch, and editing the swatch palette must not restyle find.
   * Coupling them would be the bug, not the fix.
   */
  const CONTENT_PALETTES = new Set(["constants.ts"]);

  /**
   * A `color-mix()` partner is a DERIVATION INPUT, not a declaration. The two
   * authored-colour rules mix toward pure `#000`/`#fff` to derive a readable
   * variant, deliberately in BOTH themes (a dark-mode tint still mixes toward
   * white to stay legible) — the opposite of a theme-branched token, which is
   * what `--ed-border` is.
   *
   * Depth-counted, not `indexOf(')')`: those rules pass
   * `var(--ed-authored-color)` BEFORE the partner, so the first closer after
   * `color-mix(` closes that call and the literal looks like a sibling.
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
    // The fence must not pass by reading nothing. 2 is what is actually left
    // after the structural exclusions, and naming the composition is the
    // point: the two `color-mix` partners. The `hljs-*` syntax colours are
    // `var(--ed-code-*, <fallback>)` reads, which `withoutVarFallbacks`
    // blanks, so their drift is fenced where the token is declared —
    // tokens-contrast.test.ts measures every `--ed-code-*` family against the
    // `pre` background in both themes. A round number would be a guess, and a
    // guess here is how the next narrowing goes unnoticed.
    expect(checked).toBeGreaterThanOrEqual(2);
    // The exemptions must not become the hole the fence is written around.
    expect(CONTENT_PALETTES.size).toBeGreaterThan(0);
    for (const rel of CONTENT_PALETTES) {
      expect(existsSync(resolve(process.cwd(), "src/lib/editor", rel))).toBe(true);
    }
  });
});

describe("getViewport", () => {
  // This function is the single viewport read for FIVE production call sites
  // (panel state, the context bubble, the table handles, the code-language
  // menu, find) and it had no test at all. jsdom provides no
  // `window.visualViewport`, so every suite that reached it transitively
  // exercised only the `innerWidth` fallback — the branch the function exists
  // for (a mobile on-screen keyboard, pinch-zoom) had never once run.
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
    // The clamps consume layout-viewport coordinates (rects and tiptap's
    // `coordsAtPos`), so a pinch-zoom-out reading — wider and taller than the
    // layout viewport — is not a coordinate bound at all. Taking it put panels
    // past the right/bottom edges of the page they are positioned in.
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
    // `visualViewport.height` is a SIZE, positioned at `offsetTop`. A scrolled,
    // zoomed page has the visual viewport starting partway down, so the visible
    // area ends at `offsetTop + height` — the coordinate the clamps compare
    // against.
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
    // The `0` half of the hazard the finite check only half-closed. A webview
    // that has not laid out reports `{0, 0}`, and `Number.isFinite(0)` is
    // `true`, so the finite test TOOK it: `clampLeft` pins every panel to the
    // 8px margin, `clampCenter` pins every bubble to `margin + width / 2`,
    // `attachBelowOrFlipAbove` puts the panel at the top of the screen, and
    // `bubbleFlipFor` stops flipping — five surfaces, one bad read. Every
    // clamp reads a small viewport as "the surface does not fit", so for a
    // 0-sized one that means "it fits nowhere". The layout viewport is the
    // honest answer until the visual one exists.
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
    // The positive guard must not swallow the branch the function exists
    // for: a keyboard-open phone reports 0.6px of height, and that is the
    // read that keeps a panel on screen.
    Object.defineProperty(window, "visualViewport", {
      value: { width: 390.4, height: 100.6 },
      configurable: true,
    });
    expect(getViewport()).toEqual({ width: 390, height: 101 });
  });
});

describe("reposition epsilon", () => {
  it("is the single shared sub-pixel tolerance", () => {
    // Two floating targets re-derive their position on every scroll/resize
    // frame (the tooltip's re-clamp, the bubble's reposition) and both hold
    // the surface in one replace-whole signal. The tolerance is named and
    // exported so the two cannot drift into different values — and so it is
    // not an inline `0.5` in either file again.
    expect(REPOSITION_EPSILON_PX).toBe(0.5);
  });
});

/**
 * "What is this rect's midpoint" has ONE spelling in the module.
 *
 * Nine sites across six files once answered it in-line, in four different
 * shapes, and none of them was wrong — so a future in-line spelling compiles,
 * type-checks and passes every other test here. The rule therefore has to be
 * WALKED, not asserted per value.
 *
 * The four shapes, all of which this fence must catch:
 *
 *   1. `left + width / 2`
 *   2. `(left + right) / 2`
 *   3. `top + (bottom - top) / 2`
 *   4. `top + height / 2`
 *
 * Shape 4 is why the non-vacuity half matters here. A fence that bans three
 * shapes and whose own "fails on what it bans" test asserts
 * those same three leaves the FOURTH shape matching no arm: the fence walks
 * `table-handles.ts`, and reported zero offenders while
 * `y: cell.rect.top + cell.rect.height / 2` sat live in it. A fence whose
 * non-vacuity test enumerates the same list as the fence has one list's worth
 * of coverage no matter how many arms it has.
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
    // The shape the previous fence could not see. `top + height / 2` matches
    // neither arm 1 (which requires the literal token `left`) nor arm 3
    // (which requires parenthesised subtraction).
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
    // The non-vacuity half, and the lesson: this must assert a DIFFERENT set of
    // inputs than the fence walks. Asserting the same three
    // shapes the fence bans leaves the fourth uncovered on both sides.
    const banned = (raw: string) => MIDPOINT_SHAPES.some(({ re }) => re.test(raw));
    // One input per banned shape, including the one that slipped through.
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
 * Every ROOT box family declares `box-sizing: border-box`, for itself and for
 * its descendants.
 *
 * **`tokens.css` claimed a fence here for several passes, and no test in the
 * repo read `box-sizing` at all** — `grep -rn "box-sizing" --include='*.ts'
 * src/` returned zero. The claim was load-bearing: that pass added the rules
 * precisely because every dimension in the module is authored as a border box, and
 * the decisive case is `.ed-panel`'s own `max-width: calc(100dvw - 16px)` guard,
 * whose `padding: 0.5rem` plus 1px border fall OUTSIDE that clamp under
 * `content-box` — the guard inverts into the overflow it exists to prevent, on
 * exactly the narrow viewports that motivated it.
 *
 * ## What this fence checks, and what it deliberately does not
 *
 * The claim this replaces was *"fails if no `box-sizing: border-box` rule's
 * subject is a prefix of that rule's subject"* — a derived check over every
 * dimensioned rule. **That check cannot be built here, and the reason belongs in
 * the record because it is a property of this module, not of the fence.**
 *
 * The module's stylesheets are UNSCOPED. `.ed-in` and `.ed-tb` name no ancestor and
 * rely on the DOM nesting instead — which is
 * the portability contract `editor-chrome.css` states at the top ("keep it at a
 * single class and let source order decide"). So "is this element inside
 * `.tiptap-wrap`?" has no answer in the selector text at all, and a prefix test
 * reports every unscoped rule in the module as an offender.
 *
 * A prefix test broad enough to catch that reports 26 offenders, nearly all of
 * them correct code. Widening it until it stops crying wolf would mean walking
 * the DOM, which a textual CSS fence cannot do. So the check is narrowed to the
 * half that IS answerable from source — and it is the half with the real defect.
 *
 * ## The half that is answerable, and the defect it found
 *
 * A family that can render OUTSIDE `.tiptap-wrap` cannot inherit the wrap's
 * `box-sizing`, so it needs its own root rule. And a root rule alone is not
 * enough: it styles the element and nothing inside it.
 *
 * `.code-lang-menu` had a root rule and NO descendant arm, so the menu element
 * itself was a border box while every row inside it was `content-box` — and
 * `code-block-highlight.ts` mounts that menu on `document.body` for any host that
 * renders no wrap, which is the portable case the module exists for. The casualty
 * is `.code-lang-opt`: `width: 100%` plus `padding: 0.25rem 0.5rem` inside an
 * `overflow-y: auto` parent, which forces `overflow-x: auto` and grows a
 * horizontal scrollbar that clips the labels.
 *
 * That defect is invisible to a reader checking the rule that NAMES
 * `.code-lang-menu`, because that rule exists and does apply to it. Only the
 * absence of the descendant arm gives it away — which is why the descendant half
 * is asserted separately rather than as part of "is a root".
 */
describe("every root box family is a border box, itself and its descendants", () => {
  const ROOT = resolve(process.cwd(), "src/lib/editor");
  const TOKENS_SRC = readSource(`${ROOT}/tokens.css`);
  // The same source with its comments removed. The rule's own docstring mentions
  // the property by name, and a fence that reads the raw file can land inside
  // that docstring — so the comments go BEFORE the index walk, not after the
  // slice. Stripping afterwards is too late: the slice has already started
  // inside the comment.
  const TOKENS_CSS = TOKENS_SRC.replace(/\/\*[\s\S]*?\*\//g, "");

  // The three families that need their OWN rule. `.sc-pop` is deliberately absent:
  // it is a DESCENDANT of `.sc-portal`, so that family's descendant arm already
  // covers it, and listing it would demand a second, redundant arm. The fence
  // below asserts that relationship instead of restating it as a peer.
  const ROOT_FAMILIES = [".tiptap-wrap", ".sc-portal", ".code-lang-menu"];

  // The rule that sets the property: its selector list AND its declaration.
  //
  // `lastIndexOf` rather than `indexOf` because the rule's own docstring mentions
  // the property by name — reading the first occurrence would fence a COMMENT,
  // which is the mistake this file's other fences exist to avoid. The comments
  // are stripped before the walk for the same reason: a slice taken from the raw
  // file starts inside the docstring, so the fence would read the prose.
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
    // The half that was missing, and the half a root-only check cannot see: a
    // family with a root rule and no descendant arm looks completely correct
    // from the outside and fails only on the elements INSIDE it.
    for (const family of ROOT_FAMILIES) {
      const escaped = family.replace(".", "\\.");
      expect(
        TOKENS_SRC,
        `${family} carries a \`:where(*)\` descendant arm — a root rule alone leaves its children content-box`,
      ).toMatch(new RegExp(`${escaped}\\s*:where\\(\\*`));
    }
  });

  it(".sc-pop is covered by an ancestor arm rather than needing its own", () => {
    // The relationship stated rather than restated. `.sc-pop` mounts INSIDE
    // `.sc-portal` (`slash-command.svelte.ts` creates the wrapper and mounts the
    // component into it), so `.sc-portal :where(*)` already reaches it. Giving
    // it its own descendant arm would be a second spelling of one rule.
    expect(TOKENS_SRC, ".sc-pop still has its own ROOT rule").toMatch(/^\.sc-pop,/m);
    expect(borderBoxRule(), "and that root rule is in the same block").toContain(".sc-pop");
  });

  it("the module spells no raw content-box that would defeat this", () => {
    // A `content-box` anywhere re-opens that bug from the other direction, and
    // nothing else here would see it: the root and descendant arms
    // are all `border-box`, so the list reads as intact.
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
 * "Could the browser read this?" and "can the editor's cap use this?" are two
 * questions, and the second one has a silent failure the first cannot see.
 *
 * `max-height` cannot be negative, and a negative cap is worse than a dropped
 * declaration: the same value feeds the template's
 * `min(var(--ed-doc-min-h), …)` floor, so `-12` removed the cap AND collapsed
 * the document's minimum height. Measured in Chrome, which is why the values
 * below are the ones they are: `max-height: -12px` computes to `none` and
 * `min-height: min(400px, -12px)` computes to `0px`.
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
    // THE MUTATION THIS GUARDS: returning `{ cap: value, invalid: true }` for
    // this arm. The value feeds the template's `min(var(--ed-doc-min-h), …)`
    // floor, so an emitted `'60 vh'` removes the cap (the browser drops the
    // `max-height`) AND collapses the floor (the `min()` is invalid at
    // computed-value time) — the same double loss a negative cap caused, and
    // the arm right above this one was already fixed for it. `invalid` now
    // means "refused", so it cannot disagree with the cap it describes.
    for (const value of ["60 vh", "red", "calc(100% - 2rem", "url(x)"]) {
      expect(resolveContentCap(value), value).toEqual({ cap: undefined, invalid: true });
    }
  });

  it("still leaves a shape-valid value the browser will drop to the browser", () => {
    // The residue, stated rather than silently claimed away: `isValidCssLength`
    // is a SHAPE check, so an unknown unit passes it. Nothing on this side can
    // run the CSS grammar, and the cap/floor coupling means such a value can
    // still collapse the floor — see docs/details/editor-placement.md.
    // NOTE the missing space: `'60 quidnicks'` is NOT shape-valid (`60` is a
    // number, `quidnicks` an ident), which is why it is refused above. The
    // shape-valid unknown unit is the one the browser gets to judge.
    expect(resolveContentCap("60quidnicks")).toEqual({ cap: "60quidnicks", invalid: false });
  });
});

/**
 * Every `color-mix()` value is an ENHANCEMENT behind a feature query.
 *
 * **A two-declaration pair ("plain first, `color-mix()` second") is INERT
 * whenever the plain half contains a `var()` — and in this module it always
 * does, because the plain half is a token read.**
 *
 * The mechanism, which is the same one the module already recorded for the
 * `vh`/`dvh` pair in `editor-chrome.css` and fixed there by moving the value
 * into a token behind `@supports`: both halves are then unchecked at PARSE
 * time (a declaration containing `var()` is not grammar-checked until its
 * value is computed), so the cascade discards the plain half outright and it
 * never becomes a candidate; only the winner's value is computed, and there
 * the unsupported function makes the declaration invalid AT COMPUTED-VALUE
 * TIME → `unset` → `initial`. The plain value never paints.
 *
 * The measured consequences, in an engine without `color-mix()`: the
 * find-and-replace highlight was a TRANSPARENT background with no box-shadow
 * (the bar reported "3 matches" and the document showed none), the loading
 * skeleton card was transparent, the primary button's hover fill vanished,
 * and the table band preview lost its background AND its outline.
 *
 * So the fence is on the SHAPE of the mechanism — "every `color-mix()` is
 * inside an `@supports` block" — because that is the property whose absence
 * has an observable consequence, and because the pair-shape alternative
 * ("the plain half must not contain a `var()`") would be satisfied by a
 * fallback that reads a literal, which is the drift the token fence above
 * exists to prevent.
 *
 * It reads the module's stylesheets DERIVED from the directory, for the reason
 * `media-queries.test.ts` gives: a fence over an enumerated list has checked
 * the list, not the space.
 */
describe("every color-mix() is behind a feature query", () => {
  /** The stylesheets, DERIVED from the directory rather than enumerated. */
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
   * One `color-mix()` occurrence, with the line it is on and whether it is
   * inside an `@supports` block (or IS an `@supports` condition).
   *
   * A SCANNER and not a regex, because the question is a question about
   * NESTING: `@supports` blocks contain rules, and a rule's declaration is
   * inside the block while the block's own CONDITION is not. A regex cannot
   * count braces.
   */
  function colorMixOccurrences(source: string): { line: number; insideSupports: boolean }[] {
    const out: { line: number; insideSupports: boolean }[] = [];
    const supportsStack: boolean[] = [];
    let buf = "";
    let line = 1;
    let recent = "";
    for (let i = 0; i < source.length; i += 1) {
      const ch = source[i];
      if (ch === "{") {
        supportsStack.push(/^@supports\b/.test(buf.trim()));
        buf = "";
        recent = "";
        continue;
      }
      if (ch === "}") {
        supportsStack.pop();
        buf = "";
        recent = "";
        continue;
      }
      if (ch === "\n") line += 1;
      buf += ch;
      recent = (recent + ch).slice(-"color-mix(".length);
      if (recent === "color-mix(") {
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

  it("has no color-mix() outside an @supports block", () => {
    const offenders: string[] = [];
    let total = 0;
    for (const sheet of stylesheets()) {
      for (const occurrence of colorMixOccurrences(sheet.source)) {
        total += 1;
        if (!occurrence.insideSupports) {
          offenders.push(`${sheet.path}:${occurrence.line}`);
        }
      }
    }
    expect(
      offenders,
      "a color-mix() outside an @supports block is INERT wherever the plain half is a token read",
    ).toEqual([]);
    // Non-vacuity: the scan has to have found the construct at all. A
    // scanner that matched nothing would report an empty offender list and
    // pass — the shape of a fence that cannot fail.
    expect(total, "the scanner found color-mix() declarations").toBeGreaterThan(8);
  });

  it("reads every stylesheet, so a new one is covered for free", () => {
    // The derived set must include the floating parts — five files, and a
    // hand-written list is the shape that goes stale.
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
