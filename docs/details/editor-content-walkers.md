# Editor content walkers: shape checks and the depth cap

Every function that walks stored JSON has to agree about malformed and very deep input. The audit
itself is in [editor-safe-content.md](editor-safe-content.md).

## The shape check is SHARED

`isContentShape` in `safe-content.ts` is the structural minimum: a string `type`, and `content`,
`attrs` and `marks` of the right kind when present, **with every `marks` ENTRY a record**. The
audit, the importer's schema repair and the exporter's `isContentNode` call it rather than restating
it, so `marks: [null]` or `content: "x"` gets one answer. A checker that omits a line lets the input
through to ProseMirror, which throws from outside any module's error handling.

## The audit gates attribute TYPE, not just its value

`String(value)` before a check audits a different value from the one the renderer receives, and
tiptap's `isAllowedUri` throws on a non-string `href`. So each string rule tests the type first
(`text(...)`), and a mount never fails on a stored `href: 12345`.

**Absence is not malformation.** A rule applies only to a value that is not `null`. tiptap declares
`href: { default: null }`, so a bare `toggleLink()` produces exactly that; rejecting it would let
the editor create content its own audit refuses. Every consumer handles an absent href.

## The depth cap

**Every walker that reads stored content is depth-capped** by one number,
`MAX_CONTENT_WALK_DEPTH` in `safe-content.ts`.

**The audit REJECTS past the cap**: what it cannot inspect it cannot vouch for. The importer throws
at the same depth and the exporter truncates. `clampTableSpans`, a repair, has no cap. Upstream caps
nothing (`Node.fromJSON` accepts any depth), and the walkers recurse themselves because
`doc.descendants` reports no depth.

**A hand-counted cap is wrong whenever nodes can nest in themselves.** `blockquote` and `listItem`
do, so a code block in a sub-list is already at depth 5. `holdsCodeBlock` uses the shared cap; a
smaller one would leave nested code blocks without their grammar. Its tests nest the same
containers inside themselves, for a document and for a transaction's slice: a test that lists each
legal parent once repeats the reasoning it should check.

**The exporter's shape check accepts past the cap**, so that the truncation in
`sanitizeExportImages` applies rather than the export failing. `inlineLocalExportImages` needs no
cap, since it runs after it.

**Breadth, not depth, is what makes a payload expensive.** `hasTextPayload` (`mount-paste.ts`) reads
the root's `textContent` once, which covers the whole tree, and `mount-editor.dom.test.ts` pins the
count.
