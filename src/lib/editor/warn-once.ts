import { DEV } from "esm-env";

/** Plain, not reactive: it is written from `$derived`s, where a reactive write throws. */
const warned = new Set<string>();

/** Warn in DEV, once per `key`. For a fault found while rendering, which would otherwise be
 * reported again at every caret move. */
export function warnOnce(key: string, message: string): void {
  if (!DEV || warned.has(key)) return;
  warned.add(key);
  console.warn(message);
}

/** Tests only, so that one case's key does not silence the next. */
export function resetWarnOnceLedger(): void {
  warned.clear();
}
