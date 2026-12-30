# Editor (`src/lib/editor`)

A tiptap-based rich-text editor, published as `@ja/editor` and built on the `@ja/ui` kit. It
came from WebLARS (`src/lib/editor`, history kept) and it holds to three contracts a reader
needs before anything else:

1. **Portability.** Zero `$lib` / `$app` / `$env` imports, no host CSS dependency, and a
   public barrel that does not pull the tiptap graph.
2. **One answer per question.** Every "can I talk to the editor?", "does this rule apply?",
   "where does this live?" question has a single named home. A second spelling of an answer
   is a defect, not a variation.
3. **A rule with no observable consequence is not claimed.** Every rule that only governs
   how code is _written_ has a fence on its shape, and a fence never seen to fail is not
   yet evidence.

Why it is built this way, and what was left out, is in [design.md](design.md).

Start with the [layering table](#layering) to find where a file belongs, the
[rules](#rules-this-module-holds-itself-to) for the module's shared argument, and the
[deep dives](#deep-dives) for per-subsystem contracts. How the fences work is
[details/editor-testing.md](details/editor-testing.md);
[details/editor-audit-lessons.md](details/editor-audit-lessons.md) holds the claims about
testing and auditing that no test file can hold, because a test records _what_ is asserted,
not _how_ to assert it.

## The portability contract

**Zero `$lib` imports.** The Word import's three replaceable steps (`sniffImage`,
`htmlToMarkdown`, `decodeEntities`) have defaults in `server/word/`, and a host passes its own
through `docxToPageContent`'s `helpers` argument (see `DocxConversionHelpers`).

The client tree imports only `@ja/ui`, `esm-env`, `@tiptap/*`, `svelte`, `@lucide/svelte` and `lowlight` /
`highlight.js` — the last two being dynamic imports of `highlight.js/lib/languages/*`.
`server/` is Node-only and adds `node:*`, `jszip`, `mammoth`, `docx` and `turndown`.
`testing/fence-blank.ts` is the only non-test file under the module that imports `node:*`: it is a
TEST utility kept outside `*.test.ts` so the walkers' own `\.test\.ts` skip does not exempt it,
and `testing/` is where the module's fence-only helpers live. It is unreachable from every
barrel, and `package.json` `files` keeps `testing/` out of the published package.

**There is no lint rule for this here.** WebLARS fenced the alias half with ESLint, which did
not come across. In a package `$lib` would resolve to this repo's own `src/lib`, so the fence
that matters is the relative-path walk below.

**A _relative_ path must not escape the tree** (`../../server/db`). The fence is `relativeSpecifiers()` in
`testing/fence-blank.ts`, walked by `surface.dom.test.ts`, which resolves every relative specifier in the
module and fails on any that lands outside `src/lib/editor`. Importing a barrel proves the
barrel resolves and says nothing about what it reaches.

**The public barrel is tiptap-free at load time, and that is fenced — by a GRAPH walk, not
a file list.** No module in the client tree may statically import a VALUE from `@tiptap/*`
(`import type` is erased and is the overwhelming majority of them); three files are named
exceptions with their reasons. This was not theoretical: the built client had a 6 kB barrel
chunk statically importing a 305 kB `@tiptap/core` chunk, so every editor page paid the whole
graph before its own chrome could paint — exactly what `mount-editor.ts`'s deferred loader
exists to prevent. `SafeLink` (a tiptap `Mark`) is off the barrel for the same reason, and
`pure` is the light entry point.

**The fence is graph-level because a file-level allow-list cannot see the failure.** A fourth
exception existed — `code-block-language.ts`, which imported `mergeAttributes` as a value and
was imported STATICALLY by `extensions.ts`, which `index.ts` re-exported the factories of then. The
allow-list was green the whole time, because the file was ON the list, and the list was exactly
what the fence consulted. The built client carried the 305 kB chunk (91.6 kB gzip) in the
eager graph of the KB page again, and the merge is now INJECTED (`withGatedCodeLanguage(extension,
mergeAttributes)` — the pattern `extensions.ts` already used for `safeImage` and
`safeTableCell`), so the file is `import type`-only against `@tiptap/core` and off the eager
graph. Measured on the KB page's eager chunk graph: **713.2 kB → 408.7 kB raw** (234.5 → 142.8
kB gzip).

So `surface.dom.test.ts` now has BOTH halves: the file-scoped allow-list, and a walk of the
**static import graph from `index.ts`** that asserts nothing reachable from the barrel binds a
`@tiptap/*` value — with no allow-list at all, because for the eager barrel the rule is
absolute. The two are cross-checked, so a file that joins the allow-list and also becomes
barrel-reachable fails one of them. See
[details/editor-public-surface.md](details/editor-public-surface.md).

**The kit draws the controls.** Buttons and text fields are `@ja/ui` `<Button>`, `<Input>` and
`<Skeleton>`; the editor's `ed-*` classes on them are layout hooks, and its button reset and
input focus ring skip `.ui-btn` / `.ui-input`. The colour, radius, spacing and layer values
behind `--ed-*` point at kit tokens, so the host imports `@ja/ui/tokens.css`. Surfaces that
follow the text selection (bubbles, panels, table handles, slash popup, tooltip chip) stay the
editor's own, because the kit's `Menu`, `Popover` and `Tooltip` own their trigger and open state.

**No host utility CSS.** Every utility-shaped class (`ed-gap`, `ed-sr-only`, `ed-spin`) is the
module's own. `components/a11y.dom.test.ts` fails on any class in the markup that no
**unconditional** module rule defines. Dark mode follows the kit: `data-theme="dark"` on
`<html>`, on any ancestor, or on one instance. See
[details/editor-styling.md](details/editor-styling.md).

**No baked-in upload endpoint.** Unless the host passes `uploadUrl` or `uploadImage`, the editor
offers no Image control and refuses pasted or dropped images.

## Rules this module holds itself to

Generalisations about auditing this module, each with its worked example in
[details/editor-audit-lessons.md](details/editor-audit-lessons.md) (thirty-eight of them; the
last fourteen cost a defect each in the passes that produced this revision).

**Claims**

- **A docstring is a CLAIM. If it disagrees with the code, the code is the bug** — and a
  claim unchecked by any test is itself something a fence can silently fail to cover, so
  the fences are audited claims too.
- **A claim about a runtime mechanism is a claim about behaviour, so it needs a behaviour
  to read.** "This cannot drift" is a statement about a _shared definition_, which is what
  makes a hand-copied version of one a duplicate rather than an implementation.
- **A claim that a fence exists is also a claim about a mechanism.** `grep` for the
  property is the cheapest instrument in the repo, and it found three fences that did not
  exist.
- **A sample is not a bound.** A wall-clock fence on a superlinear branch is a claim about
  the CURVE, and one coordinate is not a curve — see
  [details/editor-audit-lessons.md](details/editor-audit-lessons.md) §15.
- **A fixture that normalises away a distinction tests the part the implementations
  share.** Ask what the production DEPENDENCY does with a value, not only what a stub was
  told to return — §16.
- **The axis a surface consumes is the axis it declares**, and the two live in different
  files, so no single-file fence can assert the pair. See
  [details/editor-keyboard.md](details/editor-keyboard.md).
- **A fence on the SHAPE of a mechanism is not a fence on its EFFECT.** The viewport clamp
  was a two-declaration progressive-enhancement pair at every use site, fenced in both
  directions, and the fallback did not work: the cascade discards the earlier declaration
  before `var()` substitution ever runs, so an unsupported unit yields `unset` rather than
  a fallback. Only a reader that asks "what does the browser DO with this value" catches
  it — §26.
- **An allowlist is a CHECKLIST, and a checklist only covers what its author imagined.**
  `hasSafeContentAttributes` validated five attributes and missed `codeBlock.language`,
  which reaches a class attribute and a markdown fence delimiter. For each audited
  attribute, name the SINK it reaches; a name with no sink is either a false claim or a
  missing one — §24. Naming the sinks is necessary and **not sufficient**: the attribute had
  its audit arm AND a render-side re-gate documented, and the re-gate covered one of its
  three sinks, because it was written inside the node view — the one place that cannot reach
  the other two. `code-block-language.ts` now exists because a gate whose sinks span three
  files needs a home all three can import. **A re-gate that lives next to one call site is a
  re-gate for one sink.** It then repeated on the link mark, whose other four attributes were
  ungated: a stored `{"class":"ed-panel"}` planted a `position: fixed` overlay, and a stored
  `{"rel":"opener"}` re-enabled `window.opener`. A shape regex is NOT the fix — `ed-panel` IS a
  well-shaped class name, and any shape test admits one of the module's own unscoped selectors — so
  the render gate refuses the question outright and the host's configured class still wins. **A
  gate no `renderHTML` can reach needs a gate on the INGEST path**: `colspan` loops five million
  `<col>` nodes through `TableView`, which reads node attrs and is not on the `renderHTML` path at
  all — §28, §29.
- **A test that omits the ORDERING a browser imposes tests a program that cannot run.**
  The touch-tap click guard cleared a slot from a `queueMicrotask`, and its test called the
  two handlers in one synchronous block. HTML performs a microtask checkpoint when the JS
  stack empties after a listener callback, and the compatibility `click` is a separate
  dispatch — so the guard was dead in every browser while the test passed, forever. The
  same file held a second test that _asserted_ the microtask reset, i.e. a fence confirming
  the defect (§5). **Ask what the browser does between two events, then make the test do
  that.**

**Duplication**

- **A rule stated once and IMPLEMENTED twice** drifts — and so does **a duplicated
  definition, which is a shared definition not yet written.** That is the argument both the
  id-list families and the `focusedChain` seam are built on.
- **An extraction that unifies a spelling must first establish that the sites agreed on a
  VALUE.** Six copies of `left + width / 2` were not six copies of one expression: they
  spanned two shapes of input, and unifying them put a `NaN` on the path that passes
  tiptap's edge-only `coordsAtPos`.
- **A `$derived` reading state it does not own does not belong in another module**
  (`table-handle-actions.ts`). Extract the _logic_; do not extract the _derivation_
  when its inputs belong to the caller.
- **Pick the verb, not just the helper** (`createRafCoalescer`'s `cancel` vs `destroy`, and
  the `const { reschedule }` destructure that reached its sibling as `this.schedule`).

**Fences, and shared predicates**

- **A fence's READER is a fence, and SCOPE is a claim too.** Three readers in this
  module's own suite matched nothing and said so: a regex built in a template literal,
  where `\s` is an unrecognised escape and silently becomes `s`; a comment-blanker that
  paired the `/*` inside `pickImageFile('image/*', …)` with the first real `*/` fifty lines
  later; and a class reader that required a quote immediately after `=`, so a ternary
  `extraClass={…}` was invisible. All three under-reported — a clean file for a file
  carrying the defect — and the first had a non-vacuity counter reading 93, because that
  counter runs before the scan. Separately, the readers that walked four MODULE
  stylesheets could not see a Svelte-scoped sheet at all, which is where the slash
  popup's hand-written viewport clamp and its dead coarse-pointer override both lived
  (§30, §31).
- **A test that enumerates DISTINCT cases cannot fail on a case that REPEATS one.** The
  code-block depth cap was justified by counting legal parents, and the suite "enumerated
  every legal parent path" — five distinct ones, none nested inside another, which is
  exactly the list a hand-count produces. `blockquote` nests inside `blockquote`, so a
  code block in a sub-bullet was at doc-depth 5 and invisible (§30).
- **A rule with no observable consequence needs a fence on its SHAPE, or it should not be
  claimed.** Assert the construct, and record the mutation that makes the instrument fail.
- **A fence that walks an ENUMERATED list has checked the list, not the space.** The
  swallowed-`catch` rule covered two of thirteen `state/` files, and the store-latch rule
  seven of eight — each time because the set was written out. Derive the set from the
  thing being fenced (§21) and every future member is covered for free.
- **A fence has to read the construct, not an approximation, and every mechanism the module
  uses.** A scanner matching `class="…"` cannot see `class={…}`; one walking `.svelte` markup
  cannot see a `setAttribute` in a `.ts` file.
- **Derive an allowance from the thing being fenced, never from a set that OVERLAPS the
  violation.** An allowance derived from the editable-selector lists was structurally unable
  to see the one site that interpolated the list and hand-wrote the other half.
- **A shared predicate that REJECTS a key constrains every caller**, and the ordering that
  follows is invisible in the predicate's own file.
- **A fence's READER is a fence.** Six source-walking fences each blanked comments with a
  naive slash-star pair, which a single string literal containing `/*` silently turned into
  ~275 blanked lines of live code.
- **A boundary is not only what the markup says — it is what the EVENTS do.** The editor's own
  `<form>`s are nested inside the host's form (`KbPageForm` wraps `<Editor>`), so their `submit`
  bubbled into `use:enhance`, which then built `FormData(hostForm, innerSubmitter)` and threw:
  every dialog Apply on the KB page produced an unhandled `DOMException`. The containment is
  `stopPropagation` at the two form sites, fenced behaviourally WITH a control case, because an
  event-propagation rule is invisible to a reader of the markup. →
  [details/editor-shell.md](details/editor-shell.md#the-form-boundary)

**Teardown**

- **A LATCH refuses entry points; an EPOCH invalidates a continuation.** They are not
  substitutes, and using the wrong one is invisible while the editor happens to be torn
  down first — `find.svelte.ts` used `openEpoch` and every exported handler still ran
  after `destroy()` — §27.
- **Ask "who is waiting on this?", never "who called this?"** A repaint owed by an async
  load belongs to the load's completion, not to whichever caller's `.then` happens to be
  pending; that caller is unreachable exactly when the retry happens — §25.

**Repairs and degradation**

- **A rule can have two correct repairs that look like each other, and the simpler one is the
  one that is wrong.** Gating a live region on the same expression its container's `role`
  uses satisfies the a11y rule and breaks the always-mounted one; the fix was neither shape.
- **Every swallowed `catch` needs a named benign cause, and "it threw" is not one.** The
  judgement each time is whether the failure is RECOVERABLE-BY-DESIGN (the module's default)
  or DEGRADES-SILENTLY-AND-FOREVER (a panel that never focuses, a node stranded in the DOM,
  a listener never released). Only the second earns a log, and a log in DEV only.
  `state/defer.ts#reportDegradation` is that rule as code: it is DEV-only because a failure on a
  hot path is a failure per keystroke (`callHostCallback` wraps `onchange`, called at most once
  per frame — a host handler that throws used to emit one unguarded `console.error` per keystroke in
  production, which is not diagnostics but noise that buries the first occurrence). `state/`'s
  stores route through it, and a source-walking fence enforces that they all do. That is the rule
  for DIAGNOSTICS; a fault whose CAUSE no surface can carry (a failed chunk load, a failed
  transfer, a stored document that fails validation) logs once in production instead, because the
  user-facing sentence has no room for the reason. The two tiers and their examples are in
  [details/editor-shell.md](details/editor-shell.md#the-one-logging-policy).
- **A finding is refused when the fix would be worse than the defect** — not when the fix is
  awkward. A refused finding's accounting belongs in the relevant docstring, so the next
  reader sees why the obvious change is not there.

**Comments**

- **Code carries the invariant inline, and so does the comment explaining why a rule exists.**
  A comment narrating what the code does instead of why it does it tells a reader nothing
  about the current rule and costs them the whole block to skip.
- **A comment states the CURRENT rule, never the module's history.** "Used to", "no longer",
  "the old check", "this comment used to claim" are all history, and history belongs in
  [details/editor-audit-lessons.md](details/editor-audit-lessons.md) or in the doc that owns
  the topic — not next to the code it describes. A source comment that carries a past tense
  is a reader's cost with no reader's benefit: the current rule is the only one a future
  change has to respect, and a narrative of superseded rules reads as a second, competing
  answer to "what does this do".
- **An argument longer than a paragraph is a DOC, and the code keeps the pointer.** A
  comment that explains a mechanism is worth one or two lines at the call site plus the path
  of the document that holds the argument. The module's own rule — one answer per question —
  applies to prose as much as to code: the same explanation written in a comment and in a
  doc is two spellings of one answer, and two spellings drift.
- **A comment's claim is a claim, so it is subject to the same fences as the code.** A
  fence that reads a comment is a fence that can read a comment INSTEAD of the code, and
  then it asserts prose. See [details/editor-testing.md](details/editor-testing.md).
- **The prose budget is FENCED, and it is still debt.** `prose-budget.test.ts` holds a ceiling
  (`BUDGET`: a comment-line count and a share of non-blank lines) against a module measuring
  just under half comment lines across `.ts` + `.svelte`, tests excluded. That is the
  module's honest measure of the two rules above — an argument longer than a paragraph belongs in
  a doc, and the code keeps the pointer — not an accepted style. The margin is the ratio's tenth
  of a percent and nothing else, because the count ceiling IS the measurement: a new essay is a
  trim pass first, since the constant does not move to meet a change and prose that does not fit
  belongs in a doc. The ceiling never rises on its own, and a change that removes prose is
  expected to LOWER the constant. The densest files are the type
  and gate modules (`types.ts` 81%, `find-regex.ts` 79%, `pure.ts` 77%,
  `safe-content.ts` 75%)
  rather than the stores; the test's failure message lists the five so a reader sees them without
  measuring by hand.

## Layering

| Layer                | Files                                                                                                                                                                                                                                                                                                                                                           | Role                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Shell                | `Editor.svelte`, `types.ts`, `state/shell.ts`, `state/editor-mount.svelte.ts`, `state/form-value.ts`, `state/more-below.svelte.ts`, `state/focus-reclaim.ts`, `state/mount-props.ts`, `components/LoadStatus.svelte`                                                                                                                                            | DOM bindings, mount lifecycle, template. The shell state factory builds the whole state graph (panel, toolbar, find, bubble, caret tick, tooltip and table grid) and the shared `actions` dispatch surface. The `.ed-scrollmore` hint's measure is `createMoreBelow`, and the caret reclaim (with its wait for the async mount) is `createFocusReclaim`.                                                                                                                                                                                                                                                                                                                                   |
| Wiring               | `mount-editor.ts`, `mount-handle.ts`, `mount-listeners.ts`, the other `mount-*.ts`, `doc-listeners.ts`, `extensions.ts`                                                                                                                                                                                                                                         | The tiptap instance + global-listener bundles and the client/import/export extension sets, split out of the shell. `mount-editor.ts` owns the deferred dynamic imports; `mount-keyboard`, `mount-pointer`, `mount-paste` and `mount-task-boxes` hold what it wires.                                                                                                                                                                                                                                                                                                                                                                                                                        |
| State                | `state/*.svelte.ts`                                                                                                                                                                                                                                                                                                                                             | Framework state (runes), testable without a DOM or a Svelte scheduler. See [details/editor-shell.md](details/editor-shell.md). The shared LINK FORM is its own store, `state/link-form.svelte.ts` — the bubble drives its lifecycle and reads it for one thing, and the form's own state (the drafts, the mirror, the epoch) lives there. Its sibling, the image bubble's ALT-TEXT form, is `state/image-alt-form.svelte.ts` for the same reason; it has no draft-target question, because its opener already parked the selection on the image. What the bubble SHOWS (surface, rows, position, copy flash) is `state/bubble-view.svelte.ts`, and `ContextBubble.svelte` only renders it. |
| Viewport tracking    | `state/viewport-watch.svelte.ts`, `state/follow-anchor.ts`                                                                                                                                                                                                                                                                                                      | `createViewportWatch` — the `resize` + `visualViewport` subscription, the rAF-coalesced read and the `AbortController`. It does NOT own the per-surface clamp; that genuinely differs per surface. `followAnchor` is for a surface that measures its anchor again instead (the code language menu, the Markdown offer).                                                                                                                                                                                                                                                                                                                                                                    |
| Panel dispatch       | `components/PanelSwitch.svelte`, `panel-focus.ts`                                                                                                                                                                                                                                                                                                               | The single-slot `MenuId` → panel map (a missing entry is a compile error, not a panel that never opens), plus the editor-access and focus-reclaim seams.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Components           | `components/*.svelte`                                                                                                                                                                                                                                                                                                                                           | Views; receive state objects + callbacks as props, own no choreography. `PanelShell` owns focus-on-open behind `focusSelector` + `focusKey`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Shared chrome        | `components/PanelShell.svelte`, `BubbleShell.svelte`, `TableBubble.svelte`, `LiveRegion.svelte`, `PanelTrigger.svelte`, `TipWrap.svelte`, `IconToggle.svelte`, `TextField.svelte`, `FormShell.svelte`, `BubbleButton.svelte`, `LinkPreviewCard.svelte`, `ImageStatusRow.svelte`                                                                                 | The parts both floating surfaces or both form surfaces wrote out themselves. Each carries one policy that must not be re-derived.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Actions              | `actions.ts`, `formats.ts`, `editor-menus.ts`, `bubble-actions.ts`, `table-handle-actions.ts`, `upload-lock.ts`                                                                                                                                                                                                                                                 | Unified dispatch: `withEditor`, the registry, and `runSettled` → `settleActionResult` — the ONE ladder from "the action was called" to "did it work", shared by the registry and the table band's dispatch, DEV-gated through `reportDegradation`. The `*-actions` modules hold browser-free action resolution.                                                                                                                                                                                                                                                                                                                                                                            |
| Menu DOM             | `menu-dom.ts`, `fade-on-close.ts`, `panel-focus.ts`, `node-active.ts`, `placement.ts`, `roving.ts`, `tab-exit.ts`, `toolbar-tab-stop.ts`                                                                                                                                                                                                                        | The ambient-DOM seams (`composedActiveElement`, `eventInsideContainer`, `listenOnVisualViewport`, `isDetached`, `clickTransientAnchor`), the floating geometry, and the keyboard wrap/roving maths.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Stored-content audit | `safe-content.ts`, `link-url.ts`, `safe-link.ts`, `paste-guard.ts`, `stored-document.ts`, `load-check.ts`                                                                                                                                                                                                                                                       | The link/image/color/align allowlists, the depth-capped attribute walk, and URL normalization + the href gates. Shared by the importer, the KB save validator and the renderers. See [details/editor-safe-content.md](details/editor-safe-content.md). `stored-document.ts` is what the editor loads, or refuses and holds, by the rules in `load-check.ts`, which `checkStoredContent` shares.                                                                                                                                                                                                                                                                                            |
| Upload and clipboard | `upload.ts`, `insert-anchor.ts`, `reseat-caret.ts`, `paste-cleanup.ts`, `clipboard.ts`, `state/upload.svelte.ts`, `state/copy-flash.svelte.ts`                                                                                                                                                                                                                  | The portable upload path (XHR progress, picker lifecycle), where an image lands, the copy helper, and the two stores that own their timers. `uploadRefusalFor` is the ONE MIME/size ceiling, above the transport split.                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Tables               | `table-handles.ts`, `table-commands.ts`, `table-repair.ts`, `components/TableHandles.svelte`, `components/TableCellHandle.svelte`, `components/TableGrid.svelte`, `state/table-grid.svelte.ts`, `state/table-surface.svelte.ts`, `state/table-band.svelte.ts`, `state/table-cell-handle.svelte.ts`, `state/table-bubble.svelte.ts`, `state/band-drag.svelte.ts` | Logical-column geometry, the row/column handle band, the on-demand merge/split cell handle, the size picker grid, the repair of irregular tables. See [details/editor-tables.md](details/editor-tables.md).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Code blocks          | `code-block-language.ts`, `markdown-code.ts`, `code-block-highlight.ts`, `code-block-view.svelte.ts`, `components/CodeLanguageMenu.svelte`, `code-grammars.ts`, `code-block-decorations.ts`, `code-languages.ts`                                                                                                                                                | The shared `language` render-gate, the node view, the language menu, the incremental highlighter, and the grouped language catalog. See [details/editor-code-blocks.md](details/editor-code-blocks.md).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Markdown text        | `markdown-text.ts`, `markdown-paste.ts`, `schema-repair.ts`                                                                                                                                                                                                                                                                                                     | Escapes and `<br>` so `getMarkdown()` output reads back as the same document. See [details/editor-markdown.md](details/editor-markdown.md).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Slash commands       | `slash-command.svelte.ts`, `headings.ts`, `components/SlashCommandList.svelte`, `slash-handlers.ts`                                                                                                                                                                                                                                                             | The `/` popup: catalog, diacritic-insensitive filter, and the body-portalled list. See [details/editor-slash-commands.md](details/editor-slash-commands.md).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Seams                | `slash-handlers.ts`, `find-regex.ts`                                                                                                                                                                                                                                                                                                                            | The two places where the STATE layer needs something the TIPTAP layer owns, and cannot import it: a `@tiptap/*` value import would put the tiptap graph in the eager host barrel, and a deep import is the path `index.ts` calls unsupported. The tiptap layer fills the seam from the deferred graph it already loads; the state layer reads it through the seam. `find-regex.ts` is the find bar's regex gate — the extension's own compiler, because the engine that compiles a regex-mode term is RE2JS and not the platform's `RegExp`.                                                                                                                                               |
| Styles               | `tokens.css`, `editor-chrome.css`, `editor-prose.css`, `editor-floating.css` (the last three via the `editor.css` barrel)                                                                                                                                                                                                                                       | Tokens first, then chrome → prose → floating. The bare-class-wins-by-order rules in each module assume that order. The floating module is ONE CASCADE in five files — `editor-floating.css` is the barrel, and its five parts are imported in order, which a CSS-native `@import` inlines, so the emitted order is the order written. See [details/editor-styling.md](details/editor-styling.md).                                                                                                                                                                                                                                                                                          |
| Server               | `server/to-json.ts`, `server/word/*`                                                                                                                                                                                                                                                                                                                            | Markdown/JSON normalization for imports, and the `.docx` import/export pair. No barrel by intent. See [details/editor-docx.md](details/editor-docx.md).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |

`Editor.svelte` keeps two reactive contracts on top of the mount contract: `uploadUrl` /
`uploadImage` are reactive (every surface, the slash palette included, uploads through the
component's `doUpload`, so a changed prop takes effect without remounting), and
`Editor.svelte` reads its props from one `const props: EditorProps = $props()`.

Every store the shell owns — `panel`, `toolbar`, `find`, `bubble`, `caretTick`, `tooltip`,
`tableGrid`, and the band's live-message channel — has a `destroy()`, and the shell calls all of them from one fan-out so Editor
teardown is a single call. Upload state is the exception: it is
owned by the component (which creates it with the live `doUpload` closure) and destroyed
there, so swapping `uploadUrl` never recreates shell state. `bubble.destroy()` ends its flag
reset with `setMenu(null)` rather than a hand-written flag reset, so teardown cannot leave
the bubble, its anchor DOM node, or the form flags live on a store whose handlers stay
reachable.

## Deep dives

| File                                                                     | Covers                                                                                                                                                                                                                                                        |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [details/editor-shell.md](details/editor-shell.md)                       | The panel slot and its hooks, subordination invariants, write-protection, `destroy()` / teardown, `$state` vs `$state.raw`, the palette vocabulary.                                                                                                           |
| [details/editor-focus.md](details/editor-focus.md)                       | The editor-access seam (liveness + reactivity), focus reclaim, the ambient-DOM seams, the per-keystroke and per-frame reads.                                                                                                                                  |
| [details/editor-bubbles.md](details/editor-bubbles.md)                   | Bubble-target resolution, the hover tracker, the selection-block latch, `link.href`'s two writers, the shared link form.                                                                                                                                      |
| [details/editor-tables.md](details/editor-tables.md)                     | The handle band, logical-column geometry, the two-cursor table grid, hit testing.                                                                                                                                                                             |
| [details/editor-keyboard.md](details/editor-keyboard.md)                 | The `roving.ts` contract, the shortcut record, and the `mount-editor.ts` keydown bindings.                                                                                                                                                                    |
| [details/editor-accessibility.md](details/editor-accessibility.md)       | Popup roles, the always-mounted live-region rule, `TipWrap`'s proxy contract, the name/tip pairing, `aria-pressed` mirroring.                                                                                                                                 |
| [details/editor-urls-and-content.md](details/editor-urls-and-content.md) | `normalizeUrl` and the three href gates. See [details/editor-safe-content.md](details/editor-safe-content.md) for `safe-content.ts` and the depth-capped walkers, and [details/editor-docx.md](details/editor-docx.md) for `to-json.ts` and the `.docx` pair. |
| [details/editor-safe-content.md](details/editor-safe-content.md)         | The stored-content allowlists, the sinks each attribute reaches, the depth cap, and the link mark's re-gate.                                                                                                                                                  |
| [details/editor-docx.md](details/editor-docx.md)                         | `server/to-json.ts`'s schema normalization, the nesting-depth bound, and the `.docx` import/export pair.                                                                                                                                                      |
| [details/editor-code-blocks.md](details/editor-code-blocks.md)           | The `language` render-gate, the highlight node view, grammar loading, and the language catalog.                                                                                                                                                               |
| [details/editor-markdown.md](details/editor-markdown.md)                 | What `getMarkdown()` escapes, where it writes `<br>`, and how a server reads it back.                                                                                                                                                                         |
| [details/editor-find-replace.md](details/editor-find-replace.md)         | The find/replace store: the committed term as a result set, the refusal paths, the teardown latch, and the panel's counters.                                                                                                                                  |
| [details/editor-slash-commands.md](details/editor-slash-commands.md)     | The `/` popup: the trigger scope, the catalog, the diacritic-insensitive filter, the keyboard contract, and the body-portalled list.                                                                                                                          |
| [details/editor-upload.md](details/editor-upload.md)                     | The upload lease and state machine, the picker, paste/drop, clipboard and the copy flash.                                                                                                                                                                     |
| [details/editor-placement.md](details/editor-placement.md)               | The shared placement maths, the viewport read, and where a surface's own decisions stay.                                                                                                                                                                      |
| [details/editor-styling.md](details/editor-styling.md)                   | The token contract, `box-sizing`, the two `var()`-fallback fences, and the two selector policies.                                                                                                                                                             |
| [details/editor-styling-chrome.md](details/editor-styling-chrome.md)     | The per-stylesheet scope contracts, the sticky rows, the unscoped utilities, the popover surface's names, and the focus ring.                                                                                                                                 |
| [details/editor-styling-motion.md](details/editor-styling-motion.md)     | The forced-colors blocks, the reduced-motion block, the loading skeleton, and the contrast gap.                                                                                                                                                               |
| [details/editor-context-menus.md](details/editor-context-menus.md)       | `editorMenus` config, the action registry, trigger mechanics, the renderer, and how to add a menu.                                                                                                                                                            |
| [details/editor-public-surface.md](details/editor-public-surface.md)     | The three import surfaces, what belongs on each, and the extension points.                                                                                                                                                                                    |
| [details/editor-testing.md](details/editor-testing.md)                   | How the fences work: the module walker, the readers, the mutation obligation, and the per-area coverage.                                                                                                                                                      |
| [details/editor-audit-lessons.md](details/editor-audit-lessons.md)       | The thirty-eight lessons that cost a real defect each, and that no test file can record because they are claims about the assertion.                                                                                                                          |
