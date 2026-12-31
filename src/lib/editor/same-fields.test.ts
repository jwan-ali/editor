import { expect, it } from "vitest";
import { sameFields } from "./same-fields";

it("compares every field, and only those", () => {
  const box = { x: 1, y: 2 };
  expect(sameFields(box, { ...box })).toBe(true);
  expect(sameFields(box, { x: 1, y: 3 })).toBe(false);
  expect(sameFields<{ x?: number }>({}, { x: undefined }), "a field more").toBe(false);
  expect(sameFields<{ x?: number }>({ x: undefined }, {}), "a field less").toBe(false);
  // Or a value that is not a number would never equal itself, and render every time.
  expect(sameFields({ x: NaN }, { x: NaN })).toBe(true);
});

it("takes null for equal to null only", () => {
  expect(sameFields(null, null)).toBe(true);
  expect(sameFields(null, { x: 1 })).toBe(false);
  expect(sameFields({ x: 1 }, null)).toBe(false);
});
