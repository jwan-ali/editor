# Editor code blocks

The code-block subsystem is four files, and they are a unit: `code-block-language.ts`
(the shared `language` render-gate), `code-block-highlight.ts` (the node view, the
language menu, and the deferred grammar chunk), `code-block-decorations.ts` (the
highlighting plugin) and `code-languages.ts` (the grouped language catalog). All four
answer questions about the same `codeBlock.language` attribute.

## The language render-gate

`codeBlock.language` has THREE sinks, and they live in three files:

| Sink                               | Reached from                       |
| ---------------------------------- | ---------------------------------- |
| the node view's `code.className`   | `code-block-highlight.ts`          |
| `renderHTML`'s `class` attribute   | client extension + **DOCX export** |
| `renderMarkdown`'s fence delimiter | client extension (`.md` export)    |

`code-block-language.ts` is the ONE place the attribute is validated for
rendering, and it is its own module for two reasons.

**A gate that spans three sinks needs a home all three can import.** The node
view is not in the path of `renderHTML` or `renderMarkdown` at all, and neither
serializer is in the path of a node view, so no single caller's file can hold the
predicate. `@tiptap/extension-code-block` declares `language` with `default: null`
and **no `validate`**, so `computeAttrs` passes any string through, and both
`@tiptap/extension-code-block` and `-lowlight`'s `renderHTML` interpolate it into
a class attribute while `renderMarkdown` interpolates it into a fence delimiter.
A predicate written inside the node-view factory re-gates ONE sink, and the other
two stay inherited and unwritten.

**The DOCX export needs the gate without the grammars.** The export renders
through `renderHTML` and has no node view, so it needs the predicate — and it
must not pull `lowlight` (and its whole `common` grammar set) into the server
path to get it. A module that imports only `safe-content.ts` is importable from
both sides.

**A shape regex is not a fix.** `safeCodeLanguage` rejects a value whose SHAPE is
wrong, but the danger of this attribute is not its shape — it is the NAME it
carries. A well-formed value can still name one of the module's own unscoped
selectors: `.ed-panel` is a bare, unscoped `position: fixed; z-index: 70`
selector, so a stored `"x ed-panel"` renders `<code class="language-x ed-panel">`
on the DOCX export, where `pageContentToDocx` never calls
`hasSafeContentAttributes` and nothing else on that path audits the attribute
either. A stored `"x\n\n<script>…"` closes the markdown fence in `getMarkdown()`
(the read-only markdown tab and the `.md` download). See
[editor-audit-lessons.md](editor-audit-lessons.md) §28 for the general shape of
that argument.

The gate is on the RENDER side, and it is not the audit's backstop:
`hasSafeContentAttributes` (`safe-content.ts`) is what rejects a hostile
`language` at the two STORED-content gates, and that walk is depth-capped. The
render gate covers the inputs the audit does not see — a paste, a drag-in, an
`internals` host handing the editor hand-built JSON, the client mount (which runs
no audit), or a document stored before the audit arm existed.

**A rejected value renders as `''`, not as a sanitised guess.** `''` is what "no
language" already means to all three sinks: the code block is still a code block,
`highlightAuto` still colours it, and the language menu still opens on "auto".
Dropping the attribute loses the label on the trigger, which is the right price
for not letting a stored string choose a class.

**`mergeAttributes` is INJECTED, and that is what keeps this file off the eager
host barrel.** `@tiptap/core`'s merge is upstream's own, and re-implementing it
here would be a second spelling of how an extension's `HTMLAttributes` combine
with its declared ones — so it is PASSED IN, and the caller is the one that
already resolves `@tiptap/core` (dynamically, through `loadCore()`). A static
value import of it is what put this file among `surface.dom.test.ts`'s allow-listed
static value importers, and that allow-list is FILE-scoped: it could not see that
the file is transitively reachable from the public barrel. See
[editor-public-surface.md](editor-public-surface.md) and
[editor-audit-lessons.md](editor-audit-lessons.md) §32.

## Markdown delimiters

Code cannot be backslash-escaped in markdown, so its delimiter is the only thing
keeping it code: content that ends its own fence or span comes out of
`getMarkdown()` as live markdown, raw HTML included. `markdown-code.ts` holds both
halves.

- **Code blocks.** `withGatedCodeLanguage`'s `renderMarkdown` sizes the fence one
  backtick longer than the longest run in the body (`codeFence`).
