# Editor paste, drop and clipboard

What comes in by paste or drop and what goes out by copy. Uploading is in
[editor-upload.md](editor-upload.md).

## Paste and drop

**Pasted text is not turned into formatting.** `enablePasteRules` names `link` alone. tiptap's
mark paste rules read Markdown delimiters and DELETE them, so `__init__` arrived as a bold
"init" and `2 * 3 * 4` lost its asterisks. Input rules are untouched: typing `**bold**` still
formats. A paste that looks like Markdown can be converted on request
([editor-markdown.md](editor-markdown.md#pasting-markdown)).

`takeImagePayload` is the whole clipboard contract for **both** `handlePaste` and `handleDrop`, so
the mixed-payload rule cannot differ between them.

**Mixed paste/drop (images + text) queues the upload yet lets the text insert instead of
swallowing it.** The event SET stays per-handler (drop also short-circuits on tiptap's `moved`, an
intra-document drag); the rule does not.

**The payload is read ONCE, on the ROOT, and the read is `textContent`**, which covers the whole
subtree. A per-node walk would add nothing, and a depth cap guards the wrong axis, since breadth is
the cheap way to make a payload expensive.

**The regex branch is the fallback** for a `DOMParser` that is missing or throws: strip `<img>` and
the remaining tags and test for a non-whitespace character.

**A payload that cannot be READ answers "has text", and that direction is the one that
KEEPS data.** `takeImagePayload` returns `!hasTextPayload(data)`, so "no text" makes a mixed
image+text paste look like images-only: the default paste is suppressed and the text the user
pasted is dropped. The opposite answer lets the default paste run, so the browser inserts what
it can and nothing is lost. The reads are recoverable-by-design (a browser that refuses to
hand over `text/html`), so the catch earns a DEV breadcrumb rather than a log.

Multi-image paste/drop uploads sequentially under one lock. A payload with no image defers to the
default paste. Non-images that come with images are counted, and the attempt's closing row names
how many were skipped, as an error row. Retry re-sends images only and does not repeat it.

**A dropped file never reaches the browser,** which would open it and leave the page. In the text,
a file that is not an image is consumed with `messages.notAnImage`; on the toolbar and the rest of
the chrome, `dragover` refuses the drop.

**Office's bitmap is ignored when text comes with it.** Word and Excel put a picture of the copied
text on the clipboard, which would upload a duplicate. Only HTML that names Office counts
(`isOfficeHtml`), so other mixed payloads still upload.

**Images left behind are reported.** A pasted `<img>` pointing at a local file, a `data:` URL or a
protocol-relative address is refused by the schema, and `messages.imagesDropped` says how many.

## Cleaning pasted HTML

`paste-cleanup.ts` runs as `transformPastedHTML`, only on markup that names Word (`mso-list`,
`mso-highlight`) or Google Docs (`docs-internal-guid`):

- Word's list paragraphs become nested lists, ordered when the typed marker counts.
- Word's highlighter and a Docs background become highlights. Word shading does not.
- Docs checklists become task lists, ticks included.
- Docs nests one list straight inside another when levels are skipped or a selection starts deep.
  A list with no item above it makes no level, so no empty items appear. The same kind of list
  merges with the one around it; a different kind stays a list of its own, just before. Items
  deeper than those after them therefore paste at the same level.
- Docs' explicit black text colour is removed, so it follows the theme.

`mount-editor.dom.test.ts` covers the whole batch in one attempt, an empty `file.type`, a mixed
payload letting the text insert, and the single `textContent` read on a deep and on a wide payload.

## Clipboard

`copyText` lives in `clipboard.ts`, which is tiptap-free so that the `pure` entry can carry it. It
holds the shadow-root container, the SSR guard, the off-screen `readonly`/`aria-hidden` textarea and
the `execCommand` result check, so there is one copy helper.

**Every call site in the editor passes a container** (`editorMount(editor)`, or `mount ??
document.body`), since the body fallback would sit outside a shadow root.

`execCommand`'s result is checked, so a refused copy resolves `false` rather than reporting
success. The flash that follows is in
[editor-bubbles-actions.md](editor-bubbles-actions.md#the-copy-flash-statecopy-flashsveltets).

**The fallback steals focus, so the copy captures it and puts it back.** `select()` moves
`activeElement` onto the transient field, and removing the field drops focus to `<body>`, so the
caret the user was editing with would be gone until they click back in. The capture is COMPOSED
(`composedActiveElement`), not `document.activeElement`: inside a shadow root the ambient read is
the shadow HOST, so the raw read would capture the host as "previous" and the `finally` would
restore focus to it. `dom.ts` imports nothing, so taking the seam keeps
`clipboard.ts` tiptap-free and DOM-free at import time.

## The copy flash

`state/copy-flash.svelte.ts` owns the WINDOW a copy confirmation is shown for, and
[editor-bubbles-actions.md](editor-bubbles-actions.md#the-copy-flash-statecopy-flashsveltets) owns the payload
and the ownership test. The window is a `createTimeout` handle, so `destroy()` latches it
permanently: a flash armed by a copy that resolves after teardown must not write back into a dead
component.

**The store owns its OWN latch, because the timer's latch is not enough on its own.**
`timer.destroy()` refuses to arm again, but `flash()` writes the live envelope BEFORE it arms the
timer — so without the store's latch a post-teardown flash would leave the store reporting a
confirmation with no window behind it: the "reported live, retired forever" shape rather than a
silent one. The latch is what makes `destroy()` close the whole store rather than just its timer.

**Re-flashing REPLACES rather than stacks.** The second value's retirement is the one the user
waits out, so two independent windows would let the first expire and retire the second, and the
confirmation would vanish early.

The envelope is `$state.raw`: it is replaced wholesale and never field-written, so a proxy would
cost a `get` trap per read for nothing.

`clear()` and `value` have no caller; see
[editor-bubbles-actions.md](editor-bubbles-actions.md#the-copy-flash-statecopy-flashsveltets), which
also owns the payload and the ownership test.
