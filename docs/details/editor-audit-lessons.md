# Editor audit lessons

**How to test and audit this kind of code.** The editor's own rules are in
[../editor.md](../editor.md) and each subsystem's contracts in its file under `details/`. These are
claims about the _assertion_ rather than about the code: each is a way for a suite to be green
while something is wrong.

Code and docs cite these by number, so keep the numbers stable.

## 1. A test must build the shape production has

A test has to construct the value the way production does, and a claim that an object's identity
is stable has to be measured against the runtime.

Elements read out of `$state` come back wrapped in a deep proxy, so `===` against the module's own
object is `false` there and `true` on a plain literal. A `.test.ts` file gets no runes transform: a
test that needs `$state` is named `*.svelte.test.ts` or `*.svelte.dom.test.ts`.
`slash-command.proxy.svelte.dom.test.ts` builds the proxied shape and compares it with a literal.

## 2. A fixture that omits the distinguishing input makes a test unfailable

The fixture must hold the input that tells the two branches apart. A test of "the count is read
after the flush" needs a pending debounce, or both readings coincide and it cannot fail.

The same applies to a source fence. "This file has a `void`, and also a `.catch(`" is satisfied by
unrelated code. Better than counting is making the fault unwritable: `fireAndForget` is the one
place for a discarded promise, and the fence bans the raw `void <promise>` elsewhere.

## 3. Absence-of-bad is satisfied by a gate that rejects everything

**A gate needs a test that a SAFE value PASSES. A fence needs a test that the mechanism is
REACHED, not only that its effect is absent.**

A gate that rejects everything, a timeout wired to a signal nothing listens to and a flag that is
always set all satisfy "the bad outcome did not happen". For the same reason the fence for the
`needsSafeHref` flag asserts membership in both directions.

## 4. A reader that finds nothing and a reader that is not looking look the same

A fence that derives what it checks needs a non-vacuity assertion: an empty result from a reader
that stopped seeing the code looks exactly like a clean module.

A reader can also stop seeing only part of the code and show it as a slightly wrong number, not as
nothing. `'image/*'` in a string opens a block comment for a naive blanker, which is why a comment
opener counts only when nothing but whitespace precedes it on its line.

## 5. A fence can confirm the bug

**A shared predicate that rejects a key is a statement about which keys a caller must handle
BEFORE it.** `isRovingNavKey('Enter')` is `false` and tested as such, so an Enter arm placed below
`if (!isRovingNavKey(event)) return false;` is unreachable while both pieces look correct. Nothing
in the predicate's own file shows the ordering.

Likewise, key a fence's exemption on the accessor being fenced, not on the name of its caller.

## 6. "It is enforced" and "it is enforced where it matters" are different claims

Only "it is enforced where it matters" can be tested. Ask for the shortest user action that
reaches the line. If there is none, the defect is either unreachable or waiting for a future
caller, and the fence belongs on the construct.

## 7. A count floor is a non-vacuity bound, not a target

A minimum count in a fence only shows that the reader saw something. Sharing code lowers the
number of copies, so lowering the floor is then correct, and a comment that says the count can only
rise is the bug.

Keep the floor anyway. It is what shows that the fence can fail. Derive the list being checked
rather than enumerating it, so that the next entry is covered.

## 8. Measure the dimension that is actually superlinear

Measure what drives a cost before raising a timeout or accepting a slow test. jsdom's `DOMParser`
is superlinear in nesting depth, not in node count.

The cheap way to make a hostile payload expensive can be breadth as well as depth, and a walk that
reads `textContent` at every node is already quadratic, since `textContent` is transitive.

## 9. A speculative fix for an unreachable defect is a regression waiting

**A claim with no observable consequence must not be "fixed" speculatively.** Such a rule gets a
fence on its shape, or it is not claimed.

`viewport-watch` is the example: the floating surfaces construct the store during render, so an
`$effect.root` with `flushSync()` inside the factory re-enters the scheduler and overflows the
stack. A test that calls the factory at top level is never inside a flush and cannot see it.

## 10. The fences you write are the ones most likely to be wrong

**Audit the fences you are writing before the code you are writing.** The usual fault is reading
one spelling of a construct that the module writes several ways: line by line where the formatter
wraps, markup only where a `.ts` file sets the attribute, `closest` where the element matches
itself.

Read the construct with every mechanism the module uses, and pin the reader on the exact inputs it
must see. A fence that only bans the defect can also ban the fix.

## 11. A docstring can be attached to the wrong declaration

Two JSDoc blocks back to back leave one declaration with the other's comment, and no fence that
reads markup, imports or behaviour can see it.

A named constant that nothing reads is the same kind of fault: a second spelling of a fact that
nobody checks. Delete it.

## 12. A fence producing a false positive is grounds for distrusting the next one

When a fence first fires on correct code, suspect the instrument before the code, and keep
suspecting it. A reader that reports everything is a fence nobody keeps.

## 13. Anchor a fence on the CLAIM, not on the spelling of the construct

