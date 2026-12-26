# Editor server side: the schema normalization and the `.docx` pair

`server/to-json.ts` normalizes a parser's JSON to the editor's schema, and
`server/word/*` is the `.docx` import/export pair. This is the server half of
three documents — the URL half is
[editor-urls-and-content.md](editor-urls-and-content.md), and the stored-content
half is [editor-safe-content.md](editor-safe-content.md).

## `server/to-json.ts` normalizes the parser's JSON to the schema

The repair is `normaliseForSchema` in `schema-repair.ts`, shared with the paste conversion
([editor-markdown.md](editor-markdown.md#pasting-markdown)). It imports tiptap for types only,
so the client can load it without the tiptap graph. The one difference between the callers is
`keep`: a paste passes `link`, which then wins over a mark that excludes it.

`@tiptap/markdown` builds JSON directly and never runs ProseMirror's content
expressions or a mark's `excludes` on its own output, so it emits documents the
editor's own schema rejects for entirely ordinary markdown — a block `image`
inside a `paragraph`/`heading` (WordPress's `text\n![img](url)` with no blank
line), or `{bold, code}` / `{bold, bold}` on one text run. Each of those shapes
makes the validator refuse a document a real post produced, with
`Imported markdown produced invalid editor content`. So the repair
hoists a child the parent cannot contain out to a sibling, drops a text block
the hoist emptied, and resolves a mark set — each rule read from the schema
(`NodeType.checkContent`, the mark spec's `excludes`, and a parent-child match
taken against the minimal content the repair itself builds), none from a list of
known node or mark names.

It also narrows a `codeBlock.language` to the fence's first word, or to none. A
documentation site's `js {1,3}` or `js title="a.js"` would otherwise fail the
`hasSafeContentAttributes` check at the end and refuse the whole file over a label.

Two details worth carrying:

- **ProseMirror has no primitive that repairs a mark set.** `Mark.setFrom` (the
  one its own text-node constructor uses) only sorts and then lets `check()`
  throw, and `Mark.addToSet` asks only whether the ADDED mark excludes the
  present ones, so `{code, bold}` survives while `{bold, code}` collapses.
- **The repair is a no-op on already-valid content**, which is subtler than it
  looks: both the mark repair and the refill rebuild nodes, and rebuilding fills
  in each type's DEFAULT attrs, so a valid `[link]` comes back with
  `class: null, rel, target` and an image with `width`/`height`. The two
  comparisons are deliberately different — a mark set is compared by TYPE SHAPE
  (a valid set is returned untouched) and the refill by whether the schema
  **inserted** a prefix (`childCount` grew) — and a list item's own required
  `paragraph` is a THIRD failure class.

**The shape gate is the first line, and it runs before the repair touches the
node.** `node.content` is dereferenced in the `for…of` inside
`normaliseForSchema`, so a third-party parser emitting
`{"type":"paragraph","content":42}` throws a raw
`TypeError: n.content is not iterable` — from inside the repair, ahead of the
`hasSafeContentAttributes` call that opens with `if (!isContentShape(node))`, and
outside the `try` in `markdownToPageContent` that exists to convert third-party
parse faults into this module's own dialect. `isContentShape` is imported from
`safe-content.ts` rather than re-spelled here for the reason its own docstring
gives: the audit's guard and this one must be the same answer.

## Nesting depth is bounded on BOTH walkers, and the number is shared

Two things are uncapped by the byte cap, and it covers neither:

- **`marked` is a recursive-descent lexer.** `'>'.repeat(3114)` — **3,119 bytes,
  ~3,300x under `MAX_MARKDOWN_BYTES`** — overflows the stack inside
  `marked.lexer` with a raw `RangeError`. Measured against the pinned
  `marked@17.0.6`. `markdownToPageContent` wraps `manager.parse` and re-throws in
  this module's own import-failure dialect with the original as `cause`, because
  a `RangeError` is not one of its failures and an unclassified throw is
  invisible at the two call sites: the WordPress importer catches per-post and
  logs, the `.docx` route returns a 400, and neither can say why.
- **`normaliseForSchema` takes a depth parameter**, like every other walker in
  the module family, and throws past `MAX_CONTENT_WALK_DEPTH` — **imported from
  `safe-content.ts`, not re-declared**, because it reads the same untrusted shape
  as that module's three and a second number is a second answer to one question.

The check runs BEFORE the recursion in both, which is the whole point: a cap
enforced on the way back out has already paid for the stack overflow it was
meant to prevent. And `marked` trips first (depth ~3,114 vs the walker's ~3,281),
so a cap on the walker alone is never reached by this input.

The DOCX exporter shares the same number for a deliberately _different_ past-cap
policy: it truncates the subtree so the export degrades instead of vanishing.
Both policies use the same `depth > cap` comparison, so "deeper than the cap"
means one thing across every walker in the module. See
[editor-safe-content.md](editor-safe-content.md) for the depth cap's own
contract.

**Past the cap the exporter's shape check must ACCEPT the remainder, and returning
`false` is the whole bug.** `isContentNode` is a shape check, so a `false` there is
not a local degradation — `safeParseContent` turns it into `emptyDoc()`, which makes
the truncation arms in `sanitizeExportImages` / `inlineLocalExportImages`
unreachable for the one case they exist for. A document nested 99 blockquotes deep
then exports as a valid, 200-OK, completely empty `.docx`, and a 500 on the export
route is the one response this module does not choose.

**The structural lines are the SHARED shape check, and they are SHARED rather than
restated.** `isContentShape` in `safe-content.ts` answers the same question, and
the exporter CALLS it. The `marks` ENTRIES are part of that check: a stored document
carrying `marks: [null]` would otherwise pass this gate and then throw
`RangeError: Invalid input for Mark.fromJSON` inside ProseMirror, uncaught, on a
route whose own contract is "every degradation on this path is a repair". Two
walkers over one JSON therefore cannot disagree about the same malformed input.

## The docx entry count is rejected from the TRAILER, before anything parses

`MAX_DOCX_ENTRIES` is enforced by `assertDocxArchiveSize`, which is the thorough
guard — it re-counts through `internalStream`, so a lying header cannot slip
past. But it runs on `Object.values(archive.files)`, i.e. AFTER `JSZip.loadAsync`
has walked the central directory and allocated a `ZipEntry` per record. The
guard is real and the ordering defeats it: a STORE-only archive needs 46 bytes
of central-directory record plus a one-character name per entry, so ~1.15 M
entries fit inside the 50 MB `MAX_DOCX_BYTES`. Measured on the real `loadAsync`:
200 000 entries in a 16.3 MB zip cost 678 ms and **+244 MB of heap**, which
extrapolates to ~1.3 GB for one request before any module guard runs.

`assertDocxEntryCountFromTrailer` reads the End-Of-Central-Directory record —
the last 22 bytes, entry count at offset 10 — before the parse. Three
`readUInt16LE` calls and no allocation. **The zip64 branch is not optional:** a
writer that exceeds either 16-bit field stores `0xFFFF` there and puts the real
count in the zip64 EOCD64 record, which the locator immediately before the EOCD
points at. Reading the saturated value as a count would accept an archive of
exactly 65 535 entries, so the safe reading of a saturated field is "ask the
64-bit record" and the safe reading of a MISSING zip64 record is to reject. The
count is read as a `BigInt`, because it can exceed `Number.MAX_SAFE_INTEGER` and
a lossy read is exactly the kind of value this pass must not act on.

The EOCD is not at `length - 22`, either. APPNOTE 4.3.16 allows an archive
COMMENT of up to 65535 bytes AFTER the EOCD, so a perfectly valid .docx that
carries one puts its final 22 bytes inside that comment. The signature check
then fails and the guard throws the module's own "your file is not a ZIP"
message, blaming the user's file for the offset assumption. `findEocdOffset` does
the backward scan instead, over the only window a legal EOCD can occupy, and a
signature match alone is not accepted: the record's own comment-length field
must account exactly for the rest of the buffer, which is what stops a
`PK\x05\x06` inside entry data from being read as the trailer.

`assertDocxArchiveSize` stays as the post-parse backstop: this reads what the
trailer CLAIMS.

## Word import and export

`server/word/*` has no barrel by intent (server code must never leak into the
client barrel). **The WebLARS uploads mount is one value in one file,
`server/word/uploads.ts`, and the two Word paths have to agree on it**:
`convert.ts` _writes_ images there and `export.ts` _reads_ them back for
embedding. Two literals — `'/uploads'` and `resolve('static/uploads')` — would
be a second answer to one question. The failure is a valid, 200-OK `.docx` with
every image missing, so no behavioural assertion could see it.

Both paths take the pair as injectable parameters (`uploadsDir` / `uploadsBase`),
and both must be given the SAME pair. The exporter used to derive its prefix from
`DEFAULT_UPLOADS_BASE` alone, so a host that injected a custom `uploadsBase` got
`exportImageName` returning `null` for every `src` and `sanitizeExportImages`
blanking the rest, with nothing thrown. `pageContentToDocx` now takes
`uploadsBase` and derives through `uploadsPrefix`.

`LOCAL_UPLOAD_PREFIX` is DERIVED from `DEFAULT_UPLOADS_BASE` rather than spelled,
because the trailing separator is the half that drifts. `uploadsPrefix(base)`
normalises trailing slashes and is the ONE rule both sides use: the importer
builds `${uploadsPrefix(uploadsBase)}${name}` and the exporter tests
`src.startsWith(prefix)`, so a base written `/uploads/` cannot produce `//name`
on one side and a prefix that never matches on the other. It is a `server/` file
rather than `constants.ts` because `resolve()` would drag `node:path` into the
client graph, and `server/` has no barrel so it needs no export-line change.
`server/word/uploads.test.ts` fences both halves textually — the literal and the
import — and covers the trailing-slash normalisation.

The `.docx` import rejects oversized inputs, preflights ZIP expansion, caps
images and content, and skips unsupported images rather than embedding data-URI
fallbacks. The export strips remote image sources, embeds bounded local uploads,
and falls back to an empty document for malformed trees. **That fallback is
scoped, and the scoping is the point:** the renderer (`docToHtml`) catches
NOTHING, so a failed chunk load for `@tiptap/html` or for
`createExportExtensions()`'s dynamic imports rejects to the route (a 500)
rather than quietly returning a valid, empty-looking `.docx` with a 200. The one
catch that remains is around `html-to-docx` and names the single failure it
covers — a body with no element to convert, which the caller already handles
structurally with `html || '<p></p>'`. Every other throw rejects to the route.

Import and export share one `createServerExtensions()` factory (two named
aliases) so the server schema cannot drift between the two paths. The import
extension set includes the styling delta (color/highlight/align are preserved,
not stripped); the export set uses plain `CodeBlock` (same `language` attr as the
client's highlight block, so code round-trips without server grammars) — with
the render-side `withGatedCodeLanguage` wrapper applied to it, so the export
path is gated on the same predicate the client mount is.

There is no rewiring seam behind the `export` keywords on the budget constants
and the two archive guards in `convert.ts` (nor `MAX_MARKDOWN_BYTES` /
`MAX_DOCX_EXPORT_BYTES`): those are for the importing ROUTE and for the tests.
That is a deliberate trade, not untidy surface — the tests assert the caps as
boundary values (`cap + 1`) and cross-check them against each other, which they
cannot do without reading the numbers from the source, so de-exporting would only
move the magic numbers into the test. Each site says so.

`MAX_MARKDOWN_BYTES` and the .docx converter's `MAX_DOCX_CONTENT_BYTES` both
alias one `MAX_IMPORT_CONTENT_BYTES`, which is what keeps two import routes
quoting the same number. Every oversize sentence — image, markdown, .docx — is
built by the shared `oversizeMessage()` in `constants.ts` (the cap is passed, not
read, so a message can never quote a different number than the guard it sits
behind).

**The export path runs the RENDER-side gates and deliberately not the STORE
gate.** `hasSafeContentAttributes` is the store's arm and its image arm refuses
`data:`, while the export path's own output IS `data:` URLs — so auditing after
the walkers would reject that function's own product, and auditing before them
would turn "always produce a file" into a 500 for documents saved before the
arms existed. The gates that DO run there are the shared `createExportExtensions`
re-gates — the same ones the importer's renderer uses, on the same document
shape, for the same reason.

**Those re-gates run because `createExportExtensions` IS `createImportExtensions`.**
`generateHTML` walks the same extension set the client editor renders with, so
`SafeLink`'s `isAllowedUri` plus its per-attribute `renderHTML` arms (`href`,
`target`, `rel`, `class`), `safeColor` on a `textStyle`/`highlight`,
`safeTableCell`'s re-derivation from `TABLE_ALIGNMENTS`, the `TEXT_ALIGNMENTS`
filter on `textAlign` and `withGatedCodeLanguage` all execute here exactly as they
do on a reader's mount. Only `sanitizeExportImages`'s image-`src` allowlist is
this path's own, and it is narrower than the render gate by design.

**The table span is CLAMPED on this path, not only gated at render.**
`MAX_TABLE_SPAN` bounds
`@tiptap/extension-table`'s `TableView.updateColumns` on the client, and
`html-to-docx` is the same shape on this path: measured against the pinned
converter, a cell's span drives its per-column table work LINEARLY (2 → 21 kB,
20 000 → 681 kB), so `colspan: 5000000` — eight digits of stored JSON — asks for a
~170 MB package. `clampTableSpans` is the SAME repair the editor mount applies, so
this is one predicate answering one question at two ends of the pipe. See
[editor-safe-content.md](editor-safe-content.md) for the sink table and the
`colspan` work bound.
