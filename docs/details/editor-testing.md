# Editor testing and fences

Tests run in two Vitest projects, as in `ja-ui`: `server` (node, `*.test.ts`) and `dom`
(happy-dom, `*.dom.test.ts`). A suite whose assertions need jsdom (mostly geometry) says so in
its header with `@vitest-environment jsdom`. happy-dom answers some questions differently from a
browser, so an assertion that something is ABSENT is worth seeing fail once.

Seven suites run under jsdom. Six failed under happy-dom when tried in December 2026:
`TableHandles`, `table-handles`, `menu-dom`, `hover`, `mount-editor` and `doc-listeners`. The
seventh is `stored-document`.

Every pure helper has a sibling test, including the dispatch surface
(`actions.dom.test.ts`), the DOM→caret helpers (`menu-dom.dom.test.ts`) and the shell wiring
(`state/shell.dom.test.ts`). Every state module does too, except `state/form-ids.svelte.ts` — its
contract is covered from `components/a11y.dom.test.ts`, which has to call it from inside a component
anyway. State factories take injected getters (`() => editor`) so tests build mocks without tiptap.

The panel/find/ctx tests wire real state factories together through their hook APIs, mirroring
`createEditorShellState`'s wiring — **when adding a hook, extend the wired test, not just the unit.**
Invalid JSON and schema-invalid content are covered by real-editor extension tests (WebLARS's
server-side content test stayed there); find's `destroy()` (the `requestAnimationFrame` cancel for
`scrollToCurrentMatch`) is wired on Editor teardown so rAF doesn't fire after close.

Component tests use raw `mount()` / `unmount()` — deliberately **not** @testing-library/svelte: the
module's portability contract is tiptap + svelte only, and teardown-order tests want manual control
more than query ergonomics. A shared `tick()` after `mount()` is required either way — `onMount`
flushes on the microtask queue. Component tests need the vitest-only `browser` resolve condition
(`resolve.conditions` in `vite.config.ts`).

## Four techniques the module needs

**A `.svelte.test.ts` when a test has to drive a PROP change mid-mount** (`MenuPanel`'s slot-swap
refocus): Svelte 5 has no `$set` for a runes component, so the test needs `$state`, and a `.test.ts`
file gets no runes transform. `vite.config.ts`'s `include: ['src/**/*.test.ts']` already matches that
suffix.

**A module-level `vi.mock` in a dedicated file** for anything that must start from a singleton's
initial state: `code-block-highlight.grammar-failure.dom.test.ts` rejects the three `highlight.js`
imports, which is why the grammar-failure path needed `resetGrammarMemo` on `internals` before it was
assertable at all — without a reset the first successful registration makes every later assertion
short-circuit. Note `lowlight`'s registration is one-way, so "registers nothing" is only assertable
before anything has succeeded in that file.

**A test that calls a component-scoped helper from inside a component body.** `createFormIds` calls
`onMount`, so `components/a11y.dom.test.ts` has to call it from inside a component — which is how every
form surface uses it.

**A deterministic rAF harness whose `toFake` EXCLUDES `requestAnimationFrame`.** `state/find.dom.test.ts`
and `state/hover.dom.test.ts` stub the globals directly and flush the queue synchronously, because a
coalesced path needs a frame to run before it can assert anything. The trap is that a bare
`vi.useFakeTimers()` replaces the stub: sinon's default `toFake` set includes rAF, its fake rAF never
fires under `advanceTimersByTime`, and every assertion then measures a frame that never ran — silently,
and passing against the code under test. Name the faked globals instead. The harness must also make
`cancelAnimationFrame` actually SUPPRESS the callback: recording the id without dropping the frame
means `flushFrames()` runs work the coalescer believes it cancelled, which is exactly the leak a
"did teardown leave anything armed?" case exists to catch.

## Every source fence reads through `readSource`

Fences are written in single quotes and tabs. `vp fmt` gives `.ts` and `.css` double quotes and
two spaces (`.svelte` files are not formatted). `testing/read-source.ts` respells the formatted
files back before a fence sees them: string literals, found by the TypeScript parser, and leading
indentation. **Read a module source file with `readSource`, not `readFileSync`.** A raw read breaks
a positive fence loudly, but a `not.toMatch` fence keeps passing because it can no longer find the
spelling it forbids.

Line wrapping and trailing commas are not undone, so a pattern that spans a call or a list has to
tolerate both. Files the formatter does not own, such as the kit's `dist/`, are read raw.

## ONE module walker

`testing/fence-blank.ts` exports `moduleSources(ext, { includeServer })` alongside the comment blankers, and
`MODULE_WALKER_USERS` names every fence that reads the module's source together with the policy it
passes. `fence-blank.dom.test.ts` DERIVES the caller set from the tree and diffs it, so a fence that
starts walking on its own — the shape that made "which files does this fence read" a property of
whichever file you were in — is a failure rather than a silent narrowing. It also checks each entry's
declared policy against the call site's argument, so the table can be trusted without opening ten
files.

