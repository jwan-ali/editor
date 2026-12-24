# Editor audit lessons

This file holds the residue: **how to test and audit this kind of code.** The rules are in
[../editor.md](../editor.md), each subsystem's contracts are in its own file under `details/`, and
each fence carries the mutation it prevents as a comment in the test that enforces it.

What stays here is the part that is not about any one subsystem, and the part no test file can
hold, because a test records _what_ is asserted while these are claims about _the assertion_. Every
entry below is a failure mode that reads as a green suite, and each is cheaper to know first.

Nothing here is a rule about the editor. If you are here to find out how the panel slot works, stop
reading.

## 1. A test must build the shape production has

`isImageUploadingRow` matched the uploading Image row by object identity against the shipped
catalog entry:

```ts
state.items[index] === IMAGE_COMMAND_ITEM;
```

The popup state is created with `$state`, so `state.items` and every element read out of it come
back through Svelte's deep-proxy `get` trap, **wrapped**. `===` against the raw module object is
`false` for every row — always, in every environment, including a browser. Measured against this
repo's own client runtime rather than reasoned about: the same call finds row 11 on a plain object
literal and nothing across all 13 on the `$state` proxy.

**Every test that exercises this predicate with a plain object literal passes**, because that is
the one shape under which identity comparison works. Such tests are not lying
and not weak; they were testing a shape production never has, and the shape was chosen by a
constraint nobody had stated: **a `.test.ts` file gets no runes transform, so `$state` cannot be
written in one.**

The constraint was also the fix. `vite.config.ts`'s `include: ['src/**/*.test.ts']` matches
`*.svelte.test.ts` too, and Svelte's plugin compiles that suffix, so a fence for anything reading
`$state` behind a prop has a filename. `slash-command.proxy.svelte.dom.test.ts` constructs the production
shape, asserts against it, and adds a differential against a plain literal so the two cannot be
allowed to disagree.

The generalisation: **a stability claim about an object is a claim about the runtime, so it has to
be measured against the runtime.** "Identity is stable across `filterCommands`' filtering (it sorts
and maps, never clones)" was true of the array and irrelevant to the proxy read.

## 2. A fixture that omits the distinguishing input makes a test unfailable

Find's `replaceAll` documented that "the snapshot is taken AFTER the flush, and that ordering is the
whole contract", and the read sat on the wrong side of it. Every existing test passed — because each
ran with no pending debounce, so the pre-flush and post-flush counts coincided.

> **A test that cannot fail because its fixture omits the only input that distinguishes the two
> branches.**

The same shape, in fences: `defer.dom.test.ts`'s "every fire-and-forget carries a rejection handler"
asked its question **once per file** ("does this file have a `void`, and does it also have a
`.catch(`"). Every file with a `void` also had a `.catch(`, so it was already satisfied by unrelated
code and a fourth unguarded `void` stayed green. Counting per file was the first repair, and it was
the weaker one. The fence no longer counts at all: `fireAndForget` makes the balance
unrepresentable by banning the raw `void <promise>` spelling outside the helper, which is strictly
stronger than the count.

## 3. Absence-of-bad is satisfied by a gate that rejects everything

Five separate defects were each covered by a test asserting the **absence** of a bad outcome — which
is exactly what the broken mechanism also produced:

- a gate whose allow-list could not match anything, so it stripped the injection _and_ every valid
  value — its only test asserted that no bad value survived;
- an upload ceiling wired to the caller's `AbortSignal`, so it aborted a controller nothing listened
  to, and production had no ceiling at all because `onProgress` always selects the XHR arm;
- a flag computed from a loop-invariant expression, so one unsafe href disabled the two buttons that
  FIX an unsafe href;
- a count taken one step early, reported only when nothing was pending;
- a helper's "the drift-proof version is this one" — with zero production callers, while both
  consumers re-spelled the rule.

> **A gate needs a test that a SAFE value PASSES. A fence needs a test that the mechanism is
> REACHED, not only that its effect is absent.**

The last is why the derived fence for `HREF_GATED_ACTION_IDS` asserts membership in **both**
directions: the set is not a constant anyone maintains, it is whichever actions happen to gate.

## 4. A reader that finds nothing and a reader that is not looking look the same

Three successive versions of the `is-on` derivation each reported an empty set, each with a fully
green suite. It keyed propagators on a component's imports (a shared component does not import
itself); then matched the `class` value as `{name}` when the reader returns the value _between_ its
delimiters; and before that, derived its toggle-class list from `<button>` tags, so moving a
toggle's class onto a PROP made the class stop being derived while every assertion still passed —
because the non-vacuity assertion was reading a set that had quietly shrunk.

> **A reader that stops seeing code does not announce itself. A reader that never looked does not
> either, and the two are indistinguishable from outside a green suite.**

The non-obvious half: the comment blanker every source-walking fence shared did not fail — it
blanked ~275 lines of live code because `upload.ts` contains `accept = 'image/*'`, and a slash-star
opener cannot tell a string from a comment. It presented as a **number**, not as an absence: a count
assertion returned 6 where 7 was right, and that read as a miscount rather than as an instrument
that had stopped reading.

The general fix is structural rather than a denylist — an opener must be preceded only by
whitespace on its line, which a string literal can never satisfy. The residual rule: **a fence that
reports every operand is a fence nobody keeps**, and its filter cannot be derived from the
stylesheets either (it cannot tell a class from a `--ed-find-match` custom property or a framework-owned
`tiptap-*` class).

## 5. A fence can confirm the bug

The slash palette's Enter arm sat below `if (!isRovingNavKey(event)) return false;`, and
`isRovingNavKey` is `Home` / `End` / `Arrow*`. Enter returned `false` at that guard and never reached
the arm; `@tiptap/suggestion` has no Enter fallback, so ProseMirror's `baseKeymap` split the block
and no command ran.

The damning part is not the bug:

> `roving.dom.test.ts` **asserts** `isRovingNavKey('Enter') === false`, so the fence confirmed the bug.

A correct guard with a correct test, sitting in front of an unreachable branch. **A shared predicate
that REJECTS a key is a statement about which keys a caller must handle BEFORE it**, and that
ordering is invisible in the predicate's own file.

A cousin: a fence's exemption keyed on the CONSUMER rather than the ACCESSOR stayed green across a
real seam bypass. Read the thing being fenced, not the name of the thing that calls it.

## 6. "It is enforced" and "it is enforced where it matters" are different claims

Only the second is testable. An invariant enforced by a code path no caller could reach is a comment,
not a contract. Three live examples: a guard whose handler bound to the container but tested
`e.target`, so it was true for every event that could arrive and the latch could be set but never
cleared; `editor.on('transaction')` registration failing silently, leaving a captured insert offset
un-remapped; and a `readonly` short-circuit whose reachable throw was a host-injected accessor.

