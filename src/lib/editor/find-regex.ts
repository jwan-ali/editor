// The find bar's REGEX VALIDATOR — a seam between the state layer and the
// tiptap layer, for the same reason `slash-handlers.ts` is one.
//
// The engine that compiles a regex-mode term is RE2JS, not the platform's
// `RegExp`, so the gate has to be the extension's OWN compiler: a local
// `new RegExp(term)` answers a different question and both refused patterns
// RE2 accepts and accepted ones the search then silently never ran ("No
// results" for a pattern that was never searched). It cannot be imported here
// — a tiptap VALUE import would put the whole graph in the eager host barrel —
// so `mount-editor.ts` installs the compiler through `setFindRegexValidator`.
// Without one installed the gate is the platform engine: conservative, and the
// only one the standalone state layer has.
//
// The measurement table and the three false-answer cases are in
// docs/details/editor-find-replace.md §"The regex gate".

/** The extension's compiler, as the seam speaks it: does this term compile?
 *
 * NOT exported: `setFindRegexValidator` is the seam, and a caller passes a
 * function literal — naming the shape is `Parameters<typeof
 * setFindRegexValidator>[0]` on the day someone needs to. */
type FindRegexValidator = (term: string, caseSensitive: boolean) => boolean;

let validator: FindRegexValidator | null = null;

/**
 * Install the compiler, or clear it with `null`.
 *
 * A STATELESS function, so it is NOT keyed by editor the way
 * `slash-handlers.ts` keys its handlers: there is nothing per-instance about
 * "can this pattern compile", and two editors on one page install the same
 * answer.
 */
export function setFindRegexValidator(next: FindRegexValidator | null): void {
  validator = next;
}

/** Whether the platform engine can compile `term` — the fallback gate. */
function compilesNatively(term: string): boolean {
  try {
    new RegExp(term);
    return true;
  } catch {
    // Not a swallow at all — it is the ANSWER. `new RegExp` throwing is
    // the syntax check, so this catch is the detection mechanism rather
    // than a recovery from an unexpected failure, and there is nothing to
    // log or recover.
    return false;
  }
}

/**
 * Whether the engine that will run the search accepts `term`.
 *
 * The question is asked of the ENGINE, not of a syntax heuristic: a
 * hand-rolled rule can only ever add false positives, and the two directions
 * it gets wrong are a valid pattern refused and a broken pattern accepted.
 */
export function isSupportedFindRegex(term: string, caseSensitive: boolean): boolean {
  return validator ? validator(term, caseSensitive) : compilesNatively(term);
}