- **Inline code.** A mark's `renderMarkdown` never sees its text: upstream renders
  it against a placeholder to find the delimiters. So `withSafeMarkdown` wraps the
  serializer, and `prepareCodeForMarkdown` swaps a span that needs its own
  delimiter for a serializer-only `edCodeSpan` mark, flattens line endings (a blank
  line ends the paragraph), and escapes `|` inside a table cell, where GFM splits
  the row even inside code. Ordinary code is passed through unchanged.

Text that is not code is [editor-markdown.md](editor-markdown.md).

Only the editor's `getMarkdown()` has the inline half. A `MarkdownManager` a host
builds from `createExportExtensions()` gets the fence sizing alone.

## The node view

`code-block-highlight.ts` owns the code block's rendering surface: the `pre >
code` structure, the edit-mode language picker, the language menu, and the
deferred grammar load.

**What the node view owns.** The `pre > code` structure, rebuilt here because the
view replaces upstream's DOM; the `language-*` class on the `code` element; the
picker's trigger, its menu, and the menu's keyboard contract; the one-shot
repaint that re-runs the highlighter against a grammar that arrived late; and
the deferred grammar chunk itself.

**What the node view does NOT own.**

- **The gate.** `codeLanguageClass` in `code-block-language.ts` builds the class,
  from the same `safeCodeLanguage` the other two sinks use. Two constructions of
  one class name is two places to change when the prefix moves.
- **The catalog.** `code-languages.ts` holds the labels and the groups; the node
  view reads the memoized rows.
- **The grammar set.** `lowlight` is a module singleton; the supported way to
  add a grammar is `registerLanguageGrammar`, and the memo key it bumps is the
  one the language menu reads.

**The picker is a custom dropdown, not a native `<select>`** — native popups are
OS-drawn and ignore page CSS, so the options could not be styled. It reuses the
editor's floating-panel idiom (`.ed-panel` chrome, `ed-item`-style rows, group
labels) and mounts through `menuMountTarget`: the editor's `.tiptap-wrap` when
one exists, else the shadow root, else `document.body`. It is FIXED positioned,
so an `overflow: hidden` ancestor cannot clip it either way; the wrap is
preferred over the body because a portalled node outside the wrap's subtree would
not inherit its `data-theme` — which is why `.code-lang-menu` is ALSO a token
scope in tokens.css (like `.sc-pop` for the slash popup). `document.body` is the
last resort, for a host that renders no wrap — and it is also the only case
where the portal Ctrl+F bridge in `mount-editor.ts` can fire.

**The portal's two identifying strings are a TWO-FILE contract, so they live in a light
shared module.** The class `.code-lang-menu` and the attribute `data-ed-editor-owner`
are WRITTEN by the lazily-imported, tiptap-backed node view here and READ by the eager
barrel (`mount-editor.ts`, which resolves the menu from a pointer event and from the
portal Ctrl+F bridge). Neither file can import the other — the writer is in a chunk the
reader's module does not reach, and the reader is in the eager graph the writer's module
must not pull in — so the strings live in `constants.ts`, beside `SAFE_PROTOCOLS` and
`PALETTE_IDS`, which exist for the same reason. A two-file contract with nothing keeping
the two spellings in step is a shared definition not yet written.

**The menu's keyboard contract is shared with the other floating surfaces.**
`handleMenuKeys` owns it: arrows rove the rows, Escape refocuses the trigger, and
Tab dismisses WITHOUT refocusing. The Tab half is a separate callback rather than
a flag, because the trigger is a button INSIDE the ProseMirror document:
refocusing it put focus back inside the `contenteditable`, so the browser's next
Tab stop was a control in the document, and the user was teleported backwards out
of wherever they were tabbing to. The panel consumers of `handleMenuKeys` already
pass a non-refocusing close.

**One layout read per reposition, and it is a rect.** `menu.offsetWidth` and
`menu.offsetHeight` are two SEPARATE property reads, and each one flushes the
pending layout — so the pair costs two forced layouts back to back on every
reposition frame. `getBoundingClientRect()` gives the width and the height from
ONE read, and `position: fixed` makes the box position-independent. Repositioning
is rAF-coalesced, because the capture-phase scroll listener also fires for the
editor's own content scroller.

**One `AbortController` per open cycle.** The menu's document and window
listeners are added on open and aborted on close, so a per-open controller is
right rather than a per-node-view one. The visual-viewport pair is captured once
and released through the helper that owns the capture, so a browser that swaps
the object mid-open cannot leave two live listeners per open→close cycle.

**The node view is a liveness entry point of its own.** `setLanguage` reads the
instance through `liveEditor`, and a NUMBER is not a liveness check: `getPos()` is
valid as of the last reconciliation, so an undo, a remote edit, or a
`deleteTable` on the parent row still returns a number — and `setNodeMarkup` then
writes `language` onto whatever node now occupies that slot.

## Highlighting

`code-block-decorations.ts` replaces the plugin in `@tiptap/extension-code-block-lowlight`,
which walked the whole document on every transaction, caret moves included, and on an edit
in any code block highlighted **every** code block again. With ten auto-detected blocks that
was hundreds of milliseconds per key. So the extension is built on the plain `CodeBlock`, and
the work here is bounded by the edit:

- A transaction that changes no document does nothing.
- An edit re-reads only the textblocks in the changed ranges. Every textblock, not only code:
  a block that just became a paragraph still carries its colours.
- Results are cached by node, so a block that only moved, or sits next to the edit, is not
  tokenized again.

**Auto-detection waits for a pause.** A block with no language, or with one that is not
registered, is detected by `highlightAuto`, which tries every grammar (tens of milliseconds
for a 15-line block). While the block is being edited it keeps the language it already has,
and `CODE_REDETECT_DELAY_MS` after the last edit it is detected again. The visible cost: a
block typed from empty has no colours until the first pause.

"The block being edited" means its opening token survived the transaction and its `language`
did not change. Anything else is a new block and is detected at once: mount, `setValue`, a
paste of a whole block, a language change, and the repaint after a late grammar.

The re-detection is a transaction with no steps, so it fires no `onUpdate` and adds no undo
step. It waits out an IME composition. `code-block-decorations.dom.test.ts` checks the
incremental result against a highlight of the same document from scratch.

## Grammar loading

**The extra grammars are a deferred chunk, loaded only when the document can
contain a code block.** `common` (~35 grammars) ships synchronously with the
code-block chunk; the few ops-y grammars missing from it (powershell,
dockerfile, nginx) are loaded lazily, so a page without a code block never pays
for them. The load is fire-and-forget when a document first contains a code
block — awaiting a best-effort chunk blocked first paint on slow or offline
networks — so a saved powershell block renders through the `highlightAuto`
fallback until the grammars land.

**Whether the document can contain a code block is decided by a content probe
(`mayHaveCodeBlock`, in `extensions.ts`), and the probe is CONSERVATIVE BY
DESIGN.** A false POSITIVE costs a wasted chunk fetch on a document that did not
need it. A false NEGATIVE costs the reader a document whose code blocks render
unhighlighted and whose language menu does not exist — a functional regression,
far worse than bytes. So every shape the probe cannot cheaply rule out answers
YES: a non-string or empty input, a fence of either kind, an INDENTED markdown
block (which has no marker, so "no fence" is not "no code block"), the stored-JSON
node type, and anything the probe cannot decide cheaply.

**The presence test is depth-bounded, and the bound is the module's generic
content cap.** A hand-counted depth is not a bound: `blockquote` and `listItem`
are each their own legal parent, so `doc > bulletList > listItem > bulletList >
listItem > codeBlock` is doc-depth 5 — an ordinary document. The cap is therefore
`MAX_CONTENT_WALK_DEPTH`, the same number the module's other walkers use — see
[editor-audit-lessons.md](editor-audit-lessons.md) §30 for why a count of legal
parents is not a bound.

**The depth-bounded test asks whether the DOCUMENT holds a code block; the step
gate asks whether the TRANSACTION could have introduced one.** The step gate is
O(steps) and exact — a `codeBlock` can only appear by a step that carries one —
and it is what runs on the keystroke path, because the document walk's early exit
only fires for a document that HAS a code block, so every document without one
would otherwise pay a full tree walk, synchronously, on every transaction. The
full walk runs from `onCreate` and from the repaint drain, which fires once per
successful grammar load per waiting editor.

**The repaint rewrites each code block's node**, which the plugin then highlights as new.
Its positions come from `codeBlockPositions`, which counts the root from `-1` (it has no
opening token). Counting it from `0` put every position one too far, and the repaint threw
into its own `catch` without a word; a stub `nodeAt` that ignores the position cannot see
that, so the test uses a real editor.

**The memo is a version counter, and it has one mutation point.** The registered
grammar set changes in exactly one place — the `register()` success — so a
counter is a cheaper and far more reliable change key than re-deriving a
`sort().join('|')` fingerprint of the whole language list on every read. The
grouped rows and the value→label map are memoized against it together, so they
cannot fall out of step with each other, and a late registration invalidates
them exactly once.

**A host grammar reaches the memo through `registerLanguageGrammar`, which is the
ONE supported way to add a language.** `lowlight` is a module singleton and is
deliberately not on any rewire surface, so a direct `lowlight.register()` would
register the grammar and never reach the version counter: the grammar would
highlight correctly in a document but never appear in the menu and never resolve
a label — the worst kind of half-working, because the feature looks present. The
function also takes the name and the grammar separately, which is the shape a
host has them in and which makes the version bump impossible to omit.

**A failed load RESOLVES, and retries on the next call.** The chunk is
best-effort: an offline or stale chunk resolves silently rather than rejecting
into the caller and pinning the failure, and the cached promise is dropped so
the next call retries. The language menu's open path calls `ensureExtraGrammars`
directly, so it is the retry that is not behind the per-editor guard.

**The repaint belongs to REGISTRATION, not to a caller's `.then`.** A per-caller
continuation is unreachable exactly when a retry happens, so a failed load would
leave the document on `highlightAuto` for the editor's lifetime. Editors that
asked for the grammars are recorded in a set that `register()` drains, and the
per-editor guard is released only once the grammars actually registered —
releasing it on failure would put the editor back on the transaction path,
re-walking the document and re-issuing three dynamic imports on every keystroke.

## The language catalog

`code-languages.ts` maps highlight.js ids to friendly labels and to groups. The
ids are technical (`cpp`, `csharp`, `objectivec`, `tex`), so the selector labels
them with proper names and groups related languages under "General", "Web", "Data"
and "Ops" headers rather than listing everything in registration order. Anything
not catalogued — a custom-registered grammar, an unknown language persisted by a
document — falls into a trailing "Other" group, so nothing ever disappears.

**The catalog and the registry are the SAME SET, and that is load-bearing.** Every
id in the catalog is one `lowlight` can actually highlight, and every grammar
`lowlight` can highlight is in the catalog. `code-languages.test.ts` fences the
equality against the REAL registry rather than against a hand-typed fixture — a
fixture is a THIRD list, and it disagrees with both.

**`GROUP_ORDER` is the render order, and the DEV fences make it canonical.** A
group used by `GROUP_OF` but missing from `GROUP_ORDER` is not an error and not a
missing row: its ids fall through to the "Other" bucket, which is a silent
relocation of every one of its languages. The two-way `LABELS ↔ GROUP_OF` fence
cannot see that, because it checks membership in the two maps rather than in the
render order. The order fence is what closes it.

**The menu contract.** The language menu renders one listbox (`.code-lang-list`,
`role="listbox"`) inside the editor's `.ed-panel` chrome, one `role="option"` row
per language and one `role="presentation"` header per group, alphabetized within
each group by a base-sensitive comparator shared with the "Other" bucket. "auto" is
the first row, and the block's CURRENT language is re-added as a pickable row when
no grammar matches it — a language removed from the bundle after it was saved
stays selectable. The current row is marked with `aria-selected` and `.is-on`, and
the check glyph carries the `code-lang-ic` class. The menu owns `aria-controls` on
its trigger while it is mounted, and releases it on every close path.

**The menu rebuilds itself once when a late grammar arrives.** A first open made
before the chunks land shows the `common` set; the registration rebuilds the open
menu, preserving the scroll position and the focused row. One rebuild is in flight
per node view, and the rebuild is keyed on the registered-grammar count rather
than on the menu's rows.

## Where the rest of the module reaches this subsystem

- `extensions.ts` — the extension sets, the content probe, and the injected
  `mergeAttributes`. See [editor-audit-lessons.md](editor-audit-lessons.md) §29
  and §32.
- `mount-editor.ts` — the portal Ctrl+F bridge, which is the only way a keydown
  inside the body-portalled language menu reaches the editor.
- `internals.ts` / `index.ts` — the rewire seam and the public catalog exports.
  See [editor-public-surface.md](editor-public-surface.md).
- [editor-shell.md](editor-shell.md) — the panel slot and the global listener
  bundles, none of which the language menu belongs to.
