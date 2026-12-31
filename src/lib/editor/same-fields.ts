/**
 * Equal in every own field. For plain values that are computed again and again: writing an equal one
 * to a `$state.raw` would render again. Not for a `DOMRect`, whose fields are not its own.
 */
export function sameFields<T extends object>(a: T | null, b: T | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  const fields = Object.keys(b) as (keyof T)[];
  return (
    fields.length === Object.keys(a).length &&
    fields.every((field) => Object.is(a[field], b[field]))
  );
}