What a fence names literally is often what a later, correct edit changes, and a fence that turns
red for the wrong reason gets deleted. Read the claim:

- **The guard's presence, not its text:** "every mention of `dropHandles` in the effect is
  `untrack(dropHandles)`" survives a second clause in the `if`.
- **The relationship, not the position:** "the Enter arm precedes the `isRovingNavKey` return".
- **A derived input, not an enumeration:** read the list from the source.

Write the change that must fail the fence, and check that it does.

## 14. A rule stated in prose and not fenced is a rule the next edit breaks

Numbers, line references and consumer counts in prose go stale, the furthest from their subject
first, and they still read as confident. Name the symbol instead: "the `keydownTarget` arm below",
not a line number; no "this has two consumers".

A bare `:NNN` is fenced. A JSON property written as `key` and a number can have the same shape, so
write such a value another way.

## 15. A budget fence must read the GROWTH, not one coordinate on the curve

A time budget sampled at one size says nothing about growth. Assert it at two sizes, and where a
gate keeps the input small, also assert the gate's observable result, so that removing the gate
fails a test rather than only costing time. (§8 finds the dimension; this samples it twice.)

## 16. A test asserting a BEHAVIOUR that two implementations share is testing the shared part

**A stub that differs from the dependency it stands in for is an assertion about the stub.** When a
fixture removes a distinction, ask what the production dependency does with the value.

A stub can differ in two ways. It can omit an input case: a `replaceAll` that always empties the
result set hides that a replacement containing the term leaves the match count unchanged. Or it
can omit an effect: the real `setUseRegex` writes to storage and the module reads it back, so a
bare spy lets a later step undo the change. Ask what the dependency WRITES, not only whether the
call was recorded.

## 17. A fence reading prose will pass against its own comment

Blank comments before matching. A comment explaining a rule usually quotes the construct under
test, so a deleted declaration still matches.

Blank them **before computing any index**, and use the blanked string for every later step. A
slice chosen on the raw text can start inside a comment, where stripping afterwards finds no
opener.

## 18. A cache keyed on its ARGUMENTS is keyed on the question, not on the state

**A memo's key must cover every input, including those read from module state.** Route the
mutation through one writer that moves a version, so the key cannot be forgotten.

A single shared cache slot also misses on every call once two editors use different configs, and
keeps one host's config alive.

## 19. A budget must count ATTEMPTS when the work is per-attempt

When the property is how much work was done, count the work. A limit on embedded images advances
only on success, so missing files never reach it, and each failed read is too cheap for a timing
assertion to notice. Count the calls.

## 20. A docstring is a CLAIM, and a claim about a FIXED defect is the most dangerous kind

**A comment states what is true now.** A description of a removed defect reads as a warning about
code that is still there, and invites someone to "restore" it. Where a comment and the code
disagree, find out which is wrong before changing either.

## 21. A fence that checks `CSS ⊇ list` has not checked the list

A containment check passes when an item is missing from both sides. Where a list claims to be
complete, assert equality with what the source says. **A fence is evidence only in the direction
it reads.**

## 22. A coalescer changes WHEN a value may be read, and a comment about that is not evidence

`composedPath()` is filled only while an event is being dispatched. A frame-coalesced handler must
read it when the frame is scheduled, not inside the callback, where it falls back to `e.target`,
which a shadow root retargets to the host.

A test reaches that fallback only with `elementFromPoint` absent. Advice about a mechanism belongs
beside the mechanism, not only in the testing notes.

## 23. A duplicate key is a CRASH, and only one of two resolvers had been taught that

`{#each … (a.id)}` throws `each_key_duplicate` and unmounts the whole component, and `menus` is a
host prop that nothing type-checks. Checking the shape of a list says nothing about its contents.

De-duplication therefore sits in the one shared answer (`menuActionIds`), so that two resolvers
cannot disagree.

## 24. An audit that enumerates the attributes it checks has not checked the attributes it does not

An audit that lists attribute names covers what its author thought of. **For each attribute, name
the sink it reaches.** `codeBlock.language` reaches a `class` attribute and a markdown fence, and
its extension declares no `validate`, so a stored value with a space could add one of the module's
unscoped classes.

## 25. A repaint owed by a LOAD belongs to the load, not to whichever caller is waiting

Work owed by a successful load belongs to the load, not to the `.then` of whoever is waiting: a
retry has no such waiter. **Ask "who is waiting on this?", not "who called this?"**

A test that stops at "the retry registered the grammar" misses the repaint.

## 26. A fence on the SHAPE of a progressive-enhancement pair is not a fence on the fallback

Ask what the browser does with a value, not how the fallback is spelled. Within one rule the
later declaration wins the cascade before its value is computed; if it then fails at computed-value
time (an unsupported unit or function behind a `var()`), the property falls back to `unset`, not to
the earlier line.

**The un-enhanced browser must never see the unsupported value**, and only `@supports` ensures
that. The same trap applies to viewport units and to relative colours. A comment that exempts one
site needs the same scrutiny, and so does the scope of the fence: every stylesheet, component
`<style>` blocks included.

