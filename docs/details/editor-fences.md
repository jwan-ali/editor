# Editor fences: tests that read source and CSS

A fence guards a convention whose violation is invisible: the code still runs, type-checks and passes
every behavioural test. Running the tests in general is covered in
[editor-testing.md](editor-testing.md).

## Every source fence reads through `readSource`

Fences are written in single quotes and tabs, while `vp fmt` gives `.ts` and `.css` double quotes
and two spaces (`.svelte` files are not formatted). `testing/read-source.ts` respells the formatted
files back: string literals, found by the TypeScript parser, and leading indentation. **Read a module
source file with `readSource`, not `readFileSync`.** A raw read breaks a positive fence loudly, but a
`not.toMatch` fence keeps passing because it can no longer find the spelling it forbids.

Line wrapping and trailing commas are not undone, so a pattern that spans a call or a list has to
tolerate both. Files the formatter does not own, such as the kit's `dist/`, are read raw.

## ONE module walker

`moduleSources(ext, { includeServer })` in `testing/fence-blank.ts` lists the module's sources.
`MODULE_WALKER_USERS` names every fence that uses it with the policy it passes, and
`fence-blank.dom.test.ts` derives the callers from the tree and compares, so a new walker cannot
narrow or widen silently.

- The default is `includeServer: false`, because most rules are about a browser cascade.
- **The walker excludes `*.test.ts`**, so a fence does not fail on a deliberately wrong fixture.
- It returns RAW source; blanking is the caller's decision.
- One file can hold two policies. The table records the dominant fence's; `surface.dom.test.ts`'s
  relative-import fence passes `includeServer: true` at its own call.

### The comment blankers

`testing/fence-blank.ts` holds the blankers that source-reading fences share.

- **A block comment's opener must be preceded only by whitespace on its line, and its closer
  followed only by whitespace.** Pairing them naively matches `accept = 'image/*'` and blanks live
  code up to the next real closer, and the fence then passes over half a file.
- Line comments are a separate pass (`blankLineComments`, `blankComments`, and
  `blankSourceComments` for both).
- Newlines are preserved, so that a reported `file:line` is right.
- A lexer was not used: it would need strings, templates and regex-versus-division, and its bugs
  would be as silent.
- `blockCommentCountsBalance` is a report, not a guard: `'image/*'` contains an opener. It says not
  to trust a count-based assertion about that file.
- Do not spell a closer inside a block comment in that file.

## A fence's READER is a fence

`components/a11y.dom.test.ts` owns readers for constructs a regex cannot see: `startTags` /
`tagEnd` (brace- and quote-aware, so `>` in `onclick={() => …}` does not end a tag),
`attributeValue` (braced, literal and shorthand, across lines) and `elementBody` (depth-matched).
Each has its own `describe` with the inputs that break a naive version. `surface.dom.test.ts` does
the same for its graph walk and `tiptapValueClauses`.

- **Read the CONSTRUCT, not one spelling of it.** `class="…"`, `class={…}` and `{class}` are one
  attribute. A method body is brace-matched, not ended at an indentation, and every instance of it
  is checked.
- **Read the whole file, not a line**: the formatter wraps expressions.
- **Blank comments first**, unless the comment is the subject. A comment explaining a rule is a
  well-formed copy of it, and a regex finds it first.

## A substring test is not a selector test

"Does any stylesheet contain `.<class>`" also answers yes for `.ed-swatch` when the class is
`ed-sw`. Check class boundaries, and give the extractor that collects the class names its own test.

## The source-walking fence files

| File                          | What it fences                                                                                                                                                              |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `surface.dom.test.ts`         | the barrels; the eager tiptap graph; relative imports; comments (a `docs/…` path a comment names must exist, and no comment points at a bare line number)                   |
| `components/a11y.dom.test.ts` | every emitted class is styled; `aria-pressed` mirrors `is-on`; the name/tip convention; `aria-haspopup` derivation; always-mounted live regions; the input attribute blocks |
| `dead-exports.test.ts`        | every exported name is referenced somewhere else (tests are part of the corpus, not of the declarations)                                                                    |

The barrels' rules are in [editor-public-surface.md](editor-public-surface.md).

Other textual fences:

- `roving.dom.test.ts`: the editable-selector lists, the navigation key set, the modifier exemption,
  `focusout` handlers.
- `state/defer.dom.test.ts`: the timeout idiom (`clearTimeout` only in the helper), the
  fire-and-forget rejection handler, logging only through the seam in `state/`.
- `placement.dom.test.ts`: the viewport margin, `var()` fallbacks against `tokens.css` (also in the
  `.ts` files that emit CSS), raw colour literals, border-box.
- `dom.dom.test.ts`: one `visualViewport` listener site, one `isDetached`, `focusedChain`.
- `LinkForm.dom.test.ts`, `server/word/uploads.test.ts`: one bind list, one uploads mount.

`testing/a11y-nesting.ts` is the ARIA-nesting reader. It asserts an empty list, so each use is paired
with a non-vacuity probe.

No `<input>` may hand-write any of the four autocorrect attributes; it spreads
`PLAIN_TEXT_INPUT_ATTRS` or `PROSE_INPUT_ATTRS`, which differ only in `spellcheck` (alt text is
prose, but must not be autocorrected).

## A fence's SCOPE is a decision, and it is recorded

The relative-import fence in `surface.dom.test.ts` is wider than the walker's default twice over:

- **`server/` is scanned**: reaching out of the module is as much a portability break there.
- **Test files are scanned**: a test is the likeliest place for a host import, and no lint rule
  covers it. The file skips itself, because its reader test has to spell the forbidden import.

State what a fence excludes, and scope it to where the policy applies. The logging fence covers
`state/` only, since `mount-editor.ts` and `upload.ts` already report failures to the user.

## A fence claims a SCOPE, a MECHANISM and an ORDER

- **Scope**: the title must not claim more files than the body walks. Derive an exclusion (the
  fence's own path) rather than list it by name.
- **Mechanism**: an assertion has to observe what its comment describes. If the property has no
  observable effect (a private `WeakMap` key), fence its shape in the source.
- **Order**: mutual exclusivity does not pin precedence. `ContextBubble`'s surface ladder is read
  from the source, and compared with the template's `{#if}` chain.

**An exemption needs a reason that is CHECKED**: derive the file that defines the thing, and give
every other entry a predicate, so that an exemption that outlives its reason fails.

**Name a file one way**: matching one by path suffix in one place and by basename in another can
pick a different file.

## A source-walking fence is the right tool for "no OTHER spelling exists"

A runtime assertion cannot see that a policy has one seam rather than two, nor the order of CSS
declarations (`font: inherit` before the `font-size` it resets).

## The obligation on every fence

**A fence that nobody has watched fail is not evidence.** Run a mutation that must fail it, and give
each extractor a non-vacuity assertion, so that narrowing it later fails too. An assertion that
cannot fail is a comment with an `expect` on it. A fence that reports correct code is as useless as
one that never looks. Prefer deriving the set from the code to a hand-written list.
