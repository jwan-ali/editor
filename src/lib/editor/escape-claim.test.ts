import { describe, expect, it } from "vitest";
import { blankSourceComments, moduleSources } from "./testing/fence-blank";

// A surface that closes on Escape and does not claim the press also closes the kit dialog around
// the editor. No unit test can see that: it is listener order on a real `document`.
// The tooltip is the exception, and lets the press through on purpose, as the kit's own does.
const PASSES_ESCAPE_ON = ["state/tooltip.svelte.ts"];

const COMPARES_ESCAPE = /\bkey\s*(?:===|!==)\s*'Escape'/;

describe("every surface that closes on Escape claims the press", () => {
  const handlers = moduleSources(["ts", "svelte"], { includeServer: false })
    .map(({ rel, source }) => ({ rel, code: blankSourceComments(source) }))
    .filter(({ code }) => COMPARES_ESCAPE.test(code));

  it("finds the handlers, so the check below is not passing by absence", () => {
    expect(handlers.length).toBeGreaterThanOrEqual(7);
  });

  it("claims in every file that reads the key", () => {
    const silent = handlers
      .filter(({ rel, code }) => !PASSES_ESCAPE_ON.includes(rel) && !code.includes("claimEscape("))
      .map(({ rel }) => rel);
    expect(silent).toEqual([]);
  });
});