## 27. An epoch guards a CONTINUATION; a latch guards ENTRY POINTS, and they are not substitutes

An epoch invalidates the tickets of work already in flight. It does nothing to a method called
after `destroy()`. A store that awaits needs both: the epoch for the continuation,
`createLatch()` for the entry points.

Do not rely on the editor being destroyed first, which hides a missing latch.

## 28. A shape test cannot gate a value whose danger is the NAME it carries

A shape test cannot keep a stored `class` safe: `ed-panel` is a well-formed class name, and it is
one of the module's own unscoped `position: fixed` selectors. So `safeLinkClass()` returns `null`
always, which drops the attribute, while a host's configured `HTMLAttributes.class` still applies.
**A host chooses its own CSS; a document chooses nothing.**

## 29. A gate that no `renderHTML` can reach needs a gate on the INGEST path

Before placing a gate, ask which side of the render the sink is on. `TableView` loops over
`node.attrs.colspan` itself, past any `renderHTML`, and `appendTransaction` does not run for the
constructor's content. So the clamp is in `parseStored`, the one ingest point for `new Editor()`
and `setValue`. It clamps rather than rejects: one absurd cell should cost that cell its span, not
the page its text.

## 30. A test that enumerates DISTINCT cases cannot fail on a case that REPEATS one

"Every legal parent" is a set of types; "the deepest legal nesting" is how those types compose.
`blockquote` and `listItem` can contain themselves, so a depth cap derived from the list of parents
is wrong.

A test that repeats the reasoning it tests cannot fail when the reasoning is wrong. Assert a case
that the reasoning excludes.

## 31. A fence's READER is a fence, and so is a fence that proves itself only in prose

A reader that under-reports passes silently. Ways it happens: `\s` in a template literal is just
`s`; a counter that runs before the scan proves nothing about the scan; a slash-star in a string
blanks live code; a pattern that requires a quote misses `{…}`.

**A fence that has never been seen to fail is not evidence.** Write the defect back and watch it go
red, or give the mutated source to the reader as a literal in the test.

## 32. An ALLOW-LIST of files cannot answer a question about a GRAPH

A list of files answers "may this file import a value from tiptap?". "Can the barrel REACH such
an import?" is a question about the static import graph, and needs a walk from `index.ts` with no
allow-list, in which a dynamic `import()` is not an edge. Both fences exist. Where an eager file
needs a tiptap function, it is injected, as `withGatedCodeLanguage(extension, mergeAttributes)`.

## 33. The two ends of a pipe see DIFFERENT values for the same attribute

The store reads raw attributes; the renderer reads them after tiptap has applied its defaults.
When both ends audit a field, ask what each one SEES. For a link, both take the target from
`effectiveLinkTarget`.

The render gate repairs `rel` rather than dropping it: its absence is the unsafe state, and
`mergeAttributes` overwrites `rel`, so a `null` would also remove tiptap's safe default.

## 34. A DESCRIPTION that RESTATES the name is not a description — and the guard has to compare the RIGHT pair

A guard has to compare the two values the claim is about. "The description adds something" is
about the name and the description, which `TipWrap` puts on two different elements, not about two
attributes of one element.

It also attaches no `aria-*` to an element outside the accessibility tree.

## 35. A derived fence needs a derivation that can SEE the thing

A derivation that cannot see a case does not exclude it; it reports clean. A markup reader misses
a class that arrives through a local constant. For forced colors, the stylesheet is the better
source: every rule that paints `background` or `color` on an `.is-on` state needs a counterpart,
matched on class boundaries.

## 36. A gate must ask the engine that will RUN the work, not a near neighbour of it

Validate with the engine that will do the work. The find extension compiles a pattern with RE2JS
and turns a failure into an empty result, so native `RegExp` as a gate refuses valid patterns
(`(?i)hello`) and accepts ones that silently find nothing (lookbehind). The compiler reaches the
state layer through a seam (`find-regex.ts`), which keeps it out of the eager bundle.

## 37. A framework's DELEGATION reorders the event path, and an ancestor's native listener runs BEFORE the delegated handlers below it

Svelte 5 delegates `keydown` and `pointerdown` to one root listener, so a native listener on an
ancestor such as `.tiptap-wrap` runs BEFORE the delegated handlers below it. There
`defaultPrevented` means "not yet", not "no", and `stopPropagation()` cannot retract what has
already passed. Ask a DOM question that does not depend on order: is the key aimed at a surface
that owns it? A test must mount the ancestor listener too.

## 38. A comment budget is a maintenance rule, and a stale IDENTIFIER is a dead end

A comment describes the state that exists, and every symbol in it resolves. A rename has to search
the comments as well.

A comment states the current rule briefly; an argument longer than a paragraph goes to
`docs/details/` with a pointer left in the code. `prose-budget.test.ts` is the ratchet.

How a fence is justified is in [editor-testing.md](editor-testing.md); each test file's header
says what it prevents.
