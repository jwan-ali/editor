# Editor upload: policy, placement and gates

`state/upload.svelte.ts` owns the one attempt an editor may have under way and its UI state, and
`state/upload-status.svelte.ts` the status row's message, fade and holds; `upload.ts` is the portable
transport, `upload-picker.ts` the file dialog, `upload-insert.ts` the upload with its insertion and
`image-alt.ts` the alt text's one rule; `clipboard.ts` is the copy helper; `state/copy-flash.svelte.ts`
owns the copy confirmation's window. Every
upload surface — toolbar picker, paste, drop, slash palette — goes through the same policy.

The status row and the store are in [editor-upload-status.md](editor-upload-status.md), transports
and progress in [editor-upload-transport.md](editor-upload-transport.md), paste, drop and copy in
[editor-clipboard.md](editor-clipboard.md).

## The single-upload policy

All upload surfaces share one policy (`messages.uploadInFlight`): a second upload while one
is in flight reports ("already uploading") instead of racing the caret. The attempt lasts
across toolbar, paste/drop and the slash pick+upload.

**Image upload has no portable default.** With neither `uploadImage` nor `uploadUrl`,
`Editor.svelte` derives `canUploadImage` as `false`: the toolbar leaves its Image button out, the
slash menu leaves its Image row out (read per keystroke, like the host's commands), and a pasted
or dropped image gets `messages.uploadNotConfigured` in the status row without being queued, so
there is nothing to Retry. The developer's sentence (`UPLOAD_NOT_CONFIGURED_HINT`) goes to the DEV
console. `uploadImageFile`, called directly with an empty URL, answers the same way.

**A paste or drop is one attempt for the whole batch**, so one paste of N images inserts all
N sequentially instead of consuming only the first.

**There is one record of the attempt**, `{ controller, phase }` in the store, and `phase` is
`"pick"` while the native dialog is open. A second record could drift and pin the spinner. Each
editor has its own store, so two editors do not wait for each other.

**The mount wiring takes the store itself** (`uploads` in `mount-deps.ts`), so paste, drop, the
slash palette and `EditorHandle.insertImage` all call the methods the toolbar does.

**The slash palette has no upload path of its own.** `mount-editor.ts` hands the store's
`pickImage` to the extension as an option, so `/image` gets the same attempt, transport,
progress, Cancel and Retry as the toolbar. The command passes `beforeUpload`, which deletes the
`/query` text once a file is chosen; a cancelled dialog leaves it, and `false` drops the file.
The popup's `uploading` field reads the store's `busy`, so a menu opened mid-upload shows the
spinner instead of a live Image row, and loses it when the upload ends.

## Where the image lands

`insert-anchor.ts` owns this, for every surface. The anchor is taken before the upload's first
`await` and mapped through every transaction, so an upload the user keeps typing through does not
land at a stale offset: inside the wrong paragraph, or past the end, where `insertContentAt`
throws and gets reported as a misleading `messages.imageInsertFailed`. A registration failure on a real
editor would leave the offset unmapped, so it DEV-warns; editor doubles without event APIs are
the one benign case.

The insert never selects the image (`updateSelection: false`). A selected image is replaced by
the next keystroke, and moving the selection would pull the caret away from whatever the user is
typing by then. What happens to the caret depends on whether it has moved:

- **Moved** (or a range or node was selected when the upload began): the selection is left alone.
- **Still at the anchor**: it goes to the line after the image. That is the text the image split
  off, or an empty paragraph, added when there is none. Text below is never typed into.

Chrome needs one more step. When a block lands above the paragraph holding the caret and
ProseMirror reuses that paragraph's element, the reported selection is right but the next
keystroke goes to the old spot. `reseat-caret.ts` collapses the native selection onto itself
after any change that leaves the caret at the start of a block under an image or a divider,
skipped during an IME composition. happy-dom cannot show this; check it in a browser.

A **drop** anchors at the pointer instead of the caret (`posAtCoords`), so the caret stays where
it was. The status row's Retry inserts at the caret.

The added paragraph is part of the same transaction, so one undo removes both. A container that
cannot take a paragraph there keeps the selection as ProseMirror mapped it.

**Each image is its own undo step.** History groups edits made close together, so the anchor closes
the group before and after the insert with empty transactions. `closeHistory` is imported
dynamically to stay off the eager barrel, and `uploadAndInsertImageAt` awaits `anchor.ready`.

A batch shares ONE anchor, which advances past each image it inserts. Reading the selection per
file would put each image where the previous one left the caret.

## `setValue` during an upload

The upload belongs to the document being replaced, so `setValue` abandons it before loading:
`abandonUploads()` aborts the store's attempt (the native picker included), drops the failed set
behind Retry, and reports a cancel if a transfer was running.

A file the host passes to `EditorHandle.insertImage` is one of the store's own uploads, so this
covers it too. While `setValue` runs, the handle refuses new ones: see
[editor-public-surface.md](editor-public-surface.md#editorprops-and-editorhandle).

## The picker (`pickImageFile`)

`pickImageFile(accept, container, signal?)` mounts its transient input under an explicit mount
when the page runs inside a shadow root. The
transient input is `pointer-events: none` and off-screen, so it is never hit-tested at all — which
is the load-bearing part, because a box at (0,0) would otherwise swallow the first click on the
page. Its top-layer `z-index` is therefore NOT there to beat a host overlay on hit-testing; it is
cheap insurance on a node that lives a few hundred milliseconds, for the `click()`-activation path
and forced-colors rendering. It cannot be a token because it is a literal in `upload-picker.ts`, and
that is the one place a `--ed-z-*` token does not reach.

The input is off-screen and transparent rather than `display: none`, because iOS Safari and some
webviews refuse a programmatic `click()` on a non-rendered field — the same reason the clipboard
fallback textarea is off-screen rather than hidden.

The optional abort `signal` settles a pending pick as `null` — the upload state holds one per pick
and aborts it in `destroy()`, so unmounting with the native dialog open releases the input +
listeners instead of waiting out the ceiling timer.

**A second toolbar press while the native dialog is still open reports**
(`messages.pickerOpen` — the first dialog stays alive; aborting it would swallow the user's
eventual selection). That guard is only reachable because `imageUploading` excludes the pick
phase.

**Settlement is ordered, and the order is the picker's contract.** `change` / `cancel` first
(every modern browser); then the focus-grace check, for browsers that fire neither — the picker's
close refocuses the window and, `FOCUS_GRACE_MS` later, an empty `input.files` means the user
backed out; then the fallback timer, which covers a close that fires no event at all; and finally
the absolute ceiling (`PICKER_CEILING_MS`), so a webview that swallows focus cannot pend forever.

**The fallback timer is DEFUSED while the window is blurred, and RE-ARMED on the next focus.**
Chrome keeps timers running behind its own file dialog, so a fixed timer would fire mid-browse and
swallow the user's eventual selection. Blurring therefore pauses the fallback; a close that fires
no event at all settles at the next window focus through the grace path instead. The ceiling stays
armed throughout — it is the only backstop in a focus-swallowing webview.

**The fallback is armed by the CLOSE paths only, never at open.** A webview that swallows `blur`
would keep an open-time timer running, settle `null` mid-browse and remove the input.

**The fallback settles from whatever the input already holds, never from "there is no file yet".**
Settling `null` outright is what cancels a pick mid-browse on a webview that swallows `blur` while
the native dialog is open, and because `settle` removes the input, the user's eventual `change`
then has nothing left to read. The ceiling is the only path that settles `null` with no selection.

**A pick owns its resources for the length of the pick.** One `AbortController` carries the four
short-lived listeners (`blur`, `focus`, `change`, `cancel`), and the timers are `createTimeout`
handles. The caller's `abort` listener is removed by hand.

## `uploadUrl` is the host's to validate

The endpoint is passed straight to the transport. The module's URL gates
(`normalizeUrl`, `isSafeHref`) exist for link hrefs and stored content; they do
not run on a host-supplied endpoint, and the "no baked-in endpoint" default is
about the absence of a portable one rather than about trusting the value. A host
that builds the URL from user input owns that validation.

## The format and size gates

Empty `file.type` is accepted everywhere (picker, paste, drop — the server sniffs; the client MIME
check is UX-only), the size message derives from `MAX_IMAGE_BYTES` via `imageTooLargeMessage`, and
the format gate is the shared allow-list `SAFE_IMAGE_MIME_RE` from `safe-content.ts` — not a local
deny-list. SVG is the one format with its own message, `messages.svgNotSupported`, because inline
SVG can carry scripts and the pipeline serves files without sanitization; every other `image/*`
outside the allow-list (GIF, BMP, AVIF, TIFF, HEIC) gets `messages.unsupportedImage` before any
POST, instead of being uploaded and coming back as a generic 415.

**Both gates live in `uploadRefusalFor`, ABOVE the transport split, so they cover a host's
`uploadImage` too**, which `Editor.svelte` prefers over the built-in uploader. Validating the result
URL is no substitute: the request is what costs the host bandwidth, storage and quota.
`upload.dom.test.ts` fences over-size refused, outside the allow-list refused, a png passed and an
empty MIME left to the server. A host needing another ceiling sets it in its own transport.

The inserted alt text is the sanitized file name (`altFromFileName`: extension stripped, truncated
to `MAX_ALT_LENGTH`) and remains editable from the image context menu.
**Every write path clamps the alt text** through `image-alt.ts#clampImageAlt`, `ImageForm` included.
It counts code points, so no surrogate pair is split; the field's `maxlength` counts UTF-16 units
and is only the typing-side limit. Custom upload results are validated, returned URLs are checked
before insertion, and focus is not stolen when the user has moved elsewhere.

**The URL gate is `isFetchableImageUrl`, not the link gate `isSafeHref`**, at all three sites. The
link gate admits `#fragment`, which as an image `src` re-requests the current page, and the stored
content gates would then strip and refuse it. Protocol-relative URLs are excluded too, since a
silent subresource fetch hands the reader's IP and Referer to a third party. See
[editor-urls-and-content.md](editor-urls-and-content.md#three-href-gates-read-as-a-family).
