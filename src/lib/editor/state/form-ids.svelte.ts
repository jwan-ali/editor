// Per-instance DOM id allocation for the editor's forms.
//
// `onMount`, never init: a counter read at render time drifts across SSR
// requests, so server HTML and the client's first render would disagree. Both
// see `null` (the id is omitted and the control keeps its `aria-label`), then
// each mounted instance takes a unique prefix.
// See docs/details/editor-accessibility.md §Per-instance ids.
import { onMount } from "svelte";

let uidCounter = 0;

/**
 * Allocate a unique id prefix for one mounted component, plus derived ids for
 * its sub-elements.
 *
 * ```ts
 * const ids = createFormIds('ed-link');
 * // ids.uid        → 'ed-link-1' after mount (null before)
 * // ids.id('url')  → 'ed-link-1-url' (undefined before mount)
 * ```
 */
export function createFormIds(prefix: string) {
  let uid = $state<string | null>(null);
  onMount(() => {
    uid = `${prefix}-${++uidCounter}`;
  });
  return {
    get uid() {
      return uid;
    },
    /** `undefined` before mount, so the attribute is simply omitted. */
    id: (suffix: string) => (uid ? `${uid}-${suffix}` : undefined),
  };
}

/** The same allocation for a surface that is NOT a component (`code-block-highlight.ts`'s
 * language menu, built imperatively). Safe under SSR only because that menu never
 * exists during SSR — a fact about the caller, which is why the id is passed in
 * explicitly rather than allocated. */
export function nextFormUid(prefix: string): string {
  return `${prefix}-${++uidCounter}`;
}
