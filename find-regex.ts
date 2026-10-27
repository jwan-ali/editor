// The find bar's REGEX VALIDATOR — a seam between the state layer and the
// tiptap layer, for the same reason `slash-handlers.ts` is one.
//
// **The engine that compiles a regex-mode search term is RE2JS, not the
// platform's `RegExp`.** `@tiptap/extension-find-and-replace` compiles a
// regex-mode term with `RE2JS.compile` and swallows the failure, so an
// unsupported pattern produces an EMPTY result set rather than an error — and
// a local `new RegExp(term)` check answers a DIFFERENT question from the one
// the search asks. Measured against the installed `re2js@2.8.6`:
//
//   pattern        native `RegExp`   RE2JS      what the bar did
//   (?i)hello      throws            OK         "invalid pattern" — a valid
//                                                pattern was REFUSED
//   a{2,           throws            OK         "invalid pattern" — refused
//   (?<=foo)bar    OK                throws     ACCEPTED, then the search
//                                                silently found nothing
//
// The third row is the severe one: the bar said "No results" for a pattern
// that was never searched, so a broken search was indistinguishable from an
// empty document. The first two are false refusals of patterns RE2 accepts.
//
// So the gate has to be the extension's OWN compiler. It cannot be imported
// here: `@tiptap/extension-find-and-replace` is a tiptap VALUE import, and a
// static one would put the whole tiptap graph in the eager host barrel — the
// exact regression `extensions.ts`'s header and `surface.test.ts` exist to
// prevent. `mount-editor.ts` therefore loads it through the deferred graph it
// already has and hands the COMPILER in through this seam.
//
// The fallback — no validator installed — is the platform engine, which is
// the gate the module used before this seam existed. The find bar cannot be
// opened before the editor mounts (every entry point is a toolbar press or a
// keyboard shortcut the editor owns), so in the shipped path the extension's
// compiler is always the authority; the fallback is the state layer's
// standalone-test configuration, and it is the CONSERVATIVE one — a pattern
// the platform rejects is refused rather than passed through to an engine
// that might accept it.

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
