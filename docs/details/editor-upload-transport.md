# Editor upload: transports, ceiling and progress

`upload.ts` and `upload-insert.ts`. The policy and gates are in
[editor-upload.md](editor-upload.md).

## The transport split

`uploadImageFile` runs the `fetch` path by default and the XHR path when a progress channel is
supplied. The split sits BELOW every gate: the abort check, the MIME allow-list and the size
ceiling all run first, so the choice of transport cannot change which files are accepted.

**Every attempt has a controller of its own, and that is what makes the ceiling a ceiling.**
`createUploadAttempt(caller)` in `upload.ts` is the one place that holds it, for the built-in
transports and for a host's uploader alike. Its `signal` is aborted by the caller's signal and by the
ceiling (`UPLOAD_FETCH_TIMEOUT_MS`), so the ceiling cancels the transfer and not only the answer, and
`timedOut` keeps the two causes apart: a caller's abort is silent (`{ aborted: true }`), the ceiling
reports a timeout.

**The ceiling is on silence, not on duration.** Each progress report whose `loaded` advanced starts
it again (`watch`), for the XHR path and for a host that calls `onProgress`, so a slow upload that
keeps moving is not cut off. The `fetch` path, and a host that reports nothing, have
`UPLOAD_FETCH_TIMEOUT_MS` in total.

**There is ONE response gate, shared by both transports**, so they cannot disagree about what a
usable response body is.

**The error body is drained, and never announced.** A non-2xx response is read (so the connection
can be reused) and discarded: it is unbounded server-controlled text, and the message the row
shows is spoken in a polite live region. The read is not aborted, because cancelling it forfeits
the connection reuse that draining exists for — the upload timeout already bounds it.

**Abort wins over timeout.** A teardown that lands after the ceiling has fired has a real,
already-in-flight upload to explain, and reporting it as "timed out" puts a message in a live
region for work the user never sees, so the `signal?.aborted` test comes first.

**A host callback is bounded by the same ceiling, and the transaction listener is always
detached.** `uploadAndInsertImageAt` races the host's `upload` against it, since a callback may
ignore the signal and never settle.

**A cancel ends the wait too**: the session's abort resolves the race and destroys the ceiling.

**The timeout's ANSWER is set explicitly** rather than left to the race: aborting the attempt can
settle the upload's promise first, with the abort sentinel, which is silent.

**`{ aborted: true }` is SILENT, and it is a shape of its own.** It means cancelled or torn down,
not failed, so it is a third arm of the result guard rather than an error with an empty message.
An `error` of `''` is no error beside a good URL (a host may spread a default into its result) and
a failure with the generic message without one.

**The host transport should SETTLE its promise**: honour the session `signal`, settle
`{ ok: false }` on cancel (or reject, which is reported as a failure), and settle on teardown. Only
the host can stop its own request.

**A host's result is UNTRUSTED.** `readUploadResult` returns `{ outcome: 'error', error }`,
`{ outcome: 'url', url }` or `null`, saying which arm it accepted, since a host may hand back
`{ url: undefined, error }`. The error arm is checked FIRST, so its text reaches the user, and
`url` is checked with `Object.hasOwn`.

Upload transport failures and a host `uploadImage` that THREW are distinguished by
`uploadFailedMessage('fetch' | 'xhr' | 'host-callback')`: one string for all three, with the
`source` telling the console which one it is — the built-in uploader has two transports, `fetch`
when it was given no progress channel and XHR when it was — so a server problem, a transport
problem and a bug in the host's callback, three different fixes behind one message, are never
logged the same way.

In-flight uploads and the native dialog abort on teardown through the `AbortSignal` threaded to
`uploadAndInsertImageAt`; a late result from a host that ignores it is dropped silently.

## Progress, and why XHR

`Editor.svelte`'s `doUpload` passes the PROGRESS channel as its third argument, and passing it is
what selects the XHR transport inside `uploadImageFile` — `fetch` cannot report outgoing progress,
so "show a bar" and "use XHR" are the same request. Omitting it runs the `fetch` path unchanged,
so a host that does not care pays nothing for the capability.

**`fetch` stays the default**: a host with its own `uploadImage` gets no progress anyway, and a
caller that wants no bar should not pay for an XHR.

`state/upload.dom.test.ts` covers a percentage while in flight, an indeterminate bar when no total
is reported (common for a `FormData` body), a cancel that clears the bar at once, and that a cancel
offers no Retry.

**A BATCH's bar counts FILES, so it cannot run backwards.** The batch shares one progress channel,
and each file starts at `loaded: 0`, so a byte bar would snap back at every boundary. The numerator
is files finished plus the current file's fraction. Bytes cannot be summed in advance, as most
engines report no total.

**A partial batch's message is a builder in `messages.ts`**, like every user-facing sentence, so a
host can override it.

**A cancel is not a result.** A cancel can land BETWEEN two files, with some images in and nothing
failed, which would read as a success and put "Inserted N images." over the cancellation. So the loop
returns as soon as a file settles on an aborted signal: `cancelUpload` has written the row, and
nothing goes into the retry set. The test cancels during the SECOND file, because a cancel during the
first leaves nothing inserted to announce.