The general test: **what is the shortest user action that reaches this line?** If there isn't one, the
defect it guards is either unreachable or is waiting for a future caller, and the fence belongs on the
construct.

## 7. A count floor is a non-vacuity bound, not a target

Three sites hand-wrote the `class:is-on` ↔ `aria-pressed` mirror; routing them onto a shared
component takes the name/tip pairing floor **down**, because consolidating three duplicated
pairs into one leaves fewer copies of the right thing — while a floor whose comment says the count
"can only go UP, since sharing a name is the convention rather than a deviation from it" is the bug.
The `TipWrap` label/child floor falls the same way, and `TextField` taking over the no-autocorrect
spread takes five literal sites to one owner plus two.

> **When an extraction legitimately lowers a count floor, the comment that said the count could only
> rise is the bug — not the floor.**

The non-vacuity assertion is what tells the two apart, and it is not an optional extra: a fence
written quickly is quite likely to be unable to fail, and the non-vacuity assertion is the only
reason that is known rather than assumed.

## 8. Measure the dimension that is actually superlinear

A pathological-payload test that times out on a full-suite run and passes in isolation invites a
timeout override, on the reasoning that "the deep input IS the assertion". That reasoning is a claim
that the cost is irreducible, and it wants measuring before it is written
down. jsdom's `DOMParser` is superlinear in **nesting depth** specifically: same node count, 500 deep
→ 45 ms, 1000 → 136 ms, 2000 → 483 ms, while 5000 _siblings_ parse in ~155 ms. It is the ancestor
chain, not the node count. Dropping the deep case to 2000 (still 20× `MAX_CONTENT_WALK_DEPTH`, a
constant this walk no longer consults) put the file under
a second and both timeout overrides were removed.

The same inversion appears in security: **the cheap way to make an attacker-controlled payload
expensive is breadth, not depth.** A depth cap defended a `text/html` walk that re-read `textContent`
at every node — and `textContent` is transitive, so any text anywhere returned `true` on the first
read, which made `return true` unreachable. One `textContent` on the root is one O(n) string build.

## 9. A speculative fix for an unreachable defect is a regression waiting

Moving `viewport-watch`'s subscription into an `$effect.root`, with a `flushSync()` to keep
"constructed ⇒ subscribed" true, cannot work: both floating surfaces construct that store during
render, so the factory runs inside the effect mounting them, and `flushSync` re-enters the traversal
the scheduler is already inside — the KB page dies on mount with `RangeError: Maximum call stack size
exceeded`. It does not deliver the leak fix it is aimed at either, because a detached root is still
the caller's to `destroy()`.

> **A claim with no observable consequence must not be "fixed" speculatively.**

The behavioural fence was also vacuous, and instructively: a test constructing the factory at top
level is never inside a flush, so a mutation that puts `flushSync` back passes every test. What
remains is a shape fence on the two constructs. The module's own rule — _a rule with no observable consequence
needs a fence on its SHAPE, or it should not be claimed_ — applied to the audit rather than to the
code.

## 10. The fences you write are the ones most likely to be wrong

**Audit the fences you are writing before the code you are writing.** A fence written alongside its
code is quite likely to be unable to fail, and the usual reason is that it reads one spelling of a
construct the module uses more than one way:

- an `aria-haspopup` fence that split the file **line by line**, so the value it bans was invisible in
  exactly the form `pnpm format` produces; and that read only `.svelte` markup, so a `setAttribute`
  in a `.ts` file was outside it while the comment beside it counted "three" literals its own
  extractor could not find. Verified by applying the banned derivation, running prettier, and reading
  a green suite.
- a double-exposure test that asked for an `aria-hidden` **ancestor** via `closest`, which the proxy
  itself satisfies — and the mutation that satisfies it takes `role="button"`, the name and the
  mirrored state out of the tree together, i.e. strictly worse than the bug it protects. A fence that
  only bans the defect also bans the fix.

The general rule that came out of it: **read the construct, not an approximation of it, and every
mechanism the module actually uses.** Where a fence's failure happens to be covered by a neighbour,
"no mutation reaches it" is evidence about the _neighbour_ — so the instrument has to be pinned on
its inputs instead, asserting the exact strings that broke each reader.

## 11. A docstring can be attached to the wrong declaration

Two JSDoc blocks sat back to back, so the declaration below carried the wrong one and the intended
owner had none — and both symbols were undocumented to every tool that reads comments. No fence in
the module could see it, because every fence reads markup, imports, selectors or behaviour, and never
which comment binds to which symbol.

Related, and the same species: **a named constant that nothing reads is a second way to spell a fact
nobody is checking.** `COMMENT_GRAMMAR` was exported, read by neither code nor test, and carried a
comment claiming it "states the assumption". The fix is to delete it and inline the prose.

And a half-applied fix is worse than either: an incomplete hoist in the Word export left
`await createExportExtensions()` — a dozen dynamic imports' worth — inside a `try` that the hoist was
supposed to close, so a stale deploy produced a valid, empty `.docx` at HTTP 200.

## 12. A fence producing a false positive is grounds for distrusting the next one

A reader that finds nothing and a reader that is not looking look the same (§4); a reader that reports
everything is a fence nobody keeps. The middle case is the expensive one: when a fence first fires on
correct code, the correct response is to suspect the instrument before the code — and to suspect it
_again_ next time, because an instrument trusted once stops being checked.

## 13. Anchor a fence on the CLAIM, not on the spelling of the construct

§12's instance was mechanical — a regex over `if (!handlesEnabled()) { … }` in `TableHandles.svelte` —
and it fired on a correct edit, because the arm's condition had legitimately grown a second clause.
The lesson generalises past the regex: **the thing a fence names is usually the thing a later correct
edit changes**, so naming it literally buys a fence that goes red for the wrong reason and gets
deleted, which is how the claim loses its only instrument.

Three shapes that read the claim instead, all used by fences in this module after the lesson was
learned the hard way:

- **The guard's presence, not the guard's text.** "Every mention of `dropHandles` inside the effect is
  `untrack(dropHandles)`" survives adding a second clause to the `if`; `if (!handlesEnabled()) {` does
  not.
- **The relationship, not the position.** "The Enter arm precedes the `isRovingNavKey` early-return"
  is the defect; "the Enter arm is at line N" is a changelog. Ordering assertions are stated as
  `<a> < b` comparisons for this reason.
