# Editor stored content: the audit, the allowlists, and the re-gates

`safe-content.ts` is the one home for the stored-content audit: the align allowlists, the
inline-image formats, and the depth-capped tree walk that applies them (`hasSafeContentAttributes`,
a rules table per node and mark).

Related: [editor-stored-documents.md](editor-stored-documents.md) (refused and pasted documents,
table spans), [editor-content-walkers.md](editor-content-walkers.md) (shape checks and the depth
cap), [editor-urls-and-content.md](editor-urls-and-content.md) (URL gates) and
[editor-docx.md](editor-docx.md) (the Word gates).

## One home

The markdown importer (`server/to-json.ts`), `@ja/editor/content` (for an app's save validator) and
the Word exporter walk the same trees for the same properties, so they share one implementation.

The module is **tiptap-free by design** — only a type-only import of
`JSONContent` — so it is safe to pull from a server `load`, a form action, or the
editor's client extension set alike. The protocol and colour predicates come from
the existing tiptap-free homes (`./link-url`, `./constants`).

The raster list is a single `png|jpe?g|webp` alternation, so the `data:`-URL gate and the MIME gate
cannot accept different sets; the client upload format gate uses the same `SAFE_IMAGE_MIME_RE`.

**Rendering and storing differ only in the `data:` case**: `isSafeImageSource` (render) adds
`data:`, `isStorableImageSource` (the audit and `parseHTML`) does not, because inline base64 is
never persisted. The image extension's `parseMarkdown` gates through `safeHrefOrNull` and then
re-checks with `isStorableImageSource`.

## The allowlist is a CHECKLIST, and each entry names its SINK

**An allowlist covers only what its author imagined.** For each audited attribute, name the SINK it
reaches, and re-gate at EVERY sink.

| Attribute                                         | Sink it reaches                                | Walk predicate                   | Render-side re-gate                                 |
| ------------------------------------------------- | ---------------------------------------------- | -------------------------------- | --------------------------------------------------- |
| `image.attrs.src`                                 | `<img src>`                                    | `isStorableImageSource`          | `isSafeImageSource` (`safe-nodes.ts`)               |
| `textStyle` / `highlight` colour                  | `style` attribute                              | `isSafeCssColor`                 | `safeColor` (`text-styling.ts`)                     |
| `tableCell` / `tableHeader` `align`               | `style` attribute (`text-align`)               | `TABLE_ALIGNMENTS`               | `safeTableCell` re-derives from `TABLE_ALIGNMENTS`  |
| `heading` / `paragraph` `textAlign`               | `style` attribute                              | `TEXT_ALIGNMENTS`                | `safeTextAlign` (`text-styling.ts`)                 |
| `codeBlock.language`                              | `class` attribute + markdown fence delimiter   | `SAFE_CODE_LANGUAGE_RE`          | `withGatedCodeLanguage` (`code-block-language.ts`)  |
| `link` `href`                                     | `<a href>`                                     | `isSafeHref`                     | `SafeLink#isAllowedUri`                             |
| `link` `class`                                    | `<a class>`                                    | `SAFE_LINK_CLASS_RE`             | `safeLinkClass()` → `null`                          |
| `link` `target` / `rel`                           | `<a target>` / `<a rel>`                       | `safeLinkTarget` / `safeLinkRel` | per-attribute `renderHTML` in `SafeLink`            |
| `link` `title`                                    | `<a title>`                                    | type test                        | none — `renderMarkdown` coerces it, so it is inert  |
| `tableCell` / `tableHeader` `colwidth`            | `style` attribute on `<table>` and `<col>`     | `isSafeColwidth`                 | `safeTable` / `safeTableCell`                       |
| `tableCell` / `tableHeader` `colspan` / `rowspan` | `TableView.updateColumns` (`<col>` per column) | `isSafeTableSpan`                | `safeTable` for `<colgroup>`; `TableView`: **none** |

`codeBlock.language`, `colwidth` and the spans have more than one sink; see below and
[editor-stored-documents.md](editor-stored-documents.md#colspan-is-a-work-bound-and-no-renderhtml-can-reach-it).

### `TEXT_ALIGNMENTS` is exported because the render path needs it too

`@tiptap/extension-text-align` declares `textAlign` as a GLOBAL attribute whose `renderHTML`
interpolates the stored value into a `style` string without consulting an allowlist, unlike its own
`parseHTML`. The client mount runs no audit, so `text-styling.ts` re-derives from the same set
(`safeTextAlign`).

### `codeBlock.language` has three sinks

`language` reaches a `class` attribute and a markdown fence delimiter, and `@tiptap` declares it
with no `validate`. A space splits the class list (`.ed-panel` is an unscoped `position: fixed`
selector, so `"x ed-panel"` renders an overlay); a newline closes the fence. The allowlist is of
SHAPE (`SAFE_CODE_LANGUAGE_RE`), not of catalogue entries, so a language this build does not bundle
still loads.

| Sink                             | Path                                    | Reachable from the node view? |
| -------------------------------- | --------------------------------------- | ----------------------------- |
| node view's `code.className`     | `code-block-view.svelte.ts`             | yes                           |
| `renderHTML`'s `class`           | client extension **and** `generateHTML` | **no**                        |
| `renderMarkdown`'s ` ``` ` fence | `getMarkdown()` (`.md` export)          | **no**                        |

So the gate is `withGatedCodeLanguage` in `code-block-language.ts`, wrapping `renderHTML` and
`renderMarkdown` of both the client and the server extension. It is its own module because
`extensions.ts` cannot import `code-block-highlight.ts` without pulling every grammar into the
export path. A rejected value becomes `''`, which all three sinks read as "no language".

### The cell `align` gate

`safeTableCell` cannot read `attrs.align`, because it is never present:
`@tiptap/extension-table` renders `align` as `{ style: 'text-align: …' }` and
ProseMirror runs every attribute through its own `renderHTML` BEFORE the node's
`renderHTML` sees `HTMLAttributes`. So `align` is always `undefined`, and an
allow-list tested against `attrs.align` can never match anything — **a gate whose
allow-list cannot match is indistinguishable from a gate with no allow-list, and
only a test that asserts a SAFE value passing can tell them apart.**

`safeTableCell` therefore reads the value back out of the rendered `style` and re-derives it from
the set. Its tests assert that `center`, `right` and `left` survive on `td` and `th`, and that a
smuggled declaration or a non-member leaves no `style`. The store and the renderer must agree, or
the store would refuse a page the renderer draws.

## The link mark: five attributes and two ends of a pipe

**`SafeLink` sets `openOnClick: false`.** Upstream turns `"whenNotEditable"` into
`true` while its handler returns early when the view is NOT editable, so that value
opened links only while editing, through a `window.open` with no `noopener`. A
readonly click follows the rendered `<a>`; editing uses the bubble's Open action
(`openInNewTab`). `safe-link.dom.test.ts` asserts the behaviour, not only the option.

The link mark declares `href`, `target`, `rel`, `class` and `title`, **none with `validate`**, so
each is copied into the rendered `<a>`. `href` is gated in `SafeLink#isAllowedUri`; the others are
audited and re-gated at the render end. A stored `class: "ed-panel"` would plant a full-screen
overlay.

The Word export does not run the store gate, whose image arm refuses the `data:` URLs the export
itself makes; the writer gates each value where it writes it ([editor-docx.md](editor-docx.md)).

`mergeAttributes` gives the STORED attribute priority over `options.HTMLAttributes`, so a stored
`{"target":"_blank","rel":"opener"}` would restore `window.opener`.

**A shape test cannot fix `class`**: a well-formed token can still name one of the module's own
selectors. So the two ends ask different questions:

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

`target` and `rel` are validated **together**: a `_blank` link whose `rel` does not name `noopener`
is not passed on. `title` gets a type test only.

Both ends resolve an absent `target` to `_blank` through `effectiveLinkTarget`, because the render
gate reads computed attributes, where tiptap has applied its default.

**The render gate REPAIRS a `rel` rather than erasing it.** `mergeAttributes` merges `class` but
OVERWRITES everything else, so returning `null` would not fall back to tiptap's default: it would
drop `rel`, and `noopener` and `noreferrer` with it (older WebKit does not imply `noopener` for
`_blank`). A refused `rel` becomes `SAFE_LINK_REL`, the module's own constant, so that host
configuration cannot become the repair. An absent `rel` is left to tiptap.

`safe-link.dom.test.ts` holds the store's verdict and the render output to each other over every
stored shape.

The render-side gate is a per-attribute `renderHTML` override in `SafeLink`, not
a node-level `renderHTML`: the latter replaces `Link.renderHTML` wholesale, and
that function is where `isAllowedUri` — the href gate — runs. Re-implementing it
would put a second copy of a security decision in the one file whose reason for
existing is that it holds exactly one. A per-attribute override is upstream's
documented extension point and composes with it.
