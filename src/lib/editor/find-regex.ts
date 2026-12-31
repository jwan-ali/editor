// Whether the find bar accepts a pattern. The search runs on RE2JS, which differs from `RegExp`, so
// its own compiler has to answer. That is tiptap code, so `mount-editor.ts` hands it over here;
// until then `RegExp` answers. See docs/details/editor-find-replace.md §"The regex gate".

/** Does this term compile? */
type FindRegexValidator = (term: string, caseSensitive: boolean) => boolean;

let validator: FindRegexValidator | null = null;

/** Set the compiler, or clear it with `null`. One for the page: every editor has the same. */
export function setFindRegexValidator(next: FindRegexValidator | null): void {
  validator = next;
}

/** Whether the platform engine can compile `term` — the fallback gate. */
function compilesNatively(term: string): boolean {
  try {
    new RegExp(term);
    return true;
  } catch {
    // `new RegExp` throwing IS the syntax check: the catch is the answer, not a swallowed fault.
    return false;
  }
}

/** Does the engine that will run the search accept `term`? */
export function isSupportedFindRegex(term: string, caseSensitive: boolean): boolean {
  return validator ? validator(term, caseSensitive) : compilesNatively(term);
}
