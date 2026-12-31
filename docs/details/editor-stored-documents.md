# Editor stored documents: table spans, refused documents and pasted slices

The attribute audit is in [editor-safe-content.md](editor-safe-content.md).

## `colspan` is a WORK bound, and no `renderHTML` can reach it

`tableCell`/`tableHeader` declare `colspan`, `rowspan` and `colwidth` with no usable `validate`
(upstream's `colwidth` one refuses a `null` width, which stored documents may hold, so
`safeTableCell` removes it). **`TableView.updateColumns` loops `colspan` times creating `<col>`
elements**, reading `node.attrs` directly, on every render. A stored `{"colspan": 5000000}` is a
few bytes of JSON and millions of nodes on every reader's mount.

Three gates, because the sinks differ:

| Gate                         | Where                                                           | Covers                                                                      |
| ---------------------------- | --------------------------------------------------------------- | --------------------------------------------------------------------------- |
| `MAX_TABLE_SPAN` in the walk | the store — 3 KB routes, importer                               | nothing new can be STORED                                                   |
| `clampTableSpans`            | `stored-document.ts`'s ingest, `server/word/export.ts`'s export | the first paint, `setValue`, pre-audit documents, and the DOCX export       |
| `safeTable`, `safeTableCell` | `safe-nodes.ts`                                                 | `renderHTML`: `getHTML()`, a host's `generateHTML`, a paste past the others |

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

**A sink no `renderHTML` can reach has to be gated on the INGEST path.** `appendTransaction` fires
only on a transaction, and the constructor's content is not one, so a plugin would miss the first
paint. `parseStored` (`stored-document.ts`) is the single ingest point for `new Editor()` and
`setValue`.

It **clamps** rather than rejects: an absurd span should cost that cell its span, not the page. A
non-numeric span becomes `1`, not the ceiling, since a string can coerce to a big number.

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
([editor-focus.md §Removing a focused editor](editor-focus.md#removing-a-focused-editor)).
The toolbar and table handles go, as in readonly. The next `setValue` that loads (`''` included)
unlocks.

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
refuse. It renders with `createContentExtensions`, whose `renderHTML` drops unsafe values. It is in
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
