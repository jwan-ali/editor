# Editor upload: the store and the status row

`state/upload.svelte.ts` and `state/upload-status.svelte.ts`. The policy is in
[editor-upload.md](editor-upload.md).

## What the host hears

**Leaving edit mode (`readonly` or `disabled`) abandons uploads**, as `setValue` does.

**The host hears about uploads through `onuploadingchange`,** which mirrors `imageUploading`:
the store reports each change once, and `false` at unmount. `getValue()` lacks the image
until then, so a save made while it is `true` misses it.

**Abandoning reports `false` before the pending `onchange` is delivered,** on unmount, `setValue`
and leaving edit mode. A host that holds its save during an upload would otherwise get that
`onchange` while still holding, and hear `false` after `setValue` had replaced the document. So
the store's `abandonUploads` and `destroy` report it themselves. Other changes go through
`reportUploading`, which `Editor.svelte` runs in an `$effect`, after the caller has finished.

## Retry

**A file the client gate refuses is not offered for Retry** (`uploadRefusalFor`): too large or
the wrong format will be refused every time.

**A rejected file leaves a pending Retry alone.** When every file of an attempt is refused, no
attempt starts, because starting one clears the failed set. The picker keeps the set too, until
it has a file that passes. Reports from outside an attempt (`showImageStatus`: a refusal, a
non-image drop, the dropped-images notice, another surface) end with `messages.retryPending` while
Retry is showing, so the button is not read as being about them. An attempt's own result is
written without it.

**The retryable set has to SURVIVE every status write.** `showImageStatus` and
`resumeStatusExpiry` carry a `failedFiles.length > 0` guard, because the fade timer ends in
`status.clear()`, which drops the failed set with the row. Not every report comes from an upload: a
dropped PDF's message must not retire an earlier failure's Retry. Only an upload starting clears
both.

**A retryable row DISARMS the fade.** A new retryable branch that forgets to disarm fades out from
under its own Retry button.

**Retry requires the row's kind to be `error`**, or a confirmation reported over a pending retry
would show a green row whose Retry re-uploads an older file.

**`retryUpload` clears nothing.** `uploadAndInsert` can give up before it starts (destroyed, no
editor, no files, no uploader, another attempt under way), and the captured array is then the last
reference to the file. `beginAttempt` clears the stale row once a run really starts.

**A silent failure arms nothing, and the store has to know one happened.** `uploadAndInsertImageAt`
returns `false` for a reported failure AND for its one unreported outcome —
`{ aborted: true }`, which is also what a host's `uploadImage` may return. The two are
indistinguishable through that boolean, so `uploadAndInsert` looks at whether `onError` was called,
and a lone file that failed without a message leaves no row and no Retry: `ImageStatusRow` could not
show a retained file that has no message. In a batch it counts as a failure, because the closing
row's count would otherwise be short with no reason given.

Failures keep the failed files for Retry + Dismiss. A retryable failure disarms the fade and
persists until Retry/Dismiss (Retry re-attempts the whole failed subset, not just the first
file), while transient notices fade once nothing holds them. A HELD row does not fade at all, for
as long as the hold lasts: clearing it would drop focus to `<body>` mid-interaction (WCAG 2.2.1),
and the row is dismissible, so there is nothing a timer buys. There is deliberately no cap — the
timer is simply left disarmed while held, so a focused row cannot churn one either. Success
announces through the same polite status row with success
styling; a new upload clears the stale row at start so the spinner never sits over yesterday's
error.

## The attempt

**`imageUploading` is the `"upload"` phase, not "an attempt is under way".** Counting `"pick"` would
show "Uploading image…" while the OS dialog is open, and disable the button, making the
`messages.pickerOpen` report unreachable. `destroy()` aborts the picker and any upload.

**An attempt ends by IDENTITY** (`endAttempt(controller)`): one that was cancelled can settle after
the next has begun, and must not end that one.

**One flow serves one file and many.** `uploadAndInsert(files, { at, skipped, editor, picked })` is
behind the picker, paste, drop, Retry and `EditorHandle.insertImage`, and resolves to how many images
landed. The length of the list decides only the wording and the unit of the bar.

**The attempt's fields have ONE reset, `resetAttemptState()`** (`batchTotal`, `batchDone`,
`progress`): a stale count would draw a batch bar for one file.

**No live editor is refused BEFORE the dialog opens.** It DEV-warns: the toolbar is `inert` before
mount, so no user can reach it.

**`cancelUpload` guards the pick phase itself, not only through the view.** It does nothing unless
`imageUploading`. Without that, a caller reaching it directly would abort the open dialog —
settling the pick `null` and swallowing the selection the user is still browsing for — then write
`messages.uploadCancelled` for an upload that never began. The invariant belongs with the state
machine rather than with one caller of it.

**The post-await writes are all under ONE latch guard**, so a teardown during the upload's `await`
writes nothing to a destroyed store. The fence is on the shape, since no accessor can see it.

`uploadAndInsert` reports its own faults as a retryable row and does not reject; a fire-and-forget
call still goes through `fireAndForget` (`state/defer.ts`).

## The status row

**The row is ONE `$state.raw` envelope, `{ message, kind } | null`**, so a kind without a message
cannot be represented. The kind is `'error' | 'success' | 'notice'`; a cancel is a `notice`, neither
a failure nor a confirmation. An absent row is `null`, not a default `'error'`.

**The row shows for the whole upload, message or not**, falling back to `messages.uploadingImage`,
so the progress bar and Cancel are reachable. That row has no Dismiss. When the upload ends, focus
that was on Cancel moves to the next button.

**Retiring a message mid-upload takes only the message** (`retireStatusRow`): a full clear would
reset the running attempt's progress under its bar.

**`status.clear`'s tail is deliberately unguarded**: `destroy()` closes the latch first and still
has to empty the row.

## Focus and hover holds

A HELD row does not fade: clearing it would drop focus to `<body>` mid-interaction (WCAG 2.2.1),
and the row is dismissible.

**Focus moving between the row's OWN buttons does not resume the fade.** `focusout` fires on the
button being LEFT, so resuming on each would let the row fade while a keyboard user tabs through
Retry, Cancel and Dismiss. `ImageStatusRow` resumes only when
`relatedTarget` is outside the row: the same read `bubbleFocusLatch` makes, and for the same
reason. Containment is tested with `asNode`, not `instanceof Node`, so a `relatedTarget` from
another document is not mistaken for a departure.

**Focus and hover are two pause REASONS, not one flag** (`pauseStatusExpiry` /
`resumeStatusExpiry` take `'focus'` or `'pointer'`). The fade re-arms only when no reason is left,
`status.clear` empties the set, and `pointerleave` releases `'pointer'` even while focus is inside.

The set is read by every path that could start the fade: `showImageStatus` neither arms it while a
reason is held nor blanks the row to re-announce a repeated sentence, since a remounted row under a
still pointer gets no new `pointerenter`.

**The focus guard's catch answers `false`.** `rowHasFocus` reads the ambient DOM; `true` would pin
the row open for good when the document is what broke, and a throw from the timer callback would
never clear it.

The row's root class is `IMAGE_STATUS_ROW_CLASS` in `constants.ts`, which `rowHasFocus` tests for.

### Status holds are released with the ROW, not with the component

`upload.releaseStatusPauses()` clears the holds without re-arming the fade, and `ImageStatusRow`
runs it from an `$effect` keyed on the row's PRESENCE. A removed row fires no
`pointerleave`/`focusout`, so the holds would outlive it and the next row would never fade.
Presence rather than message text, so that a replaced message keeps the holds already taken.