The default is `includeServer: false` because the rule is about what a BROWSER cascade resolves and
`server/` never runs one; the seven fences that read it say so explicitly, and the four files whose
fences disagree — `a11y`, `defer`, `placement` and `surface` — say which is which and why.

**The walker excludes `*.test.ts`.** A
fence that reads its own fixtures is a fence that fails on a deliberately-wrong literal in a test,
which is not a property of the module.

**The comment blanker is structural rather than a denylist**, and the naive version fails silently in
the dangerous direction. Pairing a slash-star opener with its closer matched `upload.ts`'s
`accept = 'image/*'` — a string literal whose text is indistinguishable from a comment opener — so the
pair ran to the next real closer and blanked ~275 lines of live code. No fence failed; they reported
success over half a file, and a count assertion that should have noticed read low. The opener must be
preceded only by whitespace on its line, which a string literal can never satisfy because it has a
quote in front of it.

The second half of that defect is in the blanking itself: `' '.repeat(n)` collapses a three-line JSDoc
block into three lines of spaces, so every `file:line` a fence reports points at the wrong line while
the VERDICT is right — which is worse than a wrong verdict, because the reader trusts it and concludes
the fence is broken. `fence-blank` preserves newlines.

### The comment blankers are a CONTRACT for every fence that reads source

`testing/fence-blank.ts` holds the blankers every source-walking fence shares, and their rules are a
contract for the OTHER files as much as for themselves:

- **A block comment's opener must be preceded only by whitespace on its line.** That is what makes a
  string-literal opener structurally unable to open a comment: a string literal has a quote before
  it on the same line, so the constraint cannot be satisfied by `'image/*'`.
- **A block comment's closer must be followed only by whitespace.** The pair is what the naive
  pattern matched, and the constraint on the closing half is what stops the pair running forward into
  live code.
- **Line comments are a SEPARATE pass.** A line comment cannot contain a newline, so running one
  combined pattern over both comment syntaxes is how the two get confused about where a comment
  ends. `blankLineComments` and `blankComments` are two functions for that reason, and
  `blankSourceComments` is their order.

**A real lexer was the alternative, and it was not taken.** A lexer would have to handle strings,
template literals, regex literals and the ambiguity between a regex and a division — a lot of
machinery whose own bugs would be as silent as the thing it replaces, for a codebase whose block
comments are all LINE-LEADING. The assumption the constraint buys is stated as prose rather than
as a constant, because nothing in the file reads one.

**`blockCommentCountsBalance` is a REPORT, not a guard.** `'image/*'` legitimately contains an
opener, so an imbalance means "a pattern here has a string in it" rather than "this file is
broken". The honest use is to distrust a count-based assertion about a file that comes back false —
a decision a caller can make and this function cannot. It keeps the assumption from being folklore
without declaring that the source obeys a rule.

**`blankBlock` is MODULE-LOCAL.** It has one call site, so exporting it would only offer a second
way to spell the newline-preserving form and a name to reach it by.

**One thing the file must never do: spell a closer inside a block comment.** It ends the comment,
and what follows is a parse error that has nothing to do with the reader being tested. The opener
is safe to write — block comments do not nest — so only one of the two delimiters is available,
which is worth knowing before editing any paragraph of that file.

### `moduleSources` returns RAW source, and one file may hold two policies

**The walker returns raw source: blanking is the caller's decision.** Three of the fences want a
specific one of the passes, and `media-queries.test.ts` wants a NON-length-preserving one — its
reader reports no line numbers, so preserving them buys nothing there.

**One file, two policies.** `surface.dom.test.ts` holds both. Its DOMINANT rule is the tiptap
client-import graph, which is genuinely browser-shaped and correctly excludes the server tree, so
that is the value its `MODULE_WALKER_USERS` entry records. Its relative-specifier fence is a
PORTABILITY rule rather than a browser-shaped one — the Word converter reaching out of the tree is
exactly as much a break as a component doing it — and it passes `includeServer: true` at its own
call site, where the reason is recorded. The table field is therefore "the policy the DOMINANT
fence in this file passes", and `MODULE_WALKER_USERS`'s own docstring says so.

## A fence's READER is a fence

`components/a11y.dom.test.ts` owns the module's source readers, and each one exists because a regex could
not see the construct:

- `startTags` / `tagEnd` — brace- and quote-aware, so a `>` inside `onclick={() => …}` does not end a
  tag. `/<(?:button|a)\b[\s\S]*?>/` stopped at the first `>`, and fifteen of the module's buttons were
  being read that way.
- `attributeValue` — reads the braced, literal AND shorthand spellings and spans newlines.
- `elementBody` — depth-matches.

