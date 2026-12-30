# Editor upload, clipboard and paste

`upload-lock.ts` owns the per-editor lease; `state/upload.svelte.ts` owns the UI state
machine; `upload.ts` is the portable transport; `clipboard.ts` is the copy helper;
`state/copy-flash.svelte.ts` owns the copy confirmation's window. Every
upload surface — toolbar picker, paste, drop, slash palette — goes through the same policy.

## The single-upload policy

All upload surfaces share one policy (`UPLOAD_IN_FLIGHT_MESSAGE`): a second upload while one
is in flight reports ("already uploading") instead of racing the caret. The lease is held
across toolbar, paste/drop and the slash pick+upload.

**Image upload has no portable default.** With neither `uploadImage` nor `uploadUrl`,
`Editor.svelte` derives `canUploadImage` as `false`: the toolbar leaves its Image button out, the
slash menu leaves its Image row out (read per keystroke, like the host's commands), and a pasted
or dropped image gets `UPLOAD_NOT_CONFIGURED_MESSAGE` in the status row without being queued, so
there is nothing to Retry. The developer's sentence (`UPLOAD_NOT_CONFIGURED_HINT`) goes to the DEV
console. `uploadImageFile`, called directly with an empty URL, answers the same way.

**Paste/drop batches hold the lock for the whole batch**, so one paste of N images inserts all
N sequentially instead of consuming only the first.

The lease bookkeeping is ONE `SvelteMap<AbortController, Editor>`, not a Set plus a parallel
Map: a Set and a Map written and cleared in lockstep leave the pairing unenforced, and a drift
there is exactly the "spinner pinned true for the editor's lifetime" state the single-upload
policy exists to prevent.

**The slash palette has no upload path of its own.** `mount-editor.ts` registers the store's
`pickImage` as the editor's `setSlashImageHandler`, so `/image` gets the same lease, transport,
progress, Cancel and Retry as the toolbar. The command passes `beforeUpload`, which deletes the
`/query` text once a file is chosen; a cancelled dialog leaves it, and `false` drops the file.
The popup's `uploading` field is only its while-open mirror, re-synced in `onStart` so reopening
mid-upload shows the spinner instead of a live Image row.

## Where the image lands

`insert-anchor.ts` owns this, for every surface. The anchor is taken before the upload's first
`await` and mapped through every transaction, so an upload the user keeps typing through does not
land at a stale offset: inside the wrong paragraph, or past the end, where `insertContentAt`
throws and gets reported as a misleading `IMAGE_INSERT_FAILED`. A registration failure on a real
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

**Each image is its own undo step.** History groups edits made close together, so an upload that
landed just after typing was undone together with the text. The anchor closes the history group
before and after the insert, with empty transactions. `closeHistory` is imported dynamically to
stay off the eager barrel, and `uploadAndInsertImageAt` awaits `anchor.ready` for it.

A batch shares ONE anchor, which advances past each image it inserts. Reading the selection per
file would put each image where the previous one left the caret.

## `setValue` during an upload

The upload belongs to the document being replaced, so `setValue` abandons it before loading:
`abandonUploads()` aborts the store's leases (the native picker included), drops the failed set
behind Retry, and reports a cancel if a transfer was running.

A file the host passes to `EditorHandle.insertImage` is one of the store's own uploads, so this
covers it too. While `setValue` runs, the handle refuses new ones: see
[editor-public-surface.md](editor-public-surface.md#editorprops-and-editorhandle).

## `state/upload.svelte.ts`

**Leaving edit mode (`readonly` or `disabled`) abandons uploads**, as `setValue` does.

**The host hears about uploads through `onuploadingchange`,** which mirrors `imageUploading`:
the store reports each change once, and `false` at unmount. `getValue()` lacks the image
until then, so a save made while it is `true` misses it.

**Abandoning reports `false` before the pending `onchange` is delivered,** on unmount, `setValue`
and leaving edit mode. A host that holds its save during an upload would otherwise get that
`onchange` while still holding, and hear `false` after `setValue` had replaced the document. So
the store's `abandonUploads` and `destroy` report it themselves. Other changes go through
`reportUploading`, which `Editor.svelte` runs in an `$effect`, after the caller has finished.

**A file the client gate refuses is not offered for Retry** (`uploadRefusalFor`): too large or
the wrong format will be refused every time.

**A rejected file leaves a pending Retry alone.** When every file of an attempt is refused, no
attempt starts, because starting one clears the failed set. The picker keeps the set too, until
it has a file that passes. Reports from outside an attempt (`showImageStatus`: a refusal, a
non-image drop, the dropped-images notice, another surface) end with `retryPendingMessage` while
Retry is showing, so the button is not read as being about them. An attempt's own result is
written without it.

**`imageUploading` is "a lease is held AND the pick is done", not "a lease is held".** Counting
the `pick` phase makes the toolbar show a spinner and "Uploading image…" for the whole duration of
the OS file dialog while nothing is uploading, and because the button is `disabled={imageUploading}`
that also makes the `PICKER_OPEN_MESSAGE` guard unreachable, so a second press cannot report. The
reactive half is a `picking` flag rather than a read of `getUploadLockPhase`, because that reads a
plain `WeakMap` and so is not a legal `$derived` input. `destroy()` aborts the picker and any
in-flight upload and is what stops a late-resolving upload from re-arming a timer against a dead
component.

**`picking` is DERIVED from `pickAbort`, never paired with it by hand.** `pickAbort` is the one
lease currently in its pick phase, so a companion flag would be a second statement of a fact the
store already holds — and it is only ever correct because `pickImage`'s `if (pickAbort)` guard
means a second pick cannot start, which nothing states. Relax that one guard (to allow two
pickers, or if a host calls `uploadAndInsert` concurrently) and the second pick's `finally` clears
`picking` while the FIRST dialog is still open. The release is therefore conditional on IDENTITY,
and the derivation is what makes the conditional guard correct. `pickAbort` is `$state` for the
same reason: it is an input to a `$derived`, which a plain `let` cannot legally be.

**The focus guard's catch answers `false`, and that is a CHOICE.** `isStatusFocused` reads the
ambient DOM, and a document that broke is the one thing there that can fail. `false` means the row
does not hold focus as far as the caller can tell — the less safe of the two answers, because the
caller clears the row and the row holds Retry/Dismiss, so clearing it under a keyboard user drops
focus to `<body>`. It is chosen because the other two readings are worse: `true` pins the row open
indefinitely when the document is what broke (the "still focused" branch leaves the row standing,
and a broken document never delivers the `focusout` that would resume the fade),
and letting the throw escape the timer's own fired callback has nowhere to report it, so the row
would never clear at all. Recoverable-by-design rather than degrade-forever — the row is a
transient status surface with no state behind it — which is why it earns no log.

**A retryable row DISARMS the fade, and that one statement is the whole verb.** It used to be a
pair — disarm plus a re-arm budget reset — because the fade re-armed itself on a timer while a
keyboard user sat on the row. It no longer does: a held row leaves the timer DISARMED and
`focusout` / `pointerleave` is what resumes it, so "stop fading" and "survive a focus cycle" are
one guarantee instead of two that had to be kept in step. A new retryable branch that forgets to
disarm is a status row that fades out from under its own Retry button; there is no second half to
forget.

**The retryable set has to SURVIVE every status write, and the shared writer is the one that can
delete it.** `showImageStatus` carries the `failedFiles.length > 0` guard that says a pending
retry outranks the fade, and `resumeStatusExpiry` (its sibling, on blur) carries the same one.
The guard is load-bearing because the fired timer ends in `clearImageStatus()`, which clears the
failed set WITH the row: without it, re-arming does not merely shorten a message — 5 s later the
Retry button **and the file behind it** are gone, with nothing said. The case is reachable with no
race, because not every report comes from an upload — a paste fails (retryable row, fade
disarmed), a PDF is then dropped, and its message would retire the first one's Retry. A new message deliberately does NOT clear the failed set:
`clearStaleStatus` (an upload starting) is the thing that owns clearing both, which is the
invariant `markStatusRetryable`'s docstring argues for.

**The status row is ONE `$state.raw` envelope, `{ message, kind } | null`.** It was a `message` and
a `kind` in two `$state` fields, which made "kind present, message absent" representable and made
every writer responsible for both halves. The store's public getters (`imageStatus`,
`imageStatusKind`) still answer the two questions separately, but the kind is now nullable and
three-valued (`'error' | 'success' | 'notice'`): a row can be ABSENT, and a cancel is neither a
failure nor a confirmation. The absent kind is `null`, not a defaulted `'error'` — a consumer that
reads the urgency on its own (`ImageStatusRow`'s alert/polite split) must not be told an empty row
is a failure. Same shape as `state/copy-flash.svelte.ts`.

**`clearStaleStatus`'s tail is deliberately unguarded.** `destroy()` closes the store latch and
THEN calls `clearImageStatus()` → `clearStaleStatus()`, so `markStatusRetryable()` at the top of
that function is already a no-op by the time it runs. Everything below it still executes, which is
what lets teardown empty the row at all — a `latch.guard()` on that tail would leave a destroyed
store reporting a live message. The ordering is a contract, so it is stated at the code, not only
here.

**The row shows for the whole upload, message or not.** The store clears the status when an
attempt starts and writes none until it ends, so `ImageStatusRow` falls back to
`UPLOADING_IMAGE_MESSAGE` while `imageUploading`; gated on `imageStatus` alone, the progress bar
and Cancel were unreachable. That fallback row has no Dismiss. When the upload ends Cancel
leaves the row, and focus that was on it moves to the next button.

**Retiring a message mid-upload takes only the message.** The fade and Dismiss go through
`retireStatusRow`: a refusal can arrive while an attempt runs, and a full clear would reset that
attempt's progress and batch counters under its bar.

**The attempt's fields have ONE reset, `resetAttemptState()`.** The batch's shape (`batchTotal`,
`batchDone`) and the live `progress` are one fact — "what this attempt has done so far" — and they
used to be reset statement-by-statement in `cancelUpload`, `clearStaleStatus`, `acquireUpload` and
`destroy`. Every copy had to remember all three, and forgetting one is silent in the direction
that matters: a stale file count makes a single-file attempt draw a batch bar, and a stale
progress value paints bytes from an upload that already ended. `clearStaleStatus` calls it for the
start-of-attempt case, `cancelUpload` for the cancelled one, and both are inside the unguarded
tail described above.

**`retryUpload` clears on the ARM, never before the attempt, and that is why the rule is about
ORDER.** `uploadAndInsertFiles` has four ways to give up in silence — destroyed, no live editor,
lease refused, empty batch — and only the lease reports anything, about the lock rather than the
retry. The captured array is the last reference to the file, so clearing the row (and the set)
before the attempt drops it on the floor with the Retry button already gone; the attempt clears
the stale row itself, at the start, and only a run that wrote a fresh failed set of its own
leaves one standing.

**No live editor is refused BEFORE the dialog opens, not after.** There is nowhere to insert, so
the pick is a no-op by definition. Falling through with a bare `AbortController` opens
the OS file browser anyway, then drops the chosen file with no status row and no explanation — a
dialog that cannot do anything is worse than a refusal, because it looks like it worked.
`UPLOAD_NOT_CONFIGURED_MESSAGE` would be the wrong report (the host may well have an uploader;
what is missing is the editor), and the shipped toolbar cannot reach
this at all since it is `inert` pre-mount, so it DEV-warns to name the wiring fault rather than
inventing a user-facing string for a path no user can take.

Failures keep the failed files for Retry + Dismiss. A retryable failure disarms the fade and
persists until Retry/Dismiss (Retry re-attempts the whole failed subset, not just the first
file), while transient notices fade once nothing holds them. A HELD row does not fade at all, for
as long as the hold lasts: clearing it would drop focus to `<body>` mid-interaction (WCAG 2.2.1),
and the row is dismissible, so there is nothing a timer buys. There is deliberately no cap — the
timer is simply left disarmed while held, so a focused row cannot churn one either. Success
announces through the same polite status row with success
styling; a new upload clears the stale row at start so the spinner never sits over yesterday's
error.

**Focus moving between the row's OWN buttons does not resume the fade.** `focusout` fires on the
button being LEFT, so a `resumeStatusExpiry` on every one of them re-armed the timer between each
pair of tabs and let the row fade while a keyboard user was still tabbing through
Retry/Cancel/Dismiss. `ImageStatusRow` resumes only when
`relatedTarget` is outside the row: the same read `bubbleFocusLatch` makes, and for the same
reason. Containment is tested with `asNode`, not `instanceof Node`, so a `relatedTarget` from
another document is not mistaken for a departure.

**Focus and hover are two pause REASONS, not one flag.** The row pauses the fade from `focusin`
and from `pointerenter`, but the resume paths were symmetric and blind: a `focusout` while the
pointer was still parked re-armed the timer under the pointer. `pauseStatusExpiry`/
`resumeStatusExpiry` take the reason (`'focus'`/`'pointer'`), the fade re-arms only when no
reason is left, and `clearStaleStatus` empties the set with the row so a reason cannot pin the
NEXT message open. The set is also the CONTAINMENT test: `pointerleave` releases `'pointer'`
even while focus is inside, because the `'focus'` reason already holds the fade — an early
return there left `'pointer'` recorded for good, and the row thereafter never faded.

The set is the ONE predicate, read by every path that could start or skip the fade, not only by
the resume: `showImageStatus` does not arm while a reason is held (for a held row, resuming is
the arming path — arming on a new message started the fade under the pointer that had just asked
it to wait, with no second `pointerenter` left to clear it), and it does not blank the row to
re-announce a repeated sentence while one is held (the blank unmounts the row, and a remounted
row under a still pointer gets no new `pointerenter`, so the hold is lost). `pauseStatusExpiry`
is latch-guarded like every other writer in the store.

**Two couplings this relies on live in `constants.ts`.** The row's root class is
`IMAGE_STATUS_ROW_CLASS` — `isStatusFocused`'s containment test used to hard-code the
stylesheet's `.ed-imgstatus`, so a re-skin that renamed it silently disarmed the focus guard
(the sheet's selectors remain the one literal, fenced by `media-queries.test.ts`). And Retry
requires the row's KIND to be `error`: the kind and the retry set are separate writes, so a host
reporting a confirmation over a pending retry would otherwise show a green row beside a Retry
that re-uploads an older, different file.

`uploadAndInsertFiles` is `try`/`finally` with no `catch`, so every `void` call site attaches one —
a future `throw` in its body must become a status row, not an unhandled rejection. That is what
`fireAndForget` (`state/defer.ts`) exists for, and `defer.dom.test.ts` fences the module-wide
`void promise → .catch(() => {})` rule so a fire-and-forget cannot lose its rejection handler.

## The picker (`pickImageFile`)

`pickImageFile(accept, container, signal?)` mounts its transient input under an explicit mount
when the page runs inside a shadow root. The
transient input is `pointer-events: none` and off-screen, so it is never hit-tested at all — which
is the load-bearing part, because a box at (0,0) would otherwise swallow the first click on the
page. Its top-layer `z-index` is therefore NOT there to beat a host overlay on hit-testing; it is
cheap insurance on a node that lives a few hundred milliseconds, for the `click()`-activation path
and forced-colors rendering. It cannot be a token because it is a literal in `upload.ts`, and
`upload.ts` is the one place a `--ed-z-*` token does not reach.

The input is off-screen and transparent rather than `display: none`, because iOS Safari and some
webviews refuse a programmatic `click()` on a non-rendered field — the same reason the clipboard
fallback textarea is off-screen rather than hidden.

The optional abort `signal` settles a pending pick as `null` — the upload state holds one per pick
and aborts it in `destroy()`, so unmounting with the native dialog open releases the input +
listeners instead of waiting out the ceiling timer.

**A second toolbar press while the native dialog is still open reports**
(`PICKER_OPEN_MESSAGE` — the first dialog stays alive; aborting it would swallow the user's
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

**It is armed by the CLOSE paths only, never at open.** Arming it when the picker opens looks
harmless — the blur handler disarms it in a browser that blurs — but in the webview this whole
section is written for (one that swallows `blur` and never fires it) the timer survived to its
deadline two seconds into the browse, settled `null`, and removed the input: the user's eventual
selection then fired `change` on a detached node with no listener, so the pick was cancelled
silently. The open-time arm was deleted; `onWindowFocus` re-arms the same grace after a genuine
close, and the ceiling remains the backstop for a close that reports nothing at all.

**The fallback settles from whatever the input already holds, never from "there is no file yet".**
Settling `null` outright is what cancels a pick mid-browse on a webview that swallows `blur` while
the native dialog is open, and because `settle` removes the input, the user's eventual `change`
then has nothing left to read. The ceiling is the only path that settles `null` with no selection.

**A pick owns its resources for the length of the pick.** One `AbortController` carries the four
short-lived listeners (`blur`, `focus`, `change`, `cancel`), and the three timers are
`createTimeout` handles rather than raw ids: a handle has no initializer to order, so the
declaration-order constraint the ids carried — the handlers close over `settle`, which is declared
below them — is simply gone. The caller's `abort` listener is the one that is removed by hand,
because it hangs off a signal this function did not create.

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
deny-list. SVG is the one format with its own message, `SVG_NOT_SUPPORTED_MESSAGE`, because inline
SVG can carry scripts and the pipeline serves files without sanitization; every other `image/*`
outside the allow-list (GIF, BMP, AVIF, TIFF, HEIC) gets `UNSUPPORTED_IMAGE_MESSAGE` before any
POST, instead of being uploaded and coming back as a generic 415.

**Both gates live in `uploadRefusalFor`, ABOVE the transport split — so they cover the HOST
transport too.** `uploadAndInsertImageAt` takes an arbitrary host callback that `Editor.svelte`
**prefers** over the built-in uploader whenever one is passed, so a gate that lives inside
`uploadImageFile` — the built-in path — covers one of the two paths and not the other: a host
using the documented `uploadImage` extension point gets no `MAX_IMAGE_BYTES` and no
`SAFE_IMAGE_MIME_RE` check at all, and a 500 MB GIF goes straight to the host's callback.
Validating the _result_ URL is not a substitute — that happens after the request, and the request
is the part that costs the host bandwidth, storage and quota.

**The host transport should SETTLE its promise.** The editor stops waiting on an abort or on the
upload ceiling (below), but only the host can stop its own request: honour the session `signal`, settle
`{ ok: false }` on cancel (or reject — a rejection is reported as a failure), and settle on
teardown even if the request outlives the editor.

The gates reach the path production uses: they run before the transport split.

A host needing a different ceiling overrides `MAX_IMAGE_BYTES` at their own transport; what they
cannot do is bypass the check by accident. `upload.dom.test.ts` fences all four directions —
over-ceiling refused, outside the allow-list refused, a real png passed, an empty MIME still
deferred to the server.

The inserted alt text is the sanitized file name (`sanitizeImageAlt`: extension stripped, truncated
to `MAX_ALT_LENGTH`) and remains editable from the image context menu. **The ceiling is a property
of every WRITE path, not of the INSERT paths** — `ImageForm` is an insert path, and it applies
the same ceiling: a user pasting a long string into the alt field would otherwise write it
verbatim into the image node and from there into the stored document JSON, the rendered HTML and
the KB save validator. It clamps with the same surrogate-safe `Array.from` slice
`sanitizeImageAlt` uses (a `String.slice` can split a surrogate pair and leave a lone surrogate
in the document). **One rule, one helper:** both paths clamp through `upload.ts#clampImageAlt`, and
the field's `maxlength` counts UTF-16 units while the helper counts code points — which is why the DOM
attribute is a typing-side pre-emption only (it is always the stricter of the two) and the shared
clamp is the ceiling that actually ships. `TextField` has a `maxlength` passthrough so the ceiling is expressible **at
the input** rather than only in the submit handler. Custom upload results are validated, returned
upload URLs are checked before insertion, and focus is not stolen when the user has moved
elsewhere.

**The URL gate is `isFetchableImageUrl`, not the looser link gate `isSafeHref`**, and all three
sites say so. The link gate admits a same-page `#fragment` — a `#` prefix is one of the four
shapes `isRelativeRef` accepts, because it is the correct href for a jump link — but an image `src`
of `#x` resolves against the document URL exactly as `<img src="">` does, so the browser
re-requests the page the reader is already on and tries to decode it as an image. This is the only
path that WRITES a server-returned string into an image node, so the loose gate would break it
twice over: `safe-content.ts`'s `isStorableImageSource` and `isSafeImageSource` use the strict
one, so a `{ url: '#x' }` insert produces a broken image whose `src` the renderer strips AND which
then fails `hasSafeContentAttributes` at save time — two unrelated-looking symptoms with nothing
connecting them. The fence asserts the refusal on BOTH transports, because the gate is spelled at
three sites and a fence reading one of them is what let the two siblings drift. The
protocol-relative exclusion has the same shape — a silent subresource fetch hands the reader's IP
and Referer to a third party with no visible destination — and is spelled out in
[editor-urls-and-content.md](editor-urls-and-content.md#three-href-gates-read-as-a-family).

**A host's result is UNTRUSTED, and the guard answers with the arm it accepted rather
than a boolean.** `acceptUploadResult` returns `{ outcome: 'error', error }` or
`{ outcome: 'url', url }`, or `null` for "neither shape". The reason is the shape of
the contract: a host's uploader may hand back the natural
`{ url: undefined, error: '…' }`, which is not `{ url: string }` — so a
`value is UploadResult` predicate promises both arms of the union hold and is false
about the very case it exists to accept. The caller then has to cast its way back to
the truth, and the cast is where the guarantee quietly stops. The discriminated form
says which arm it is, so the caller reads the value.

**The error arm is checked FIRST, and the url arm is checked for OWNEDNESS.** An error
is a result, and the natural host shape carries both keys — so the error wins, and its
own text is what the user is told rather than a generic "unexpected server response".
`Object.hasOwn`, not `in`: `in` walks the prototype chain, so a result built on an
object with an inherited `url` would take the url branch. `upload.dom.test.ts` fences both
directions.

## The transport split

`uploadImageFile` runs the `fetch` path by default and the XHR path when a progress channel is
supplied. The split sits BELOW every gate: the abort check, the MIME allow-list and the size
ceiling all run first, so the choice of transport cannot change which files are accepted.

**The XHR listens to the internal controller, not the caller's signal, and that is what makes the
ceiling a ceiling.** `uploadImageFile` runs its own `AbortController`, and the timeout
(`UPLOAD_FETCH_TIMEOUT_MS`) aborts THAT one. The caller's signal is forwarded separately and the
XHR reads it through `outerSignalAborted`, which is what keeps the two abort causes apart: an
outer abort settles silent (`{ aborted: true }` — the teardown owns the UI) while the ceiling reports
a timeout. Listening to the caller's signal instead would fire the ceiling against a controller
nothing is watching, so `timedOut` would flip while the transfer kept streaming — and the
production path, the one that supplies a progress channel, would have no ceiling at all.

**The ceiling is on silence, not on duration.** Each progress report whose `loaded` advanced
re-arms it (`rearmOnProgress`), for the XHR path and for a host that calls `onProgress`, so a
slow upload that keeps moving is not cut off. The `fetch` path, and a host that reports nothing,
have `UPLOAD_FETCH_TIMEOUT_MS` in total.

**There is ONE response gate, shared by both transports.** `acceptedUploadUrl` decides what counts
as a usable response body and returns the URL or `null`, so the caller owns the one message it
settles with. Two copies of that rule would be two places for the transports to disagree about
what "good" means.

**The error body is drained, and never announced.** A non-2xx response is read (so the connection
can be reused) and discarded: it is unbounded server-controlled text, and the message the row
shows is spoken in a polite live region. The read is not aborted, because cancelling it forfeits
the connection reuse that draining exists for — the upload timeout already bounds it.

**Abort wins over timeout.** A teardown that lands after the ceiling has fired has a real,
already-in-flight upload to explain, and reporting it as "timed out" puts a message in a live
region for work the user never sees, so the `signal?.aborted` test comes first.

**A host callback is bounded by the same ceiling, and the transaction listener is always
detached.** `uploadAndInsertImageAt` races the host's `upload` against a timeout, because a custom
`uploadImage` is free to ignore the signal — and a callback that never settles would otherwise
leave `imageUploading` pinned true for the editor's lifetime and leak one `transaction` listener
per hang, since the detach only ran after the awaited promise resolved.

**A cancel ends the wait too.** The session's abort resolves the race and destroys the ceiling, so a
host that ignores the signal cannot keep a timer, and through it an unmounted editor, for another
30 seconds, or longer by going on reporting progress.

**The ceiling CANCELS the request, not just the answer.** The caller's `signal` is an
`AbortSignal`, and there is no `abort()` on one — so the ceiling could not cancel anything
through it. The host's upload kept running, the user was told "Image upload timed out.", and the
file could still land in the host's storage with nothing inserted. The attempt therefore runs on
its OWN controller, which the ceiling aborts: the caller's abort still propagates into it, and the
ceiling's abort propagates out to the transport. The timeout's ANSWER is set explicitly rather
than left to the race, because aborting the attempt can settle the upload's promise first, and the
upload's answer is the abort sentinel — which is silent, and a timeout the user is never told
about is a timeout that looks like nothing happened.

**`{ aborted: true }` is SILENT, and it is a shape of its own.** It means cancelled or torn down,
not failed, so it is a third arm of the result guard rather than an error with an empty message.
An `error` of `''` is no error beside a good URL (a host may spread a default into its result) and
a failure with the generic message without one.

## Progress, and why XHR

`Editor.svelte`'s `doUpload` passes the PROGRESS channel as its third argument, and passing it is
what selects the XHR transport inside `uploadImageFile` — `fetch` cannot report outgoing progress,
so "show a bar" and "use XHR" are the same request. Omitting it runs the `fetch` path unchanged,
so a host that does not care pays nothing for the capability.

**`fetch` stays the default, and the reasons are worth stating** because "rewrite the uploader on
XHR" is the obvious suggestion: `fetch` is what every test in `upload.dom.test.ts` stubs, and the
abort / timeout / bad-response ordering those tests pin is subtle; a host that supplies its own
`uploadImage` gets no progress at all, and making progress a hard requirement would make that
extension point second-class; and a caller that does not want a bar should not pay for an XHR.

`state/upload.dom.test.ts` covers the progress channel and the cancel control on both axes that matter:
a measurable percentage while in flight, an indeterminate bar when the browser will not report a total
(the common case for a `FormData` body), that cancelling clears the bar immediately rather than
waiting for the request to settle, and that a cancel is not a failure — it does not offer a Retry for
something the user deliberately abandoned, and its kind is `'notice'`, so the row is drawn in the
non-fault colour and announced politely instead of through `role="alert"`.

**A BATCH's bar counts FILES, and that is why it cannot run backwards.** The batch shares ONE
progress channel, bound to the batch's signal, so the bar tracks "this batch" — which is what the
row's Cancel actually aborts. What sharing buys is one closure and one abort check; it does NOT
buy a smooth bar, because each file's transfer opens with `loaded: 0` — so a bar measured in
BYTES went 100% → 0% at every file boundary, and the user watched a full bar snap back to
empty as often as there were files.

So the batch's UNIT is the file COUNT: the denominator is the number of files in the
attempt, and the numerator is the files finished plus the current file's own fraction. A file
count cannot go backwards, and it is the unit the user perceives — "3 of 5 images". The byte
total is not an alternative: a `FormData` body has no known content length, so most engines
report no total at all, which is why the row draws an indeterminate sheen for a single
upload. Accumulating bytes would have made the batch's bar permanently indeterminate, which
is a worse answer than a stepped one. The bar is KNOWABLE for a batch even when every
individual transfer reports no total, because its denominator is a count.

**A partial batch's message is a BUILDER in `constants.ts`, not a template literal at the
call site.** "3 of 5 images inserted — <error>" was assembled in the upload state, which
made it the one user-facing sentence in the module that a host could not find, override or
localise — and it spliced a second message into the row. Every other user-facing sentence
is a constant or a builder in `constants.ts`.

**"A cancel is not a result", and the batch path has to hold to it.** The single-file arm states
it (`!ok && reported && !signal.aborted`), and `cancelUpload` writes `UPLOAD_CANCELLED_MESSAGE`
for the user. A BATCH can be cancelled BETWEEN two files: the loop `break`s on `signal.aborted`
with `inserted > 0` and an empty `failed`, and the post-loop decision — which runs after every
in-loop `aborted` check has already been passed — would fall into the success arm and write
"Inserted N images." over the cancellation. The user asked to stop and was told their
half-finished paste succeeded; the files that never ran were not in the retry set, so there was
nothing to press. The loop's own guards cannot carry this rule — they run before the decision
that needs it. The batch therefore returns early on `signal.aborted` and leaves `cancelUpload`'s
row alone, and reaching the success arm with `inserted === 0` and no failures means the loop ran
out of files: every abort/destroy exit returns above.

The generalisable form: **a loop's in-loop guards do not constrain what happens after the loop.** The
batch is the second implementation of a rule the single-file path already had, which is the module's
standing duplication argument — and the reason the fence had to be timed to cancel during the SECOND
file, since cancelling during the first aborts it before it counts and never reaches the arm.

In-flight uploads and the native dialog abort on teardown via the session
`AbortSignal` threaded through `doUpload` / `uploadImageFile` / `uploadAndInsertImageAt` (custom
`uploadImage` hosts may ignore the signal — their late result is still dropped silently).

Upload transport failures and a host `uploadImage` that THREW are distinguished by
`uploadFailedMessage('fetch' | 'xhr' | 'host-callback')`: one string for all three, with the
`source` telling the console which one it is — the built-in uploader has two transports, `fetch`
when it was given no progress channel and XHR when it was — so a server problem, a transport
problem and a bug in the host's callback, three different fixes behind one message, are never
logged the same way.

## Paste and drop

**Pasted text is not turned into formatting.** `enablePasteRules` names `link` alone. tiptap's
mark paste rules read Markdown delimiters and DELETE them, so `__init__` arrived as a bold
"init" and `2 * 3 * 4` lost its asterisks. Input rules are untouched: typing `**bold**` still
formats. A paste that looks like Markdown can be converted on request
([editor-markdown.md](editor-markdown.md#pasting-markdown)).

`takeImagePayload` is the whole clipboard contract for **both** `handlePaste` and `handleDrop` and
is the reason the two are not ten-line twins: they share one implementation of the mixed-payload
rule (return `false` so the text still inserts), so a change to the rule lands on both sides
instead of on one of them — where a screenshot pasted with text would swallow the text while a
drag of the same payload would not, with no error, no log, and a shared assertion that passed
either way.

**Mixed paste/drop (images + text) queues the upload yet lets the text insert instead of
swallowing it.** The event SET stays per-handler (drop also short-circuits on tiptap's `moved`, an
intra-document drag); the rule does not.

**The payload is read ONCE, on the ROOT, and the read is `textContent`.** `hasTextPayload` asks
the HTML payload whether it also carries text, and it answers with one read of the parsed body's
`textContent`. `textContent` is TRANSITIVE — the aggregate of the whole subtree — so a per-node
descent could only ever re-derive the answer the first read already had. And a depth cap defends
the wrong axis: the cheap way to make this payload expensive is BREADTH (N shallow reps, N reads),
not depth.

**The regex branch is the fallback, and it exists so the answer does not depend on the parser.**
Without `DOMParser` the same question is answered by stripping `<img>` and the remaining tags and
testing for a non-whitespace character. **It is also the fallback when the parser is present
but THROWS** — an older webview, a polyfill that fails. The two failures used to share one
`try` around the whole body, so a parser that threw skipped the branch entirely and the
answer became "no text" — the branch the comment above claims exists for the parser's
absence, unreachable in the one case it was written for.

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
a file that is not an image is consumed with `NON_IMAGE_MESSAGE`; on the toolbar and the rest of
the chrome, `dragover` refuses the drop.

**Office's bitmap is ignored when text comes with it.** Word and Excel put a picture of the copied
text on the clipboard, which would upload a duplicate. Only HTML that names Office counts
(`isOfficeHtml`), so other mixed payloads still upload.

**Images left behind are reported.** A pasted `<img>` pointing at a local file, a `data:` URL or a
protocol-relative address is refused by the schema, and `droppedImagesMessage` says how many.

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

`mount-editor.dom.test.ts` covers all of it: the whole batch is handed over at once (one lock for the
batch is the point), empty `file.type` is accepted, a mixed payload queues the upload yet still
returns `false` so the text inserts, and the single-read property behind `hasTextPayload` is
verified by counting `textContent` reads on a payload that is both deep (140 nested wrappers)
and wide (400 sibling reps) against a flat wide one, pinning each count at exactly 1 — the
property is one O(n) read, not a specific budget.

## Clipboard

`copyText` lives in `clipboard.ts` rather than `editor-menus.ts` so the tiptap-free `pure` path can
carry it, and the app's own copy button is on it too. The guards it carries — the shadow-root
container seam, the SSR guard, the `readonly`/`aria-hidden`/`tabIndex` trio, and the
`execCommand` result check — are the reason there is ONE copy helper rather than one per
surface.

**Every `copyText` call site passes a container, and the fallbacks are the seam's job rather
than a per-site decision.** The second argument is where its off-screen fallback textarea mounts,
and its own docstring says to pass the host's container "when the page runs inside a shadow
root, since the body fallback would sit outside it". The two context-menu sites pass
`editorMount(editor)`; `Editor.svelte` passes `mount ?? document.body` and the app's own
`KbPageForm` copy button passes none. The point of the seam is that a call site which hand-codes
the body puts the fallback outside the editor's root on the `execCommand` path — and a change to
the ladder would then silently miss it.

`execCommand`'s result is checked, so a refused copy resolves `false` rather than reporting
success. The flash that follows is in
[editor-bubbles.md](editor-bubbles.md#the-copy-flash-statecopy-flashsveltets).

**The fallback steals focus, so the copy captures it and puts it back.** `select()` moves
`activeElement` onto the transient field, and removing the field drops focus to `<body>`, so the
caret the user was editing with would be gone until they click back in. The capture is COMPOSED
(`composedActiveElement`), not `document.activeElement`: inside a shadow root the ambient read is
the shadow HOST, so the raw read would capture the host as "previous" and the `finally` would
restore focus to it. `menu-dom`'s only import is `import type`, so taking the seam keeps
`clipboard.ts` tiptap-free and DOM-free at import time.

## The copy flash

`state/copy-flash.svelte.ts` owns the WINDOW a copy confirmation is shown for, and
[editor-bubbles.md](editor-bubbles.md#the-copy-flash-statecopy-flashsveltets) owns the payload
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

**It is a store rather than three local `$state` fields, and the reason is the module's own
duplication rule.** `state/defer.ts`'s header names "the same code written twice in the same
scope, so a fix to one is a silent miss on the other" — a flash's window, its payload and its
ownership test are three fields of one fact, and a surface that grew its own would be a second
spelling of it.

**`clear()` and `value` have no in-tree caller today, and they are kept because they are exactly
what an anchor-less copy affordance needs.** `clear()` retires the flash early without retiring
the store, and `value` reads the envelope without an identity test. A NAMED extra export with a
stated reason is not the "exposed, unfenced entry" shape an unmentioned one is.

**An upload attempt reports an OUTCOME, and the outcome answers ONE question.**
`uploadAndInsert` / `uploadAndInsertFiles` return `UploadOutcome` — `'done' | 'refused' |
'abandoned'`. The distinction is "did this run leave a row standing", NOT "did every file
succeed". A lease refusal _reports_ (it writes `PICKER_OPEN_MESSAGE`) and leaves `failedFiles`
pointing at the same array, so a caller that reads the attempt as 'finished' clears the row, the
message AND the Retry button one microtask after writing them — the user sees the status row
vanish with no explanation.

`done` deliberately covers BOTH a success row and a fresh retryable row: both replaced
`failedFiles` with a value that is not the captured array, so neither may be cleared by the
caller. `refused` and `abandoned` must both leave the row standing, for opposite reasons —
`refused` has just written an explanation, `abandoned` wrote nothing at all.

**`retryUpload` therefore does nothing with the outcome at all**, which is the conclusion of the
paragraph above rather than a shortcut. `acquireUpload` clears the stale row at the START of the
attempt, so by the time the promise settles the row is already the attempt's own — and a `done`
clear would remove it. A retry that failed AGAIN would lose the error message and the Retry
button together, with no explanation and no announcement; a retry that SUCCEEDED would lose
"Image inserted." instantly, making Retry the only upload path with no feedback at all.
`acquireUpload` already owns the start-of-attempt clear, so the handler has no remaining job;
`fireAndForget` stays for the reason its own comment gives.

**A silent failure arms nothing, and the store has to know one happened.** `uploadAndInsertImageAt`
returns `false` for a reported failure AND for its one unreported outcome —
`{ aborted: true }`, which is also what a host's `uploadImage` may return. The two are
indistinguishable through that boolean, so `uploadAndInsert` wraps the `onError` it already owns
and records whether it fired, and the retry write is gated on a REPORTED failure. The unreported
arm is deliberately empty: an unreported failure has no row to make retryable, and writing one
would manufacture the state `ImageStatusRow` cannot render (it gates its whole body on
`{#if upload.imageStatus}`) — a file retained with no message and no Retry.

**`cancelUpload` guards the pick phase itself, not only through the view.** `pickAbort` is
registered in `leases` unconditionally, so `leases.size > 0` is true while the native dialog is
open and `canCancelUpload === false` is the only thing preventing it. `createUploadState` is on
the `internals` seam, so a caller reaching `cancelUpload` directly would abort the pick lease —
settling the pick `null` and swallowing the selection the user is still browsing for — then write
`UPLOAD_CANCELLED_MESSAGE` for an upload that never began. The invariant belongs with the state
machine rather than with one caller of it.

**The post-await writes are all under ONE latch guard.** The success arm's `failedFiles = []` and
the failure arm's `showImageStatus` are two different writes, and a teardown landing across the
upload's `await` would put a live `$state` write on a destroyed store — a no-op only by accident,
because `destroy()` has already set `failedFiles = []`. The accident standing in for an invariant
is why the fence on this is a SHAPE fence (`state/upload.dom.test.ts`): the write is not observable
through any public accessor, so a behavioural test would pass against the broken code and the
fixed code alike.

### Status holds are released with the ROW, not with the component

`upload.releaseStatusPauses()` clears the focus/pointer holds without re-arming the fade,
and `ImageStatusRow` runs it from an `$effect` keyed on the row's PRESENCE — the `{#if}`
around the row, not `onDestroy`. `Editor.svelte` mounts that component once, for the
editor's whole life, so `onDestroy` fired only at teardown: the hook described a lifecycle
the row does not have, and the invariant survived only because `clearStaleStatus` clears
the same set. A removed row fires no `pointerleave`/`focusout`, so without a release at
ROW unmount the holds outlive it and the NEXT status row never fades.

Presence rather than the message text, deliberately: a REPLACED message (a second surface
reporting over the first) must keep the holds the pointer or focus already took, or the
fade re-arms under a stationary pointer that has no new `pointerenter` left to give.