- **A derived input, not an enumeration.** The fence that every mount-read prop is dev-warned reads the
  KEYS OFF the `createMountOnlyGuard({ … })` table in `Editor.svelte`, so it fails on the next prop
  added without a warning. The earlier version of the same claim listed four names and would have been
  satisfied by the version missing two — which is §7's point about enumeration, reached from the other
  direction.

The test for a fence is the one §7 already states, applied to its own shape: **write the mutation that
must fail it, and check that it does.** A fence whose anchor was never mutated against is not known to
be able to fail — including a fence that has never needed to.

## 14. A rule stated in prose and not fenced is a rule the next edit breaks

`editor-menus.ts` states the rule outright — _"a count beside a 'these are all of them' claim has to be
re-derived every time a site moves"_ — and three places broke it anyway: a `focusedChain` docstring
saying the chain was spelled out _61_ times when the module had 59, its own fence's comment repeating
the 61, and three `:NNN` line references inside `mount-editor.ts` pointing at code four dozen lines away
from where those references had been written. Every one of them had gone stale the same way, by an edit
that moved code without touching the prose beside it.

The same sweep found a claim with a much larger blast radius: three separate sites — a state module's
docstring, `internals.ts`'s barrel note, and `surface.dom.test.ts`'s own fence entry — all stated that
`createCopyFlash` had **two** production consumers, and `Editor.svelte` has no copy bar at all and never
imported it. A reader trusting any of the three would have gone looking for a second call site, or worse,
built one.

> **A claim is a claim whether or not a test checks it, and the ones written furthest from the thing they
> describe are the ones that go stale.** Numbers and line references decay on their own; a consumer count
> decays silently and reads as confident.

Both fixes are the same move: delete the number and the coordinate, name the SYMBOL instead, and let
the derived fences read what the code says. `focusedChain(editor, false)` vs
`focusedChain(editor)`; "the `keydownTarget` arm below" not "`:788-790`".

## 15. A budget fence must read the GROWTH, not one coordinate on the curve

`link-url.dom.test.ts` asserted a 250 ms wall-clock budget on a mailto-shaped URL, and the source comment
beside it claimed "three orders of magnitude under the budget even at a 64,000-dot run". Both were
true of the point the test sampled (400 dots, 4 ms) and false of the curve. Measured through the
real `safeHrefOrNull` on `'a@a' + '.a'.repeat(n) + '/x'`: 35 ms at 3,200 dots, 561 ms at 12,800,
**13,973 ms at 64,000** — 56× OVER the budget the test named, on a branch reachable by pasting one
field into `LinkForm` and by a single 128 KB link destination in an imported markdown document.

Nothing about the fence was malformed. It was well-formed, non-vacuous, and passing, and a quadratic
branch sat beside it with a comment explaining in detail why the quadratic was _safe_. The
explanation is what makes the shape general: **a fence that samples one point of a superlinear
function has not tested the property the comment claims.** The repair is two parts and both are
needed — pin the budget at two magnitudes, and give the fence the GATE's observable consequence
(a mailto-shaped value past the ceiling comes back verbatim rather than gaining the `mailto:`
prefix), so deleting the gate fails a test rather than merely costing time.

This is lesson 8's mirror image: 8 says measure the dimension that is actually superlinear, and this
says that having found it, a fence on that dimension still has to sample it more than once.

## 16. A test asserting a BEHAVIOUR that two implementations share is testing the shared part

The same file's `replaceAll` count was `Math.max(0, before - findTotal)` — a delta of two match
COUNTS, on the theory that the difference was the number of edits. It is not: the tiptap extension
re-runs `searchDocument` over the NEW document as part of the same transaction, so a replacement
containing the search term leaves the count unchanged. `cat` → `catalog` replaced 2 and announced
**"Replaced 0 matches."**

Every test modelled `replaceAll` as collapsing the result set to `[]` — the shrink-only world in
which the delta happens to be right. Each was individually correct about the module's own code and
collectively unable to see the extension's actual post-condition, because the fixture had removed the
only input that distinguishes the two implementations of the same specification.

> **When a fence's fixture normalises away a distinction, ask what the PRODUCTION dependency does with
> the value, not only what this module's stub was told to do.** A stub that returns a convenient
> post-state is an assertion about the stub.

The fix was to model the non-shrinking post-condition (the term still matches, same count) and report
`before` directly. It is lesson 2 with a new source of the missing input: not a fixture that omits a
case, but a fixture that omits a _behaviour of a dependency_.

**The same shape has a second form: the stub can lie about the dependency's EFFECT, not only about
its input.** `state/find.dom.test.ts`'s shared `mockEditor` gives every command a bare `vi.fn()`, and
`setUseRegex` is one of them — it records the call and returns `undefined`. The real command WRITES
THROUGH: it sets `storage.findAndReplace.useRegex`. The bar reads that flag back twice —
`commitFindTerm` compares the requested mode against `findStorage()?.useRegex`, and
`afterFindCommand` re-syncs the mirror (`reconcileFindState`) from the same storage — so a spy that only
records leaves the extension's own state at its old value, and the post-command sync rewinds the
bar's `findRegex` to what the spy never wrote. The toggle then reads as if it never happened, and
the NEXT toggle computes its direction from the stale mirror. The cases whose assertions depend on
the extension's own flag override the shared spy with one that writes through
(`setUseRegex: (v) => { storage.useRegex = v; }`), and each carries the requirement in its own
comment rather than leaving it to the shared stub.

**Generalisation:** a stub whose behaviour DIVERGES from the dependency it stands in for is an
assertion about the stub. A stub that omits an INPUT is silent until that input appears; a stub
that omits an EFFECT is silent until the code reads the value BACK — which is why the case fails at
the second read, in a different assertion, far from the call that produced it. The question to ask
of any double is not "does it record the call" but "what does the dependency WRITE, and does the
code read it back?"

## 17. A fence reading prose will pass against its own comment

The forced-colors fence for `.tbl-preview` matched a regex against the raw `@media` block and the
rule's own comment — two lines above the declaration, quoting the selector, wrapped across a newline
that `\s*` spans — matched it. Deleting the rule left the suite green.