They have their own `describe`, asserting the exact inputs that broke each: a `>` inside a handler, a
`>` inside a quoted value, a line count across both comment syntaxes, all three attribute spellings,
the four things `attributeValue` must NOT match (`aria-label` when asked for `label`, `class:is-on`
when asked for `class`, a `label` inside another prop's expression, a spread), and a nested same-name
element for `elementBody`.

**That block exists for a specific reason worth recording: the tag scanner has no isolating
mutation**, because a second fence (the `.is-on` derivation's equality list) was already catching the
consequence of a truncated tag for every `ed-` control. So the readers are pinned on their inputs
rather than left resting on a mutation that could not be built. "No mutation reaches it" is not
evidence the reader was right — only that a second fence was covering the same ground.

**A reader must blank comments, and this file's own rule is why that is easy to forget.** The forced-
colors fence for `.tbl-preview` matched its own rule's comment: two lines above the declaration,
quoting the selector it explains, wrapped across a newline the pattern's `\s*` spans. Deleting the
rule left the suite green. A comment written to explain a specificity fix is a well-formatted copy of
the construct under test, which is exactly what a regex finds first — and `mediaBlock` returns its
block RAW, so nothing upstream had blanked anything. The three new fences in that file strip
`/\*[\s\S]*?\*\//` before matching, and so does `state/upload.dom.test.ts`'s body reader, which
paren-matches the signature rather than anchoring on the first `=> {` in the sliced source (adding one
`const report = (m: string) => { … }` inside the function truncated the extracted body and the fence
reported zero guards for a function that has one).

Both are the same lesson this section already states, reached from a new direction: the reader is not
plumbing, it is the thing under test.

## The source-walking fence files

Three files walk the module's own source, and between them they own the module's structural claims.
They are also the module's fence READERS in the literal sense: a source-walking fence is only as
good as the reader that feeds it.

| File                          | What it fences                                                                                                                                                                                         | The readers it owns                                                                                                         |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| `surface.dom.test.ts`         | the three barrels; the eager tiptap graph; the relative-import portability rule; the two COMMENT fences (a `docs/…` path a comment names must exist; no comment may point at a bare line number)       | `staticallyReachableFrom`, `staticRelativeSpecifiers`, `tiptapValueClauses`, `resolveRelativeModule`                        |
| `components/a11y.dom.test.ts` | the accessibility rules: every emitted class is styled; the `aria-pressed` ↔ `class:is-on` mirror; the accessible-name/tip convention; the `aria-haspopup` derivation; the always-mounted live regions | `startTags`, `tagEnd`, `attributeValue`, `elementBody`, `bracedValue`, `emittedClasses`, `assignedClasses`, `stripComments` |

`dead-exports.test.ts` is the third, and it fences REFERENCE rather than presence: every name a
source file exports must be named somewhere else in the module (another source file, or a test).
`surface.dom.test.ts` pins what the PUBLIC barrels carry, so an export going missing is red — but an
export nobody reaches for is invisible to it, and to `tsc`, which is content with an unused
`export`. `state/defer.ts` carried a `deferOnce` helper with zero call sites in the module _and_ its
tests while the one site that justified it hand-rolled the same `setTimeout`; the fence found that
and three dead `XState = ReturnType<typeof createX>` aliases on its first run.

Two properties make it work, and the first is why it is not just a `grep`: test files form part of
the CORPUS but not of the DECLARATION set, so a helper exported for a fence to drive is alive while
a fence's own `expect` cannot resurrect the export it inspects. The second is the synthetic-corpus
case — the fence asserts its own reader against a two-file fixture, because an assertion that the
module happens to be clean says nothing about a walker that stopped seeing.

The barrels' own rules — which name belongs on which surface, and how the five derivations that
assert their exhaustiveness work — are in
[editor-public-surface.md](editor-public-surface.md).

**Both files assert their own readers, because a reader that stops seeing its subject cannot report
that it stopped.** `surface.dom.test.ts` pins the graph walk with a non-vacuity case that proves it
reaches `extensions.ts` and does NOT reach `code-block-highlight.ts` — the latter is imported
dynamically, so a walk that counted dynamic edges would be checking a graph the bundler never
builds — and pins `tiptapValueClauses` against synthetic sources, because the fence it guards could
not see a bare side-effect import at all. `components/a11y.dom.test.ts` gives each of its readers its
own `describe` with the exact inputs that broke it.

**Two rules the readers share, and they are the same rule reached twice.**

- **A reader must read the CONSTRUCT, not one spelling of it.** `class="…"`, `class={…}` and
  `{class}` are one attribute, and a reader that matches the quoted form only is a fence that
  silently stops covering the module the moment a value stops being constant — which is the
  direction these attributes travel.
- **A reader must see the WHOLE file, not a line.** A fence that splits the source on newlines and
  matches each line is reasoning about a different program from the one the author wrote, because
  the repo's own `prettier` (`printWidth: 100`) wraps a computed attribute across three lines. Strip
  the comments — preserving the line count — then scan the file as a whole.

## A fence's SCOPE is a decision, and it is recorded

The relative-import fence in `surface.dom.test.ts` is the module's clearest case, because its scope is
wider than `moduleSources`' default in BOTH directions, and each widening has a reason.

**`server/` IS scanned** (`includeServer: true` at that call site), unlike the tiptap client-graph
fence in the same file. The tiptap rule is browser-shaped — the Word converter is Node and imports
tiptap values on purpose — whereas the relative-import rule is a PORTABILITY rule: the server tree
reaching out of the module is exactly as much a break as a component doing it, and
`server/word/convert.test.ts` is where a `$lib` import is most tempting to add, since the host
helpers it needs are injected for exactly that reason.

**The TEST files are walked too**, which `moduleSources` deliberately excludes. A test is module
source in the sense that matters here: it is the most likely place for a host import to appear,
no lint rule covers them, and a fence that skipped them would stop
noticing the moment someone wrote a helper that spelled it. `surface.dom.test.ts` skips ITSELF, because
its own reader test has to name `'../../server/db'` and `import(`../../server/db`)` as string
literals to prove the reader sees them — and a reader that cannot tell a string literal from a use
is a reader that cannot police anything. Every other test file is still walked.

## A source-walking fence is the right tool for "no OTHER spelling exists"

A runtime assertion cannot see that a policy has one seam rather than two: `callHostCallback` logging
unguarded beside `editor-menus.ts#warnOnce` gating on `import.meta.env.DEV` is two policies, and both
behave correctly in isolation. The same is true of "every `state/` store logs through
`reportDegradation" and of a stylesheet's declaration ORDER — no rendering assertion distinguishes a
`font: inherit`that precedes the`font-size` it resets from one that follows it.

So `state/defer.dom.test.ts` walks the module with `moduleSources` and asserts the policy structurally:
no `console.error` / `console.warn` in any `state/` file except the seam that owns the call, and that
the seam really does gate on DEV (without which the constraint would be one the module never had).
`SlashCommandList.dom.test.ts` reads its own sheet the same way — through `blankSourceComments`, because
a prose comment containing a brace truncates any regex reading the rule beneath it.

**Scope a fence to where the policy actually applies, and say what it excludes.** The logging fence
covers `state/` only: `mount-editor.ts` renders a Retry row and `upload.ts` writes a status row, so
their failures are already reported to a user and gating them is a product decision about production
diagnostics, not a consequence of the per-keystroke defect that motivated the seam. A fence that
claimed the whole module would have been refused as wrong.

## A fence claims a SCOPE, a MECHANISM and an ORDER — three claims, three instruments

A fence reads as one assertion, but it makes three claims, and they do not come with each other.
Each one needs its own instrument, or it is a claim with none.

**The SCOPE — which files it walks.** A title that names a scope the body does not walk is the
weakest kind of fence, because it looks covered. `surface.dom.test.ts`'s `:NNN` fence was titled "no
source or test COMMENT points at a bare line number" while its body walked the module's own sources
only — the walker skips `*.test.ts` by design — so a test file could carry a bare `file.ts:123`
pointer for ever, and the defect that fence exists for was IN a test file
(`mount-editor.dom.test.ts` carried four `:NNN` coordinates, every one already wrong). The fence now
walks the test tree too, and the one exclusion is **derived**: this file's own path, because a
fence's reader test has to spell the shape it exists for (the mutation is written inline, as a
string literal). A derived exclusion follows the file if it is renamed; a name in a list does not.

**The MECHANISM — what the code does.** A comment that describes a mechanism no assertion reads is
not a weaker claim, it is a CLAIM with no instrument. `editor-menus.test.ts` said the memo's outer key
was a `WeakMap` next to `expect(Object.getPrototypeOf(config)).toBe(Object.prototype)`, which reads
the CONFIG's prototype and cannot see the cache at all. When the property has no observable
consequence — the cache is module-private, so no caller can see whether the key is weak — the honest
instrument is a fence on its SHAPE, read off the source; when it has one, the assertion has to observe
it. Either way the comment and the assertion have to describe the same property.

**The ORDER — which of two exclusive branches wins.** **Mutual exclusivity does not pin a
precedence.** If only one branch can be true, every order produces the same answer, so no
behavioural test can see the order at all — which is why `ContextBubble`'s surface ladder was
asserted only by mutual exclusivity and its precedence was unpinned. The order still decides the
surface, because the three deriveds read `bubble.contextMenu` INDEPENDENTLY and it is a
`$state.raw` the caret rewrites: two of them can be evaluated against different targets. The fence
reads the ladder's own branches, in order, and cross-checks the TEMPLATE's `{#if}` chain against
them — one precedence, two spellings.

**A reader that stops at a FORMATTING ARTEFACT reads the wrong INSTANCE.** `extensions.dom.test.ts`'s
`renderHTML` reader ended at the next line indented with two tabs — an indentation, not the end of
the method — and then filtered to the two return shapes it happened to know. So an override that
returned a node spec without the merge was not reported: the window had closed, and the only bodies
it looked at were the two it recognised. Read the CONSTRUCT (the method's own body, brace-matched)
and check EVERY instance of it. The mutation proves it: on a copy of the file with the merge
removed, the old reader reports nothing and the new one reports the bare `return`.

**Isolation is a SEAM, not a registry reset.** `vi.resetModules()` is a global hammer: it clears
every module's cache in the file — including the ones the other suites in it hold memoised state in
— and it leaves the file with two instances of the module under test, whose memos disagree. A module
that memoises a singleton (`server/to-json.ts` memoises its `MarkdownManager`) needs a mock that
reaches the memoised INSTANCE, not a fresh module: mocking the CLASS the singleton is built from —
a subclass whose `parse` consults a switch — reaches it without any cache being thrown away. This is
`resetGrammarMemo`'s argument applied to a module that has no such seam yet.

**An exemption must carry a reason that is CHECKED.** `menu-dom.dom.test.ts`'s "one spelling of
`isDetached`" fence exempted two files BY NAME, so a third could join silently — and the two
exemptions are not the same kind of thing: one is where the check is DEFINED, the other asks the
OPPOSITE polarity of the same question. Derive the home (the file that defines the check) and give
every other entry a predicate that must hold: the polarity exception is earned only while the file
still asks the positive question, still avoids the negated spelling, and still uses the guarded form
for its negative one. An exemption that outlives its reason then FAILS instead of sitting there.

## The obligation on every fence

**A fence is a claim; a claim nobody has watched fail is not yet evidence.** The durable obligation is
not the individual fixes but this: every fence carries a mutation that was run to confirm it fails,
and the three extractors carry a non-vacuity assertion so the next narrowing of one is itself a test
failure.

Fences that arrived unable to fail, and what each was blind to:

| Fence                                                    | What it could not see                                                                                                                                                                                                                                                                                                                                                                |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `a11y.dom.test.ts` name/tip                              | the `aria-label="…"` form only. 19 of 23 labels are `{expr}`, so it compared one pair — the documented counter-example, which passes by design.                                                                                                                                                                                                                                      |
| `a11y.dom.test.ts` `propagatedToggleClasses`             | a hand-typed list of 6, missing `ed-ftgl` (the very control the fence's comment named as the live violation), `ed-tcell` and `ed-trig`. The list is now derived from the markup.                                                                                                                                                                                                     |
| `a11y.dom.test.ts` `aria-pressed` state                  | a hand-typed `/aria-(?:pressed\|checked)=\{/`, i.e. the braced form only. A literal `aria-checked="true"` was invisible — and invisible to its `.is-on` partner too, which skips a button with no toggle to find.                                                                                                                                                                    |
| `a11y.dom.test.ts` `.ts` class names                     | `className` and `classList` only, with a docstring claiming the module writes no `class="…"` in a `.ts` file. It does: `code-block-highlight.ts` used `setAttribute('class', className)`, and the name was a **parameter**, two functions from the assignment that consumed it.                                                                                                      |
| `a11y.dom.test.ts` scoped-style skip                     | an exemption by FILENAME with no bound (`if (base === 'SlashCommandList.svelte') continue`).                                                                                                                                                                                                                                                                                         |
| `a11y.dom.test.ts` class-existence #2                    | an `ALL_STYLESHEETS.includes('.' + token)` guard beside `definesClass`. It **could not fail**: a regex match for `\.token` implies the substring is present, so it could only duplicate the offender two lines above.                                                                                                                                                                |
| `a11y.dom.test.ts` `aria-haspopup`                       | read the file LINE BY LINE, so the banned computed value was invisible in the multi-line form the repo's own prettier produces; and read only `.svelte` markup, so a `setAttribute` in `.ts` was outside it while the comment counted "three" literals its own extractor could not see.                                                                                              |
| `TipWrap.dom.test.ts` double-exposure                    | `btn.closest('[aria-hidden="true"]')` — `closest` walks ANCESTORS, so the PROXY satisfies it. Moving `aria-hidden` up to the proxy takes `role="button"`, the name and the mirrored state out of the tree together, i.e. strictly worse than the bug the test protects.                                                                                                              |
| `surface.dom.test.ts` eager-tiptap                       | the clause pattern needs `from`, so `import '@tiptap/pm/view';` was never enumerated — the most value-heavy form. The allow-list was basenames, so a new file with an exempt name inherited the exemption.                                                                                                                                                                           |
| `roving.dom.test.ts` editable selectors                  | the quote class excluded the **backtick**, so no Svelte template literal was captured — including the `ContextBubble` guard its own comment names. The body excluded quotes, so `[contenteditable="false"]` was uncapturable. Read line-by-line, so a prettier-wrapped call split call from selector.                                                                                |
| `mount-editor.dom.test.ts` touch-tap guard               | called `handleDOMEvents.pointerup` and `handleClick` **synchronously in one block**, so the microtask checkpoint a browser performs between the two dispatches never happened and the guard's reset never ran. The guard was dead in every browser; the test was green forever. A _second_ test then asserted the microtask reset directly — a fence **confirming the defect** (§5). |
| `code-block-highlight.grammar-failure.dom.test.ts` reset | asserted a post-reset counter `> 1` when one attempt already walked the document twice. The literal was already satisfied with the guard still held — unfalsifiable in the direction that mattered. The claim is "the walk ran AGAIN", so it had to be a **delta** against a baseline captured at the guard.                                                                         |
| `surface.dom.test.ts` bare-console fence                 | "no `console.*` inside a `catch`" fired on **seventeen** sites that are correct: already `import.meta.env.DEV`-gated, server-side, or faults the module's own policy says earn a log. Deleted, and replaced by two fences naming the constructs that actually had the defect (§13: the thing a fence names is usually the thing a correct edit changes).                             |

Two of those four are the same lesson as §4 from the other end — a reader that reports
everything is a fence nobody keeps, and one that reports nothing because it never looked is
indistinguishable from a green suite. The touch-tap pair is the sharpest version: **ask what
the BROWSER does between two events, then make the test do that**, because a test that omits
the ordering tests a program that cannot run.

Two new fences were added rather than repaired, and both are the "derive the set" shape:

- **`testing/a11y-nesting.ts`** — the ARIA-NESTING reader, which asserts `[]` and is therefore paired
  everywhere with a non-vacuity probe. It ships its own evidence: the mutation that must fail it,
  the repaired shape that must satisfy it, a `role="group"` bridge it must NOT flag, and a real
  mounted `Swatches` so it is not exercised only on `innerHTML`.
- **`surface.dom.test.ts`'s docs-path and `:NNN` fences** — a `docs/….md` a source comment names must
  exist on disk, and no comment may point at a bare line number. The `:NNN` reader deliberately
  does **not** blank comments first: the coordinate IS in a comment, so blanking them makes the
  reader unable to see its own subject (§4 again, and §17's rule in the opposite direction —
  blank comments before matching a REGULE, not before matching prose that is itself the target).
  The two shapes are indistinguishable at the character level — a JSON property looks exactly like a
  bare path-and-line pointer — so the resolution is at the WRITER's end: a comment that needs a
  JSON example writes the value without the `"key":123` shape. Widening the reader to skip quoted
  keys would exempt every future offender instead.

Two more were partial rather than vacuous: `placement.dom.test.ts`'s `var()`-fallback fence read
`.css`/`.svelte` only, while the module emits CSS from two `.ts` sites — the first being
`extensions.ts`'s inline node `style:` whose `var()` is the only thing keeping an authored colour from
rendering as `inherit` in the server DOCX export; and `a11y.dom.test.ts`'s class-existence fence saw zero
classes from `.ts`, where `code-block-highlight.ts` builds a whole floating surface by `className`
assignment. Both are asserted against their file-type list so the glob cannot quietly narrow back.

**Three existing fences could not fail either, which is the point of applying the test to what the
module already ships.** The `void`/`.catch` fence asked its question once per FILE rather than per
statement, so every file containing a `void` already contained a `.catch(`; `GROUP_ORDER` was called
canonical while the fences around it checked `LABELS ↔ GROUP_OF` membership and never the render
order; and the `destroy` test asserted three flags the same function reset by hand three lines above
the funnel.

## A substring test is not a selector test

`a11y.dom.test.ts` asked "does any stylesheet contain `.<class>`", which also answers yes for
`.ed-swatch` when the class is `ed-sw` — and for `.i` when the class is `i`. That second one is the
story: the extractor that pulls class names out of a Svelte attribute wrote
`for (const [, lit] of …) out.add(lit[1] ?? lit[2])`, and `[, lit]` destructures the MatchArray — so
`lit` was already group 1, a STRING, and `lit[1]` was its second CHARACTER. Every interpolated class
in the module was being extracted as its own second letter (`'tiptap-view'` → `i`), and the fence has
been checking `.i` ever since, passing only because `.i` is a prefix of `.is-loading`. Tightening the
check to a class BOUNDARY is what finally surfaced it.

## A claim has a UNIT, and a fence has a SPELLING

Three shapes that read as fences and are not:

- **A budget asserted in the wrong UNIT.** `MAX_FILENAME_BYTES` is a UTF-8 _byte_ budget, and the
  case that held it compared `out.length` — a CHARACTER count, which on the all-ASCII input it used
  is the same number. The cap could have been characters for as long as the fixture was ASCII,
  because the fixture was the only place the two units part company. **A rule stated in one unit
  has to be asserted in that unit, and its fixture has to carry the input where the units differ**
  — a CJK or emoji title, whose character count is far under the cap and whose byte count reaches
  it.
- **A non-vacuity assertion that cannot fail.** `expect(readFileSync).toBeDefined()` reads as "the
  reader is looking at something" and proves nothing: the imported binding is always defined. The
  check has to name the property that would be LOST — the map's entry is the file it names (a fresh
  read of that path is byte-identical), the map's entries are distinct (the fence did not read one
  file four times). **An assertion that cannot fail is not a check; it is a comment with an
  `expect` on it.**
- **One file, ONE spelling of a file.** A fence that identifies a file by the tail of its path
  (`rel.endsWith('defer.ts')`) and, elsewhere, by its basename (`base === 'defer.ts'`) has two
  spellings of the same file — and the suffix one picks a DIFFERENTLY-NAMED file whose path ends
  with the same characters. **One spelling per file (the basename, matched exactly), and the
  ambiguity fenced too**, so a colliding name is a test failure rather than a silently wrong file.

The third is the module's own "two answers to one question, and the two can drift", applied to a
fence's own identifiers: the reader is part of the fence (§ "A fence's READER is a fence"), and so
is the NAME the reader is given.

## The textual fences, and the shape they share

Each one guards a convention whose violation is **invisible** — a wider selector, a duplicated clear,
a second `8px`, a class that styles nothing, a modifier test that reads perfectly reasonably — where
the code still runs, still type-checks, and still passes every behavioural test. A fence is the only
thing that can catch those, and each had a live instance when it was written.

- **`roving.dom.test.ts` holds three**: the editable-selector lists, the navigation key set, and the
  MODIFIER exemption.
- **`defer.dom.test.ts` holds two**: the timeout idiom (`clearTimeout` outside the helper, and
  `setTimeout` outside it except `export-markdown.ts`'s fire-and-forget object-URL revoke), and the
  fire-and-forget rejection handler.
- **`placement.dom.test.ts` holds four**: the `--ed-viewport-margin` pin, the general `var()`-fallback
  pin (it resolves nested `var()`s and compares each fallback against the values `tokens.css`
  declares, so the slash popup's three former drifted fallbacks would all fail it), the
  raw-colour-literal copy fence, and the root-box border-box family fence.
- **`components/a11y.dom.test.ts` holds seven**: every emitted class has a rule; the name/tip pair; the
  no-autocorrect block; a trigger's `aria-haspopup` being derived from the panel's own data; the
  `class:is-on` ↔ `aria-pressed` mirror; that only `TipWrap`/`IconToggle`/`BubbleButton` write
  `aria-pressed`; and the live-region always-mounted + focus-on-open fences.
- **`menu-dom.dom.test.ts` holds three**: the single `visualViewport` capture, the one-home
  `isDetached` check, and the `focusedChain` scroll policy.
- **`LinkForm.dom.test.ts` and `server/word/uploads.test.ts` hold one each**: the one-place `LinkForm`
  bind list and the one-home uploads mount.

Two of the `defer.dom.test.ts` fences are absences, which is the only shape that makes a pair
inexpressible.

The no-autocorrect fence is worth singling out because **no `<input>` may hand-write any of the four
attributes** — whether or not it also spreads them, and the two blocks must differ in `spellcheck`
alone. The original spread pattern was `(?:PLAIN|PROSE)_INPUT_ATTRS` against a constant named
`PLAIN_TEXT_INPUT_ATTRS`, so it counted one spread where there were five; and it `continue`d past the
attribute check on any tag that spread, so the mutation that mattered most — a tag that spreads the
block AND hand-writes one attribute — passed.

`PLAIN_TEXT_INPUT_ATTRS` / `PROSE_INPUT_ATTRS` are one exported value each, not five hand-written
attribute groups. `PROSE_INPUT_ATTRS` exists for a reason: alt text is a **sentence about a picture**,
so a red squiggle under it is noise — but an alt-text autocorrection is still wrong, so the variant
re-declares `spellcheck` over the plain block rather than becoming a second full spelling that can
drift on the other three. The one that mattered in practice was `autocapitalize`: a phone keyboard
capitalising the first character of a URL had the link form silently producing `Https://…`.

## A structural-only seam

`setAriaControls`'s release is unit-tested for the property every one of its four callers depends
on — it removes the token only when the id still matches. That was the table-handle bug, and it is
invisible in every other test: the token is a string on an element nobody reads.

## `internals.ts` needed exhaustive pins, and two tools to get them

It is the module's largest surface, and its only in-repo importer is `surface.dom.test.ts`'s namespace
import — so nothing in the repo could regress it. The hand-curated `REWIRING_SEAMS` list covered a
minority of its value exports, and its own header conceded it was "NOT an exhaustive key pin": the
rest could be renamed or deleted and every check in the file would still pass. (The list and its
coverage are properties of that moment, so no count is written here — a figure beside a claim about
coverage is a figure that rots.)

**A `export type { … } from` produces no runtime key**, so `Object.keys` on the namespace omits every
type-only re-export and a rename among them would slip past a suite that is otherwise exact. The
surface is pinned twice: the values by a runtime key-set, the types by a type-only `import` that
fails `pnpm check`. `PinnedTypes['length']` is asserted as well, because deleting a name from the
tuple is the one edit that would otherwise make the type pin vacuous.

`ALSO_PINNED` is grouped by KIND rather than by importance, with each group's comment saying why that
kind belongs on a host surface at all — so adding a name has to answer a question, which is the moment
the pin is worth anything. `PinnedTypes` is a flat alphabetical tuple, kept that way so a diff shows a
name moving rather than a whole group re-sorting.

## Coverage inventory

**Mounted in jsdom, behaviour-bearing:** `TableHandles` (`components/TableHandles.dom.test.ts` mounts it
with stubbed rects: pointer→handles rendering, handle→bubble, band-vs-registry dispatch routing,
outside-press/scroll close paths, and the two focus contracts the handles had none of — a pointer move
that resolves to no table must not unmount a handle button that holds focus, and a scroll/resize
dismissal of the bubble must hand focus back to the document), `TableCellHandle`
(`components/TableCellHandle.dom.test.ts`: the handle exists only for a merge/split target, anchors to its
corner, opens a bubble named by arm, dispatches/declines/announces, and follows hover and
`selectionUpdate`), `ContextBubble`, `FindPanel`,
`SlashCommandList`, `LinkForm`, `ImageForm`, `MenuPanel`, `Toolbar`, `BubbleShell`, `IconToggle`,
`PanelShell` (transitively, via `MenuPanel.svelte.dom.test.ts` — which also asserts the `aria-controls`
wiring `PanelShell`'s `$effect` owns — and `PalettePanel.dom.test.ts`), `TableGrid` (covering
the two-cursor `tabindex` expression, `Home`/`End` following the keyboard cursor and not the hover, and
the memoized `TABLE_GRID_LABELS`), `PalettePanel` (including the swatch
roving/double-step regression and the retired-hex tabindex fallback), `TooltipOverlay`
(including the post-render re-clamp), `LinkPreviewCard` (the `href`/`safe` pair, whose disagreement
is made unrepresentable rather than merely tested), `ImageStatusRow` (the paused/resumed expiry
timer), `TipWrap`, `LiveRegion`, `BubbleButton`, `PanelTrigger`, `PanelSwitch`.

**No dedicated test:** `Swatches` (covered only for roving and the retired-hex tabindex, via
`PalettePanel`; still uncovered are `colorName`'s retired-hex fallback and the case-folded compare of
the applied colour against the palette rows), `FormShell`, `TextField`.

No count is written beside any of those lists, and that is the same rule: a per-file test count is a
figure that rots on the next case added to either side, and the two that used to sit here (a
`TableGrid` count and a `PalettePanel` count) were both already wrong.

Two test-quality notes worth stating rather than hiding: `state/table-grid.dom.test.ts` stubs `cell.closest`
on an element that was never appended, so a future `contains()` / `isConnected` guard in the production
path would be invisible to that one case (the earlier case in the same file uses a real attached
container, which is the honest form); and the pathological-payload tests in `mount-editor.dom.test.ts`
**do not carry a timeout override — the fix was the payload, not the budget.** jsdom's `DOMParser`
is superlinear in NESTING depth specifically (same node count, 500 deep → 45 ms, 1000 → 136 ms, 2000 →
483 ms, 3000 → 971 ms, while 5000 _sibling_ divs parse in ~155 ms — it is the ancestor chain that
costs). The two depth tests are one, at 2000 — still 20× `MAX_CONTENT_WALK_DEPTH`, a number
that no longer guards this walk, since the paste guard is a single `textContent` read — and
the read-count test pins the answer at exactly 1 for a payload both deep (140 nested wrappers)
and wide (400 reps), which is what makes depth arbitrary rather than
load-bearing. The file's tests went from 2.45 s to 0.66 s.

**The lesson is the one the fences already state about a COST claim: a documented budget is a
measurement, and a measurement nobody re-runs is a hope.** The quoted figures had drifted outright
while the sentence around them kept asserting a fix that a fourth test then undid.

## `mergeOrSplit`, and the rest

`mergeOrSplit` merges only on a multi-cell `CellSelection`; see
[editor-tables.md](editor-tables.md#merge-and-split).

`find.scrollToCurrentMatch` uses `storage/coords` + `getViewport()` — never a `querySelector` on the
current-result decoration nor a raw `window.innerHeight` — so find/scrollback does not couple to the
extension's decoration class names or to scattered viewport reads.

`code-block-highlight.dom.test.ts` covers the language menu extracted out of the node view
(`buildLanguageMenu`) and the node-view glue itself (`update`/`stopEvent`/`ignoreMutation`/`destroy`
via `createCodeBlockNodeView`). `code-block-decorations.dom.test.ts` covers the highlighting plugin:
equivalence with a highlight from scratch after each kind of edit, what each edit costs, and the
deferred auto-detection. `extensions.ts` shares one `baseExtensions` helper so the
client/import/export sets cannot drift. `editorMenus` is deep-frozen.

The markdown-manager promise resets on failure so one transient error cannot poison later imports.
