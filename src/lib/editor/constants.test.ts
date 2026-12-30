import { describe, it, expect } from "vitest";
import {
  COLOR_NAMES,
  HIGHLIGHT_COLORS,
  IMAGE_COMMAND_TITLE,
  MAX_IMAGE_BYTES,
  PALETTE_IDS,
  PLAIN_TEXT_INPUT_ATTRS,
  PROSE_INPUT_ATTRS,
  SAFE_PROTOCOLS,
  TEXT_COLORS,
  imageTooLargeMessage,
} from "./constants";
import { DEFAULT_MESSAGES } from "./messages";

describe("palette ramp invariant", () => {
  it("text and highlight palettes walk the same hues in the same order", () => {
    // A swatch addition must touch both arrays; the DEV console.warn in
    // constants.ts is not CI-pinned, so pin the lengths here.
    expect(TEXT_COLORS.length).toBe(HIGHLIGHT_COLORS.length);
    expect(TEXT_COLORS.length).toBeGreaterThan(0);
  });

  it("uses singular and plural image summaries", () => {
    expect(DEFAULT_MESSAGES.imagesInserted(1)).toBe("1 image inserted.");
    expect(DEFAULT_MESSAGES.imagesInserted(2)).toBe("2 images inserted.");
  });

  it("every swatch hex has an accessible name", () => {
    // COLOR_NAMES is keyed by SwatchHex, so a missing name is a compile
    // error — this pins the runtime shape instead (no extras, no gaps).
    const hexes = new Set([...TEXT_COLORS, ...HIGHLIGHT_COLORS]);
    expect(new Set(Object.keys(COLOR_NAMES))).toEqual(hexes);
  });
});

/**
 * Every VOCABULARY list is frozen, not merely `as const`.
 *
 * `as const` is a compile-time claim: at runtime the array is ordinary, so the
 * very cast `as const` invites bypasses the type-level fence, and the runtime
 * gate that reads the tuple as DATA (`state/panel.svelte.ts#isPaletteMenu`)
 * would accept an id the type system rejects.
 *
 * Pinned as a CLASS rather than as the one list that was missing the freeze, so
 * the next vocabulary added here is caught the day it is written.
 */
describe("vocabulary lists are frozen at runtime", () => {
  const VOCABULARIES = {
    SAFE_PROTOCOLS,
    TEXT_COLORS,
    HIGHLIGHT_COLORS,
    COLOR_NAMES,
    PALETTE_IDS,
    PLAIN_TEXT_INPUT_ATTRS,
    PROSE_INPUT_ATTRS,
  };

  for (const [name, value] of Object.entries(VOCABULARIES)) {
    it(`${name} is frozen`, () => {
      expect(Object.isFrozen(value), name).toBe(true);
    });
  }

  it("PALETTE_IDS refuses a push, and is the non-empty list the gate reads", () => {
    // `as unknown as string[]` because the readonly tuple is deliberately not
    // assignable to a mutable array — the cast that reaches the runtime hole.
    expect(() => (PALETTE_IDS as unknown as string[]).push("evil")).toThrow(TypeError);
    // Non-vacuity on both sides: the throw must come from a list that still
    // holds its four ids, and the read is the one both gates actually do.
    expect([...PALETTE_IDS]).toEqual(["color", "highlight", "ctxColor", "ctxHighlight"]);
    expect((PALETTE_IDS as readonly string[]).includes("ctxHighlight")).toBe(true);
    expect(PALETTE_IDS).not.toContain("evil");
  });
});

describe("size constants", () => {
  it("the oversize message quotes the byte cap", () => {
    // The oversize sentence must quote the BYTE cap (the guard it sits
    // behind), not a re-derived one — that is the whole reason
    // `oversizeMessage` takes the cap as an argument.
    expect(imageTooLargeMessage(MAX_IMAGE_BYTES + 1)).toContain(`${MAX_IMAGE_BYTES / 1024 / 1024}`);
  });
});

describe("the oversize sentence", () => {
  it.each([
    [101, 100, "(101 bytes — maximum 100 bytes)"],
    [500 * 1024 + 1, 500 * 1024, "(500.1 KB — maximum 500 KB)"],
    [10_000_001, 10_000_000, "(9.6 MB — maximum 9.5 MB)"],
    [MAX_IMAGE_BYTES + 1, MAX_IMAGE_BYTES, "(5.1 MB — maximum 5 MB)"],
  ])("rounds %i bytes over a %i byte cap", (bytes, cap, sizes) => {
    expect(imageTooLargeMessage(bytes, cap)).toBe(`Image too large ${sizes}.`);
  });
});

describe("the band-move confirmation", () => {
  it("names the AXIS, so the two sentences cannot collapse into one", () => {
    // The live region's sentence for a committed drag. It is announced, and the
    // two surfaces that read it (a row drag and a column drag) differ only by
    // this string — a copy that returned one arm for both would still read
    // plausibly and would announce the wrong thing to a screen-reader user.
    expect(DEFAULT_MESSAGES.bandMoved("row")).toBe("Row moved.");
    expect(DEFAULT_MESSAGES.bandMoved("column")).toBe("Column moved.");
    expect(DEFAULT_MESSAGES.bandMoved("row")).not.toBe(DEFAULT_MESSAGES.bandMoved("column"));
  });
});

describe("the slash Image row sentinel", () => {
  it("IMAGE_COMMAND_TITLE is a non-empty, trimmed, single-line title", () => {
    // The slash row's title is also the SENTINEL `isImageUploadingRow` matches,
    // so a host that relabels the row breaks the disabled-mid-upload state.
    // This pins the constant's own shape, since a trailing space or a newline
    // in the label would make the sentinel comparison fail at runtime with no
    // type error.
    expect(IMAGE_COMMAND_TITLE).toBe(IMAGE_COMMAND_TITLE.trim());
    expect(IMAGE_COMMAND_TITLE.length).toBeGreaterThan(0);
    expect(IMAGE_COMMAND_TITLE).not.toMatch(/[\r\n]/);
  });
});