The module had been bitten by this class three times already (`editor.md`: "A fence's READER is a
fence. Six source-walking fences each blanked comments with a naive slash-star pair, which a single
string literal containing `/*` silently turned into ~275 blanked lines of live code"), and the fix is
the one that record names: **blank comments before matching, in the reader, every time.** The comment
was not incidental noise — it was a well-formatted copy of the exact construct under test, which is
what a reader naturally writes when explaining a specificity fix.

**And the ORDER of the steps is part of the rule, because a slice is chosen before it is read.**
`placement.dom.test.ts`'s `borderBoxRule()` finds the `box-sizing: border-box` declaration with
`lastIndexOf`, walks back to the `}` or `;` before the rule's `{` to reach its selector list, and
returns the whole rule — selector list and body. The rule's own docstring in `tokens.css` names the
property AND carries a `;` inside its example `max-width` / `padding` pair, so a walk-back over the
raw file lands INSIDE that comment: the slice starts mid-comment, and the comment-stripping regex
finds no `/*` to pair with, so the PROSE stays inside what the fence believes is a rule. The
docstring names the property and all three root families (`.tiptap-wrap`, `.sc-portal`,
`.code-lang-menu`), so the assertions can be answered by the docstring rather than by the
declarations — and the fence's verdict becomes a function of the COMMENT's wording and wrapping, so
editing the comment can turn the fence red with the stylesheet untouched. The repair is the ORDER:
the comments are blanked BEFORE the index walk (`TOKENS_CSS` is the blanked source, and
`borderBoxRule()` walks that string), the walk still uses `lastIndexOf` so it lands on the
declaration rather than on the docstring's mention, and the function returns the whole rule.

**Generalisation:** blanking comments is not a step a reader can defer to its end — it has to happen
before the reader computes any coordinate, because every coordinate a reader derives is a coordinate
INTO the text it is going to match. A reader that strips afterwards has already chosen which comment
it is reading: the strip then either does nothing (the slice carries no opener) or removes text the
reader had already bounded. The blanked string and the string every later step reads must be the
same string.

## 18. A cache keyed on its ARGUMENTS is keyed on the question, not on the state

`resolveMenuActionsMemo` memoised on `(menus, type, isReadonly)` and served the result to a host
that called `registerContextAction` _after_ a bubble had rendered. The override was not rendered,
and then `runMenuAction`'s `action === registered` identity check failed and ran the STALE
`action.run` — so it was not merely hidden, it was unreachable. The key covered every input the
function took as a parameter and missed the one it read out of module state.

Two further defects rode along, and both are what the rewrite actually fixed: the cache was a
single shared slot, so a page with two editors on different `menus` objects missed on _every_ call
(the saving the cache exists for only materialised with exactly one caller) and retained a host
config for the module's lifetime; and a single slot could not be keyed on a version at all.

The general form: **a memo's key must cover every input, including the ones behind a closure.** If
the function reads module state, the key has to move when that state moves — and the reliable way
to arrange that is to funnel the mutation through one writer, so "I bumped the version" is a fact
rather than a thing the next call site has to remember. The counter is the cheap part; the seam is
the fix.

## 19. A budget must count ATTEMPTS when the work is per-attempt

The DOCX exporter's image budget read `budget.count`, which counts EMBEDDED images and therefore
advances only on success. A document whose local uploads were all missing — exactly the case
`uploads.ts` documents as "host rewires `uploadsDir`" — advanced it zero times, so the guard stopped
capping anything and the export issued one sequential `readFile` per distinct name. The cap and the
work it bounded had drifted apart, and nothing warned: every image simply went missing.

The test that caught it mocks `readFile` and asserts the exact call count. A timing assertion
cannot: `readFile` on a missing file is ~2 µs, so 100 000 of them still fits in a budget and the
broken implementation would have passed. **When the property is "how much work did you do", count
the work — do not measure the clock.**

## 20. A docstring is a CLAIM, and a claim about a FIXED defect is the most dangerous kind

`LinkPreviewCard`'s comment described the bug it used to have: it explained at length that reading
`isActionDisabled('open')` is loop-invariant, why that disabled `editLink` and `removeLink`, and
what the consequence was — immediately above code that correctly read `disabled(action.id)`. A
reader auditing the card against its comment would "restore" the loop-invariant expression and
re-break the only in-place ways to fix or delete an unsafe link.

`editor.md` already states the rule ("a docstring is a CLAIM. If it disagrees with the code, the
code is the bug"), and this instance shows why the rule needs the qualifier: the code was RIGHT and
the comment was wrong, which is the case a reader is least likely to believe, because the comment
sounds like a warning about code that is still there. The comment now reads as history ("this used
to be …, §3 of this file records the defect") and states only the invariant — which is also what
stops the fix being "cleaned up" a second time.

Four more inversions were found in the same pass and fixed with the same treatment: `safe-link.ts`
told a security reviewer the render path was ungated (it is the Link extension, and it is the
gate); `internals.ts` said no grammar-invalidation seam was exported eleven lines above an export
list that exported one; `fence-blank.ts` argued for walking test files on the line that skipped
them; and `isRecord`'s docstring claimed an export that did not exist, while a drifted second copy
sat in the DOCX exporter. **A comment that describes a past state must say so in the first
sentence, not leave the reader to infer it from context.**

## 21. A fence that checks `CSS ⊇ list` has not checked the list

`media-queries.test.ts` asserted that each chrome selector appeared in the `@media print` `display:
none` list. `.ed-scrollmore` was in neither the stylesheet nor the expectation, so the containment
direction passed on a gap rather than covering one — and the element is an `absolute; bottom: 0`
gradient labelled "More below", which printed across the last line of every document taller than the
clamp. The rule's own comment said the list enumerated the chrome "exhaustively", and
`editor-floating.css` spends seven lines arguing why a redundant entry (`.tbl-bubble`) is
dangerous. A fence written the other way round would have caught it: the expectation must be equal
to what the stylesheet says, not a subset of it.

This is the same shape as §14 and §20 but on the ASSERTION rather than the code, and the pair
together are the module's strongest claim: **a fence is evidence only in the direction it was
written to read.** Three separate fences in this module now read a different direction than they
did — the print list, the `tableHover` setter's delegation, and the `reportDegradation` import in
`panel.svelte.ts` — and in all three cases the original direction was passing while asserting
something narrower than intended.

## 22. A coalescer changes WHEN a value may be read, and a comment about that is not evidence

`hover.ts`'s grace-close probe is frame-coalesced. It captured the `PointerEvent` and called
`composedElementFromEvent(e)` inside the rAF callback — but `composedPath()` is only populated while
an event is IN FLIGHT. The walk found nothing, fell through to `e.target`, and a `window` listener
inside a shadow root sees the retargeted HOST, so `menuEl.contains(host)` was false and the bubble
closed 120 ms later with the pointer still on it. The code's own comment claimed the fallback "is
taken at schedule time too, because the event object does not survive" — the exact thing the code
violated, stated as the reason it was safe.

The file that documents this subsystem had already written the warning, four paragraphs above, as
advice for writing a _test_ ("a probe that captured the event and read it afterwards would fail a
second, unrelated way and hide the first"). **A warning about how to write the test is not a fence
on the code**, and it had been filed under testing rather than under the mechanism, which is why the
defect survived in the file whose own documentation predicted it. The fence now forces
`elementFromPoint` to be ABSENT so the fallback arm is the one under test — with it stubbed, as every
neighbouring case does, the coalescer's deferral is invisible.

## 23. A duplicate key is a CRASH, and only one of two resolvers had been taught that

`editor-menus.ts#resolveMenuActions` deduplicated its configured action ids with a `seen` Set.
`table-handle-actions.ts#resolveBandActions` — the other resolver of the same host config —
did not. `TableHandles.svelte` keys its bubble band as `{#each … as a (a.id)}`, so a config naming
`deleteRow` twice reached Svelte's `each_key_duplicate`, which **unmounts the whole component**,
in production as well as in dev.

`menus` is a plain-JS host prop that nothing type-checks, so a repeated entry is an ordinary
authoring slip rather than a malformed type — and the `Array.isArray` guard `sectionActionIds`
already carried existed for exactly that class of input. The guard was on the SHAPE of the list;
nobody had asked what happens when the list is well-shaped and wrong in its contents.

The repair was not "add the `seen` Set", it was **moving the answer**: `sectionActionIds` now
de-duplicates and `resolveMenuActions` dropped its own copy, so the two resolvers cannot disagree
about whether a repeat is legal. That is §"a duplicated definition is a shared definition not yet
written", arriving from the other direction.

## 24. An audit that enumerates the attributes it checks has not checked the attributes it does not

`hasSafeContentAttributes` validated `image.src`, authored colours, cell `align` and
`textAlign`. It did not validate `codeBlock.language`, which reaches a **`class` attribute**
(`language-${attrs.language}`, written by both the node view and `@tiptap`'s own `renderHTML`) and a
markdown fence delimiter. `@tiptap/extension-code-block` declares that attribute with `default: null`
and **no `validate`**, so `createNodeFromContent(…, { errorOnInvalidContent: true })` — which both
stored-content gates use — accepted any string.

A space in the value splits the class list, and `.ed-panel` is a bare, unscoped
`position: fixed; z-index: 70` selector. A stored `{"language":"x ed-panel"}` renders a fixed
overlay inside the document. Every OTHER audited attribute has a render-side re-gate; this one had
neither, and the walker that could have caught it was reading a list of the attributes somebody had
already thought about.

The fence is an equivalence with the render path: **for each audited attribute, name the sink it
reaches.** An audit that lists names is a checklist, and a checklist only covers what its author
imagined.

## 25. A repaint owed by a LOAD belongs to the load, not to whichever caller is waiting

`warmExtraGrammars` held its per-editor guard until the extra grammars actually registered —
deliberately, because releasing it on failure put the editor back on the transaction path,
re-walking the document and re-issuing three dynamic imports on every keystroke. Its `.then` is the
only place `refreshCodeBlockDecorations` ran.

So after one failed chunk load, the editor was pinned twice: still in `warmingEditors`, and — once
the language menu's direct retry succeeded — short-circuiting on `extrasRegistered`. The retry
rebuilt the **menu**. The document stayed on `highlightAuto` for the editor's lifetime, against the
file's own header promise.

The repaint is a consequence of SUCCESS, so making it a consequence of a particular caller's `.then`
was the bug: that caller is unreachable exactly when the retry happens. It now belongs to
registration, via a set of editors that owe a repaint which `register()` drains. This is
`dischargeRepaints`, and it is the same shape as the deferred-import epoch guard in
`mount-editor.ts`: **ask "who is waiting on this?", never "who called this?"**

The fence had asserted the retry REGISTERS `nginx` and stopped there — which is exactly how it
survived. Registration was never the broken half.

## 26. A fence on the SHAPE of a progressive-enhancement pair is not a fence on the fallback

`tokens.css` held `--ed-clamp-vw` and `--ed-clamp-dvw`, and every use site wrote them as two
declarations in a row, on the stated mechanism that "a custom property referencing `dvw` is invalid
at computed-value time, so the earlier declaration stands". `media-queries.test.ts` fenced the
pairing **in both directions**, which made the shape reliable and the effect invisible.

The mechanism is wrong. The cascade runs **first**: within one rule the later declaration wins
outright and the `vw` line is discarded — it never becomes a candidate. Only then is the winner's
value computed, and a substitution containing an unsupported unit makes the _declaration_ invalid at
computed-value time, which resolves to `unset` → `initial` → `none`. The un-enhanced browser dropped
the clamp rather than falling back to it.

The paragraph that made the reading plausible was itself wrong. It exempted the un-tokenized
`vh`/`dvh` pairs as the working counter-example, on the grounds that a **bare** `calc(100dvh …)` is
a _parse-time_ error — true, and irrelevant, because all four of those pairs contained a `var()`,
which is exactly what defers the parse check to computed-value time. They had the defect this
section describes, at four sites, under a comment that named them as the safe ones. That is the
lesson's second half rather than an aside to it: **an exception written into a comment is not a
safety net, it is a fence with the vulnerability left in the middle.** §26's own fix is `vh`/`vw` as
ONE token per axis behind `@supports`, and the comment was changed rather than the code argued about.

**Generalisation:** only a reader that asks "what does the browser DO with this value" can tell a
working fallback from a well-written one. A fence that asserts the pair is spelled in the right
order has checked the spelling. And a reader that reads four stylesheets has not read the CSS — the
slash popup's scoped sheet carried a six-line hand-written clamp and an `@media (pointer: coarse)`
block placed ABOVE the base rule it overrides, which a media query's zero specificity made inert,
while both files this section names were fenced. **Scope is a claim too.**

**The lesson repeated itself, and the repetition is the point.** Every `color-mix()` site in the
module was spelled the same way — a plain declaration, then a `color-mix()` declaration in the
same rule — and every one of them was INERT for exactly the reason above: the plain half was a
token read, so the cascade discarded it and the winner failed at computed-value time. Measured in
Chromium with the function unavailable, the find-and-replace highlight was a transparent background
with no box-shadow (the bar reported "3 matches" and the document showed none), the loading
skeleton card was transparent, the primary button's hover fill vanished, and the table band preview
lost both its background and its outline.

The module had already written the mechanism down — in `editor-chrome.css`, next to the `vh`/`dvh`
pair it had fixed — and still applied it to a second axis. A lesson that has been learned once and
then re-learned by the same module is a lesson about something the module's own notes do not reach:
**the mechanism lives in a comment about a different pair, and a reader looking for the pattern
finds the FIXED examples and assumes the shape is the rule.** The shape was never the rule; the
rule was "the un-enhanced browser must never see the unsupported value", and only `@supports`
states that. The module now uses `color-mix()` without a fallback, and the fence holds the same shape
for relative colours — "a relative colour outside an `@supports` block" — because that is the
property whose absence has an observable consequence.

## 27. An epoch guards a CONTINUATION; a latch guards ENTRY POINTS, and they are not substitutes

`find.svelte.ts` used `openEpoch` where its seven sibling stores use `createLatch()`. An epoch
invalidates the tickets an outstanding continuation holds — which is what `afterOpened` needs, since
it awaits `tick()` and then focuses. It does nothing to the METHODS: after `destroy()`,
`applyFindTerm`, `stepFind`, `replaceAll` and the rest still ran and still reached the editor
through `findCommands()`.

Invisible in-repo because of an accident of ORDER: `Editor.svelte` tears the instance down before
the shell, so the editor is already dead by the time this store's teardown lands, and the swallowed
throw reads like the guard working. A host using the `internals` seam **owns** the tiptap instance,
calls `shell.destroy()` against a live editor, and gets a find store that still replaces text.

`defer.ts`'s own docstring named `find.svelte.ts` as one of the three defects `createLatch` was
introduced for, and the fence enumerating the stores that use it listed seven files and not this
one. That is §21 one level up: the list was the fence, and nobody asked what it excluded.

## 28. A shape test cannot gate a value whose danger is the NAME it carries

`hasSafeContentAttributes` audited the link mark's `href`. The mark declares **five** attributes and
**none** declares `validate`, so `class` reached the rendered `<a>` verbatim — and `.ed-panel` is a
bare, unscoped `position: fixed; z-index: 70` selector in `editor-floating.css`. A stored
`{"class":"ed-panel"}` planted a full-screen overlay inside the document, on the client mount and on
the DOCX export (`pageContentToDocx` never calls the audit, so nothing on that path checked it).

The obvious repair is a shape regex, and **the shape regex admits `ed-panel`** — letters and a
hyphen. So does any shape test, and so does any allowlist of "class-like tokens": a well-formed class
name can still NAME one of the module's own unscoped selectors, and those are exactly the rules a
stored attribute must not be able to reach.

What the fix does instead is refuse the question on one side. `safeLinkClass()` returns `null`
**always**, which is what ProseMirror's `renderSpec` needs to DROP the attribute rather than emit
`class=""`. What is deliberately not lost: `mergeAttributes` gives `options.HTMLAttributes` priority
over a falsy stored value, so a host that configured `Link.configure({ HTMLAttributes: { class } })`
still gets its class on every anchor. **A host chooses its own CSS; a document chooses nothing** —
and that asymmetry, not the regex, is the security property. The regex survives on the WALK side
only, where it answers the different question "is this even well-formed?".

## 29. A gate that no `renderHTML` can reach needs a gate on the INGEST path

`tableCell`/`tableHeader` declare `colspan` with no `validate`, the walk audited `align` only, and
**`@tiptap/extension-table`'s `TableView.updateColumns` loops `for (let j = 0; j < colspan; j++)`
reading `node.attrs.colspan` directly.** `TableView` is installed on every render — `resizable`
defaults to `false`, and `addNodeView` returns it whenever it is false. Ten kilobytes of stored JSON
therefore bought five million `<col>` nodes on every reader's mount and on every DOCX export.

The instinct is a ProseMirror plugin, and a plugin does not work: **`appendTransaction` fires only on
a TRANSACTION, and the constructor's content is not one**, so the overflow ran on the first paint.
`parseStored` in `stored-document.ts` is the single ingest point for both `new Editor()` and
`setValue`, and it is the only place a clamp can land before the first render. It **clamps** rather
than rejects — the walk is what rejects a new store; on the render side one absurd cell should cost
that cell its span, not the page its other paragraphs.

The generalisation: **before choosing where a render-side gate lives, ask which side of the render it
is on.** `renderHTML` is downstream of every attribute decision and cannot see a node view; a node
view is downstream of `renderHTML` and cannot see a serializer; and neither is upstream of the
constructor's first paint. §24 found the missing attribute; §28 found that its fix could not be the
kind of gate the sibling attribute used; §29 is the third shape, where the sink is not reachable
from either end.

## 30. A test that enumerates DISTINCT cases cannot fail on a case that REPEATS one

`code-block-highlight.ts` decided "does this document hold a code block" with a hand-counted depth
cap of 4, justified by a paragraph enumerating `codeBlock`'s legal parents and taking the deepest.
The count was right about the parents and wrong about the DEPTH, because it ignored repetition:
`blockquote` declares `content: "block+"` and `listItem` declares `paragraph block*`, so both are
legal parents of themselves, and `doc > bulletList > listItem > bulletList > listItem > codeBlock`
is doc-depth 5 — an ordinary document.

The suite was not merely silent. It "enumerates every legal parent path", and every one of the five
was a DISTINCT parent, none nested inside another. **A test that reproduces the reasoning it is
testing cannot fail when the reasoning is wrong**, and this one reproduced the enumeration exactly.
It had already been through this once — an earlier pass moved the cap from 3 to 4 for the
table-cell hop, and the suite gained a table-cell case — so the fix each time was "add the case the
mistake names", which is a procedure that converges on the mistake rather than past it.

**Generalisation:** when a bound comes from a count, ask what the set is a set OF. "Every legal
parent" is a set of types; "the deepest legal nesting" is a property of the types composing with
each other, and the first question cannot see the second. The repair is to assert a case the count's
own logic excludes — a parent inside ITSELF — and if the answer is "the constant is fine and my
enumeration was the problem", the constant is not fine.

## 31. A fence's READER is a fence, and so is a fence that proves itself only in prose

Three readers in this module's own suite were wrong in ways that made the fences beneath them
report a clean file for a file carrying the exact defect each exists to catch, and all three failed
**silently** — they did not over-report, they under-reported:

- A `@media`-ordering fence built its regex in a template literal, where `\s` is an unrecognised
  escape and silently becomes `s`. It demanded a literal `s` at every whitespace point and matched
  nothing. Its non-vacuity counter read 93, because that counter runs BEFORE the scan — so the
  fence had a number proving it was working and a scan that was not running.
- A source-walker blanked comments with `/\*…\*/` over a file containing
  `pickImageFile('image/*', …)`. A slash-star inside a string literal paired with the first real
  `*/` fifty lines later, blanking every call site between them. `fence-blank.ts` exists because six
  fences once each got this wrong independently; the seventh got it wrong inside a fence written to
  prevent the third.
- A class-emission reader required a quote immediately after `=`, so `extraClass={cond ? 'a' : ''}`
  was invisible — the one `ed-bubble*` modifier outside the fence, carrying the `padding: 0` that
  suppresses the link card's chrome. It had been widened once before for exactly this shape, in the
  same comment.

Each fix added the missing shape AND a non-vacuity half, because the third bullet's repair — widen
the pattern — is the only kind of change that can make a reader worse without any test failing.

**Generalisation:** a fence that has never been observed to FAIL is not yet evidence, and the cheapest
way to find out is to write the defect back and watch it go red. Where that is inconvenient — a
fence over a comment, a fence over a source file — the mutation is written inline as a literal
rather than by editing production code, so the assertion and the mutation read in the same place.

## 32. An ALLOW-LIST of files cannot answer a question about a GRAPH

`code-block-language.ts` imported `mergeAttributes` from `@tiptap/core` as a VALUE, and
`surface.dom.test.ts`'s "eager tiptap graph" fence allow-listed it — by FILENAME, with a documented
reason for each entry. The fence was green. The built client still carried a 6 kB barrel chunk
statically importing a 305 kB `@tiptap/core` chunk (91.6 kB gzip), because the file was
imported STATICALLY by `extensions.ts` and `extensions.ts` is re-exported by `index.ts`.

The allow-list could not see it, and could not have: a list of files answers "may THIS file
import a tiptap value?", and the question that mattered was "may any file the BARREL can REACH
import one?". The file was on the list; the list was what the fence consulted; the reachable
set was never computed.

Two fences now answer two questions, and are cross-checked: the file-scoped allow-list stays (it
is the cheap, direct statement of the rule), and a walk of the **static import graph from
`index.ts`** asserts that nothing reachable binds a `@tiptap/*` value — with NO allow-list,
because for the eager barrel the rule is absolute. The walk treats a dynamic `import()` as a
non-edge, which is the whole deferral resting on those being dynamic. The repair was the
pattern the module already used elsewhere: the merge is INJECTED
(`withGatedCodeLanguage(extension, mergeAttributes)`), so the file is `import type`-only against
`@tiptap/core` and off the eager graph entirely. Measured on the KB page's eager chunk graph:
713.2 kB → 408.7 kB raw.

**Generalisation:** a fence's INPUT has to be the thing the claim is about. A claim about a
graph needs a graph reader; an allow-list is a claim about a SET, and a set of files is not the
set of files a bundler will pull. The two are cross-checked here, so a file that joins the
allow-list and also becomes barrel-reachable fails one of them.

## 33. The two ends of a pipe see DIFFERENT values for the same attribute

The link mark's `rel` was audited at the STORE end and re-gated at the RENDER end, and the two
disagreed — because the store reads the RAW stored attributes and the renderer reads the
COMPUTED ones (tiptap has already applied its `default:` for `target` and `rel`).

A stored `{href: '/ok', rel: 'opener'}` was therefore a "no `_blank`, so no opener to sever"
link at the store and a `_blank` link at the render. The store ACCEPTED it; the render then
ERASED the `rel` — and because `mergeAttributes` OVERWRITES `rel` (it MERGES `class`, which is
why a `null` is safe there), the erasure took tiptap's `noopener noreferrer nofollow` with it.
The measured output was `<a target="_blank" href="/ok">` for the hostile value against
`<a target="_blank" rel="noopener noreferrer nofollow" href="/ok">` for the benign one: the
module's own defence was absent for exactly the links the gate was built to distrust, and
`noreferrer` was lost with it.

The fix has two halves, and both are about the pipe rather than about the attribute: the two
ends resolve the EFFECTIVE target through ONE function (`effectiveLinkTarget`), so they cannot
answer different questions; and the render gate REPAIRS rather than erases, because a dropped
`rel` is not a safe degradation — the attribute's ABSENCE is the vulnerable state, so the
repair is the safe list.

**Generalisation:** whenever two ends of a pipe audit the same field, ask what each end SEES
before asking what each end decides. A default applied between the two ends is a value one of
them never saw, and it is a value that changes the answer.

## 34. A DESCRIPTION that RESTATES the name is not a description — and the guard has to compare the RIGHT pair

`TipWrap` SPLITS a control's two strings across two elements: the tip (`data-tip`) on the
`.ed-tbc` wrapper, the accessible name (`aria-label`) on the inner `<button>`. The tooltip
state's guard compared each element's OWN `aria-label` with its OWN `data-tip` — so for the
button, whose `data-tip` is `null`, the comparison never fired, and every ENABLED toolbar
button got an `aria-describedby` pointing at a tooltip whose text was exactly its own name.

The state file's own docstring names the defect ("a description identical to the accessible
name adds nothing while costing a screen-reader user a second reading of the same words") —
and the repair it records was for the DISABLED proxy, where both attributes sit on the SAME
element. The enabled case, the common one, was invisible to it. The fix threads the tip's
TEXT through, so the comparison is between the name and what the reader actually hears; and it
refuses to attach a global `aria-*` to an element that is not in the accessibility tree
(`role="none"`, `aria-hidden`), where the attribute is inert at best and — for a presentational
role — re-introduces the generic box the role was there to remove.

**Generalisation:** a guard compares two values, and it has to compare the two values the
CLAIM is about. Here the claim is "the description adds something the name does not", and the
two values are the NAME and the DESCRIPTION — not "this element's `aria-label`" and "this
element's `data-tip`", which are the same element's two attributes and not the claim at all.

## 35. A derived fence needs a derivation that can SEE the thing

The forced-colors block's `is-on` group named five of the module's ON-state toggles and missed
the sixth (`button.ed-btn--ghost`), whose ON state is `background` + `color` — both forced, so
it collapsed into the OFF state while `aria-expanded` still said the control was open.

The obvious repair is a fence derived from the MARKUP, and `a11y.dom.test.ts` already has one. It
does not see this case: the ghost variant's class reaches the button through a local
`const GHOST_BTN = 'ed-btn ed-btn--icon ed-btn--ghost'` in `FindPanel.svelte`, and the
markup derivation reads a button's STATIC `class` plus the classes a shared component's `class`
PROP carries — so a local constant falls out of both.

The fence that works reads the STYLESHEETS instead: a rule that paints a FORCED property
(`background` / `color`) on an `.is-on` state is a state HCM erases, so it needs a
forced-colors counterpart. That is the rule's own criterion, read from the rule — and it sees
every class, including the ones the markup route cannot reach.

The match is boundary-aware, because a substring test answers yes for
`.ed-btn--ghost.is-on-removed` as readily as for `.ed-btn--ghost.is-on` — the same
false-negative the module's `definesClass` records.

**Generalisation:** a derived fence is only as good as its derivation's REACH. When the
derivation cannot see a case, the case is not excluded — it is invisible, and the fence
reports a clean file. The cheapest question to ask of a derivation is "can it see the thing
that actually exists?", and the answer is usually "no" for a value that arrives through a
variable.

## 36. A gate must ask the engine that will RUN the work, not a near neighbour of it

The find bar's regex mode was gated on `new RegExp(term)`. The engine that compiles a regex-mode
search term is **RE2JS** — `@tiptap/extension-find-and-replace` compiles it with `RE2JS.compile`
and swallows the failure into an empty result set. Native `RegExp` is a near neighbour of RE2JS:
both are "a regular expression engine", and the module's own comment reasoned about lookbehind
("valid ES2018, so every webview Tauri ships") — which is true of the engine the search never uses.

Both directions were wrong. Measured against the installed `re2js@2.8.6`:

| pattern       | native `RegExp` | RE2JS  | what the bar did                                 |
| ------------- | --------------- | ------ | ------------------------------------------------ |
| `(?i)hello`   | throws          | OK     | "invalid pattern" — a valid pattern REFUSED      |
| `a{2,`        | throws          | OK     | "invalid pattern" — refused                      |
| `(?<=foo)bar` | OK              | throws | ACCEPTED, then the search silently found nothing |

The third row is the severe one, and it is the shape that reads as a bug report: the bar said "No
results" for a pattern that was never searched, so a broken search was indistinguishable from an
empty document. The extension swallows the compile error, so the module's gate was the ONLY
validation — and it was validating a different language.

**Generalisation:** a gate is a claim about the thing that will happen next, and a near neighbour
of that thing is not a substitute. The cheapest way to find the real engine is to read what the
DEPENDENCY does with the value — not what the gate does with it. And the fix has to keep the
dependency's engine out of the eager bundle, which is why the module now takes the compiler
through a seam (`find-regex.ts`) that `mount-editor.ts` fills from the deferred graph, rather than
importing `@tiptap/extension-find-and-replace` into the state layer.

## 37. A framework's DELEGATION reorders the event path, and an ancestor's native listener runs BEFORE the delegated handlers below it

`mount-editor.ts` binds a native `keydown` listener on `.tiptap-wrap` and gates its Escape arm on
`e.defaultPrevented` — reading that the floating surfaces (the panel slot, the selection bubble,
the forms inside them) had already handled the key and called `preventDefault()`.

Svelte 5 **delegates** `keydown`: it is in the framework's `DELEGATED_EVENTS` alongside
`focusin`/`focusout`/`pointerdown`, so every `onkeydown` in the module is dispatched from ONE root
listener on the app's mount target — which is **above** `.tiptap-wrap`. Native propagation runs
`input → … → .tiptap-wrap → app root`, so the editor's own listener ran FIRST, `defaultPrevented`
was still `false` when the arm read it, and the surfaces' `preventDefault()` had not happened yet.

The consequence was that Escape in the bubble's link form tore down the WHOLE bubble instead of
dismissing the form — the outcome `FormShell.svelte`, `TipWrap.svelte` and `LinkForm.svelte` all
state they prevent. The module's own fence passed, because the fixture mounted the bubble ALONE:
the very listener that closes the bubble was absent from it.

The module had already recorded the mechanism for a different event — `BubbleShell.svelte`'s
`pointer` prop documents that Svelte delegates `pointerdown` and that `stopPropagation()` cannot
retract native propagation that has already reached the root. The lesson is that DELEGATION is a
property of the FRAMEWORK, not of the one event it was noticed on.

**Generalisation:** "the surface handled it first" is a claim about ORDER, and the order is set by
the framework's dispatch model, not by the source order of the handlers. The question a delegating
framework makes unanswerable is "`defaultPrevented` yet?" — and the answer is not "no", it is "not
yet". A guard that needs to know whether a DESCENDANT handled the key has to ask a question that
does not depend on the order: is the key aimed at a surface that owns it? That is a DOM question,
and it can be answered before the surfaces have seen the event.

## 38. A comment budget is a maintenance rule, and a stale IDENTIFIER is a dead end

This module argues in prose more than most, and for a while that was the whole story of its
quality. It is now also its largest maintenance cost: the biggest files (`state/find.svelte.ts`,
`Editor.svelte`, `TableHandles.svelte`, `ContextBubble.svelte`, `Toolbar.svelte`) are long mostly
because of docstring, and `prose-budget.test.ts` is the ratchet that measures it (a line count quoted
here would be stale by the next edit, which is the failure this lesson is about). Every paragraph is a CLAIM (§20), and a
claim has to be re-read against the code on every edit; a 25-line post-mortem of a removed defect is
read like a contract by the next person.

The concrete repair is a budget rather than a rewrite: **a docstring states the CURRENT rule in at
most ~15 lines; the defect history goes to `docs/details/`**, where it already lives for every
subsystem, and the code keeps a one-line pointer. The module's own §20 rule ("a comment that
describes a past state must say so in the first sentence") is the fallback for anything long that
has to stay.

The second half is cheaper and nastier: **a comment that names a RENAMED identifier cannot be read
by any tool.** `withFindCommand` described clearing `findPatternRefused`, which is now a public
getter over `patternErrorInput` — so the sentence describes an assignment that no longer exists,
and the name still resolves, which is what makes it survive. Renames have to grep comments, and a
comment that names code should name something a reader can find.

**Generalisation:** a comment is code for the reader, and it needs the same two properties code
does — it describes the state that exists, and every symbol in it resolves.

## What this file deliberately does not contain

- **A pass-by-pass changelog.** The bugs are fixed, the fences carry the mutations, and the contracts
  live with their subsystem. A list of what was broken is a record of a codebase state that no
  longer exists, and it drifts: a CSS literal becomes a token, an export count goes stale, and the
  reader cannot tell which of its claims are still true.
- **The rules.** They are in [../editor.md](../editor.md), and in the per-subsystem files it links.
- **The subsystems.** `editor-shell.md`, `editor-focus.md`, `editor-bubbles.md`,
  `editor-find-replace.md`, `editor-tables.md`, `editor-keyboard.md`, `editor-accessibility.md`,
  `editor-urls-and-content.md`, `editor-safe-content.md`, `editor-docx.md`,
  `editor-code-blocks.md`, `editor-slash-commands.md`, `editor-upload.md`,
  `editor-placement.md`, `editor-public-surface.md`, `editor-context-menus.md`,
  `editor-styling.md`, `editor-styling-chrome.md`, `editor-styling-motion.md`.

If you are weighing whether to delete a fence: `docs/details/editor-testing.md` says how a fence is
required to be justified, and the test file's own header says what it prevents.
