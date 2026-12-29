# Editor stored content: the audit, the allowlists, and the re-gates

`safe-content.ts` is the one home for the stored-content audit: the align allowlists, the
inline-image formats, and the depth-capped tree walk that applies them. This is the
stored-content half of three documents — the URL half is
[editor-urls-and-content.md](editor-urls-and-content.md), and the server half (the
importer's schema normalization and the `.docx` pair) is
[editor-docx.md](editor-docx.md).

## One home, three callers

The markdown importer (`server/to-json.ts`) and the KB save validator
(`$lib/server/kb/content.ts`) walk the same trees for the same properties, and they
share one implementation here. Near-identical walkers over one input are one
divergence waiting, and the save validator's copy is the one shape that could
overflow the stack, because it carries no depth cap. `isContentShape` — the
structural minimum — is EXPORTED and imported by the importer rather than
re-spelled there, for the reason this document's whole argument is about: the
importer's repair, `normaliseForSchema`, runs `for (const raw of node.content)` and so
dereferences the tree, and it does so **eight lines before** the shape gate that
stands in front of it. A paragraph node whose `content` is a number escapes as a
raw `TypeError: n.content is not iterable`, from outside the `try` that exists to
convert third-party parse faults into the module's own dialect. Two spellings of
the structural minimum is two answers to one question, and only one of them is
where the walk happens. `hasSafeContentAttributes` plus the `TABLE_ALIGNMENTS`
allowlist and the `SAFE_DATA_IMAGE_RE` / `SAFE_IMAGE_MIME_RE` inline-image formats
live here. The two walkers import only `hasSafeContentAttributes`; the allowlists
are read by the render, upload and export paths.

The module is **tiptap-free by design** — only a type-only import of
`JSONContent` — so it is safe to pull from a server `load`, a form action, or the
editor's client extension set alike. The protocol and colour predicates come from
the existing tiptap-free homes (`./link-url`, `./constants`).

The raster list is a single `png|jpe?g|webp` alternation so the `data:`-URL gate
and the MIME gate cannot accept different sets; it mirrors `ACCEPTED_IMAGE_MIMES`
in `$lib/server/image-type`, and `content.test.ts` pins the two against each other.
The client upload format gate uses the same `SAFE_IMAGE_MIME_RE` — a shared
allow-list, not a local deny-list.

**The render and stored-content paths both build on `isFetchableImageUrl`, and
only the inert `data:` case separates them**: `isSafeImageSource` (render) adds
`data:`, `isStorableImageSource` (the audit and `parseHTML`) does not, because
inline base64 is never persisted. Read the two together with a third gate rather
than as one ladder: the image extension's `parseMarkdown` half gates through
`safeHrefOrNull` and THEN re-checks with `isStorableImageSource`. Without that
second check the two halves of one extension disagreed about the same node's
attribute, and a protocol-relative src from an imported markdown document reached
the store. The href gates themselves are in
[editor-urls-and-content.md](editor-urls-and-content.md).

## The allowlist is a CHECKLIST, and each entry names its SINK

**An allowlist is a checklist, and a checklist only covers what its author
imagined.** For each audited attribute, name the SINK it reaches; a name with no
sink is either a false claim or a missing one. **…and a re-gate written next to
one of those sinks is a re-gate for one of them.** Naming the sinks found a
missing attribute; counting the sinks found a gate that covered only some of
them.

| Attribute                                         | Sink it reaches                                | Walk predicate                   | Render-side re-gate                                 |
| ------------------------------------------------- | ---------------------------------------------- | -------------------------------- | --------------------------------------------------- |
| `image.attrs.src`                                 | `<img src>`                                    | `isStorableImageSource`          | `isSafeImageSource` (`extensions.ts`)               |
| `textStyle` / `highlight` colour                  | `style` attribute                              | `isSafeCssColor`                 | `safeColor` (`extensions.ts`)                       |
| `tableCell` / `tableHeader` `align`               | `style` attribute (`text-align`)               | `TABLE_ALIGNMENTS`               | `safeTableCell` re-derives from `TABLE_ALIGNMENTS`  |
| `heading` / `paragraph` `textAlign`               | `style` attribute                              | `TEXT_ALIGNMENTS`                | `safeTextAlign` (`extensions.ts`)                   |
| `codeBlock.language`                              | `class` attribute + markdown fence delimiter   | `SAFE_CODE_LANGUAGE_RE`          | `withGatedCodeLanguage` (`code-block-language.ts`)  |
| `link` `href`                                     | `<a href>`                                     | `isSafeHref`                     | `SafeLink#isAllowedUri`                             |
| `link` `class`                                    | `<a class>`                                    | `SAFE_LINK_CLASS_RE`             | `safeLinkClass()` → `null`                          |
| `link` `target` / `rel`                           | `<a target>` / `<a rel>`                       | `safeLinkTarget` / `safeLinkRel` | per-attribute `renderHTML` in `SafeLink`            |
| `link` `title`                                    | `<a title>`                                    | type test                        | none — `renderMarkdown` coerces it, so it is inert  |
| `tableCell` / `tableHeader` `colwidth`            | `style` attribute on `<table>` and `<col>`     | `isSafeColwidth`                 | `safeTable` / `safeTableCell`                       |
| `tableCell` / `tableHeader` `colspan` / `rowspan` | `TableView.updateColumns` (`<col>` per column) | `isSafeTableSpan`                | `safeTable` for `<colgroup>`; `TableView`: **none** |

The last row is the one that changed the shape of the module's argument, and it
is covered in its own section below.

### `TEXT_ALIGNMENTS` is exported because the render path needs it too

`@tiptap/extension-text-align` declares `textAlign` as a GLOBAL attribute whose
`renderHTML` interpolates the stored value into a live `style` string and —
unlike its own `parseHTML` — consults no allowlist. The client mount never runs
`hasSafeContentAttributes`, so without a render gate a stored
`center; background: url("https://evil.example/beacon")` reaches the DOM verbatim.
`extensions.ts` re-derives from the same set via `safeTextAlign`, the fourth
audited attribute to get a render-time gate after the image `src`, the colour and
the cell `align`.

### The FIFTH attribute, and the three sinks a re-gate has to cover

`codeBlock.language` reaches a `class` attribute — `language-${attrs.language}`,
written by both `code-block-highlight.ts` and `@tiptap/extension-code-block`'s own
`renderHTML` — and a markdown fence delimiter. `@tiptap` declares it with
`default: null` and **no `validate`**, so `createNodeFromContent(…,
{ errorOnInvalidContent: true })` accepts any string, and `server/word/export.ts`
notes its subtree passes uninspected as well. A space in the value splits the
class list, and `.ed-panel` is a bare unscoped `position: fixed; z-index: 70`
selector, so a stored `{"language":"x ed-panel"}` renders a fixed overlay inside
the document; a newline closes the fence in `getMarkdown()` output.

It has both halves the other four have: `SAFE_CODE_LANGUAGE_RE` in the walk, and
a render-side re-gate. The allowlist is of SHAPE, not of catalog entries — a page
saved with a language this build does not bundle must still load, so the class is
what a lowlight grammar id is allowed to be (`c++`, `f#`, `objective-c`) rather
than a membership test against `code-languages.ts`.

**The re-gate has to be somewhere all three sinks can import, because a re-gate
written next to one of them covers one of them.** A gate inside
`code-block-highlight.ts`'s `languageClass()` reaches only
`createCodeBlockNodeView` — so it covers the node view's class and **neither of
the other two sinks**:

| Sink                             | Path                                    | Reachable from the node view? |
| -------------------------------- | --------------------------------------- | ----------------------------- |
| node view's `code.className`     | `code-block-highlight.ts`               | yes                           |
| `renderHTML`'s `class`           | client extension **and** `generateHTML` | **no**                        |
| `renderMarkdown`'s ` ``` ` fence | `getMarkdown()` (`.md` export)          | **no**                        |

Neither is overridable from the node view, because the node view is not in those
code paths. `@tiptap/extension-code-block` declares `language` with
`default: null` and **no `validate`**, so `computeAttrs` passes any string
through, and its `renderHTML` / `renderMarkdown` interpolate it raw;
`-lowlight` overrides neither. `createExportExtensions` deliberately installs
**plain** `CodeBlock` — no node view at all — so the DOCX path has no `renderHTML`
to install the gate on either, which is why `code-block-language.ts` is a separate
module all three sinks can import.

Reachable without a hostile host config: a `codeBlock` nested one level past
`MAX_CONTENT_WALK_DEPTH` (the client mount runs no audit), an
`internals` host handing the editor hand-built JSON, or any document stored before
the audit arm existed. A stored `"x\n\n<script>…"` closes the markdown fence; a
stored `"x ed-panel"` renders a fixed overlay inside the exported HTML.

The gate is `withGatedCodeLanguage` in **`code-block-language.ts`**, wrapping
`renderHTML` and `renderMarkdown`, and applied to both the client extension and
the server one. Its own module is the point: it imports nothing but
`@tiptap/core` and `safe-content.ts`, because `extensions.ts` cannot import
`code-block-highlight.ts` for one predicate without dragging the whole `lowlight`
grammar set into the export path. `safeCodeLanguage(value)` lives beside
`SAFE_CODE_LANGUAGE_RE` in `safe-content.ts`, so the predicate has one home and a
rejected value becomes `''` — which is what "no language" already means to all
three sinks, so the degradation is a code block without a grammar label and never
a mangled one.

### The cell `align` gate, in name only

`safeTableCell` cannot read `attrs.align`, because it is never present:
`@tiptap/extension-table` renders `align` as `{ style: 'text-align: …' }` and
ProseMirror runs every attribute through its own `renderHTML` BEFORE the node's
`renderHTML` sees `HTMLAttributes`. So `align` is always `undefined`, and an
allow-list tested against `attrs.align` can never match anything — **a gate whose
allow-list cannot match is indistinguishable from a gate with no allow-list, and
only a test that asserts a SAFE value passing can tell them apart.**

That is why the value is read back out of the rendered `style` string and
re-derived from the same set, and why the tests assert the positive half — that
`center`/`right`/`left` survive on `td` and `th`, that a smuggled second
declaration leaves no `style`, and that a
non-member produces none either. Upstream's attribute also takes only an exact alignment, so
this is the second gate. The store (`hasSafeContentAttributes`,
which accepts `align: 'center'`) and the renderer must agree about the same
attribute in the same document, or the store refuses a page the renderer would
have drawn.

## The link mark: five attributes and two ends of a pipe

**`SafeLink` sets `openOnClick: false`.** Upstream turns `"whenNotEditable"` into
`true` while its handler returns early when the view is NOT editable, so that value
opened links only while editing, through a `window.open` with no `noopener`. A
readonly click follows the rendered `<a>`; editing uses the bubble's Open action
(`openInNewTab`). `safe-link.dom.test.ts` asserts the behaviour, not only the option.

The same lesson repeats on the link mark, one attribute over. **The
`@tiptap/extension-link` mark declares FIVE attributes — `href`, `target`, `rel`,
`class`, `title` — and NONE of the five declares `validate`.** So
`computeAttrs` substitutes nothing, `getRenderedAttributes` finds no
per-attribute `renderHTML` to call, and every one of the five is copied into the
rendered `<a>` verbatim. `href` is gated, in `SafeLink#isAllowedUri`; the other
four are audited here and re-gated at the render end, and the same sink the
`language` finding names is reachable through one of them:

```json
{
  "type": "text",
  "text": "click",
  "marks": [{ "type": "link", "attrs": { "href": "/ok", "class": "ed-panel" } }]
}
```

`.ed-panel` is the bare, unscoped `position: fixed; z-index: 70` selector in
`editor-floating.css`, so a stored `class` plants a full-screen overlay inside
the document — on the client mount and in a host's `generateHTML` output.

**The export path does not run the STORE gate**, and the distinction is stated
rather than left to be inferred: `hasSafeContentAttributes` is the store's arm and
its image arm refuses `data:`, while the export path's own output IS `data:` URLs.
The Word writer gates each value where it writes it; see
[editor-docx.md](editor-docx.md) for the table of those gates.

`rel` is the second attribute with teeth: `mergeAttributes` gives the STORED
attribute priority over `options.HTMLAttributes`, so a stored
`{"target":"_blank","rel":"opener"}` replaces tiptap's
`noopener noreferrer nofollow` and `window.opener` is live again.

**The fix could not be a shape test.** `ed-panel` is letters and a hyphen:
`SAFE_LINK_CLASS_RE` would have admitted it, and so would any shape test —
because a well-formed class token can still NAME one of the module's own
unscoped utility selectors. So the two ends of the pipe answer different
questions:

| End          | Question                                 | Answer for `class: 'ed-panel'` |
| ------------ | ---------------------------------------- | ------------------------------ |
| the walk     | is this even well-formed?                | yes → stored, renders          |
| the renderer | may a STORED class reach the DOM at all? | no → dropped                   |

`safeLinkClass()` returns `null` **always**, and `null` is what ProseMirror's
`renderSpec` needs to DROP an attribute rather than emit `class=""`. What is
deliberately NOT lost: `mergeAttributes` gives `options.HTMLAttributes` priority
over a falsy stored value, so a host that configured
`Link.configure({ HTMLAttributes: { class: 'kb-link' } })` still gets its class
on every anchor. **A host chooses its own CSS; a document chooses nothing.**
That asymmetry IS the security property, and it is why the shape regex stayed a
WALK-side predicate while the render side ignores its answer.

`target` and `rel` are validated **together**, which is the only way either is
checkable: a `_blank` link with a `rel` that does not name `noopener` is not a
`rel` this module will pass on, and neither half means anything checked alone.
`title` gets a type test only — `renderMarkdown` already coerces it with
`String()` and `setAttribute` stringifies it, so a non-string is inert rather than
dangerous.

**…and the two ends resolve the target the SAME way.** The store gate reads the
RAW stored attributes, where an absent `target` is `undefined`; the render gate
reads the COMPUTED ones, where tiptap has already applied its
`default: this.options.HTMLAttributes.target` (`_blank`). An absent `target`
therefore resolves to `_blank` at both ends, through `effectiveLinkTarget`.

Erasing the attribute was the worse half of that disagreement, and it is a fact
about `mergeAttributes` worth stating: it **MERGES** `class` (so a `null` there
leaves the host's configured class intact) and **OVERWRITES** everything else — so
a `null` for `rel` does not fall back to tiptap's default, it REPLACES it, and
ProseMirror's `renderSpec` drops the attribute entirely. Measured through the
module's own extension set, a stored
`{href: '/ok', target: '_blank', rel: 'opener'}` renders
`<a target="_blank" href="/ok">` — **no `rel` at all** — while a link with no
stored `rel` renders
`<a target="_blank" rel="noopener noreferrer nofollow" href="/ok">`. The module's
own defence is therefore absent for exactly the links the gate is built to
distrust, and `noreferrer` (Referer suppression) is lost with it. Security then
rests entirely on the browser's implicit `noopener` for `_blank` — true for
Chrome 88+/FF 79+/Safari 12.1+, and NOT for the older WebKitGTK the Tauri
desktop build embeds.

So the render gate **REPAIRS** rather than erases: a `rel` the gate refuses is
replaced by `SAFE_LINK_REL` (`'noopener noreferrer nofollow'`), and an ABSENT
`rel` is still left to tiptap's default. The repair value is the module's own
constant rather than a read of `this.options.HTMLAttributes.rel`, because a
host's configuration must not be able to become the repair for a hostile stored
value.

Both ends resolve the effective target through ONE function
(`effectiveLinkTarget`), so they cannot answer different questions about the
same attribute in the same document. The parity is fenced by a TABLE in
`safe-link.dom.test.ts` — the store's verdict and the render's output, for every
stored shape — and by a property assertion over the whole space of stored shapes,
because an enumeration of cases is a list and a list only covers what its author
imagined.

The render-side gate is a per-attribute `renderHTML` override in `SafeLink`, not
a node-level `renderHTML`: the latter replaces `Link.renderHTML` wholesale, and
that function is where `isAllowedUri` — the href gate — runs. Re-implementing it
would put a second copy of a security decision in the one file whose reason for
existing is that it holds exactly one. A per-attribute override is upstream's
documented extension point and composes with it.

## `colspan` is a WORK bound, and no `renderHTML` can reach it

`tableCell`/`tableHeader` declare `colspan`, `rowspan` and `colwidth` with no
`validate`: upstream gives `colwidth` one that refuses a `null` width, which stored documents
may hold, so `safeTableCell` removes it. **`@tiptap/extension-table`'s
`TableView.updateColumns` runs
`for (let j = 0; j < colspan; j++) { … createElement('col') }`, reading
`node.attrs.colspan` DIRECTLY** — and `TableView` is installed on every render,
because `resizable` defaults to `false` and `Table.addNodeView` returns it
whenever it is false. So a stored `{"colspan": 5000000}` is about 10 kB of JSON,
comfortably inside the 10 MB `MAX_PAGE_CONTENT_BYTES` cap, on a cell whose
content is the schema-valid `block+` — and it allocates five million `<col>` nodes
on every reader's mount. In the DOCX export a span becomes columns of the
writer's grid, which has its own bound.

Three gates, because the sinks genuinely differ and none of them is sufficient
alone:

| Gate                         | Where                                                           | Covers                                                                      |
| ---------------------------- | --------------------------------------------------------------- | --------------------------------------------------------------------------- |
| `MAX_TABLE_SPAN` in the walk | the store — 3 KB routes, importer                               | nothing new can be STORED                                                   |
| `clampTableSpans`            | `stored-document.ts`'s ingest, `server/word/export.ts`'s export | the first paint, `setValue`, pre-audit documents, and the DOCX export       |
| `safeTable`, `safeTableCell` | `extensions.ts`                                                 | `renderHTML`: `getHTML()`, a host's `generateHTML`, a paste past the others |

`clampTableSpans` is deliberately NOT depth-capped, unlike the audit: the client
mount never runs the audit, so a cell it skipped would reach the loop. It keeps an
explicit stack instead of recursing.

### `colwidth` is a style sink

`createColGroup` writes each `colwidth` entry into the `style` of a `<col>` and,
summed (by string concatenation, for a string entry), of the `<table>`. A stored
`["0;position:fixed;…"]` is therefore free-form CSS in `getHTML()` and
`generateHTML()` output; the live `TableView` assigns through CSSOM and drops it.
`isSafeColwidth` accepts only a bounded list of whole widths. The walk rejects,
`clampTableSpans` nulls it, and `safeTable` gates the node BEFORE upstream builds
`<colgroup>`, because that code reads node attrs past any per-attribute gate.

The middle one is load-bearing and is where a ProseMirror plugin would have
failed: `appendTransaction` fires only on a TRANSACTION, and the constructor's
content is not one — so the overflow ran on the **first paint**, before any
plugin could act. `parseStored` (`stored-document.ts`) is the single ingest point
for both `new Editor()` and `setValue`, and it is the only place a clamp can land
before the first render.

It **clamps** rather than rejects, deliberately. The walk rejects a new STORE;
on the render side an absurd span on one cell should cost that cell its span,
not throw away every other paragraph of the page — the same degradation
`safeCodeLanguage` makes for a hostile grammar id. A non-numeric span becomes
`1` rather than the ceiling, because `updateColumns` compares `j < value` and a
string that coerces to a big number is the live case.

**This is the general shape of a sink no `renderHTML` can reach:** the gate has
to live on the INGEST path. `TableView` reads node attrs, so no render-time
override is reachable from it — the store walk and the ingest clamp are the only
two places a span can be bounded there.

## Refused documents

Loading must not change a stored document without saying so, because the next save makes the
change permanent. The editor therefore refuses a string that is not JSON, is not a
`doc`, has a node or mark the schema does not know, breaks a content rule, or holds a value in a
field the schema would drop (an unknown attribute or key; `null` holds nothing). ProseMirror's own
`nodeFromJSON` + `check` covers all but the last. An empty string, and a `doc` with no content and
no other key, are empty documents.

The rules are in `load-check.ts`. `stored-document.ts` applies them in the editor, and
`checkStoredContent` (`@ja/editor/content`) applies them for a server, against the server
extension set. So the two schemas must stay the same, and `stored-format.dom.test.ts` holds
them to it.

**The stored format is pinned** by that test: the schema's nodes, marks, attributes, defaults and
mark order, and `testing/stored-format.json`, a document using all of them that must load and
save unchanged. A failure means stored documents could stop loading or change on save. There is
no migration step, so removing or renaming anything needs one written first. The test covers the
tiptap version installed here; an app can resolve a newer `^3.35.3`.

A refused string is held: `getValue()` returns it unchanged, the editor shows an empty document,
and nothing can edit it. `editable: false` stops typing only, so the `edDocumentLock` extension
also drops every transaction that changes the document, which keeps commands, host actions and
`onchange` out. It does the same in readonly and disabled, where only a load changes the document,
so a command that arrives late cannot write there. It also `untrack`s every dispatch
([editor-focus.md §Removing a focused editor](editor-focus.md#removing-a-focused-editor)). The toolbar and table handles go, as in readonly. The next `setValue` that loads
(`''` included) unlocks.

`setValue` also refuses a string that passes these checks but throws while it is applied, from a
plugin or a node view, and holds it the same way: keeping the previous document would let the host
save it under the new record's id. At mount such a throw is a failed load with Retry.

**A load starts a new history.** `setValue` empties undo and redo, by registering the history
plugin again, and is not an undo step itself. Keeping the load out of history is not enough:
ProseMirror maps the previous document's entries onto the new one, so undoing a deletion made
there can insert the old text here.

**A load adds nothing.** Plugins read a replacement as an edit: autolink would turn its text into
links, and the table plugin would rewrite an irregular table (column widths, missing cells, long
row spans, no cells at all). So `edDocumentLock` marks the load's transaction and refuses every
document change appended to it. `setValue` and `initialValue` then hold the same document, and an
irregular table is repaired only once it is edited
([editor-tables.md §Irregular tables](editor-tables.md#irregular-tables)).

The strings are checked BEFORE tiptap builds from them (`onBeforeCreate`, where the schema first
exists). Its own `contentError` fallback loads the refused document as it is.

**There is no schema version and no migration.** A schema change that renames or removes a node,
mark or attribute locks every document that uses it, so it needs a migration first.

This is the editor's gate. It is not `hasSafeContentAttributes`, which audits values and answers
`true` for an unknown node.

**`contentToHtml` (`content-html.ts`) shows a document without the editor.** It runs this gate
first and rejects with the same error, so a page never shows part of a document the editor would
refuse. It renders with `createExportExtensions`, whose `renderHTML` drops unsafe values. It is in
the package so that an app needs no tiptap import of its own, whose `@tiptap/core` could differ
from the schema's. `@tiptap/html` loads on the first call, so the other checks in the entry need no
`happy-dom`.

## Pasted slices

A paste or a drop never passes `parseStored`, and a `data-pm-slice` wrapper
on the clipboard builds nodes with attributes no `parseHTML` saw. So
`repairPastedSlice` (`paste-guard.ts`, the mount's `transformPasted`) applies the
`clampTableSpans` rule, `cellAttrRepairs`, to the slice. No tested payload got
such a cell into the document past ProseMirror's own fitting; the guard does not
depend on that.

The same applies to what the store gate would refuse: a paste or a keystroke must
not produce a document the host cannot save.

A task item's `checked` is made a boolean: only `true` or `"true"` stays checked.

Converting pasted Markdown (`markdownSlice`) builds its content outside that hook, so it
checks for itself: it drops a mark or image that `hasSafeContentAttributes` refuses, runs
the schema repair and `repairPastedSlice`, and converts nothing if the result still fails.

- **Links.** `SafeLink`'s `parseHTML` drops `class` and keeps `target` / `rel`
  only when the gate accepts them.
- **Code language.** `withGatedCodeLanguage` gates the `parseHTML` read and the
  language upstream's VS Code paste handler takes from the clipboard (a refused one
  becomes `plaintext`); the slice repair covers the wrappers.
- **Images.** The `![alt](src)` input rule bypasses the image `parseHTML`, so
  `safeImage` gates it with `isStorableImageSource`; a refused source stays text.
- **Alignment, heading level, list numbering.** A wrapper can set them to anything.
  The slice repair drops an alignment outside `TEXT_ALIGNMENTS`, and resets a
  level, `start` or `type` that is not one HTML has.

## The audit gates attribute TYPE, not just its value

`String(value)` before a check audits a different value than the renderer
receives, and every audited attribute has a consumer that assumes a string:
tiptap's `isAllowedUri` does `uri.replace(...)` and throws a `TypeError` on
anything else, and `@tiptap/extension-text-align` interpolates into `style`. So
`href: 12345`, `true`, `{"a":1}` and `["//evil.com"]` each pass
`hasSafeContentAttributes` AND `isValidPageContent` — which schema-validates
without type-checking mark attrs — and each then throws out of `Link.renderHTML`.
That is not the `[tiptap error]: Invalid content` the mount path recognises, so it
surfaces as the permanent "The editor failed to load." panel with a Retry that
re-runs the same failing mount. `isSafeStringAttr` is the one gate, and a
coercion buys exactly one case — a link mark with no `href` at all, which
`String(undefined ?? '')` turns into `''` and `isSafeHref('')` rejects anyway — so
the type gate rejects nothing legitimate.

**Absence and malformation are different questions, and the module answers them
the same way in one function.** The type check `typeof null === 'object'` rejects
an absent `href`, so accepting absence is a decision rather than a side effect,
and both ends of the pipe are the reason: `SafeLink#isAllowedUri` type-checks and
renders tiptap's own rejected branch (`<a href="">` in the editor, where it stays
focusable and its card reachable; no `href` in the server and export sets, where
`href=""` would reopen the page), and
`SafeLink#renderMarkdown` coerces to `''` and returns the bare text. An absent
href is already handled safely by every consumer, so the audit has nothing to
add.

The gate short-circuits on `markAttrs?.href != null` and leaves every PRESENT
value to the type test and the scheme allowlist below it — the same `!= null`
shape the two colour arms beside it already use. `@tiptap/extension-link`
declares `href: { default: null }` and declares it with **no attribute type**, so
`computeAttrs` runs no `validate` and materialises `href: null` on any link mark
created without one. A bare `toggleLink()` produces exactly that, and
`toggleLink` is reachable from a host through the `internals` seam — so **the
editor can produce content its own save validator rejects**, for the whole
document, over one inert mark, at `isValidPageContent` on all three KB routes.

The generalisable form: **a tightening that preserves observable behaviour can
still be wrong about WHY, and the reason is where the next defect hides.** "Nothing
legitimate was passing" is a claim about the VALUE, and the value is not what the
extension library controls — the PROVENANCE is, and the two can disagree:
`computeAttrs` materialises `href: null` for a mark the editor itself created.

## The shape check is SHARED, and the shared version checks the mark ENTRIES

`isContentShape` in `safe-content.ts` is the structural minimum every walker that
dereferences a `JSONContent` node must satisfy, and the DOCX exporter's
`isContentNode` CALLS it rather than restating its lines.

**The `marks` ENTRIES are part of it, not just the array.** A stored document
carrying `marks: [null]` otherwise passes every shape check in the module:

- The DOCX exporter's `isContentNode` CALLS the shared check, and its own copy
  omitted the `marks` line altogether — so a stored document with a malformed mark
  passed the exporter's gate and then threw `RangeError: Invalid input for
  Mark.fromJSON` inside ProseMirror, uncaught, with nothing saying which module
  refused it.
- The markdown importer's `normaliseMarks` dereferences `m.type` on an assumption
  the shape check must carry, so without the shared check the same input escapes
  as a raw `TypeError` from OUTSIDE the `try` that exists to convert third-party
  faults into the module's dialect.
- The audit itself checked the entries (`isRecord(mark)`), so the two walkers
  disagreed about the same malformed input — which is the drift the shared gate
  removes.

So `isContentShape` checks the mark ENTRIES as well as the array, and one check
now answers for three walkers: the audit, the importer's repair, and the
exporter's gate. The cost is O(marks) per node rather than O(1) — bounded by the
document size and the per-node mark count — and it replaces three separate walks
that each had to make the same judgement.

### A walker over untrusted JSON also has to guard the SHAPE

`hasSafeContentAttributes` reads `node.attrs ?? {}` and `(node.content ?? []).every(...)`
with no type checks, so `{"type":"doc","content":"x"}` and
`{"type":"doc","content":[null]}` each throw an uncaught `TypeError` out of the
walk — while its sibling, the DOCX exporter's `isContentNode`, over the same
trees, answers `false` to both. Two walkers over one JSON must not disagree
about malformed input, and `internals.ts` exports this function as the supported
seam for a host with a custom image path, which is exactly where it will be
pointed at `JSON.parse(hostJson)`. Both in-app callers are safe but
_incidentally_. The guard is the same four structural lines, and the test asserts
that twelve malformed shapes return `false` and that the benign ones still pass —
so the fix cannot pass by refusing everything.

## The depth cap

**Every walker that reads stored content is depth-capped** and the cap is ONE
number, single-sourced from `safe-content.ts` — so "deeper than the cap" means
one thing module-wide.

**The audit REJECTS past the cap.** What it cannot inspect it cannot vouch for:
accepting it let any attribute through under enough blockquotes. The importer
throws at the same depth and the exporter truncates, so a document the audit
refuses is one neither of them would have kept. `clampTableSpans`, a repair, has
no cap.

Nothing upstream caps it for you: `Node.fromJSON` has no guard and the content
validator explicitly accepts a too-deep document. The walkers carry their own
recursion rather than using `doc.descendants`, whose callback receives no depth,
so a document nested past the cap degrades to a truncated walk instead of a
`RangeError` 500.

**A hand-counted depth cap is wrong whenever repetition is possible.**
`codeBlock`'s legal parents are `doc`, `blockquote`, `listItem`, `taskItem`,
`tableCell`, and taking the deepest of those gives 4 — but every one of those
containers is its own legal parent: `blockquote` declares `content: "block+"` and
`listItem` declares `paragraph block*`, so both nest inside themselves. `doc >
bulletList > listItem > bulletList > listItem > codeBlock` is doc-depth 5, which
is an ordinary document and not an edge case. The cap is `MAX_CONTENT_WALK_DEPTH`,
and the code-block walkers use it.

A shallower cap costs more than the warm-up: `hasCodeBlock` gates both
`warmExtraGrammars`' create-time probe AND `dischargeRepaints`, so a code block
in a sub-bullet never warms its grammar, and once the grammars do register from
the language menu the repaint skips that editor too. It renders through
`highlightAuto` for the editor's lifetime.

The "keep it shallow because it runs on every transaction" rationale that would
justify a separate number is **stale**: the step gate (`mayIntroduceCodeBlock`,
O(steps)) replaced the per-keystroke full walk, so `hasCodeBlock` runs only from
`onCreate` and from `dischargeRepaints`, which fires once per successful grammar
load. Neither is a keystroke path, so correctness is free. The early exit stays —
it is what makes the POSITIVE case O(depth) rather than O(document).

The lesson is about the TEST rather than the code: a suite that "enumerates every
legal parent path" — **five DISTINCT parents, none repeated** — reproduces the
reasoning it is testing, and cannot fail when the reasoning is wrong. The cases
that matter nest the same containers inside themselves, and they are asserted on
the transaction arm separately, because a fix to the document walk alone would
leave the slice walk broken and the suite green. `codeBlockPositions`, the third
walker in that file, sits on the module cap: it must find EVERY block to re-mark
them, not detect one.

**Past the cap the exporter must still ACCEPT the shape.** `isContentNode` is a
shape check: a `false` there becomes `emptyDoc()` in `safeParseContent`, which
makes the truncation arms in `sanitizeExportImages` / `inlineLocalExportImages`
unreachable for the one case they exist for — 99 nested blockquotes would export
as a valid, 200-OK, completely empty `.docx`.

**The cap is not the cheap way to make an attacker-controlled payload expensive —
BREADTH is.** `mount-editor.ts` reads `textContent` once; there is no `text/html`
walk behind `hasTextPayload`. An iterative, depth-capped descent that re-reads
`textContent` at every node cannot change its own answer: `textContent` is
transitive, so any text anywhere returns `true` on the first read, and a payload
with no text anywhere leaves every descendant's read empty too, which makes
`return true` unreachable. The descent, the cap import and ~25 lines of rationale
defended an invariant. One `textContent` on the root is one O(n) string build
with no per-node work, and `mount-editor.dom.test.ts` pins the read count at 1 for a
payload that is both deep AND wide — the right property to pin, since it is
independence from depth rather than a specific integer.
