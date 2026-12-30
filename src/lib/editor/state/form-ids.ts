// DOM ids for the one surface with no component to call `$props.id()` from:
// `code-block-highlight.ts`'s language menu, built imperatively. That menu never
// exists during SSR, which is what makes a module counter safe for it.
// See docs/details/editor-accessibility.md §Per-instance ids.

let uidCounter = 0;

export function nextFormUid(prefix: string): string {
  return `${prefix}-${++uidCounter}`;
}
